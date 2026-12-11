#!/usr/bin/env node
/**
 * Portal kapak görselini üretir: portal/hotdrift-hero.jpg
 *
 * R34 modelini kendi yazılım rasterleştiricimizle render eder:
 * gece atmosferi, ıslak asfalt yansıması, bloom, vinyet.
 *
 *   node scripts/render_portal_art.mjs
 */
import fs from "fs";
import path from "path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import sharp from "sharp";
import { Framebuffer, collectMeshes, rasterize } from "./lib/raster.mjs";

globalThis.self = globalThis;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const OUT = path.join(ROOT, "portal", "hotdrift-hero.jpg");
const W = 1760, H = 1100;

async function loadGLB(file) {
  const b = fs.readFileSync(file);
  const g = await new GLTFLoader().parseAsync(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), ""
  );
  return g.scene;
}

function backdrop(fb, { top, bottom, glow, glowColor, vignette }) {
  const { width: W, height: H } = fb;
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    const e = t * t * (3 - 2 * t);
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      let r = top[0] + (bottom[0] - top[0]) * e;
      let g = top[1] + (bottom[1] - top[1]) * e;
      let b = top[2] + (bottom[2] - top[2]) * e;
      if (glow) {
        const dx = (x / W - glow.x) * 1.6, dy = (y / H - glow.y) * 1.6;
        const k = Math.exp(-(dx * dx + dy * dy) * 2.6) * glow.strength;
        r += glowColor[0] * k; g += glowColor[1] * k; b += glowColor[2] * k;
      }
      const dx = x / W - 0.5, dy = y / H - 0.5;
      const v = Math.min(1, Math.sqrt(dx * dx + dy * dy) * 1.55);
      const k = 1 - v * v * vignette;
      fb.color[i] = r * k; fb.color[i + 1] = g * k; fb.color[i + 2] = b * k;
    }
  }
}

function bloom(fb, threshold = 0.8, strength = 0.22, radius = 5) {
  const { width: W, height: H } = fb;
  const src = Float32Array.from(fb.color);
  const tmp = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= W) continue;
      const i = (y * W + xx) * 3;
      if ((src[i] + src[i + 1] + src[i + 2]) / 3 < threshold) continue;
      const w = 1 - Math.abs(dx) / (radius + 1);
      r += src[i] * w; g += src[i + 1] * w; b += src[i + 2] * w;
    }
    const o = (y * W + x) * 3;
    tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b;
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      const i = (yy * W + x) * 3;
      const w = 1 - Math.abs(dy) / (radius + 1);
      r += tmp[i] * w; g += tmp[i + 1] * w; b += tmp[i + 2] * w;
    }
    const cnt = (radius * 2 + 1) * (radius * 2 + 1);
    const o = (y * W + x) * 3;
    const k = strength / (cnt / 9);
    fb.color[o] += r * k; fb.color[o + 1] += g * k; fb.color[o + 2] += b * k;
  }
}

const car = await loadGLB(path.join(ROOT, "public/models/nissan_r34_brian.glb"));
const box = new THREE.Box3().setFromObject(car);
const size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
car.position.sub(new THREE.Vector3(ctr.x, box.min.y, ctr.z));
const L = Math.max(size.x, size.y, size.z);

const cam = new THREE.PerspectiveCamera(30, W / H, 0.1, L * 60);
const dist = L * 1.72;
cam.position.set(-dist * 0.74, L * 0.26, dist * 0.68);
cam.lookAt(-L * 0.22, L * 0.14, 0);

const fb = new Framebuffer(W, H);
fb.clear([0, 0, 0], [0, 0, 0]);
backdrop(fb, {
  top: [0.012, 0.017, 0.045],
  bottom: [0.055, 0.014, 0.028],
  glow: { x: 0.66, y: 0.74, strength: 0.30 },
  glowColor: [0.95, 0.32, 0.12],
  vignette: 0.34,
});

const M = {
  "R34_BodyPaint": 0x1a5cff,
  "r1Nissan_SkylineGTRR34TNR0_2002Window_Material1": 0x0b1018,
  "phong3": 0x2a2e38,
};
const meshes = collectMeshes(car, {
  colorOf: (obj, m) => {
    const name = String(m?.name || "");
    if (M[name] !== undefined) return M[name];
    if (/Calliper/i.test(name)) return 0xd4a017;
    if (/Carbon/i.test(name)) return 0x0e1016;
    if (/LightA|LightB|LightC/i.test(name)) return 0xfff0c0;
    if (/orange_glass/i.test(name)) return 0xff8c1a;
    if (/red_glass/i.test(name)) return 0xd01010;
    if (/glass_surr|Window/i.test(name)) return 0x0b1018;
    if (/NaTire|TireBlur/i.test(name)) return 0x15181f;
    if (/Rim|BrakeDisc/i.test(name)) return 0x8f96a3;
    if (/Interior|Engine/i.test(name)) return 0x1c2028;
    if (/Grille|Badge|Plate/i.test(name)) return 0x252a33;
    return 0xb9c2d0;
  },
});

rasterize(fb, meshes, cam, {
  ambient: 0.17,
  sun: new THREE.Vector3(-0.62, 0.58, -0.52).normalize(),
  skyTint: [0.55, 0.68, 1.0],
  groundTint: [0.9, 0.35, 0.22],
  fog: { color: [0.02, 0.025, 0.06], near: L * 8, far: L * 22 },
  sprites: [
    { x: -L * 1.6, y: L * 0.20, z: -L * 1.4, size: L * 0.30, color: [1, 0.45, 0.20], alpha: 0.22 },
    { x: L * 1.5, y: L * 0.16, z: -L * 1.6, size: L * 0.34, color: [0.30, 0.80, 1.0], alpha: 0.18 },
  ],
});

// --- temas çizgisini bul ---
let top = H, bottom = 0, left = W, right = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (!fb.cover[y * W + x]) continue;
  if (y < top) top = y; if (y > bottom) bottom = y;
  if (x < left) left = x; if (x > right) right = x;
}
const contact = bottom;

// --- ıslak asfalt ---
const FEATHER = 46;
for (let y = contact - FEATHER; y < H; y++) {
  const t = Math.max(0, y - contact) / Math.max(1, H - contact);
  // yumuşak giriş: temas çizgisinin üstünde başlar, 46px'te tam asfalt
  const m = Math.min(1, Math.max(0, (y - (contact - FEATHER)) / FEATHER));
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    const warm = Math.exp(-Math.pow((x / W - 0.62) / 0.42, 2)) * Math.pow(1 - t, 1.7);
    const gr = 0.055 * (1 - t * 0.6) + 0.40 * warm;
    const gg = 0.050 * (1 - t * 0.6) + 0.15 * warm;
    const gb = 0.062 * (1 - t * 0.6) + 0.10 * warm;
    fb.color[i] = fb.color[i] * (1 - m) + gr * m;
    fb.color[i + 1] = fb.color[i + 1] * (1 - m) + gg * m;
    fb.color[i + 2] = fb.color[i + 2] * (1 - m) + gb * m;
  }
}

// --- yansıma ---
for (let y = contact; y < H; y++) {
  const srcY = contact - (y - contact) * 0.92;
  if (srcY < top) break;
  const fade = Math.pow(1 - (y - contact) / Math.max(1, H - contact), 3.0) * 0.30;
  for (let x = left; x <= right; x++) {
    const sy = srcY | 0;
    if (!fb.cover[sy * W + x]) continue;
    const i = (y * W + x) * 3, si = (sy * W + x) * 3;
    fb.color[i] += (fb.color[si] - fb.color[i]) * fade;
    fb.color[i + 1] += (fb.color[si + 1] - fb.color[i + 1]) * fade;
    fb.color[i + 2] += (fb.color[si + 2] - fb.color[i + 2]) * fade;
  }
}

// --- ufukta şehir ışıkları ---
for (let i = 0; i < 1100; i++) {
  const x = Math.floor(Math.random() * W);
  const y = contact - Math.floor(Math.random() * Math.min(contact, H * 0.10));
  if (y < 0 || y >= H) continue;
  const w = Math.random() * 0.6;
  for (let k = 0; k < 3; k++) {
    const idx = (y * W + Math.min(W - 1, x + k)) * 3;
    fb.color[idx] += 0.30 * w; fb.color[idx + 1] += 0.22 * w; fb.color[idx + 2] += 0.16 * w;
  }
}

bloom(fb, 0.80, 0.22, 5);

// --- kontrast + tonmap ---
for (let i = 0; i < W * H * 3; i++) {
  fb.color[i] = Math.max(0, (fb.color[i] - 0.42) * 1.10 + 0.42);
}
const raw = Buffer.allocUnsafe(W * H * 3);
for (let i = 0; i < W * H * 3; i++) {
  const x = Math.max(0, fb.color[i] * 1.02);
  raw[i] = Math.min(255, Math.round(Math.pow(x / (x + 1), 0.4545) * 255));
}
await sharp(raw, { raw: { width: W, height: H, channels: 3 } })
  .jpeg({ quality: 90, mozjpeg: true }).toFile(OUT);

console.log(`✓ ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
