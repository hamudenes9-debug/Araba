import fs from "fs";
import path from "path";
import zlib from "zlib";
import { build } from "vite";

const ROOT = process.cwd();
const MODELS_DIR = path.join(ROOT, "public", "models");

async function buildSingleHtml() {
  console.log("1/3 Bundling Three.js + HOT DRİFT JS into a single IIFE bundle...");
  const result = await build({
    configFile: false,
    logLevel: "warn",
    build: {
      write: false,
      minify: true,
      // peerjs → tarayıcıda WebRTC/PeerJS; Node hedefli paketleri (ws, wrtc) çekmesin
      target: "es2020",
      lib: {
        entry: path.join(ROOT, "src", "main.js"),
        name: "HotDriftApp",
        formats: ["iife"],
        fileName: () => "bundle.js",
      },
    },
  });

  const outputs = Array.isArray(result) ? result[0].output : result.output;
  const jsChunk = outputs.find((o) => o.type === "chunk");
  if (!jsChunk) throw new Error("Failed to produce JS bundle chunk");

  // Escape any accidental </script sequences inside minified JS
  const safeJs = jsChunk.code.replace(/<\/script/gi, "<\\/script");
  const cssText = fs.readFileSync(path.join(ROOT, "src", "style.css"), "utf8");
  const templateHtml = fs.readFileSync(path.join(ROOT, "src", "template.html"), "utf8");

  console.log("2/3 Compressing & Base64-embedding 3D track, cars & physics...");
  const assetList = [
    ["b64-track-meta", "track_meta.json"],
    ["b64-cars-meta", "cars_meta.json"],
    ["b64-track-phys", "track_physics.bin"],
    ["b64-track-glb", "track.glb"],
    ["b64-r34-glb", "nissan_r34_brian.glb"],
    ["b64-evo9-glb", "mitsubishi_evo9_apr.glb"],
    ["b64-rx7-glb", "mazda_rx7_veilside.glb"],
    ["b64-supra-glb", "toyota_supra_mk4.glb"],
    ["b64-dogan-glb", "tofas_dogan_slx.glb"],
    ["b64-m4-glb", "bmw_m4_comp.glb"],
    ["b64-s15-glb", "nissan_s15.glb"],
    ["b64-240sx-glb", "nissan_240sx.glb"],
    ["b64-s14-glb", "nissan_s14.glb"],
    ["b64-bmw-glb", "bmw_m3_gt2.glb"],
    ["b64-r35-glb", "nissan_r35_pro_drift.glb"],
    ["b64-challenger-glb", "dodge_challenger_srt.glb"],
    ["b64-civic-glb", "honda_civic_si.glb"],
    ["b64-ae86-glb", "toyota_ae86_drift.glb"],
    ["b64-civic-hx-glb", "civic_hx.glb"],
  ];

  const embeddedTags = [];
  for (const [domId, fileName] of assetList) {
    const raw = fs.readFileSync(path.join(MODELS_DIR, fileName));
    const gz = zlib.gzipSync(raw, { level: 9 });
    const b64 = gz.toString("base64");
    console.log(`   Embedded ${fileName.padEnd(20)} -> ${(b64.length / 1e6).toFixed(2)} MB (gzip+b64)`);
    embeddedTags.push(`<script type="text/plain" id="${domId}">${b64}</script>`);
  }

  console.log("3/3 Writing standalone single-file HOT_DRIFT.html & index.html...");
  const finalHtml = templateHtml
    .replace("<!-- INLINE_CSS -->", () => `<style>\n${cssText}\n</style>`)
    .replace("<!-- EMBEDDED_ASSETS -->", () => embeddedTags.join("\n"))
    .replace("<!-- INLINE_JS -->", () => `<script>\n${safeJs}\n</script>`);

  const outHotDrift = path.join(ROOT, "HOT_DRIFT.html");
  fs.writeFileSync(outHotDrift, finalHtml, "utf8");
  console.log(`Done! Standalone HOT_DRIFT.html size: ${(fs.statSync(outHotDrift).size / 1e6).toFixed(2)} MB`);

  // --- Geliştirme / önizleme sürümü -------------------------------------
  // Aynı oyun, ama 3D varlıklar HTML'e gömülmez: tarayıcı bunları ./models/
  // üzerinden ayrı ayrı (paralel, önbelleklenebilir) indirir. Böylece canlı
  // önizlemede ilk açılış çok daha hızlı olur ve dev sunucu 12 MB'lık tek
  // dosyayı her seferinde yeniden göndermek zorunda kalmaz.
  const devHtml = templateHtml
    .replace("<!-- INLINE_CSS -->", () => `<style>\n${cssText}\n</style>`)
    .replace("<!-- EMBEDDED_ASSETS -->", () => "")
    .replace("<!-- INLINE_JS -->", () => `<script>\n${safeJs}\n</script>`)
    .replace('<meta name="hot-drift-assets" content="embedded" />', '<meta name="hot-drift-assets" content="external" />');
  fs.writeFileSync(path.join(ROOT, "index.html"), devHtml, "utf8");
  console.log(`Done! Dev/preview index.html size: ${(fs.statSync(path.join(ROOT, "index.html")).size / 1e6).toFixed(2)} MB (varlıklar ./models/ altından)`);
}

buildSingleHtml().catch((err) => {
  console.error(err);
  process.exit(1);
});
