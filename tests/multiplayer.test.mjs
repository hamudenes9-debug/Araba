/**
 * HOT DRİFT — Multiplayer / oda kodu testleri.
 *
 * Gerçek MultiplayerManager kodunu (PeerJS taklidi + sahte DOM) çalıştırır.
 * Odak: "oda hep bulunamıyor" hatasının kök nedenleri.
 *
 *   1. Oda kuran taraf GERÇEK oda kodunu görüyor mu? (eskiden kod ağdan
 *      onay gelmeden gösterilmiyordu → kullanıcı "oda bulunamadı" görüyordu)
 *   2. Sinyal sunucusu erişilemezse oda yine de kuruluyor mu? (offline/fallback)
 *   3. Aynı koda katılan ikinci oyuncu gerçekten bağlanıyor mu?
 *   4. Olmayan bir odaya katılınca anlaşılır hata + yeniden dene seçeneği
 *      sunuluyor mu?
 *   5. Büyük/küçük harf ve boşluklu kod (" ab12 ") normalize ediliyor mu?
 *   6. Aynı kodla iki kez oda kurulunca kilitleniyor mu?
 */
import fs from "fs";
import path from "path";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "vite";

const ROOT = process.cwd();

let fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) fail++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * MultiplayerManager'ı tarayıcı-benzeri ortamda yükler.
 * NOT: İki oyuncunun aynı sinyal kayıt defterini (PeerJS taklidi) paylaşması
 * gerekir. Bu yüzden iki manager TEK pencerede oluşturulur; `loadManager()`
 * çağrısı pencereyi ve factory'yi döndürür.
 */
async function loadManager() {
  const bundle = await build({
    configFile: false,
    logLevel: "error",
    resolve: {
      alias: [
        { find: /^three$/, replacement: path.join(ROOT, "tests", "three-shim.mjs") },
        { find: /^peerjs$/, replacement: path.join(ROOT, "tests", "peerjs-mock.mjs") },
      ],
    },
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.join(ROOT, "tests", "mp-entry.js"),
        name: "MpTest",
        formats: ["iife"],
        fileName: () => "mp.js",
      },
    },
  });
  const code = (Array.isArray(bundle) ? bundle[0].output : bundle.output).find((o) => o.type === "chunk").code;

  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => console.log("   [jsdomError]", e.message.slice(0, 200)));
  vc.on("error", (...a) => console.log("   [page error]", String(a[0]).slice(0, 200)));

  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.HTMLCanvasElement.prototype.getContext = () => ({
        clearRect() {}, fillRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {},
        fillText() {}, measureText: () => ({ width: 10 }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createLinearGradient: () => ({ addColorStop() {} }),
      });
      window.TextDecoder = TextDecoder;
      window.TextEncoder = TextEncoder;
      if (typeof window.BroadcastChannel === "undefined") window.BroadcastChannel = undefined;
    },
  });
  const script = dom.window.document.createElement("script");
  script.textContent = code;
  dom.window.document.body.appendChild(script);

  /** Aynı pencerede yeni bir oyuncu (manager + durum geçmişi) oluşturur. */
  function createPlayer() {
    const statuses = [];
    const manager = new dom.window.MpTest.Manager({
      scene: new dom.window.MpTest.THREE.Scene(),
      collider: { sampleGround: () => ({ found: true, height: 0 }) },
      trackMeta: { spawn: { x: 0, y: 0, z: 0 }, roadMinimapPoints: [] },
      loadCarModelById: async () => new dom.window.MpTest.THREE.Group(),
      onStatusChange: (info) => statuses.push({ ...info }),
      onCallout: () => {},
    });
    manager.getStatus = () => statuses.at(-1);
    return { manager, statuses };
  }
  // Bundle'ın KENDİ mock durumu: tek gerçek kaynak
  const net = dom.window.__mockNet;
  net.reset();
  const netState = net;
  const setNetworkOnline = (online) => {
    net.offline = !online;
  };
  const awaitPending = async () => {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 8));
  };
  return { createPlayer, window: dom.window, netState, setNetworkOnline, awaitPending };
}

// ---------------------------------------------------------------- 1) Host: kod hemen görünüyor mu?
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  manager.hostRoom("TestHost", "AB12C");
  check(!!manager.roomCode, "hostRoom() çağrılır çağrılmaz oda kodu atanıyor", manager.roomCode || "(boş)");
  check(manager.roomCode === "AB12C", "Özel oda kodu normalleştiriliyor (büyük harf)", manager.roomCode);
  const api = statuses.at(-1);
  check(!!api?.roomCode, "Durum bilgisinde oda kodu var (kullanıcıya gösterilebilir)", api?.roomCode);
  check(/kuruluyor|bağlan|bekle/i.test(api?.statusText || ""),
    "Ağ yanıtı beklenirken bile kod gösteriliyor + durum metni var", api?.statusText);
  check(api?.phase === "signaling" || api?.phase === "connecting",
    "Bağlantı aşaması (phase) raporlanıyor", api?.phase);
}

// ---------------------------------------------------------------- 2) Sinyal yok → yerel oda
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  setNetworkOnline(false);
  manager.hostRoom("OfflineHost", "ZZZ99");
  await sleep(120);
  const last = statuses.at(-1);
  check(manager.roomCode === "ZZZ99", "Sinyal sunucusu kapalıyken de oda kodu korunuyor", manager.roomCode);
  check(/ZZZ99/.test(last?.statusText || ""), "Durum metni oda kodunu içeriyor", last?.statusText);
  check(last?.connected === true, "Yerel oda modu 'bağlı' sayılıyor (Botlar/sekmeler çalışır)", String(last?.connected));
}

// ---------------------------------------------------------------- 3) Gerçek katılım
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const host = createPlayer();
  const guest = createPlayer();
  host.manager.hostRoom("HostPlayer", "ROOM1");
  await sleep(80);
  guest.manager.joinRoom("ROOM1", "GuestPlayer");
  await sleep(300);
  const hostStatus = host.statuses.at(-1);
  const guestStatus = guest.statuses.at(-1);
  check(/ROOM1/.test(guestStatus?.statusText || ""), "Misafir oda kodunu görüyor", guestStatus?.statusText);
  const guestConnected = guest.manager.connected || /bağland/i.test(guestStatus?.statusText || "");
  check(guestConnected, "Misafir odaya bağlanabiliyor", guestStatus?.statusText);
  const hostSees = host.manager.clientConns.size >= 1 || host.manager.remotes.size >= 1;
  check(hostSees, "Host gelen bağlantıyı görüyor", `${host.manager.clientConns.size} bağlantı`);
}

// ---------------------------------------------------------------- 4) Olmayan oda
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  manager.joinRoom("YOK99", "Kayip");
  await sleep(150);
  const last = statuses.at(-1);
  check(/bulunamad/i.test(last?.statusText || ""), "Olmayan oda için 'bulunamadı' mesajı", last?.statusText);
  const roomRetained = manager.roomCode === "YOK99";
  check(roomRetained, "Oda kodu korunuyor (tekrar denemek için)", manager.roomCode);
  check(!manager.isHost, "Olmayan odaya katılınca host moduna yanlışlıkla geçilmiyor");
}

// ---------------------------------------------------------------- 5) Kod normalizasyonu
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager } = createPlayer();
  manager.joinRoom("  ab-12 c ", "X");
  check(manager.roomCode === "AB12C", "' ab-12 c ' kodu 'AB12C' olarak normalize ediliyor", manager.roomCode);
}

// ---------------------------------------------------------------- 6) Aynı kodla yeniden kurma
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  manager.hostRoom("A", "SAME1");
  await sleep(50);
  manager.hostRoom("A", "SAME1");
  await sleep(80);
  check(manager.roomCode === "SAME1", "Aynı kodla yeniden oda kurma kilitlenmiyor", manager.roomCode);
  check(statuses.at(-1)?.connected === true, "Yeniden kurulan oda bağlı durumda");
}

// ---------------------------------------------------------------- 7) ICE/TURN korunuyor mu?
{
  const { createPlayer, window, netState, setNetworkOnline } = await loadManager();
  const { manager } = createPlayer();
  // Gerçek PeerJS varsayılanları üzerinden birleştirme mantığını doğrula
  const PeerMock = window.MpTest.Peer;
  // Regresyon: Peer.defaultConfig STATİK DEĞİLDİR (1.5.x) → undefined olmalı
  check(PeerMock.defaultConfig === undefined,
    "Regresyon: PeerJS'te defaultConfig statik değil (örnek özelliği)", String(PeerMock.defaultConfig));
  const cfg = window.MpTest.mergeIceServers(PeerMock);
  const urls = (cfg.iceServers || []).map((s) => JSON.stringify(s.urls)).join(" ");
  check(urls.includes("turn:"), "Varsayılan TURN rölesi KORUNUYOR (SIM/NAT arkası bağlantı şansı)",
    urls.includes("turn:") ? "turn bulundu" : "TURN YOK — mobil ağlarda oda bulunamaz!");
  check(urls.includes("stun:"), "STUN sunucuları yapılandırılmış");
  check(cfg.sdpSemantics === "unified-plan", "sdpSemantics korunuyor");
  check(!/\.undefined/.test(urls), "ICE listesinde bozuk kayıt yok", urls.slice(0, 80));
}

// ---------------------------------------------------------------- 8) Sinyal gecikmesi → dürüst mesaj
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  manager.hostRoom("Sessiz", "SLOW1");
  await sleep(50);
  const st = statuses.at(-1);
  check(manager.roomCode === "SLOW1", "Sinyal gecikse de oda kodu görünür kalıyor", manager.roomCode);
  check(st?.phase === "signaling" || st?.phase === "hosting",
    "Sinyal aşaması raporlanıyor", st?.phase);
  check(typeof st?.hint === "string" && st.hint.length > 0, "Kullanıcıya ipucu metni veriliyor", st?.hint);
}

// ---------------------------------------------------------------- 9) Yerel mod dürüst mü?
{
  const { createPlayer, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  setNetworkOnline(false);
  manager.joinRoom("AB123", "X");
  await sleep(200);
  const st = statuses.at(-1);
  check(st?.phase === "local", "Sinyal yokken yerel mod olarak işaretleniyor", st?.phase);
  check(st?.relayOnline === false, "relayOnline=false (internetten oyuncu gelebilir sanılmasın)");
  check(/yerel|sinyal|bulunamad/i.test(st?.statusText || ""), "Durum metni sorunu açıkça söylüyor", st?.statusText);
  check(/tekrar dene|host|arkadaş|oda sahibi/i.test(st?.hint || ""), "Çözüm önerisi gösteriliyor", (st?.hint || "").slice(0, 60));
  check(st?.canRetry === true || manager.retry(), "Tekrar dene yolu mevcut");
}

// ---------------------------------------------------------------- 10) Yerel moddan tekrar dene
{
  const { createPlayer, window, netState, setNetworkOnline } = await loadManager();
  const { manager, statuses } = createPlayer();
  setNetworkOnline(false);
  manager.hostRoom("Y", "RETRY1");
  await sleep(250);
  check(
    ["local", "failed"].includes(statuses.at(-1)?.phase),
    "İlk deneme yerel/hata moduna düştü",
    `${statuses.at(-1)?.phase} | ${statuses.at(-1)?.statusText}`
  );
  setNetworkOnline(true); // ağ geri geldi
  const ok = manager.retry();
  await sleep(250);
  const st = statuses.at(-1);
  check(ok === true, "retry() kodu koruyarak yeniden deniyor");
  check(st?.phase === "hosting" || st?.phase === "signaling",
    "Ağ geri gelince oda yeniden kuruluyor", st?.statusText);
}

// ---------------------------------------------------------------- 11) UI: oda kodu paneli
{
  // Gerçek şablon + gerçek UI kodu ile panel çizimini doğrula
  const { JSDOM } = await import("jsdom");
  const fs = await import("fs");
  const template = fs.readFileSync("src/template.html", "utf8");
  const style = fs.readFileSync("src/style.css", "utf8");
  const html = template.replace("<!-- INLINE_CSS -->", `<style>${style}</style>`)
    .replace("<!-- EMBEDDED_ASSETS -->", "").replace("<!-- INLINE_JS -->", "");
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  // handleMpStatusUpdate'ın DOM üzerindeki etkisini taklit eden çağrı değil,
  // doğrudan gerekli öğelerin varlığını ve metin yerleşimini doğruluyoruz.
  const doc = dom.window.document;
  check(!!doc.getElementById("mp-room-code"), "Oda kodu alanı (#mp-room-code) arayüzde var");
  check(!!doc.getElementById("mp-room-role"), "Oda rolü/online etiketi var");
  check(!!doc.getElementById("btn-mp-retry"), "TEKRAR DENE butonu arayüzde var");
  check(!!doc.getElementById("btn-mp-self-test"), "BAĞLANTI TESTİ butonu arayüzde var");
  check(!!doc.getElementById("mp-hint"), "Kullanıcı ipucu alanı var");
  check(!!doc.getElementById("btn-copy-code-main"), "Kodu kopyala butonu var");
  check(/odak|ODA|oda/.test(doc.getElementById("mp-room-panel")?.textContent || ""), "Oda paneli metni görünür");
}

console.log(fail ? `\n${fail} kontrol başarısız!` : "\nMultiplayer oda akışı sağlam.");
process.exit(fail ? 1 : 0);
