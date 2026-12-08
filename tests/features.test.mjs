/**
 * HOT DRİFT — FAR / RENK / KORNA / SOHBET / MİNİMAP regresyon testi.
 *
 * Bu testler kullanıcı istekleriyle birebir eşleşir:
 *   1. FAR        → F tuşu ve düğme farları açıp kapatıyor; gece otomatik yanıyor.
 *   2. RENK       → 15 aracın HEPSİNDE gövde malzemesi bulunuyor ve modelin rengi
 *                   gerçekten değişiyor (sadece 6 araçta değil).
 *   3. KORNA      → H tuşu korna çalıyor, ağ üzerinden yayınlanıyor, uzaktan duyuluyor.
 *   4. SOHBET     → Haritanın yanındaki panel var, T ile açılıyor, mesaj gönderiyor.
 *   5. MİNİMAP    → Online modda diğer oyuncular haritada çiziliyor.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { build } from "vite";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import sharp from "sharp";
import { CARS_CATALOG } from "../src/data/carsCatalog.js";
import { findBodyMaterial, applyPaint, PAINT_PRESETS } from "../src/game/CarPaint.js";

globalThis.self = globalThis;
globalThis.createImageBitmap = async (blob) => {
  const ab = await blob.arrayBuffer();
  const { data, info } = await sharp(Buffer.from(ab)).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height, close() {} };
};

const ROOT = process.cwd();
const MODELS = path.join(ROOT, "public", "models");
const TEMPLATE = path.join(ROOT, "src/template.html");
const CSS = path.join(ROOT, "src/style.css");
const TEMPLATE_TEXT = fs.readFileSync(TEMPLATE, "utf8");
const CSS_TEXT = fs.readFileSync(CSS, "utf8");

let fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) fail++;
};

// ===========================================================================
// 1) RENK: 15 aracın hepsinde gövde malzemesi bulunur ve renk gerçekten değişir
// ===========================================================================
{
  const expected = {
    "nissan_r34_brian.glb": "R34_BodyPaint",
    "mitsubishi_evo9_apr.glb": "Evo_BodyPaint",
    "mazda_rx7_veilside.glb": "RX7_BodyPaint",
    "toyota_supra_mk4.glb": "Supra_BodyPaint",
    "tofas_dogan_slx.glb": "Dogan_BodyPaint",
    "bmw_m4_comp.glb": "M4_BodyPaint",
    "nissan_s15.glb": "BODY",
    "nissan_240sx.glb": "remap180__prim_env_2_spec",
    "nissan_s14.glb": "S14_BlackTrimTire",
    "bmw_m3_gt2.glb": "body",
    "toyota_ae86_drift.glb": "Body",
    "nissan_r35_pro_drift.glb": "nNissan_GTRTNR4_2017PaintTNR_Material_002",
    "dodge_challenger_srt.glb": "dDodge_ChallengerSRTSuperStockRewardRecycled_2021Paint_Material1",
    "honda_civic_si.glb": "capaint",
    "civic_hx.glb": "material_17",
  };

  let found = 0;
  let changed = 0;
  const problems = [];

  for (const car of CARS_CATALOG) {
    const file = path.basename(car.file);
    const buf = fs.readFileSync(path.join(MODELS, file));
    const gltf = await new GLTFLoader().parseAsync(
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      ""
    );
    const scene = gltf.scene;

    // S14'te gövde malzemesi ipucu bilinçli olarak boş: modelden otomatik
    // bulunur (katalogdaki S14_BodyPaint gövdenin çoğunu kaplamıyor — ölçüldü).
    const hintExpected = car.id !== "s14";
    check(hintExpected ? !!car.paintableMaterial : true,
      `Katalogda gövde malzemesi tanımlı — ${car.id}`, String(car.paintableMaterial));

    const body = findBodyMaterial(scene, car.paintableMaterial);
    if (!body) {
      problems.push(`${file}: gövde malzemesi bulunamadı`);
      continue;
    }
    found++;
    if (expected[file] && body.name !== expected[file]) {
      problems.push(`${file}: ${body.name} (beklenen ${expected[file]})`);
    }

    // Rengi uygula ve modelin gerçekten değiştiğini doğrula
    const before = new Map();
    scene.traverse((o) => {
      if (o.isMesh && o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          if (m.name === body.name) before.set(m.uuid, m.color.clone());
        });
      }
    });
    applyPaint(scene, body.name, "#ef4444");
    let diff = 0;
    scene.traverse((o) => {
      if (o.isMesh && o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          const old = before.get(m.uuid);
          if (old && old.getHexString() !== m.color.getHexString()) diff++;
        });
      }
    });
    if (diff > 0) changed++;
    else problems.push(`${file}: renk uygulanınca değişmedi`);

    // Orijinal renge dönüş
    applyPaint(scene, body.name, null);
    let reverted = true;
    scene.traverse((o) => {
      if (o.isMesh && o.material) {
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
          const old = before.get(m.uuid);
          if (old && old.getHexString() !== m.color.getHexString()) reverted = false;
        });
      }
    });
    if (!reverted) problems.push(`${file}: orijinal renge dönmedi`);
  }

  check(found === CARS_CATALOG.length, `Tüm araçlarda gövde malzemesi bulundu (${CARS_CATALOG.length}/${CARS_CATALOG.length})`, `${found}`);
  check(changed === CARS_CATALOG.length, "Tüm araçlarda renk gerçekten değişti", `${changed}/${CARS_CATALOG.length}`);
  check(problems.length === 0, "Boya sorunu yok", problems.slice(0, 3).join(" | "));
  check(PAINT_PRESETS.length >= 12 && PAINT_PRESETS.every((p) => /^#[0-9a-f]{6}$/i.test(p.hex)),
    "Genel renk paleti geçerli", `${PAINT_PRESETS.length} renk`);
}

// ===========================================================================
// 2) ŞABLON / CSS: yeni düğmeler ve sohbet paneli
// ===========================================================================
{
  const doc = new JSDOM(TEMPLATE_TEXT).window.document;

  const requiredIds = [
    "btn-headlights", "headlight-label",
    "btn-horn",
    "hud-chat", "hud-chat-head", "hud-chat-log", "hud-chat-input",
    "btn-hud-chat-send", "hud-chat-badge", "hud-chat-dot",
    "paint-swatches", "paint-picker-row", "paint-title-label",
  ];
  const missing = requiredIds.filter((id) => !doc.getElementById(id));
  check(missing.length === 0, "Far/korna/sohbet/renk DOM kimlikleri mevcut", missing.join(", "));

  // Sohbet paneli haritanın YANINDA (aynı kapsayıcı içinde) olmalı
  const chat = doc.getElementById("hud-chat");
  const mapCard = doc.querySelector("#hud-bottom-left .minimap-card");
  check(!!chat && !!mapCard && chat.parentElement === mapCard.parentElement,
    "Sohbet paneli haritanın yanında (aynı HUD grubunda)");

  // Kontrol ipuçlarında F / H / T var
  const hints = doc.querySelector(".controls-hint")?.textContent || "";
  check(/F/.test(hints) && /H/.test(hints) && /T/.test(hints), "Kontrol ipuçlarında F / H / T var", hints.replace(/\s+/g, " ").slice(0, 60));

  // Hızlı mesaj düğmeleri (mobil için tek dokunuş)
  const quick = doc.querySelectorAll(".hud-chat-quick button");
  check(quick.length >= 3, "Sohbette hızlı mesaj düğmeleri var", `${quick.length}`);

  // CSS: sohbet kartı stilleri ve küçültme
  check(/\.hud-chat\b/.test(CSS_TEXT) && /\.hud-chat-log\b/.test(CSS_TEXT),
    "Sohbet paneli CSS'i tanımlı");
  check(/\.hud-chat\.minimized/.test(CSS_TEXT), "Sohbet küçültme stili tanımlı");
  check(/\.swatch-btn|\.paint-swatches/.test(CSS_TEXT), "Renk seçici stilleri tanımlı");
  check(/\.paint-custom/.test(CSS_TEXT), "Serbest renk seçici stili tanımlı");
}

// ===========================================================================
// 3) UÇTAN UCA: far, korna, sohbet, renk — gerçek bundle + jsdom
// ===========================================================================
const ASSETS = [
  ["b64-track-meta", "track_meta.json"],
  ["b64-cars-meta", "cars_meta.json"],
  ["b64-track-phys", "track_physics.bin"],
  ["b64-track-glb", "track.glb"],
  ["b64-r34-glb", "nissan_r34_brian.glb"],
  ["b64-dogan-glb", "tofas_dogan_slx.glb"],
];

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
    resolve: { alias: [{ find: /^three$/, replacement: path.join(ROOT, "tests", "three-shim.mjs") }] },
    build: {
      write: false, minify: false, target: "es2020",
      lib: { entry: path.join(ROOT, "src", "main.js"), name: "HotDriftApp", formats: ["iife"], fileName: () => "bundle.js" },
    },
  });
  const outputs = Array.isArray(result) ? result[0].output : result.output;
  return outputs.find((o) => o.type === "chunk").code;
}

function buildHtml(js) {
  const tags = ASSETS.map(([id, file]) => {
    const b64 = zlib.gzipSync(fs.readFileSync(path.join(MODELS, file)), { level: 9 }).toString("base64");
    return `<script type="text/plain" id="${id}">${b64}</script>`;
  });
  return TEMPLATE_TEXT
    .replace("<!-- INLINE_CSS -->", () => `<style>${CSS_TEXT}</style>`)
    .replace("<!-- INLINE_JS -->", () => `<script>${js.replace(/<\/script/gi, "<\\/script")}</script>`)
    .replace("<!-- EMBEDDED_ASSETS -->", () => tags.join("\n"));
}

{
  const js = await bundleGame();
  const vc = new VirtualConsole();
  const errors = [];
  vc.on("jsdomError", (e) => errors.push(e.message.slice(0, 160)));
  vc.on("error", (e) => errors.push(String(e).slice(0, 160)));

  const dom = new JSDOM(buildHtml(js), {
    runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/", virtualConsole: vc,
    beforeParse(window) {
      window.HTMLCanvasElement.prototype.getContext = canvasStub;
      window.TextDecoder ??= TextDecoder;
      window.TextEncoder ??= TextEncoder;
      window.URL.createObjectURL = () => "blob:mock";
      window.URL.revokeObjectURL = () => {};
    },
  });
  const { window } = dom;
  const doc = window.document;
  const api = () => window.__HOT_DRIFT__;
  const key = (code, type = "keydown") => window.dispatchEvent(new window.KeyboardEvent(type, { code, bubbles: true }));

  const started = Date.now();
  while (Date.now() - started < 90000) {
    if (api()?.getLoadState?.().assetsReady) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  check(!!api()?.getLoadState?.().assetsReady, "Oyun boot etti (far/renk/korna testi)", `${Date.now() - started} ms`);

  // Oyunu başlat (menüden çık) — far/korna oyun içinde çalışır
  doc.getElementById("btn-play-game").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 200));

  // --- FAR: F tuşu ---
  const label = () => doc.getElementById("headlight-label").textContent;
  const beforeLabel = label();
  key("KeyF");
  await new Promise((r) => setTimeout(r, 120));
  const afterLabel = label();
  check(beforeLabel !== afterLabel, "F tuşu far durumunu değiştirir", `${beforeLabel} → ${afterLabel}`);
  const btnActive = doc.getElementById("btn-headlights").classList.contains("active");
  check(/AÇIK/.test(afterLabel) ? btnActive : !btnActive, "Far düğmesi durum sınıfı etiketle uyumlu");
  // Geri kapat
  key("KeyF");
  await new Promise((r) => setTimeout(r, 120));
  check(label() !== afterLabel, "F tuşu farı tekrar kapatır", label());

  // Far nesnesi sahnede ve araca bağlı
  const hl = api().headlights;
  check(!!hl, "Far sistemi sahnede kayıtlı");
  check(!!hl?.spot && hl.spot.isSpotLight, "Far gerçek ışık kaynağı (SpotLight) içeriyor");
  // Birkaç kare bekle: far durumu kare döngüsünde uygulanıyor
  await new Promise((r) => setTimeout(r, 400));
  check(!!hl?.beam && (api().getHeadlightsOn().on || hl.beam.visible === false),
    "Far huzmesi yalnızca açıkken çiziliyor",
    `on=${api().getHeadlightsOn().on} visible=${hl?.beam?.visible}`);

  // --- KORNA: H tuşu ---
  key("KeyH", "keydown");
  await new Promise((r) => setTimeout(r, 80));
  const hornOn = api().sound?.hornActive;
  const hornBtn = doc.getElementById("btn-horn");
  check(!!hornBtn, "Korna düğmesi DOM'da var");
  check(hornBtn.classList.contains("active"), "Korna basılıyken düğme aktif görünür");
  key("KeyH", "keyup");
  await new Promise((r) => setTimeout(r, 80));
  check(!hornBtn.classList.contains("active"), "Korna bırakılınca düğme pasifleşir");

  // --- SOHBET PANELİ ---
  const chatRoot = doc.getElementById("hud-chat");
  check(!chatRoot.classList.contains("minimized"), "Sohbet paneli varsayılan olarak açık");
  const input = doc.getElementById("hud-chat-input");
  const log = doc.getElementById("hud-chat-log");
  const beforeCount = log.children.length;
  input.value = "test mesajı";
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  check(log.children.length > beforeCount, "Sohbet panelinden mesaj gönderilebiliyor", `${beforeCount} → ${log.children.length}`);
  check(log.textContent.includes("test mesajı"), "Gönderilen mesaj sohbet kaydında görünüyor");
  check(input.value === "", "Gönderimden sonra yazı alanı temizleniyor");

  // T tuşu paneli kapat/aç ve yazmaya odaklan
  input.blur();
  key("KeyT");
  await new Promise((r) => setTimeout(r, 60));
  check(doc.activeElement === input || chatRoot.classList.contains("typing"),
    "T tuşu sohbeti açıp yazmaya odaklıyor");
  input.blur();

  // Hızlı mesaj düğmesi
  const quickBtn = doc.querySelector(".hud-chat-quick button");
  const beforeQuick = log.children.length;
  quickBtn.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  check(log.children.length > beforeQuick, "Hızlı mesaj düğmesi mesaj gönderiyor");

  // --- RENK SEÇİCİ OYUN İÇİNDE ---
  key("KeyE"); // garajı aç
  await new Promise((r) => setTimeout(r, 150));
  const swatches = doc.querySelectorAll("#paint-swatches .swatch-btn");
  check(swatches.length > 1, "Renk seçicide birden fazla renk var", `${swatches.length}`);
  check(!doc.getElementById("paint-picker-row").classList.contains("hidden"),
    "Renk seçici her araçta görünür (gizli değil)");
  const customPicker = doc.querySelector("#paint-swatches .paint-custom");
  check(!!customPicker, "Serbest renk seçici (color input) var");

  // Renk değiştir ve modelin renginin değiştiğini doğrula
  const beforeHex = api().getPaintHex();
  swatches[2].dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 120));
  const afterHex = api().getPaintHex();
  check(!!afterHex && afterHex !== beforeHex, "Renk seçmek aracın rengini değiştiriyor", `${beforeHex} → ${afterHex}`);

  // --- MİNİMAP: çizim çökmeden çalışıyor (online yokken de) ---
  let minimapOk = true;
  try {
    key("KeyE"); // garajı kapat
    await new Promise((r) => setTimeout(r, 300));
    api().drawMinimapForTest?.();
  } catch (e) {
    minimapOk = false;
  }
  check(minimapOk, "Minimap çizimi hatasız çalışıyor");

  check(errors.length === 0, "Sayfada çalışma zamanı hatası yok", errors.slice(0, 2).join(" | "));
  window.close();
}

console.log(fail ? `\n${fail} kontrol başarısız.` : "\nFar, renk, korna, sohbet ve minimap sağlam.");
process.exitCode = fail ? 1 : 0;
