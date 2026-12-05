import * as THREE from "three";
import { Peer } from "peerjs";
import { CARS_CATALOG } from "../data/carsCatalog.js";

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function makeNameplateSprite(name, accent = "#00e5ff") {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 72;
  const ctx = canvas.getContext("2d");
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.9, 0.65, 1);
  sprite.position.set(0, 1.95, 0);
  sprite.renderOrder = 25;

  function redraw(playerName, subText, badgeColor) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(8, 12, 22, 0.82)";
    ctx.strokeStyle = badgeColor || accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(8, 8, canvas.width - 16, canvas.height - 16, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "900 22px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText((playerName || "Sürücü").slice(0, 16), canvas.width / 2, 35);

    ctx.fillStyle = badgeColor || accent;
    ctx.font = "800 15px system-ui, sans-serif";
    ctx.fillText(subText || "ONLINE", canvas.width / 2, 55);
    tex.needsUpdate = true;
  }

  redraw(name, "HAZIR", accent);
  return { sprite, redraw, dispose: () => { tex.dispose(); mat.dispose(); } };
}

export class MultiplayerManager {
  constructor({ scene, collider, trackMeta, loadCarModelById, onStatusChange, onCallout }) {
    this.scene = scene;
    this.collider = collider;
    this.trackMeta = trackMeta;
    this.loadCarModelById = loadCarModelById;
    this.onStatusChange = onStatusChange || (() => {});
    this.onCallout = onCallout || (() => {});

    this.localId = "p_" + Math.random().toString(36).slice(2, 9);
    this.playerName = "Oyuncu" + Math.floor(10 + Math.random() * 89);
    this.roomCode = "";
    this.isHost = false;
    this.connected = false;
    this.statusText = "Çevrimdışı (Tek Oyunculu)";

    this.peer = null;
    this.hostConn = null;
    this.clientConns = new Map(); // peerId -> DataConnection
    this.bc = null; // BroadcastChannel for instant local multi-tab testing

    this.remotes = new Map(); // id -> remote entry
    this.botsEnabled = false;
    this.bots = [];

    this.sendAccum = 0;
    this.tandemCooldown = 0;
  }

  _setStatus(text, connected = this.connected) {
    this.statusText = text;
    this.connected = connected;
    this.onStatusChange({
      connected: this.connected,
      isHost: this.isHost,
      roomCode: this.roomCode,
      statusText: this.statusText,
      playerCount: 1 + this.remotes.size,
      botsEnabled: this.botsEnabled,
    });
  }

  disconnect() {
    if (this.hostConn) {
      try { this.hostConn.close(); } catch {}
      this.hostConn = null;
    }
    for (const c of this.clientConns.values()) {
      try { c.close(); } catch {}
    }
    this.clientConns.clear();
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    if (this.bc) {
      try { this.bc.close(); } catch {}
      this.bc = null;
    }
    for (const [id, r] of this.remotes.entries()) {
      if (!r.isBot) this._removeRemote(id);
    }
    this.isHost = false;
    this.roomCode = "";
    this._setStatus("Çevrimdışı", false);
  }

  _setupBroadcastChannel(code) {
    if (this.bc) {
      try { this.bc.close(); } catch {}
    }
    if (typeof BroadcastChannel !== "undefined") {
      this.bc = new BroadcastChannel(`hot_drift_mp_${code.toUpperCase()}`);
      this.bc.onmessage = (ev) => {
        const msg = ev.data;
        if (msg && msg.type === "state" && msg.state && msg.state.id !== this.localId) {
          this._ingestRemoteState(msg.state);
        }
      };
    }
  }

  generateRoomCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let s = "";
    for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  hostRoom(playerName, customCode = "") {
    this.disconnect();
    if (playerName?.trim()) this.playerName = playerName.trim().slice(0, 16);
    const code = (customCode.trim() || this.generateRoomCode()).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    this.roomCode = code;
    this.isHost = true;
    this._setupBroadcastChannel(code);
    this._setStatus(`Oda kuruluyor (${code})...`, false);

    const peerId = `hotdrift-v2-${code.toLowerCase()}`;
    try {
      const peer = new Peer(peerId, { config: { iceServers: ICE_SERVERS } });
      this.peer = peer;

      peer.on("open", () => {
        this._setStatus(`Oda Aktif: ${code} (Host)`, true);
        this.onCallout(`🌐 ODA KURULDU: ${code}`, "#22c55e");
      });

      peer.on("connection", (conn) => {
        this.clientConns.set(conn.peer, conn);
        conn.on("data", (msg) => {
          if (msg && msg.type === "state" && msg.state) {
            this._ingestRemoteState(msg.state);
            // Relay to all other WebRTC clients in room
            for (const [otherPeer, otherConn] of this.clientConns.entries()) {
              if (otherPeer !== conn.peer && otherConn.open) {
                try { otherConn.send(msg); } catch {}
              }
            }
          }
        });
        conn.on("close", () => {
          this.clientConns.delete(conn.peer);
          this._setStatus(`Oda Aktif: ${code} (${1 + this.remotes.size} Oyuncu)`, true);
        });
      });

      peer.on("error", (err) => {
        if (err.type === "unavailable-id") {
          // Room already hosted! Seamlessly join it as client instead!
          this.joinRoom(code, this.playerName);
          return;
        }
        // Keep local BroadcastChannel active even if signaling blocked
        this._setStatus(`Yerel Oda Aktif: ${code} (Sekme Senkronu)`, true);
      });
    } catch {
      this._setStatus(`Yerel Oda Aktif: ${code}`, true);
    }
  }

  joinRoom(roomCode, playerName) {
    const cleanCode = (roomCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    if (!cleanCode) return;
    this.disconnect();
    if (playerName?.trim()) this.playerName = playerName.trim().slice(0, 16);
    this.roomCode = cleanCode;
    this.isHost = false;
    this._setupBroadcastChannel(cleanCode);
    this._setStatus(`Odaya bağlanılıyor (${cleanCode})...`, false);

    const hostPeerId = `hotdrift-v2-${cleanCode.toLowerCase()}`;
    try {
      const peer = new Peer({ config: { iceServers: ICE_SERVERS } });
      this.peer = peer;

      peer.on("open", () => {
        const conn = peer.connect(hostPeerId, { reliable: false, serialization: "json" });
        this.hostConn = conn;
        conn.on("open", () => {
          this._setStatus(`Bağlandı: Oda ${cleanCode}`, true);
          this.onCallout(`🌐 ODAYA KATILDIN: ${cleanCode}`, "#00e5ff");
        });
        conn.on("data", (msg) => {
          if (msg && msg.type === "state" && msg.state && msg.state.id !== this.localId) {
            this._ingestRemoteState(msg.state);
          } else if (msg && msg.type === "snapshot" && Array.isArray(msg.states)) {
            for (const st of msg.states) {
              if (st.id !== this.localId) this._ingestRemoteState(st);
            }
          }
        });
        conn.on("close", () => {
          this._setStatus(`Bağlantı kesildi (${cleanCode})`, false);
        });
      });

      peer.on("error", (err) => {
        if (err.type === "peer-unavailable" && cleanCode.startsWith("GLOBAL")) {
          // Nobody hosting public lobby yet -> become Host of GLOBAL1 automatically!
          this.hostRoom(this.playerName, cleanCode);
          return;
        }
        this._setStatus(`Oda bulunamadı / Yerel Sekme Modu (${cleanCode})`, true);
      });
    } catch {
      this._setStatus(`Yerel Sekme Modu (${cleanCode})`, true);
    }
  }

  quickJoinPublic(playerName) {
    this.joinRoom("GLOBAL1", playerName);
  }

  setBotsEnabled(enabled) {
    this.botsEnabled = Boolean(enabled);
    if (!this.botsEnabled) {
      this.bots = [];
      for (const [id, r] of this.remotes.entries()) {
        if (r.isBot) this._removeRemote(id);
      }
    } else {
      this._initBots();
    }
    this._setStatus(this.statusText, this.connected);
  }

  _initBots() {
    this.bots = [];
    const pts = this.trackMeta?.roadMinimapPoints || [];
    if (pts.length < 10) return;

    const botConfigs = [
      { id: "bot_han", name: "Han (Tokyo)", carId: "rx7", paintHex: "#ffffff", idxOffset: 6, speed: 29.5, driftBias: 0.62 },
      { id: "bot_brian", name: "Brian (R34)", carId: "r34", paintHex: "#ffffff", idxOffset: 24, speed: 31.0, driftBias: 0.56 },
      { id: "bot_sean", name: "Sean (Evo IX)", carId: "evo9", paintHex: "#ffffff", idxOffset: 44, speed: 28.5, driftBias: 0.65 },
    ];

    botConfigs.forEach((cfg) => {
      const i0 = cfg.idxOffset % pts.length;
      const p0 = pts[i0];
      const p1 = pts[(i0 + 2) % pts.length];
      const heading = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
      const g = this.collider.sampleGround(p0[0], p0[1], this.trackMeta.spawn.y);
      this.bots.push({
        ...cfg,
        wpIdx: (i0 + 2) % pts.length,
        x: p0[0],
        y: g.found ? g.height : this.trackMeta.spawn.y,
        z: p0[1],
        heading,
        wheelSpin: 0,
        score: Math.floor(2500 + Math.random() * 6000),
      });
    });
  }

  _updateBots(dt) {
    if (!this.botsEnabled || !this.bots.length) return;
    const pts = this.trackMeta.roadMinimapPoints;

    for (const b of this.bots) {
      let target = pts[b.wpIdx];
      let dx = target[0] - b.x;
      let dz = target[1] - b.z;
      let dist = Math.hypot(dx, dz);

      if (dist < 14.0) {
        // Pick next nearby waypoint ahead along road cloud
        let bestIdx = (b.wpIdx + 1) % pts.length;
        let bestScore = -Infinity;
        const fwdX = Math.sin(b.heading);
        const fwdZ = Math.cos(b.heading);
        for (let step = 1; step <= 45; step++) {
          const candIdx = (b.wpIdx + step) % pts.length;
          const cx = pts[candIdx][0] - b.x;
          const cz = pts[candIdx][1] - b.z;
          const cd = Math.hypot(cx, cz);
          if (cd < 10 || cd > 42) continue;
          const align = (cx * fwdX + cz * fwdZ) / cd;
          const s = align * 20 - Math.abs(cd - 22) * 0.4;
          if (s > bestScore) {
            bestScore = s;
            bestIdx = candIdx;
          }
        }
        b.wpIdx = bestIdx;
        target = pts[b.wpIdx];
        dx = target[0] - b.x;
        dz = target[1] - b.z;
        dist = Math.hypot(dx, dz) || 1;
      }

      const desiredTravelHeading = Math.atan2(dx, dz);
      let turnDiff = ((desiredTravelHeading - b.heading + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (turnDiff < -Math.PI) turnDiff += Math.PI * 2;

      b.heading = lerpAngle(b.heading, desiredTravelHeading, Math.min(1, dt * 3.2));
      const driftVisualOffset = Math.max(-0.58, Math.min(0.58, turnDiff * 1.45));
      const visualHeading = b.heading + driftVisualOffset;
      const driftDeg = Math.abs(driftVisualOffset * (180 / Math.PI));

      b.x += Math.sin(b.heading) * b.speed * dt;
      b.z += Math.cos(b.heading) * b.speed * dt;
      const g = this.collider.sampleGround(b.x, b.z, b.y);
      if (g.found) b.y += (g.height - b.y) * Math.min(1, dt * 12);

      b.wheelSpin += (b.speed / 0.32) * dt;
      if (driftDeg > 12) b.score += dt * driftDeg * 4.5;

      this._ingestRemoteState({
        id: b.id,
        isBot: true,
        name: b.name,
        carId: b.carId,
        paintHex: b.paintHex,
        x: b.x,
        y: b.y,
        z: b.z,
        heading: visualHeading,
        bodyRoll: -driftVisualOffset * 0.08,
        bodyPitch: 0,
        frontSteer: -driftVisualOffset * 0.65,
        wheelSpin: b.wheelSpin,
        isDrifting: driftDeg > 12,
        driftAngleDeg: Math.round(driftDeg),
        totalScore: Math.round(b.score),
        currentDriftScore: driftDeg > 12 ? Math.round(driftDeg * 18) : 0,
      });
    }
  }

  _ingestRemoteState(st) {
    if (!st || !st.id || st.id === this.localId) return;
    const now = performance.now();
    let entry = this.remotes.get(st.id);

    if (!entry) {
      const group = new THREE.Group();
      const bodyTilt = new THREE.Group();
      group.add(bodyTilt);
      group.position.set(st.x || 0, st.y || 0, st.z || 0);

      const nameplate = makeNameplateSprite(st.name || "Oyuncu", st.isBot ? "#fbbf24" : "#00e5ff");
      group.add(nameplate.sprite);
      this.scene.add(group);

      entry = {
        id: st.id,
        isBot: Boolean(st.isBot),
        name: st.name || "Oyuncu",
        carId: null,
        paintHex: null,
        loadingCarId: null,
        group,
        bodyTilt,
        nameplate,
        wheelRig: {},
        curX: st.x || 0,
        curY: st.y || 0,
        curZ: st.z || 0,
        curHeading: st.heading || 0,
        target: st,
        lastSeen: now,
      };
      this.remotes.set(st.id, entry);
      this._setStatus(this.statusText, this.connected);
    }

    entry.target = st;
    entry.name = st.name || entry.name;
    entry.lastSeen = now;

    if (st.carId && (entry.carId !== st.carId || entry.paintHex !== st.paintHex) && entry.loadingCarId !== st.carId) {
      this._equipRemoteCar(entry, st.carId, st.paintHex);
    }
  }

  async _equipRemoteCar(entry, carId, paintHex) {
    entry.loadingCarId = carId;
    try {
      const carSpec = CARS_CATALOG.find((c) => c.id === carId) || CARS_CATALOG[0];
      const baseModel = await this.loadCarModelById(carSpec);
      if (!this.remotes.has(entry.id)) return;

      const clone = baseModel.clone(true);
      if (carSpec.paintableMaterial && paintHex) {
        clone.traverse((o) => {
          if (o.isMesh && o.material) {
            const mats = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : [o.material.clone()];
            mats.forEach((m) => {
              if (m.name === carSpec.paintableMaterial) m.color.set(paintHex);
            });
            o.material = Array.isArray(o.material) ? mats : mats[0];
          }
        });
      }

      entry.bodyTilt.clear();
      entry.bodyTilt.add(clone);
      entry.wheelRig = {
        steerFL: clone.getObjectByName("Steer_FL"),
        steerFR: clone.getObjectByName("Steer_FR"),
        spinFL: clone.getObjectByName("Spin_FL"),
        spinFR: clone.getObjectByName("Spin_FR"),
        spinRL: clone.getObjectByName("Spin_RL"),
        spinRR: clone.getObjectByName("Spin_RR"),
      };
      entry.carId = carId;
      entry.paintHex = paintHex;
    } catch {
      // Ignore model clone error
    } finally {
      entry.loadingCarId = null;
    }
  }

  _removeRemote(id) {
    const entry = this.remotes.get(id);
    if (!entry) return;
    this.scene.remove(entry.group);
    entry.nameplate.dispose();
    this.remotes.delete(id);
  }

  update(dt, localPhysics, localCarSpec, localPaintHex) {
    this._updateBots(dt);

    // Broadcast local state at 20 Hz when in a room or BroadcastChannel active
    this.sendAccum += dt;
    if (this.sendAccum >= 0.05 && (this.connected || this.bc)) {
      this.sendAccum = 0;
      const packet = {
        type: "state",
        state: {
          id: this.localId,
          name: this.playerName,
          carId: localCarSpec.id,
          paintHex: localPaintHex || "",
          x: Number(localPhysics.x.toFixed(3)),
          y: Number(localPhysics.y.toFixed(3)),
          z: Number(localPhysics.z.toFixed(3)),
          heading: Number(localPhysics.heading.toFixed(4)),
          bodyRoll: Number(localPhysics.bodyRoll.toFixed(4)),
          bodyPitch: Number(localPhysics.bodyPitch.toFixed(4)),
          frontSteer: Number(localPhysics.frontSteer.toFixed(3)),
          wheelSpin: Number(localPhysics.wheelSpin.toFixed(2)),
          isDrifting: localPhysics.isDrifting,
          driftAngleDeg: Math.round(localPhysics.driftAngleDeg),
          totalScore: Math.round(localPhysics.totalScore),
          currentDriftScore: Math.round(localPhysics.currentDriftScore),
        },
      };

      if (this.isHost) {
        for (const conn of this.clientConns.values()) {
          if (conn.open) {
            try { conn.send(packet); } catch {}
          }
        }
      } else if (this.hostConn && this.hostConn.open) {
        try { this.hostConn.send(packet); } catch {}
      }

      if (this.bc) {
        try { this.bc.postMessage(packet); } catch {}
      }
    }

    // Interpolate all remote & bot cars + check Tandem Drift proximity!
    const now = performance.now();
    if (this.tandemCooldown > 0) this.tandemCooldown -= dt;
    let closestTandemDist = Infinity;

    for (const [id, r] of this.remotes.entries()) {
      if (!r.isBot && now - r.lastSeen > 8000) {
        this._removeRemote(id);
        this._setStatus(this.statusText, this.connected);
        continue;
      }

      const t = r.target;
      const alpha = Math.min(1, dt * 11.0);
      r.curX += (t.x - r.curX) * alpha;
      r.curY += (t.y - r.curY) * alpha;
      r.curZ += (t.z - r.curZ) * alpha;
      r.curHeading = lerpAngle(r.curHeading, t.heading || 0, alpha);

      r.group.position.set(r.curX, r.curY, r.curZ);
      r.group.rotation.set(0, r.curHeading, 0);
      r.bodyTilt.rotation.set(t.bodyPitch || 0, 0, t.bodyRoll || 0);

      const wr = r.wheelRig;
      if (wr.steerFL) wr.steerFL.rotation.y = t.frontSteer || 0;
      if (wr.steerFR) wr.steerFR.rotation.y = t.frontSteer || 0;
      if (wr.spinFL) wr.spinFL.rotation.x = t.wheelSpin || 0;
      if (wr.spinFR) wr.spinFR.rotation.x = t.wheelSpin || 0;
      if (wr.spinRL) wr.spinRL.rotation.x = t.wheelSpin || 0;
      if (wr.spinRR) wr.spinRR.rotation.x = t.wheelSpin || 0;

      const sub = t.isDrifting
        ? `🔥 ${t.driftAngleDeg || 0}° DRİFT • ${(t.totalScore || 0).toLocaleString("tr-TR")}`
        : `${(t.totalScore || 0).toLocaleString("tr-TR")} PUAN`;
      r.nameplate.redraw(r.name, sub, t.isDrifting ? "#ff5e00" : r.isBot ? "#fbbf24" : "#00e5ff");

      const dist = Math.hypot(r.curX - localPhysics.x, r.curZ - localPhysics.z);
      if (dist < closestTandemDist) closestTandemDist = dist;
    }

    // Tandem Drift Proximity Bonus when drifting within 15m of another car!
    if (localPhysics.isDrifting && closestTandemDist < 15.0) {
      localPhysics.currentDriftScore += dt * 95;
      if (this.tandemCooldown <= 0) {
        this.tandemCooldown = 3.2;
        this.onCallout("🔥 TANDEM DRİFT BONUS! (+2X)", "#ff6200");
      }
    }
  }

  getLeaderboard(localPhysics) {
    const list = [
      {
        name: `${this.playerName} (Sen)`,
        score: Math.round(localPhysics.totalScore + localPhysics.currentDriftScore),
        isMe: true,
        drifting: localPhysics.isDrifting,
      },
    ];
    for (const r of this.remotes.values()) {
      const t = r.target;
      list.push({
        name: r.name,
        score: Math.round((t.totalScore || 0) + (t.currentDriftScore || 0)),
        isMe: false,
        drifting: Boolean(t.isDrifting),
      });
    }
    list.sort((a, b) => b.score - a.score);
    return list;
  }
}
