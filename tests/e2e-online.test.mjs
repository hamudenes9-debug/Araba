/**
 * HOT DRİFT — ONLINE mod uçtan uca testi (iki gerçek oyun penceresi).
 *
 * İki ayrı jsdom penceresi gerçek `src/main.js` + `src/template.html` +
 * `src/style.css` paketini çalıştırır: biri oda kurar, diğeri kodla katılır.
 * PeerJS yerine `tests/peerjs-mock.mjs` kullanılır, ama sinyal durumu
 * (registry) `globalThis` üzerinden paylaşıldığı için iki pencere gerçekten
 * birbirini "görür" — yani oda kur / kodla katıl / hazır / geri sayım /
 * yarış HUD'ı / araç seçimi akışlarının tamamı gerçek kod üzerinden geçer.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import * as H from "./harness.mjs";
import "./peerjs-mock.mjs";   // paylaşılan sinyal durumunu burada oluştur

const js = await H.bundleGame({ peerjsMock: true });
const html = H.buildHtml(js);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name, ok, extra = "") {
  if (ok) { pass++; console.log(`PASS ✅  ${name}${extra ? " — " + extra : ""}`); }
  else { fail++; console.log(`FAIL ❌  ${name}${extra ? " — " + extra : ""}`); }
}

async function openWindow(buyAll = false) {
  const errs = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errs.push(e.message.slice(0, 160)));
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "http://localhost/",
    virtualConsole: vc,
    beforeParse(w) {
      w.HTMLCanvasElement.prototype.getContext = H.canvasStub;
      if (!w.TextDecoder) w.TextDecoder = TextDecoder;
      if (!w.TextEncoder) w.TextEncoder = TextEncoder;
      if (!w.URL.createObjectURL) w.URL.createObjectURL = () => "blob:mock";
      // Sinyal "sunucusu" pencereler arasında ortak (gerçekte 0.peerjs.com)
      w.__PEERJS_MOCK_STATE__ = globalThis.__PEERJS_MOCK_STATE__;
    },
  });
  const w = dom.window;
  const started = Date.now();
  while (Date.now() - started < 90_000) {
    await sleep(200);
    if (w.__HOT_DRIFT__?.getLoadState?.().assetsReady) break;
  }
  const $ = (id) => w.document.getElementById(id);
  const click = (id) => $(id).dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const shown = (id) => !!$(id) && !$(id).classList.contains("hidden");
  if (buyAll) {
    w.__HOT_DRIFT__.wallet.addMoney(50_000_000);
    for (const car of w.__HOT_DRIFT__.catalog) {
      if (!w.__HOT_DRIFT__.wallet.owns(car.id)) w.__HOT_DRIFT__.wallet.buy(car.id, car.price);
    }
  }
  return { w, $, click, shown, errs };
}

function waitFor(fn, ms = 15_000, step = 100) {
  return (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (fn()) return true;
      await sleep(step);
    }
    return false;
  })();
}

console.log("İki oyun penceresi açılıyor (gerçek bundle, peerjs mock)…\n");
const A = await openWindow(true);   // HOST (tüm araçlar açık)
const B = await openWindow(false);  // MİSAFİR
check("host penceresi boot etti", !!A.w.__HOT_DRIFT__);
check("misafir penceresi boot etti", !!B.w.__HOT_DRIFT__);
check("ONLINE lobi markup'ı JS'ten önce yüklendi", !!A.$("online-modal") && !!A.$("btn-online"));

// ---------- 1) Menüdeki ONLINE butonu ----------
A.click("btn-online");
await sleep(250);
check("ONLINE butonu lobiyi açıyor", A.shown("online-modal"));
check("menü kapanıyor", !A.shown("main-menu"));
check("sürücü adı otomatik dolu", (A.$("online-name").value || "").length >= 3, A.$("online-name").value);
check("giriş paneli görünür", A.shown("online-entry"));
check("lobi başta gizli", !A.shown("online-lobby"));

// ---------- 2) Oda kur ----------
A.click("btn-host");
await waitFor(() => /Oda .* açık/.test(A.$("online-status").textContent), 10_000);
const code = (A.$("online-room-code").textContent || "").trim();
check("oda kuruldu", /Oda .* açık/.test(A.$("online-status").textContent), A.$("online-status").textContent);
check("oda kodu 5 karakter", /^[A-Z0-9]{5}$/.test(code), code);
check("lobi açıldı", A.shown("online-lobby"));
check("host oyuncu listesinde", A.$("online-players").children.length === 1);
check("host YARIŞI BAŞLAT görüyor", A.shown("btn-start-race"));

// ---------- 3) Araç seçimi (lobide) ----------
check("araç şeridi katalogla dolu", A.$("online-car-list").children.length === A.w.__HOT_DRIFT__.catalog.length,
  A.$("online-car-list").children.length + " araç");
const unlocked = [...A.$("online-car-list").children].filter((b) => !b.disabled && !b.classList.contains("locked"));
check("sahip olunan araçlar seçilebilir", unlocked.length === A.w.__HOT_DRIFT__.catalog.length);
const target = unlocked.find((b) => !b.classList.contains("on"));
if (target) {
  target.dispatchEvent(new A.w.MouseEvent("click", { bubbles: true }));
  await sleep(1200);
  const fresh = [...A.$("online-car-list").children].find((b) => b.dataset.carId === target.dataset.carId);
  check("araç seçimi işaretlendi", fresh?.classList.contains("on") === true, target.dataset.carId);
  check("seçilen araç başlıkta", (A.$("online-car-current").textContent || "").length > 3, A.$("online-car-current").textContent);
} else {
  check("araç seçimi işaretlendi", false, "seçilebilir araç yok");
}

// Misafirin lobisinde kilitli araçlar seçilemez
B.click("btn-online");
await sleep(250);
B.$("online-code").value = code;
B.click("btn-join");
await waitFor(() => /katıldın/.test(B.$("online-status").textContent), 15_000);

// ---------- 4) Kodla katılma ----------
check("misafir kodla katıldı", /katıldın/.test(B.$("online-status").textContent), B.$("online-status").textContent);
await waitFor(() => A.$("online-players").children.length === 2, 8000);
check("host 2 oyuncu görüyor", A.$("online-players").children.length === 2);
check("misafir 2 oyuncu görüyor", B.$("online-players").children.length === 2);
check("misafir YARIŞI BAŞLAT görmüyor", !B.shown("btn-start-race"));
const lockedB = [...B.$("online-car-list").children].filter((b) => b.disabled || b.classList.contains("locked"));
check("misafirde kilitli araçlar seçilemiyor", lockedB.length > 0, lockedB.length + " kilitli");
const meId = A.w.__HOT_DRIFT__.online().localId;
const seenCar = B.w.__HOT_DRIFT__.online().core.players.get(meId)?.carId;
check("araç seçimi ağda yayıldı", !!seenCar, String(seenCar));

// ---------- 4b) KARŞILIKLI GÖRÜNÜRLÜK (iki yön) ----------
// "Arkadaş beni görüyor ama ben onu görmüyorum" hatasının regresyon testi:
// her iki taraf da diğerini hem oyuncu listesinde hem pistte görmeli.
const aId = A.w.__HOT_DRIFT__.online().localId;
const bId = B.w.__HOT_DRIFT__.online().localId;
check("host misafiri görüyor", !!A.w.__HOT_DRIFT__.online().core.players.get(bId));
check("misafir host'u görüyor", !!B.w.__HOT_DRIFT__.online().core.players.get(aId));
check("host oyuncu listesinde misafir var",
  A.$("online-players").textContent.includes(B.$("online-name").value || "Sürücü"));
check("misafir oyuncu listesinde host var",
  B.$("online-players").textContent.includes(A.$("online-name").value || "Sürücü"));

// Arabalar pistte: her iki tarafta da karşı oyuncunun aracı çizilmeli
const aSeesCars = await waitFor(() => A.w.__HOT_DRIFT__.remoteCarIds().includes(bId), 6000);
const bSeesCars = await waitFor(() => B.w.__HOT_DRIFT__.remoteCarIds().includes(aId), 6000);
check("host misafirin arabasını pistte çiziyor", aSeesCars, JSON.stringify(A.w.__HOT_DRIFT__.remoteCarIds()));
check("misafir host'un arabasını pistte çiziyor", bSeesCars, JSON.stringify(B.w.__HOT_DRIFT__.remoteCarIds()));
const aPos = A.w.__HOT_DRIFT__.remoteCarPositions().find((p) => p.id === bId);
check("rakip araba koordinatları ağdan geliyor", !!aPos && Number.isFinite(aPos.x) && Number.isFinite(aPos.z),
  aPos ? `x=${aPos.x.toFixed(1)} z=${aPos.z.toFixed(1)}` : "yok");

// ---------- 5) Hazır + geri sayım ----------
B.click("btn-ready");
await waitFor(() => /HAZIR/.test(A.$("online-players").textContent), 6000);
check("misafir hazır olarak görünüyor", /HAZIR/.test(A.$("online-players").textContent));
A.click("btn-start-race");
const seenA = new Set();
const seenB = new Set();
await waitFor(() => {
  if (A.shown("online-countdown")) seenA.add(A.$("online-countdown-num").textContent.trim());
  if (B.shown("online-countdown")) seenB.add(B.$("online-countdown-num").textContent.trim());
  return /GO/.test(A.$("online-countdown-num").textContent);
}, 20_000, 80);
check("host geri sayımı görüyor", seenA.size > 0, [...seenA].join(" "));
check("host 3-2-1-GO dizisi", ["3", "2", "1"].every((n) => seenA.has(n)), [...seenA].join(" "));
check("misafir de geri sayımı görüyor", ["3", "2", "1"].every((n) => seenB.has(n)), [...seenB].join(" "));

// ---------- 6) Yarış ----------
await waitFor(() => A.shown("online-race-hud"), 10_000);
check("yarış HUD'ı açıldı", A.shown("online-race-hud"));
check("yaraş fazı racing", A.w.__HOT_DRIFT__.online().core.phase === "racing",
  A.w.__HOT_DRIFT__.online().core.phase);
check("süre sayacı çalışıyor", /\d:\d\d/.test(A.$("online-time").textContent), A.$("online-time").textContent);
check("sıralama listesi dolu", A.$("online-race-standings").children.length === 2);
check("geri sayım katmanı kapandı", !A.shown("online-countdown"));

// ---------- 7) Hata yok ----------
check("host penceresinde JS hatası yok", A.errs.length === 0, A.errs.slice(0, 2).join(" | "));
check("misafir penceresinde JS hatası yok", B.errs.length === 0, B.errs.slice(0, 2).join(" | "));

console.log(`\nSONUÇ: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;
process.exit();
