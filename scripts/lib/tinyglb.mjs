/**
 * Minimal GLB köşe okuyucusu.
 *
 * Neden: 360p/480p gibi düşük çözünürlüklerde (hızlı önizleme) 122 bin
 * üçgenin tamamını rasterize etmek pahalı. Bu modül bir GLB'nin yalnızca
 * POSITION/NORMAL/UV erişicilerini + node dönüşümlerini okur; herhangi bir
 * doku/DOM bağımlılığı yoktur (headless çalışır). Böylece hem statik pist
 * meshleri hem araç gövdesi tek seferde "pişmiş" (dünya uzayı) köşe
 * dizileri olarak elde edilir ve kare başına yeniden traversal gerekmez.
 */

const COMPONENT = {
  5120: { size: 1, get: (dv, o) => dv.getInt8(o), norm: 127 },
  5121: { size: 1, get: (dv, o) => dv.getUint8(o), norm: 255 },
  5122: { size: 2, get: (dv, o) => dv.getInt16(o, true), norm: 32767 },
  5123: { size: 2, get: (dv, o) => dv.getUint16(o, true), norm: 65535 },
  5125: { size: 4, get: (dv, o) => dv.getUint32(o, true), norm: 1 },
  5126: { size: 4, get: (dv, o) => dv.getFloat32(o, true), norm: 1 },
};

const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function parseGlb(buffer) {
  const buf = Buffer.from(buffer);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error("GLB değil");
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < buf.length) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString("utf8"));
    else if (type === 0x004e4942) bin = data;
    offset += 8 + len + ((4 - (len % 4)) % 4);
  }
  return { json, bin };
}

function readAccessor(gltf, bin, index) {
  const acc = gltf.accessors[index];
  const view = gltf.bufferViews[acc.bufferView];
  const comp = COMPONENT[acc.componentType];
  const n = TYPE_COUNT[acc.type];
  const base = (view.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = view.byteStride || comp.size * n;
  const out = new Float32Array(acc.count * n);
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const scale = acc.normalized ? 1 / comp.norm : 1;
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    for (let c = 0; c < n; c++) out[i * n + c] = comp.get(dv, o + c * comp.size) * scale;
  }
  return out;
}

const _m4 = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function trsMatrix(node) {
  if (node.matrix) return new Float32Array(node.matrix);
  const t = node.translation || [0, 0, 0];
  const r = node.rotation || [0, 0, 0, 1];
  const s = node.scale || [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return new Float32Array([
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]);
}

function transformPoint(m, x, y, z, out, o) {
  out[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
  out[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  out[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
}

function transformDir(m, x, y, z, out, o) {
  out[o] = m[0] * x + m[4] * y + m[8] * z;
  out[o + 1] = m[1] * x + m[5] * y + m[9] * z;
  out[o + 2] = m[2] * x + m[6] * y + m[10] * z;
}

/**
 * GLB'yi pişmiş mesh listesine çevirir (verilen kök dönüşümüyle).
 * @param {Buffer|ArrayBuffer} buffer
 * @param {object} opts
 * @param {Float32Array|null} opts.root  kök matrisi (araç yerleşimi için)
 * @param {boolean} opts.skipNames  istenmeyen mesh adları (RegExp)
 */
export function loadGlbMeshes(buffer, { root = null, skipNames = null, maxTris = Infinity } = {}) {
  const { json, bin } = parseGlb(buffer);
  const gltf = json;
  const nodes = gltf.nodes || [];
  const meshes = gltf.meshes || [];
  const out = [];
  let triBudget = maxTris;

  const walk = (nodeIndex, parentMatrix) => {
    const node = nodes[nodeIndex];
    if (!node) return;
    const local = trsMatrix(node);
    const world = mul(parentMatrix, local);
    if (node.mesh !== undefined) {
      const mesh = meshes[node.mesh];
      for (const prim of mesh.primitives || []) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        if (prim.attributes.POSITION === undefined) continue;
        const pos = readAccessor(gltf, bin, prim.attributes.POSITION);
        const nor = prim.attributes.NORMAL !== undefined ? readAccessor(gltf, bin, prim.attributes.NORMAL) : null;
        const uv = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(gltf, bin, prim.attributes.TEXCOORD_0) : null;
        const index = prim.indices !== undefined ? readAccessor(gltf, bin, prim.indices) : null;
        const n = index ? index.length : pos.length / 3;
        const tris = Math.min(Math.floor(n / 3), triBudget);
        if (tris <= 0) return;
        triBudget -= tris;

        const positions = new Float32Array(tris * 9);
        const normals = new Float32Array(tris * 9);
        const uvs = new Float32Array(tris * 6);
        for (let t = 0; t < tris; t++) {
          for (let j = 0; j < 3; j++) {
            const vi = index ? index[t * 3 + j] : t * 3 + j;
            const o9 = (t * 3 + j) * 3;
            transformPoint(world, pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2], positions, o9);
            if (nor) {
              transformDir(world, nor[vi * 3], nor[vi * 3 + 1], nor[vi * 3 + 2], normals, o9);
              const l = Math.hypot(normals[o9], normals[o9 + 1], normals[o9 + 2]) || 1;
              normals[o9] /= l; normals[o9 + 1] /= l; normals[o9 + 2] /= l;
            } else {
              normals[o9] = NaN;
            }
            if (uv) {
              uvs[(t * 3 + j) * 2] = uv[vi * 2];
              uvs[(t * 3 + j) * 2 + 1] = uv[vi * 2 + 1];
            }
          }
        }
        out.push({
          name: mesh.name || node.name || "",
          material: prim.material,
          positions,
          normals: nor ? normals : null,
          uvs: uv ? uvs : null,
          triCount: tris,
        });
      }
    }
    for (const child of node.children || []) walk(child, world);
  };

  const rootMatrix = root || _m4();
  for (const ni of gltf.scenes?.[gltf.scene ?? 0]?.nodes || []) walk(ni, rootMatrix);
  return { meshes: out, json: gltf };
}
