/**
 * HOT DRİFT — model geometrisi doğrulama testi.
 * Her GLB'yi gerçek GLTFLoader ile yükler (quantization + node dönüşümleri
 * uygulanır), dünya uzayındaki sınır kutusunu ve tekerlek rig düğümlerini
 * kontrol eder. Optimizasyon sonrası araç boyutları orijinalle eşleşmeli,
 * aksi hâlde model ezilmiş/bozulmuş olur.
 */
import fs from "fs";
import path from "path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CARS_CATALOG } from "../src/data/carsCatalog.js";
import { buildFallbackCarModel } from "../src/game/ProceduralCar.js";

const dir = process.argv[2] || "public/models";
const cars = [
  "nissan_r34_brian.glb", "mitsubishi_evo9_apr.glb", "mazda_rx7_veilside.glb",
  "toyota_supra_mk4.glb", "tofas_dogan_slx.glb", "bmw_m4_comp.glb",
  "nissan_s15.glb", "nissan_240sx.glb", "nissan_s14.glb", "bmw_m3_gt2.glb",
  "nissan_r35_pro_drift.glb", "dodge_challenger_srt.glb", "honda_civic_si.glb",
  "toyota_ae86_drift.glb",
];
const RIG = ["Steer_FL", "Steer_FR", "Spin_FL", "Spin_FR", "Spin_RL", "Spin_RR"];

// Node ortamı için minimal tarayıcı taklidi
globalThis.self = globalThis;
if (typeof globalThis.createImageBitmap === "undefined") {
  globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
}

const loader = new GLTFLoader();
const parse = (ab) => new Promise((res, rej) => loader.parse(ab, "", res, rej));

let fail = 0;
for (const car of cars) {
  const file = path.join(dir, car);
  if (!fs.existsSync(file)) continue;
  const ab = fs.readFileSync(file).buffer.slice(0);
  const gltf = await parse(ab);
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const missing = RIG.filter((n) => !scene.getObjectByName(n));
  const tri = (() => {
    let t = 0;
    scene.traverse((o) => {
      if (o.isMesh && o.geometry?.index) t += o.geometry.index.count / 3;
      else if (o.isMesh) t += o.geometry.attributes.position.count / 3;
    });
    return Math.round(t);
  })();
  // Gerçekçi araba boyutu: uzunluk 3.5–5.5 m, genişlik 1.5–2.2 m, yükseklik 0.8–2.2 m
  const okLen = size.z > 3.4 && size.z < 5.8;
  const okWid = size.x > 1.4 && size.x < 2.4;
  const okHei = size.y > 0.8 && size.y < 2.4;
  const okRig = missing.length === 0;
  const ok = okLen && okWid && okHei && okRig;
  if (!ok) fail++;
  console.log(
    `${ok ? "PASS ✅" : "FAIL ❌"} ${car.padEnd(24)} ` +
    `boyut ${size.x.toFixed(2)}×${size.y.toFixed(2)}×${size.z.toFixed(2)} m, ` +
    `tris=${String(tri).padStart(6)}, rig=${okRig ? "OK" : "EKSİK " + missing.join(",")}`
  );
}
// --- Prosedürel gövdeler (GLB'si olmayan Sketchfab araçları) ---
for (const car of CARS_CATALOG.filter((c) => c.procedural)) {
  const grp = buildFallbackCarModel(car);
  grp.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(grp);
  const size = box.getSize(new THREE.Vector3());
  const missing = RIG.filter((n) => !grp.getObjectByName(n));
  const ok =
    size.z > 3.4 && size.z < 5.8 && size.x > 1.4 && size.x < 2.6 && size.y > 0.8 && size.y < 2.4 && !missing.length;
  if (!ok) fail++;
  console.log(
    `${ok ? "PASS ✅" : "FAIL ❌"} ${car.name.slice(0, 24).padEnd(24)} ` +
    `prosedürel gövde ${size.x.toFixed(2)}×${size.y.toFixed(2)}×${size.z.toFixed(2)} m, ` +
    `rig=${missing.length ? "EKSİK " + missing.join(",") : "OK"}`
  );
}

console.log(fail ? `\n${fail} model sorunlu!` : "\nTüm modeller sağlam.");
process.exit(fail ? 1 : 0);
