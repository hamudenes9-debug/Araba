#!/usr/bin/env python3
"""
Builds and rigs:
  1. public/models/toyota_supra_mk4.glb  (JZA80 Toyota Supra Mk4 - FNF Edition)
  2. public/models/bmw_m4_comp.glb       (2021 BMW M4 Coupé Competition G82)
Updates public/models/cars_meta.json with wheel & dimension metadata.
"""
import io
import json
import math
import os
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image
from pygltflib import GLTF2

ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "public" / "models"


def optimize_glb_images(glb_path: Path, max_dim: int = 512, jpeg_quality: int = 75):
    g = GLTF2().load(str(glb_path))
    if not g.images or not g.bufferViews:
        return
    blob = g.binary_blob()
    if not blob:
        return

    old_views = []
    for bv in g.bufferViews:
        off = bv.byteOffset or 0
        old_views.append(bytes(blob[off : off + bv.byteLength]))

    img_bv_map = {img.bufferView: idx for idx, img in enumerate(g.images) if img.bufferView is not None}

    for bv_idx, img_idx in img_bv_map.items():
        img_def = g.images[img_idx]
        raw = old_views[bv_idx]
        try:
            im = Image.open(io.BytesIO(raw))
            im.load()
        except Exception:
            continue

        w, h = im.size
        if max(w, h) > max_dim:
            scale = max_dim / float(max(w, h))
            im = im.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.LANCZOS)

        has_alpha = False
        if im.mode in ("RGBA", "LA") or "transparency" in im.info:
            rgba = im.convert("RGBA")
            if rgba.getextrema()[3][0] < 250:
                has_alpha = True

        out_buf = io.BytesIO()
        if has_alpha:
            q_im = im.convert("RGBA").quantize(colors=256, method=Image.FASTOCTREE)
            q_im.save(out_buf, format="PNG", optimize=True)
            new_mime = "image/png"
        else:
            im.convert("RGB").save(out_buf, format="JPEG", quality=jpeg_quality, optimize=True)
            new_mime = "image/jpeg"

        new_bytes = out_buf.getvalue()
        if len(new_bytes) < len(raw):
            old_views[bv_idx] = new_bytes
            img_def.mimeType = new_mime

    new_blob = bytearray()
    for idx, bv in enumerate(g.bufferViews):
        while len(new_blob) % 4 != 0:
            new_blob.append(0)
        chunk = old_views[idx]
        bv.byteOffset = len(new_blob)
        bv.byteLength = len(chunk)
        new_blob.extend(chunk)
    while len(new_blob) % 4 != 0:
        new_blob.append(0)

    g.buffers[0].byteLength = len(new_blob)
    g.set_binary_blob(bytes(new_blob))
    g.save_binary(str(glb_path))


def deduplicate_mesh(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    mesh.merge_vertices(merge_tex=False, merge_norm=False, digits_vertex=4)
    return mesh


def rotate_points_y(pts: np.ndarray, pivot_xz: tuple[float, float], angle_rad: float) -> np.ndarray:
    px, pz = pivot_xz
    c = math.cos(angle_rad)
    s = math.sin(angle_rad)
    out = pts.copy()
    dx = pts[:, 0] - px
    dz = pts[:, 2] - pz
    out[:, 0] = px + dx * c + dz * s
    out[:, 2] = pz - dx * s + dz * c
    return out


def rotate_normals_y(norms: np.ndarray, angle_rad: float) -> np.ndarray:
    c = math.cos(angle_rad)
    s = math.sin(angle_rad)
    out = norms.copy()
    out[:, 0] = norms[:, 0] * c + norms[:, 2] * s
    out[:, 2] = -norms[:, 0] * s + norms[:, 2] * c
    return out


def build_supra(supra_src: Path, out_glb: Path) -> dict:
    print("Building toyota_supra_mk4.glb...")
    sc = trimesh.load(str(supra_src), force="scene")

    # Rotate 180 deg around Y so +Z is front, +X is left, Y=0 ground
    rot180 = np.array([
        [-1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, -1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ])

    items = []
    all_mins = []
    all_maxs = []
    for node_name in sc.graph.nodes_geometry:
        tf, geom_name = sc.graph[node_name]
        m = sc.geometry[geom_name].copy()
        m.apply_transform(rot180 @ tf)
        deduplicate_mesh(m)
        all_mins.append(m.bounds[0])
        all_maxs.append(m.bounds[1])
        items.append((node_name, m))

    bmin = np.min(all_mins, axis=0)
    bmax = np.max(all_maxs, axis=0)
    mid_x = 0.5 * (bmin[0] + bmax[0])
    mid_z = 0.5 * (bmin[2] + bmax[2])
    ground_y = bmin[1]

    out_scene = trimesh.Scene()
    spin_groups = {"FL": [], "FR": [], "RL": [], "RR": []}
    caliper_groups = {"FL": [], "FR": []}

    for node_name, m in items:
        m.apply_translation([-mid_x, -ground_y, -mid_z])
        c = 0.5 * (m.bounds[0] + m.bounds[1])
        low = node_name.lower()

        if low.startswith("wheel"):
            tag = ("F" if c[2] > 0 else "R") + ("L" if c[0] > 0 else "R")
            spin_groups[tag].append((node_name, m))
        elif low.startswith("brakes") and c[2] > 0:
            tag = "FL" if c[0] > 0 else "FR"
            caliper_groups[tag].append((node_name, m))
        else:
            out_scene.add_geometry(m, node_name=f"Body_{node_name}")

    wheels_meta = {}
    for tag, wlist in spin_groups.items():
        wmins = np.min([m.bounds[0] for _, m in wlist], axis=0)
        wmaxs = np.max([m.bounds[1] for _, m in wlist], axis=0)
        wc = 0.5 * (wmins + wmaxs)
        radius = float(0.5 * (wmaxs[1] - wmins[1]))
        wheels_meta[tag] = {"pos": [round(float(v), 4) for v in wc], "radius": round(radius, 4)}

        tf_Pos = np.eye(4)
        tf_Pos[:3, 3] = wc
        if tag.startswith("F"):
            steer_node = f"Steer_{tag}"
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=steer_node, frame_from=out_scene.graph.base_frame, matrix=tf_Pos)
            out_scene.graph.update(frame_to=spin_node, frame_from=steer_node, matrix=np.eye(4))
            for idx, (nm, m) in enumerate(caliper_groups[tag]):
                m_local = m.copy()
                m_local.apply_translation(-wc)
                out_scene.add_geometry(m_local, node_name=f"Caliper_{tag}_{idx}", parent_node_name=steer_node)
        else:
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=spin_node, frame_from=out_scene.graph.base_frame, matrix=tf_Pos)

        for idx, (nm, m) in enumerate(wlist):
            m_local = m.copy()
            m_local.apply_translation(-wc)
            out_scene.add_geometry(m_local, node_name=f"WheelMesh_{tag}_{idx}", parent_node_name=spin_node)

    out_glb.write_bytes(out_scene.export(file_type="glb"))

    # Tune Supra PBR materials: FNF Nuclear Sunset Orange paint + glowing headlights/taillights
    g = GLTF2().load(str(out_glb))
    for mat in g.materials:
        mat.doubleSided = True
        nm = (mat.name or "").lower()
        if nm == "carpaint":
            mat.name = "Supra_BodyPaint"
            if mat.pbrMetallicRoughness:
                # Linear-space vibrant FNF pearl orange (#ff5e00)
                mat.pbrMetallicRoughness.baseColorFactor = [1.0, 0.14, 0.004, 1.0]
                mat.pbrMetallicRoughness.metallicFactor = 0.36
                mat.pbrMetallicRoughness.roughnessFactor = 0.16
        elif "tail" in nm:
            mat.emissiveFactor = [0.85, 0.04, 0.02]
        elif "lights" in nm:
            mat.emissiveFactor = [0.9, 0.88, 0.78]
    g.save_binary(str(out_glb))

    ext = (bmax - bmin).tolist()
    sz_mb = out_glb.stat().st_size / 1e6
    print(f"  -> toyota_supra_mk4.glb: {sz_mb:.2f} MB | size={[round(x, 2) for x in ext]} | wheels={list(wheels_meta.keys())}")
    return {"size": [round(float(x), 3) for x in ext], "wheels": wheels_meta}


def build_bmw_m4(m4_src: Path, out_glb: Path) -> dict:
    print("Building bmw_m4_comp.glb...")
    sc = trimesh.load(str(m4_src), force="scene")

    items = []
    all_mins = []
    all_maxs = []
    for node_name in sc.graph.nodes_geometry:
        tf, geom_name = sc.graph[node_name]
        m = sc.geometry[geom_name].copy()
        m.apply_transform(tf)
        all_mins.append(m.bounds[0])
        all_maxs.append(m.bounds[1])
        items.append((node_name, m))

    bmin = np.min(all_mins, axis=0)
    bmax = np.max(all_maxs, axis=0)
    raw_len = float(bmax[2] - bmin[2])
    scale = 4.794 / raw_len  # Real 2021 BMW M4 G82 length = 4.794m

    mid_x = 0.5 * (bmin[0] + bmax[0])
    mid_z = 0.5 * (bmin[2] + bmax[2])
    ground_y = bmin[1]

    spin_groups = {"FL": [], "FR": [], "RL": [], "RR": []}
    caliper_groups = {"FL": [], "FR": []}
    body_meshes = []

    for node_name, m in items:
        m.apply_translation([-mid_x, -ground_y, -mid_z])
        m.apply_scale(scale)
        deduplicate_mesh(m)
        c = 0.5 * (m.bounds[0] + m.bounds[1])
        low = node_name.lower()

        is_spin = low.startswith("tire0") or low.startswith("rim") or low.startswith("brake disc")
        is_caliper = low.startswith("brake_") or low.startswith("brake00")

        if is_spin:
            tag = ("F" if c[2] > 0 else "R") + ("L" if c[0] > 0 else "R")
            spin_groups[tag].append((node_name, m))
        elif is_caliper and c[2] > 0:
            tag = "FL" if c[0] > 0 else "FR"
            caliper_groups[tag].append((node_name, m))
        else:
            body_meshes.append((node_name, m))

    # Straighten front left & front right wheels (+20 deg around Y around each front wheel center)
    straighten_rad = math.radians(20.0)
    for tag in ("FL", "FR"):
        wmins = np.min([m.bounds[0] for _, m in spin_groups[tag]], axis=0)
        wmaxs = np.max([m.bounds[1] for _, m in spin_groups[tag]], axis=0)
        pivot_xz = (float(0.5 * (wmins[0] + wmaxs[0])), float(0.5 * (wmins[2] + wmaxs[2])))
        for _, m in spin_groups[tag] + caliper_groups[tag]:
            m.vertices = rotate_points_y(m.vertices, pivot_xz, straighten_rad)
            if "vertex_normals" in m._cache:
                m._cache.clear()

    out_scene = trimesh.Scene()
    for idx, (nm, m) in enumerate(body_meshes):
        out_scene.add_geometry(m, node_name=f"Body_{idx}")

    wheels_meta = {}
    for tag, wlist in spin_groups.items():
        wmins = np.min([m.bounds[0] for _, m in wlist], axis=0)
        wmaxs = np.max([m.bounds[1] for _, m in wlist], axis=0)
        wc = 0.5 * (wmins + wmaxs)
        radius = float(0.5 * (wmaxs[1] - wmins[1]))
        wheels_meta[tag] = {"pos": [round(float(v), 4) for v in wc], "radius": round(radius, 4)}

        tf_Pos = np.eye(4)
        tf_Pos[:3, 3] = wc
        if tag.startswith("F"):
            steer_node = f"Steer_{tag}"
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=steer_node, frame_from=out_scene.graph.base_frame, matrix=tf_Pos)
            out_scene.graph.update(frame_to=spin_node, frame_from=steer_node, matrix=np.eye(4))
            for idx, (nm, m) in enumerate(caliper_groups[tag]):
                m_local = m.copy()
                m_local.apply_translation(-wc)
                out_scene.add_geometry(m_local, node_name=f"Caliper_{tag}_{idx}", parent_node_name=steer_node)
        else:
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=spin_node, frame_from=out_scene.graph.base_frame, matrix=tf_Pos)

        for idx, (nm, m) in enumerate(wlist):
            m_local = m.copy()
            m_local.apply_translation(-wc)
            out_scene.add_geometry(m_local, node_name=f"WheelMesh_{tag}_{idx}", parent_node_name=spin_node)

    out_glb.write_bytes(out_scene.export(file_type="glb"))

    # Rename Material_692 -> M4_BodyPaint and set iconic Sao Paulo Yellow default color
    g = GLTF2().load(str(out_glb))
    for mat in g.materials:
        mat.doubleSided = True
        if mat.name == "Material_692":
            mat.name = "M4_BodyPaint"
            if mat.pbrMetallicRoughness:
                # Sao Paulo Yellow (linear RGB)
                mat.pbrMetallicRoughness.baseColorFactor = [0.68, 0.80, 0.006, 1.0]
                mat.pbrMetallicRoughness.metallicFactor = 0.28
                mat.pbrMetallicRoughness.roughnessFactor = 0.14
        elif mat.name in ("Material_739", "Material_738"):
            mat.emissiveFactor = [0.65, 0.02, 0.02]
    g.save_binary(str(out_glb))
    optimize_glb_images(out_glb, max_dim=512, jpeg_quality=75)

    ext = ((bmax - bmin) * scale).tolist()
    sz_mb = out_glb.stat().st_size / 1e6
    print(f"  -> bmw_m4_comp.glb: {sz_mb:.2f} MB | size={[round(x, 2) for x in ext]} | wheels={list(wheels_meta.keys())}")
    return {"size": [round(float(x), 3) for x in ext], "wheels": wheels_meta}


def main():
    supra_src = Path("/tmp/inspect_cars/supra-studio-HEAD/assets/supra.glb")
    m4_src = Path("/tmp/inspect_cars/bmw-m4-website-HEAD/bmw m4.glb.glb")

    meta_path = MODELS_DIR / "cars_meta.json"
    cars_meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}

    cars_meta["supra"] = build_supra(supra_src, MODELS_DIR / "toyota_supra_mk4.glb")
    cars_meta["m4"] = build_bmw_m4(m4_src, MODELS_DIR / "bmw_m4_comp.glb")

    meta_path.write_text(json.dumps(cars_meta, indent=2))
    print("Extra GLB cars built & rigged successfully!")


if __name__ == "__main__":
    main()
