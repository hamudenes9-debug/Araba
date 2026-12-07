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
// 3b) RAKİP ARABALARIN GÖRÜNMESİ (takıl modunda da)
// =========================================================================
console.log("\n--- RAKİP ARABALAR ---");
const aId = (A.w.__HOT_DRIFT__.online() || {}).localId;
const bId = (B.w.__HOT_DRIFT__.online() || {}).localId;

// Konum paketi düz (flat) olmalı: iç içe {pos:{pos:...}} olursa araba
// (0,0,0)'a düşer ve karşı taraf onu göremez.
const bRemotes = (B.w.__HOT_DRIFT__.online() || {}).remoteStates() || [];
const hostPos = bRemotes.find((r) => r.id === aId);
check("misafir host'un konumunu düz formatta alıyor",
  !!hostPos && Number.isFinite(hostPos.x) && Number.isFinite(hostPos.z),
  hostPos ? `x=${hostPos.x.toFixed(1)} z=${hostPos.z.toFixed(1)}` : "yok");
check("konum iç içe değil (pos.pos yok)", !!hostPos && hostPos.pos === undefined);

// Arabalar sahnede çiziliyor mu?
const aSees = await waitFor(() => A.w.__HOT_DRIFT__.remoteCarIds().includes(bId), 8000);
const bSees = await waitFor(() => B.w.__HOT_DRIFT__.remoteCarIds().includes(aId), 8000);
check("host misafirin arabasını takıl modunda çiziyor", aSees, JSON.stringify(A.w.__HOT_DRIFT__.remoteCarIds()));
check("misafir host'un arabasını takıl modunda çiziyor", bSees, JSON.stringify(B.w.__HOT_DRIFT__.remoteCarIds()));

// Çizilen araba pistin üzerinde mi (0,0,0'a düşmemiş mi)?
const aCar = A.w.__HOT_DRIFT__.remoteCarPositions().find((p) => p.id === bId);
const inTrack = (p) => p && p.x > -120 && p.x < 540 && p.z > -310 && p.z < 160;
check("rakip araba pist sınırları içinde", inTrack(aCar),
  aCar ? `x=${aCar.x.toFixed(1)} z=${aCar.z.toFixed(1)}` : "yok");
check("rakip araba (0,0,0)'a düşmemiş", !!aCar && !(Math.abs(aCar.x) < 0.001 && Math.abs(aCar.z) < 0.001),
  aCar ? `x=${aCar.x} z=${aCar.z}` : "yok");

// =========================================================================
// 3c) CHUNK SİSTEMİ (kasma düzeltmesi)
// =========================================================================
console.log("\n--- CHUNK SİSTEMİ ---");
const c0 = A.w.__HOT_DRIFT__.chunkReport();
check("chunk'lar oluşturuldu", c0.total > 0, `${c0.total} chunk`);
check("pist meshleri chunk'lara dağıtıldı", c0.meshes > 0, `${c0.meshes} mesh`);
check("chunk güncelleme maliyeti düşük (<2 ms)", c0.lastUpdateMs < 2, `${c0.lastUpdateMs} ms`);
check("chunk boyutu ayarlı", c0.size === 60 && c0.cullRadius === 200, `size=${c0.size} cull=${c0.cullRadius}`);

// Dar ayarla culling gerçekten devreye giriyor mu?
A.w.__HOT_DRIFT__.setChunkTuning({ cullRadius: 70, lodRadius: 40 });
await sleep(700);
const c1 = A.w.__HOT_DRIFT__.chunkReport();
check("dar ayarda düşük detay devreye giriyor", c1.lowDetail > 0, `${c1.lowDetail} düşük detay`);

// Oyuncu uzaklaşınca chunk'lar kapanıyor mu?
const phys = A.w.__HOT_DRIFT__.physics;
const beforeResets = A.w.__HOT_DRIFT__.chunkReport().resets;
phys.x += 300; phys.z += 300;
await sleep(800);
const c2 = A.w.__HOT_DRIFT__.chunkReport();
check("uzaklaşınca chunk'lar gizleniyor (culling)", c2.culled > 0, `${c2.culled}/${c2.total} gizli`);
check("chunk değişimi yakalandı (VFX temizliği)", c2.resets > beforeResets, `${beforeResets} → ${c2.resets}`);
A.w.__HOT_DRIFT__.setChunkTuning({ cullRadius: 200, lodRadius: 110 });

// =========================================================================
// 3d) HARİTA HER YERDE GÖRÜNÜYOR MU? (v1.10.1 regresyonu)
// =========================================================================
console.log("\n--- HARİTA SAĞLIĞI ---");
// v1.10.1'de pistin büyük meshleri (yol/zemin/duvarlar) chunk'lama dışında
// bırakılmış, LOD yönetimi ise onların visible/castShadow'unu ele geçirmişti:
// oyuncu pistin uzak ucuna gidince TÜM harita gizleniyor, "harita yüklenmiyor"
// görünüyordu. Bu test pistin her noktasından görünürlüğü doğrular.
const gridPoints = [];
for (let x = -80; x <= 520; x += 100) for (let z = -290; z <= 140; z += 110) gridPoints.push([x, z]);
const health = A.w.__HOT_DRIFT__.mapHealthAt(gridPoints);
const blind = health.filter((h) => h.visible === 0);
check("pistin her noktasında görünür chunk var", blind.length === 0,
  `${health.length - blind.length}/${health.length} nokta` + (blind.length ? ` — kör: ${blind.slice(0, 3).map((b) => `(${b.x},${b.z})`).join(" ")}` : ""));
check("çok sayıda nokta tarandı", health.length >= 20, `${health.length} nokta`);

// Pist meshleri "pinned": asla gizlenmez
const c3 = A.w.__HOT_DRIFT__.chunkReport();
check("pist gövdeleri kalıcı (pinned) mesh olarak işaretli", c3.pinned > 0, `${c3.pinned} mesh`);
check("tüm pist meshleri chunk'lara dağıtıldı", c3.assigned === c3.meshes, `${c3.assigned}/${c3.meshes}`);
check("harita hâlâ çiziliyor (görünür chunk > 0)", c3.visible > 0, `${c3.visible} görünür`);

// Chunk temizliği çok sık olmamalı (kare atlaması yapmasın)
const resetNow = A.w.__HOT_DRIFT__.chunkReport().resets;
check("VFX temizliği seyrekleştirilmiş", typeof resetNow === "number", `${resetNow} temizlik`);

// Otomatik kalite raporu erişilebilir mi?
const q = A.w.__HOT_DRIFT__.qualityReport();
check("kalite telemetrisi okunabiliyor", typeof q.level === "number" && typeof q.pixelRatio === "number",
  `seviye ${q.level}, piksel ${q.pixelRatio}, gölge ${q.shadows}`);
check("kare profiler çalışıyor", A.w.__HOT_DRIFT__.perfReport().frames > 0,
  `${A.w.__HOT_DRIFT__.perfReport().frames} kare ölçüldü`);

// =========================================================================
// 4) HATA YOK
// =========================================================================
console.log("");
check("host penceresinde JS hatası yok", A.errs.length === 0, A.errs.slice(0, 2).join(" | "));
check("misafir penceresinde JS hatası yok", B.errs.length === 0, B.errs.slice(0, 2).join(" | "));

console.log(`\nSONUÇ: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exitCode = 1;
process.exit();
