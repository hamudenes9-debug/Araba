/**
 * PeerJS sahtesi — tests/online.test.mjs için.
 *
 * Gerçek WebRTC yerine aynı süreçte peer'ları birbirine bağlar:
 *   • Peer(id) — sinyal sunucusu gibi davranır (global registry)
 *   • peer.connect(id) → DataConnection (asenkron "open")
 *   • send() → karşı tarafın "data" olayı (asenkron)
 *   • "error" { type: "peer-unavailable" } — peer yoksa
 *
 * Böylece oda kurma, katılma, rastgele eşleşme, hazır olma, geri sayım,
 * skor yayını ve sonuç sıralaması ağ olmadan test edilebiliyor.
 */

/**
 * Durum global üzerinden paylaşılır: iki ayrı jsdom penceresi (host + misafir)
 * bundle'ın kendi kopyasını çalıştırır, ama aynı sinyal "sunucusunu" görmeleri
 * gerekir (bkz. tests/e2e-online.test.mjs).
 */
const STATE = (globalThis.__PEERJS_MOCK_STATE__ ??= {
  registry: new Map(),                 // id → Peer
  stats: { created: 0, connects: 0, sent: 0 },
});
export const registry = STATE.registry;
export const stats = STATE.stats;

class Emitter {
  constructor() { this._h = new Map(); }
  on(ev, fn) {
    if (!this._h.has(ev)) this._h.set(ev, []);
    this._h.get(ev).push(fn);
    return this;
  }
  emit(ev, ...args) {
    for (const fn of this._h.get(ev) || []) fn(...args);
    return this;
  }
}

export class DataConnection extends Emitter {
  /**
   * Tek bir mantıksal bağlantının iki ucu aynı nesneyi paylaşmaz (gerçek WebRTC
   * gibi): her uç ayrı DataConnection, `_peerEnd` ile eşlenir.
   */
  constructor({ peerId, thisPeer, initiator }) {
    super();
    this.peer = peerId;        // karşı tarafın id'si
    this.open = false;
    this.closed = false;
    this._this = thisPeer;
    this._peerEnd = null;
    this._initiator = initiator;
    this._scheduled = false;
  }

  _open() {
    if (this.open || this.closed) return;
    this.open = true;
    this.emit("open");
  }

  /** Karşı uçtaki bağlantı nesnesini bağlar (mock: peer.on("connection")). */
  _bind(peerEnd) {
    this._peerEnd = peerEnd;
    peerEnd._peerEnd = this;
    queueMicrotask(() => {
      if (this.closed) return;
      this._open();
      peerEnd._open();
    });
  }

  send(msg) {
    if (this.closed || !this._peerEnd) return;
    stats.sent++;
    const payload = JSON.parse(JSON.stringify(msg));
    const target = this._peerEnd;
    queueMicrotask(() => {
      if (target.closed) return;
      target.emit("data", payload);
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    this.emit("close");
    if (this._peerEnd && !this._peerEnd.closed) {
      const other = this._peerEnd;
      this._peerEnd = null;
      other.close();
    }
  }
}

export class Peer extends Emitter {
  constructor(id) {
    super();
    stats.created++;
    this.id = id;
    this.destroyed = false;
    this._conns = [];
    queueMicrotask(() => {
      if (this.destroyed) return;
      if (registry.has(id)) {
        this.emit("error", { type: "unavailable-id", message: "ID is taken" });
        return;
      }
      registry.set(id, this);
      this._online = true;
      this.emit("open", id);
    });
  }

  connect(targetId) {
    stats.connects++;
    const other = registry.get(targetId);
    const conn = new DataConnection({ peerId: targetId, thisPeer: this, initiator: true });
    this._conns.push(conn);
    if (!other) {
      // PeerJS davranışı: nesne döner, biraz sonra "peer-unavailable"
      setTimeout(() => {
        this.emit("error", { type: "peer-unavailable", message: `Could not connect to peer ${targetId}` });
        conn.emit("error", { type: "peer-unavailable" });
      }, 5);
      return conn;
    }
    // Karşı tarafta açılan uç, peer.on("connection") ile bildirilir
    const peerEnd = new DataConnection({ peerId: this.id, thisPeer: other, initiator: false });
    other._conns.push(peerEnd);
    conn._bind(peerEnd);
    queueMicrotask(() => other.emit("connection", peerEnd));
    return conn;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this._online && registry.get(this.id) === this) registry.delete(this.id);
    for (const c of this._conns.slice()) {
      if (!c.closed) {
        c.closed = true;
        c.open = false;
        c.emit("close");
        if (c._peerEnd && !c._peerEnd.closed) {
          const o = c._peerEnd;
          c._peerEnd = null;
          o.closed = true;
          o.open = false;
          o.emit("close");
        }
      }
    }
    this._conns = [];
    this.emit("close");
  }

  disconnect() { this.emit("disconnected"); }
  reconnect() { this.emit("open", this.id); }
}

Peer.defaultConfig = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: ["turn:eu-0.turn.peerjs.com:3478"], username: "peerjs", credential: "peerjsp" },
  ],
};

export const resetMock = () => {
  for (const p of registry.values()) { try { p.destroy(); } catch {} }
  registry.clear();
  stats.created = 0;
  stats.connects = 0;
  stats.sent = 0;
};
