#!/usr/bin/env node
/**
 * HOT DRİFT — Sketchfab araçlarını oyuna hazırlar (rig + optimizasyon).
 *
 * Girdi : assets_src/sketchfab/*.glb   (Sketchfab'dan indirilen HAM modeller:
 *         tek bir "RootNode" altında 20–600 mesh, tekerlek düğümü YOK, ölçek
 *         cm/mm cinsinden, 4 lastik çoğu zaman TEK mesh içinde birleşik)
 * Çıktı : assets_src/models/<id>.glb     (oyunun beklediği rig ile, kaynak)
 *         public/models/<id>.glb          (web için optimize edilmiş kopya)
 *         public/models/cars_meta.json    (tekerlek pivotları + ölçüler)
 *
 * Oyunun tekerlek rigi (src/main.js → wheelRig) şu düğümleri arar:
 *   CarRoot → CarBody
 *           → Steer_FL → Spin_FL      (ön: hem direksiyon hem dönüş)
 *           → Steer_FR → Spin_FR
 *           → Spin_RL                 (arka: sadece dönüş)
 *           → Spin_RR
 *
 * Yöntem (modele özel isim varsayımı YOK, tamamen geometrik):
 *   1. Tohum (seed) tekerlek üçgenleri: malzemesi tyre/tire/wheel/rim olan
 *      primitifler + "ince aks + yuvarlak + yere yakın + dışta" mesh'ler.
 *   2. Tohum üçgenleri x/z çeyreğine göre 4'e bölünür → her tekerleğin
 *      pivotu (y,z merkezi) ve yarıçapı çıkar. Birleşik mesh sorun değil.
 *   3. Tüm üçgenler tekerleklere/sövdeye atanır (y,z yarıçapa uzaklık + dış
 *      konum + boya/cam malzemesi dışlaması).
 *   4. Sahne yeniden kurulur: CarRoot/CarBody + Steer_FL/FR ve Spin_FL/FR/RL/RR düğümleri.
 *      Tekerlek vertex'leri pivot etrafına taşınır → dönüş doğru olur.
 *   5. Ölçek: iz genişliği hedefe çekilir (oyun fiziği aynı kalır), yere oturtulur.
 *   6. Dokular küçültülür, geometri sadeleştirilir, kuantize edilir.
 *      (Three.js GLTFLoader standart yolu; DRACO/meshopt çözücü GEREKMEZ.)
 *
 * Kullanım: node scripts/build_sketchfab_cars.mjs [--only r35,challenger,civic]
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";
import * as THREE from "three";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import {
  dedup, weld, quantize, simplify, prune, reorder, dequantize, join,
} from "@gltf-transform/functions";
import { MeshoptSimplifier, MeshoptEncoder } from "meshoptimizer";
import sharp from "sharp";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "assets_src", "sketchfab");
const SRC_MODELS = path.join(ROOT, "assets_src", "models");
const OUT = path.join(ROOT, "public", "models");
const CARS_META = path.join(OUT, "cars_meta.json");

const MODELS = [
  {
    id: "r35",
    label: "Nissan R35 PRO Drift",
    src: "nissan_r35_aimgain.glb",
    out: "nissan_r35_pro_drift.glb",
    width: 2.02,   // hedef iz genişliği (m) — R35 geniş gövde
    ratio: 0.5,    // üçgenin %50'si kalsın (549k → ~275k)
    maxTex: 512,
    quality: 76,
    credit: "Sketchfab · AIMGAIN GT-R R35 (2017)",
  },
  {
    id: "challenger",
    label: "Dodge Challenger SRT Hellcat",
    src: "dodge_challenger_srt.glb",
    out: "dodge_challenger_srt.glb",
    width: 2.05,
    ratio: 0.72,
    maxTex: 512,
    quality: 76,
    credit: "Sketchfab · Dodge Challenger SRT Super Stock",
  },
  {
    id: "ae86",
    label: "Toyota AE86 Trueno",
    src: "toyota_ae86.glb",
    out: "toyota_ae86_drift.glb",
    width: 1.86,     // gerçek AE86: 1.62 m gövde + geniş çamurluk
    ratio: 1.0,      // sadece 12k üçgen, sadeleştirmeye gerek yok
    maxTex: 512,
    quality: 80,
    credit: "Toyota AE86 Trueno (Sketchfab)",
    // Bu modelde tekerlekler ayrı düğüm: pivotu düğümün kendi konumundan al
    wheelNodes: { FL: "Wheel1", FR: "Wheel2", RL: "Wheel3", RR: "Wheel4" },
  },
  {
    id: "civic",
    label: "1999 Honda Civic Si",
    src: "honda_civic_si.glb",
    out: "honda_civic_si.glb",
    width: 1.90,
    ratio: 1.0,    // zaten sadece 37k üçgen
    maxTex: 512,
    quality: 78,
    credit: "Sketchfab · Honda Civic Si (Ddiaz Design)",
  },
];

const RIG_NODES = ["CarRoot", "CarBody", "Steer_FL", "Steer_FR", "Spin_FL", "Spin_FR", "Spin_RL", "Spin_RR"];
const WHEELS = [
  { tag: "FL", sx: -1, sz: -1, front: true },
  { tag: "FR", sx: 1, sz: -1, front: true },
  { tag: "RL", sx: -1, sz: 1, front: false },
  { tag: "RR", sx: 1, sz: 1, front: false },
];
/** Tekerlek malzemesi ipuçları (tohum tespiti) */
const WHEEL_MAT = /tyre|tire|wheel|rim|jant|lastik|teker/i;
/** Asla tekerlek olmayan malzemeler (boya, cam, far, tampon) */
const BODY_MAT = /paint|capaint|body|colour|color|badge|window|glass|light|plate|interior|chrome|trim|emis|surround/i;

await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

const args = process.argv.slice(2);
const flag = (n, d = null) => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const onlyIdx = args.indexOf("--only");
let only = onlyIdx >= 0 && args[onlyIdx + 1] ? args[onlyIdx + 1].split(",") : null;

/**
 * Tek dosya modu: elle indirdiğin bir GLB'yi tek komutla oyuna ekler.
 *   node scripts/build_sketchfab_cars.mjs --file path/civic_hx.glb --id civic_hx \
 *        --width 1.90 --tex 512 --ratio 0.6
 * Dosya adından id türetilir; tekerlek düğümleri varsa --wheels ile verilebilir
 * (FL,FR,RL,RR düğüm adları: --wheels Wheel1,Wheel2,Wheel3,Wheel4).
 */
const fileArg = flag("file");
if (fileArg) {
  const abs = path.resolve(ROOT, fileArg);
  if (!fs.existsSync(abs)) {
    console.error(`Dosya yok: ${abs}`);
    process.exit(1);
  }
  const base = path.basename(abs, path.extname(abs));
  const id = flag("id", base.replace(/[^a-z0-9_]+/gi, "_").toLowerCase());
  const wheelsArg = flag("wheels");
  const wheelTags = ["FL", "FR", "RL", "RR"];
  let wheelNodes = null;
  if (wheelsArg) {
    const parts = wheelsArg.split(",").map((v) => v.trim());
    if (parts.length !== 4) {
      console.error("--wheels tam 4 düğüm adı istiyor: FL,FR,RL,RR");
      process.exit(1);
    }
    wheelNodes = Object.fromEntries(wheelTags.map((t, i) => [t, parts[i]]));
  }
  MODELS.push({
    id,
    label: flag("name", id),
    src: abs,
    out: flag("out", `${id}.glb`),
    width: Number(flag("width", "1.95")),
    ratio: Number(flag("ratio", "0.8")),
    maxTex: Number(flag("tex", "512")),
    quality: Number(flag("quality", "76")),
    credit: flag("credit", "Elle eklenen model"),
    wheelNodes,
  });
  only = [id]; // tek dosya modu: diğer modelleri yeniden işleme
}

const r3 = (v) => Math.round(v * 1000) / 1000;
const fmt = (v) => v.toFixed(3);

// ---------------------------------------------------------------------------
// Dünya matrisleri + mesh listesi
// ---------------------------------------------------------------------------
function worldMatrices(doc) {
  const map = new Map();
  const visit = (node, parent) => {
    const m = parent.clone().multiply(new THREE.Matrix4().fromArray(node.getMatrix()));
    map.set(node, m);
    node.listChildren().forEach((c) => visit(c, m));
  };
  const I = new THREE.Matrix4();
  doc.getRoot().listScenes().forEach((s) => s.listChildren().forEach((n) => visit(n, I)));
  return map;
}

function primTriangleCount(prim) {
  const idx = prim.getIndices();
  const pos = prim.getAttribute("POSITION");
  if (idx) return idx.getCount() / 3;
  return pos ? pos.getCount() / 3 : 0;
}

/** Dünya uzayında üçgen köşe konumu (hızlı yol: POSITION + matris) */
function triWorldBox(prim, matrix) {
  const box = new THREE.Box3();
  const pos = prim.getAttribute("POSITION");
  const idx = prim.getIndices();
  const v = new THREE.Vector3();
  const n = pos.getCount();
  for (let i = 0; i < n; i++) {
    pos.getElement(i, vv);
    v.set(vv[0], vv[1], vv[2]).applyMatrix4(matrix);
    box.expandByPoint(v);
  }
  return box;
}
const vv = [0, 0, 0];

function meshEntries(doc) {
  const wm = worldMatrices(doc);
  const out = [];
  const visit = (node) => {
    const mesh = node.getMesh();
    if (mesh) {
      const m = wm.get(node) || new THREE.Matrix4();
      const box = new THREE.Box3();
      let tris = 0;
      for (const prim of mesh.listPrimitives()) {
        box.union(triWorldBox(prim, m));
        tris += primTriangleCount(prim);
      }
      out.push({ node, mesh, wm: m, box, tris: Math.round(tris) });
    }
    node.listChildren().forEach(visit);
  };
  doc.getRoot().listScenes().forEach((s) => s.listChildren().forEach(visit));
  return out;
}

// ---------------------------------------------------------------------------
// Ana döngü
// ---------------------------------------------------------------------------
const carsMeta = JSON.parse(fs.readFileSync(CARS_META, "utf8"));
let processed = 0;

for (const cfg of MODELS) {
  if (only && !only.includes(cfg.id)) continue;
  const srcPath = path.isAbsolute(cfg.src) ? cfg.src : path.join(SRC, cfg.src);
  if (!fs.existsSync(srcPath)) {
    console.warn(`! ${cfg.src} bulunamadı, atlandı`);
    continue;
  }
  console.log(`\n=== ${cfg.label}  [${cfg.id}] ===`);
  const doc = await io.read(srcPath);
  await doc.transform(dequantize());
  const root = doc.getRoot();

  const entries = meshEntries(doc);
  const box = new THREE.Box3();
  entries.forEach((e) => box.union(e.box));
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const totalTris = entries.reduce((a, e) => a + e.tris, 0);
  console.log(`  girdi: ${entries.length} mesh, ${(totalTris / 1000).toFixed(0)}k üçgen, ${fmt(size.x)}×${fmt(size.y)}×${fmt(size.z)}`);

  // --- 1) Tohum tekerlek üçgenleri ---------------------------------------
  const seeds = []; // {entry, prim, matrix, material}
  const addSeeds = (entry, why) => {
    const forced = why === "düğüm";
    for (const prim of entry.mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      const name = `${mat?.getName() || ""}`;
      // Ayrı tekerlek düğümü verilmişse malzeme ipucuna güvenilmez
      // (ör. AE86'nın tek "Body" malzemesi her şeyi kapsıyor).
      if (!forced && BODY_MAT.test(name)) continue;
      seeds.push({ entry, prim, matrix: entry.wm, why });
    }
  };
  for (const e of entries) {
    const s = e.box.getSize(new THREE.Vector3());
    const c = e.box.getCenter(new THREE.Vector3());
    const thinAxle = s.x < 0.55 * Math.max(s.y, s.z);
    const round = Math.min(s.y, s.z) / Math.max(1e-9, Math.max(s.y, s.z)) > 0.5;
    const low = c.y < box.min.y + size.y * 0.5;
    const outX = Math.abs(c.x - center.x) > size.x * 0.16;
    const outZ = Math.abs(c.z - center.z) > size.z * 0.18;
    const geomSeed = thinAxle && round && low && outX && outZ;
    const hasWheelMat = e.mesh.listPrimitives().some((p) => WHEEL_MAT.test(`${p.getMaterial()?.getName() || ""}`));
    // Ayrı tekerlek düğümü tanımlıysa o düğümler de doğrudan tohum sayılır
    const namedWheel = cfg.wheelNodes && Object.values(cfg.wheelNodes).includes(e.node.getName());
    if (geomSeed || hasWheelMat || namedWheel) addSeeds(e, namedWheel ? "düğüm" : geomSeed ? "geometri" : "malzeme");
  }
  if (!seeds.length) throw new Error(`${cfg.id}: tekerlek tohumu bulunamadı`);

  // Tohum üçgen merkezlerini çeyreklere böl
  const quad = { FL: [], FR: [], RL: [], RR: [] };
  const tmp = new THREE.Vector3();
  for (const s of seeds) {
    const prim = s.prim;
    const pos = prim.getAttribute("POSITION");
    const idx = prim.getIndices();
    const count = idx ? idx.getCount() : pos.getCount();
    for (let i = 0; i < count; i += 3) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 3; k++) {
        const vi = idx ? idx.getScalar(i + k) : i + k;
        pos.getElement(vi, vv);
        tmp.set(vv[0], vv[1], vv[2]).applyMatrix4(s.matrix);
        x += tmp.x / 3; y += tmp.y / 3; z += tmp.z / 3;
      }
      const sx = Math.sign(x - center.x) || 1;
      const sz = Math.sign(z - center.z) || 1;
      const tag = sx < 0 ? (sz < 0 ? "FL" : "RL") : (sz < 0 ? "FR" : "RR");
      quad[tag].push([x, y, z]);
    }
  }

  const hubs = {};
  for (const w of WHEELS) {
    const pts = quad[w.tag];
    if (pts.length < 8) throw new Error(`${cfg.id}: ${w.tag} çeyreğinde tekerlek geometrisi yok (${pts.length})`);
    const b = new THREE.Box3();
    pts.forEach(([x, y, z]) => b.expandByPoint(tmp.set(x, y, z)));
    const s = b.getSize(new THREE.Vector3());
    const c = b.getCenter(new THREE.Vector3());
    hubs[w.tag] = {
      ...w,
      x: c.x, y: c.y, z: c.z,
      r: Math.max(s.y, s.z) / 2,
      // aks boyunca kalınlık (jant + lastik)
      halfWidth: Math.max(s.x, Math.min(s.y, s.z) * 0.35) / 2,
    };
  }
  // Ayrı tekerlek düğümü olan modellerde (ör. AE86: Wheel1..4) pivot düğümün
  // kendi konumudur — geometriden kestirmekten daha doğru, çünkü tekerlek
  // geometrisi tam yuvarlak olmayabilir (lastik yanağı ezik).
  if (cfg.wheelNodes) {
    for (const w of WHEELS) {
      const nodeName = cfg.wheelNodes[w.tag];
      const hit = entries.find((e) => e.node.getName() === nodeName);
      if (!hit) throw new Error(`${cfg.id}: ${w.tag} için "${nodeName}" düğümü yok`);
      const p = new THREE.Vector3().setFromMatrixPosition(hit.wm);
      hubs[w.tag].x = p.x;
      hubs[w.tag].y = p.y;
      hubs[w.tag].z = p.z;
      const s2 = hit.box.getSize(new THREE.Vector3());
      hubs[w.tag].r = Math.max(s2.y, s2.z) / 2;
      hubs[w.tag].halfWidth = s2.x / 2;
      console.log(`  ${w.tag} ← düğüm "${nodeName}" pivot(${fmt(p.x)},${fmt(p.y)},${fmt(p.z)}) r=${fmt(hubs[w.tag].r)}`);
    }
  }

  // Ön/arka ve sağ/sol simetrisi: yarıçap ve y yüksekliği ortak olsun (titreme olmasın)
  const avgR = Object.values(hubs).reduce((a, h) => a + h.r, 0) / 4;
  const avgY = Object.values(hubs).reduce((a, h) => a + h.y, 0) / 4;
  Object.values(hubs).forEach((h) => { h.r = avgR; h.y = avgY; });
  console.log(
    "  tekerlek pivotu: " +
    WHEELS.map((w) => `${w.tag}(${fmt(hubs[w.tag].x)},${fmt(hubs[w.tag].y)},${fmt(hubs[w.tag].z)}) r=${fmt(avgR)}`).join("  ")
  );

  // --- 2) Ölçek normalizasyonu -------------------------------------------
  const scale = cfg.width / size.x;
  const norm = new THREE.Matrix4()
    .makeTranslation(-center.x, -box.min.y, -center.z)
    .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale));

  // --- 3) Tüm üçgenleri bucket'lara ayır --------------------------------
  // bucket: "body" veya tekerlek tag'i; anahtar: prim (malzeme grubu için)
  const buckets = new Map(); // prim → { entry, groups: Map(bucketId → tris[]) }
  const wheelIdOf = (x, y, z) => {
    for (const w of WHEELS) {
      const h = hubs[w.tag];
      const dyz = Math.hypot(y - h.y, z - h.z);
      if (dyz <= h.r * 1.28) {
        const dx = Math.abs(x - h.x);
        if (dx <= h.halfWidth + h.r * 0.55) return w.tag;
      }
    }
    return "body";
  };
  const stats = { body: 0, FL: 0, FR: 0, RL: 0, RR: 0 };
  for (const e of entries) {
    for (const prim of e.mesh.listPrimitives()) {
      const matName = `${prim.getMaterial()?.getName() || ""}`;
      const blocked = BODY_MAT.test(matName);
      const pos = prim.getAttribute("POSITION");
      const idx = prim.getIndices();
      const count = idx ? idx.getCount() : pos.getCount();
      const groups = new Map();
      for (let i = 0; i < count; i += 3) {
        let x = 0, y = 0, z = 0;
        for (let k = 0; k < 3; k++) {
          const vi = idx ? idx.getScalar(i + k) : i + k;
          pos.getElement(vi, vv);
          tmp.set(vv[0], vv[1], vv[2]).applyMatrix4(e.wm);
          x += tmp.x / 3; y += tmp.y / 3; z += tmp.z / 3;
        }
        let id = blocked ? "body" : wheelIdOf(x, y, z);
        // Düğüm adı önceliği: tekerlek geometrisi tam yuvarlak değilse (lastik
        // yanağı ezik, disk/kaliper dışarı taşmış) yarıçap testi ıskalayabilir.
        if (id === "body" && cfg.wheelNodes) {
          const ownerName = e.node.getName();
          for (const w of WHEELS) {
            if (cfg.wheelNodes[w.tag] === ownerName) { id = w.tag; break; }
          }
        }
        stats[id]++;
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(i / 3);
      }
      buckets.set(prim, { entry: e, groups, blocked });
    }
  }
  console.log(`  üçgen dağılımı: gövde ${stats.body} · FL ${stats.FL} · FR ${stats.FR} · RL ${stats.RL} · RR ${stats.RR}`);
  for (const w of WHEELS) if (stats[w.tag] < 200) throw new Error(`${cfg.id}: ${w.tag} tekerleğine çok az üçgen düştü (${stats[w.tag]})`);

  /** Bir prim'in seçili üçgenlerini, dönüşüm uygulanmış yeni bir primitife yaz */
  const rebuildPrim = (prim, triIds, matrix) => {
    const nTris = triIds.length;
    const semantics = prim.listSemantics();
    const arrays = {};
    const sizes = {};
    for (const sem of semantics) {
      const acc = prim.getAttribute(sem);
      const sz = acc.getElementSize ? acc.getElementSize() : { VEC3: 3, VEC2: 2, VEC4: 4, SCALAR: 1 }[acc.getType()];
      sizes[sem] = sz;
      arrays[sem] = new Float32Array(nTris * 3 * sz);
    }
    const idx = prim.getIndices();
    const tmpv = new THREE.Vector3();
    const nm = new THREE.Matrix3().getNormalMatrix(matrix);
    for (let t = 0; t < nTris; t++) {
      const tri = triIds[t];
      for (let k = 0; k < 3; k++) {
        const vi = idx ? idx.getScalar(tri * 3 + k) : tri * 3 + k;
        const outBase = (t * 3 + k) * 3;
        for (const sem of semantics) {
          const acc = prim.getAttribute(sem);
          const el = acc.getElement(vi, []);
          const sz = sizes[sem];
          const dst = (t * 3 + k) * sz;
          if (sem === "POSITION") {
            tmpv.set(el[0], el[1], el[2]).applyMatrix4(matrix);
            arrays.POSITION[dst] = tmpv.x; arrays.POSITION[dst + 1] = tmpv.y; arrays.POSITION[dst + 2] = tmpv.z;
          } else if (sem === "NORMAL") {
            tmpv.set(el[0], el[1], el[2]).applyMatrix3(nm).normalize();
            arrays.NORMAL[dst] = tmpv.x; arrays.NORMAL[dst + 1] = tmpv.y; arrays.NORMAL[dst + 2] = tmpv.z;
          } else {
            for (let c = 0; c < sz; c++) arrays[sem][dst + c] = el[c];
          }
        }
      }
    }
    const out = doc.createPrimitive();
    for (const sem of semantics) {
      const acc = doc
        .createAccessor(`${sem}`)
        .setType(prim.getAttribute(sem).getType())
        .setArray(arrays[sem]);
      out.setAttribute(sem, acc);
    }
    const ind = new Uint32Array(nTris * 3);
    for (let i = 0; i < nTris * 3; i++) ind[i] = i;
    out.setIndices(doc.createAccessor("indices").setType("SCALAR").setArray(ind));
    out.setMaterial(prim.getMaterial());
    return out;
  };

  // Yeni sahne
  const scene = root.listScenes()[0] || doc.createScene("Sketchfab_Scene");
  root.listScenes().forEach((sc) => sc.listChildren().forEach((n) => sc.removeChild(n)));
  const carRoot = doc.createNode("CarRoot");
  const carBody = doc.createNode("CarBody");
  scene.addChild(carRoot);
  carRoot.addChild(carBody);

  // Gövde mesh'i (malzeme başına primitif)
  const bodyMesh = doc.createMesh("CarBodyMesh");
  for (const [prim, info] of buckets) {
    const ids = info.groups.get("body");
    if (!ids || !ids.length) continue;
    bodyMesh.addPrimitive(rebuildPrim(prim, ids, norm.clone().multiply(info.entry.wm)));
  }
  carBody.setMesh(bodyMesh);

  // Tekerlekler
  const wheelsMeta = {};
  for (const w of WHEELS) {
    const h = hubs[w.tag];
    const pivot = new THREE.Vector3(h.x, h.y, h.z).applyMatrix4(norm);
    const mesh = doc.createMesh(`Wheel_${w.tag}`);
    let n = 0;
    for (const [prim, info] of buckets) {
      const ids = info.groups.get(w.tag);
      if (!ids || !ids.length) continue;
      // Dönme merkezi pivot: T(-pivot) · norm · world
      const m = new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z)
        .multiply(norm.clone().multiply(info.entry.wm));
      mesh.addPrimitive(rebuildPrim(prim, ids, m));
      n += ids.length;
    }
    const radius = avgR * scale;
    if (w.front) {
      const steer = doc.createNode(`Steer_${w.tag}`).setTranslation([pivot.x, pivot.y, pivot.z]);
      const spin = doc.createNode(`Spin_${w.tag}`).setMesh(mesh);
      steer.addChild(spin);
      carRoot.addChild(steer);
    } else {
      const spin = doc.createNode(`Spin_${w.tag}`).setTranslation([pivot.x, pivot.y, pivot.z]).setMesh(mesh);
      carRoot.addChild(spin);
    }
    wheelsMeta[w.tag] = { pos: [r3(pivot.x), r3(pivot.y), r3(pivot.z)], radius: r3(radius) };
  }

  // Eski mesh'ler yeni primitiflerin kaynağıydı; artık sahnede olmamalılar
  // (yoksa geometri iki kez yazılır: biri dönüşümsüz, minik ölçekte).
  for (const e of entries) e.mesh.dispose();

  // --- 4) Dokuları küçült -------------------------------------------------
  let reencoded = 0;
  for (const tex of root.listTextures()) {
    const img = tex.getImage();
    if (!img || img.byteLength < 32) continue;
    let md;
    try { md = await sharp(Buffer.from(img)).metadata(); } catch { continue; }
    if (!md.width || !md.height) continue;
    const k = Math.min(1, cfg.maxTex / Math.max(md.width, md.height));
    if (k > 0.999 && tex.getMimeType() === "image/jpeg") continue;
    let pipe = sharp(Buffer.from(img)).toColorspace("srgb");
    if (k < 0.999) {
      pipe = pipe.resize({
        width: Math.max(8, Math.round(md.width * k)),
        height: Math.max(8, Math.round(md.height * k)),
        fit: "fill", kernel: "lanczos3",
      });
    }
    const buf = await pipe.flatten({ background: "#101010" }).jpeg({ quality: cfg.quality, mozjpeg: true }).toBuffer();
    if (buf.byteLength < img.byteLength || tex.getMimeType() !== "image/jpeg") {
      tex.setImage(new Uint8Array(buf)).setMimeType("image/jpeg");
      reencoded++;
    }
  }

  // --- 5) Sadeleştir + kuantize ------------------------------------------
  const trisNow = root.listMeshes().reduce(
    (a, m) => a + m.listPrimitives().reduce((b, p) => b + primTriangleCount(p), 0), 0);
  const transforms = [dedup(), weld({ tolerance: 0.00008 })];
  if (cfg.ratio < 1) {
    transforms.push(simplify({ simplifier: MeshoptSimplifier, ratio: cfg.ratio, error: 0.004, lockBorder: false }));
  }
  transforms.push(join({ keepNamed: true }), prune(),
    quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12, quantizeColor: 12 }),
    reorder({ encoder: MeshoptEncoder, target: "size" }));
  await doc.transform(...transforms);

  const outSrc = path.join(SRC_MODELS, cfg.out);
  await io.write(outSrc, doc);
  fs.mkdirSync(OUT, { recursive: true });
  fs.copyFileSync(outSrc, path.join(OUT, cfg.out));

  // --- 6) Doğrulama -------------------------------------------------------
  const check = await io.read(outSrc);
  const names = check.getRoot().listNodes().map((n) => n.getName());
  const missing = RIG_NODES.filter((n) => !names.includes(n));
  if (missing.length) throw new Error(`${cfg.id}: rig eksik → ${missing.join(", ")}`);
  const trisAfter = check.getRoot().listMeshes().reduce(
    (a, m) => a + m.listPrimitives().reduce((b, p) => b + primTriangleCount(p), 0), 0);

  // Nihai ölçü (kuantize sonrası): cars_meta.json'a yaz
  const chkEntries = meshEntries(check);
  const cbox = new THREE.Box3();
  chkEntries.forEach((e) => cbox.union(e.box));
  const csize = cbox.getSize(new THREE.Vector3());

  carsMeta[cfg.id] = {
    size: [r3(csize.x), r3(csize.y), r3(csize.z)],
    groundY: r3(cbox.min.y),
    wheels: wheelsMeta,
    source: cfg.credit,
  };

  const bytes = fs.statSync(path.join(OUT, cfg.out)).size;
  const gz = zlib.gzipSync(fs.readFileSync(path.join(OUT, cfg.out)), { level: 9 }).length;
  console.log(`  → ${cfg.out}  ${(bytes / 1e6).toFixed(2)} MB (b64gz ${((Math.ceil(gz / 3) * 4) / 1e6).toFixed(2)} MB)`);
  console.log(`    üçgen ${(trisNow / 1000).toFixed(0)}k → ${(trisAfter / 1000).toFixed(0)}k · doku ${reencoded} yeniden kodlandı · rig OK`);
  console.log(`    boyut ${fmt(csize.x)}×${fmt(csize.y)}×${fmt(csize.z)} m · yere oturma y=${fmt(-cbox.min.y)}`);
  processed++;
}

fs.writeFileSync(CARS_META, JSON.stringify(carsMeta, null, 2) + "\n");
console.log(`\ncars_meta.json güncellendi (${Object.keys(carsMeta).length} araç).`);
if (!processed) console.log("Hiçbir model işlenmedi (--only filtresi?).");
