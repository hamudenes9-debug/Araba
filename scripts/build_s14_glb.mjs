import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import os from "os";
import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "public", "models");
fs.mkdirSync(OUT_DIR, { recursive: true });

// Extract nissan-silvia-s14.zip to temp dir
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "s14_"));
execFileSync("unzip", ["-oq", path.join(ROOT, "nissan-silvia-s14.zip"), "-d", tmpDir]);

const fbxPath = path.join(tmpDir, "source", "S14.fbx");
const buf = fs.readFileSync(fbxPath);
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
const fbxGroup = new FBXLoader().parse(ab, "");
fbxGroup.updateMatrixWorld(true);

const rawBox = new THREE.Box3().setFromObject(fbxGroup);
const rawSize = new THREE.Vector3();
rawBox.getSize(rawSize);
const targetLength = 4.56;
const scale = targetLength / rawSize.z;

const centerOffset = new THREE.Vector3(
  -(rawBox.min.x + rawBox.max.x) * 0.5 * scale,
  -rawBox.min.y * scale,
  -(rawBox.min.z + rawBox.max.z) * 0.5 * scale
);

// Tuned PBR definitions for S14 materials
const matSpecs = {
  "Material.010": { name: "S14_BodyPaint", color: [0.16, 0.52, 0.92, 1.0], metallic: 0.58, roughness: 0.22 }, // Bayside / Electric Drift Blue pearl!
  "Material.001": { name: "S14_BlackTrimTire", color: [0.07, 0.07, 0.08, 1.0], metallic: 0.12, roughness: 0.72 },
  "Material.002": { name: "S14_TintedGlass", color: [0.05, 0.07, 0.1, 0.55], metallic: 0.1, roughness: 0.08, alphaMode: "BLEND" },
  "Material.003": { name: "S14_AmberSignal", color: [1.0, 0.42, 0.02, 1.0], metallic: 0.1, roughness: 0.2, emissive: [0.45, 0.15, 0.0] },
  "Material.004": { name: "S14_Headlight", color: [0.95, 0.98, 1.0, 1.0], metallic: 0.1, roughness: 0.12, emissive: [0.7, 0.75, 0.85] },
  "Material.005": { name: "S14_Taillight", color: [0.9, 0.06, 0.06, 1.0], metallic: 0.15, roughness: 0.18, emissive: [0.65, 0.02, 0.02] },
  "Material.006": { name: "S14_ReverseBadge", color: [0.86, 0.88, 0.9, 1.0], metallic: 0.75, roughness: 0.22 },
  "Material.007": { name: "S14_AlloyChrome", color: [0.82, 0.84, 0.88, 1.0], metallic: 0.85, roughness: 0.22 },
  "Material.008": { name: "S14_IntercoolerRotor", color: [0.22, 0.24, 0.27, 1.0], metallic: 0.78, roughness: 0.35 },
  "Material.009": { name: "S14_RedCaliper", color: [0.85, 0.05, 0.05, 1.0], metallic: 0.45, roughness: 0.3 },
};

const srcMesh = fbxGroup.children.find((c) => c.isMesh);
const posAttr = srcMesh.geometry.attributes.position;
const normAttr = srcMesh.geometry.attributes.normal;
const srcMats = Array.isArray(srcMesh.material) ? srcMesh.material : [srcMesh.material];

// Separate triangles by bucket (Body vs FL/FR/RL/RR wheels) and material
// Wheel zones in scaled meters: front Z ~ +1.10, rear Z ~ -1.33, |X| > 0.56, Y < 0.58
// Exclude body paint (Material.010) and stationary brake caliper (Material.009)!
const buckets = { Body: new Map(), FL: new Map(), FR: new Map(), RL: new Map(), RR: new Map() };

const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
const nA = new THREE.Vector3(), nB = new THREE.Vector3(), nC = new THREE.Vector3();
const normalMatrix = new THREE.Matrix3().getNormalMatrix(srcMesh.matrixWorld);

for (const grp of srcMesh.geometry.groups) {
  const mName = srcMats[grp.materialIndex]?.name || "Material.001";
  for (let i = grp.start; i < grp.start + grp.count; i += 3) {
    vA.fromBufferAttribute(posAttr, i).applyMatrix4(srcMesh.matrixWorld).multiplyScalar(scale).add(centerOffset);
    vB.fromBufferAttribute(posAttr, i + 1).applyMatrix4(srcMesh.matrixWorld).multiplyScalar(scale).add(centerOffset);
    vC.fromBufferAttribute(posAttr, i + 2).applyMatrix4(srcMesh.matrixWorld).multiplyScalar(scale).add(centerOffset);

    nA.fromBufferAttribute(normAttr, i).applyMatrix3(normalMatrix).normalize();
    nB.fromBufferAttribute(normAttr, i + 1).applyMatrix3(normalMatrix).normalize();
    nC.fromBufferAttribute(normAttr, i + 2).applyMatrix3(normalMatrix).normalize();

    const cx = (vA.x + vB.x + vC.x) / 3;
    const cy = (vA.y + vB.y + vC.y) / 3;
    const cz = (vA.z + vB.z + vC.z) / 3;

    let target = "Body";
    if (mName === "Material.001" || mName === "Material.007" || mName === "Material.008") {
      const inFrontWheel = Math.abs(cx) > 0.56 && cy < 0.57 && cz > 0.74 && cz < 1.46;
      const inRearWheel = Math.abs(cx) > 0.56 && cy < 0.57 && cz > -1.72 && cz < -1.00;
      if (inFrontWheel) {
        target = cx >= 0 ? "FL" : "FR";
      } else if (inRearWheel) {
        // Also exclude dual exhaust at rear left/right Z < -1.75 (already excluded by cz > -1.72!)
        target = cx >= 0 ? "RL" : "RR";
      }
    }

    const bMap = buckets[target];
    if (!bMap.has(mName)) bMap.set(mName, { pos: [], norm: [] });
    const entry = bMap.get(mName);
    entry.pos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
    entry.norm.push(nA.x, nA.y, nA.z, nB.x, nB.y, nB.z, nC.x, nC.y, nC.z);
  }
}

// Minimal GLB packer
const gltf = {
  asset: { version: "2.0", generator: "S14GLBBuilder" },
  scenes: [{ nodes: [0] }],
  scene: 0,
  nodes: [],
  meshes: [],
  materials: [],
  accessors: [],
  bufferViews: [],
  buffers: [],
};

const matIndexMap = new Map();
for (const [key, spec] of Object.entries(matSpecs)) {
  matIndexMap.set(key, gltf.materials.length);
  gltf.materials.push({
    name: spec.name,
    pbrMetallicRoughness: {
      baseColorFactor: spec.color,
      metallicFactor: spec.metallic,
      roughnessFactor: spec.roughness,
    },
    emissiveFactor: spec.emissive || [0, 0, 0],
    alphaMode: spec.alphaMode || "OPAQUE",
    doubleSided: spec.alphaMode === "BLEND",
  });
}

const chunks = [];
let byteLength = 0;
function pushBytes(typedArr, target) {
  const u8 = new Uint8Array(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
  const pad = (4 - (byteLength % 4)) % 4;
  if (pad) {
    chunks.push(new Uint8Array(pad));
    byteLength += pad;
  }
  const offset = byteLength;
  chunks.push(u8);
  byteLength += u8.byteLength;
  const bv = gltf.bufferViews.length;
  gltf.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: u8.byteLength, target });
  return bv;
}

function buildPrimitives(bMap, pivot = [0, 0, 0]) {
  const prims = [];
  for (const [mName, data] of bMap.entries()) {
    const nVerts = data.pos.length / 3;
    if (!nVerts) continue;
    const posF32 = new Float32Array(data.pos.length);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nVerts; i++) {
      const x = data.pos[i * 3] - pivot[0];
      const y = data.pos[i * 3 + 1] - pivot[1];
      const z = data.pos[i * 3 + 2] - pivot[2];
      posF32[i * 3] = x;
      posF32[i * 3 + 1] = y;
      posF32[i * 3 + 2] = z;
      if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
      if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
      if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
    }
    const normF32 = new Float32Array(data.norm);
    const idxU32 = new Uint32Array(nVerts);
    for (let i = 0; i < nVerts; i++) idxU32[i] = i;

    const posBv = pushBytes(posF32, 34962);
    const posAcc = gltf.accessors.length;
    gltf.accessors.push({ bufferView: posBv, componentType: 5126, count: nVerts, type: "VEC3", min, max });

    const normBv = pushBytes(normF32, 34962);
    const normAcc = gltf.accessors.length;
    gltf.accessors.push({ bufferView: normBv, componentType: 5126, count: nVerts, type: "VEC3" });

    const idxBv = pushBytes(idxU32, 34963);
    const idxAcc = gltf.accessors.length;
    gltf.accessors.push({ bufferView: idxBv, componentType: 5125, count: nVerts, type: "SCALAR" });

    prims.push({
      attributes: { POSITION: posAcc, NORMAL: normAcc },
      indices: idxAcc,
      material: matIndexMap.get(mName) ?? 0,
    });
  }
  return prims;
}

function computeBucketPivotAndRadius(bMap) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const data of bMap.values()) {
    for (let i = 0; i < data.pos.length; i += 3) {
      const x = data.pos[i], y = data.pos[i + 1], z = data.pos[i + 2];
      if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
      if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
      if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
    }
  }
  const pivot = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
  const radius = (max[1] - min[1]) * 0.5;
  return { pivot, radius };
}

// Node 0: CarRoot
gltf.nodes.push({ name: "CarRoot", children: [] });

// CarBody
const bodyMeshIdx = gltf.meshes.length;
gltf.meshes.push({ name: "CarBody", primitives: buildPrimitives(buckets.Body) });
const bodyNodeIdx = gltf.nodes.length;
gltf.nodes.push({ name: "CarBody", mesh: bodyMeshIdx });
gltf.nodes[0].children.push(bodyNodeIdx);

const wheelMeta = {};
for (const wk of ["FL", "FR", "RL", "RR"]) {
  const { pivot, radius } = computeBucketPivotAndRadius(buckets[wk]);
  wheelMeta[wk] = { pivot: pivot.map((v) => +v.toFixed(4)), radius: +radius.toFixed(4) };
  const wMeshIdx = gltf.meshes.length;
  gltf.meshes.push({ name: `Spin_${wk}`, primitives: buildPrimitives(buckets[wk], pivot) });
  if (wk === "FL" || wk === "FR") {
    const spinIdx = gltf.nodes.length;
    gltf.nodes.push({ name: `Spin_${wk}`, mesh: wMeshIdx });
    const steerIdx = gltf.nodes.length;
    gltf.nodes.push({ name: `Steer_${wk}`, translation: pivot, children: [spinIdx] });
    gltf.nodes[0].children.push(steerIdx);
  } else {
    const spinIdx = gltf.nodes.length;
    gltf.nodes.push({ name: `Spin_${wk}`, mesh: wMeshIdx, translation: pivot });
    gltf.nodes[0].children.push(spinIdx);
  }
}

const binPad = (4 - (byteLength % 4)) % 4;
if (binPad) {
  chunks.push(new Uint8Array(binPad));
  byteLength += binPad;
}
gltf.buffers.push({ byteLength });

const jsonBytes = Buffer.from(JSON.stringify(gltf), "utf8");
const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
const jsonPadded = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
const binBuffer = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));

const totalLen = 12 + 8 + jsonPadded.length + 8 + binBuffer.length;
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0); // 'glTF'
header.writeUInt32LE(2, 4);
header.writeUInt32LE(totalLen, 8);

const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(jsonPadded.length, 0);
jsonHeader.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(binBuffer.length, 0);
binHeader.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

const outPath = path.join(OUT_DIR, "nissan_s14.glb");
fs.writeFileSync(outPath, Buffer.concat([header, jsonHeader, jsonPadded, binHeader, binBuffer]));

const s14Meta = {
  size: [+(rawSize.x * scale).toFixed(3), +(rawSize.y * scale).toFixed(3), +(rawSize.z * scale).toFixed(3)],
  wheels: wheelMeta,
};

// Merge with cars_meta_partial.json if present
const partialPath = path.join(OUT_DIR, "cars_meta_partial.json");
let allMeta = {};
if (fs.existsSync(partialPath)) {
  allMeta = JSON.parse(fs.readFileSync(partialPath, "utf8"));
  fs.unlinkSync(partialPath);
}
allMeta.s14 = s14Meta;
fs.writeFileSync(path.join(OUT_DIR, "cars_meta.json"), JSON.stringify(allMeta, null, 2));

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`  -> nissan_s14.glb: ${(fs.statSync(outPath).size / 1e6).toFixed(2)} MB | size=${JSON.stringify(s14Meta.size)} | wheels=${Object.keys(wheelMeta).join(",")}`);
