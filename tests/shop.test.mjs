/**
 * HOT DRİFT — Ana menü + Mağaza + Ekonomi regresyon testi.
 *
 * Üç katman:
 *   1. Ekonomi birim testleri (Wallet): para, satın alma, kod kullanımı,
 *      kalıcılık (localStorage) ve bozuk kayıt koruması.
 *   2. Şablon/CSS denetimi: mağaza DOM kimlikleri var mı, multiplayer
 *      kalıntısı (mp-*, #mp-*, "Multiplayer" metni) kaldı mı?
 *   3. Uçtan uca (jsdom + gerçek bundle): ana menüde MAĞAZA'ya bas, HOT kodunu
 *      gir, para 10.000.000 ₺ olsun, araç satın al ve garaja eklensin.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { build } from "vite";
import { Wallet, STARTING_MONEY, STARTER_CAR_ID, SAVE_KEY, normalizeCode } from "../src/game/Economy.js";
import { CARS_CATALOG } from "../src/data/carsCatalog.js";

const ROOT = process.cwd();
const MODELS = path.join(ROOT, "public", "models");
const TEMPLATE = path.join(ROOT, "src", "template.html");
const CSS = path.join(ROOT, "src", "style.css");
const ALL_IDS = CARS_CATALOG.map((c) => c.id);

let fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) fail++;
};

// --- Sahte localStorage (Node'da window yok) -------------------------------
function installFakeStorage() {
  const store = new Map();
  globalThis.window = globalThis;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

const makeWallet = () => new Wallet({ allCarIds: ALL_IDS, freeCarIds: [STARTER_CAR_ID] });

// ---------- 1) Ekonomi birim testleri ----------
{
  installFakeStorage();
  localStorage.clear();

  check(CARS_CATALOG.every((c) => typeof c.price === "number"), "Katalogdaki her aracın fiyatı var");
  check(CARS_CATALOG.every((c) => !!c.tier), "Katalogdaki her aracın sınıf etiketi var");
  check(CARS_CATALOG.filter((c) => c.price === 0).length === 1, "Tam olarak 1 araç hediye (başlangıç aracı)");
  check(CARS_CATALOG.find((c) => c.id === STARTER_CAR_ID)?.price === 0, "Başlangıç aracı = fiyatı 0 olan araç");

  const w = makeWallet();
  check(w.money === STARTING_MONEY, "Başlangıç parası doğru", `${w.money} ₺`);
  check(w.owns(STARTER_CAR_ID), "Başlangıçta 1 araç verildi", STARTER_CAR_ID);
  check(w.owned.size === 1, "Başlangıçta yalnızca 1 araç sahipli", `${w.owned.size}`);
  check(w.activeCarId === STARTER_CAR_ID, "Başlangıç aracı aktif araç");

  // Yetersiz para ile satın alma reddedilir ve para değişmez
  const r34 = CARS_CATALOG.find((c) => c.id === "r34");
  const before = w.money;
  const poor = w.buy(r34.id, r34.price);
  check(!poor.ok && poor.reason === "Yetersiz para", "Parası yetmeyince satın alma reddedilir", poor.reason);
  check(w.money === before, "Başarısız satın alma parayı düşürmez", `${w.money} ₺`);
  check(!w.owns(r34.id), "Başarısız satın alma aracı açmaz");
  check(typeof poor.missing === "number" && poor.missing === r34.price - before, "Eksik para miktarı bildirilir", `${poor.missing} ₺`);

  // HOT kodu 10.000.000 ₺ verir, ikinci kez verilmez
  const code1 = w.redeemCode("hot");
  check(code1.ok && code1.money === 10_000_000, "HOT kodu 10.000.000 ₺ verir (küçük harf de kabul)", String(code1.money));
  check(w.money === before + 10_000_000, "Para koda göre arttı", `${w.money.toLocaleString("tr-TR")} ₺`);
  const code2 = w.redeemCode("HOT");
  check(!code2.ok && code2.reason === "Bu kod zaten kullanıldı", "HOT kodu ikinci kez kullanılamaz", code2.reason);
  check(w.redeemCode("YOKBOYLE").reason === "Geçersiz kod", "Geçersiz kod reddedilir");
  check(w.redeemCode("   ").reason === "Kod boş", "Boş kod reddedilir");
  check(normalizeCode(" hot ") === "HOT" && normalizeCode("h-o t") === "HOT", "Kod normalize (boşluk/tire) çalışıyor");

  // ALL kodu 100.000.000 ₺ verir
  const allCode = w.redeemCode("all");
  check(allCode.ok && allCode.money === 100_000_000, "ALL kodu 100.000.000 ₺ verir", String(allCode.money));
  check(!w.redeemCode("ALL").ok, "ALL kodu ikinci kez kullanılamaz");

  // Parayla satın alma
  const moneyBefore = w.money;
  const buy = w.buy(r34.id, r34.price);
  check(buy.ok && buy.spent === r34.price, "Yeterli parayla araç satın alındı", `${r34.price.toLocaleString("tr-TR")} ₺`);
  check(w.money === moneyBefore - r34.price, "Satın alma parayı düştü", `${w.money.toLocaleString("tr-TR")} ₺`);
  check(w.owns(r34.id), "Satın alınan araç garaja eklendi");
  check(w.activeCarId === r34.id, "Satın alınan araç otomatik seçildi");
  check(w.buy(r34.id, r34.price).reason === "Bu araç zaten garajında", "Aynı araç iki kez satın alınamaz");

  // Seçim yalnızca sahip olunanlarda
  check(w.selectCar(STARTER_CAR_ID).ok, "Sahip olunan araç seçilebilir");
  check(!w.selectCar("evo9").ok, "Sahip olunmayan araç seçilemez");

  // Kalıcılık: aynı depodan yeni cüzdan → aynı durum
  const w2 = makeWallet();
  check(w2.money === w.money, "Para localStorage'dan geri yüklendi", `${w2.money.toLocaleString("tr-TR")} ₺`);
  check(w2.owns(r34.id) && w2.owns(STARTER_CAR_ID), "Sahip olunan araçlar geri yüklendi");
  check(w2.redeemed.has("HOT"), "Kullanılan kod kaydedildi (tekrar kullanılamaz)");
  check(w2.activeCarId === w.activeCarId, "Aktif araç geri yüklendi");

  // Bozuk kayıt → çökmeden başlangıç durumu
  localStorage.setItem(SAVE_KEY, "{ bu json değil");
  const wBroken = makeWallet();
  check(wBroken.money === STARTING_MONEY && wBroken.owns(STARTER_CAR_ID), "Bozuk kayıt çökmeden başlangıç durumuna döner");

  // Eski kayıtta başlangıç aracı yoksa yine de eklenir
  localStorage.setItem(SAVE_KEY, JSON.stringify({ money: 1234, owned: [], redeemed: [], activeCarId: null }));
  const wEmpty = makeWallet();
  check(wEmpty.owns(STARTER_CAR_ID) && wEmpty.money === 1234, "Kaysız kayıtta başlangıç aracı geri verilir");

  // onChange dinleyicisi tetiklenir
  installFakeStorage();
  localStorage.clear();
  const w3 = makeWallet();
  let events = 0;
  w3.onChange(() => events++);
  w3.redeemCode("HOT");
  w3.buy("240sx", 420000);
  check(events === 2, "onChange her para/araç değişiminde tetiklendi", `${events}`);

  // Depolama yoksa oyun çökmez (gizli sekme / iframe senaryosu)
  delete globalThis.localStorage;
  const wNoStore = makeWallet();
  check(!wNoStore.persistent && wNoStore.redeemCode("HOT").ok, "localStorage yokken de oyun çalışır (bellekte)");
  installFakeStorage();
  localStorage.clear();
}

// ---------- 2) Şablon & CSS denetimi ----------
{
  const template = fs.readFileSync(TEMPLATE, "utf8");
  const css = fs.readFileSync(CSS, "utf8");
  const doc = new JSDOM(template).window.document;

  const requiredIds = [
    "main-menu", "btn-garage-menu", "btn-play-game", "btn-open-shop-2", "btn-open-shop",
    "shop-modal", "shop-cars", "shop-money", "shop-code-input",
    "btn-redeem-code", "shop-code-msg", "btn-close-shop",
    "menu-money", "menu-garage-count", "hud-money", "hud-session-earn",
    "btn-choose-pc", "btn-choose-mobile", "garage-modal",
  ];
  const missing = requiredIds.filter((id) => !doc.getElementById(id));
  check(missing.length === 0, "Mağaza/menü DOM kimliklerinin hepsi mevcut", missing.join(", "));

  const menuText = (id) => doc.getElementById(id)?.textContent.replace(/\s+/g, " ").trim().toUpperCase() || "";
  check(menuText("btn-garage-menu").includes("ARABA"), "Ana menüde 'ARABA' butonu var", menuText("btn-garage-menu"));
  check(menuText("btn-play-game").includes("OYUN"), "Ana menüde 'OYUN' butonu var", menuText("btn-play-game"));
  check(menuText("btn-open-shop-2").includes("MAĞAZA"), "Ana menüde 'MAĞAZA' butonu var", menuText("btn-open-shop-2"));
  const order = ["btn-garage-menu", "btn-play-game", "btn-open-shop-2"].map((id) =>
    [...doc.querySelectorAll(".menu-main-actions [id]")].findIndex((el) => el.id === id)
  );
  check(order[0] < order[1] && order[1] < order[2], "Buton sırası: Araba · Oyun · Mağaza", order.join(" < "));

  // Mağazada örnek kod gösterilmemeli
  const codeInput = doc.getElementById("shop-code-input");
  const placeholder = `${codeInput.placeholder} ${doc.getElementById("shop-code-input").value}`;
  // "HOT DRİFT" marka adı hariç tutulur; promo kod örneği gösterilmemeli
  const shopText = doc.getElementById("shop-modal").textContent.replace(/HOT DR[İI]FT/gi, "");
  check(!/\b(HOT|ALL)\b/.test(shopText), "Mağaza metinlerinde örnek kod gösterilmiyor");
  check(!/\b(HOT|ALL)\b/.test(placeholder), "Kod alanı placeholder örnek kod içermiyor", placeholder.trim());

  const htmlAndCss = template + css;
  const mpLeftovers = [
    ...htmlAndCss.match(/\bmp-[a-z-]+/gi) || [],
    ...htmlAndCss.match(/#mp-[a-z-]+/gi) || [],
    ...htmlAndCss.match(/multiplayer/gi) || [],
  ];
  check(mpLeftovers.length === 0, "Multiplayer kalıntısı yok (mp-*, #mp-*, 'multiplayer')", [...new Set(mpLeftovers)].join(", "));
  // v1.9.0'da online yarış GERİ geldi: temizlenmesi gereken şey eski
  // `mp-*` arayüzü; PeerJS ağ katmanı (src/network/) artık kasıtlı olarak var.
  check(
    /id="online-modal"/.test(htmlAndCss) && /id="btn-online"/.test(htmlAndCss),
    "Online yarış arayüzü menüde ve şablonda mevcut"
  );
  check(
    fs.existsSync(path.join(ROOT, "src", "network", "OnlineRace.js")),
    "Ağ katmanı yerinde (src/network/OnlineRace.js)"
  );
}

// ---------- 3) Uçtan uca: menü → mağaza → kod → satın alma ----------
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

function buildHtml(js) {
  const css = fs.readFileSync(CSS, "utf8");
  const template = fs.readFileSync(TEMPLATE, "utf8");
  const tags = ASSETS.map(([id, file]) => {
    const b64 = zlib.gzipSync(fs.readFileSync(path.join(MODELS, file)), { level: 9 }).toString("base64");
    return `<script type="text/plain" id="${id}">${b64}</script>`;
  });
  return template
    .replace("<!-- INLINE_CSS -->", () => `<style>${css}</style>`)
    .replace("<!-- INLINE_JS -->", () => `<script>${js.replace(/<\/script/gi, "<\\/script")}</script>`)
    .replace("<!-- EMBEDDED_ASSETS -->", () => tags.join("\n"));
}

{
  const js = await bundleGame();
  const vc = new VirtualConsole();
  const pageErrors = [];
  vc.on("jsdomError", (e) => pageErrors.push(e.message));
  vc.on("error", (e) => pageErrors.push(String(e).slice(0, 200)));

  const dom = new JSDOM(buildHtml(js), {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "http://localhost/",
    virtualConsole: vc,
    beforeParse(window) {
      window.HTMLCanvasElement.prototype.getContext = canvasStub;
      if (!window.TextDecoder) window.TextDecoder = TextDecoder;
      if (!window.TextEncoder) window.TextEncoder = TextEncoder;
      window.URL.createObjectURL = () => "blob:mock";
      window.URL.revokeObjectURL = () => {};
    },
  });
  const { window } = dom;
  const doc = window.document;
  const visible = (id) => !doc.getElementById(id).classList.contains("hidden");
  const click = (id) => doc.getElementById(id).dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  const started = Date.now();
  while (Date.now() - started < 90000) {
    if (window.__HOT_DRIFT__?.getLoadState?.().assetsReady) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const api = window.__HOT_DRIFT__;
  check(!!api?.getLoadState?.().assetsReady, "Oyun boot etti (mağaza testi)", `${Date.now() - started} ms`);
  check(visible("main-menu"), "Açılışta ANA MENÜ görünür");
  check(doc.getElementById("menu-money").textContent.includes("15.000"), "Menüde başlangıç parası görünür", doc.getElementById("menu-money").textContent);
  check(doc.getElementById("menu-garage-count").textContent.includes("1/" + CARS_CATALOG.length),
    `Menüde garaj sayacı 1/${CARS_CATALOG.length}`, doc.getElementById("menu-garage-count").textContent);

  // ARABA butonu → garaj (menü açık kalır, kapatınca menüye döner)
  click("btn-garage-menu");
  check(visible("garage-modal"), "ARABA butonu garajı açıyor");
  check(doc.querySelectorAll("#garage-cards .car-card").length === CARS_CATALOG.length,
    "Garajda tüm araçlar listelenir", `${doc.querySelectorAll("#garage-cards .car-card").length}`);
  check(doc.querySelectorAll("#garage-cards .car-card.locked").length === CARS_CATALOG.length - 1,
    "Sahip olunmayan araçlar garajda kilitli görünür");
  click("btn-close-garage");
  check(!visible("garage-modal") && visible("main-menu"), "Garaj kapanınca ana menüye dönülür");

  // MOD çipleri: oyunu başlatmadan sadece modu değiştirir
  click("btn-choose-mobile");
  check(api.getPlatformMode() === "mobile" && visible("main-menu"), "MOBİL çipi modu değiştirir, oyunu başlatmaz");
  click("btn-choose-pc");
  check(api.getPlatformMode() === "pc" && visible("main-menu"), "PC çipi modu değiştirir, oyunu başlatmaz");

  // MAĞAZA butonu
  click("btn-open-shop-2");
  check(visible("shop-modal"), "MAĞAZA butonu mağazayı açıyor");
  const cards = doc.querySelectorAll("#shop-cars .shop-car");
  check(cards.length === CARS_CATALOG.length, `Mağazada ${CARS_CATALOG.length} araç listelenir`, `${cards.length}`);
  check(doc.querySelectorAll("#shop-cars .shop-car.owned").length === 1, "Mağazada 1 araç 'sahip' olarak işaretli");
  const pricesShown = [...doc.querySelectorAll("#shop-cars .shop-price")].map((e) => e.textContent.trim());
  check(pricesShown.some((t) => t.includes("HEDİYE")), "Başlangıç aracı HEDİYE olarak gösterilir");
  check(pricesShown.filter((t) => /₺/.test(t)).length === CARS_CATALOG.length - 1,
    `Diğer ${CARS_CATALOG.length - 1} araçta fiyat etiketi var`);

  // Para yetmeyen araçta satın alma engellenir + mesaj
  const r34Card = [...doc.querySelectorAll("#shop-cars .shop-car")].find((c) =>
    c.textContent.includes("Skyline")
  );
  r34Card.querySelector("[data-buy]").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  check(doc.getElementById("shop-code-msg").textContent.includes("daha lazım"), "Parası yetmeyince açıklayıcı mesaj gösterilir", doc.getElementById("shop-code-msg").textContent);
  check(api.wallet.money === STARTING_MONEY, "Başarısız satın alma parayı bozmadı");

  // HOT kodu
  const input = doc.getElementById("shop-code-input");
  input.value = "hot";
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  check(input.value === "HOT", "Kod alanı harfleri büyük harfe çevirir", input.value);
  click("btn-redeem-code");
  check(api.wallet.money === STARTING_MONEY + 10_000_000, "HOT kodu 10.000.000 ₺ ekledi", `${api.wallet.money.toLocaleString("tr-TR")} ₺`);
  check(doc.getElementById("shop-money").textContent.includes("10.015.000"), "Mağaza cüzdanı güncellendi", doc.getElementById("shop-money").textContent);
  check(doc.getElementById("shop-code-msg").className.includes("ok"), "Kod mesajı 'başarılı' olarak gösterildi");

  // Aynı kodu tekrar dene
  input.value = "HOT";
  click("btn-redeem-code");
  check(api.wallet.money === STARTING_MONEY + 10_000_000, "Aynı kod ikinci kez para vermedi");
  check(doc.getElementById("shop-code-msg").className.includes("err"), "Tekrar kullanım hatası gösterildi", doc.getElementById("shop-code-msg").textContent);

  // Satın alma
  const r34Card2 = [...doc.querySelectorAll("#shop-cars .shop-car")].find((c) => c.textContent.includes("Skyline"));
  r34Card2.querySelector("[data-buy]").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 60));
  check(api.wallet.owns("r34"), "Satın alınan araç garaja eklendi");
  check(api.wallet.money === STARTING_MONEY + 10_000_000 - 4_200_000, "Araç fiyatı cüzdandan düştü", `${api.wallet.money.toLocaleString("tr-TR")} ₺`);
  check(api.getCurrentCar().id === "r34", "Satın alınan araç aktif araç oldu", api.getCurrentCar().id);

  // --- Katalogda 3D modeli olmayan araç yok (prosedürel gövde tamamen kalktı) ---
  check(!CARS_CATALOG.some((c) => c.procedural || !c.file),
    "Tüm araçların gerçek GLB modeli var (prosedürel gövde yok)",
    CARS_CATALOG.filter((c) => c.procedural).map((c) => c.id).join(","));
  check(!CARS_CATALOG.some((c) => c.id === "bmw_m2"),
    "3D modeli olmadığı için BMW M2 Widebody katalogdan silindi");

  // Her aracın GLB dosyası diskte var mı?
  const missingModels = CARS_CATALOG.filter((c) => {
    const glb = c.file.replace("./models/", "");
    return !fs.existsSync(path.join("public", "models", glb));
  });
  check(missingModels.length === 0, "Her araç için model dosyası mevcut",
    missingModels.map((c) => c.id + "→" + c.file).join(", "));

  // R35 PRO + Challenger + Civic + AE86: GERÇEK GLB (riglenmiş, public/models altında)
  for (const id of ["gtr_r35", "challenger", "civic", "ae86"]) {
    const car = CARS_CATALOG.find((c) => c.id === id);
    check(!!car, `Katalogda gerçek model var: ${id}`, car?.name || "");
    check(!car?.procedural, `${id}: gerçek GLB'den yükleniyor (prosedürel değil)`);
    const glb = car?.file?.replace("./models/", "");
    check(!!glb && fs.existsSync(path.join("public", "models", glb)), `${id}: ${glb} dosyası mevcut`);
    api.wallet.addMoney(car.price);
    const bought = api.wallet.buy(id, car.price);
    check(bought.ok, `${car.name} satın alınabiliyor`);
    const ok = await api.selectCarByIndex(CARS_CATALOG.findIndex((c) => c.id === id), { silent: true });
    check(ok && api.getCurrentCar().id === id, `${car.name} seçilip pistte kullanılabiliyor`, api.getCurrentCar().id);
  }

  // Kaldırılan araçlar gerçekten yok
  check(!CARS_CATALOG.some((c) => c.id === "aventador" || c.id === "porsche911" || /Lamborghini|Porsche/i.test(c.name)),
    "Lamborghini ve Porsche katalogdan kaldırıldı");

  const ae86 = CARS_CATALOG.find((c) => c.id === "ae86");
  const r35 = CARS_CATALOG.find((c) => c.id === "gtr_r35");
  const civic = CARS_CATALOG.find((c) => c.id === "civic");
  check(/AE-?86/i.test(ae86.name) && !ae86.procedural && ae86.file.endsWith("toyota_ae86_drift.glb"),
    "AE86 Trueno gerçek GLB modeliyle tanımlı", ae86.file);
  check(/R35/.test(r35.name) && !r35.procedural && !!r35.file.endsWith(".glb"),
    "R35 PRO gerçek GLB modeliyle tanımlı", r35.file);
  check(r35.price > ae86.price && ae86.price > civic.price, "Fiyat sıralaması: Civic < AE86 < R35",
    `${civic.price.toLocaleString("tr-TR")} < ${ae86.price.toLocaleString("tr-TR")} < ${r35.price.toLocaleString("tr-TR")}`);

  // --- Honda Civic EK Coupe (civic_hx): kullanıcı eklediği GLB ---
  const hx = CARS_CATALOG.find((c) => c.id === "civic_hx");
  check(!!hx, "Honda Civic EK Coupe katalogda");
  if (hx) {
    check(/Civic/i.test(hx.name) && !hx.procedural && hx.file.endsWith("civic_hx.glb"),
      "Civic EK gerçek GLB modeliyle tanımlı", hx.file);
    check(fs.existsSync(path.join(ROOT, "public", "models", "civic_hx.glb")),
      "civic_hx.glb dosyası mevcut");
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "public", "models", "cars_meta.json"), "utf8"));
    check(!!meta.civic_hx, "cars_meta.json'da civic_hx tekerlek pivotları var");
    const w = meta.civic_hx?.wheels || {};
    check(["FL", "FR", "RL", "RR"].every((k) => w[k] && Number.isFinite(w[k].pivot[0])),
      "4 tekerlek pivotu tanımlı", Object.keys(w).join(","));
    check(meta.civic_hx.size[2] > 4.0 && meta.civic_hx.size[2] < 4.9,
      "Civic EK ölçüsü oyun standardında (4–4.9 m)", `${meta.civic_hx.size[2]} m`);
    check(hx.price > 0 && hx.price < 2_000_000, "Civic EK fiyatı makul", String(hx.price));
  }
  check(CARS_CATALOG.length === 15, "Katalogda 15 araç var", String(CARS_CATALOG.length));

  // Kilitli araç seçilmeye çalışılırsa mağazaya yönlendirilir
  const lockedCar = CARS_CATALOG.find((c) => !api.wallet.owns(c.id));
  const beforeLocked = api.getCurrentCar().id;
  const selected = await api.selectCarByIndex(CARS_CATALOG.findIndex((c) => c.id === lockedCar.id));
  check(
    selected === false && api.getCurrentCar().id === beforeLocked,
    "Kilitli araç seçilemez (satın almaya yönlendirir)",
    lockedCar.id
  );

  // Mağazayı kapat → oyuna gir
  click("btn-close-shop");
  check(!visible("shop-modal"), "Mağaza kapatılabiliyor");
  click("btn-play-game");
  check(!visible("main-menu"), "OYUN butonu oyunu başlatıyor (menü kapanır)");
  check(!!window.localStorage.getItem(SAVE_KEY), "İlerleme localStorage'a yazıldı");

  const fatal = pageErrors.filter((e) => /SyntaxError|Unexpected token|is not defined/i.test(e));
  check(fatal.length === 0, "Sayfada çalışma zamanı/sözdizimi hatası yok", fatal[0] || "");
  window.close();
}

console.log(fail ? `\n${fail} kontrol başarısız!` : "\nAna menü, mağaza ve ekonomi sağlam.");
process.exit(fail ? 1 : 0);
