/**
 * HOT DRİFT — Yazılımsal SVG tabanlı sahne çizici (video üretimi için).
 *
 * Neden? Sunucuda GPU/WebGL yok. Three.js'in "Projector + SVGRenderer" yolunun
 * tersine bu çizici, kameradan bağımsız olarak şunları yapar:
 *   1. Tüm üçgenleri dünya uzayında ışıkla gölgeler (Lambert + yarım-Lambert),
 *   2. Kameraya bakar → backface cull + near-plane kırpma (Sutherland–Hodgman),
 *   3. Perspektif böler, z-sıralar ve dışbükey poligonları SVG <path> olarak yazar.
 *
 * Böylece gerçek GLB modelleri (pist + araç), gerçek fizik ve VFX ile aynı
 * kareler üretilebilir; çıktı sharp/libvips ile PNG'ye, ffmpeg ile MP4'e dönüşür.
 */
import * as THREE from "three";

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _ab = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _norm = new THREE.Vector3();

const f = (v) => (Math.round(v * 10) / 10).toString();

/** Renk yardımcıları (0xRRGGBB → [r,g,b] 0..1) */
function rgbOf(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const toCss = (r, g, b, a) =>
  `rgba(${Math.round(clamp01(r) * 255)},${Math.round(clamp01(g) * 255)},${Math.round(clamp01(b) * 255)},${
    Math.round(clamp01(a) * 100) / 100
  })`;

/**
 * Sahnedeki mesh'leri "çizim listesi"ne dönüştürür.
 * @param {THREE.Object3D} root
 * @param {(mesh: THREE.Mesh, material: THREE.Material) => number|number[]|null} baseColorOf
 *        Malzemenin gölgesiz temel rengi (0xRRGGBB). null → mesh atlanır.
 * @returns {{tris: Float32Array, colors: Float32Array, normals: Float32Array, count: number}}
 */
export function buildTriangleSoup(root, baseColorOf) {
  const verts = [];
  const norms = [];
  const cols = [];

  root.updateMatrixWorld(true);

  root.traverse((obj) => {
    if (!obj.isMesh || obj.visible === false) return;
    const geom = obj.geometry;
    if (!geom?.attributes?.position) return;
    const pos = geom.attributes.position;
    const nor = geom.attributes.normal;
    const index = geom.index;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];

    const triCount = (index ? index.count : pos.count) / 3;
    if (!triCount) return;

    // Materyal grupları (çoklu materyal)
    const groups = geom.groups && geom.groups.length ? geom.groups : null;

    for (let t = 0; t < triCount; t++) {
      let mat = mats[0];
      if (groups && mats.length > 1) {
        const start = t * 3;
        const g = groups.find((gr) => start >= gr.start && start < gr.start + gr.count);
        if (g && mats[g.materialIndex]) mat = mats[g.materialIndex];
      }
      const color = baseColorOf(obj, mat);
      if (color === null || color === undefined) continue;

      for (let k = 0; k < 3; k++) {
        const vi = index ? index.getX(t * 3 + k) : t * 3 + k;
        _v.fromBufferAttribute(pos, vi).applyMatrix4(obj.matrixWorld);
        verts.push(_v.x, _v.y, _v.z);
        if (nor) {
          _n.fromBufferAttribute(nor, vi);
          if (obj.matrixWorld.determinant() < 0) _n.negate();
          _n.applyMatrix3(_tmpNormalMatrix.getNormalMatrix(obj.matrixWorld)).normalize();
          norms.push(_n.x, _n.y, _n.z);
        } else {
          norms.push(NaN, NaN, NaN);
        }
      }
      // Varsa düzeltilmiş (world) normal yoksa yüzey normali kullanılacak
      cols.push(...rgbOf(color));
    }
  });

  const count = cols.length / 3;
  // Eksik normalleri yüzey normaliyle doldur
  for (let t = 0; t < count; t++) {
    if (!Number.isNaN(norms[t * 9])) continue;
    _a.set(verts[t * 9], verts[t * 9 + 1], verts[t * 9 + 2]);
    _b.set(verts[t * 9 + 3], verts[t * 9 + 4], verts[t * 9 + 5]);
    _c.set(verts[t * 9 + 6], verts[t * 9 + 7], verts[t * 9 + 8]);
    _ab.subVectors(_b, _a);
    _ac.subVectors(_c, _a);
    _norm.crossVectors(_ab, _ac).normalize();
    for (let k = 0; k < 3; k++) {
      norms[t * 9 + k * 3] = _norm.x;
      norms[t * 9 + k * 3 + 1] = _norm.y;
      norms[t * 9 + k * 3 + 2] = _norm.z;
    }
  }

  return {
    tris: new Float32Array(verts),
    normals: new Float32Array(norms),
    colors: new Float32Array(cols),
    count,
  };
}

const _tmpNormalMatrix = new THREE.Matrix3();

/**
 * Kamera + ışık ile bir kareyi SVG parçaları olarak çizer.
 * @param {{tris:Float32Array,normals:Float32Array,colors:Float32Array,count:number, static?:boolean}} soup
 * @param {THREE.PerspectiveCamera} camera
 * @param {object} opts
 */
export function renderSoupToSvg(soup, camera, opts = {}) {
  const {
    width = 720,
    height = 1280,
    sunDir = new THREE.Vector3(0.45, 0.82, -0.35).normalize(),
    skyColor = 0x9dc4ea,
    groundColor = 0x3b3227,
    ambient = 0.42,
    fog = { color: [0.72, 0.82, 0.92], near: 60, far: 520 },
    cullNear = 0.25,
    minArea = 0.6,
    maxTris = 6000,
  } = opts;

  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const vp = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);

  // Kamera uzayına almak için view matrisi
  const view = camera.matrixWorldInverse;
  _cam.setFromMatrixPosition(camera.matrixWorld);

  const halfW = width / 2;
  const halfH = height / 2;

  const list = [];
  const { tris, normals, colors, count } = soup;

  const skyRgb = rgbOf(skyColor);
  const groundRgb = rgbOf(groundColor);

  for (let t = 0; t < count; t++) {
    const i9 = t * 9;
    // Dünya uzayı köşeler
    const ax = tris[i9], ay = tris[i9 + 1], az = tris[i9 + 2];
    const bx = tris[i9 + 3], by = tris[i9 + 4], bz = tris[i9 + 5];
    const cx = tris[i9 + 6], cy = tris[i9 + 7], cz = tris[i9 + 8];

    // Kamera uzayı
    _a.set(ax, ay, az).applyMatrix4(view);
    _b.set(bx, by, bz).applyMatrix4(view);
    _c.set(cx, cy, cz).applyMatrix4(view);

    // Hızlı ret: tamamen arkada
    if (_a.z > -cullNear && _b.z > -cullNear && _c.z > -cullNear) continue;

    // Backface culling (dünya uzayı normali ile)
    const nx = normals[i9], ny = normals[i9 + 1], nz = normals[i9 + 2];
    // görüş vektörü: köşe merkezinden kameraya
    const mx = (ax + bx + cx) / 3 - _cam.x;
    const my = (ay + by + cy) / 3 - _cam.y;
    const mz = (az + bz + cz) / 3 - _cam.z;
    const facing = nx * mx + ny * my + nz * mz;
    // İki yönlü aydınlatma için mutlak değer; culling için işaret
    const doubleSided = opts.doubleSided !== false;
    if (!doubleSided && facing < 0) continue;
    const nSign = facing < 0 ? -1 : 1;
    const lnx = nx * nSign, lny = ny * nSign, lnz = nz * nSign;

    // Aydınlatma
    const ndl = lnx * sunDir.x + lny * sunDir.y + lnz * sunDir.z;
    const wrap = 0.5 + 0.5 * ndl; // yarım-Lambert (yumuşak, stilize)
    const hemi = 0.5 + 0.5 * lny;
    const light = ambient + 0.62 * wrap + 0.22 * hemi;
    const skyMix = hemi;
    const baseR = colors[t * 3], baseG = colors[t * 3 + 1], baseB = colors[t * 3 + 2];
    let r = baseR * light + skyRgb[0] * 0.16 * skyMix + groundRgb[0] * 0.08 * (1 - skyMix);
    let g = baseG * light + skyRgb[1] * 0.16 * skyMix + groundRgb[1] * 0.08 * (1 - skyMix);
    let b = baseB * light + skyRgb[2] * 0.16 * skyMix + groundRgb[2] * 0.08 * (1 - skyMix);

    // Sis (mesafeye göre)
    const dist = Math.hypot(mx, my, mz);
    if (fog) {
      const fogT = clamp01((dist - fog.near) / (fog.far - fog.near));
      if (fogT > 0) {
        r = r + (fog.color[0] - r) * fogT;
        g = g + (fog.color[1] - g) * fogT;
        b = b + (fog.color[2] - b) * fogT;
      }
    }

    // Near düzlem kırpma (kamera uzayında z = -cullNear)
    const pts = clipNear([_a, _b, _c], -cullNear);
    if (pts.length < 3) continue;

    // Perspektif bölme → ekran
    const screen = [];
    let zSum = 0;
    for (const p of pts) {
      _v.copy(p).applyMatrix4(camera.projectionMatrix);
      const invW = 1 / _v.w * -1; // w = -z (view space)
      const sx = (p.x * camera.projectionMatrix.elements[0] * (1 / -p.z) + 1) * halfW;
      const sy = (1 - p.y * camera.projectionMatrix.elements[5] * (1 / -p.z)) * halfH;
      screen.push([sx, sy]);
      zSum += -p.z;
    }
    // Ekran dışı ret
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [sx, sy] of screen) {
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }
    if (maxX < -8 || minX > width + 8 || maxY < -8 || minY > height + 8) continue;
    list.push({
      d: polygonPath(screen),
      fill: toCss(r, g, b, 1),
      z: zSum / pts.length,
      area: Math.abs((maxX - minX) * (maxY - minY)),
    });
  }

  list.sort((p, q) => q.z - p.z); // uzaktan yakına

  const paths = [];
  let drawn = 0;
  for (const p of list) {
    if (!p.d) continue;
    if (drawn >= maxTris) break;
    paths.push(`<path d="${p.d}" fill="${p.fill}"/>`);
    drawn++;
  }
  return { paths: paths.join(""), drawn, total: count, vp };
}

/** Kamera uzayında z = plane değerinin önünde kalan poligonu döndürür. */
function clipNear(verts, plane) {
  // Görünür bölge: z <= plane (plane negatif). Yani "önünde".
  const out = [];
  for (let i = 0; i < verts.length; i++) {
    const cur = verts[i];
    const nxt = verts[(i + 1) % verts.length];
    const curIn = cur.z <= plane;
    const nxtIn = nxt.z <= plane;
    if (curIn) out.push(cur.clone());
    if (curIn !== nxtIn) {
      const t = (plane - cur.z) / (nxt.z - cur.z);
      out.push(new THREE.Vector3().lerpVectors(cur, nxt, t));
    }
  }
  return out;
}

function polygonPath(screen) {
  if (screen.length < 3) return "";
  let d = "";
  for (let i = 0; i < screen.length; i++) {
    const [x, y] = screen[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return "";
    d += (i === 0 ? "M" : "L") + f(x) + " " + f(y);
  }
  return d + "Z";
}
