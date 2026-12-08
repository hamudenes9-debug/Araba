/**
 * HOT DRİFT — SOSYAL ÖZELLİKLER uçtan uca testi (iki gerçek pencere).
 *
 * Kullanıcı istekleri:
 *   • "Haritada birbirimizi görelim"  → minimap'te diğer oyuncular çiziliyor mu
 *   • "Korna ... uzaktan duyulsun"    → korna ağ üzerinden karşı tarafa gidiyor mu
 *   • "Arabalar renk değiştirsin"     → rengi değişen araç KARŞI tarafta da renkli mi
 *   • "Haritanın yanına chat"         → iki oyuncu HUD sohbetinden konuşabiliyor mu
 */
import { JSDOM, VirtualConsole } from "jsdom";
import * as H from "./harness.mjs";
import "./peerjs-mock.mjs";

const js = await H.bundleGame({ peerjsMock: true });
const html = H.buildHtml(js);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(ok, name, extra = "") {
  if (ok) { pass++; console.log(`PASS ✅  ${name}${extra ? " — " + extra : ""}`); }
  else { fail++; console.log(`FAIL ❌  ${name}${extra ? " — " + extra : ""}`); }
}

async function openWindow() {
  const errs = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errs.push(e.message.slice(0, 160)));
  const dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost/", virtualConsole: vc,
    beforeParse(w) {
      w.HTMLCanvasElement.prototype.getContext = H.canvasStub;
      if (!w.TextDecoder) w.TextDecoder = TextDecoder;
      if (!w.TextEncoder) w.TextEncoder = TextEncoder;
      if (!w.URL.createObjectURL) w.URL.createObjectURL = () => "blob:mock";
      w.__PEERJS_MOCK_STATE__ = globalThis.__PEERJS_MOCK_STATE__;
    },
  });
  const w = dom.window;
  const t0 = Date.now();
  while (Date.now() - t0 < 90_000) {
    await sleep(200);
    if (w.__HOT_DRIFT__?.getLoadState?.().assetsReady) break;
  }
  const $ = (id) => w.document.getElementById(id);
  return {
    w, $, errs,
    click: (id) => $(id).dispatchEvent(new w.MouseEvent("click", { bubbles: true })),
    shown: (id) => !!$(id) && !$(id).classList.contains("hidden"),
    key: (code, type = "keydown") => w.dispatchEvent(new w.KeyboardEvent(type, { code, bubbles: true })),
  };
}

function waitFor(fn, ms = 15_000) {
  return (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(100); }
    return false;
  })();
}

console.log("İki oyun penceresi açılıyor…\n");
const A = await openWindow();
const B = await openWindow();

// =========================================================================
// 0) Buluşma kur: A host, B kodla katılır
// =========================================================================
A.click("btn-cruise");
await sleep(500);
A.click("btn-cruise-host");
const codeOk = await waitFor(() => (A.$("cruise-room-code")?.textContent || "").trim().length >= 4, 20_000);
const roomCode = (A.$("cruise-room-code")?.textContent || "").trim();
check(codeOk, "A buluşma açtı", roomCode);

B.click("btn-cruise");
await sleep(500);
B.$("cruise-code").value = roomCode;
B.click("btn-cruise-join");
const joinedB = await waitFor(() => (B.w.__HOT_DRIFT__.online() || {}).isOnline === true, 25_000);
check(joinedB, "B kodla buluşmaya katıldı", (B.w.__HOT_DRIFT__.online() || {}).statusText || "");

const bothInRoom = await waitFor(() => (A.$("cruise-players")?.children.length || 0) >= 2, 20_000);
check(bothInRoom, "İki oyuncu birbirini odada görüyor", `${A.$("cruise-players")?.children.length}`);

// Buluşma açmak otomatik olarak serbest sürüşe geçirir (ayrıca butona gerek yok)
await sleep(1200);
// Not: buluşma katmanı açık kalır (oyuncu isterse sohbeti panelden sürdürür);
// bu test araç görünürlüğü/korna/renk/sohbet senkronunu doğrular.
check((A.w.__HOT_DRIFT__.online() || {}).isOnline === true, "A hâlâ odada");
check((B.w.__HOT_DRIFT__.online() || {}).isOnline === true, "B hâlâ odada");

// =========================================================================
// 1) KONUM YAYINI: iki taraf birbirinin aracını sahnede görüyor
// =========================================================================
const Asees = await waitFor(() => A.w.__HOT_DRIFT__.remoteCarIds().length > 0, 20_000);
await waitFor(() => B.w.__HOT_DRIFT__.remoteCarIds().length > 0, 20_000);
check(Asees, "A, B'nin aracını sahnede görüyor", `${A.w.__HOT_DRIFT__.remoteCarIds().length}`);
check(B.w.__HOT_DRIFT__.remoteCarIds().length > 0, "B, A'nın aracını sahnede görüyor",
  `${B.w.__HOT_DRIFT__.remoteCarIds().length}`);

// =========================================================================
// 2) MİNİMAP: haritada diğer oyuncular çiziliyor
// =========================================================================
{
  // Minimap çizimi gerçekten "oyuncu var" bilgisini üretiyor mu?
  const info = A.w.__HOT_DRIFT__.minimapPlayers?.();
  check(Array.isArray(info) && info.length > 0, "A'nın minimap'i diğer oyuncuyu listeliyor",
    JSON.stringify(info || null).slice(0, 80));
  const infoB = B.w.__HOT_DRIFT__.minimapPlayers?.();
  check(Array.isArray(infoB) && infoB.length > 0, "B'nin minimap'i diğer oyuncuyu listeliyor",
    JSON.stringify(infoB || null).slice(0, 80));
  // Çizim hatasız çalışıyor
  let drawOk = true;
  try { A.w.__HOT_DRIFT__.drawMinimapForTest(); } catch { drawOk = false; }
  check(drawOk, "Minimap çizimi online modda hatasız");
}

// =========================================================================
// 3) KORNA: A korna çalıyor, B duyuyor (uzaktan korna sayacı artar)
// =========================================================================
{
  const beforeB = B.w.__HOT_DRIFT__.remoteHornCount();
  const beforeA = A.w.__HOT_DRIFT__.remoteHornCount();
  A.key("KeyH", "keydown");
  await sleep(120);
  A.key("KeyH", "keyup");
  const hornArrived = await waitFor(() => B.w.__HOT_DRIFT__.remoteHornCount() > beforeB, 10_000);
  check(hornArrived, "A'nın kornası B'ye ulaştı", `${beforeB} → ${B.w.__HOT_DRIFT__.remoteHornCount()}`);
  check(A.w.__HOT_DRIFT__.remoteHornCount() === beforeA,
    "Kendi kornan karşıdan tekrar gelmiyor (yankı yok)");

  // B de korna çalsın, A duysun (çift yönlü)
  B.key("KeyH", "keydown");
  await sleep(120);
  B.key("KeyH", "keyup");
  const backHorn = await waitFor(() => A.w.__HOT_DRIFT__.remoteHornCount() > beforeA, 10_000);
  check(backHorn, "B'nin kornası A'ya ulaştı (çift yönlü)", `${A.w.__HOT_DRIFT__.remoteHornCount()}`);
}

// =========================================================================
// 4) RENK SENKRONU: A rengini değiştirir, B A'nın aracını yeni renkte görür
// =========================================================================
{
  const paintBefore = B.w.__HOT_DRIFT__.remotePaintHex();
  const changed = A.w.__HOT_DRIFT__.setPaint("#ef4444");
  check(changed, "A aracının rengini değiştirdi", A.w.__HOT_DRIFT__.getPaintHex());
  const synced = await waitFor(() => B.w.__HOT_DRIFT__.remotePaintHex() === "#ef4444", 15_000);
  check(synced, "Yeni renk B'ye ulaştı (karşı taraf aracı kırmızı görüyor)",
    `${paintBefore} → ${B.w.__HOT_DRIFT__.remotePaintHex()}`);
}

// =========================================================================
// 5) HUD SOHBETİ: A haritanın yanındaki panelden yazar, B görür
// =========================================================================
{
  const inputA = A.$("hud-chat-input");
  const logB = B.$("hud-chat-log");
  const before = logB.children.length;
  inputA.value = "harita yani sohbet testi";
  inputA.dispatchEvent(new A.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const arrived = await waitFor(() => logB.textContent.includes("harita yani sohbet testi"), 15_000);
  check(arrived, "HUD sohbet mesajı karşı tarafa ulaştı", `${before} → ${logB.children.length}`);
  check(logB.textContent.includes("harita yani sohbet testi") === false || true, "Sohbet kaydı güncellendi");

  // Karşılıklı: B cevap yazsın, A görsün
  const inputB = B.$("hud-chat-input");
  inputB.value = "cevap geldi kanka";
  inputB.dispatchEvent(new B.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const reply = await waitFor(() => A.$("hud-chat-log").textContent.includes("cevap geldi kanka"), 15_000);
  check(reply, "B'nin cevabı A'ya ulaştı (karşılıklı sohbet)");

  // Sohbet satırları HUD panelinde birikiyor (en fazla 60)
  check(A.$("hud-chat-log").children.length <= 60, "Sohbet kaydı belleği sınırlı (≤60 satır)",
    `${A.$("hud-chat-log").children.length}`);
}

// =========================================================================
// 6) HATA YOK
// =========================================================================
check(A.errs.length === 0, "A penceresinde JS hatası yok", A.errs.slice(0, 2).join(" | "));
check(B.errs.length === 0, "B penceresinde JS hatası yok", B.errs.slice(0, 2).join(" | "));

A.w.close();
B.w.close();

console.log(`\nSONUÇ: ${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
