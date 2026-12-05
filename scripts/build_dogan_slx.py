#!/usr/bin/env python3
"""
Procedural high-detail 3D model generator for:
  1993 Tofaş Doğan SLX Exclusive (public/models/tofas_dogan_slx.glb)
Includes lofted 3-box sedan bodywork, SLX Exclusive bumpers & side moldings,
high-res textured Doğan SLX headlights/grille, ribbed SLX taillights & garnish,
Turkish '16 SLX 93' license plates, tinted glass + interior + Pioneer rear banner,
and 6-spoke SLX / CMS40 deep-dish alloy wheels rigged with Steer_FL/FR & Spin_FL/FR/RL/RR.
"""
import io
import json
import math
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageDraw, ImageFont
from pygltflib import GLTF2

ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "public" / "models"


def make_front_fascia_texture() -> Image.Image:
    w, h = 512, 128
    im = Image.new("RGBA", (w, h), (18, 20, 24, 255))
    d = ImageDraw.Draw(im)

    # Outer dark frame
    d.rectangle([0, 0, w - 1, h - 1], fill=(20, 22, 27, 255))

    # Left & Right Amber Corner Blinkers
    for x0, x1 in [(6, 54), (w - 55, w - 7)]:
        d.rounded_rectangle([x0, 16, x1, h - 16], radius=6, fill=(235, 135, 12, 255), outline=(90, 45, 5, 255), width=2)
        for yy in range(22, h - 18, 8):
            d.line([(x0 + 4, yy), (x1 - 4, yy)], fill=(255, 185, 55, 255), width=2)

    # Rectangular Glass Doğan SLX Headlights
    for x0, x1 in [(58, 168), (w - 169, w - 59)]:
        d.rounded_rectangle([x0, 14, x1, h - 14], radius=6, fill=(215, 228, 242, 255), outline=(95, 105, 120, 255), width=3)
        # Dual reflector bowls
        mid = (x0 + x1) // 2
        d.ellipse([x0 + 8, 22, mid - 4, h - 22], fill=(242, 248, 255, 255), outline=(160, 175, 195, 255), width=2)
        d.ellipse([mid + 4, 22, x1 - 8, h - 22], fill=(238, 245, 255, 255), outline=(160, 175, 195, 255), width=2)
        # Fluted glass vertical lines
        for xx in range(x0 + 8, x1 - 6, 7):
            d.line([(xx, 17), (xx, h - 17)], fill=(180, 196, 215, 180), width=1)

    # Center Tofaş SLX Horizontal Slat Grille
    gx0, gx1 = 176, w - 177
    d.rounded_rectangle([gx0, 18, gx1, h - 18], radius=6, fill=(14, 16, 20, 255), outline=(165, 172, 182, 255), width=3)
    for yy in range(30, h - 24, 15):
        d.line([(gx0 + 6, yy), (gx1 - 6, yy)], fill=(52, 56, 64, 255), width=4)
    # Center Tofaş Red/Chrome Emblem
    cx, cy = w // 2, h // 2
    d.rounded_rectangle([cx - 18, cy - 18, cx + 18, cy + 18], radius=5, fill=(165, 22, 32, 255), outline=(220, 226, 235, 255), width=3)
    d.line([(cx - 9, cy - 8), (cx + 9, cy - 8)], fill=(245, 245, 245, 255), width=3)
    d.line([(cx, cy - 8), (cx, cy + 10)], fill=(245, 245, 245, 255), width=3)
    return im


def make_rear_fascia_texture() -> Image.Image:
    w, h = 512, 128
    im = Image.new("RGBA", (w, h), (22, 24, 28, 255))
    d = ImageDraw.Draw(im)

    # Left & Right Ribbed Doğan SLX Taillights
    for side, (x0, x1) in enumerate([(8, 176), (w - 177, w - 9)]):
        # Upper half: Smoked Amber blinker + White reverse
        mid_y = h // 2
        if side == 0:
            # Left lamp: outer blinker, inner reverse, full bottom red brake/tail
            d.rectangle([x0, 14, x0 + 95, mid_y], fill=(220, 115, 10, 255))
            d.rectangle([x0 + 96, 14, x1, mid_y], fill=(225, 232, 240, 255))
        else:
            d.rectangle([x0, 14, x1 - 96, mid_y], fill=(225, 232, 240, 255))
            d.rectangle([x1 - 95, 14, x1, mid_y], fill=(220, 115, 10, 255))
        # Lower half: Deep crimson brake/tail
        d.rectangle([x0, mid_y + 1, x1, h - 14], fill=(205, 18, 28, 255))
        # Signature 90s horizontal black ribs across entire taillight!
        for yy in range(16, h - 14, 10):
            d.line([(x0, yy), (x1, yy)], fill=(18, 18, 22, 255), width=2)
        d.rectangle([x0, 14, x1, h - 14], outline=(15, 15, 18, 255), width=3)

    # Center Black Ribbed Trunk Garnish between taillights
    cx0, cx1 = 178, w - 179
    d.rectangle([cx0, 18, cx1, h - 18], fill=(24, 26, 31, 255), outline=(45, 48, 55, 255), width=2)
    for yy in range(22, h - 20, 10):
        d.line([(cx0 + 2, yy), (cx1 - 2, yy)], fill=(14, 15, 18, 255), width=2)

    # Chrome text badges: TOFAŞ (left) & DOĞAN SLX (right)
    font = ImageFont.load_default()
    d.text((cx0 + 10, 28), "TOFAS", fill=(230, 235, 242, 255), font=font)
    d.text((cx1 - 68, 28), "DOGAN SLX", fill=(245, 210, 90, 255), font=font)
    # Center keyhole
    d.ellipse([w // 2 - 6, h // 2 + 6, w // 2 + 6, h // 2 + 18], fill=(185, 192, 202, 255), outline=(10, 10, 12, 255), width=2)
    return im


def make_pioneer_banner_texture() -> Image.Image:
    w, h = 256, 40
    im = Image.new("RGBA", (w, h), (10, 12, 16, 225))
    d = ImageDraw.Draw(im)
    font = ImageFont.load_default()
    txt_im = Image.new("RGBA", (66, 14), (0, 0, 0, 0))
    ImageDraw.Draw(txt_im).text((5, 2), "PIONEER", fill=(248, 250, 252, 255), font=font)
    im.alpha_composite(txt_im.resize((190, 30), Image.NEAREST), (33, 5))
    return im


def make_tr_plate_texture() -> Image.Image:
    w, h = 256, 64
    im = Image.new("RGBA", (w, h), (244, 246, 248, 255))
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, w - 1, h - 1], outline=(18, 20, 24, 255), width=4)
    # Blue TR strip
    d.rectangle([4, 4, 38, h - 5], fill=(0, 56, 168, 255))
    font = ImageFont.load_default()
    d.text((12, h - 22), "TR", fill=(255, 255, 255, 255), font=font)

    # Draw crisp bold blocky license characters "16 SLX 93"
    # Using scaled bitmap rendering for bold readable plate text
    txt_im = Image.new("RGBA", (88, 18), (0, 0, 0, 0))
    td = ImageDraw.Draw(txt_im)
    td.text((2, 3), "16 SLX 93", fill=(16, 18, 22, 255), font=font)
    txt_big = txt_im.resize((206, 48), Image.NEAREST)
    im.alpha_composite(txt_big, (44, 9))
    return im


def create_textured_quad(width: float, height: float, img: Image.Image, mat_name: str) -> trimesh.Trimesh:
    hw, hh = width * 0.5, height * 0.5
    verts = np.array([
        [-hw, -hh, 0.0],
        [ hw, -hh, 0.0],
        [ hw,  hh, 0.0],
        [-hw,  hh, 0.0],
    ], dtype=np.float64)
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int64)
    uv = np.array([
        [0.0, 0.0],
        [1.0, 0.0],
        [1.0, 1.0],
        [0.0, 1.0],
    ], dtype=np.float64)
    mat = trimesh.visual.material.PBRMaterial(
        name=mat_name,
        baseColorTexture=img,
        metallicFactor=0.15,
        roughnessFactor=0.25,
    )
    vis = trimesh.visual.TextureVisuals(uv=uv, material=mat)
    return trimesh.Trimesh(vertices=verts, faces=faces, visual=vis, process=False)


def make_pbr_mesh(mesh: trimesh.Trimesh, mat_name: str, rgba, metallic=0.2, roughness=0.3) -> trimesh.Trimesh:
    m = mesh.copy()
    mat = trimesh.visual.material.PBRMaterial(
        name=mat_name,
        baseColorFactor=[float(c) for c in rgba],
        metallicFactor=float(metallic),
        roughnessFactor=float(roughness),
    )
    uv = np.zeros((len(m.vertices), 2), dtype=np.float64)
    m.visual = trimesh.visual.TextureVisuals(uv=uv, material=mat)
    return m


def build_lofted_sedan_shell() -> trimesh.Trimesh:
    """
    Lofts the signature angular 3-box 1993 Tofaş Doğan SLX sedan body along Z (-2.12 to +2.10).
    Cross-section profile (12 points around perimeter at each Z station):
      bottom-center -> rocker-out -> lower-door -> beltline-crease -> window-sill -> roof-rail -> roof-center
    """
    # Stations: (z, y_bot, y_waist, y_top, w_bot, w_waist, w_top)
    stations = [
        (-2.12, 0.34, 0.56, 0.78, 0.72, 0.77, 0.72),  # Rear tail panel
        (-2.04, 0.28, 0.57, 0.84, 0.76, 0.81, 0.75),  # Trunk lip
        (-1.62, 0.27, 0.58, 0.86, 0.78, 0.83, 0.76),  # Mid trunk
        (-1.19, 0.27, 0.59, 0.88, 0.79, 0.84, 0.77),  # Rear axle / base of C-pillar
        (-1.14, 0.26, 0.60, 0.90, 0.79, 0.84, 0.76),  # C-pillar base transition
        (-0.78, 0.24, 0.61, 1.36, 0.79, 0.84, 0.66),  # Rear roof header (boxy 90s C-pillar!)
        (-0.25, 0.23, 0.61, 1.38, 0.79, 0.84, 0.66),  # B-pillar / center roof
        ( 0.20, 0.23, 0.61, 1.36, 0.79, 0.84, 0.65),  # Front roof header (top of windshield)
        ( 0.58, 0.24, 0.61, 0.88, 0.79, 0.84, 0.76),  # Base of windshield / cowl
        ( 1.30, 0.26, 0.58, 0.83, 0.78, 0.83, 0.75),  # Front axle / fender peak
        ( 1.96, 0.27, 0.54, 0.76, 0.75, 0.79, 0.72),  # Hood leading edge
        ( 2.08, 0.31, 0.52, 0.72, 0.72, 0.76, 0.70),  # Front nose panel
    ]

    ring_pts = []
    for z, yb, yw, yt, wb, ww, wt in stations:
        # Wheel well arch lift near z = +1.30 and z = -1.19
        arch_f = max(0.0, 1.0 - ((z - 1.30) / 0.42) ** 2)
        arch_r = max(0.0, 1.0 - ((z + 1.19) / 0.42) ** 2)
        yb_out = yb + 0.14 * max(arch_f, arch_r)
        ww_flare = ww + 0.025 * max(arch_f, arch_r)

        # 12 symmetric cross-section vertices (counter-clockwise looking from +Z)
        ring = [
            ( 0.0,          yb,              z),
            ( wb * 0.92,    yb_out,          z),
            ( ww_flare,     (yb_out + yw)*0.5, z),
            ( ww_flare,     yw,              z),  # Sharp Tofaş shoulder crease!
            ( wt + 0.03,    yw + (yt - yw)*0.32, z),
            ( wt,           yt - 0.015,      z),
            ( 0.0,          yt,              z),
            (-wt,           yt - 0.015,      z),
            (-(wt + 0.03),  yw + (yt - yw)*0.32, z),
            (-ww_flare,     yw,              z),
            (-ww_flare,     (yb_out + yw)*0.5, z),
            (-wb * 0.92,    yb_out,          z),
        ]
        ring_pts.append(ring)

    verts = []
    for r in ring_pts:
        verts.extend(r)
    n_ring = 12
    n_stat = len(ring_pts)

    faces = []
    for s in range(n_stat - 1):
        for i in range(n_ring):
            i_next = (i + 1) % n_ring
            a = s * n_ring + i
            b = s * n_ring + i_next
            c = (s + 1) * n_ring + i_next
            d = (s + 1) * n_ring + i
            faces.append([a, d, c])
            faces.append([a, c, b])

    # Cap rear (s=0) and front (s=n_stat-1)
    rear_c = len(verts)
    verts.append((0.0, 0.56, stations[0][0]))
    for i in range(n_ring):
        faces.append([rear_c, i, (i + 1) % n_ring])

    front_c = len(verts)
    verts.append((0.0, 0.52, stations[-1][0]))
    base = (n_stat - 1) * n_ring
    for i in range(n_ring):
        faces.append([front_c, base + (i + 1) % n_ring, base + i])

    m = trimesh.Trimesh(vertices=np.array(verts, dtype=np.float64), faces=np.array(faces, dtype=np.int64), process=True)
    m.fix_normals()
    return m


def build_cms40_wheel(radius=0.305, width=0.225, is_left=True) -> list[trimesh.Trimesh]:
    """Builds a 6-spoke SLX / CMS40 deep-dish wheel centered at (0,0,0) with X as axle."""
    parts = []
    # 1. Rubber Tire (Cylinder along X)
    tire = trimesh.creation.cylinder(radius=radius, height=width, sections=32)
    tire.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    parts.append(make_pbr_mesh(tire, "Dogan_Tire", [0.06, 0.06, 0.065, 1.0], metallic=0.05, roughness=0.82))

    # 2. Chrome Deep-Dish Outer Rim Lip
    out_sign = 1.0 if is_left else -1.0
    rim_barrel = trimesh.creation.cylinder(radius=radius * 0.68, height=width * 1.03, sections=28)
    rim_barrel.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    parts.append(make_pbr_mesh(rim_barrel, "Dogan_Chrome", [0.86, 0.88, 0.92, 1.0], metallic=0.92, roughness=0.12))

    # Recessed dark inner wheel well so spokes pop in 3D!
    inner_well = trimesh.creation.cylinder(radius=radius * 0.60, height=width * 1.045, sections=28)
    inner_well.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    parts.append(make_pbr_mesh(inner_well, "Dogan_DarkTrim", [0.08, 0.09, 0.11, 1.0], metallic=0.3, roughness=0.6))

    # 3. 6 Sculpted Silver SLX Alloy Spokes + Center Cap
    hub = trimesh.creation.cylinder(radius=radius * 0.21, height=0.04, sections=18)
    hub.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    hub.apply_translation([out_sign * (width * 0.49), 0, 0])
    parts.append(make_pbr_mesh(hub, "Dogan_Alloy", [0.76, 0.79, 0.83, 1.0], metallic=0.82, roughness=0.22))

    cap = trimesh.creation.cylinder(radius=radius * 0.11, height=0.046, sections=16)
    cap.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [0, 1, 0]))
    cap.apply_translation([out_sign * (width * 0.495), 0, 0])
    parts.append(make_pbr_mesh(cap, "Dogan_BadgeRed", [0.65, 0.06, 0.08, 1.0], metallic=0.4, roughness=0.25))

    for k in range(6):
        ang = k * (math.pi / 3.0)
        spoke = trimesh.creation.box(extents=[0.028, radius * 1.16, 0.044])
        spoke.apply_transform(trimesh.transformations.rotation_matrix(ang, [1, 0, 0]))
        spoke.apply_translation([out_sign * (width * 0.49), 0, 0])
        parts.append(make_pbr_mesh(spoke, "Dogan_Alloy", [0.78, 0.81, 0.85, 1.0], metallic=0.84, roughness=0.2))

    return parts


def main():
    print("Building 1993 Tofaş Doğan SLX Exclusive (tofas_dogan_slx.glb)...")
    scene = trimesh.Scene()

    # Iconic SLX Vişne Çürüğü / Bordo default body paint (customizable via Dogan_BodyPaint!)
    bordo_rgba = [0.42, 0.035, 0.065, 1.0]

    # 1. Main Sedan Body Shell
    body_shell = build_lofted_sedan_shell()
    scene.add_geometry(
        make_pbr_mesh(body_shell, "Dogan_BodyPaint", bordo_rgba, metallic=0.38, roughness=0.16),
        node_name="Body_Shell",
    )

    # 2. SLX Exclusive Color-Matched Bumpers + Black Impact Strips + Front Lip Spoiler
    front_bumper = trimesh.creation.box(extents=[1.62, 0.24, 0.22])
    front_bumper.apply_translation([0.0, 0.34, 2.09])
    scene.add_geometry(make_pbr_mesh(front_bumper, "Dogan_BodyPaint", bordo_rgba, 0.38, 0.16), node_name="Bumper_F")

    front_strip = trimesh.creation.box(extents=[1.65, 0.075, 0.24])
    front_strip.apply_translation([0.0, 0.43, 2.095])
    scene.add_geometry(make_pbr_mesh(front_strip, "Dogan_BlackPlastic", [0.05, 0.055, 0.065, 1.0], 0.08, 0.65), node_name="Strip_F")

    # Classic Turkish Tofaş Black Karlık (Front Lip Splitter) + Yellow SLX Fog Lights!
    karlik = trimesh.creation.box(extents=[1.60, 0.055, 0.18])
    karlik.apply_translation([0.0, 0.20, 2.12])
    scene.add_geometry(make_pbr_mesh(karlik, "Dogan_BlackPlastic", [0.04, 0.04, 0.05, 1.0], 0.1, 0.6), node_name="Karlik_F")

    for sx in (-0.52, 0.52):
        fog = trimesh.creation.box(extents=[0.19, 0.075, 0.04])
        fog.apply_translation([sx, 0.29, 2.205])
        scene.add_geometry(make_pbr_mesh(fog, "Dogan_YellowFog", [0.98, 0.76, 0.05, 1.0], 0.1, 0.12), node_name=f"Fog_{sx}")

    rear_bumper = trimesh.creation.box(extents=[1.62, 0.25, 0.22])
    rear_bumper.apply_translation([0.0, 0.35, -2.09])
    scene.add_geometry(make_pbr_mesh(rear_bumper, "Dogan_BodyPaint", bordo_rgba, 0.38, 0.16), node_name="Bumper_R")

    rear_strip = trimesh.creation.box(extents=[1.65, 0.075, 0.24])
    rear_strip.apply_translation([0.0, 0.44, -2.095])
    scene.add_geometry(make_pbr_mesh(rear_strip, "Dogan_BlackPlastic", [0.05, 0.055, 0.065, 1.0], 0.08, 0.65), node_name="Strip_R")

    # Black SLX Side Rub-Strips & Rocker Skirts
    for sx in (-0.842, 0.842):
        molding = trimesh.creation.box(extents=[0.025, 0.065, 1.68])
        molding.apply_translation([sx, 0.46, 0.05])
        scene.add_geometry(make_pbr_mesh(molding, "Dogan_BlackPlastic", [0.05, 0.055, 0.065, 1.0], 0.08, 0.65), node_name=f"SideStrip_{sx}")

        skirt = trimesh.creation.box(extents=[0.06, 0.07, 1.66])
        skirt.apply_translation([sx * 0.92, 0.22, 0.05])
        scene.add_geometry(make_pbr_mesh(skirt, "Dogan_BlackPlastic", [0.05, 0.055, 0.065, 1.0], 0.08, 0.65), node_name=f"Skirt_{sx}")

    # 3. Dark Tinted Cabin Windows + Black B-Pillars + Interior Seats
    # Windshield
    ws = trimesh.creation.box(extents=[1.30, 0.56, 0.025])
    ws.apply_transform(trimesh.transformations.rotation_matrix(-0.66, [1, 0, 0]))
    ws.apply_translation([0.0, 1.11, 0.40])
    scene.add_geometry(make_pbr_mesh(ws, "Dogan_Glass", [0.03, 0.045, 0.065, 1.0], 0.85, 0.06), node_name="Windshield")

    # Rear Window
    rw = trimesh.creation.box(extents=[1.30, 0.56, 0.025])
    rw.apply_transform(trimesh.transformations.rotation_matrix(0.64, [1, 0, 0]))
    rw.apply_translation([0.0, 1.11, -0.96])
    scene.add_geometry(make_pbr_mesh(rw, "Dogan_Glass", [0.03, 0.045, 0.065, 1.0], 0.85, 0.06), node_name="RearGlass")

    # Classic Turkish Tofaş 'PIONEER' Rear Window Top Banner
    pioneer_q = create_textured_quad(1.06, 0.11, make_pioneer_banner_texture(), "Dogan_Pioneer")
    pioneer_q.apply_transform(trimesh.transformations.rotation_matrix(math.pi, [0, 1, 0]))
    pioneer_q.apply_transform(trimesh.transformations.rotation_matrix(0.64, [1, 0, 0]))
    pioneer_q.apply_translation([0.0, 1.29, -0.825])
    scene.add_geometry(pioneer_q, node_name="Pioneer_Banner")

    # Interior Front Seats & Headrests + Dashboard Silhouette
    dash = trimesh.creation.box(extents=[1.34, 0.28, 0.34])
    dash.apply_translation([0.0, 0.78, 0.36])
    scene.add_geometry(make_pbr_mesh(dash, "Dogan_DarkTrim", [0.07, 0.075, 0.085, 1.0], 0.1, 0.8), node_name="Dashboard")
    for sx in (-0.34, 0.34):
        seat = trimesh.creation.box(extents=[0.42, 0.52, 0.14])
        seat.apply_transform(trimesh.transformations.rotation_matrix(0.22, [1, 0, 0]))
        seat.apply_translation([sx, 0.78, -0.10])
        scene.add_geometry(make_pbr_mesh(seat, "Dogan_DarkTrim", [0.11, 0.11, 0.13, 1.0], 0.05, 0.85), node_name=f"Seat_{sx}")
        hr = trimesh.creation.box(extents=[0.22, 0.15, 0.09])
        hr.apply_translation([sx, 1.11, -0.17])
        scene.add_geometry(make_pbr_mesh(hr, "Dogan_DarkTrim", [0.11, 0.11, 0.13, 1.0], 0.05, 0.85), node_name=f"Headrest_{sx}")

    # Side Windows + Black B-pillar
    for sx in (-0.715, 0.715):
        sw = trimesh.creation.box(extents=[0.025, 0.41, 1.38])
        tilt = 0.21 if sx < 0 else -0.21
        sw.apply_transform(trimesh.transformations.rotation_matrix(tilt, [0, 0, 1]))
        sw.apply_translation([sx, 1.10, -0.28])
        scene.add_geometry(make_pbr_mesh(sw, "Dogan_Glass", [0.03, 0.045, 0.065, 1.0], 0.85, 0.06), node_name=f"SideGlass_{sx}")

        bp = trimesh.creation.box(extents=[0.035, 0.44, 0.09])
        bp.apply_transform(trimesh.transformations.rotation_matrix(tilt, [0, 0, 1]))
        bp.apply_translation([sx * 1.005, 1.10, -0.24])
        scene.add_geometry(make_pbr_mesh(bp, "Dogan_BlackPlastic", [0.04, 0.04, 0.05, 1.0], 0.1, 0.5), node_name=f"BPillar_{sx}")

        # Classic SLX Side Mirrors
        mir = trimesh.creation.box(extents=[0.17, 0.10, 0.11])
        mir.apply_translation([sx * 1.20, 0.92, 0.36])
        scene.add_geometry(make_pbr_mesh(mir, "Dogan_BodyPaint", bordo_rgba, 0.38, 0.16), node_name=f"Mirror_{sx}")

    # Subtle Rear Trunk Lip + Chrome Exhaust Pipe + Roof Antenna
    trunk_lip = trimesh.creation.box(extents=[1.46, 0.035, 0.09])
    trunk_lip.apply_translation([0.0, 0.86, -2.02])
    scene.add_geometry(make_pbr_mesh(trunk_lip, "Dogan_BlackPlastic", [0.05, 0.055, 0.065, 1.0], 0.15, 0.5), node_name="TrunkLip")

    exhaust = trimesh.creation.cylinder(radius=0.048, height=0.26, sections=20)
    exhaust.apply_transform(trimesh.transformations.rotation_matrix(math.pi / 2, [1, 0, 0]))
    exhaust.apply_translation([-0.46, 0.21, -2.16])
    scene.add_geometry(make_pbr_mesh(exhaust, "Dogan_Chrome", [0.88, 0.90, 0.94, 1.0], 0.95, 0.1), node_name="Abarti_Egzoz")

    antenna = trimesh.creation.cylinder(radius=0.008, height=0.38, sections=10)
    antenna.apply_transform(trimesh.transformations.rotation_matrix(-0.35, [1, 0, 0]))
    antenna.apply_translation([0.0, 1.53, -0.55])
    scene.add_geometry(make_pbr_mesh(antenna, "Dogan_BlackPlastic", [0.05, 0.05, 0.06, 1.0], 0.2, 0.4), node_name="Antenna")

    # Dark Chassis Undertray (prevents light leaking underneath)
    undertray = trimesh.creation.box(extents=[1.44, 0.08, 3.88])
    undertray.apply_translation([0.0, 0.23, -0.02])
    scene.add_geometry(make_pbr_mesh(undertray, "Dogan_BlackPlastic", [0.03, 0.03, 0.035, 1.0], 0.05, 0.9), node_name="Undertray")

    # 4. High-Res Textured Front Headlights/Grille, Rear Ribbed SLX Taillights & '16 SLX 93' Plates!
    front_quad = create_textured_quad(1.48, 0.21, make_front_fascia_texture(), "Dogan_FrontFascia")
    front_quad.apply_translation([0.0, 0.62, 2.092])
    scene.add_geometry(front_quad, node_name="Fascia_Front")

    rear_quad = create_textured_quad(1.50, 0.22, make_rear_fascia_texture(), "Dogan_RearFascia")
    rear_quad.apply_transform(trimesh.transformations.rotation_matrix(math.pi, [0, 1, 0]))
    rear_quad.apply_translation([0.0, 0.66, -2.125])
    scene.add_geometry(rear_quad, node_name="Fascia_Rear")

    plate_img = make_tr_plate_texture()
    plate_f = create_textured_quad(0.48, 0.11, plate_img, "Dogan_PlateF")
    plate_f.apply_translation([0.0, 0.34, 2.218])
    scene.add_geometry(plate_f, node_name="Plate_Front")

    plate_r = create_textured_quad(0.48, 0.11, plate_img, "Dogan_PlateR")
    plate_r.apply_transform(trimesh.transformations.rotation_matrix(math.pi, [0, 1, 0]))
    plate_r.apply_translation([0.0, 0.36, -2.215])
    scene.add_geometry(plate_r, node_name="Plate_Rear")

    # 5. Rigged 6-Spoke SLX / CMS40 Wheels (Steer_FL, Steer_FR, Spin_FL, Spin_FR, Spin_RL, Spin_RR)
    wheel_Radius = 0.305
    wheel_coords = {
        "FL": [ 0.745, wheel_Radius,  1.30],
        "FR": [-0.745, wheel_Radius,  1.30],
        "RL": [ 0.755, wheel_Radius, -1.19],
        "RR": [-0.755, wheel_Radius, -1.19],
    }
    wheels_meta = {}
    for tag, wc in wheel_coords.items():
        is_left = tag.endswith("L")
        wheels_meta[tag] = {"pos": [round(float(v), 4) for v in wc], "radius": wheel_Radius}
        tf_pos = np.eye(4)
        tf_pos[:3, 3] = wc

        if tag.startswith("F"):
            steer_node = f"Steer_{tag}"
            spin_node = f"Spin_{tag}"
            scene.graph.update(frame_to=steer_node, frame_from=scene.graph.base_frame, matrix=tf_pos)
            scene.graph.update(frame_to=spin_node, frame_from=steer_node, matrix=np.eye(4))
        else:
            spin_node = f"Spin_{tag}"
            scene.graph.update(frame_to=spin_node, frame_from=scene.graph.base_frame, matrix=tf_pos)

        w_parts = build_cms40_wheel(radius=wheel_Radius, width=0.225, is_left=is_left)
        for idx, pm in enumerate(w_parts):
            scene.add_geometry(pm, node_name=f"Wheel_{tag}_{idx}", parent_node_name=spin_node)

    out_glb = MODELS_DIR / "tofas_dogan_slx.glb"
    out_glb.write_bytes(scene.export(file_type="glb"))

    # Add subtle emissive glow on front headlights & rear taillights
    g = GLTF2().load(str(out_glb))
    for mat in g.materials:
        mat.doubleSided = True
        if mat.name in ("Dogan_FrontFascia", "Dogan_RearFascia"):
            mat.emissiveFactor = [0.22, 0.18, 0.18]
        elif mat.name == "Dogan_YellowFog":
            mat.emissiveFactor = [0.65, 0.45, 0.02]
    g.save_binary(str(out_glb))

    meta_path = MODELS_DIR / "cars_meta.json"
    cars_meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    cars_meta["dogan_slx"] = {
        "size": [1.72, 1.38, 4.34],
        "wheels": wheels_meta,
    }
    meta_path.write_text(json.dumps(cars_meta, indent=2))
    print(f"  -> tofas_dogan_slx.glb: {out_glb.stat().st_size / 1e6:.2f} MB | wheels={list(wheels_meta.keys())}")


if __name__ == "__main__":
    main()
