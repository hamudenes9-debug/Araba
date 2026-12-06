#!/usr/bin/env node
/**
 * HOT DRİFT — GLB muayene aracı.
 *
 * Bir GLB'nin dünya uzayındaki sınır kutusunu, düğüm ağacını, mesh boyutlarını
 * ve malzemelerini okur. Yeni model (Sketchfab) entegre ederken tekerlek
 * düğümlerini ve gövde parçalarını bulmak için kullanılır.
 *
 * Kullanım: node scripts/inspect_glb.mjs public/models/foo.glb [--all]
 */
import fs from "fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

globalThis.self = globalThis;
if (typeof globalThis.createImageBitmap === "undefined") {
  globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
}

const file = process.argv[2];
const showAll = process.argv.includes("--all");
if (!file) {
  console.error("Kullanım: node scripts/inspect_glb.mjs <model.glb> [--all]");
  process.exit(1);
}

const loader = new GLTFLoader();
const parse = (ab) => new Promise((res, rej) => loader.parse(ab, "", res, rej));
const buf = fs.readFileSync(file);
const gltf = await parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const scene = gltf.scene;
scene.updateMatrixWorld(true);

const box = new THREE.Box3().setFromObject(scene);
const size = box.getSize(new THREE.Vector3());
const center = box.getCenter(new THREE.Vector3());
let tris = 0, meshes = 0, mats = new Set(), textures = 0;
scene.traverse((o) => {
  if (!o.isMesh) return;
  meshes++;
  const g = o.geometry;
  tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
  const m = Array.isArray(o.material) ? o.material : [o.material];
  m.forEach((mm) => {
    if (!mm) return;
    mats.add(`${mm.name || "(isimsiz)"}|${mm.type}|${mm.color ? "#" + mm.color.getHexString() : "-"}`);
    if (mm.map) textures++;
  });
});
console.log(`Dosya: ${file}  (${(buf.length / 1e6).toFixed(2)} MB)`);
console.log(`Mesh: ${meshes} • Üçgen: ${Math.round(tris).toLocaleString("tr-TR")} • Doku: ${textures} • Malzeme: ${mats.size}`);
console.log(`Boyut: ${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)} m`);
console.log(`Merkez: (${center.x.toFixed(3)}, ${center.y.toFixed(3)}, ${center.z.toFixed(3)}) • min y ${box.min.y.toFixed(3)}`);
console.log(`Animasyon: ${gltf.animations?.length || 0}`);
console.log("\nMalzemeler:");
for (const m of [...mats].slice(0, 30)) console.log("  • " + m);

console.log("\nDüğüm ağacı (mesh'ler dünya konumu + boyutu ile):");
const v = new THREE.Vector3();
const bLocal = new THREE.Box3();
const bSize = new THREE.Vector3();
const walk = (o, depth) => {
  if (!showAll && depth > 4 && !o.isMesh) return;
  const indent = "  ".repeat(depth);
  if (o.isMesh) {
    bLocal.setFromObject(o);
    bLocal.getSize(bSize);
    bLocal.getCenter(v);
    const tris2 = Math.round((o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3);
    console.log(
      `${indent}· ${o.name || "(isimsiz)"}  tris=${tris2}` +
      `  merkez(${v.x.toFixed(2)},${v.y.toFixed(2)},${v.z.toFixed(2)})` +
      `  boyut(${bSize.x.toFixed(2)},${bSize.y.toFixed(2)},${bSize.z.toFixed(2)})`
    );
  } else {
    const p = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
    console.log(
      `${indent}▸ ${o.name || "(isimsiz)"} [${o.type}]` +
      (o.isMesh ? "" : `  pos(${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)})`) +
      `  çocuk=${o.children.length}`
    );
  }
  o.children.forEach((c) => walk(c, depth + 1));
};
walk(scene, 0);
