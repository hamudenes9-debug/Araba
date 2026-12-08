/**
 * HOT DRİFT — Online yarış ağ katmanı (PeerJS / WebRTC).
 *
 * Neden PeerJS: oyun itch.io'da statik dosya olarak çalışıyor; kendi sunucumuz
 * yok. PeerJS'in ücretsiz sinyal sunucusu (0.peerjs.com) oda kodu → peer
 * eşleşmesini yapıyor, gerçek trafik WebRTC ile doğrudan (P2P) akıyor.
 * TURN rölesi korunuyor: SIM arkasındaki mobil/ev ağları ancak onunla eşleşir.
 *
 * Yetki: oda sahibi (host) yarışın saati ve sıralaması için otoritedir.
 * Konumlar yarışta kozmetik; yarışı drift skoru belirler (bkz. RaceCore).
 */
import { Peer } from "peerjs";
import { RaceCore, RACE, makeRoomCode, quickMatchCandidates, makePlayer } from "./RaceCore.js";

const PEER_PREFIX = "hotdrift-v8-";
const SIGNAL_TIMEOUT_MS = 15000;
const CONNECT_TIMEOUT_MS = 20000;
const STATE_HZ = 20; // konum yayın frekansı

const EXTRA_STUN = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];
const PEERJS_DEFAULT_ICE = [
  { urls: "stun:stun.l.google.com:19302" },
  {
    urls: ["turn:eu-0.turn.peerjs.com:3478", "turn:us-0.turn.peerjs.com:3478"],
    username: "peerjs",
    credential: "peerjsp",
  },
];

/** PeerJS varsayılan ICE listesini okur; TURN her koşulda korunur. */
function mergeIceServers(PeerClass) {
  const candidates = [
    PeerClass?.defaultConfig?.iceServers,
    PeerClass?.prototype?.defaultConfig?.iceServers,
    PeerClass?.DEFAULT_CONFIG?.iceServers,
  ];
  const base = candidates.find((l) => Array.isArray(l) && l.length) || PEERJS_DEFAULT_ICE;
  const seen = new Set();
  const all = [];
  for (const srv of [...base, ...EXTRA_STUN, ...PEERJS_DEFAULT_ICE]) {
    const key = JSON.stringify(srv.urls);
    if (seen.has(key)) continue;
    seen.add(key);
    all.push(srv);
  }
  return { iceServers: all, sdpSemantics: "unified-plan" };
}

const peerIdFor = (code, role) => `${PEER_PREFIX}${role}-${code}`;

export class OnlineRace {
  /**
   * @param {object} opts
   * @param {(s:object)=>void} opts.onChange  lobi/yarış durumu değişti
   * @param {(msg:string, color?:string)=>void} opts.onCallout
   * @param {()=>{id:string,name:string,carId:string}} opts.getLocalInfo
   */
  constructor({ onChange, onCallout, onChat, onHorn, getLocalInfo } = {}) {
    this.onChange = onChange || (() => {});
    this.onCallout = onCallout || (() => {});
    this.onChat = onChat || (() => {});
    this.onHorn = onHorn || (() => {});
    this.getLocalInfo = getLocalInfo || (() => ({ id: "p_" + Math.random().toString(36).slice(2, 8), name: "Sürücü", carId: null }));

    this.core = new RaceCore();
    this.role = "offline"; // offline | host | client
    this.phase = "idle";   // idle | signaling | hosting | joining | online | failed
    this.statusText = "Çevrimdışı";
    this.hint = "";
    this.peer = null;
    this.hostConn = null;
    this.clientConns = new Map(); // peerId → DataConnection
    this.remotes = new Map();     // playerId → { state, last }
    this.sendAccum = 0;
    this.searching = false;
    this._searchIndex = 0;
    this._deadline = null;
    this.localId = this.getLocalInfo().id;

    // SOHBET: son 60 mesaj (bellekte; sunucuya hiçbir şey yazılmaz)
    this.chat = [];
    this.chatSeq = 0;
    // TAKIL modu: yarış yok, geri sayım yok — sadece serbest sürüş + sohbet
    this.cruise = false;
  }

  get isOnline() {
    return this.phase === "online" && (this.role === "host" || this.role === "client");
  }

  get roomCode() {
    return this.core.roomCode;
  }

  // -------------------------------------------------------------------------
  // Durum yayını
  // -------------------------------------------------------------------------
  _push(extra = {}) {
    const core = this.core.snapshot();
    // DİKKAT: `phase` ağ durumudur (idle/signaling/online…). Yarış fazı
    // (lobby/countdown/racing/finished) `core.phase` altında ayrıca verilir;
    // UI geri sayım/HUD/sonuç katmanlarını buna göre açar.
    const snap = {
      ...core,
      core: { phase: core.phase, countdown: core.countdown, timeLeftMs: core.timeLeftMs, ranking: core.ranking },
      role: this.role,
      phase: this.phase,
      statusText: this.statusText,
      hint: this.hint,
      ...extra,
    };
    this.onChange(snap);
    return snap;
  }

  /**
   * UI'nin çizim için kullandığı anlık durum. `_push()` ile aynı biçimde
   * döner: `core.phase` yarış fazıdır (lobby/countdown/racing/finished),
   * `phase` ağ durumudur. `main.js` lobi açılışında bunu çağırır — bu metot
   * eksikken lobi her açılışta TypeError ile yarıda kalıyordu.
   */
  getSnapshotSafe() {
    try {
      return this._push();
    } catch {
      return { ...this.core.snapshot(), core: this.core.snapshot(), role: this.role, phase: this.phase, statusText: this.statusText, hint: this.hint };
    }
  }

  /** Sohbete mesaj ekler ve dinleyicilere haber verir. */
  _pushChat(entry) {
    this.chat.push(entry);
    if (this.chat.length > 60) this.chat.shift();
    try { this.onChat?.(entry, this.chat); } catch {}
  }

  /** Sohbet mesajı gönder (oda varsa ağa da gider). */
  /** Korna çalındı — odadaki diğer oyunculara bildir (kısa tek paket). */
  sendHorn() {
    if (!this.isOnline) return false;
    const wire = { t: "horn", id: this.localId };
    try {
      if (this.role === "host") this._relay(wire, null);
      else this.hostConn?.send(wire);
      return true;
    } catch {
      return false;
    }
  }

  sendChat(text) {
    const msg = String(text || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!msg) return false;
    const entry = {
      seq: ++this.chatSeq,
      id: this.localId,
      name: this._localInfo().name || "Sürücü",
      text: msg,
      at: Date.now(),
      mine: true,
    };
    this._pushChat(entry);
    const wire = { t: "chat", id: entry.id, name: entry.name, text: entry.text, at: entry.at };
    if (this.role === "host") this._relay(wire, null);
    else { try { this.hostConn?.send(wire); } catch {} }
    return true;
  }

  _setPhase(phase, statusText, hint = "") {
    this.phase = phase;
    this.statusText = statusText;
    this.hint = hint;
    this._push();
  }

  _localInfo() {
    const info = this.getLocalInfo();
    this.localId = info.id;
    return info;
  }

  _addSelf(isHost) {
    const info = this._localInfo();
    this.core.addPlayer({ id: info.id, name: info.name, carId: info.carId, isHost });
  }

  // -------------------------------------------------------------------------
  // Oda kurma
  // -------------------------------------------------------------------------
  async hostRoom(customCode = "") {
    this.leave();
    const code = (customCode || makeRoomCode()).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || makeRoomCode();
    this.role = "host";
    this.core = new RaceCore();
    this.core.setRoom(code);
    this._addSelf(true);
    this._setPhase("signaling", `Oda kuruluyor… ${code}`);

    let started = await this._createPeer(peerIdFor(code, "host"));
    if (!started && /kullanımda/.test(this.hint) && !customCode) {
      // Kod başkasında: yeni kodla tekrar (rastgele eşleşmede sık olur)
      const code2 = makeRoomCode();
      this.core.setRoom(code2);
      this._setPhase("signaling", `Oda kuruluyor… ${code2}`);
      started = await this._createPeer(peerIdFor(code2, "host"));
    }
    if (!started) {
      // Sinyal sunucusu yok: aynı cihazda sekmeler arası yine de oynanabilsin
      this._setPhase("failed", "Sinyal sunucusuna ulaşılamadı", "İnternet bağlantını kontrol et. Aynı cihazda iki sekme açıp oda koduyla yine de deneyebilirsin.");
      return false;
    }
    this.peer.on("connection", (conn) => this._acceptConnection(conn));
    this._setPhase("online", `Oda ${code} açık — kod paylaş`, "Arkadaşın kodu girsin ya da rastgele eşleşmeyi dene.");
    this.onCallout?.(`🌐 ODA ${code} AÇILDI`, "#22d3ee");
    return true;
  }

  _createPeer(id, timeoutMs = SIGNAL_TIMEOUT_MS) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(this._deadline);
        resolve(ok);
      };
      try {
        this.peer = new Peer(id, { config: mergeIceServers(Peer) });
      } catch (err) {
        this.hint = String(err?.message || err);
        finish(false);
        return;
      }
      this._deadline = setTimeout(() => {
        this.hint = `Sinyal sunucusu ${Math.round(timeoutMs / 1000)} sn içinde yanıt vermedi`;
        finish(false);
      }, timeoutMs);

      this.peer.on("open", () => finish(true));
      this.peer.on("error", (err) => {
        const type = err?.type || "";
        if (type === "unavailable-id") {
          this.hint = "Bu oda kodu şu an kullanımda";
        } else if (type === "network" || type === "server-error" || type === "socket-error") {
          this.hint = "Sinyal sunucusuna ulaşılamıyor";
        } else if (type !== "peer-unavailable") {
          this.hint = String(err?.message || type || "bağlantı hatası");
        }
        if (!settled) finish(false);
      });
      this.peer.on("disconnected", () => {
        try { this.peer?.reconnect(); } catch {}
      });
    });
  }

  _acceptConnection(conn) {
    const onOpen = () => {
      if (this.clientConns.get(conn.peer) === conn) return; // iki kez kurulmasın
      this.clientConns.set(conn.peer, conn);
      try { conn.send({ t: "hello", role: "host", code: this.roomCode }); } catch {}
      this._broadcastState();
      this._push();
    };
    // Bağlantı biz dinleyiciyi takmadan önce açılmış olabilir (PeerJS yarışı):
    // o durumda "open" olayı bir daha gelmez → hemen kur.
    if (conn.open) onOpen();
    else conn.on("open", onOpen);
    conn.on("data", (msg) => this._onData(msg, conn));
    const drop = () => {
      this.clientConns.delete(conn.peer);
      this._push();
    };
    conn.on("close", drop);
    conn.on("error", drop);
  }

  // -------------------------------------------------------------------------
  // Odaya katılma
  // -------------------------------------------------------------------------
  async joinRoom(codeInput) {
    const code = String(codeInput || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length < 4) {
      this.onCallout?.("Oda kodu en az 4 karakter", "#ef4444");
      return false;
    }
    this.leave();
    this.role = "client";
    this.core = new RaceCore();
    this.core.setRoom(code);
    this._addSelf(false); // kendini listede tut (host onayı gelene kadar görünür)
    this._setPhase("signaling", `Odaya bağlanılıyor… ${code}`);

    const ok = await this._createPeer(peerIdFor(code, this._localInfo().id));
    if (!ok) {
      this._setPhase("failed", "Odaya bağlanılamadı", this.hint || "Sinyal sunucusuna ulaşılamadı.");
      return false;
    }
    return await this._connectToHost(code);
  }

  _connectToHost(code, timeoutMs = CONNECT_TIMEOUT_MS) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(this._deadline);
        resolve(ok);
      };
      const conn = this.peer.connect(peerIdFor(code, "host"), { reliable: true });
      this.hostConn = conn;
      this._deadline = setTimeout(() => {
        this.hint = `Oda sahibine ulaşılamadı (${Math.round(timeoutMs / 1000)} sn)`;
        try { conn.close(); } catch {}
        finish(false);
      }, timeoutMs);

      conn.on("open", () => {
        const info = this._localInfo();
        conn.send({ t: "join", player: { id: info.id, name: info.name, carId: info.carId } });
        this._setPhase("online", `Odaya katıldın: ${code}`, "Oda sahibi yarışı başlatana kadar bekle.");
        this.onCallout?.(`✅ ODAYA KATILDIN: ${code}`, "#22c55e");
        finish(true);
      });
      conn.on("data", (msg) => this._onData(msg, conn));
      conn.on("close", () => {
        if (this.phase === "online") {
          this._setPhase("failed", "Bağlantı koptu", "Oda kapatılmış olabilir.");
        }
        finish(false);
      });
      conn.on("error", () => finish(false));
      this.peer.on("error", (err) => {
        if (err?.type === "peer-unavailable") {
          this.hint = `Oda bulunamadı: ${code}`;
          finish(false);
        }
      });
    });
  }

  /**
   * RASTGELE EŞLEŞME: sırayla aday kodları dener.
   * İlk açık odaya katılır; hiçbiri yoksa kendi odasını kurar (host).
   * Böylece sunucu olmadan da "rastgele katıl" iki oyuncuyu buluşturur.
   */
  async quickMatch() {
    if (this.searching) return;
    this.searching = true;
    const info = this._localInfo();
    const candidates = quickMatchCandidates(info.id);
    this.onCallout?.("🔎 RASTGELE ODA ARIYOR…", "#22d3ee");

    for (let i = 0; i < candidates.length; i++) {
      if (!this.searching) return false;
      const code = candidates[i];
      this._searchIndex = i;
      this._setPhase("joining", `Aranıyor… (${i + 1}/${candidates.length}) ${code}`);
      // Kısa zaman aşımıyla katılmayı dene
      const joined = await this._tryQuickJoin(code);
      if (joined) {
        this.searching = false;
        return true;
      }
    }
    this.searching = false;
    // Kimse yok → oda kur
    this.onCallout?.("Kimse bulunamadı — ODA KURULUYOR", "#fbbf24");
    return await this.hostRoom(candidates[0]);
  }

  async _tryQuickJoin(code) {
    this.role = "client";
    this.core = new RaceCore();
    this.core.setRoom(code);
    this._addSelf(false);
    const ok = await this._createPeer(peerIdFor(code, this._localInfo().id), 6000);
    if (!ok) return false;
    return await this._connectToHost(code, 6000);
  }

  cancelSearch() {
    this.searching = false;
    this.leave();
  }

  // -------------------------------------------------------------------------
  // Veri
  // -------------------------------------------------------------------------
  _onData(msg, conn) {
    if (!msg || typeof msg !== "object") return;
    if (this.role === "host") {
      switch (msg.t) {
        case "join": {
          const p = msg.player || {};
          if (this.core.players.size >= RACE.MAX_PLAYERS) {
            conn.send({ t: "full" });
            return;
          }
          this.core.addPlayer({ id: p.id, name: p.name, carId: p.carId, isHost: false });
          this.onCallout?.(`👋 ${p.name} katıldı`, "#22d3ee");
          this._broadcastState();
          this._push();
          break;
        }
        case "ready":
          this.core.updatePlayer(msg.id, { ready: !!msg.ready, carId: msg.carId || undefined });
          this.maybeAutoStart();
          this._broadcastState();
          this._push();
          break;
        case "score":
          this.core.updatePlayer(msg.id, { score: msg.score, bestCombo: msg.bestCombo, maxSpeed: msg.maxSpeed });
          break;
        case "finish":
          this.core.updatePlayer(msg.id, { finished: true, finishMs: msg.finishMs });
          this._broadcastState();
          break;
        case "pos":
        case "state": {
          // Misafir konum paketi → kaydet + diğer misafirlere dağıt (rôle).
          // Format HER ZAMAN düz olmalı: { t:"pos", id, x, y, z, h, car }
          // (iç içe {pos:{...}} kaydedilirse istemcide x/z undefined olur ve
          // araba (0,0,0)'a düşer — görünmez olur.)
          const flat = this._flattenPos(msg);
          if (flat) {
            this.remotes.set(flat.id, { pos: flat, last: Date.now() });
            this._relay({ ...flat, t: "pos" }, conn);
          }
          break;
        }
        case "chat": {
          const entry = {
            seq: ++this.chatSeq,
            id: msg.id || "?",
            name: String(msg.name || "Sürücü").slice(0, 16),
            text: String(msg.text || "").slice(0, 120),
            at: msg.at || Date.now(),
            mine: msg.id === this.localId,
          };
          if (!entry.text) break;
          this._pushChat(entry);
          // Gönderen hariç herkese ilet (host kendi mesajını zaten ekledi)
          this._relay({ t: "chat", id: entry.id, name: entry.name, text: entry.text, at: entry.at }, conn);
          break;
        }
        case "horn": {
          // Korna: yalnızca ilet, durum değiştirmez
          const hornMsg = { t: "horn", id: msg.id || "?" };
          this.onHorn?.(hornMsg.id);
          this._relay(hornMsg, conn);
          break;
        }
        case "leave":
          this.core.removePlayer(msg.id);
          this.remotes.delete(msg.id);
          this._broadcastState();
          this._push();
          break;
        default:
          break;
      }
    } else {
      switch (msg.t) {
        case "core":
        case "state": // eski paket adı (uyumluluk)
          if (msg.core) {
            this.core.applyRemote(msg.core);
            this._push();
          }
          break;
        case "pos": {
          const flat = this._flattenPos(msg);
          if (flat && flat.id !== this.localId) this.remotes.set(flat.id, { pos: flat, last: Date.now() });
          break;
        }
        case "chat":
          this._pushChat({
            seq: ++this.chatSeq,
            id: msg.id || "?",
            name: String(msg.name || "Sürücü").slice(0, 16),
            text: String(msg.text || "").slice(0, 120),
            at: msg.at || Date.now(),
            mine: msg.id === this.localId,
          });
          break;
        case "horn":
          this.onHorn?.(msg.id || "?");
          break;
        case "full":
          this._setPhase("failed", "Oda dolu", "En fazla 8 sürücü.");
          break;
        case "start":
          this.core.applyRemote(msg.core);
          this._push();
          break;
        case "kicked":
          this.leave();
          this._setPhase("failed", "Odadan çıkarıldın", "");
          break;
        default:
          break;
      }
    }
  }

  /**
   * Konum paketini tek biçime indirger. Hem düz ({id,x,z}) hem iç içe
   * ({id,pos:{x,z}}) paketleri kabul eder — eski/yeni istemciler karışık
   * sürümlerde birbirini görebilsin diye.
   */
  _flattenPos(msg) {
    if (!msg) return null;
    const src = msg.pos && typeof msg.pos === "object" ? msg.pos : msg;
    const id = msg.id || src.id;
    if (!id) return null;
    const x = Number(src.x);
    const z = Number(src.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return {
      id,
      x,
      y: Number.isFinite(Number(src.y)) ? Number(src.y) : 0,
      z,
      h: Number.isFinite(Number(src.h)) ? Number(src.h) : 0,
      car: src.car || null,
      // Araç rengi (yalnızca başka oyuncuların araçlarını doğru renkte
      // göstermek için — oyun mekaniğini etkilemez)
      paint: typeof src.paint === "string" ? src.paint.slice(0, 9) : null,
    };
  }

  /** Host: kendi konumunu tüm misafirlere dağıt. */
  _relayPos(payload) {
    for (const c of this.clientConns.values()) {
      try { c.send(payload); } catch {}
    }
  }

  _relay(msg, exceptConn) {
    for (const c of this.clientConns.values()) {
      if (c === exceptConn) continue;
      try { c.send(msg); } catch {}
    }
  }

  _broadcastState() {
    if (this.role !== "host") return;
    const payload = { t: "core", core: this.core.serialize() };
    for (const c of this.clientConns.values()) {
      try { c.send(payload); } catch {}
    }
  }

  // -------------------------------------------------------------------------
  // Lobi işlemleri
  // -------------------------------------------------------------------------
  setReady(ready) {
    this.core.updatePlayer(this.localId, { ready: !!ready });
    if (this.role === "client") {
      try { this.hostConn?.send({ t: "ready", id: this.localId, ready: !!ready, carId: this.core.players.get(this.localId)?.carId }); } catch {}
    } else {
      this.maybeAutoStart();
      this._broadcastState();
    }
    this._push();
    return this.core.players.get(this.localId)?.ready;
  }

  /** Host: herkes hazırsa yarışı 3‑2‑1 ile başlat. */
  maybeAutoStart() {
    if (this.role !== "host") return false;
    if (!this.core.allReady) return false;
    if (this.core.phase !== "lobby") return false;
    this.core.startRace(this.localId);
    this._broadcastState();
    this._push();
    // Sıralama paketleri aynı anda gidebiliyor; istemci "start" olayını
    // ayrıca alır ve kesin fazı buradan uygular.
    for (const c of this.clientConns.values()) {
      try { c.send({ t: "start", core: this.core.serialize() }); } catch {}
    }
    this.onCallout?.("🏁 YARIŞ BAŞLIYOR!", "#fbbf24");
    return true;
  }

  /** Host: 3‑2‑1 geri sayımına zorla başla (hazır olmayanlar da girer). */
  // -------------------------------------------------------------------------
  // TAKIL MODU (cruise): yarış yok — sadece serbest sürüş + sohbet
  // -------------------------------------------------------------------------
  /**
   * Takıl modunu açar. `code` verilmezse tek başına (çevrimdışı) takılma;
   * verilirse host olarak buluşma açar. Yarış fazı hiç başlamaz, geri sayım
   * yok, skor yok — oyuncular pistte serbestçe gezer ve sohbet eder.
   */
  async startCruise(code = "") {
    this.leave();
    this.cruise = true;
    const room = (code || makeRoomCode()).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || makeRoomCode();
    this.role = "host";
    this.core = new RaceCore();
    this.core.setRoom(room);
    this._addSelf(true);
    this._setPhase("signaling", `Buluşma açılıyor… ${room}`);

    const started = await this._createPeer(peerIdFor(room, "host"));
    if (!started) {
      // Sinyal yok: yine de tek başına takıl (oyun çalışmaya devam eder)
      this.role = "offline";
      this.cruise = true;
      this.core.setRoom("");
      this._setPhase("idle", "Tek başına takılıyorsun", "Buluşma için internet gerekir, tek başına serbest sürüş açık.");
      return false;
    }
    this.peer.on("connection", (conn) => this._acceptConnection(conn));
    this._setPhase("online", `Buluşma ${room} açık`, "Kodu paylaş ya da arkadaşın kodu girsin. Sohbet açık!");
    this.onCallout?.(`🅿️ BULUŞMA ${room} AÇILDI`, "#a855f7");
    return true;
  }

  /** Buluşmaya kodla katıl (cruise). */
  async joinCruise(code) {
    const room = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (room.length < 4) {
      this._setPhase("failed", "Buluşma kodu en az 4 karakter", "");
      return false;
    }
    this.leave();
    this.cruise = true;
    const ok = await this.joinRoom(room);
    if (ok) {
      this.cruise = true;
      this._setPhase("online", `Buluşmaya katıldın: ${room}`, "Serbest sürüş başladı — sohbet açık.");
      this.onCallout?.(`🅿️ BULUŞMAYA KATILDIN: ${room}`, "#a855f7");
    }
    return ok;
  }

  forceStart() {
    if (this.role !== "host") return false;
    if (this.core.players.size < 1) return false;
    for (const p of this.core.players.values()) p.ready = true;
    this.core.startRace(this.localId);
    this._broadcastState();
    this._push();
    for (const c of this.clientConns.values()) {
      try { c.send({ t: "start", core: this.core.serialize() }); } catch {}
    }
    return true;
  }

  setLocalCar(carId) {
    this.core.updatePlayer(this.localId, { carId });
    if (this.role === "host") this._broadcastState();
    this._push();
  }

  /** Her karede: geri sayım/bitiş zamanlaması + konum yayını. */
  update(dt, { score = 0, bestCombo = 0, maxSpeed = 0, pos = null } = {}) {
    if (!this.isOnline) return this.core.snapshot();

    const before = this.core.phase;
    const snap = this.core.tick();

    // Yerel skoru yarış boyunca rapor et
    if (this.core.phase === "racing") {
      this.core.reportLocal(this.localId, { score, bestCombo, maxSpeed });
    }
    // Geri sayım sayısı değişti (3→2→1→GO) → UI hemen güncellensin.
    // countdownNumber zamanın bir fonksiyonu (tick'ten bağımsız), bu yüzden
    // son yayınlanan değerle karşılaştırılıyor.
    const cd = this.core.countdownNumber;
    if (this.core.phase === "countdown") {
      if (cd !== this._lastPushedCd) {
        this._lastPushedCd = cd;
        this._push();
      }
    } else {
      this._lastPushedCd = -1;
    }
    if (before !== this.core.phase) {
      if (this.core.phase === "racing") this.onCallout?.("GO! 🏁", "#22c55e");
      if (this.core.phase === "finished") {
        this._broadcastState();
        this.onCallout?.("🏁 YARIŞ BİTTİ", "#fbbf24");
      }
      this._push();
    }

    // Konum (kozmetik) — 20 Hz
    const nowMs = Date.now();
    if (!this._lastSend) this._lastSend = 0;
    if (nowMs - this._lastSend >= 1000 / STATE_HZ || (pos && this._lastSend === 0)) {
      this._lastSend = nowMs;
      const payload = { t: "pos", id: this.localId, pos };
      if (this.role === "host") this._relayPos(payload);
      else {
        try { this.hostConn?.send(payload); } catch {}
      }
      // Skor paketi (daha seyrek ama aynı pakette)
      if (this.core.phase === "racing") {
        const p = this.core.players.get(this.localId);
        const scoreMsg = { t: "score", id: this.localId, score: p?.score || 0, bestCombo: p?.bestCombo || 0, maxSpeed: p?.maxSpeed || 0 };
        if (this.role === "host") this._relay(scoreMsg, null);
        else { try { this.hostConn?.send(scoreMsg); } catch {} }
      }
    }
    return snap;
  }

  /** Uzak oyuncuların son konumları (çizim için). */
  remoteStates() {
    const out = [];
    const now = Date.now();
    for (const [id, r] of this.remotes) {
      if (now - r.last > 4000) continue; // 4 sn sessiz → gösterme
      out.push({ id, ...r.pos });
    }
    return out;
  }

  leave() {
    clearTimeout(this._deadline);
    this.searching = false;
    for (const c of this.clientConns.values()) { try { c.close(); } catch {} }
    this.clientConns.clear();
    if (this.hostConn) { try { this.hostConn.close(); } catch {} }
    this.hostConn = null;
    if (this.peer) { try { this.peer.destroy(); } catch {} }
    this.peer = null;
    this.remotes.clear();
    this.cruise = false;
    this.role = "offline";
    this.core = new RaceCore();
    this._setPhase("idle", "Çevrimdışı");
  }
}
