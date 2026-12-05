/**
 * HOT DRİFT — görsel QA: orijinal ve optimize modelleri aynı açıdan
 * (3/4 ön) Z-tamponu ile rasterize eder, yan yana PNG üretir.
 * Kullanım: node scripts/render_compare.mjs
 */
import fs from "fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import sharp from "sharp";

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });

const loader = new GLTFLoader();
const parse = (ab) => new Promise((res, rej) => loader.parse(ab, "", res, rej));

function rasterize(triangles, W, H, view) {
  const depth = new Float32Array(W * H).fill(Infinity);
  const out = new Uint8Array(W * H * 3).fill(255);
  const shade = (n) => {
    const l = new THREE.Vector3(0.45, 0.8, 0.4).normalize();
    const d = Math.max(0, n.dot(l));
    const v = Math.round(40 + d * 175);
    return v;
  };
  // Ortografik projeksiyon: kamera uzayına al, sonra ekrana ölçekle
  const k = Math.min(W, H) * 0.42;
  const project = (p) => {
    const pv = p.clone().applyMatrix4(view);
    return [W * 0.5 + pv.x * k, H * 0.5 - pv.y * k, pv.z];
  };
  for (const [a, b, c, n] of triangles) {
    const pa = project(a), pb = project(b), pc = project(c);
    const color = shade(n);
    const minX = Math.max(0, Math.floor(Math.min(pa[0], pb[0], pc[0])));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(pa[0], pb[0], pc[0])));
    const minY = Math.max(0, Math.floor(Math.min(pa[1], pb[1], pc[1])));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(pa[1], pb[1], pc[1])));
    const area = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pc[0] - pa[0]) * (pb[1] - pa[1]);
    if (Math.abs(area) < 1e-9) continue;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const w0 = ((pb[0] - pa[0]) * (y - pa[1]) - (x - pa[0]) * (pb[1] - pa[1])) / area;
        const w1 = ((x - pa[0]) * (pc[1] - pa[1]) - (pc[0] - pa[0]) * (y - pa[1])) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = pa[2] * w2 + pb[2] * w1 + pc[2] * w0;
        const i = y * W + x;
        if (z < depth[i]) {
          depth[i] = z;
          out[i * 3] = color;
          out[i * 3 + 1] = color;
          out[i * 3 + 2] = Math.min(255, color + 12);
        }
      }
    }
  }
  return out;
}

async function collect(file) {
  const ab = fs.readFileSync(file).buffer.slice(0);
  const g = await parse(ab);
  g.scene.updateMatrixWorld(true);
  const tris = [];
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  g.scene.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const geo = o.geometry;
    const pos = geo.attributes.position;
    const idx = geo.index;
    const count = idx ? idx.count : pos.count;
    const mw = o.matrixWorld;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(mw);
    const nm = new THREE.Vector3();
    for (let i = 0; i < count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const vi = idx ? idx.getX(i + k) : i + k;
        v[k].fromBufferAttribute(pos, vi).applyMatrix4(mw);
      }
      nm.copy(geo.attributes.normal ? new THREE.Vector3().fromBufferAttribute(geo.attributes.normal, idx ? idx.getX(i) : i) : new THREE.Vector3(0, 1, 0)).applyMatrix3(normalMatrix).normalize();
      tris.push([v[0].clone(), v[1].clone(), v[2].clone(), nm.clone()]);
    }
  });
  // tüm sahneyi normalize et: merkez + ölçek
  const box = new THREE.Box3();
  for (const t of tris) for (let k = 0; k < 3; k++) box.expandByPoint(t[k]);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3()).length();
  const scale = 1.5 / size;
  const norm = tris.map(([a, b, c, n]) => [
    a.sub(center).multiplyScalar(scale),
    b.sub(center).multiplyScalar(scale),
    c.sub(center).multiplyScalar(scale),
    n,
  ]);
  return norm;
}

const W = 320, H = 220;
// Dünya → kamera uzayı (ortografik bakış)
const eye = new THREE.Vector3(1.35, 0.75, 2.1);
const camObj = new THREE.Object3D();
camObj.position.copy(eye);
camObj.lookAt(0, 0, 0);
camObj.updateMatrixWorld(true);
const view = camObj.matrixWorld.clone().invert();

const cars = ["nissan_r34_brian.glb", "nissan_s15.glb", "nissan_240sx.glb", "bmw_m3_gt2.glb"];
const rows = [];
for (const car of cars) {
  const row = [];
  for (const dir of ["assets_src/models", "public/models"]) {
    const tris = await collect(`${dir}/${car}`);
    const px = rasterize(tris, W, H, view);
    const buf = await sharp(Buffer.from(px), { raw: { width: W, height: H, channels: 3 } }).png().toBuffer();
    row.push(buf);
    console.log(`${car} ${dir}: ${tris.length} tris`);
  }
  rows.push(row);
}
const canvas = sharp({ create: { width: W * 2 + 12, height: (H + 12) * rows.length, channels: 3, background: "#ffffff" } });
const composites = [];
rows.forEach((row, i) => row.forEach((buf, j) => composites.push({ input: buf, left: j * (W + 12), top: i * (H + 12) })));
await canvas.composite(composites).png().toFile("/home/user/Araba/.arena_render.png");
console.log("wrote .arena_render.png  (sol: orijinal, sağ: optimize)");
