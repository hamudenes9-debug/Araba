"""
HOT DRİFT — optimized GLB görsel doğrulama.

Her araç modelini dünya uzayında yan görünümden nokta bulutu olarak çizer ve
orijinal / optimize sürümleri yan yana koyar. KHR_mesh_quantization kullanıldığı
için ham erişimci (accessor) değerleri değil, düğüm (node) dönüşümleri uygulanmış
dünya koordinatları kullanılır. Amaç: sadeleştirme sırasında gövde/tekerlek
siluetinin bozulmadığını gözle doğrulamak.

Kullanım:  .venv/bin/python scripts/check_silhouette.py [çıktı.png]
"""
import json
import struct
import os
import sys
import numpy as np
from PIL import Image, ImageDraw

COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def parse_glb(path):
    data = open(path, "rb").read()
    length = struct.unpack_from("<I", data, 8)[0]
    off, js, bin_ = 12, None, None
    while off < length:
        clen, ctype = struct.unpack_from("<II", data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            js = json.loads(chunk)
        elif ctype == 0x004E4942:
            bin_ = chunk
    return js, bin_


def read_accessor(js, bin_, idx):
    acc = js["accessors"][idx]
    bv = js["bufferViews"][acc["bufferView"]]
    dt, nc = COMP[acc["componentType"]], NC[acc["type"]]
    n = acc["count"]
    item = np.dtype(dt).itemsize
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride") or nc * item
    raw = bin_[base: base + stride * n]
    rows = np.frombuffer(raw, dtype=np.uint8).reshape(n, stride)[:, : nc * item]
    arr = np.ascontiguousarray(rows).view(dt).reshape(n, nc).astype(np.float64)
    # KHR_mesh_quantization normalizasyonu (accessor.normalized ise) — bizim
    # boru hattımız sayısal ölçek kullandığı için sadece node matrisi yeterli.
    return arr


def node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    t = node.get("translation", [0, 0, 0])
    r = node.get("rotation", [0, 0, 0, 1])  # x,y,z,w
    s = node.get("scale", [1, 1, 1])
    x, y, z, w = r
    rot = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])
    m = np.eye(4)
    m[:3, :3] = rot * np.array(s)
    m[:3, 3] = t
    return m


def world_points(path):
    js, bin_ = parse_glb(path)
    out = []
    scene_nodes = js.get("scenes", [{}])[js.get("scene", 0)].get("nodes", [])

    def walk(node_idx, parent):
        node = js["nodes"][node_idx]
        m = parent @ node_matrix(node)
        if "mesh" in node:
            for prim in js["meshes"][node["mesh"]].get("primitives", []):
                ai = prim["attributes"].get("POSITION")
                if ai is None:
                    continue
                pts = read_accessor(js, bin_, ai)[:, :3]
                # kuantizasyon ölçeği accessor'da değil node'da → matris yeterli
                hom = np.concatenate([pts, np.ones((len(pts), 1))], axis=1)
                world = (m @ hom.T).T[:, :3]
                out.append(world)
        for child in node.get("children", []):
            walk(child, m)

    for n in scene_nodes:
        walk(n, np.eye(4))
    return np.concatenate(out, axis=0) if out else np.zeros((0, 3))


def render(points, w=420, h=230):
    img = Image.new("RGB", (w, h), "white")
    if len(points) == 0:
        return img
    x, y, z = points[:, 0], points[:, 1], points[:, 2]
    zmin, zmax = z.min(), z.max()
    ymin, ymax = y.min(), y.max()
    sx = (z - zmin) / max(1e-9, zmax - zmin) * (w - 30) + 15
    sy = (y - ymin) / max(1e-9, ymax - ymin) * (h - 30) + 15
    d = ImageDraw.Draw(img)
    step = max(1, len(points) // 40000)
    for px, py in zip(sx[::step], sy[::step]):
        d.point((int(px), h - 1 - int(py)), fill=(20, 24, 32))
    return img


def main():
    out_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/hot_drift_silhouette.png"
    cars = ["nissan_r34_brian.glb", "mazda_rx7_veilside.glb", "nissan_s15.glb",
            "nissan_240sx.glb", "bmw_m3_gt2.glb", "toyota_supra_mk4.glb"]
    tiles = []
    for name in cars:
        row = []
        for d, label in (("assets_src/models", "orijinal"), ("public/models", "optimize")):
            pts = world_points(os.path.join(d, name))
            row.append((f"{name} ({label})", render(pts)))
        tiles.append(row)

    pw, ph, label_h = 420, 230, 18
    canvas = Image.new("RGB", (pw * 2, (ph + label_h) * len(tiles)), "white")
    d = ImageDraw.Draw(canvas)
    for i, row in enumerate(tiles):
        for j, (label, im) in enumerate(row):
            canvas.paste(im, (j * pw, i * (ph + label_h) + label_h))
            d.text((j * pw + 6, i * (ph + label_h) + 3), label, fill=(180, 40, 40))
    canvas.save(out_path)
    print(f"wrote {out_path}")


if __name__ == "__main__":
    main()
