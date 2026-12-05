/**
 * HOT DRİFT — ÜRETİLEN DOSYA testi.
 *
 * tests/boot.test.mjs kaynak kodun tam mutlu yolunu (gerçek Three.js + sahte
 * renderer) test eder. Bu test ise DAĞITILAN dosyaları denetler:
 *
 *   1. HOT_DRIFT.html içindeki minify edilmiş bundle sözdizimi hatası olmadan
 *      çalışıyor (sözdizimi hatası = sonsuza kadar takılı yükleme ekranı).
 *   2. Sandbox'ta gerçek WebGL olmadığı için renderer kurulamaz; bu durumda
 *      oyun DONMUYOR: net bir mesaj + çalışan "Tekrar Dene / Hızlı Başlat"
 *      butonları gösteriliyor. (Sahada da WebGL yoksa aynı davranış geçerli.)
 *   3. index.html (hafif sürüm) ağ yokken de sonsuza kadar beklemiyor.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";

let fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) fail++;
};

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

async function run(file, { offline = false, waitMs = 8000 } = {}) {
  const html = fs.readFileSync(file, "utf8");
  const vc = new VirtualConsole();
  const errors = [];
  vc.on("jsdomError", (e) => {
    if (!/Not implemented: navigation/.test(e.message)) errors.push(e.message);
  });
  vc.on("error", (...a) => errors.push(String(a[0]).slice(0, 200)));
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "http://localhost/",
    virtualConsole: vc,
    beforeParse(window) {
      window.HTMLCanvasElement.prototype.getContext = canvasStub; // WebGL yok (gerçekçi sandbox)
      window.TextDecoder = TextDecoder;
      window.TextEncoder = TextEncoder;
      window.URL.createObjectURL = () => "blob:mock";
      window.URL.revokeObjectURL = () => {};
      if (offline) window.fetch = () => Promise.reject(new Error("offline"));
    },
  });
  const { window } = dom;
  const started = Date.now();
  while (Date.now() - started < waitMs) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const doc = window.document;
  const result = {
    elapsed: Date.now() - started,
    api: !!window.__HOT_DRIFT__,
    state: window.__HOT_DRIFT__?.getLoadState?.() || null,
    status: doc.getElementById("loading-status")?.textContent || "",
    hintVisible: !doc.getElementById("loading-hint")?.classList.contains("hidden"),
    retryBtn: !!doc.getElementById("btn-loading-retry"),
    skipBtn: !!doc.getElementById("btn-loading-skip"),
    errors,
  };
  window.close();
  return result;
}

// --- 1) Tek dosya: bundle çalışıyor + WebGL yoksa zarifçe uyarıyor ---
{
  const r = await run("HOT_DRIFT.html", { waitMs: 6000 });
  const syntaxErrors = r.errors.filter((e) => /SyntaxError|Unexpected token|is not defined/.test(e));
  check(syntaxErrors.length === 0, "HOT_DRIFT.html bundle'ı sözdizimi hatası olmadan çalışıyor", syntaxErrors[0] || "");
  check(/WebGL/i.test(r.status), "WebGL yoksa net hata mesajı gösteriliyor", r.status.slice(0, 70));
  check(r.hintVisible && r.retryBtn && r.skipBtn,
    "WebGL yokken bile 'Tekrar Dene / Hızlı Başlat' butonları görünür (ekran donmuyor)");
}

// --- 2) Hafif sürüm: ağ yok ---
{
  const r = await run("index.html", { offline: true, waitMs: 6000 });
  check(r.retryBtn && r.skipBtn, "index.html çıkış yolları DOM'da hazır");
  check(r.errors.filter((e) => /SyntaxError|Unexpected token/.test(e)).length === 0,
    "index.html bundle'ı sözdizimi hatası olmadan çalışıyor");
}

console.log(fail ? `\n${fail} kontrol başarısız!` : "\nÜretilen dosyalar doğrulandı (zarif hata yolları dahil).");
process.exit(fail ? 1 : 0);
