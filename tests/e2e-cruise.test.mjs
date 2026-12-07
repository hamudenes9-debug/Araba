/**
 * HOT DRİFT — TAKIL MODU (cruise) + SOHBET + GÜNDÜZ/GECE uçtan uca testi.
 *
 * İki gerçek oyun penceresi: biri buluşma açar, diğeri kodla katılır, ikisi
 * karşılıklı sohbet eder. Ayrıca gündüz/gece döngüsünün sahneye gerçekten
 * uygulandığı (gökyüzü, güneş, parlaklık) doğrulanır.
 */
import { JSDOM, VirtualConsole } from "jsdom";
import * as H from "./harness.mjs";
import "./peerjs-mock.mjs";

const js = await H.bundleGame({ peerjsMock: true });
const html = H.buildHtml(js);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name, ok, extra = "") {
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
  return { w, $, errs, click: (id) => $(id).dispatchEvent(new w.MouseEvent("click", { bubbles: true })), shown: (id) => !!$(id) && !$(id).classList.contains("hidden") };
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
// 1) GÜNDÜZ / GECE DÖNGÜSÜ
// =========================================================================
console.log("--- GÜNDÜZ/GECE ---");
const day0 = A.w.__HOT_DRIFT__.getDayState();
check("gün içi saat değeri var", typeof day0.phase === "number" && day0.phase >= 0 && day0.phase < 1, String(day0.phase.toFixed(3)));
check("döngü varsayılan açık", day0.running === true);
check("saat etiketi HH:MM", /^\d{2}:\d{2}$/.test(day0.clock), day0.clock);
check("gün bölümü geçerli", ["GECE", "ŞAFAK", "GÜNDÜZ", "AKŞAM"].includes(day0.segment), day0.segment);
check("saat göstergesi DOM'da", A.shown("day-clock"));
// Saat göstergesi 0.4 sn'de bir tazeleniyor (1 sn = 6 oyun dakikası), bu yüzden
// bayat değer normal. Kesin eşleşmeyi fazı elle kurup doğruluyoruz.
check("saat DOM'u geçerli saat gösteriyor", /^\d{2}:\d{2}$/.test(A.$("day-clock-time").textContent),
  A.$("day-clock-time").textContent);
// Kesin eşleşme için döngüyü duraklat (yoksa arada bir oyun dakikası geçer)
A.w.__HOT_DRIFT__.setDayCycle(false);
A.w.__HOT_DRIFT__.setDayPhase(0.5);
await sleep(200);
check("saat DOM'u fazla birlikte güncelleniyor", A.$("day-clock-time").textContent === "12:00",
  A.$("day-clock-time").textContent);
A.w.__HOT_DRIFT__.setDayCycle(true);

// Gece ile öğlen arasındaki fark gerçekten sahneye uygulanıyor mu?
A.w.__HOT_DRIFT__.setDayPhase(0.5);
const noon = A.w.__HOT_DRIFT__.getDayState();
check("öğlen: gündüz bölümü", noon.segment === "GÜNDÜZ" && noon.clock === "12:00", `${noon.clock} ${noon.segment}`);
check("öğlen: güneş tepede/parlak", noon.sunIntensity > 2.0, String(noon.sunIntensity.toFixed(2)));

A.w.__HOT_DRIFT__.setDayPhase(0.02);
const night = A.w.__HOT_DRIFT__.getDayState();
check("gece: gece bölümü", night.segment === "GECE", `${night.clock} ${night.segment}`);
check("gece: güneş ışığı çok daha zayıf", night.sunIntensity < noon.sunIntensity * 0.35,
  `${night.sunIntensity.toFixed(2)} < ${(noon.sunIntensity * 0.35).toFixed(2)}`);
check("gece: sahne parlaklığı düşük", night.exposure < noon.exposure, `${night.exposure} < ${noon.exposure}`);
check("gece: gökyüzü koyu", night.skyHex !== noon.skyHex, `${night.skyHex} ≠ ${noon.skyHex}`);
check("saat geceye güncellendi", A.$("day-clock-time").textContent === "00:29" || A.$("day-clock-time").textContent === night.clock,
  A.$("day-clock-time").textContent);

// Saat ilerliyor mu?
A.w.__HOT_DRIFT__.setDayPhase(0.4);
const t1 = A.w.__HOT_DRIFT__.getDayState().phase;
await sleep(1200);
const t2 = A.w.__HOT_DRIFT__.getDayState().phase;
check("saat kendiliğinden ilerliyor", t2 > t1, `${t1.toFixed(4)} → ${t2.toFixed(4)}`);

// Duraklat / devam
A.click("btn-day-toggle");
await sleep(200);
const paused = A.w.__HOT_DRIFT__.getDayState().running;
check("⏸ düğmesi döngüyü duraklatıyor", paused === false);
A.click("btn-day-toggle");
await sleep(200);
check("▶ düğmesi döngüyü sürdürüyor", A.w.__HOT_DRIFT__.getDayState().running === true);

// =========================================================================
// 2) TAKIL MODU — tek başına
// =========================================================================
console.log("\n--- TAKIL MODU ---");
check("ana menüde TAKIL butonu var", !!A.$("btn-cruise"));
check("TAKIL butonu metni doğru", /TAKIL/.test(A.$("btn-cruise").textContent));

A.click("btn-cruise");
await sleep(250);
check("takılma katmanı açıldı", A.shown("cruise-modal"));
check("menü kapandı", !A.shown("main-menu"));
check("sohbet paneli var", !!A.$("chat-log"));
check("karşılama mesajı var", A.$("chat-log").children.length >= 1, A.$("chat-log").textContent.slice(0, 40));
check("tek başına durumu yazıyor", /Takıl|hoş geldin/i.test(A.$("cruise-status").textContent), A.$("cruise-status").textContent);
check("YARIŞI BAŞLAT yok (takıl modu)", !A.$("btn-start-race") || !A.shown("btn-start-race"));

// Yerel sohbet
A.$("chat-input").value = "selam kanka";
A.click("btn-chat-send");
await sleep(250);
const lastLine = A.$("chat-log").lastElementChild.textContent;
check("sohbet mesajı eklendi", /selam kanka/.test(lastLine), lastLine);
check("sohbet girişi temizlendi", A.$("chat-input").value === "");
check("kendi mesajı işaretli", A.$("chat-log").lastElementChild.className === "chat-me");

// Enter ile gönderme
A.$("chat-input").value = "enter testi";
A.$("chat-input").dispatchEvent(new A.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
await sleep(250);
check("Enter ile mesaj gönderiliyor", /enter testi/.test(A.$("chat-log").lastElementChild.textContent));

// Temizle
A.click("btn-chat-clear");
await sleep(150);
check("sohbet temizlenebiliyor", A.$("chat-log").children.length === 1, String(A.$("chat-log").children.length));

// =========================================================================
// 3) BULUŞMA + KARŞILIKLI SOHBET
// =========================================================================
console.log("\n--- BULUŞMA + SOHBET ---");
A.click("btn-cruise-host");
await waitFor(() => (A.w.__HOT_DRIFT__.online() || {}).isOnline, 12_000);
const code = (A.w.__HOT_DRIFT__.online() || {}).roomCode || "";
check("buluşma açıldı", (A.w.__HOT_DRIFT__.online() || {}).isOnline === true, code);
check("oda kodu üretildi", /^[A-Z0-9]{5}$/.test(code), code);
check("takıl bayrağı açık", (A.w.__HOT_DRIFT__.online() || {}).cruise === true);
check("oda kodu panelde görünüyor", A.$("cruise-room-code").textContent === code);

B.click("btn-cruise");
await sleep(200);
B.$("cruise-code").value = code;
B.click("btn-cruise-join");
await waitFor(() => (B.w.__HOT_DRIFT__.online() || {}).isOnline, 12_000);
check("misafir buluşmaya katıldı", (B.w.__HOT_DRIFT__.online() || {}).isOnline === true,
  (B.w.__HOT_DRIFT__.online() || {}).statusText || "");
check("misafir de takıl modunda", (B.w.__HOT_DRIFT__.online() || {}).cruise === true);
check("B'de yarış/geri sayım yok", (B.w.__HOT_DRIFT__.online() || {}).core?.phase === "lobby",
  (B.w.__HOT_DRIFT__.online() || {}).core?.phase);

// Oyuncu listeleri (host tarafı da tazelenmeli)
await waitFor(() => A.$("cruise-players").children.length === 2, 8000);
check("host 2 kişi görüyor", A.$("cruise-players").children.length === 2, String(A.$("cruise-players").children.length));
check("misafir 2 kişi görüyor", B.$("cruise-players").children.length === 2, String(B.$("cruise-players").children.length));

// A → B
A.$("chat-input").value = "kanka nerdesin";
A.click("btn-chat-send");
const gotB = await waitFor(() => [...B.$("chat-log").children].some((li) => /kanka nerdesin/.test(li.textContent)), 8000);
check("host'un mesajı misafire ulaştı", gotB,
  [...B.$("chat-log").children].map((l) => l.textContent).join(" | ").slice(0, 90));
check("misafirde gönderen adı görünüyor", /Sürücü/.test(B.$("chat-log").lastElementChild.textContent));

// B → A
B.$("chat-input").value = "burada takiliyorum";
B.click("btn-chat-send");
const gotA = await waitFor(() => [...A.$("chat-log").children].some((li) => /burada takiliyorum/.test(li.textContent)), 8000);
check("misafirin mesajı host'a ulaştı", gotA,
  [...A.$("chat-log").children].map((l) => l.textContent).join(" | ").slice(0, 90));

// Sohbet geçmişi birikiyor mu?
const chatCount = (A.w.__HOT_DRIFT__.online() || {}).chat?.length || 0;
check("sohbet geçmişi tutuluyor", chatCount >= 2, String(chatCount));

// =========================================================================
// 4) HATA YOK
// =========================================================================
console.log("");
check("host penceresinde JS hatası yok", A.errs.length === 0, A.errs.slice(0, 2).join(" | "));
check("misafir penceresinde JS hatası yok", B.errs.length === 0, B.errs.slice(0, 2).join(" | "));

console.log(`\nSONUÇ: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;
process.exit();
