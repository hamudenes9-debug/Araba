/**
 * HOT DRİFT — ONLINE yarış testi.
 *
 * Kapsam:
 *   1. RaceCore (saf mantık): lobi → geri sayım 3‑2‑1 → GO → yarış → sonuç,
 *      sıralama kuralları, oda kodu/eşleşme havuzu, kimlik/kapasite.
 *   2. OnlineRace (ağ katmanı, PeerJS mock ile): oda kurma, kodla katılma,
 *      rastgele eşleşme (biri açar biri katılır), hazır olma, otomatik başlatma,
 *      geri sayım, skor yayını ve iki tarafın aynı sonucu görmesi.
 *
 * Gerçek WebRTC/sinyal sunucusu yok; mock aynı API'yi (open/data/close/error)
 * taklit ediyor. Bu testler ağ olmadan da geçer.
 */
import { RaceCore, RACE, makeRoomCode, quickMatchCandidates, makePlayer, medalFor, shortScore } from "../src/network/RaceCore.js";
import { registry, resetMock, stats } from "./peerjs-mock.mjs";

let fail = 0;
let pass = 0;
const check = (ok, label, extra = "") => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.env.NODE_ENV = "test";

// ===========================================================================
// 1) RaceCore — saf mantık
// ===========================================================================
console.log("\n— RaceCore (yarış mantığı) —");

{
  let clock = 1_000_000;
  const core = new RaceCore({ now: () => clock });
  core.setRoom("ABC12");
  core.addPlayer({ id: "a", name: "Ali", carId: "r34", isHost: true });
  check(core.players.size === 1, "Oyuncu eklendi");
  check(core.orbit === undefined, "Sessiz: beklenmeyen alan yok");

  // Tek oyuncuyla yarış başlamaz
  core.updatePlayer("a", { ready: true });
  check(core.startRace("a") === false, "Tek oyuncuyla yarış başlamaz");

  core.addPlayer({ id: "b", name: "Buse", carId: "civic" });
  core.updatePlayer("b", { ready: true });
  check(core.allReady === true, "İki oyuncu hazır → allReady");

  check(core.startRace("a") === true, "Host yarışı başlattı");
  check(core.phase === "countdown", "Faz: countdown");
  check(core.countdownNumber === 3, `Geri sayım 3 ile başlar (${core.countdownNumber})`);

  clock += 1000;
  check(core.tick().countdown === 2, `1 sn sonra geri sayım 2 (${core.countdownNumber})`);
  clock += 1000;
  check(core.tick().countdown === 1, `2 sn sonra geri sayım 1 (${core.countdownNumber})`);
  clock += 1000;
  check(core.tick().countdown === 0, `3 sn sonra geri sayım 0 = GO ekranı (${core.countdownNumber})`);
  clock += RACE.PRE_GO_MS;
  const started = core.tick();
  check(started.phase === "racing", "Süre dolunca faz: racing (GO)");
  check(started.timeLeftMs > RACE.RACE_MS - 1500, `Yarış süresi ${Math.round(started.timeLeftMs / 1000)} sn`);

  // Skor raporu
  core.reportLocal("a", { score: 12000, bestCombo: 9, maxSpeed: 180 });
  core.reportLocal("b", { score: 34000, bestCombo: 12, maxSpeed: 210 });
  core.reportLocal("a", { score: 50000, bestCombo: 14 }); // büyük skor kazanır
  const ranking = core.ranking;
  check(ranking[0].id === "a" && ranking[0].score === 50000, "Sıralama: en yüksek skor birinci",
    `${ranking[0].name} ${ranking[0].score}`);
  check(ranking[1].id === "b", "İkinci oyuncu doğru");

  // Süre bitişi
  clock += RACE.RACE_MS;
  const done = core.tick();
  check(done.phase === "finished", "Süre dolunca faz: finished");
  check(core.list.every((p) => p.finished && p.finishMs !== null), "Herkes bitiş damgası aldı");

  // Bitişten sonra gelen skor paketi sonucu bozmaz
  core.updatePlayer("b", { score: 999999 });
  check(core.ranking[0].id === "a", "Bitişten sonra gelen skor sıralamayı bozmaz");

  // Sonuç süresi → lobiye dön
  clock += RACE.RESULTS_MS + 10;
  core.tick();
  check(core.phase === "lobby" && core.readyCount === 0, "Sonuç süresi sonunda lobiye dönülür");
}

// Oda kodu / eşleşme havuzu
{
  const code = makeRoomCode(() => 0.5);
  check(/^[A-Z2-9]{5}$/.test(code), `Oda kodu 5 karakter (${code})`);
  const pool1 = quickMatchCandidates("p_abc123", 6);
  const pool2 = quickMatchCandidates("p_abc123", 6);
  check(pool1.length === 6 && pool1.join() === pool2.join(), "Eşleşme havuzu deterministik (aynı seed → aynı kodlar)");
  const pool3 = quickMatchCandidates("p_xyz999", 6);
  check(pool1.join() !== pool3.join(), "Farklı oyuncu farklı havuz");
  check(pool1.every((c) => /^[A-Z2-9]{5}$/.test(c)), "Havuz kodları geçerli biçimde");
}

// Kapasite + yardımcılar
{
  const core = new RaceCore();
  for (let i = 0; i < RACE.MAX_PLAYERS; i++) core.addPlayer({ id: "p" + i, name: "P" + i });
  check(core.players.size === RACE.MAX_PLAYERS, `Kapasite ${RACE.MAX_PLAYERS} oyuncu`);
  check(core.addPlayer({ id: "extra", name: "X" }) === false, "Kapasite dolunca yeni oyuncu reddedilir");
  core.removePlayer("p0");
  check(!core.players.has("p0"), "Oyuncu odadan çıkarılabiliyor");
  check(medalFor(1) === "🥇" && medalFor(4) === "4.", "Madalya biçimi");
  check(shortScore(12345) === "12k" && shortScore(999) === "999", `Skor kısaltma (${shortScore(12345)}, ${shortScore(999)})`);
}

// serialize/applyRemote (host → istemci senkronu)
{
  const host = new RaceCore();
  host.setRoom("SYNC1");
  host.addPlayer({ id: "h", name: "Host", isHost: true });
  host.addPlayer({ id: "c", name: "Client" });
  host.updatePlayer("c", { ready: true });
  host.updatePlayer("h", { ready: true });
  check(host.startRace("h") === true, "Senkron testi: yarış başladı");
  const client = new RaceCore();
  client.applyRemote(host.serialize());
  check(client.roomCode === "SYNC1" && client.players.size === 2, "İstemci lobi durumunu aldı");
  check(client.phase === "countdown", `İstemci geri sayımı gördü (faz: ${client.phase})`);
  check(Math.abs(client.raceEndAt - host.raceEndAt) < 5, "Yarış bitiş saati iki tarafta aynı");
}

// ===========================================================================
// 2) OnlineRace — ağ katmanı (PeerJS mock)
// ===========================================================================
console.log("\n— OnlineRace (oda kur / katıl / rastgele eşleşme) —");

const { OnlineRace } = await import("../src/network/OnlineRace.js");

function makeClient(id, name, carId = "r34") {
  const events = [];
  const r = new OnlineRace({
    onChange: (s) => events.push(s),
    onCallout: () => {},
    getLocalInfo: () => ({ id, name, carId }),
  });
  r._events = events;
  return r;
}

resetMock();

// --- Oda kur + kodla katıl ---
{
  const host = makeClient("host1", "EvSahibi");
  const ok = await host.hostRoom("TEST1");
  check(ok === true, "Oda kuruldu");
  check(host.isOnline && host.role === "host", "Rol: host");
  check(host.roomCode === "TEST1", `Oda kodu: ${host.roomCode}`);
  check(registry.has("hotdrift-v8-host-TEST1"), "Sinyal kaydı oluştu (peer id)");

  const guest = makeClient("guest1", "Misafir", "civic");
  const joined = await guest.joinRoom("test1"); // küçük harf → normalize
  check(joined === true, "Küçük harfli kodla katılım çalışıyor");
  check(guest.isOnline && guest.role === "client", "Rol: client");
  await sleep(60);
  check(host.core.players.size === 2, "Host iki oyuncu görüyor");
  check(guest.core.players.size >= 1, "Misafir lobi durumunu aldı", `${guest.core.players.size} oyuncu`);

  // Hazır olma + otomatik başlatma (host: herkes hazır → 3‑2‑1)
  host.setReady(true);
  guest.setReady(true);
  await sleep(80);
  check(host.core.phase === "countdown", `Host geri sayımı başlattı (${host.core.phase})`);
  check(guest.core.phase === "countdown", `Misafir de geri sayımda (${guest.core.phase})`);
  check(guest.core.countdownNumber >= 1, `Misafir geri sayım sayısını görüyor (${guest.core.countdownNumber})`);

  // Host yarışı zorla başlat (geri sayımı atlayıp yarış fazına geçir)
  host.core.raceStartAt = Date.now() - 1;
  host.core.tick();
  host._broadcastState();
  await sleep(60);
  check(host.core.phase === "racing", "Host yarışta");
  check(guest.core.phase === "racing", `Misafir yarışta (${guest.core.phase})`);

  // Skor yayını: misafir skor gönderir → host'ta görünür
  guest.update(0.04, { score: 25000, bestCombo: 11, maxSpeed: 190, pos: { x: 1, y: 1, z: 1, h: 0 } });
  guest.update(0.04, { score: 25000, bestCombo: 11, maxSpeed: 190, pos: { x: 1, y: 1, z: 1, h: 0 } });
  await sleep(80);
  const gp = host.core.players.get("guest1");
  check(gp && gp.score === 25000, `Misafir skoru host'a ulaştı (${gp?.score})`);
  check(host.remoteStates().some((r) => r.id === "guest1"), "Misafir konumu host'ta kayıtlı");

  // Konum yayını host → misafir
  host.update(0.04, { score: 9000, bestCombo: 6, maxSpeed: 150, pos: { x: 5, y: 1, z: 7, h: 1 } });
  host.update(0.04, { score: 9000, bestCombo: 6, maxSpeed: 150, pos: { x: 5, y: 1, z: 7, h: 1 } });
  await sleep(80);
  check(guest.remoteStates().some((r) => r.id === "host1"), "Host konumu misafirde kayıtlı");

  // Sonuç: host yarışı bitirir → iki taraf aynı sıralamayı görür
  host.core.finishRace();
  host._broadcastState();
  await sleep(80);
  const hRank = host.core.ranking.map((p) => p.id).join(",");
  const gRank = guest.core.ranking.map((p) => p.id).join(",");
  check(hRank === gRank, `İki taraf aynı sıralamayı görüyor (${hRank})`);
  check(hRank.split(",")[0] === "guest1", "Yüksek skorlu misafir birinci");

  guest.leave();
  host.leave();
  resetMock();
}

// --- Rastgele eşleşme: biri oda açar, diğeri katılır ---
{
  // Aynı anda arayan iki oyuncu aynı havuzu dener; ilki oda kurar, ikincisi bulur.
  const a = makeClient("rand_a", "Rastgele A");
  const pool = quickMatchCandidates("rand_a");
  const created = await a.hostRoom(pool[0]);
  check(created, `Rastgele eşleşme: ilk oyuncu oda kurdu (${a.roomCode})`);

  const b = makeClient("rand_b", "Rastgele B");
  const joinedB = await b.joinRoom(pool[0]);
  check(joinedB === true, "İkinci oyuncu açık odaya katıldı");
  await sleep(60);
  check(a.core.players.size === 2 && b.core.players.size >= 1, "Rastgele eşleşmede iki oyuncu buluştu");

  a.leave();
  b.leave();
  resetMock();
}

// --- Var olmayan oda ---
{
  const c = makeClient("lonely", "Yalnız");
  const started = Date.now();
  const ok = await c.joinRoom("ZZZZZ");
  check(ok === false, "Olmayan odaya katılım reddedildi");
  check(/bulunamadı|ulaşılamadı/i.test(c.hint), `Açıklayıcı hata mesajı (${c.hint})`);
  check(Date.now() - started < 9000, "Hata hızlı döndü (sonsuza kadar beklemiyor)");
  c.leave();
  resetMock();
}

// --- Host ayrılınca misafir bilgilendirilir ---
{
  const host = makeClient("h2", "Host2");
  await host.hostRoom("GONE1");
  const guest = makeClient("g2", "Guest2");
  await guest.joinRoom("GONE1");
  await sleep(50);
  host.leave();
  await sleep(80);
  check(guest.phase === "failed" || !guest.isOnline, "Host ayrılınca misafir bağlantı koptu görüyor",
    `faz: ${guest.phase}`);
  guest.leave();
  resetMock();
}

// ===========================================================================
console.log(`\n${pass} kontrol geçti, ${fail} başarısız.`);
if (fail) {
  console.log("ONLINE YARIŞ TESTİ BAŞARISIZ");
  process.exit(1);
}
console.log("Online yarış (lobi · geri sayım · rastgele eşleşme · sonuç) sağlam.");
