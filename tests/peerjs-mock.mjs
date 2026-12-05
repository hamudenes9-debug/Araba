/**
 * Test için PeerJS taklidi (kontrollü, deterministik).
 * Gerçek ağ gerekmez; "oda var / yok", "ID meşgul", "bağlantı açıldı" gibi
 * senaryoları testten yönetebilmek için küçük bir kayıt defteri tutar.
 */

const registry = new Map(); // peerId -> FakePeer
export const netListeners = new Set();

/**
 * Bekleyen setTimeout(0/5) işlerinin tamamlanmasını sağlar. Testlerde
 * "önce kur, sonra ağ kes" sırasını deterministik yapar.
 */
export async function awaitPending() {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 8));
}

/** Gerçek ağdaki gibi: bağlantı durumu değişince dinleyicileri uyar. */
export function setNetworkOnline(online) {
  netState.offline = !online;
  for (const fn of netListeners) fn({ online });
}



export const netState = {
  /** true ise sunucu (sinyalizasyon) hiç erişilemez → her iki taraf da hata alır */
  offline: false,
  /** meşgul (rezerve) peer ID'leri */
  takenIds: new Set(),
  peers: registry,
  reset() {
    registry.clear();
    netListeners.clear();
    this.offline = false;
    this.takenIds.clear();
  },
};

class Emitter {
  constructor() {
    this._handlers = {};
  }
  on(event, fn) {
    (this._handlers[event] ||= []).push(fn);
    return this;
  }
  off(event, fn) {
    this._handlers[event] = (this._handlers[event] || []).filter((f) => f !== fn);
    return this;
  }
  emit(event, ...args) {
    for (const fn of this._handlers[event] || []) fn(...args);
  }
}

class FakeConn extends Emitter {
  constructor(localPeer, remoteId) {
    super();
    this.peer = remoteId;
    this.open = false;
    this._remote = null;
  }
  send(data) {
    if (!this.open || !this._remote) return;
    const payload = JSON.parse(JSON.stringify(data));
    setTimeout(() => this._remote.emit("data", payload), 1);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    this.emit("close");
    if (this._remote) {
      this._remote.open = false;
      this._remote.emit("close");
    }
  }
}

/** Sinyal sunucusu şu an erişilebilir mi? */
export function isSignalingOnline() {
  return !netState.offline;
}

export class Peer extends Emitter {
  /**
   * GERÇEK PeerJS 1.5.x davranışı: `defaultConfig` STATİK DEĞİL, örnek
   * (instance) özelliğidir (`this.defaultConfig = DEFAULT_CONFIG`).
   * Bu yüzden `Peer.defaultConfig` undefined'dır — bu bir zamanlar TURN
   * listesinin sessizce kaybolmasına yol açıyordu.
   */
  static DEFAULT_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: ["turn:eu-0.turn.peerjs.com:3478", "turn:us-0.turn.peerjs.com:3478"], username: "peerjs", credential: "peerjsp" },
    ],
    sdpSemantics: "unified-plan",
  };

  constructor(id, options) {
    super();
    this.options = options || {};
    // Gerçek PeerJS: config verilince varsayılan ICE listesi EZİLİR
    this.defaultConfig = Peer.DEFAULT_CONFIG; // örnek özelliği (gerçek PeerJS gibi)
    this._config = this.options.config || this.defaultConfig;
    // Sinyal durumunu KURULUM ANINDA sabitle (testte ağ kesintisi deterministik)
    this._offlineAtConstruction = netState.offline;
    this.id = id || `auto_${Math.random().toString(36).slice(2, 8)}`;
    this.destroyed = false;
    this.connections = new Map();
    this._registered = false;

    const boot = () => {
      if (this.destroyed) return;
      if (this._offlineAtConstruction || netState.offline) {
        this.emit("error", { type: "network", message: "Could not connect to signaling server" });
        return;
      }
      if (netState.takenIds.has(this.id) || registry.has(this.id)) {
        this.emit("error", { type: "unavailable-id", message: "ID is taken" });
        return;
      }
      registry.set(this.id, this);
      this._registered = true;
      this.emit("open", this.id);
    };
    setTimeout(boot, 5);

    // Sinyal sunucusu hazır olduğunda otomatik bağlan (gerçek PeerJS gibi)
    this._onNetChange = ({ online }) => {
      if (online && !this._registered && !this.destroyed) setTimeout(boot, 5);
    };
    netListeners.add(this._onNetChange);
  }

  connect(remoteId) {
    const conn = new FakeConn(this, remoteId);
    this.connections.set(remoteId, conn);
    setTimeout(() => {
      if (this.destroyed) return;
      if (netState.offline) {
        this.emit("error", { type: "network", message: "signaling offline" });
        return;
      }
      const remote = registry.get(remoteId);
      if (!remote || remote.destroyed) {
        this.emit("error", {
          type: "peer-unavailable",
          message: `Could not connect to peer ${remoteId}`,
        });
        return;
      }
      const hostSide = new FakeConn(remote, this.id);
      conn._remote = hostSide;
      hostSide._remote = conn;
      conn.open = true;
      hostSide.open = true;
      remote.connections.set(this.id, hostSide);
      remote.emit("connection", hostSide);
      // Sıra önemli değil: iki taraf da 'open' alır
      setTimeout(() => {
        hostSide.emit("open");
        conn.emit("open");
      }, 1);
    }, 8);
    return conn;
  }

  destroy() {
    this.destroyed = true;
    netListeners.delete(this._onNetChange);
    for (const c of this.connections.values()) {
      try { c.close(); } catch { /* yoksay */ }
    }
    if (registry.get(this.id) === this) registry.delete(this.id);
    this.emit("close");
  }

  disconnected() {}
  reconnect() {}
}

export default { Peer };
