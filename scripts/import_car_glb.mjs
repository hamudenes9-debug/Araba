#!/usr/bin/env node
/**
 * HOT DRİFT — Elle eklenen GLB'yi oyunun araç standardına getirir.
 *
 * `build_sketchfab_cars.mjs` tekerlek düğümü OLMAYAN ham Sketchfab
 * modellerini geometriden rig'e bağlar. Bu araç ise **zaten düzgün rig'i
 * olan** (Steer_FL / Spin_FL … veya _wheel_lf_ gibi ayrı tekerlek düğümleri)
 * modelleri hızlıca oyuna hazırlar:
 *
 *   1. Ölçek: model ~4.4 m uzunluğa çekilir (oyun araçları 4.3–4.7 m)
 *   2. Yere oturtma: en alt nokta y=0 olacak şekilde kaydırılır
 *   3. Merkezleme: x/z merkezi 0'a alınır (pivot araç ortasında kalsın)
 *   4. Tekerlek düğümlerini bulur, `cars_meta.json` için pivot+yarıçap üretir
 *   5. Geometriyi sadeleştirir (hedef üçgen bütçesi) + kuantize eder
 *
 * Kullanım:
 *   node scripts/import_car_glb.mjs <girdi.glb> <id> [--size 4.4] [--tris 180000]
 *
 * Örnek:
 *   node scripts/import_car_glb.mjs "civic_honda_2004 (1).glb" civic_hx
 */
import fs from "fs";
import path from "path";
import * as THREE from "three";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, weld, quantize, simplify, prune, reorder, dequantize } from "@gltf-transform/functions";
import { MeshoptSimplifier, MeshoptEncoder } from "meshoptimizer";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const ROOT = process.cwd();
const OUT = path.join(ROOT, "public", "models");
const CARS_META = path.join(OUT, "cars_meta.json");

// ---- argümanlar -----------------------------------------------------------
const argv = process.argv.slice(2);
const positional = argv.filter((a) => !a.startsWith("--"));
const flag = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const [input, id] = positional;
if (!input || !id) {
  console.error("Kullanım: node scripts/import_car_glb.mjs <girdi.glb> <id> [--size 4.4] [--tris 180000]");
  process.exit(1);
}
const TARGET_LENGTH = Number(flag("size", 4.4));
const TARGET_TRIS = Number(flag("tris", 180_000));

// ---- 1) GLB'yi three ile oku (rig tespiti için) ---------------------------
const buf = fs.readFileSync(input);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

const loader = new GLTFLoader();
const gltf = await new Promise((resolve, reject) => loader.parse(ab, "", resolve, reject));
const scene = gltf.scene;

/**
 * Bazı modellerde kocaman ve DÜZ (y kalınlığı ~0) yardımcı mesh olur:
 * gölge/yer düzlemi, neon çerçeve vs. Bunlar kutuyu 9 m'ye şişirip aracı
 * 2 kat küçültüyordu. Ölçüyü yalnızca GERÇEK araç gövdelerinden alıyoruz.
 */
function carMeshes(root) {
  const list = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    const b = new THREE.Box3().setFromObject(o);
    const s = b.getSize(new THREE.Vector3());
    const flat = s.y < 0.05;                       // düz levha (gölge/yer)
    const bigFlat = flat && Math.max(s.x, s.z) > 3; // büyük düz levha = gölge düzlemi
    const huge = Math.max(s.x, s.z) > 20;          // 20 m'den büyük = dekor
    const empty = s.length() < 1e-6;
    if (bigFlat || huge || empty) return;
    list.push({ obj: o, box: b, size: s, drop: false });
  });
  return list;
}

const parts = carMeshes(scene);
const box = new THREE.Box3();
for (const p of parts) box.union(p.box);
const size = box.getSize(new THREE.Vector3());
const center = box.getCenter(new THREE.Vector3());
console.log(`Ham model (araç gövdeleri): ${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)} m · ${parts.length} mesh`);
// Dosyadan TAMAMEN kaldırılacak yardımcı mesh'ler (gölge/yer düzlemi):
// ölçü hesabından çıktıkları gibi sahnede görünmesinler de.
const dropNames = new Set();
scene.traverse((o) => {
  if (!o.isMesh) return;
  const b = new THREE.Box3().setFromObject(o);
  const s = b.getSize(new THREE.Vector3());
  const flat = s.y < 0.05;
  if (flat && Math.max(s.x, s.z) > 3) dropNames.add(o.name);
});
console.log(`Kaldırılacak yardımcı mesh: ${dropNames.size} (gölge/yer düzlemi)`);
console.log(`Ölçüye giren araç mesh'i: ${parts.length}`);

// Uzun ekseni bul (genelde z, bazen x)
const lengthAxis = size.z >= size.x ? "z" : "x";
const currentLength = lengthAxis === "z" ? size.z : size.x;
const scale = TARGET_LENGTH / currentLength;
console.log(`Ölçek: ${scale.toFixed(4)} (${currentLength.toFixed(2)} m → ${TARGET_LENGTH} m, eksen ${lengthAxis})`);

// ---- 2) Tekerlek düğümlerini bul -----------------------------------------
const WHEEL_PATTERNS = [
  { key: "FL", re: /^(steer_fl|spin_fl|_wheel_lf_(?!00[0-9])|wheel_fl|wheel_lf|tyre_fl|tire_fl)$/i },
  { key: "FR", re: /^(steer_fr|spin_fr|wheel_fr|wheel_rf|tyre_fr|tire_fr)$/i },
  { key: "RL", re: /^(spin_rl|wheel_rl|wheel_lr|tyre_rl|tire_rl)$/i },
  { key: "RR", re: /^(spin_rr|wheel_rr|tyre_rr|tire_rr)$/i },
];
// İsimlendirme tutarsızsa: dünya konumundan çeyrek tespiti (x<0 sol, z>0 ön)
// Hem düğüm hem mesh adı deneniyor (Sketchfab: düğüm "Object_74", mesh "_wheel_lf__74").
const found = {};
scene.traverse((o) => {
  const name = o.name || "";
  for (const { key, re } of WHEEL_PATTERNS) {
    if (!found[key] && re.test(name)) found[key] = o;
  }
});
// _wheel_lf_, _wheel_lf_001_ … gibi ardışık tekerlek isimleri (Sketchfab deseni)
if (Object.keys(found).length < 4) {
  const wheels = [];
  scene.traverse((o) => { if (/^_?wheel_l[f]?|wheel_/i.test(o.name || "")) wheels.push(o); });
  wheels.sort((a, b) => a.name.localeCompare(b.name));
  const pos = (o) => { const v = new THREE.Vector3(); o.getWorldPosition(v); return v; };
  for (const o of wheels) {
    const p = pos(o);
    const key = `${p.z >= 0 ? "F" : "R"}${p.x >= 0 ? "L" : "R"}`;
    if (!found[key]) found[key] = o;
  }
}

// Yedek: _wheel_lf_001 / _002 / _003 gibi ardışık isimler (Sketchfab)
if (Object.keys(found).length < 4) {
  const wheelish = [];
  scene.traverse((o) => { if (/wheel|tyre|tire/i.test(o.name)) wheelish.push(o); });
  for (const o of wheelish) {
    const p = new THREE.Vector3();
    o.getWorldPosition(p);
    const key = `${p.z >= 0 ? "F" : "R"}${p.x >= 0 ? "L" : "R"}`;
    if (!found[key]) found[key] = o;
  }
}
console.log("Tekerlek düğümleri:", Object.entries(found).map(([k, v]) => `${k}=${v.name}`).join(", ") || "BULUNAMADI");

// ---- 3) Gltf-transform ile dosyayı yaz -----------------------------------
await MeshoptEncoder.ready;
if (MeshoptSimplifier?.ready) await MeshoptSimplifier.ready;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(input);
const root = doc.getRoot();
const sceneNode = root.getDefaultScene() || root.listScenes()[0];

// Üçgen sayısı
let tris = 0;
for (const mesh of root.listMeshes()) {
  for (const prim of mesh.listPrimitives()) {
    const idx = prim.getIndices();
    const pos = prim.getAttribute("POSITION");
    tris += (idx ? idx.getCount() : pos ? pos.getCount() : 0) / 3;
  }
}
console.log(`Üçgen: ${Math.round(tris).toLocaleString("tr-TR")} (hedef ≤ ${TARGET_TRIS.toLocaleString("tr-TR")})`);

// Basitleştirme oranı
let ratio = 1;
if (tris > TARGET_TRIS) ratio = Math.max(0.05, TARGET_TRIS / tris);

await doc.transform(
  dedup(),
  prune(),
  weld({ tolerance: 0.0001 }),
  ...(ratio < 1 ? [simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.0015 })] : []),
  reorder({ encoder: MeshoptEncoder }),
  quantize({ pattern: /^(POSITION|NORMAL|TEXCOORD|COLOR|TANGENT|WEIGHTS|JOINTS)/ })
);
if (ratio < 1) await doc.transform(dequantize());

// ---- RIG: tekerlek düğümlerini oyunun beklediği isimlere çevir ----------
// Oyun `CarRoot → Steer_FL → Spin_FL` yapısını arar (src/main.js → wheelRig).
// Ham modelde tekerlekler tek düğüm (_wheel_lf__74 gibi) ve pivotu tam
// tekerlek merkezinde — bu yüzden düğümü çevirip altına alıyoruz.
const RIG_NAME = { FL: ["Steer_FL", "Spin_FL"], FR: ["Steer_FR", "Spin_FR"], RL: [null, "Spin_RL"], RR: [null, "Spin_RR"] };
let rigged = 0;
for (const [key, node] of Object.entries(found)) {
  if (!node) continue;
  // glTF düğüm adları güvenilmez (Sketchfab: düğüm "Object_97", isim üç.js'te).
  // En sağlam yol: KONUM eşleştirmesi — tekerlek düğümünün dünya konumuna en
  // yakın glTF düğümünü bul. Dört tekerlek ayrı konumlarda olduğu için
  // karışma riski yok.
  const allNodes = root.listNodes();
  const wp = new THREE.Vector3();
  node.getWorldPosition(wp);
  let docNode = allNodes.find((n) => n.getName() === node.name);
  if (!docNode) {
    let best = null;
    let bestD = Infinity;
    for (const n of allNodes) {
      const t = n.getTranslation();
      const d = Math.hypot(t[0] - wp.x, t[1] - wp.y, t[2] - wp.z);
      if (d < bestD) { bestD = d; best = n; }
    }
    // 0.5 m'den yakın olmalı, yoksa yanlış düğüm (kök düğümler) olur
    if (best && bestD < 0.5) docNode = best;
  }
  if (docNode) console.log(`   ${key}: "${node.name}" → düğüm "${docNode.getName()}"`);
  if (!docNode) continue;
  const [steerName, spinName] = RIG_NAME[key];
  const parent = docNode.getParentNode() || root.listScenes()[0];
  const pivot = docNode.getTranslation().slice();

  if (steerName) {
    // Ön teker: direksiyon düğümü (Y ekseni) → dönüş düğümü (X ekseni)
    const steer = doc.createNode(steerName).setTranslation(pivot);
    parent.addChild(steer);
    steer.addChild(docNode);
    docNode.setTranslation([0, 0, 0]);
    docNode.setName(spinName);
  } else {
    // Arka teker: sadece dönüş — düğümün kendisi pivot
    docNode.setName(spinName);
  }
  rigged++;
}
console.log(`Rig kuruldu: ${rigged}/4 tekerlek`);

// Gölge/yer düzlemi düğümlerini dosyadan sil
let removedNodes = 0;
for (const node of root.listNodes()) {
  const name = node.getName();
  const meshName = node.getMesh()?.getName();
  if (dropNames.has(name) || (meshName && dropNames.has(meshName))) {
    node.dispose();
    removedNodes++;
  }
}
// Sahneye bağlı kalmayan sahipsiz mesh'leri de temizle
await doc.transform(prune());
console.log(`Silinen düğüm: ${removedNodes}`);

root.listScenes().forEach((s) => { void s; });
void sceneNode;

// Ölçeği ve oturmayı düğüm transform'una yaz (vertex'lere dokunmadan)
// En üst düğümü bul
const topNodes = root.listNodes().filter((n) => n.getParentNode() === null);
const top = topNodes[0];

// Oturma: en alt noktayı y=0 yap, x/z merkezini 0'a al
const offsetY = -box.min.y * scale;
const offsetX = -center.x * scale;
const offsetZ = -center.z * scale;

if (top) {
  const s = top.getScale();
  top.setScale([s[0] * scale, s[1] * scale, s[2] * scale]);
  const tr = top.getTranslation();
  top.setTranslation([tr[0] + offsetX, tr[1] + offsetY, tr[2] + offsetZ]);
}

fs.mkdirSync(OUT, { recursive: true });
const outFile = path.join(OUT, `${id}.glb`);
await io.write(outFile, doc);
const outSize = fs.statSync(outFile).size;
console.log(`Yazıldı: ${path.relative(ROOT, outFile)} (${(outSize / 1024 / 1024).toFixed(2)} MB)`);

// ---- 4) cars_meta.json güncelle ------------------------------------------
let meta = {};
if (fs.existsSync(CARS_META)) meta = JSON.parse(fs.readFileSync(CARS_META, "utf8"));

const wheels = {};
for (const [key, node] of Object.entries(found)) {
  const p = new THREE.Vector3();
  node.getWorldPosition(p);
  // Model uzayı → oyun uzayı (ölçek + oturma + merkezleme)
  wheels[key] = {
    pivot: [
      Number((p.x * scale + offsetX).toFixed(4)),
      Number((p.y * scale + offsetY).toFixed(4)),
      Number((p.z * scale + offsetZ).toFixed(4)),
    ],
    // Yarıçap: düğümün dünya kutusundan
    radius: Number(((new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3()).y / 2) * scale).toFixed(4)),
  };
}

meta[id] = {
  size: [
    Number((size.x * scale).toFixed(3)),
    Number((size.y * scale).toFixed(3)),
    Number((size.z * scale).toFixed(3)),
  ],
  wheels,
};
fs.writeFileSync(CARS_META, JSON.stringify(meta, null, 2) + "\n");
console.log(`cars_meta.json güncellendi → ${id}`, JSON.stringify(meta[id].wheels));

// ---- 5) Doğrulama --------------------------------------------------------
const vbuf = fs.readFileSync(outFile);
const vab = vbuf.buffer.slice(vbuf.byteOffset, vbuf.byteOffset + vbuf.byteLength);
const vgltf = await new Promise((res, rej) => new GLTFLoader().parse(vab, "", res, rej));
const vbox = new THREE.Box3().setFromObject(vgltf.scene);
const vsize = vbox.getSize(new THREE.Vector3());
let vtris = 0;
let vmesh = 0;
vgltf.scene.traverse((o) => {
  if (o.isMesh) {
    vmesh++;
    const p = o.geometry?.attributes?.position;
    if (p) vtris += (o.geometry.index ? o.geometry.index.count : p.count) / 3;
  }
});
console.log(`\nDOĞRULAMA: ${vsize.x.toFixed(2)} × ${vsize.y.toFixed(2)} × ${vsize.z.toFixed(2)} m · ` +
  `${vmesh} mesh · ${Math.round(vtris).toLocaleString("tr-TR")} üçgen · min y ${vbox.min.y.toFixed(3)}`);
