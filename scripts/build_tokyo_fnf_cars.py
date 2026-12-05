#!/usr/bin/env python3
"""
Builds and rigs the 3 iconic Fast & Furious / Tokyo Drift cars:
  1. public/models/nissan_r34_brian.glb      (Brian's Nissan Skyline GT-R R34 - Silver & Blue Stripes)
  2. public/models/mitsubishi_evo9_apr.glb   (2006 APR Lancer Evolution IX GSR Tokyo Drift - Red/Black APR)
  3. public/models/mazda_rx7_veilside.glb    (1997 VeilSide Fortune Mazda RX-7 FD Tokyo Drift - Han's Orange/Black)
Updates public/models/cars_meta.json.
"""
import io
import json
import math
from collections import defaultdict
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageDraw, ImageFont
from pygltflib import GLTF2

ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "public" / "models"


def deduplicate_mesh(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    mesh.merge_vertices(merge_tex=False, merge_norm=False, digits_vertex=4)
    return mesh


def concat_same_material(meshes: list[trimesh.Trimesh]) -> trimesh.Trimesh:
    if len(meshes) == 1:
        return deduplicate_mesh(meshes[0].copy())
    mat = getattr(meshes[0].visual, "material", None)
    all_v = []
    all_f = []
    all_uv = []
    has_uv = any(getattr(m.visual, "uv", None) is not None and len(m.visual.uv) == len(m.vertices) for m in meshes)
    v_off = 0
    for m in meshes:
        all_v.append(m.vertices)
        all_f.append(m.faces + v_off)
        if has_uv:
            uv = getattr(m.visual, "uv", None)
            if uv is not None and len(uv) == len(m.vertices):
                all_uv.append(uv)
            else:
                all_uv.append(np.zeros((len(m.vertices), 2), dtype=np.float64))
        v_off += len(m.vertices)

    V = np.vstack(all_v)
    F = np.vstack(all_f)
    if has_uv:
        UV = np.vstack(all_uv)
        vis = trimesh.visual.TextureVisuals(uv=UV, material=mat)
    else:
        UV = np.zeros((len(V), 2), dtype=np.float64)
        vis = trimesh.visual.TextureVisuals(uv=UV, material=mat)
    out = trimesh.Trimesh(vertices=V, faces=F, visual=vis, process=False)
    return deduplicate_mesh(out)


# ==============================================================================
# 1. BRIAN'S NISSAN SKYLINE GT-R R34 (2 FAST 2 FURIOUS SILVER + BLUE LIVERY)
# ==============================================================================
def make_brian_r34_livery_texture() -> Image.Image:
    """
    512x512 Dual-Zone Projection Atlas:
      Top half (v in [0.52, 0.98]): Top-down (u = x mapped [-1.0, 1.0])
        -> Platinum Silver Metallic with Brian's Twin Bayside Electric Blue Racing Stripes!
      Bottom half (v in [0.02, 0.48]): Side profile (u = z mapped [-2.35, 2.35], v_sub = y mapped [0.12, 1.05])
        -> Platinum Silver Metallic with Brian's 3-Bar Angled Electric Blue Fender/Door Graphics!
    """
    w, h = 512, 512
    # Platinum silver base (white-silver so Garage tinting also works!)
    im = Image.new("RGBA", (w, h), (218, 224, 232, 255))
    d = ImageDraw.Draw(im)

    blue_main = (0, 88, 235, 255)
    blue_bright = (20, 130, 255, 255)

    # TOP HALF (rows 0..255 in PIL = v in [0.5, 1.0] in GLTF):
    # u=0.5 is X=0 centerline. Twin stripes at |x| in [0.09, 0.27] -> dx_px in [23, 69] from 256
    for sign in (-1, 1):
        x0 = 256 + sign * 22
        x1 = 256 + sign * 70
        xa, xb = min(x0, x1), max(x0, x1)
        d.rectangle([xa, 0, xb, 252], fill=blue_main)
        # Thin electric outer pinstripe
        px_out = xb + 4 if sign > 0 else xa - 4
        d.line([(px_out, 0), (px_out, 252)], fill=blue_bright, width=3)

    # BOTTOM HALF (rows 256..511 in PIL = v in [0.0, 0.5] in GLTF):
    # Side view: u=0 -> rear (z=-2.35), u=1 -> front (z=+2.35); row 511 -> bottom y=0.12, row 256 -> top y=1.05
    # Brian's iconic 3 stepped horizontal blue stripes sweeping back from front wheel arch across doors + rear quarter!
    for idx, ry in enumerate([376, 404, 432]):
        z_start = 86 + idx * 18
        z_end = 355 - idx * 10
        d.polygon(
            [(z_start, ry + 8), (z_end, ry - 6), (z_end + 18, ry + 8), (z_start - 14, ry + 20)],
            fill=blue_main,
        )
        d.line([(z_start, ry + 6), (z_end, ry - 8)], fill=blue_bright, width=2)

    # Diagonal wheel-arch slash stripes behind front wheel (u ~ 0.65..0.76)
    for k in range(3):
        ox = 330 + k * 18
        d.polygon([(ox, 455), (ox + 22, 355), (ox + 32, 355), (ox + 10, 455)], fill=blue_main)

    return im


def project_brian_r34_uvs(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    m = mesh.copy()
    # Unshare vertices so top-facing vs side-facing triangles don't interpolate across UV seam
    verts = m.vertices[m.faces].reshape(-1, 3)
    faces = np.arange(len(verts), dtype=np.int64).reshape(-1, 3)
    tri_v = verts.reshape(-1, 3, 3)
    fnorms = np.cross(tri_v[:, 1] - tri_v[:, 0], tri_v[:, 2] - tri_v[:, 0])
    flens = np.linalg.norm(fnorms, axis=1, keepdims=True) + 1e-12
    fnorms = fnorms / flens

    uv = np.zeros((len(verts), 2), dtype=np.float64)
    is_top = np.abs(fnorms[:, 1]) >= 0.52  # Hood, roof, trunk, spoiler top

    for t in range(len(faces)):
        pts = tri_v[t]
        if is_top[t]:
            # Map X in [-1.0, 1.0] -> u in [0, 1], Z in [-2.4, 2.4] -> v in [0.54, 0.96]
            u = np.clip((pts[:, 0] + 1.0) / 2.0, 0.01, 0.99)
            v = np.clip(0.54 + ((pts[:, 2] + 2.4) / 4.8) * 0.42, 0.54, 0.96)
        else:
            # Side / bumper: map Z in [-2.35, 2.35] -> u in [0.02, 0.98], Y in [0.12, 1.05] -> v in [0.04, 0.46]
            u = np.clip((pts[:, 2] + 2.35) / 4.70, 0.02, 0.98)
            v = np.clip(0.04 + ((pts[:, 1] - 0.12) / 0.93) * 0.42, 0.03, 0.47)
        uv[t * 3 : t * 3 + 3, 0] = u
        uv[t * 3 : t * 3 + 3, 1] = v

    mat = trimesh.visual.material.PBRMaterial(
        name="R34_BodyPaint",
        baseColorTexture=make_brian_r34_livery_texture(),
        baseColorFactor=[1.0, 1.0, 1.0, 1.0],
        metallicFactor=0.45,
        roughnessFactor=0.16,
    )
    out = trimesh.Trimesh(vertices=verts, faces=faces, visual=trimesh.visual.TextureVisuals(uv=uv, material=mat), process=False)
    out.merge_vertices(merge_tex=True, merge_norm=False, digits_vertex=4, digits_uv=3)
    return out


def build_r34(r34_src: Path, out_glb: Path) -> dict:
    print("Building nissan_r34_brian.glb (Brian's Fast & Furious Skyline GT-R R34)...")
    sc = trimesh.load(str(r34_src), force="scene")

    items = []
    all_mins = []
    all_maxs = []
    for n in sc.graph.nodes_geometry:
        tf, gn = sc.graph[n]
        m = sc.geometry[gn].copy()
        m.apply_transform(tf)
        m.apply_scale(100.0)  # 0.046 -> 4.60m exact R34 GT-R scale
        all_mins.append(m.bounds[0])
        all_maxs.append(m.bounds[1])
        items.append((n, m))

    bmin = np.min(all_mins, axis=0)
    bmax = np.max(all_maxs, axis=0)
    mid_x = 0.5 * (bmin[0] + bmax[0])
    mid_z = 0.5 * (bmin[2] + bmax[2])
    ground_y = bmin[1]

    body_by_mat = defaultdict(list)
    spin_by_tag_mat = {t: defaultdict(list) for t in ("FL", "FR", "RL", "RR")}
    cal_by_tag_mat = {t: defaultdict(list) for t in ("FL", "FR")}

    for n, m in items:
        m.apply_translation([-mid_x, -ground_y, -mid_z])
        c = 0.5 * (m.bounds[0] + m.bounds[1])
        mat_name = getattr(getattr(m.visual, "material", None), "name", "default") or "default"

        is_wheel_spin = "TNRRims" in n or "TNRRims" in mat_name
        is_caliper = ("Calliper" in n or "phong3" in n or "Calliper" in mat_name) and abs(c[0]) > 0.55

        if is_wheel_spin:
            tag = ("F" if c[2] > 0 else "R") + ("L" if c[0] > 0 else "R")
            spin_by_tag_mat[tag][mat_name].append(m)
        elif is_caliper and c[2] > 0:
            tag = "FL" if c[0] > 0 else "FR"
            cal_by_tag_mat[tag][mat_name].append(m)
        else:
            body_by_mat[mat_name].append(m)

    out_scene = trimesh.Scene()
    for idx, (mat_name, mlist) in enumerate(body_by_mat.items()):
        merged = concat_same_material(mlist)
        if "PaintTNR" in mat_name:
            merged = project_brian_r34_uvs(merged)
        out_scene.add_geometry(merged, node_name=f"Body_{idx}")

    wheels_meta = {}
    for tag in ("FL", "FR", "RL", "RR"):
        merged_parts = [concat_same_material(ml) for ml in spin_by_tag_mat[tag].values()]
        wmins = np.min([m.bounds[0] for m in merged_parts], axis=0)
        wmaxs = np.max([m.bounds[1] for m in merged_parts], axis=0)
        wc = 0.5 * (wmins + wmaxs)
        radius = float(0.5 * (wmaxs[1] - wmins[1]))
        wheels_meta[tag] = {"pos": [round(float(v), 4) for v in wc], "radius": round(radius, 4)}

        tf_pos = np.eye(4)
        tf_pos[:3, 3] = wc
        if tag.startswith("F"):
            steer_node = f"Steer_{tag}"
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=steer_node, frame_from=out_scene.graph.base_frame, matrix=tf_pos)
            out_scene.graph.update(frame_to=spin_node, frame_from=steer_node, matrix=np.eye(4))
            for idx, ml in enumerate(cal_by_tag_mat[tag].values()):
                cm = concat_same_material(ml)
                cm.apply_translation(-wc)
                out_scene.add_geometry(cm, node_name=f"Cal_{tag}_{idx}", parent_node_name=steer_node)
        else:
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=spin_node, frame_from=out_scene.graph.base_frame, matrix=tf_pos)

        for idx, pm in enumerate(merged_parts):
            pm.apply_translation(-wc)
            out_scene.add_geometry(pm, node_name=f"Wheel_{tag}_{idx}", parent_node_name=spin_node)

    out_glb.write_bytes(out_scene.export(file_type="glb"))

    g = GLTF2().load(str(out_glb))
    for mat in g.materials:
        mat.doubleSided = True
        nm = (mat.name or "").lower()
        if "window" in nm:
            mat.alphaMode = "BLEND"
            if mat.pbrMetallicRoughness:
                mat.pbrMetallicRoughness.baseColorFactor = [0.04, 0.06, 0.09, 0.72]
                mat.pbrMetallicRoughness.metallicFactor = 0.85
                mat.pbrMetallicRoughness.roughnessFactor = 0.06
        elif "red_glass" in nm:
            mat.emissiveFactor = [0.85, 0.03, 0.03]
        elif "lighta" in nm:
            mat.emissiveFactor = [0.45, 0.48, 0.55]
    g.save_binary(str(out_glb))

    ext = (bmax - bmin).tolist()
    print(f"  -> nissan_r34_brian.glb: {out_glb.stat().st_size / 1e6:.2f} MB | size={[round(x, 2) for x in ext]} | wheels={list(wheels_meta.keys())}")
    return {"size": [round(float(x), 3) for x in ext], "wheels": wheels_meta}


# ==============================================================================
# 2. HAN'S 1997 VEILSIDE FORTUNE MAZDA RX-7 FD TOKYO DRIFT (ORANGE & BLACK)
# ==============================================================================
def make_veilside_rx7_livery_texture() -> Image.Image:
    """
    512x512 VeilSide Fortune Two-Tone Sunset Orange + Gloss Black Livery Atlas:
      Top half: Sunset Orange outer fenders + Gloss Black sweeping center hood/roof/rear-deck stripe!
      Bottom half: Sunset Orange widebody flanks + Gloss Black sculpted VeilSide side cove & lower skirt!
    """
    w, h = 512, 512
    orange = (252, 92, 8, 255)
    black = (14, 16, 20, 255)
    silver = (225, 232, 240, 255)

    im = Image.new("RGBA", (w, h), orange)
    d = ImageDraw.Draw(im)

    # TOP HALF (rows 0..255 = top-down X vs Z):
    # Sweeping VeilSide Gloss-Black center spine across hood, roof & rear deck
    d.polygon([(148, 0), (364, 0), (344, 252), (168, 252)], fill=black)
    d.line([(148, 0), (168, 252)], fill=silver, width=3)
    d.line([(364, 0), (344, 252)], fill=silver, width=3)

    # BOTTOM HALF (rows 256..511 = side profile Z vs Y):
    # Signature Han's VeilSide Fortune sweeping black side cove behind front wheel sweeping up toward rear arch!
    d.polygon(
        [(92, 472), (355, 488), (392, 408), (275, 392), (155, 350), (78, 378)],
        fill=black,
    )
    d.line([(78, 378), (155, 350), (275, 392), (392, 408)], fill=silver, width=3)
    # Lower black carbon side skirt
    d.rectangle([60, 482, 445, 511], fill=black)
    return im


def project_veilside_rx7_uvs(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    m = mesh.copy()
    verts = m.vertices[m.faces].reshape(-1, 3)
    faces = np.arange(len(verts), dtype=np.int64).reshape(-1, 3)
    tri_v = verts.reshape(-1, 3, 3)
    fnorms = np.cross(tri_v[:, 1] - tri_v[:, 0], tri_v[:, 2] - tri_v[:, 0])
    fnorms /= np.linalg.norm(fnorms, axis=1, keepdims=True) + 1e-12

    uv = np.zeros((len(verts), 2), dtype=np.float64)
    is_top = np.abs(fnorms[:, 1]) >= 0.55

    for t in range(len(faces)):
        pts = tri_v[t]
        if is_top[t]:
            u = np.clip((pts[:, 0] + 0.98) / 1.96, 0.01, 0.99)
            v = np.clip(0.54 + ((pts[:, 2] + 2.25) / 4.55) * 0.42, 0.54, 0.96)
        else:
            u = np.clip((pts[:, 2] + 2.25) / 4.55, 0.02, 0.98)
            v = np.clip(0.04 + ((pts[:, 1] - 0.08) / 0.95) * 0.42, 0.03, 0.47)
        uv[t * 3 : t * 3 + 3, 0] = u
        uv[t * 3 : t * 3 + 3, 1] = v

    mat = trimesh.visual.material.PBRMaterial(
        name="RX7_BodyPaint",
        baseColorTexture=make_veilside_rx7_livery_texture(),
        baseColorFactor=[1.0, 1.0, 1.0, 1.0],
        metallicFactor=0.38,
        roughnessFactor=0.14,
    )
    out = trimesh.Trimesh(vertices=verts, faces=faces, visual=trimesh.visual.TextureVisuals(uv=uv, material=mat), process=False)
    out.merge_vertices(merge_tex=True, merge_norm=False, digits_vertex=4, digits_uv=3)
    return out


def build_rx7_veilside(rx7_src: Path, out_glb: Path) -> dict:
    print("Building mazda_rx7_veilside.glb (1997 VeilSide Fortune Mazda RX-7 FD Tokyo Drift)...")
    sc = trimesh.load(str(rx7_src), force="scene")

    items = []
    all_mins = []
    all_maxs = []
    for n in sc.graph.nodes_geometry:
        tf, gn = sc.graph[n]
        m = sc.geometry[gn].copy()
        m.apply_transform(tf)
        deduplicate_mesh(m)
        all_mins.append(m.bounds[0])
        all_maxs.append(m.bounds[1])
        items.append((n, m))

    bmin = np.min(all_mins, axis=0)
    bmax = np.max(all_maxs, axis=0)
    mid_x = 0.5 * (bmin[0] + bmax[0])
    mid_z = 0.5 * (bmin[2] + bmax[2])
    ground_y = bmin[1]

    out_scene = trimesh.Scene()
    spin_groups = {"FL": [], "FR": [], "RL": [], "RR": []}

    for idx, (n, m) in enumerate(items):
        m.apply_translation([-mid_x, -ground_y, -mid_z])
        c = 0.5 * (m.bounds[0] + m.bounds[1])
        mat_name = getattr(getattr(m.visual, "material", None), "name", "") or ""

        if "_WH" in n:
            tag = ("F" if c[2] > 0 else "R") + ("L" if c[0] > 0 else "R")
            spin_groups[tag].append(m)
        else:
            if mat_name == "carroceria":
                m = project_veilside_rx7_uvs(m)
            out_scene.add_geometry(m, node_name=f"Body_{idx}")

    wheels_meta = {}
    for tag, wlist in spin_groups.items():
        wmins = np.min([m.bounds[0] for m in wlist], axis=0)
        wmaxs = np.max([m.bounds[1] for m in wlist], axis=0)
        wc = 0.5 * (wmins + wmaxs)
        radius = float(0.5 * (wmaxs[1] - wmins[1]))
        wheels_meta[tag] = {"pos": [round(float(v), 4) for v in wc], "radius": round(radius, 4)}

        tf_pos = np.eye(4)
        tf_pos[:3, 3] = wc
        if tag.startswith("F"):
            steer_node = f"Steer_{tag}"
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=steer_node, frame_from=out_scene.graph.base_frame, matrix=tf_pos)
            out_scene.graph.update(frame_to=spin_node, frame_from=steer_node, matrix=np.eye(4))
        else:
            spin_node = f"Spin_{tag}"
            out_scene.graph.update(frame_to=spin_node, frame_from=out_scene.graph.base_frame, matrix=tf_pos)

        for idx, pm in enumerate(wlist):
            pm.apply_translation(-wc)
            out_scene.add_geometry(pm, node_name=f"Wheel_{tag}_{idx}", parent_node_name=spin_node)

    out_glb.write_bytes(out_scene.export(file_type="glb"))

    # Tune VeilSide gloss-black hood, high GT wing, chrome deep-dish rims & dark glass
    g = GLTF2().load(str(out_glb))
    for mat in g.materials:
        mat.doubleSided = True
        nm = mat.name or ""
        pbr = mat.pbrMetallicRoughness
        if nm in ("carroceria.001", "MAZDA_FD3S_RX-7_R_Stinger_Prototype_bonnet_ref.001", "MAZDA_FD3S_RX-7_R_Stinger_Prototype_bonnet.001"):
            # Gloss Black VeilSide Hood & Rear Fortune GT Wing!
            if pbr:
                pbr.baseColorFactor = [0.025, 0.028, 0.035, 1.0]
                pbr.metallicFactor = 0.45
                pbr.roughnessFactor = 0.12
        elif nm == "material.001":
            # VeilSide Andrew Racing Chrome Deep-Dish Rims!
            if pbr:
                pbr.baseColorFactor = [0.88, 0.90, 0.94, 1.0]
                pbr.metallicFactor = 0.92
                pbr.roughnessFactor = 0.12
        elif nm == "glass.001":
            mat.alphaMode = "BLEND"
            if pbr:
                pbr.baseColorFactor = [0.03, 0.04, 0.06, 0.78]
                pbr.metallicFactor = 0.88
                pbr.roughnessFactor = 0.05
        elif nm == "lightglass.001":
            mat.emissiveFactor = [0.75, 0.18, 0.05]
    g.save_binary(str(out_glb))

    ext = (bmax - bmin).tolist()
    print(f"  -> mazda_rx7_veilside.glb: {out_glb.stat().st_size / 1e6:.2f} MB | size={[round(x, 2) for x in ext]} | wheels={list(wheels_meta.keys())}")
    return {"size": [round(float(x), 3) for x in ext], "wheels": wheels_meta}


# ==============================================================================
# 3. SEAN'S 2006 APR LANCER EVOLUTION IX GSR TOKYO DRIFT (RED/BLACK APR WIDEBODY)
# ==============================================================================
def make_apr_evo_livery_texture() -> Image.Image:
    """
    512x512 Sean Boswell's Tokyo Drift APR Lancer Evo IX Red & Black Widebody Livery:
      Top half: Crimson Red fenders + Gloss Black Carbon Hood, Roof & Trunk!
      Bottom half: Crimson Red body + Aggressive Black/Silver/White APR Tokyo Drift Side Tear Graphics!
    """
    w, h = 512, 512
    crimson = (212, 18, 28, 255)
    carbon = (18, 20, 25, 255)
    silver = (215, 222, 232, 255)

    im = Image.new("RGBA", (w, h), crimson)
    d = ImageDraw.Draw(im)

    # TOP HALF: Gloss Carbon Black center Hood / Roof / Trunk
    d.rectangle([128, 0, 384, 252], fill=carbon)
    d.line([(128, 0), (128, 252)], fill=silver, width=3)
    d.line([(384, 0), (384, 252)], fill=silver, width=3)

    # BOTTOM HALF: Sean's APR Tokyo Drift jagged black/silver diagonal side tear graphics
    d.polygon([(70, 488), (388, 365), (432, 392), (165, 495)], fill=carbon)
    d.polygon([(115, 452), (398, 344), (412, 358), (135, 466)], fill=silver)
    d.polygon([(195, 492), (425, 412), (448, 434), (235, 502)], fill=carbon)
    d.rectangle([40, 486, 472, 511], fill=carbon)
    return im


def make_evo9_front_texture() -> Image.Image:
    w, h = 512, 128
    im = Image.new("RGBA", (w, h), (16, 18, 22, 255))
    d = ImageDraw.Draw(im)
    # Smoked Evo IX Projector Headlights with Amber Inner Corner
    for side, (x0, x1) in enumerate([(10, 152), (w - 153, w - 11)]):
        d.polygon([(x0, 22), (x1, 30), (x1 - 8, h - 20), (x0 + 6, h - 26)], fill=(32, 36, 44, 255), outline=(140, 150, 168, 255), width=2)
        cx = (x0 + x1) // 2
        d.ellipse([cx - 22, 34, cx + 22, h - 32], fill=(230, 242, 255, 255), outline=(110, 130, 160, 255), width=3)
        amb_x = x0 + 18 if side == 0 else x1 - 34
        d.ellipse([amb_x, 42, amb_x + 18, h - 42], fill=(245, 145, 15, 255))

    # Split Evo IX Mesh Grille + Central Mitsubishi 3-Diamond Silver Emblem
    d.polygon([(164, 34), (242, 38), (236, h - 30), (170, h - 34)], fill=(10, 12, 15, 255), outline=(60, 65, 75, 255), width=2)
    d.polygon([(w - 243, 38), (w - 165, 34), (w - 171, h - 34), (w - 237, h - 30)], fill=(10, 12, 15, 255), outline=(60, 65, 75, 255), width=2)
    mx, my = w // 2, h // 2
    d.polygon([(mx, my - 22), (mx + 9, my - 6), (mx, my + 2), (mx - 9, my - 6)], fill=(235, 240, 246, 255))
    d.polygon([(mx - 2, my + 2), (mx - 18, my + 16), (mx - 8, my + 20), (mx - 1, my + 10)], fill=(235, 240, 246, 255))
    d.polygon([(mx + 2, my + 2), (mx + 18, my + 16), (mx + 8, my + 20), (mx + 1, my + 10)], fill=(235, 240, 246, 255))
    return im


def make_apr_intercooler_texture() -> Image.Image:
    w, h = 256, 80
    im = Image.new("RGBA", (w, h), (185, 194, 206, 255))
    d = ImageDraw.Draw(im)
    for yy in range(6, h - 6, 7):
        d.line([(6, yy), (w - 6, yy)], fill=(125, 134, 146, 255), width=2)
    d.rectangle([0, 0, w - 1, h - 1], outline=(30, 32, 38, 255), width=5)
    font = ImageFont.load_default()
    txt = Image.new("RGBA", (36, 14), (0, 0, 0, 0))
    ImageDraw.Draw(txt).text((4, 2), "APR", fill=(185, 16, 24, 255), font=font)
    im.alpha_composite(txt.resize((132, 50), Image.NEAREST), (62, 16))
    return im


def make_evo9_rear_texture() -> Image.Image:
    w, h = 512, 128
    im = Image.new("RGBA", (w, h), (22, 24, 28, 255))
    d = ImageDraw.Draw(im)
    # Smoked JDM Evo IX MR Taillights
    for x0, x1 in [(12, 148), (w - 149, w - 13)]:
        d.rounded_rectangle([x0, 16, x1, h - 18], radius=8, fill=(28, 30, 36, 255), outline=(95, 100, 112, 255), width=3)
        cx = (x0 + x1) // 2
        d.ellipse([cx - 32, 26, cx + 12, h - 28], fill=(225, 18, 28, 255))
        d.ellipse([cx + 14, 38, cx + 42, h - 38], fill=(242, 165, 25, 255))
    # Center JDM Tokyo License Plate
    d.rounded_rectangle([w // 2 - 58, 26, w // 2 + 58, h - 24], radius=5, fill=(242, 246, 242, 255), outline=(25, 30, 28, 255), width=3)
    font = ImageFont.load_default()
    txt = Image.new("RGBA", (56, 14), (0, 0, 0, 0))
    ImageDraw.Draw(txt).text((3, 2), "EVO IX", fill=(18, 72, 34, 255), font=font)
    im.alpha_composite(txt.resize((98, 36), Image.NEAREST), (w // 2 - 49, 44))
    return im


def make_pbr(mesh: trimesh.Trimesh, name: str, rgba, metal=0.25, rough=0.25) -> trimesh.Trimesh:
    m = mesh.copy()
    mat = trimesh.visual.material.PBRMaterial(
        name=name, baseColorFactor=[float(x) for x in rgba], metallicFactor=float(metal), roughnessFactor=float(rough)
    )
    m.visual = trimesh.visual.TextureVisuals(uv=np.zeros((len(m.vertices), 2)), material=mat)
    return m


def make_tex_quad(w: float, h: float, img: Image.Image, name: str) -> trimesh.Trimesh:
    hw, hh = w * 0.5, h * 0.5
    verts = np.array([[-hw, -hh, 0], [hw, -hh, 0], [hw, hh, 0], [-hw, hh, 0]], dtype=np.float64)
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int64)
    uv = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], dtype=np.float64)
    mat = trimesh.visual.material.PBRMaterial(name=name, baseColorTexture=img, metallicFactor=0.2, roughnessFactor=0.22)
    return trimesh.Trimesh(vertices=verts, faces=faces, visual=trimesh.visual.TextureVisuals(uv=uv, material=mat), process=False)


def build_evo9_apr_shell() -> trimesh.Trimesh:
    stations = [
        (-2.22, 0.25, 0.58, 0.88, 0.84, 0.91, 0.82),  # APR Wide Rear Bumper
        (-2.08, 0.24, 0.61, 0.94, 0.86, 0.92, 0.83),  # High Evo IX Trunk Deck
        (-1.62, 0.24, 0.62, 0.95, 0.88, 0.93, 0.84),  # Mid Trunk
        (-1.31, 0.24, 0.63, 0.96, 0.90, 0.94, 0.84),  # Rear Axle / C-Pillar Base
        (-0.82, 0.21, 0.64, 1.40, 0.89, 0.93, 0.70),  # Rear Roof Header (Vortex Generator line!)
        (-0.22, 0.20, 0.64, 1.42, 0.89, 0.93, 0.70),  # Center Roof
        ( 0.24, 0.20, 0.64, 1.39, 0.89, 0.93, 0.69),  # Front Windshield Header
        ( 0.68, 0.21, 0.63, 0.91, 0.89, 0.93, 0.82),  # Cowl / Hood Base
        ( 1.31, 0.23, 0.60, 0.85, 0.90, 0.94, 0.82),  # Front Axle / Wide APR Blister Fender!
        ( 2.04, 0.22, 0.54, 0.75, 0.86, 0.90, 0.78),  # Nose Cone
        ( 2.24, 0.20, 0.48, 0.69, 0.83, 0.86, 0.74),  # APR Front Splitter Edge
    ]
    rings = []
    for z, yb, yw, yt, wb, ww, wt in stations:
        arch_f = max(0.0, 1.0 - ((z - 1.31) / 0.44) ** 2)
        arch_r = max(0.0, 1.0 - ((z + 1.31) / 0.44) ** 2)
        yb_out = yb + 0.15 * max(arch_f, arch_r)
        ww_f = ww + 0.03 * max(arch_f, arch_r)
        rings.append([
            (0.0, yb, z),
            (wb * 0.94, yb_out, z),
            (ww_f, (yb_out + yw) * 0.5, z),
            (ww_f, yw, z),
            (wt + 0.03, yw + (yt - yw) * 0.34, z),
            (wt, yt - 0.015, z),
            (0.0, yt, z),
            (-wt, yt - 0.015, z),
            (-(wt + 0.03), yw + (yt - yw) * 0.34, z),
            (-ww_f, yw, z),
            (-ww_f, (yb_out + yw) * 0.5, z),
            (-wb * 0.94, yb_out, z),
        ])

    verts = [pt for r in rings for pt in r]
    n_ring, n_stat = 12, len(rings)
    faces = []
    for s in range(n_stat - 1):
        for i in range(n_ring):
            inext = (i + 1) % n_ring
            a, b, c, d = s * n_ring + i, s * n_ring + inext, (s + 1) * n_ring + inext, (s + 1) * n_ring + i
            faces.append([a, d, c])
            faces.append([a, c, b])

    rc = len(verts); verts.append((0.0, 0.58, stations[0][0]))
    for i in range(n_ring): faces.append([rc, i, (i + 1) % n_ring])
    fc = len(verts); verts.append((0.0, 0.48, stations[-1][0]))
    base = (n_stat - 1) * n_ring
    for i in range(n_ring): faces.append([fc, base + (i + 1) % n_ring, base + i])

    raw = trimesh.Trimesh(vertices=np.array(verts, dtype=np.float64), faces=np.array(faces, dtype=np.int64), process=True)
    raw.fix_normals()

    # Project APR Red/Black Tokyo Drift Livery UVs
    uverts = raw.vertices[raw.faces].reshape(-1, 3)
    ufaces = np.arange(len(uverts), dtype=np.int64).reshape(-1, 3)
    tri_v = uverts.reshape(-1, 3, 3)
    fn = np.cross(tri_v[:, 1] - tri_v[:, 0], tri_v[:, 2] - tri_v[:, 0])
    fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-12
    uv = np.zeros((len(uverts), 2), dtype=np.float64)
    is_top = np.abs(fn[:, 1]) >= 0.55
    for t in range(len(ufaces)):
        pts = tri_v[t]
        if is_top[t]:
            uv[t*3:t*3+3, 0] = np.clip((pts[:, 0] + 0.96) / 1.92, 0.01, 0.99)
            uv[t*3:t*3+3, 1] = np.clip(0.54 + ((pts[:, 2] + 2.26) / 4.52) * 0.42, 0.54, 0.96)
        else:
            uv[t*3:t*3+3, 0] = np.clip((pts[:, 2] + 2.26) / 4.52, 0.02, 0.98)
            uv[t*3:t*3+3, 1] = np.clip(0.04 + ((pts[:, 1] - 0.16) / 1.05) * 0.42, 0.03, 0.47)

    mat = trimesh.visual.material.PBRMaterial(
        name="Evo_BodyPaint",
        baseColorTexture=make_apr_evo_livery_texture(),
        baseColorFactor=[1.0, 1.0, 1.0, 1.0],
        metallicFactor=0.36,
        roughnessFactor=0.15,
    )
    out = trimesh.Trimesh(vertices=uverts, faces=ufaces, visual=trimesh.visual.TextureVisuals(uv=uv, material=mat), process=False)
    out.merge_vertices(merge_tex=True, merge_norm=False, digits_vertex=4, digits_uv=3)
    return out


def build_rays_volk_wheel(radius=0.33, width=0.255, is_left=True) -> list[trimesh.Trimesh]:
    """5-spoke Rays Volk GT-V Gloss-Black spokes with Polished Chrome Deep-Dish Lip!"""
    parts = []
    out_s = 1.0 if is_left else -1.0
    tire = trimesh.creation.cylinder(radius=radius, height=width, sections=32)
    tire.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    parts.append(make_pbr(tire, "Evo_Tire", [0.05, 0.05, 0.055, 1.0], 0.05, 0.82))

    lip = trimesh.creation.cylinder(radius=radius * 0.72, height=width * 1.03, sections=28)
    lip.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    parts.append(make_pbr(lip, "Evo_Chrome", [0.88, 0.90, 0.94, 1.0], 0.94, 0.10))

    well = trimesh.creation.cylinder(radius=radius * 0.63, height=width * 1.045, sections=28)
    well.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    parts.append(make_pbr(well, "Evo_Carbon", [0.05, 0.055, 0.065, 1.0], 0.35, 0.45))

    for k in range(5):
        ang = k * (2.0 * math.pi / 5.0)
        sp = trimesh.creation.box(extents=[0.032, radius * 0.62, 0.058])
        sp.apply_translation([0.0, radius * 0.30, 0.0])
        sp.apply_transform(trimesh.transformations.rotation_matrix(ang, [1, 0, 0]))
        sp.apply_translation([out_s * (width * 0.49), 0.0, 0.0])
        parts.append(make_pbr(sp, "Evo_Carbon", [0.07, 0.075, 0.09, 1.0], 0.55, 0.25))

    cap = trimesh.creation.cylinder(radius=radius * 0.14, height=0.048, sections=16)
    cap.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    cap.apply_translation([out_s * (width * 0.495), 0.0, 0.0])
    parts.append(make_pbr(cap, "Evo_Red", [0.75, 0.05, 0.08, 1.0], 0.5, 0.2))
    return parts


def build_evo9_apr(out_glb: Path) -> dict:
    print("Building mitsubishi_evo9_apr.glb (2006 APR Lancer Evolution IX GSR Tokyo Drift)...")
    scene = trimesh.Scene()
    scene.add_geometry(build_evo9_apr_shell(), node_name="Evo_Body")

    # Carbon Front Canards + Wide Splitter + Rear Carbon Diffuser + Side Skirts
    splitter = trimesh.creation.box(extents=[1.78, 0.045, 0.26])
    splitter.apply_translation([0.0, 0.175, 2.18])
    scene.add_geometry(make_pbr(splitter, "Evo_Carbon", [0.04, 0.045, 0.055, 1.0], 0.35, 0.32), node_name="APR_Splitter")

    diffuser = trimesh.creation.box(extents=[1.62, 0.15, 0.18])
    diffuser.apply_translation([0.0, 0.24, -2.18])
    scene.add_geometry(make_pbr(diffuser, "Evo_Carbon", [0.04, 0.045, 0.055, 1.0], 0.35, 0.35), node_name="APR_Diffuser")

    # Hood Vent Louver + Roof Vortex Generators
    hood_vent = trimesh.creation.box(extents=[0.66, 0.03, 0.42])
    hood_vent.apply_translation([0.0, 0.85, 1.48])
    scene.add_geometry(make_pbr(hood_vent, "Evo_Carbon", [0.03, 0.03, 0.035, 1.0], 0.25, 0.55), node_name="Hood_Vent")

    for vx in np.linspace(-0.52, 0.52, 7):
        fin = trimesh.creation.box(extents=[0.018, 0.038, 0.085])
        fin.apply_translation([float(vx), 1.415, -0.78])
        scene.add_geometry(make_pbr(fin, "Evo_Carbon", [0.04, 0.045, 0.055, 1.0], 0.3, 0.35), node_name=f"Vortex_{vx:.2f}")

    # High APR Carbon 3D GT Wing + Stanchions + Endplates!
    wing_blade = trimesh.creation.box(extents=[1.68, 0.032, 0.27])
    wing_blade.apply_transform(trimesh.transformations.rotation_matrix(0.11, [1, 0, 0]))
    wing_blade.apply_translation([0.0, 1.34, -2.06])
    scene.add_geometry(make_pbr(wing_blade, "Evo_Carbon", [0.04, 0.045, 0.055, 1.0], 0.45, 0.22), node_name="APR_Wing")

    for sx in (-0.52, 0.52):
        strut = trimesh.creation.box(extents=[0.025, 0.38, 0.14])
        strut.apply_transform(trimesh.transformations.rotation_matrix(-0.18, [1, 0, 0]))
        strut.apply_translation([sx, 1.14, -2.02])
        scene.add_geometry(make_pbr(strut, "Evo_Carbon", [0.06, 0.065, 0.075, 1.0], 0.6, 0.3), node_name=f"WingStrut_{sx}")

    for sx in (-0.845, 0.845):
        ep = trimesh.creation.box(extents=[0.018, 0.16, 0.31])
        ep.apply_translation([sx, 1.34, -2.06])
        scene.add_geometry(make_pbr(ep, "Evo_Red", [0.78, 0.04, 0.06, 1.0], 0.35, 0.22), node_name=f"WingEnd_{sx}")

    # Cabin Dark Tinted Windows + Mirrors + Angled Titanium Cannon Exhaust
    ws = trimesh.creation.box(extents=[1.36, 0.58, 0.025])
    ws.apply_transform(trimesh.transformations.rotation_matrix(-0.68, [1, 0, 0]))
    ws.apply_translation([0.0, 1.14, 0.46])
    scene.add_geometry(make_pbr(ws, "Evo_Glass", [0.03, 0.04, 0.06, 1.0], 0.88, 0.05), node_name="Windshield")

    rw = trimesh.creation.box(extents=[1.34, 0.56, 0.025])
    rw.apply_transform(trimesh.transformations.rotation_matrix(0.66, [1, 0, 0]))
    rw.apply_translation([0.0, 1.16, -1.06])
    scene.add_geometry(make_pbr(rw, "Evo_Glass", [0.03, 0.04, 0.06, 1.0], 0.88, 0.05), node_name="RearGlass")

    for sx in (-0.755, 0.755):
        sw = trimesh.creation.box(extents=[0.025, 0.42, 1.46])
        tilt = 0.22 if sx < 0 else -0.22
        sw.apply_transform(trimesh.transformations.rotation_matrix(tilt, [0, 0, 1]))
        sw.apply_translation([sx, 1.14, -0.30])
        scene.add_geometry(make_pbr(sw, "Evo_Glass", [0.03, 0.04, 0.06, 1.0], 0.88, 0.05), node_name=f"SideGlass_{sx}")

        mir = trimesh.creation.box(extents=[0.18, 0.09, 0.11])
        mir.apply_translation([sx * 1.21, 0.94, 0.44])
        scene.add_geometry(make_pbr(mir, "Evo_Carbon", [0.04, 0.045, 0.055, 1.0], 0.4, 0.25), node_name=f"Mirror_{sx}")

    ex = trimesh.creation.cylinder(radius=0.062, height=0.28, sections=20)
    ex.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [1, 0, 0]))
    ex.apply_transform(trimesh.transformations.rotation_matrix(-0.15, [0, 1, 0]))
    ex.apply_translation([0.52, 0.23, -2.23])
    scene.add_geometry(make_pbr(ex, "Evo_Chrome", [0.85, 0.88, 0.95, 1.0], 0.95, 0.1), node_name="Titanium_Exhaust")

    under = trimesh.creation.box(extents=[1.62, 0.08, 4.10])
    under.apply_translation([0.0, 0.21, 0.0])
    scene.add_geometry(make_pbr(under, "Evo_Carbon", [0.02, 0.02, 0.025, 1.0], 0.05, 0.9), node_name="Undertray")

    # Textured Front Headlights/Grille, APR Intercooler & Rear Taillights
    fq = make_tex_quad(1.62, 0.21, make_evo9_front_texture(), "Evo_FrontFascia")
    fq.apply_translation([0.0, 0.61, 2.245])
    scene.add_geometry(fq, node_name="Fascia_Front")

    ic = make_tex_quad(0.88, 0.21, make_apr_intercooler_texture(), "Evo_Intercooler")
    ic.apply_translation([0.0, 0.33, 2.248])
    scene.add_geometry(ic, node_name="APR_Intercooler")

    rq = make_tex_quad(1.62, 0.24, make_evo9_rear_texture(), "Evo_RearFascia")
    rq.apply_transform(trimesh.transformations.rotation_matrix(math.pi, [0, 1, 0]))
    rq.apply_translation([0.0, 0.72, -2.225])
    scene.add_geometry(rq, node_name="Fascia_Rear")

    # Rigged 4 Wheels
    r_w = 0.33
    w_coords = {
        "FL": [ 0.835, r_w,  1.31],
        "FR": [-0.835, r_w,  1.31],
        "RL": [ 0.845, r_w, -1.31],
        "RR": [-0.845, r_w, -1.31],
    }
    wheels_meta = {}
    for tag, wc in w_coords.items():
        wheels_meta[tag] = {"pos": [round(float(v), 4) for v in wc], "radius": r_w}
        tf_pos = np.eye(4); tf_pos[:3, 3] = wc
        if tag.startswith("F"):
            steer_node, spin_node = f"Steer_{tag}", f"Spin_{tag}"
            scene.graph.update(frame_to=steer_node, frame_from=scene.graph.base_frame, matrix=tf_pos)
            scene.graph.update(frame_to=spin_node, frame_from=steer_node, matrix=np.eye(4))
        else:
            spin_node = f"Spin_{tag}"
            scene.graph.update(frame_to=spin_node, frame_from=scene.graph.base_frame, matrix=tf_pos)

        for idx, pm in enumerate(build_rays_volk_wheel(radius=r_w, width=0.255, is_left=tag.endswith("L"))):
            scene.add_geometry(pm, node_name=f"Wheel_{tag}_{idx}", parent_node_name=spin_node)

    out_glb.write_bytes(scene.export(file_type="glb"))

    g = GLTF2().load(str(out_glb))
    for mat in g.materials:
        mat.doubleSided = True
        if mat.name in ("Evo_FrontFascia", "Evo_RearFascia"):
            mat.emissiveFactor = [0.22, 0.18, 0.18]
    g.save_binary(str(out_glb))

    print(f"  -> mitsubishi_evo9_apr.glb: {out_glb.stat().st_size / 1e6:.2f} MB | wheels={list(wheels_meta.keys())}")
    return {"size": [1.88, 1.44, 4.49], "wheels": wheels_meta}


def main():
    r34_src = Path("/tmp/inspect_jdm/PROJECT-R34-HEAD/public/models/r34.glb")
    rx7_src = Path("/tmp/inspect_jdm/Mazda-RX-7-Website-HEAD/public/auto5.glb")

    meta_path = MODELS_DIR / "cars_meta.json"
    cars_meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}

    cars_meta["r34"] = build_r34(r34_src, MODELS_DIR / "nissan_r34_brian.glb")
    cars_meta["evo9"] = build_evo9_apr(MODELS_DIR / "mitsubishi_evo9_apr.glb")
    cars_meta["rx7"] = build_rx7_veilside(rx7_src, MODELS_DIR / "mazda_rx7_veilside.glb")

    meta_path.write_text(json.dumps(cars_meta, indent=2))
    print("All 3 Tokyo Drift / Fast & Furious GLB cars built & rigged successfully!")


if __name__ == "__main__":
    main()
