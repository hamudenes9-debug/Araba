#!/usr/bin/env node
/**
 * HOT DRİFT — Araç modeli QA render'ı.
 *
 * Oyunun kendi yazılım rasterleştiricisiyle (scripts/lib/raster.mjs) bir aracı
 * 4 farklı açıdan çizer: 3/4 ön, yan, üst, tekerlek yakın planı. Yeni model
 * entegrasyonunda ölçek, yere oturma, tekerlek pivotu ve doku doğrulaması için.
 *
 * Kullanım:
 *   node scripts/render_car.mjs public/models/honda_civic_si.glb [--out preview_car.png]
 *   node scripts/render_car.mjs --all          (katalogdaki tüm araçlar)
 *   node scripts/render_car.mjs a.glb b.glb c.glb --out montaj.png
 */
import fs from "fs";
import path from "path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import sharp from "sharp";
import { Framebuffer, collectMeshes, rasterize, prepareTexture } from "./lib/raster.mjs";
import { CARS_CATALOG } from "../src/data/carsCatalog.js";

globalThis.self = globalThis;
// GLTFLoader dokuları ImageBitmap üzerinden okur; headless'ta sharp ile taklit et
globalThis.createImageBitmap = async (blob) => {
  const ab = await blob.arrayBuffer();
  const { data, info } = await sharp(Buffer.from(ab)).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height, close() {} };
};

const argv = process.argv.slice(2);
const outIdx = argv.indexOf("--out");
const OUT = outIdx >= 0 ? argv[outIdx + 1] : "preview_car.png";
const all = argv.includes("--all");
const files = all
  ? CARS_CATALOG.filter((c) => !c.procedural).map((c) => path.join("public/models", path.basename(c.file)))
  : argv.filter((a) => a.endsWith(".glb"));

if (!files.length) {
  console.error("Kullanım: node scripts/render_car.mjs <model.glb>|--all [--out x.png]");
  process.exit(1);
}

const loader = new GLTFLoader();
const parse = (ab) => new Promise((res, rej) => loader.parse(ab, "", res, rej));
/** render_video.mjs ile aynı: dokusu varsa ortalama rengini kullan (doku tinti) */
function materialColor(_obj, mat) {
  if (mat?.map) {
    const tex = prepareTexture(mat.map, 24);
    if (tex) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < tex.data.length; i += 4) { r += tex.data[i]; g += tex.data[i + 1]; b += tex.data[i + 2]; n++; }
      n = n || 1;
      return (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n);
    }
  }
  if (mat?.color) return (Math.round(mat.color.r * 255) << 16) | (Math.round(mat.color.g * 255) << 8) | Math.round(mat.color.b * 255);
  return 0xb4b4b8;
}

const W = 420, H = 320;
/** Kamera: araba merkezine bakar (forward = +z, çünkü oyun gövdeyi öyle çeviriyor) */
function camAt(pos, target, fov = 34) {
  const cam = new THREE.PerspectiveCamera(fov, W / H, 0.1, 100);
  cam.position.copy(pos);
  cam.lookAt(target);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

const tiles = [];
let summary = [];

for (const file of files) {
  if (!fs.existsSync(file)) {
    console.warn(`! ${file} yok`);
    continue;
  }
  const buf = fs.readFileSync(file);
  const gltf = await parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const meshes = collectMeshes(scene, { colorOf: materialColor, maxTexture: 512 });
  for (const m of meshes) m.nodeMatrixWorld = m.matrixWorld.clone();

  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const rig = ["Steer_FL", "Steer_FR", "Spin_FL", "Spin_FR", "Spin_RL", "Spin_RR"].filter((n) => !scene.getObjectByName(n));
  summary.push(
    `${path.basename(file)}: ${size.x.toFixed(2)}×${size.y.toFixed(2)}×${size.z.toFixed(2)} m` +
    ` • min y ${box.min.y.toFixed(2)} • ${meshes.length} mesh • rig ${rig.length ? "EKSİK " + rig.join(",") : "OK"}`
  );

  const target = new THREE.Vector3(center.x, size.y * 0.45, center.z);
  const d = Math.max(size.x, size.z) * 1.35;
  const wheel = scene.getObjectByName("Spin_FL");
  const wpos = wheel ? new THREE.Vector3().setFromMatrixPosition(wheel.matrixWorld) : new THREE.Vector3();
  const views = [
    camAt(new THREE.Vector3(d * 0.8, d * 0.42, -d * 0.85).add(target), target),
    camAt(new THREE.Vector3(d * 1.5, size.y * 0.55, 0).add(target), target),
    camAt(new THREE.Vector3(center.x + 0.01, size.y * 4.5, center.z).add(new THREE.Vector3(0, 0, 0)), new THREE.Vector3(center.x, 0, center.z)),
    camAt(new THREE.Vector3(wpos.x + 2.2, wpos.y + 1.1, wpos.z - 2.2), wpos),
  ];

  for (const cam of views) {
    const fb = new Framebuffer(W, H);
    fb.clear([0.10, 0.16, 0.30], [0.55, 0.65, 0.78]);
    rasterize(fb, meshes, cam, {
      ambient: 0.62,
      sun: new THREE.Vector3(-0.35, 0.8, 0.48).normalize(),
      fog: { color: [0.7, 0.78, 0.9], near: 200, far: 900 },
    });
    // tonmap + gamma (render_video.mjs ile aynı bakış)
    const raw = Buffer.allocUnsafe(W * H * 3);
    for (let i = 0; i < W * H * 3; i++) {
      const v = Math.pow(fb.color[i] > 0 ? fb.color[i] / (fb.color[i] + 1) : 0, 0.4545);
      raw[i] = Math.min(255, Math.max(0, Math.round(v * 255)));
    }
    const png = await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
    tiles.push(png);
  }
}

const cols = 4;
const rows = Math.ceil(tiles.length / cols);
const canvasW = W * cols + 8 * (cols - 1);
const canvasH = H * rows + 8 * (rows - 1);
await sharp({ create: { width: canvasW, height: canvasH, channels: 3, background: "#0b1220" } })
  .composite(tiles.map((t, i) => ({ input: t, left: (i % cols) * (W + 8), top: Math.floor(i / cols) * (H + 8) })))
  .png()
  .toFile(OUT);
console.log(summary.join("\n"));
console.log(`→ ${OUT}`);
