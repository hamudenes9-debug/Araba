#!/usr/bin/env node
/**
 * HOT DRİFT — 9:16 oynanış videosu (720x1280 MP4)
 *
 * Oyunun kendi fizik motoru (src/physics/DriftPhysics.js) ve gerçek pist
 * çarpışma verisi (public/models/track_physics.bin) ile araç sürülür; sahnedeki
 * geometri (pist + Nissan R34) GLB'lerden okunur ve yazılım z-buffer
 * rasterizer'ı (scripts/lib/raster.mjs) ile çizilir. HUD/başlık katmanları
 * SVG olarak üretilip framebuffer'a alfa karışımıyla bindirilir, kareler
 * doğrudan ffmpeg'e borulanır → H.264 + AAC.
 *
 * Kullanım:
 *   node scripts/render_video.mjs [--fps 30] [--scale 1] [--out out/hot_drift_9x16.mp4]
 */

import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import sharp from "sharp";

import { TrackCollider } from "../src/physics/TrackCollider.js";
import { DriftPhysics } from "../src/physics/DriftPhysics.js";
import { CARS_CATALOG } from "../src/data/carsCatalog.js";
import { Framebuffer, collectMeshes, rasterize, prepareTexture } from "./lib/raster.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// Ayarlar
// ---------------------------------------------------------------------------
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const FPS = Number(arg("fps", 30));
const SCALE = Number(arg("scale", 1));
const W = Math.round(720 * SCALE);
const H = Math.round(1280 * SCALE);
const OUT = path.resolve(ROOT, arg("out", "out/hot_drift_9x16.mp4"));
const AUDIO_FILE = path.resolve(ROOT, arg("audio", "out/drift_audio.wav"));
const FFMPEG = path.join(ROOT, "node_modules/@ffmpeg-installer/linux-x64/ffmpeg");

// Zaman çizelgesi (saniye)
const T_INTRO_END = 1.2;
const T_DRIFT_START = 1.25;
const T_EXIT = 16.2; // drift bitişi → nitro çıkışı
const T_END = 22.4;
const START_X = 114;     // donut çemberinin başlangıç noktası (geniş düzlük)
const DRIFT_TARGET = 38;  // hedef kayma açısı (derece)

const ACCENT = "#ff4500";
const CYAN = "#00e5ff";
const GOLD = "#fbbf24";

// ---------------------------------------------------------------------------
// GLTF yükleme (headless: createImageBitmap sharp ile taklit edilir)
// ---------------------------------------------------------------------------
globalThis.self = globalThis;
globalThis.createImageBitmap = async (blob) => {
  const ab = await blob.arrayBuffer();
  const { data, info } = await sharp(Buffer.from(ab)).raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height, close() {} };
};
const loader = new GLTFLoader();
const loadGltf = (file) =>
  new Promise((res, rej) => loader.parse(fs.readFileSync(file).buffer.slice(0), "", res, rej));

function materialColor(mat) {
  if (mat?.map) {
    const tex = prepareTexture(mat.map, 24);
    if (tex) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < tex.data.length; i += 4) {
        r += tex.data[i]; g += tex.data[i + 1]; b += tex.data[i + 2]; n++;
      }
      n = n || 1;
      return (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n);
    }
  }
  return mat?.color ? mat.color.getHex() : 0x999999;
}

const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

// ---------------------------------------------------------------------------
// 1) Oyunun kendi fiziğiyle sürüş senaryosu
// ---------------------------------------------------------------------------
function buildRun() {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "public/models/track_meta.json"), "utf8"));
  const physBuf = fs.readFileSync(path.join(ROOT, "public/models/track_physics.bin"));
  const collider = new TrackCollider(
    physBuf.buffer.slice(physBuf.byteOffset, physBuf.byteOffset + physBuf.byteLength),
    meta
  );
  trackCollider = collider;
  const car = CARS_CATALOG.find((c) => c.id === "r34") || CARS_CATALOG[CARS_CATALOG.length - 1];
  const p = new DriftPhysics(collider, { x: START_X, y: 1.3, z: -16, heading: Math.PI / 2 });
  p.setCarSpec(car);

  const dt = 1 / 120;
  let t = 0;
  const frames = [];
  const total = T_END + 0.6;
  let bestCombo = 1;
  let bestMult = 1;
  const T_DRIFT_START = 1.25;
  const T_DRIFT_END = T_EXIT; // sürüklenme bitişi


  while (t < total) {
    const input = { up: false, down: false, left: false, right: false, handbrake: false, nitro: false };

    if (t < T_DRIFT_START) {
      // kalkış: el freniyle yan kaydırma başlat
      input.left = true;
      input.up = p.speed < 20;
      input.handbrake = t > 0.55;
    } else if (t < T_DRIFT_END) {
      // donut: araç kendi etrafında sabit açıyla döner (klasik drift gösterisi).
      // Bu kombinasyon pistin geniş düzlüğünde %100 asfalt üzerinde kalıyor.
      const err = DRIFT_TARGET - p.driftAngleDeg;
      input.left = err > 2;
      input.right = err < -2;
      input.handbrake = err > 8;
      input.up = p.speed < 22;
      input.down = p.speed > 25;
    } else {
      // çıkış: kontra direksiyonla toparlanıp gazlama + nitro
      const slip = wrapAngle(p.heading - p.velHeading);
      const err = -slip * 1.8;
      input.left = err > 0.04;
      input.right = err < -0.04;
      input.up = p.speed < 45;
      input.nitro = t > T_DRIFT_END + 0.7;
    }

    p.update(dt, input);
    bestCombo = Math.max(bestCombo, p.bestCombo || 0);
    bestMult = Math.max(bestMult, p.multiplier);
    t += dt;

    const want = Math.round(t * FPS);
    while (frames.length < want) {
      frames.push({
        x: p.x, y: p.y, z: p.z,
        heading: p.heading,
        roll: p.bodyRoll,
        pitch: p.bodyPitch,
        steer: p.frontSteer,
        wheelSpin: p.wheelSpin,
        speed: p.speed,
        driftAngle: p.driftAngleDeg,
        slip: wrapAngle(p.heading - p.velHeading),
        velHeading: p.velHeading,
        isDrifting: p.isDrifting,
        multiplier: p.multiplier,
        currentScore: p.currentDriftScore,
        totalScore: p.totalScore,
        nitro: p.nitro,
        nitroActive: p.nitroActive,
        gear: p.gear,
        rpm: p.rpm,
        surface: p.surfaceType,
        bodyY: p.y, // fizik gövde yüksekliği (tekerlek teması için)
        bestCombo,
        bestMult,
        driftT: t >= T_DRIFT_START ? Math.min(1, (t - T_DRIFT_START) / (T_DRIFT_END - T_DRIFT_START)) : 0,
      });
    }
  }

  // Kapanış için skoru "bank" et (drift bitince toplam skora eklenir)
  const last = frames[frames.length - 1];
  const maxKmh = Math.round(Math.max(...frames.map((f) => Math.abs(f.speed))) * 3.6);
  let running = 0;
  const banked = []; // her karede bank edilmiş skor (monoton artan yaklaşım)
  for (const f of frames) {
    running = Math.max(running, f.totalScore);
    banked.push(running);
  }
  for (let i = 0; i < frames.length; i++) {
    frames[i].maxKmh = maxKmh;
    frames[i].bankedScore = banked[i];
  }
  last.finalScore = Math.round(Math.max(last.totalScore, last.totalScore + last.currentScore * last.multiplier));
  const peak = Math.max(...frames.map((f) => f.totalScore + f.currentScore * f.multiplier));
  for (const f of frames) f.finalScore = Math.max(last.finalScore, peak);

  // Duman parçacıkları (arka tekerlerden)
  buildSmoke(frames);
  return frames;
}

/** Arka tekerlerden çıkan lastik dumanı / toz. */
function buildSmoke(frames) {
  const puffs = [];
  const dt = 1 / FPS;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const slipAbs = Math.abs(f.slip);
    const burnout = f.isDrifting && f.driftAngle > 8 && Math.abs(f.speed) > 4;
    const emit = burnout || (f.surface === 2 && Math.abs(f.speed) > 6);
    if (emit) {
      const strength = burnout ? Math.min(0.85, slipAbs * 1.4 + 0.3) : 0.25;
      for (const side of [-1, 1]) {
        const lx = side * 0.78, ly = 0.25, lz = -1.34;
        const c = Math.cos(f.heading), s = Math.sin(f.heading);
        puffs.push({
          x: f.x + lx * c + lz * s,
          y: f.y + ly,
          z: f.z - lx * s + lz * c,
          born: i,
          life: 0.9 + Math.random() * 0.6,
          size: 0.30 + Math.random() * 0.20,
          grow: 1.6 + Math.random() * 1.4,
          drift: (Math.random() - 0.5) * 0.9,
          strength,
          dusty: f.surface === 2,
        });
      }
    }
  }
  const byFrame = frames.map(() => []);
  for (const pf of puffs) {
    const start = pf.born;
    const span = Math.ceil(pf.life * FPS);
    for (let k = 0; k <= span; k++) {
      const fi = start + k;
      if (fi >= frames.length) break;
      const age = (k * dt) / pf.life;
      if (age > 1) break;
      byFrame[fi].push({
        x: pf.x + pf.drift * age * 1.4,
        y: pf.y + age * 0.55,
        z: pf.z + pf.drift * age * 1.4,
        size: pf.size + pf.grow * age,
        alpha: (1 - age) * 0.19 * pf.strength,
        color: pf.dusty ? [0.55, 0.48, 0.38] : [0.86, 0.88, 0.92],
      });
    }
  }
  for (let i = 0; i < frames.length; i++) frames[i].smoke = byFrame[i];
}

// ---------------------------------------------------------------------------
// 2) Sahne
// ---------------------------------------------------------------------------
let trackCollider = null;
let trackMeshes = [];
let solidBoxes = []; // kamera engel testi için bina/nesne kutuları
let carMeshes = [];
let wheelRig = [];

function buildWheelRig(carScene) {
  const metaFile = path.join(ROOT, "public/models/cars_meta.json");
  let pivots = null;
  try {
    const all = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    pivots = all?.r34?.wheels || null;
  } catch {
    pivots = null;
  }
  const P = pivots || {
    FL: { pos: [0.742, 0.33, 1.339] }, FR: { pos: [-0.742, 0.33, 1.339] },
    RL: { pos: [0.749, 0.329, -1.331] }, RR: { pos: [-0.749, 0.329, -1.331] },
  };
  const map = [
    { key: "FL", front: true, prefix: /^(Wheel_FL|Cal_FL)/ },
    { key: "FR", front: true, prefix: /^(Wheel_FR|Cal_FR)/ },
    { key: "RL", front: false, prefix: /^(Wheel_RL|Cal_RL)/ },
    { key: "RR", front: false, prefix: /^(Wheel_RR|Cal_RR)/ },
  ];
  const rig = [];
  for (const m of map) {
    const pivot = new THREE.Vector3(...(P[m.key]?.pos || [0, 0, 0]));
    rig.push({ ...m, pivot, meshes: carMeshes.filter((cm) => m.prefix.test(cm.name)) });
  }
  return rig;
}

/**
 * Teker dönüşü: pivot etrafında yerel dönüş, GLB düğüm matrisinden ÖNCE uygulanır.
 * (m_araç · T_pivot · R · T_pivot⁻¹ · m_düğüm)
 */
function applyWheels(f) {
  const spin = f.wheelSpin % (Math.PI * 2);
  for (const g of wheelRig) {
    if (!g.meshes.length) continue;
    const local = new THREE.Matrix4().makeTranslation(g.pivot.x, g.pivot.y, g.pivot.z);
    if (g.front) local.multiply(new THREE.Matrix4().makeRotationY(f.steer));
    local.multiply(new THREE.Matrix4().makeRotationX(spin));
    local.multiply(new THREE.Matrix4().makeTranslation(-g.pivot.x, -g.pivot.y, -g.pivot.z));
    g.local = local;
  }
}

// GLB modeli tekerlekleri y=0'a değecek şekilde yazılmış.
// Fizik gövdesi (p.y) ile zemin arasındaki farkı kapatmak için zemin yüksekliği
// çarpışma verisinden okunur; model tam zeminin üstüne oturtulur.
const RIDE_HEIGHT = 0;

function carMatrix(f) {
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), f.heading);
  let groundY = f.y;
  if (trackCollider) {
    const g = trackCollider.sampleGround(f.x, f.y + 1.2, f.z);
    if (g.hit) groundY = g.y + 0.02;
  }
  const base = new THREE.Matrix4().compose(
    new THREE.Vector3(f.x, groundY + RIDE_HEIGHT, f.z),
    yaw,
    new THREE.Vector3(1, 1, 1)
  );
  const tilt = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(f.pitch, 0, f.roll, "YXZ"));
  return base.multiply(tilt);
}

function applyCar(f) {
  const m = carMatrix(f);
  const wheeled = new Set(wheelRig.flatMap((g) => g.meshes));
  for (const mesh of carMeshes) {
    const group = wheelRig.find((g) => g.meshes.includes(mesh));
    if (group && group.local) {
      // teker: pivot dönüşü düğüm matrisinden önce
      mesh.matrixWorld.multiplyMatrices(group.local, mesh.nodeMatrixWorld);
    } else {
      mesh.matrixWorld.copy(mesh.nodeMatrixWorld);
    }
    mesh.matrixWorld.premultiply(m);
  }
  void wheeled;
}

// ---------------------------------------------------------------------------
// 3) Kamera
// ---------------------------------------------------------------------------
/**
 * "Edit" hissi için kurgu: sabit zaman aralıklarında farklı kamera planları.
 * Her plan kendi mesafesi/yüksekliği/yan kaydırmasıyla hesaplanır, konum
 * yumuşatılır ve minimum/maksimum mesafe kısıtıyla araç hep kadrajda tutulur.
 */
const SHOTS = [
  { t0: 0.0, t1: 1.15, mode: "front", back: 8.0, height: 1.5, side: 2.6, k: 1 },
  { t0: 1.15, t1: 4.6, mode: "chase", back: 9.4, height: 2.55, side: 0, k: 0.30 },
  { t0: 4.6, t1: 8.2, mode: "side", back: 2.6, height: 1.3, side: 8.2, k: 0.42 },
  { t0: 8.2, t1: 11.4, mode: "hero", back: -7.4, height: 0.8, side: 3.4, k: 0.34 },
  { t0: 11.4, t1: 14.4, mode: "side", back: -1.6, height: 1.5, side: -8.4, k: 0.42 },
  { t0: 14.4, t1: T_EXIT + 0.6, mode: "chase", back: 10.4, height: 3.0, side: 1.2, k: 0.36 },
  { t0: T_EXIT + 0.6, t1: 99, mode: "chase", back: 8.2, height: 2.3, side: 0, k: 0.5 },
];

function shotAt(t) {
  for (const s of SHOTS) if (t >= s.t0 && t < s.t1) return s;
  return SHOTS[SHOTS.length - 1];
}

/** Kamera noktası yolda mı? (bina/duvar içine girmeyi engeller) */
const _ray = new THREE.Ray();
const _hitPoint = new THREE.Vector3();

/** Kameradan araca giden doğru bir engele takılıyor mu? */
function cameraOccluded(cx, cy, cz, fx, fy, fz) {
  const dx = cx - fx, dy = cy - fy, dz = cz - fz;
  const len = Math.hypot(dx, dy, dz) || 1;
  _ray.origin.set(fx, fy + 0.8, fz);
  _ray.direction.set(dx / len, dy / len, dz / len);
  for (const box of solidBoxes) {
    if (box.containsPoint(_ray.origin)) continue; // araç zaten kutunun içindeyse yok say
    if (_ray.intersectBox(box, _hitPoint)) {
      const d = _hitPoint.distanceTo(_ray.origin);
      if (d > 1.6 && d < len - 0.7) return true;
    }
  }
  return false;
}

/** Kamera noktası bir nesnenin içinde mi? */
function cameraInsideSolid(x, y, z) {
  for (const box of solidBoxes) {
    if (box.containsPoint(_hitPoint.set(x, y, z))) return true;
  }
  return false;
}

function cameraSpotOk(x, y, z) {
  if (!trackCollider) return true;
  const g = trackCollider.sampleGround(x, y + 2.5, z);
  if (!g.hit) return false;                       // pist dışı / bina içi
  if (Math.abs(g.y - y) > 9) return false;         // çok yüksek/alçak zemin
  return true;
}

function updateCamera(cam, f, t, frameIndex) {
  const shot = shotAt(t);
  const speed = Math.abs(f.speed);
  const hx = Math.sin(f.heading), hz = Math.cos(f.heading);
  const rx = Math.cos(f.heading), rz = -Math.sin(f.heading);
  const vx = Math.sin(f.velHeading), vz = Math.cos(f.velHeading);

  const shake = Math.min(1, speed / 46) * 0.05;
  const jx = (Math.sin(frameIndex * 1.9) + Math.sin(frameIndex * 0.61)) * shake;
  const jy = (Math.cos(frameIndex * 2.3) + Math.sin(frameIndex * 0.41)) * shake * 0.5;

  if (!updateCamera.fix || updateCamera.fix.shot !== shot) {
    updateCamera.fix = { shot, sideScale: 1 };
  }
  const fix = updateCamera.fix;

  const place = (sideScale) => {
    if (shot.mode === "front") {
      return {
        x: f.x + hx * shot.back + rx * shot.side * sideScale,
        z: f.z + hz * shot.back + rz * shot.side * sideScale,
        y: f.y + shot.height,
        lx: f.x - hx * 1.2, ly: f.y + 0.7, lz: f.z - hz * 1.2,
      };
    }
    if (shot.mode === "hero") {
      // önden alçak sinematik plan (araç kameraya doğru gelir)
      return {
        x: f.x + vx * 4.2 + rx * shot.side,
        z: f.z + vz * 4.2 + rz * shot.side,
        y: f.y + shot.height,
        lx: f.x, ly: f.y + 0.75, lz: f.z,
      };
    }
    if (shot.mode === "side") {
      return {
        x: f.x + rx * shot.side * sideScale - vx * shot.back,
        z: f.z + rz * shot.side * sideScale - vz * shot.back,
        y: f.y + shot.height,
        lx: f.x, ly: f.y + 0.75, lz: f.z,
      };
    }
    return {
      x: f.x - vx * shot.back + rx * shot.side * sideScale,
      z: f.z - vz * shot.back + rz * shot.side * sideScale,
      y: f.y + shot.height,
      lx: f.x + vx * 2.6, ly: f.y + 0.9, lz: f.z + vz * 2.6,
    };
  };

  let p = place(fix.sideScale);
  const blocked = (q) =>
    !cameraSpotOk(q.x, q.y, q.z) || cameraInsideSolid(q.x, q.y, q.z) || cameraOccluded(q.x, q.y, q.z, f.x, f.y, f.z);

  if (blocked(p)) {
    // yan plan yola sığmıyorsa kademeli olarak yaklaştır
    let ok = false;
    for (const sc of [0.8, 0.6, 0.4, 0.2, 0]) {
      const q = place(sc);
      if (!blocked(q)) { p = q; fix.sideScale = sc; ok = true; break; }
    }
    // hâlâ engelli: aracın arkasından yüksek takip
    if (!ok) {
      const q = {
        x: f.x - vx * 9.5, z: f.z - vz * 9.5, y: f.y + 3.4,
        lx: f.x + vx * 2.6, ly: f.y + 0.9, lz: f.z + vz * 2.6,
      };
      if (!blocked(q)) { p = q; ok = true; }
      else {
        p = {
          x: f.x - vx * 15, z: f.z - vz * 15, y: f.y + 8.5,
          lx: f.x, ly: f.y + 0.8, lz: f.z,
        };
      }
    }
  }
  // son güvenlik
  if (blocked(p)) {
    p = {
      x: f.x - vx * 10 + jx, z: f.z - vz * 10 + jy, y: f.y + 2.9,
      lx: f.x + vx * 2.6, ly: f.y + 0.9, lz: f.z + vz * 2.6,
    };
  }

  const tx = p.x + jx, ty = p.y + jy, tz = p.z;

  if (!updateCamera.state || updateCamera.state.shot !== shot) {
    updateCamera.state = { x: tx, y: ty, z: tz, shot };
  }
  const st = updateCamera.state;
  st.x += (tx - st.x) * shot.k;
  st.y += (ty - st.y) * shot.k;
  st.z += (tz - st.z) * shot.k;

  // mesafe kısıtı
  let dx = st.x - f.x, dy = st.y - f.y, dz = st.z - f.z;
  let dist = Math.hypot(dx, dy, dz) || 1e-3;
  const minD = shot.mode === "hero" ? 9.2 : 8.4;
  const maxD = shot.mode === "side" ? 13.5 : 15.0;
  const clamped = Math.max(minD, Math.min(maxD, dist));
  if (clamped !== dist) {
    const k = clamped / dist;
    st.x = f.x + dx * k; st.y = f.y + dy * k; st.z = f.z + dz * k;
  }
  if (st.y < f.y + 0.6) st.y = f.y + 0.6;

  cam.position.set(st.x, st.y, st.z);
  cam.lookAt(p.lx, p.ly, p.lz);
}

// ---------------------------------------------------------------------------
// 4) HUD (SVG)
// ---------------------------------------------------------------------------
const fmt = (n) => Math.round(n).toLocaleString("tr-TR");

function hudSvg(f, t, w, h, s, widthPx) {
  const kmh = Math.round(Math.abs(f.speed) * 3.6);
  const drift = Math.round(f.driftAngle);
  const active = f.isDrifting && drift > 8 && Math.abs(f.speed) > 3;
  const rpmPct = Math.max(0.02, Math.min(1, (f.rpm - 900) / 7100));
  // Oyunun skor kuralı: seri 1.45 sn içinde bitmezse (comboTimer) toplama eklenir.
  // Ekranda "canlı" skor göstermek için mevcut seriyi de dahil ediyoruz.
  const score = f.totalScore + (f.currentScore > 1 ? f.currentScore * f.multiplier : 0);
  const comboProg = Math.min(1, f.currentScore / 6000);
  const speedCol = kmh > 150 ? CYAN : "#ffffff";
  const P = (v) => (v * s).toFixed(1);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="topShade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000" stop-opacity="0.62"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="botShade" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#000" stop-opacity="0.66"/>
      <stop offset="1" stop-color="#000" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="vig" cx="0.5" cy="0.5" r="0.78">
      <stop offset="0.55" stop-color="#000" stop-opacity="0"/>
      <stop offset="1" stop-color="#000" stop-opacity="0.55"/>
    </radialGradient>
    <linearGradient id="nitroGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ff2a54"/>
      <stop offset="0.55" stop-color="${ACCENT}"/>
      <stop offset="1" stop-color="${GOLD}"/>
    </linearGradient>
    <linearGradient id="barGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${ACCENT}"/>
      <stop offset="1" stop-color="${GOLD}"/>
    </linearGradient>
  </defs>

  <rect x="0" y="0" width="${w}" height="${P(240)}" fill="url(#topShade)"/>
  <rect x="0" y="${h - 300 * s}" width="${w}" height="${P(300)}" fill="url(#botShade)"/>
  <rect x="0" y="0" width="${w}" height="${h}" fill="url(#vig)"/>

  <!-- marka -->
  <g font-family="DejaVu Sans" font-weight="bold">
    <text x="${P(38)}" y="${P(70)}" font-size="${P(34)}" fill="#ffffff">HOT <tspan fill="${ACCENT}">DRİFT</tspan></text>
    <text x="${P(40)}" y="${P(98)}" font-size="${P(17)}" fill="#cbd5e1" font-weight="normal" letter-spacing="1">NISSAN SKYLINE GT-R R34</text>
    <text x="${P(40)}" y="${P(122)}" font-size="${P(15)}" fill="${GOLD}" font-weight="normal" letter-spacing="1">COUGAR CIRCUIT • ANA DÜZLÜK</text>
  </g>

  <!-- skor -->
  <g font-family="DejaVu Sans" text-anchor="end">
    <text x="${P(682)}" y="${P(62)}" font-size="${P(15)}" fill="#94a3b8" letter-spacing="1">TOPLAM SKOR</text>
    <text x="${P(682)}" y="${P(104)}" font-size="${P(34)}" fill="#ffffff" font-weight="bold">${fmt(score)}</text>
    <text x="${P(682)}" y="${P(128)}" font-size="${P(14)}" fill="${GOLD}">EN İYİ SERİ  x${f.bestMult}</text>
  </g>

  <!-- drift paneli -->
  <g opacity="${active ? 1 : 0.28}">
    <rect x="${P(206)}" y="${P(168)}" width="${P(308)}" height="${P(104)}" rx="${P(14)}" fill="#0a0e18" fill-opacity="0.66" stroke="${ACCENT}" stroke-opacity="0.75" stroke-width="${P(1.6)}"/>
    <text x="${P(226)}" y="${P(200)}" font-family="DejaVu Sans" font-size="${P(15)}" fill="#94a3b8" letter-spacing="1">DRİFT AÇISI</text>
    <text x="${P(226)}" y="${P(244)}" font-family="DejaVu Sans" font-weight="bold" font-size="${P(36)}" fill="${CYAN}">${drift}°</text>
    <text x="${P(494)}" y="${P(200)}" font-family="DejaVu Sans" font-size="${P(15)}" fill="#94a3b8" text-anchor="end" letter-spacing="1">KOMBO</text>
    <text x="${P(494)}" y="${P(246)}" font-family="DejaVu Sans" font-weight="bold" font-size="${P(38)}" fill="${GOLD}" text-anchor="end">x${f.multiplier}</text>
    <rect x="${P(226)}" y="${P(252)}" width="${P(268)}" height="${P(6)}" rx="${P(3)}" fill="#1e293b"/>
    <rect x="${P(226)}" y="${P(252)}" width="${P(268 * comboProg)}" height="${P(6)}" rx="${P(3)}" fill="url(#barGrad)"/>
  </g>

  <!-- hız + vites -->
  <g font-family="DejaVu Sans">
    <text x="${P(38)}" y="${P(1168)}" font-size="${P(104)}" font-weight="bold" fill="${speedCol}">${kmh}</text>
    <text x="${P(112)}" y="${P(1204)}" font-size="${P(24)}" font-weight="bold" fill="#e2e8f0">KM/S</text>
    <text x="${P(268)}" y="${P(1128)}" font-size="${P(16)}" fill="#94a3b8" letter-spacing="1">VİTES</text>
    <text x="${P(268)}" y="${P(1174)}" font-size="${P(40)}" font-weight="bold" fill="#ffffff">${f.gear}</text>
    <text x="${P(268)}" y="${P(1200)}" font-size="${P(15)}" fill="#94a3b8">${Math.round(f.rpm)} RPM</text>
  </g>

  <!-- devir + nitro çubukları -->
  <g font-family="DejaVu Sans">
    <rect x="${P(410)}" y="${P(1128)}" width="${P(272)}" height="${P(16)}" rx="${P(8)}" fill="#0f172a" fill-opacity="0.8"/>
    <rect x="${P(410)}" y="${P(1128)}" width="${P(272 * rpmPct)}" height="${P(16)}" rx="${P(8)}" fill="url(#barGrad)"/>
    <text x="${P(682)}" y="${P(1120)}" font-size="${P(14)}" fill="#94a3b8" text-anchor="end">DEVİR</text>
    <rect x="${P(410)}" y="${P(1154)}" width="${P(272)}" height="${P(16)}" rx="${P(8)}" fill="#0f172a" fill-opacity="0.8"/>
    <rect x="${P(410)}" y="${P(1154)}" width="${P(272 * Math.max(0.02, f.nitro))}" height="${P(16)}" rx="${P(8)}" fill="${f.nitroActive ? "url(#nitroGrad)" : "#38bdf8"}"/>
    <text x="${P(682)}" y="${P(1190)}" font-size="${P(15)}" fill="${f.nitroActive ? GOLD : "#94a3b8"}" text-anchor="end" letter-spacing="1">${f.nitroActive ? "NİTRO AKTİF !" : "NİTRO"}</text>
  </g>

  <!-- zaman çizgisi -->
  <rect x="${P(40)}" y="${P(1250)}" width="${P(640)}" height="${P(4)}" rx="${P(2)}" fill="#334155" fill-opacity="0.8"/>
  <rect x="${P(40)}" y="${P(1250)}" width="${P(640 * Math.min(1, t / T_END))}" height="${P(4)}" rx="${P(2)}" fill="${ACCENT}"/>
  ${f.surface === 2 && f.isDrifting ? `<text x="${P(360)}" y="${P(150)}" font-family="DejaVu Sans" font-weight="bold" font-size="${P(20)}" fill="#fca5a5" text-anchor="middle" letter-spacing="3">TOPRAK</text>` : ""}
</svg>`;
}

function introSvg(w, h, t, s) {
  const appear = Math.min(1, Math.max(0, (t - 0.15) / 0.45));
  const fade = Math.min(1, Math.max(0, (t - T_INTRO_END + 0.45) / 0.45));
  const alpha = appear * (1 - fade);
  if (alpha <= 0.001) return null;
  const slide = (1 - appear) * 45;
  const P = (v) => (v * s).toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <g opacity="${alpha.toFixed(2)}" font-family="DejaVu Sans" text-anchor="middle">
    <rect x="0" y="${P(h / 2 / s - 200)}" width="${w}" height="${P(400)}" fill="#000" fill-opacity="${(0.38 * alpha).toFixed(2)}"/>
    <text x="${w / 2}" y="${P(h / 2 / s - 55 + slide)}" font-size="${P(78)}" font-weight="bold" fill="#ffffff" letter-spacing="6">HOT</text>
    <text x="${w / 2}" y="${P(h / 2 / s + 40 + slide)}" font-size="${P(96)}" font-weight="bold" fill="${ACCENT}" letter-spacing="2">DRİFT</text>
    <rect x="${P(150)}" y="${P(h / 2 / s + 70 + slide)}" width="${P(420)}" height="${P(3)}" fill="${CYAN}" fill-opacity="0.9"/>
    <text x="${w / 2}" y="${P(h / 2 / s + 118 + slide)}" font-size="${P(24)}" fill="#e2e8f0" letter-spacing="7">OYNANIŞ • 9:16</text>
  </g>
</svg>`;
}

function outroSvg(w, h, t, f, s) {
  const a = Math.min(1, Math.max(0, (t - (T_END - 3.6)) / 0.7));
  if (a <= 0.001) return null;
  const P = (v) => (v * s).toFixed(1);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <g opacity="${a.toFixed(2)}" font-family="DejaVu Sans" text-anchor="middle">
    <rect x="0" y="0" width="${w}" height="${h}" fill="#04060c" fill-opacity="${(0.82 * a).toFixed(2)}"/>
    <text x="${w / 2}" y="${P(h / 2 / s - 120)}" font-size="${P(34)}" fill="#94a3b8" letter-spacing="6">OTURUM BİTTİ</text>
    <text x="${w / 2}" y="${P(h / 2 / s - 40)}" font-size="${P(88)}" font-weight="bold" fill="${GOLD}">${fmt(f.finalScore)}</text>
    <text x="${w / 2}" y="${P(h / 2 / s + 20)}" font-size="${P(26)}" fill="#e2e8f0" letter-spacing="3">DRİFT PUANI</text>
    <rect x="${P(210)}" y="${P(h / 2 / s + 50)}" width="${P(300)}" height="${P(3)}" fill="${ACCENT}"/>
    <text x="${w / 2}" y="${P(h / 2 / s + 100)}" font-size="${P(28)}" fill="${CYAN}">EN İYİ SERİ  x${f.bestMult}</text>
    <text x="${w / 2}" y="${P(h / 2 / s + 160)}" font-size="${P(24)}" fill="#cbd5e1">MAKS HIZ  ${f.maxKmh || 0} KM/S</text>
    <text x="${w / 2}" y="${P(h / 2 / s + 260)}" font-size="${P(34)}" font-weight="bold" fill="#ffffff" letter-spacing="3">HOT <tspan fill="${ACCENT}">DRİFT</tspan></text>
  </g>
</svg>`;
}

function fadeSvg(svg, opacity) {
  if (opacity >= 0.999) return svg;
  return svg.replace(/(<svg[^>]*>)/, `$1<g opacity="${opacity.toFixed(3)}">`).replace("</svg>", "</g></svg>");
}

async function overlay(fb, svg) {
  if (!svg) return;
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ow = info.width, oh = info.height;
  const color = fb.color;
  for (let y = 0; y < oh && y < H; y++) {
    for (let x = 0; x < ow && x < W; x++) {
      const si = (y * ow + x) * 4;
      const a = data[si + 3] / 255;
      if (a <= 0.002) continue;
      const di = (y * W + x) * 3;
      color[di] += (data[si] / 255 - color[di]) * a;
      color[di + 1] += (data[si + 1] / 255 - color[di + 1]) * a;
      color[di + 2] += (data[si + 2] / 255 - color[di + 2]) * a;
    }
  }
}

// ---------------------------------------------------------------------------
// 5) Render
// ---------------------------------------------------------------------------
async function main() {
  const t0 = Date.now();
  console.log("[1/4] Sürüş senaryosu (oyun fiziği) hesaplanıyor…");
  const frames = buildRun();
  console.log(`      ${frames.length} kare • ${(frames.length / FPS).toFixed(1)} sn • ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (process.env.DUMP) {
    const off = frames.filter((f) => f.surface === 2).length;
    const drifting = frames.filter((f) => f.isDrifting).length;
    console.log(`      toprak kare: ${off} (%${Math.round((100 * off) / frames.length)}) • drift kare: ${drifting} • max hız ${Math.round(Math.max(...frames.map((f) => Math.abs(f.speed))) * 3.6)} km/s`);
    for (let i = 0; i < frames.length; i += 30) {
      const f = frames[i];
      console.log(`        t=${(i / FPS).toFixed(1)} x=${f.x.toFixed(0)} z=${f.z.toFixed(1)} kmh=${Math.round(Math.abs(f.speed) * 3.6)} drift=${f.driftAngle.toFixed(0)} s${f.surface} score=${Math.round(f.totalScore)}`);
    }
  }

  console.log("[2/4] Sahne yükleniyor…");
  const trackScene = await loadGltf(path.join(ROOT, "public/models/track.glb"));
  const carScene = await loadGltf(path.join(ROOT, "public/models/nissan_r34_brian.glb"));
  trackMeshes = collectMeshes(trackScene.scene, { static: true, colorOf: materialColor, maxTexture: 192 });
  carMeshes = collectMeshes(carScene.scene, { colorOf: materialColor, maxTexture: 512 });
  for (const m of carMeshes) m.nodeMatrixWorld = m.matrixWorld.clone();
  wheelRig = buildWheelRig(carScene);
  // Kamera engel kutuları: alçak (bina/duvar) statik meshlerin dünya bbox'ları
  solidBoxes = trackMeshes
    .filter((m) => {
      const sz = new THREE.Vector3();
      m.bbox.getSize(sz);
      return sz.y < 26 && sz.y > 1.2 && sz.x < 90 && sz.z < 90 && m.triCount > 20;
    })
    .map((m) => m.bbox.clone());
  console.log(`      pist ${trackMeshes.length} mesh • araç ${carMeshes.length} mesh • teker grubu ${wheelRig.filter((g) => g.meshes.length).length}/4`);

  const fb = new Framebuffer(W, H);
  const cam = new THREE.PerspectiveCamera(52, W / H, 0.25, 900);
  const hasAudio = fs.existsSync(AUDIO_FILE);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const ffArgs = [
    "-y", "-loglevel", "error",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "-",
    ...(hasAudio ? ["-i", AUDIO_FILE] : []),
    "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p",
    "-profile:v", "high", "-movflags", "+faststart",
    ...(hasAudio ? ["-c:a", "aac", "-b:a", "160k", "-shortest"] : []),
    OUT,
  ];
  const ff = spawn(FFMPEG, ffArgs, { stdio: ["pipe", "inherit", "inherit"] });
  const ffDone = new Promise((res, rej) => ff.on("close", (c) => (c === 0 ? res() : rej(new Error(`ffmpeg çıkış kodu ${c}`)))));

  // Ses üretimi için kare metadatası (motor devri, hız, drift durumu)
  const metaOut = path.join(path.dirname(OUT), "frames_meta.json");
  fs.writeFileSync(
    metaOut,
    JSON.stringify({
      fps: FPS,
      frames: frames.map((f) => ({
        rpm: Math.round(f.rpm),
        kmh: Math.round(Math.abs(f.speed) * 3.6),
        drifting: f.isDrifting,
        drift: Math.round(f.driftAngle),
        surface: f.surface,
        nitro: !!f.nitroActive,
      })),
    })
  );

  if (process.argv.includes("--meta-only")) {
    console.log("[3/4] Sadece meta yazıldı (--meta-only).");
    return;
  }

  console.log("[3/4] Kareler çiziliyor…");
  const buf = Buffer.allocUnsafe(W * H * 3);
  const tRender = Date.now();

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const t = i / FPS;

    applyCar(f);
    applyWheels(f);
    updateCamera(cam, f, t, i);
    if (t >= T_EXIT + 0.2 && t < T_EXIT + 3.2) cam.fov = 58 + Math.sin((t - T_EXIT) * 3) * 3;
    else cam.fov = 52;
    cam.updateProjectionMatrix();

    fb.clear([0.09, 0.18, 0.38], [0.68, 0.78, 0.9]);
    rasterize(fb, [...trackMeshes, ...carMeshes], cam, {
      ambient: 0.62,
      sun: new THREE.Vector3(-0.35, 0.8, 0.48).normalize(),
      fog: { color: [0.72, 0.8, 0.92], near: 60, far: 460 },
      sprites: f.smoke,
    });

    const outroA = Math.min(1, Math.max(0, (t - (T_END - 3.6)) / 0.7));
    if (outroA < 0.999) {
      const hud = hudSvg(f, t, W, H, SCALE, W);
      await overlay(fb, fadeSvg(hud, Math.max(0, 1 - outroA * 2.2)));
    }
    await overlay(fb, introSvg(W, H, t, SCALE));
    await overlay(fb, outroSvg(W, H, t, f, SCALE));

    for (let k = 0; k < W * H * 3; k++) {
      let v = fb.color[k];
      if (v <= 0) { buf[k] = 0; continue; }
      if (v >= 1) { buf[k] = 255; continue; }
      v = Math.pow(v, 0.88) * 1.06; // hafif gamma + kontrast (edit görünümü)
      buf[k] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0;
    }
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once("drain", r));

    if (i % 10 === 0 || i === frames.length - 1) {
      const el = (Date.now() - tRender) / 1000;
      const per = el / (i + 1);
      process.stdout.write(
        `\r      kare ${i + 1}/${frames.length} • ${per.toFixed(2)} s/kare • kalan ~${(per * (frames.length - i - 1)).toFixed(0)} s   `
      );
    }
  }

  ff.stdin.end();
  await ffDone;
  console.log(`\n[4/4] Hazır → ${path.relative(ROOT, OUT)} (${((Date.now() - t0) / 60000).toFixed(1)} dk)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
