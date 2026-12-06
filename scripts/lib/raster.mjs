/**
 * HOT DRİFT — Yazılımsal z-buffer rasterizer (video üretimi).
 *
 * Sunucuda WebGL yok; bu yüzden kareler CPU'da çizilir. Doğru derinlik sırası
 * için gerçek bir z-buffer kullanılır (SVG/painter's algorithm büyük pist
 * üçgenlerinde bozuluyordu).
 *
 * Desteklenenler:
 *   • perspektif düzeltmeli UV + doku örnekleme (nearest, sRGB),
 *   • Gouraud aydınlatma (yarım-Lambert + hemisphere ambient),
 *   • mesafe sisi, near-plane kırpma, backface culling,
 *   • 32-bit ARGB framebuffer, ASCII PPM/PNG çıktısı için raw RGB.
 */
import * as THREE from "three";

const NEAR = 0.15;

export class Framebuffer {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.color = new Float32Array(width * height * 3); // linear 0..1, sonra tonmap
    this.depth = new Float32Array(width * height);
    this.cover = new Uint8Array(width * height); // piksel kapsandı mı (sky deliklerini kapatmak için)
  }

  clear(skyTop, skyBottom) {
    const { width, height, color, depth, cover } = this;
    for (let y = 0; y < height; y++) {
      const t = y / (height - 1);
      // yumuşak gökyüzü gradyanı (hafif güneş parlaması üstte)
      const r = skyTop[0] + (skyBottom[0] - skyTop[0]) * t;
      const g = skyTop[1] + (skyBottom[1] - skyTop[1]) * t;
      const b = skyTop[2] + (skyBottom[2] - skyTop[2]) * t;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        color[i] = r;
        color[i + 1] = g;
        color[i + 2] = b;
      }
    }
    depth.fill(Infinity);
    cover.fill(0);
  }
}

/** 0xRRGGBB → [r,g,b] 0..1 (sRGB → linear yaklaşımı uygulanmaz; stilize görünüm için düz). */
export function rgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

/**
 * Materyal dokusunu sabit boyutlu RGBA (Uint8Array) olarak hazırlar.
 * @param {THREE.Texture} tex
 * @param {number} maxSize
 */
export function prepareTexture(tex, maxSize = 256) {
  if (tex && tex.__prepared) return tex.__prepared;
  const img = tex?.image;
  if (!img || !img.data || !img.width) return null;
  const srcW = img.width;
  const srcH = img.height;
  const scale = Math.min(1, maxSize / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const out = new Uint8Array(w * h * 4);
  const src = img.data;
  const channels = src.length / (srcW * srcH);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y / h) * srcH));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x / w) * srcW));
      const si = (sy * srcW + sx) * channels;
      const di = (y * w + x) * 4;
      out[di] = src[si];
      out[di + 1] = channels > 1 ? src[si + 1] : src[si];
      out[di + 2] = channels > 2 ? src[si + 2] : src[si];
      out[di + 3] = channels > 3 ? src[si + 3] : 255;
    }
  }
  const prepared = { data: out, width: w, height: h, flipY: tex.flipY !== false };
  tex.__prepared = prepared;
  return prepared;
}

/**
 * Mesh'leri rasterizer için hazırlar.
 * @param {THREE.Object3D} root
 * @param {object} opts
 * @param {(mesh:THREE.Mesh, material:THREE.Material)=>number|null} opts.colorOf  Temel renk (0xRRGGBB)
 * @param {boolean} opts.static  true → dünya uzayına bir kez pişir
 */
export function collectMeshes(root, { colorOf, static: isStatic = false, maxTexture = 256 } = {}) {
  const out = [];
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (!obj.isMesh || obj.visible === false) return;
    const geom = obj.geometry;
    if (!geom?.attributes?.position) return;
    const pos = geom.attributes.position;
    const nor = geom.attributes.normal;
    const uv = geom.attributes.uv;
    const index = geom.index;
    const triCount = Math.floor((index ? index.count : pos.count) / 3);
    if (!triCount) return;

    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const groups = geom.groups && geom.groups.length && mats.length > 1 ? geom.groups : null;

    // Malzeme bazında alt parçalar (doku farkı için)
    const buckets = new Map();
    for (let t = 0; t < triCount; t++) {
      let matIndex = 0;
      if (groups) {
        const s = t * 3;
        const g = groups.find((gr) => s >= gr.start && s < gr.start + gr.count);
        if (g) matIndex = g.materialIndex || 0;
      }
      if (!buckets.has(matIndex)) buckets.set(matIndex, []);
      buckets.get(matIndex).push(t);
    }

    for (const [matIndex, tris] of buckets) {
      const mat = mats[matIndex] || mats[0];
      if (!mat || mat.visible === false) continue;
      const hex = colorOf(obj, mat);
      if (hex === null || hex === undefined) continue;
      const tex = mat.map ? prepareTexture(mat.map, maxTexture) : null;
      const transparent = mat.transparent && (mat.opacity ?? 1) < 0.95;

      const n = tris.length;
      const positions = new Float32Array(n * 9);
      const normals = new Float32Array(n * 9);
      const uvs = new Float32Array(n * 6);
      const world = isStatic ? obj.matrixWorld.clone() : new THREE.Matrix4();
      const normalMat = new THREE.Matrix3().getNormalMatrix(obj.matrixWorld);
      const flip = obj.matrixWorld.determinant() < 0;
      const v = new THREE.Vector3();
      const vn = new THREE.Vector3();

      let vi3 = 0; // vertex index (0..n*3)
      for (const t of tris) {
        for (let j = 0; j < 3; j++) {
          const vi = index ? index.getX(t * 3 + j) : t * 3 + j;
          v.fromBufferAttribute(pos, vi);
          if (isStatic) v.applyMatrix4(obj.matrixWorld);
          const o9 = vi3 * 3;
          positions[o9] = v.x;
          positions[o9 + 1] = v.y;
          positions[o9 + 2] = v.z;
          if (nor) {
            vn.fromBufferAttribute(nor, vi);
            if (flip) vn.negate();
            vn.applyMatrix3(normalMat).normalize();
            normals[o9] = vn.x;
            normals[o9 + 1] = vn.y;
            normals[o9 + 2] = vn.z;
          } else {
            normals[o9] = NaN;
            normals[o9 + 1] = NaN;
            normals[o9 + 2] = NaN;
          }
          if (uv) {
            uvs[vi3 * 2] = uv.getX(vi);
            uvs[vi3 * 2 + 1] = uv.getY(vi);
          }
          vi3++;
        }
      }

      // Eksik normalleri yüzey normaliyle doldur
      for (let t = 0; t < n; t++) {
        const o = t * 9;
        if (!Number.isNaN(normals[o])) continue;
        const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
        const bx = positions[o + 3], by = positions[o + 4], bz = positions[o + 5];
        const cx = positions[o + 6], cy = positions[o + 7], cz = positions[o + 8];
        let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
        let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        for (let j = 0; j < 3; j++) {
          normals[o + j * 3] = nx;
          normals[o + j * 3 + 1] = ny;
          normals[o + j * 3 + 2] = nz;
        }
      }

      const bbox = new THREE.Box3();
      const tmp = new THREE.Vector3();
      for (let i = 0; i < positions.length; i += 3) {
        tmp.set(positions[i], positions[i + 1], positions[i + 2]);
        bbox.expandByPoint(tmp);
      }

      out.push({
        name: obj.name,
        positions,
        normals,
        uvs: uv ? uvs : null,
        color: rgb(hex),
        tex,
        transparent,
        opacity: mat.opacity ?? 1,
        matrix: isStatic ? new THREE.Matrix4() : world,
        sourceObject: obj,
        // Statik mesh'lerde köşeler ZATEN dünya uzayına pişirildi → kimlik matris
        // Dinamik mesh'lerde referans tutulur → transform her kare güncellenebilir
        matrixWorld: isStatic ? new THREE.Matrix4() : obj.matrixWorld,
        triCount: n,
        bbox,

      });
    }
  });
  return out;
}

const _poly = [];
const _scr = [];
const _va = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _vc = new THREE.Vector3();
const _view = new THREE.Matrix4();
const _mvp = new THREE.Matrix4();
const _sun = new THREE.Vector3();

/**
 * Tek bir mesh listesini framebuffer'a çizer.
 * @param {Framebuffer} fb
 * @param {object[]} meshes collectMeshes çıktısı
 * @param {THREE.Camera} camera
 * @param {object} opts
 */
export function rasterize(fb, meshes, camera, opts = {}) {
  const {
    sun = new THREE.Vector3(0.4, 0.85, -0.3).normalize(),
    ambient = 0.34,
    skyTint = [0.42, 0.55, 0.75],
    groundTint = [0.30, 0.26, 0.2],
    fog = { color: [0.66, 0.76, 0.88], near: 55, far: 460 },
    cameraPos = null,
    cullBackfaces = true,
    cullMeshes = true,
    sprites = null,
  } = opts;

  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const view = new THREE.Matrix4().copy(camera.matrixWorldInverse);
  const viewM = view.elements;
  const projM = camera.projectionMatrix.elements;
  _sun.copy(sun);

  const W = fb.width;
  const H = fb.height;
  const camPos = cameraPos || new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);

  // Frustum (kamera uzayı) düzlemleri: near/far + 4 yan düzlem
  const tanV = Math.tan((camera.fov * Math.PI) / 360);
  const tanH = tanV * camera.aspect;

  const stats = {
    meshes: meshes.length,
    tris: 0,
    culledBackface: 0,
    culledFrustum: 0,
    culledMesh: 0,
    fanTris: 0,
    pixels: 0,
    sprites: 0,
  };
  let drawn = 0;
  let tested = 0;

  // View-proj (mesh bbox culling için)
  const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, view);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(vp);
  const _bbWorld = new THREE.Box3();

  for (const mesh of meshes) {
    stats.tris += mesh.triCount;
    // Mesh seviyesinde bbox culling (çoğu zaman büyük kazanç)
    if (mesh.bbox && cullMeshes) {
      _bbWorld.copy(mesh.bbox);
      if (mesh.matrixWorld) _bbWorld.applyMatrix4(mesh.matrixWorld);
      if (!frustum.intersectsBox(_bbWorld)) { stats.culledMesh++; continue; }
    }
    const pos = mesh.positions;
    const nor = mesh.normals;
    const uvs = mesh.uvs;
    const n = mesh.triCount;
    const me = mesh.matrixWorld.elements;
    const tex = mesh.tex;
    const fogOn = fog.far > fog.near;

    for (let t = 0; t < n; t++) {
      const o = t * 9;
      const uo = t * 6;

      // --- Dünya uzayı köşeleri ---
      const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
      const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
      const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
      const wax = me[0] * ax + me[4] * ay + me[8] * az + me[12];
      const way = me[1] * ax + me[5] * ay + me[9] * az + me[13];
      const waz = me[2] * ax + me[6] * ay + me[10] * az + me[14];
      const wbx = me[0] * bx + me[4] * by + me[8] * bz + me[12];
      const wby = me[1] * bx + me[5] * by + me[9] * bz + me[13];
      const wbz = me[2] * bx + me[6] * by + me[10] * bz + me[14];
      const wcx = me[0] * cx + me[4] * cy + me[8] * cz + me[12];
      const wcy = me[1] * cx + me[5] * cy + me[9] * cz + me[13];
      const wcz = me[2] * cx + me[6] * cy + me[10] * cz + me[14];

      // --- Gölgeleme (düz, çift yüzlü) ---
      const nx = nor[o], ny = nor[o + 1], nz = nor[o + 2];
      const mx = (wax + wbx + wcx) / 3 - camPos.x;
      const my = (way + wby + wcy) / 3 - camPos.y;
      const mz = (waz + wbz + wcz) / 3 - camPos.z;
      const facing = nx * mx + ny * my + nz * mz;
      // Three.js: dışa bakan normal, kameraya giden vektörle ters yönde → görünür yüzde facing < 0
      if (cullBackfaces && facing > 0) { stats.culledBackface++; continue; }
      const sgn = facing > 0 ? 1 : -1;
      const lnx = nx * sgn, lny = ny * sgn, lnz = nz * sgn;

      const ndl = lnx * _sun.x + lny * _sun.y + lnz * _sun.z;
      const wrap = 0.5 + 0.5 * ndl;
      const hemi = 0.5 + 0.5 * lny;
      const shaded = ambient + 0.62 * wrap + 0.2 * hemi;
      const skyMix = hemi;
      // Dokulu yüzeylerde renk dokudan gelir → taban rengi beyaza yakın tutulur
      const tint = tex ? 0.88 : 1;
      const baseR = tex ? 1 : mesh.color[0], baseG = tex ? 1 : mesh.color[1], baseB = tex ? 1 : mesh.color[2];
      const lr = baseR * shaded + skyTint[0] * 0.18 * skyMix + groundTint[0] * 0.09 * (1 - skyMix);
      const lg = baseG * shaded + skyTint[1] * 0.18 * skyMix + groundTint[1] * 0.09 * (1 - skyMix);
      const lb = baseB * shaded + skyTint[2] * 0.18 * skyMix + groundTint[2] * 0.09 * (1 - skyMix);

      // --- Kamera uzayı ---
      const vax = viewM[0] * wax + viewM[4] * way + viewM[8] * waz + viewM[12];
      const vay = viewM[1] * wax + viewM[5] * way + viewM[9] * waz + viewM[13];
      const vaz = viewM[2] * wax + viewM[6] * way + viewM[10] * waz + viewM[14];
      const vbx = viewM[0] * wbx + viewM[4] * wby + viewM[8] * wbz + viewM[12];
      const vby = viewM[1] * wbx + viewM[5] * wby + viewM[9] * wbz + viewM[13];
      const vbz = viewM[2] * wbx + viewM[6] * wby + viewM[10] * wbz + viewM[14];
      const vcx = viewM[0] * wcx + viewM[4] * wcy + viewM[8] * wcz + viewM[12];
      const vcy = viewM[1] * wcx + viewM[5] * wcy + viewM[9] * wcz + viewM[13];
      const vcz = viewM[2] * wcx + viewM[6] * wcy + viewM[10] * wcz + viewM[14];

      // --- Frustum kırpma (near, far, sol, sağ, üst, alt) ---
      _poly.length = 0;
      _poly.push([vax, vay, vaz], [vbx, vby, vbz], [vcx, vcy, vcz]);
      const clipped = clipFrustum(_poly, tanH, tanV, NEAR, camera.far);
      if (clipped.length < 3) { stats.culledFrustum++; continue; }

      // --- Ekran koordinatları (w = -z) ---
      _scr.length = 0;
      let ok = true;
      for (const p of clipped) {
        const w = -p[2];
        if (!(w > 1e-4)) { ok = false; break; }
        const px = projM[0] * p[0] + projM[8] * p[2];
        const py = projM[5] * p[1] + projM[9] * p[2];
        _scr.push([(px / w * 0.5 + 0.5) * W, (0.5 - py / w * 0.5) * H, w]);
      }
      if (!ok || _scr.length < 3) { stats.culledFrustum++; continue; }
      tested++;

      // --- Kırpılmış poligonu fan olarak çiz ---
      // UV'ler orijinal üçgen köşelerinden: kırpılmış köşeler için en yakın
      // orijinal köşenin UV'si kullanılır (doku detayı pist/araç için yeterli).
      const uv0x = uvs ? uvs[uo] : 0, uv0y = uvs ? uvs[uo + 1] : 0;
      const uv1x = uvs ? uvs[uo + 2] : 0, uv1y = uvs ? uvs[uo + 3] : 0;
      const uv2x = uvs ? uvs[uo + 4] : 0, uv2y = uvs ? uvs[uo + 5] : 0;
      if (process.env.RASTER_DEBUG && stats.fanTris < 4) {
        console.log("PATHS", JSON.stringify(_scr.map((q) => q.map((v) => Math.round(v)))));
      }
      for (let i = 1; i + 1 < _scr.length; i++) {
        const q0 = _scr[0], q1 = _scr[i], q2 = _scr[i + 1];
        const wpx = rasterTriangle(
          fb,
          q0[0], q0[1], q0[2],
          q1[0], q1[1], q1[2],
          q2[0], q2[1], q2[2],
          lr, lg, lb,
          tex,
          uv0x, uv0y, uv1x, uv1y, uv2x, uv2y,
          fog, fogOn
        );
        if (process.env.RASTER_DEBUG && stats.fanTris < 4) console.log("W", q0[2], q1[2], q2[2], "wpx", wpx, "depth sample", fb.depth[Math.floor(q0[1])*fb.width + Math.floor(q0[0])]);
        stats.fanTris++;
        stats.pixels += wpx;
        if (wpx > 0) drawn++;
      }
    }
  }
  // --- Billboard'lar (duman, kıvılcım) ---
  if (sprites && sprites.length) {
    for (const sp of sprites) {
      const w = -((viewM[2] * sp.x + viewM[6] * sp.y + viewM[10] * sp.z + viewM[14]));
      if (w <= 0.2) continue;
      const vx = viewM[0] * sp.x + viewM[4] * sp.y + viewM[8] * sp.z + viewM[12];
      const vy = viewM[1] * sp.x + viewM[5] * sp.y + viewM[9] * sp.z + viewM[13];
      const sx = ((projM[0] * vx + projM[8] * -w) / w * 0.5 + 0.5) * W;
      const sy = (0.5 - (projM[5] * vy) / w * 0.5) * H;
      let radiusPx = (sp.size / Math.max(0.3, w)) * H * 0.9;
      if (radiusPx < 0.6) continue;
      radiusPx = Math.min(radiusPx, H * 0.22); // kamera çok yaklaşınca ekranı kaplamasın
      if (sx < -radiusPx * 2 || sx > W + radiusPx * 2 || sy < -radiusPx * 2 || sy > H + radiusPx * 2) continue;
      drawSprite(fb, sx, sy, radiusPx, sp.color || [0.8, 0.8, 0.8], sp.alpha == null ? 0.5 : sp.alpha, w, fog, fog.far > fog.near);
      stats.sprites++;
    }
  }

  return { drawn, tested, stats };
}

/** Kamera uzayındaki poligonu 6 frustum düzlemine göre kırpar (Sutherland–Hodgman). */
function clipFrustum(poly, tanH, tanV, near, far) {
  let out = poly;
  for (let plane = 0; plane < 6 && out.length >= 3; plane++) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i];
      const nxt = inp[(i + 1) % inp.length];
      const dc = planeDistance(cur, plane, tanH, tanV, near, far);
      const dn = planeDistance(nxt, plane, tanH, tanV, near, far);
      if (dc >= 0) out.push(cur);
      if ((dc >= 0) !== (dn >= 0)) {
        const t = dc / (dc - dn);
        out.push([
          cur[0] + (nxt[0] - cur[0]) * t,
          cur[1] + (nxt[1] - cur[1]) * t,
          cur[2] + (nxt[2] - cur[2]) * t,
        ]);
      }
    }
  }
  return out;
}

function planeDistance(p, plane, tanH, tanV, near, far) {
  const [x, y, z] = p;
  switch (plane) {
    case 0: return -z - near;             // near:  z <= -near
    case 1: return z + far;               // far:   z >= -far
    case 2: return x + (-z) * tanH;       // sol:   x >= -w*tanH
    case 3: return -x + (-z) * tanH;      // sağ:   x <=  w*tanH
    case 4: return y + (-z) * tanV;       // üst
    default: return -y + (-z) * tanV;     // alt
  }
}

const _identity = new THREE.Matrix4();

/**
 * Kamera uzayındaki üçgeni near-plane (w = NEAR) ile kırpar.
 * Girdi: [x, y, z, w] köşeleri (w = -z). Çıktı: [x, y, z] dizisi.
 */
function __unused_clipTriangleNear(a, b, c) {
  const input = [a, b, c];
  const out = [];
  for (let i = 0; i < input.length; i++) {
    const cur = input[i];
    const nxt = input[(i + 1) % input.length];
    const curIn = cur[3] >= NEAR;
    const nxtIn = nxt[3] >= NEAR;
    if (curIn) out.push([cur[0], cur[1], cur[2]]);
    if (curIn !== nxtIn) {
      const t = (NEAR - cur[3]) / (nxt[3] - cur[3]);
      out.push([
        cur[0] + (nxt[0] - cur[0]) * t,
        cur[1] + (nxt[1] - cur[1]) * t,
        cur[2] + (nxt[2] - cur[2]) * t,
      ]);
    }
  }
  return out;
}

/**
 * Tek üçgeni z-buffer'a çizer (ekran uzayı köşeleri + perspektif düzeltmeli UV).
 * @returns {number} yazılan piksel sayısı (0 → tamamen kapanmış/görünmez)
 */
/**
 * Yumuşak kenarlı billboard (duman/kıvılcım) — z-buffer testli, alfa karışımlı.
 */
function drawSprite(fb, cx, cy, radius, color, alpha, depth, fog, fogOn) {
  const W = fb.width, H = fb.height;
  const R = Math.max(1, radius);
  const minX = Math.max(0, Math.floor(cx - R)), maxX = Math.min(W - 1, Math.ceil(cx + R));
  const minY = Math.max(0, Math.floor(cy - R)), maxY = Math.min(H - 1, Math.ceil(cy + R));
  if (minX > maxX || minY > maxY) return 0;
  let cr = color[0], cg = color[1], cb = color[2];
  if (fogOn) {
    let ft = (depth - fog.near) / (fog.far - fog.near);
    if (ft > 0) { if (ft > 1) ft = 1; cr += (fog.color[0] - cr) * ft; cg += (fog.color[1] - cg) * ft; cb += (fog.color[2] - cb) * ft; }
  }
  const invR = 1 / R;
  let written = 0;
  for (let y = minY; y <= maxY; y++) {
    const dy = (y + 0.5 - cy) * invR;
    for (let x = minX; x <= maxX; x++) {
      const dx = (x + 0.5 - cx) * invR;
      const d2 = dx * dx + dy * dy;
      if (d2 > 1) continue;
      const a = alpha * (1 - d2) * (1 - d2);
      if (a <= 0.004) continue;
      const di = y * W + x;
      if (depth > fb.depth[di] + 0.35) continue;
      const ci = di * 3;
      fb.color[ci] += (cr - fb.color[ci]) * a;
      fb.color[ci + 1] += (cg - fb.color[ci + 1]) * a;
      fb.color[ci + 2] += (cb - fb.color[ci + 2]) * a;
      written++;
    }
  }
  return written;
}

function rasterTriangle(fb, x0, y0, w0, x1, y1, w1, x2, y2, w2, r, g, b, tex, u0, v0, u1, v1, u2, v2, fog) {
  const W = fb.width;
  const H = fb.height;
  const colorBuf = fb.color;
  const depthBuf = fb.depth;
  const coverBuf = fb.cover;

  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
  if (minX > maxX || minY > maxY) return 0;
  if (!Number.isFinite(minX + maxX + minY + maxY)) return 0;

  const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  if (Math.abs(area) < 1e-9) return 0;
  const sign = area < 0 ? -1 : 1;
  const invArea = 1 / (area * sign);

  const iw0 = 1 / w0, iw1 = 1 / w1, iw2 = 1 / w2;
  // Perspektif düzeltmeli UV (w ile çarpılmış)
  const tu0 = u0 * iw0, tv0 = v0 * iw0;
  const tu1 = u1 * iw1, tv1 = v1 * iw1;
  const tu2 = u2 * iw2, tv2 = v2 * iw2;

  const useTex = !!(tex && tex.data);
  const tdata = useTex ? tex.data : null;
  const tw = useTex ? tex.width : 1;
  const th = useTex ? tex.height : 1;
  const flipY = useTex ? tex.flipY : false;

  const fogR = fog.color[0], fogG = fog.color[1], fogB = fog.color[2];
  const fogNear = fog.near, fogFar = fog.far;
  const fogOn = fogFar > fogNear;

  if (process.env.RASTER_DEBUG2) {
    console.log("RT", { x0, y0, w0, x1, y1, w1, x2, y2, w2, minX, maxX, minY, maxY, area, W, H, tex: !!tex, fog });
  }
  let wrote = 0;
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    const rowIdx = y * W;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      let a0 = ((x2 - x1) * (py - y1) - (y2 - y1) * (px - x1)) * sign;
      let a1 = ((x0 - x2) * (py - y2) - (y0 - y2) * (px - x2)) * sign;
      let a2 = ((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0)) * sign;
      if (a0 < 0 || a1 < 0 || a2 < 0) continue;
      a0 *= invArea; a1 *= invArea; a2 *= invArea;

      const iw = a0 * iw0 + a1 * iw1 + a2 * iw2;
      const z = 1 / iw;
      const di = rowIdx + x;
      if (z >= depthBuf[di]) continue;

      let cr = r, cg = g, cb = b;
      if (tdata) {
        let uu = (a0 * tu0 + a1 * tu1 + a2 * tu2) * z;
        let vv = (a0 * tv0 + a1 * tv1 + a2 * tv2) * z;
        uu -= Math.floor(uu);
        vv -= Math.floor(vv);
        let tx = (uu * tw) | 0;
        let ty = ((flipY ? 1 - vv : vv) * th) | 0;
        if (tx < 0) tx = 0; else if (tx >= tw) tx = tw - 1;
        if (ty < 0) ty = 0; else if (ty >= th) ty = th - 1;
        const ti = (ty * tw + tx) * 4;
        if (tdata[ti + 3] < 90) continue; // alfa kesme
        cr = r * (tdata[ti] / 255);
        cg = g * (tdata[ti + 1] / 255);
        cb = b * (tdata[ti + 2] / 255);
      }

      if (fogOn) {
        let ft = (z - fogNear) / (fogFar - fogNear);
        if (ft > 0) {
          if (ft > 1) ft = 1;
          cr += (fogR - cr) * ft;
          cg += (fogG - cg) * ft;
          cb += (fogB - cb) * ft;
        }
      }

      depthBuf[di] = z;
      coverBuf[di] = 1;
      const ci = di * 3;
      colorBuf[ci] = cr;
      colorBuf[ci + 1] = cg;
      colorBuf[ci + 2] = cb;
      wrote++;
    }
  }
  return wrote;
}

const IDENTITY = new THREE.Matrix4();
