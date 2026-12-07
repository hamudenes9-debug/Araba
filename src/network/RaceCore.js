/**
 * HOT DRİFT — Online yarış çekirdeği (ağdan bağımsız, saf mantık).
 *
 * Bu dosya WebRTC/PeerJS'e hiç dokunmaz; böylece ağ olmadan (jsdom'da bile)
 * geri sayım, yarış, sıralama ve lobi mantığı test edilebilir. Ağ katmanı
 * src/network/OnlineRace.js bunu peer'lara bağlar.
 *
 * Akış:  lobi → (herkes HAZIR) → geri sayım 3‑2‑1‑GO → yarış (süre) → sonuç
 *
 * Sahiplik: oda sahibi (host) otoritedir. Yarış başlangıç saati TEK bir
 * "sunucu zamanı" damgasıdır (host Date.now() + ölçülen kayma); böylece her
 * istemci aynı saniyede "GO" görür ve bitiş süreleri karşılaştırılabilir olur.
 * Araç konumları yarışta sadece kozmetiktir — yarışı skor (drift puanı) belirler.
 */

export const RACE = {
  COUNTDOWN_FROM: 3,      // 3‑2‑1
  PRE_GO_MS: 600,         // "GO" öncesi ekstra bekleme (3 → 2 → 1 → GO)
  RACE_MS: 90_000,        // yarış süresi (90 sn)
  GRACE_MS: 2_000,        // bitişte bağlantı gecikmesi payı
  MAX_PLAYERS: 8,
  RESULTS_MS: 9_000,      // sonuç ekranı süresi
};

/** Oyuncu durumu — ağda değişen her şey burada. */
export function makePlayer({ id, name, carId, isHost = false }) {
  return {
    id,
    name: (name || "Sürücü").slice(0, 16),
    carId: carId || null,
    isHost,
    ready: false,
    joinedAt: Date.now(),
    score: 0,
    bestCombo: 0,
    maxSpeed: 0,   // km/s
    laps: 0,
    finished: false,
    finishMs: null, // yarış başlangıcından itibaren bitiş süresi
    ping: 0,
  };
}

/** Deterministik "rastgele" oda kodu (test edilebilirlik için seed alır). */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // I,O,0,1 yok (karışmasın)
export function makeRoomCode(rand = Math.random, len = 5) {
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
  return out;
}

/**
 * "Rastgele katıl" için hızlı eşleşme havuzu.
 * Gerçek sunucu olmadan çalıştığı için (itch.io = statik dosya) kod havuzu
 * burada üretilir: istemci sırayla dener, ilk açık odaya girer; hiçbiri yoksa
 * kendi odasını kurar. Deterministik sıra → iki oyuncu aynı anda arasa da
 * aynı koda yakınsar.
 */
export function quickMatchCandidates(seed, count = 8) {
  const pool = [];
  let s = 0;
  for (let i = 0; i < String(seed).length; i++) s = (s * 31 + String(seed).charCodeAt(i)) >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    let code = "";
    for (let k = 0; k < 5; k++) code += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
    pool.push(code);
  }
  return pool;
}

/**
 * Lobi durum makinesi. Yarış yoksa null döner.
 * phase: "lobby" | "countdown" | "racing" | "finished"
 */
export class RaceCore {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.players = new Map();
    this.roomCode = "";
    this.phase = "lobby";
    this.countdownStart = 0;   // ms — geri sayımın başladığı an
    this.raceStartAt = 0;      // ms — "GO" anı (sunucu zamanı)
    this.raceEndAt = 0;
    this.startedBy = "";
    this.resultsAt = 0;
  }

  setRoom(code) {
    this.roomCode = code;
  }

  addPlayer(p) {
    if (this.players.size >= RACE.MAX_PLAYERS) return false;
    if (!this.players.has(p.id)) this.players.set(p.id, makePlayer(p));
    return true;
  }

  /** Ağdan gelen kısmi güncelleme (skor, hazır, araç...). */
  updatePlayer(id, patch) {
    const p = this.players.get(id);
    if (!p) return null;
    // Yarış bittiyse skor/bitiş bilgisi dondurulur (geç gelen paket bozmasın)
    if (p.finished && (patch.score !== undefined || patch.finishMs !== undefined)) return p;
    Object.assign(p, patch);
    return p;
  }

  removePlayer(id) {
    this.players.delete(id);
  }

  get list() {
    return [...this.players.values()];
  }

  get readyCount() {
    return this.list.filter((p) => p.ready).length;
  }

  /** Herkes hazır mı? (en az 2 oyuncu) */
  get allReady() {
    return this.players.size >= 2 && this.readyCount === this.players.size;
  }

  /** Host yarışı başlatır: geri sayım + yarış penceresi hesaplanır. */
  startRace(byId = "") {
    if (this.phase === "countdown" || this.phase === "racing") return false;
    if (!this.allReady) return false;
    const t = this.now();
    this.phase = "countdown";
    this.countdownStart = t;
    this.raceStartAt = t + RACE.COUNTDOWN_FROM * 1000 + RACE.PRE_GO_MS;
    this.raceEndAt = this.raceStartAt + RACE.RACE_MS;
    this.startedBy = byId;
    for (const p of this.players.values()) {
      p.finished = false;
      p.finishMs = null;
      p.score = 0;
      p.bestCombo = 0;
      p.maxSpeed = 0;
    }
    return true;
  }

  /** Sunucu zamanı → geri sayım sayısı (3,2,1 → 0 = GO) ve yarış ilerlemesi. */
  tick() {
    if (this.phase === "countdown") {
      if (this.now() >= this.raceStartAt) this.phase = "racing";
    } else if (this.phase === "racing") {
      if (this.now() >= this.raceEndAt) this.finishRace();
    } else if (this.phase === "finished") {
      if (this.resultsAt && this.now() - this.resultsAt > RACE.RESULTS_MS) this.reset();
    }
    return this.snapshot();
  }

  /** Geri sayımda gösterilecek sayı: 3, 2, 1 (0 = GO anı). */
  get countdownNumber() {
    if (this.phase !== "countdown") return 0;
    const left = this.raceStartAt - this.now();
    // 3 → 2 → 1 ekranları: toplam (COUNTDOWN_FROM+1) aralık, son aralık "GO"
    if (left <= RACE.PRE_GO_MS) return 0;
    return Math.min(RACE.COUNTDOWN_FROM, Math.ceil((left - RACE.PRE_GO_MS) / 1000));
  }

  get timeLeftMs() {
    if (this.phase !== "racing") return 0;
    return Math.max(0, this.raceEndAt - this.now());
  }

  /** Yerel oyuncu skorunu yaz (her karede çağrılabilir). */
  reportLocal(id, { score, bestCombo, maxSpeed } = {}) {
    const p = this.players.get(id);
    if (!p || this.phase !== "racing" || p.finished) return;
    if (typeof score === "number") p.score = Math.max(p.score, score);
    if (typeof bestCombo === "number") p.bestCombo = Math.max(p.bestCombo, bestCombo);
    if (typeof maxSpeed === "number") p.maxSpeed = Math.max(p.maxSpeed, maxSpeed);
  }

  /** Süre doldu: skora göre sırala, bitiş sürelerini damgala. */
  finishRace() {
    if (this.phase === "finished") return;
    this.phase = "finished";
    this.resultsAt = this.now();
    for (const p of this.players.values()) {
      if (!p.finished) {
        p.finished = true;
        p.finishMs = RACE.RACE_MS;
      }
    }
  }

  /** Sıralama: önce skor (yüksek), eşitse en iyi seri, sonra bitiş süresi. */
  get ranking() {
    return this.list
      .slice()
      .sort((a, b) => b.score - a.score || b.bestCombo - a.bestCombo || (a.finishMs ?? 1e9) - (b.finishMs ?? 1e9));
  }

  reset() {
    this.phase = "lobby";
    this.countdownStart = 0;
    this.raceStartAt = 0;
    this.raceEndAt = 0;
    this.resultsAt = 0;
    for (const p of this.players.values()) {
      p.ready = false;
      p.finished = false;
      p.finishMs = null;
      p.score = 0;
      p.bestCombo = 0;
      p.maxSpeed = 0;
    }
  }

  snapshot() {
    return {
      roomCode: this.roomCode,
      phase: this.phase,
      players: this.list,
      countdown: this.countdownNumber,
      timeLeftMs: this.timeLeftMs,
      ranking: this.ranking,
      raceStartAt: this.raceStartAt,
      raceEndAt: this.raceEndAt,
    };
  }

  /** Ağda paylaşılacak kompakt durum. */
  serialize() {
    return {
      roomCode: this.roomCode,
      phase: this.phase,
      countdownStart: this.countdownStart,
      raceStartAt: this.raceStartAt,
      raceEndAt: this.raceEndAt,
      startedBy: this.startedBy,
      players: this.list.map((p) => ({
        id: p.id, name: p.name, carId: p.carId, isHost: p.isHost, ready: p.ready,
        score: Math.round(p.score), bestCombo: p.bestCombo, maxSpeed: Math.round(p.maxSpeed),
        finished: p.finished, finishMs: p.finishMs,
      })),
    };
  }

  applyRemote(state) {
    if (!state) return;
    this.roomCode = state.roomCode || this.roomCode;
    this.phase = state.phase || this.phase;
    this.countdownStart = state.countdownStart || 0;
    this.raceStartAt = state.raceStartAt || 0;
    this.raceEndAt = state.raceEndAt || 0;
    this.startedBy = state.startedBy || "";
    if (Array.isArray(state.players)) {
      const seen = new Set();
      for (const p of state.players) {
        seen.add(p.id);
        const cur = this.players.get(p.id) || makePlayer(p);
        Object.assign(cur, p);
        this.players.set(p.id, cur);
      }
      for (const id of [...this.players.keys()]) if (!seen.has(id)) this.players.delete(id);
    }
  }
}

/** Sıralama madalyası (1., 2., 3.). */
export const medalFor = (rank) => (rank === 1 ? "🥇" : rank === 2 ? "🥈" : rank === 3 ? "🥉" : `${rank}.`);

/** Skoru HUD'da göstermek için kısalt (12.345 → 12.3k). */
export function shortScore(n) {
  const v = Math.round(n || 0);
  if (v < 1000) return String(v);
  if (v < 1e6) return (v / 1000).toFixed(v < 10000 ? 1 : 0).replace(/\.0$/, "") + "k";
  return (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
}
