/**
 * HOT DRİFT — Model optimizer
 *
 * Reads the pristine source GLBs from `assets_src/models` and writes web-optimized
 * GLBs into `public/models` (which the single-HTML builder then embeds).
 *
 * Pipeline per asset:
 *   1. dedup + weld            → merge duplicate vertices
 *   2. simplify (meshoptimizer) → cut triangle count while keeping silhouette
 *   3. prune                    → drop unused accessors/materials/textures
 *   4. texture normalisation    → palette/grayscale PNG → plain sRGB JPEG/PNG,
 *                                 oversized maps downscaled, re-encoded
 *   5. quantize                 → 16-bit positions/normals (KHR_mesh_quantization)
 *   6. reorder                  → vertex-cache friendly ordering, which also compresses
 *                                 noticeably better with gzip. We deliberately do NOT use
 *                                 EXT_meshopt_compression: no WASM decoder is needed at
 *                                 runtime, so nothing can ever stall the loading screen.
 *
 * The wheel rig (CarBody / CarRoot / Steer_* / Spin_*) is verified after every write.
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import {
  dedup, weld, quantize, simplify, prune, reorder,
} from "@gltf-transform/functions";
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import fs from "fs";
import path from "path";
import zlib from "zlib";

const SRC = path.join(process.cwd(), "assets_src", "models");
const OUT = path.join(process.cwd(), "public", "models");

// ratio = fraction of triangles kept, maxTex = largest texture edge, quality = JPEG quality
const CONFIG = {
  "track.glb":               { ratio: 0.30, error: 0.0050, maxTex: 224, quality: 66 },
  "nissan_s15.glb":          { ratio: 0.08, error: 0.0040, maxTex: 384, quality: 72 },
  "nissan_240sx.glb":        { ratio: 0.09, error: 0.0040, maxTex: 384, quality: 72 },
  "nissan_r34_brian.glb":    { ratio: 0.20, error: 0.0030, maxTex: 384, quality: 72 },
  "bmw_m3_gt2.glb":          { ratio: 0.22, error: 0.0030, maxTex: 384, quality: 72 },
  "bmw_m4_comp.glb":         { ratio: 0.35, error: 0.0020, maxTex: 384, quality: 72 },
  "toyota_supra_mk4.glb":    { ratio: 0.50, error: 0.0020, maxTex: 384, quality: 74 },
  "nissan_s14.glb":          { ratio: 0.80, error: 0.0020, maxTex: 384, quality: 74 },
  "mazda_rx7_veilside.glb":  { ratio: 1.00, error: 0.0020, maxTex: 384, quality: 74 },
  "mitsubishi_evo9_apr.glb": { ratio: 1.00, error: 0.0020, maxTex: 256, quality: 78 },
  "tofas_dogan_slx.glb":     { ratio: 1.00, error: 0.0020, maxTex: 256, quality: 78 },
};

const RIG_NODES = [
  "CarBody", "CarRoot", "Steer_FL", "Steer_FR", "Steer_RL", "Steer_RR",
  "Spin_FL", "Spin_FR", "Spin_RL", "Spin_RR",
];

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  "meshopt.encoder": MeshoptEncoder,
  "meshopt.decoder": MeshoptDecoder,
});
await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
fs.mkdirSync(OUT, { recursive: true });

const nodeNames = (doc) => doc.getRoot().listNodes().map((n) => n.getName());
function triCount(doc) {
  let tri = 0;
  for (const mesh of doc.getRoot().listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (idx) tri += idx.getCount() / 3;
    }
  return Math.round(tri);
}

async function normaliseTextures(doc, cfg, stats) {
  for (const tex of doc.getRoot().listTextures()) {
    const image = tex.getImage();
    if (!image || image.byteLength < 32) continue;
    let meta;
    try {
      meta = await sharp(Buffer.from(image)).metadata();
    } catch {
      continue; // unreadable source texture: leave it alone rather than corrupt the GLB
    }
    if (!meta.width || !meta.height) continue;

    const scale = Math.min(1, cfg.maxTex / Math.max(meta.width, meta.height));
    const needsResize = scale < 0.999;
    const hasAlpha = !!meta.hasAlpha && meta.channels === 4;
    const srcMime = tex.getMimeType();
    // Palette (P), grayscale (L/LA) or plain PNG: always re-encode to a
    // browser-proof sRGB JPEG/PNG so the declared mimeType always matches the bytes.
    const needsNormalise = srcMime !== "image/jpeg" || meta.channels === 1 || meta.channels === 2;

    if (!needsResize && !needsNormalise) continue;

    let pipe = sharp(Buffer.from(image)).toColorspace("srgb");
    if (needsResize) {
      pipe = pipe.resize({
        width: Math.max(4, Math.round(meta.width * scale)),
        height: Math.max(4, Math.round(meta.height * scale)),
        fit: "fill",
        kernel: "lanczos3",
      });
    }
    let outBuf;
    let outMime;
    if (hasAlpha) {
      outBuf = await pipe.png({ compressionLevel: 9, palette: false }).toBuffer();
      outMime = "image/png";
    } else {
      outBuf = await pipe.flatten({ background: "#101010" }).jpeg({ quality: cfg.quality, mozjpeg: true }).toBuffer();
      outMime = "image/jpeg";
    }
    if (outBuf.byteLength < image.byteLength || srcMime !== outMime) {
      tex.setImage(new Uint8Array(outBuf)).setMimeType(outMime);
      stats.reencoded++;
    }
  }
}

const rows = [];
let totalBefore = 0;
let totalAfter = 0;

for (const [file, cfg] of Object.entries(CONFIG)) {
  const srcPath = path.join(SRC, file);
  const outPath = path.join(OUT, file);
  const before = fs.statSync(srcPath).size;

  const doc = await io.read(srcPath);
  const rigBefore = nodeNames(doc).filter((n) => RIG_NODES.includes(n));
  const trisBefore = triCount(doc);

  const transforms = [dedup(), weld({ tolerance: 0.0002 })];
  if (cfg.ratio < 1) {
    transforms.push(
      simplify({ simplifier: MeshoptSimplifier, ratio: cfg.ratio, error: cfg.error, lockBorder: false })
    );
  }
  transforms.push(prune());
  await doc.transform(...transforms);

  const texStats = { reencoded: 0 };
  await normaliseTextures(doc, cfg, texStats);

  await doc.transform(
    quantize({
      quantizePosition: 14,
      quantizeNormal: 10,
      quantizeTexcoord: 12,
      quantizeColor: 12,
      quantizeWeight: 12,
    }),
    reorder({ encoder: MeshoptEncoder, target: "size" })
  );

  await io.write(outPath, doc);

  // validate the written file: rig intact + decodes cleanly
  const check = await io.read(outPath);
  const rigAfter = nodeNames(check).filter((n) => RIG_NODES.includes(n));
  const lost = rigBefore.filter((n) => !rigAfter.includes(n));
  const after = fs.statSync(outPath).size;
  const gz = zlib.gzipSync(fs.readFileSync(outPath), { level: 9 }).length;

  totalBefore += before;
  totalAfter += after;
  rows.push({ file, before, after, gz, trisBefore, trisAfter: triCount(check), lost });

  console.log(
    `${file.padEnd(24)} ${(before / 1e6).toFixed(2)}MB → ${(after / 1e6).toFixed(2)}MB ` +
    `(b64gz ${((Math.ceil(gz / 3) * 4) / 1e6).toFixed(2)}MB)  ` +
    `tris ${String(trisBefore).padStart(7)} → ${String(triCount(check)).padStart(7)}  ` +
    `tex~${texStats.reencoded}  rig:${lost.length ? "LOST " + lost.join(",") : "OK"}`
  );
}

const b64total = rows.reduce((sum, r) => sum + Math.ceil(r.gz / 3) * 4, 0);
console.log(`\nTOTAL raw ${(totalBefore / 1e6).toFixed(2)} MB → ${(totalAfter / 1e6).toFixed(2)} MB`);
console.log(`TOTAL embedded (gzip+base64) ≈ ${(b64total / 1e6).toFixed(2)} MB`);

const failures = rows.filter((r) => r.lost.length);
if (failures.length) {
  console.error("RIG NODES LOST:", failures.map((f) => `${f.file}: ${f.lost.join(",")}`).join("; "));
  process.exit(1);
}

// copy the non-GLB assets through untouched
for (const extra of ["track_meta.json", "cars_meta.json", "track_physics.bin"]) {
  fs.copyFileSync(path.join(SRC, extra), path.join(OUT, extra));
}
console.log("Copied track_meta.json, cars_meta.json, track_physics.bin");
