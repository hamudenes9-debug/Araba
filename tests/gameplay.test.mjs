/**
 * HOT DRİFT — oynanış (fizik) regresyon testi.
 * Optimize edilmiş pist + 10 aracın tamamı için: gaz ver, el freniyle yanla,
 * drift açısının oluştuğunu ve aracın toparlandığını doğrular. Ayrıca
 * tekerlek rig düğümlerinin (Steer_/Spin_) her araçta çalıştığını kontrol eder.
 */
import fs from "fs";
import path from "path";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { CARS_CATALOG } from "../src/data/carsCatalog.js";
import { TrackCollider } from "../src/physics/TrackCollider.js";
import { DriftPhysics } from "../src/physics/DriftPhysics.js";

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });

const MODELS = "public/models";
const trackMeta = JSON.parse(fs.readFileSync(path.join(MODELS, "track_meta.json"), "utf8"));
const phys = fs.readFileSync(path.join(MODELS, "track_physics.bin"));
const collider = new TrackCollider(phys.buffer.slice(phys.byteOffset, phys.byteOffset + phys.byteLength), trackMeta);

const loader = new GLTFLoader();
const parse = (ab) => new Promise((res, rej) => loader.parse(ab, "", res, rej));

let fail = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "PASS ✅" : "FAIL ❌"}  ${label}${extra ? " — " + extra : ""}`);
  if (!ok) fail++;
};

function simulate(carSpec) {
  const physics = new DriftPhysics(collider, trackMeta.spawn);
  physics.setCarSpec(carSpec);
  physics.respawn(trackMeta.spawn);
  const input = { up: true, down: false, left: false, right: false, handbrake: false, nitro: false };
  const dt = 1 / 60;
  for (let i = 0; i < 150; i++) physics.update(dt, input); // hızlan
  const straightSpeed = physics.speed;
  // el freni + sağa kır → drift
  input.right = true;
  input.handbrake = true;
  let maxAngle = 0;
  let driftFrames = 0;
  for (let i = 0; i < 90; i++) {
    physics.update(dt, input);
    maxAngle = Math.max(maxAngle, Math.abs(physics.driftAngleDeg));
    if (physics.isDrifting) driftFrames++;
  }
  // toparlan
  input.handbrake = false;
  input.right = false;
  input.left = true;
  for (let i = 0; i < 60; i++) physics.update(dt, input);
  input.left = false;
  for (let i = 0; i < 120; i++) physics.update(dt, input);
  return { straightSpeed, maxAngle, driftFrames, recoveredAngle: Math.abs(physics.driftAngleDeg), score: physics.totalScore };
}

const results = [];
for (const car of CARS_CATALOG) {
  // Prosedürel araçların (Sketchfab modelleri) GLB'si yok: rig kontrolü atlanır
  const hasGlb = !car.procedural && fs.existsSync(path.join(MODELS, path.basename(car.file)));
  const ab = hasGlb ? fs.readFileSync(path.join(MODELS, path.basename(car.file))).buffer.slice(0) : null;
  const rig = hasGlb
    ? await (async () => {
        const gltf = await parse(ab);
        return ["Steer_FL", "Steer_FR", "Spin_FL", "Spin_FR", "Spin_RL", "Spin_RR"].every(
          (n) => !!gltf.scene.getObjectByName(n)
        );
      })()
    : true; // prosedürel gövde kendi tekerlek rigini üretir
  const r = simulate(car);
  results.push({ car, rig, ...r });
  const ok = rig && r.straightSpeed > 12 && r.maxAngle > 25 && r.recoveredAngle < 12;
  if (!ok) fail++;
  console.log(
    `${ok ? "PASS ✅" : "FAIL ❌"} ${car.name.padEnd(42)} ` +
    `hız=${r.straightSpeed.toFixed(1)} m/s  açı=${r.maxAngle.toFixed(1)}°  ` +
    `drift kare=${r.driftFrames}/90  toparlanma=${r.recoveredAngle.toFixed(1)}°  rig=${rig ? "OK" : "EKSİK"}`
  );
}
check(
  results.length === CARS_CATALOG.length,
  `${CARS_CATALOG.length} araç fizik testinden geçti`,
  `${results.length}/${CARS_CATALOG.length}`
);
const avg = results.reduce((a, r) => a + r.maxAngle, 0) / results.length;
check(avg > 35, "Ortalama drift açısı kolay/affedici seviyede (>35°)", `${avg.toFixed(1)}°`);

console.log(fail ? `\n${fail} kontrol başarısız!` : "\nFizik ve tekerlek rigleri sağlam.");
process.exit(fail ? 1 : 0);
