/**
 * HOT DRİFT — uçtan uca "yükleme ekranında takılma" regresyon testi.
 *
 * Gerçek üretim kodunu (src/main.js + assetLoader.js + fizik/UI/multiplayer
 * modülleri) jsdom içinde çalıştırır. Sadece GPU'ya bağlı sınıflar (WebGLRenderer,
 * PMREMGenerator) test şimi ile değiştirilir; Three.js'in geri kalanı gerçektir.
 *
 * Senaryolar:
 *   1. Gömülü (tek dosya HTML) mutlu yol → menü + katalogdaki tüm araçlar
 *   2. Gömülü etiketler HİÇ yok + ağ yok → sonsuz bekleme olmadan çıkış yolu
 *   3. Bozuk GLB → yedek model ile oyun yine açılır
 *   4. Eski tarayıcı (createImageBitmap yok) → yine açılır
 */
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { build } from "vite";

const ROOT = process.cwd();
const MODELS = path.join(ROOT, "public", "models");
const TEMPLATE = path.join(ROOT, "src", "template.html");

const ASSETS = [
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
];

function log(ok, label, extra = "") {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) process.exitCode = 1;
}

const canvasStub = () => ({
  createRadialGradient: () => ({ addColorStop() {} }),
  createLinearGradient: () => ({ addColorStop() {} }),
  fillRect() {}, clearRect() {}, beginPath() {}, arc() {}, closePath() {},
  fill() {}, stroke() {}, moveTo() {}, lineTo() {}, save() {}, restore() {},
  translate() {}, rotate() {}, scale() {}, setTransform() {}, setLineDash() {},
  setAttribute() {}, measureText: () => ({ width: 10 }), fillText() {},
  roundRect() {}, drawImage() {}, putImageData() {},
  getImageData: () => ({ data: new Uint8Array(4) }),
});

async function bundleGame() {
  const result = await build({
    configFile: false,
    logLevel: "error",
    resolve: {
      alias: [{ find: /^three$/, replacement: path.join(ROOT, "tests", "three-shim.mjs") }],
    },
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.join(ROOT, "src", "main.js"),
        name: "HotDriftApp",
        formats: ["iife"],
        fileName: () => "bundle.js",
      },
    },
  });
  const outputs = Array.isArray(result) ? result[0].output : result.output;
  return outputs.find((o) => o.type === "chunk").code;
}

function buildHtml(js, { embedAssets = true, corrupt = [] } = {}) {
  const css = fs.readFileSync(path.join(ROOT, "src", "style.css"), "utf8");
  let html = fs.readFileSync(TEMPLATE, "utf8");
  const tags = [];
  for (const [id, file] of ASSETS) {
    const raw = corrupt.includes(file)
      ? Buffer.from("<bu bozuk bir glb>", "utf8")
      : fs.readFileSync(path.join(MODELS, file));
    const b64 = zlib.gzipSync(raw, { level: 9 }).toString("base64");
    tags.push(`<script type="text/plain" id="${id}">${b64}</script>`);
  }
  return html
    .replace("<!-- INLINE_CSS -->", () => `<style>${css}</style>`)
    .replace("<!-- INLINE_JS -->", () => `<script>${js.replace(/<\/script/gi, "<\\/script")}</script>`)
    .replace("<!-- EMBEDDED_ASSETS -->", () => (embedAssets ? tags.join("\n") : ""));
}

function makeDom(html, { offline = false, legacyBrowser = false, quiet = true } = {}) {
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => {
    if (!quiet) console.log("   [jsdomError]", e.message);
  });
  vc.on("error", (e) => {
    if (!quiet) console.log("   [page error]", String(e).slice(0, 300));
  });
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "http://localhost/",
    virtualConsole: vc,
    beforeParse(window) {
      window.HTMLCanvasElement.prototype.getContext = canvasStub;
      // jsdom bu API'leri sağlamıyor (gerçek tarayıcılarda vardır)
      if (!window.TextDecoder) window.TextDecoder = TextDecoder;
      if (!window.TextEncoder) window.TextEncoder = TextEncoder;
      if (!window.URL.createObjectURL) window.URL.createObjectURL = () => "blob:mock";
      if (!window.URL.revokeObjectURL) window.URL.revokeObjectURL = () => {};
      if (legacyBrowser) {
        delete window.createImageBitmap;
        Object.defineProperty(window, "createImageBitmap", { value: undefined, configurable: true });
      }
      if (offline) {
        window.fetch = () => Promise.reject(new Error("offline (test)"));
      }
    },
  });
  return dom;
}

async function waitForReady(window, maxWaitMs) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    const api = window.__HOT_DRIFT__;
    if (api?.getLoadState?.().assetsReady) return { api, elapsed: Date.now() - started };
    await new Promise((r) => setTimeout(r, 50));
  }
  return { api: window.__HOT_DRIFT__ || null, elapsed: Date.now() - started };
}

const js = await bundleGame();
console.log("Bundle hazır.\n");

// ---------- 1) Gömülü mutlu yol ----------
{
  const dom = makeDom(buildHtml(js));
  const { window } = dom;
  const { api, elapsed } = await waitForReady(window, 90000);
  const state = api?.getLoadState?.();
  const menuOpen = !window.document.getElementById("main-menu").classList.contains("hidden");
  const barWidth = window.document.getElementById("loading-bar").style.width;
  const percent = window.document.getElementById("loading-percent").textContent;

  // Mağaza ekonomisi: başlangıçta yalnızca hediye araç sahipli. Kalan 9 aracı
  // test için satın al (yeterli para ver) ve sonra yüklenebildiklerini say.
  let loadedCars = 0;
  if (api) {
    api.wallet.addMoney(50_000_000);
    for (let i = 0; i < api.catalog.length; i++) {
      try {
        const car = api.catalog?.[i];
        if (car && !api.wallet.owns(car.id)) api.wallet.buy(car.id, car.price);
        const ok = await api.selectCarByIndex(i, { silent: true });
        if (ok) loadedCars++;
      } catch (err) {
        console.log(`   araç ${i}:`, err.message);
      }
    }
  }
  log(!!api, "Oyun motoru boot etti (gömülü mod)");
  log(!!state?.assetsReady, "assetsReady = true", `${elapsed} ms`);
  log(menuOpen, "Ana menü açıldı (PC / MOBİL seçimi)");
  log(barWidth === "100%" && percent === "%100", "İlerleme çubuğu %100", `${barWidth} / ${percent}`);
  log(
    loadedCars === (api?.catalog?.length || 0),
    "Tüm araçlar yüklendi",
    `${loadedCars}/${api?.catalog?.length ?? "?"}`
  );
  log(elapsed < 30000, "Boot < 30 sn", `${(elapsed / 1000).toFixed(1)} sn`);
  window.close();
}

// ---------- 2) Eski tarayıcı: createImageBitmap yok ----------
{
  const dom = makeDom(buildHtml(js), { legacyBrowser: true });
  const { window } = dom;
  const { api, elapsed } = await waitForReady(window, 90000);
  log(!!api?.getLoadState?.().assetsReady, "createImageBitmap olmadan da açıldı", `${elapsed} ms`);
  window.close();
}

// ---------- 3) Bozuk GLB'ler → yedek model ----------
{
  const dom = makeDom(buildHtml(js, { corrupt: ["track.glb", "nissan_r34_brian.glb"] }));
  const { window } = dom;
  const { api, elapsed } = await waitForReady(window, 90000);
  const menuOpen = !window.document.getElementById("main-menu").classList.contains("hidden");
  log(!!api?.getLoadState?.().assetsReady, "Bozuk GLB'lerle de oyun açıldı (yedek model)", `${elapsed} ms`);
  log(menuOpen, "Bozuk GLB'lerde ana menü açıldı");
  window.close();
}

// ---------- 4) Gömülü etiket yok + ağ yok → sonsuz bekleme YOK ----------
{
  const dom = makeDom(buildHtml(js, { embedAssets: false }), { offline: true });
  const { window } = dom;
  const started = Date.now();
  let hintVisible = false;
  while (Date.now() - started < 120000) {
    const hint = window.document.getElementById("loading-hint");
    if (hint && !hint.classList.contains("hidden")) {
      hintVisible = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  log(
    hintVisible,
    "Hiçbir varlık yüklenemezse 'Tekrar Dene / Hızlı Başlat' görünür (ekran donmaz)",
    `${((Date.now() - started) / 1000).toFixed(1)} sn`
  );
  window.close();
}

console.log("\nTest tamamlandı.");
process.exit(process.exitCode || 0);
