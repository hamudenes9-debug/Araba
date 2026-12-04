#!/usr/bin/env python3
"""
Converts the repository's USDZ & GLTF assets into canonical, WebGL-ready GLB models
and extracts 3D ground + barrier collision data from Cougar_Circuit_Drift_Track.usdz.

All 4 cars are normalized to:
  - Real-world meters
  - +Z forward, +Y up, +X left
  - Horizontally centered (X=0, Z=0), tire bottoms resting at Y=0.0
  - Animatable hierarchy:
      CarBody
      Steer_FL -> Spin_FL
      Steer_FR -> Spin_FR
      Spin_RL
      Spin_RR
"""

import io
import json
import os
import struct
import tempfile
import zipfile
import numpy as np
from PIL import Image
from pxr import Usd, UsdGeom, UsdShade
import pygltflib

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "models")
os.makedirs(OUT_DIR, exist_ok=True)


def recompress_image(raw_bytes, ext, has_alpha=False, max_dim=512):
    """Ensure clean PNG/JPEG bytes and compact WebGL texture sizes for standalone HTML."""
    try:
        im = Image.open(io.BytesIO(raw_bytes))
        w, h = im.size
        if max(w, h) > max_dim:
            scale = max_dim / float(max(w, h))
            im = im.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.LANCZOS)
        buf = io.BytesIO()
        if has_alpha or (ext.lower().endswith(".png") and im.mode in ("RGBA", "LA", "P")):
            im = im.convert("RGBA")
            # Quantize RGBA to 256-color PNG to cut foliage PNG size by ~70% while keeping crisp alpha!
            im_q = im.quantize(colors=256, method=Image.FASTOCTREE)
            im_q.save(buf, format="PNG", optimize=True)
            return buf.getvalue(), "image/png"
        else:
            im = im.convert("RGB")
            im.save(buf, format="JPEG", quality=76, optimize=True)
            return buf.getvalue(), "image/jpeg"
    except Exception:
        mime = "image/png" if ext.lower().endswith(".png") else "image/jpeg"
        return raw_bytes, mime


class GLBBuilder:
    def __init__(self):
        self.gltf = pygltflib.GLTF2(
            asset=pygltflib.Asset(version="2.0", generator="ArabaDriftBuilder"),
            scenes=[pygltflib.Scene(nodes=[])],
            scene=0,
            nodes=[],
            meshes=[],
            materials=[],
            textures=[],
            images=[],
            samplers=[pygltflib.Sampler(
                magFilter=pygltflib.LINEAR,
                minFilter=pygltflib.LINEAR_MIPMAP_LINEAR,
                wrapS=pygltflib.REPEAT,
                wrapT=pygltflib.REPEAT,
            )],
            accessors=[],
            bufferViews=[],
            buffers=[],
        )
        self.blob = bytearray()
        self.tex_cache = {}

    def _align4(self):
        rem = len(self.blob) % 4
        if rem:
            self.blob.extend(b"\x00" * (4 - rem))

    def add_bytes(self, data: bytes, target=None) -> int:
        self._align4()
        offset = len(self.blob)
        self.blob.extend(data)
        bv_idx = len(self.gltf.bufferViews)
        self.gltf.bufferViews.append(pygltflib.BufferView(
            buffer=0,
            byteOffset=offset,
            byteLength=len(data),
            target=target,
        ))
        return bv_idx

    def add_texture_bytes(self, key: str, raw_bytes: bytes, ext: str, has_alpha=False) -> int:
        cache_key = (key, has_alpha)
        if cache_key in self.tex_cache:
            return self.tex_cache[cache_key]
        opt_bytes, mime = recompress_image(raw_bytes, ext, has_alpha=has_alpha)
        bv_idx = self.add_bytes(opt_bytes, target=None)
        img_idx = len(self.gltf.images)
        self.gltf.images.append(pygltflib.Image(bufferView=bv_idx, mimeType=mime))
        tex_idx = len(self.gltf.textures)
        self.gltf.textures.append(pygltflib.Texture(sampler=0, source=img_idx))
        self.tex_cache[cache_key] = tex_idx
        return tex_idx

    def add_material(self, name, base_color=(1, 1, 1, 1), base_tex=None, metallic=0.1, roughness=0.7,
                     emissive=(0, 0, 0), alpha_mode="OPAQUE", alpha_cutoff=None, double_sided=False) -> int:
        pbr = pygltflib.PbrMetallicRoughness(
            baseColorFactor=[float(x) for x in base_color],
            metallicFactor=float(np.clip(metallic, 0.0, 1.0)),
            roughnessFactor=float(np.clip(roughness, 0.04, 1.0)),
        )
        if base_tex is not None:
            pbr.baseColorTexture = pygltflib.TextureInfo(index=base_tex)
        mat = pygltflib.Material(
            name=name,
            pbrMetallicRoughness=pbr,
            emissiveFactor=[float(x) for x in emissive],
            alphaMode=alpha_mode,
            alphaCutoff=alpha_cutoff if alpha_mode == "MASK" else None,
            doubleSided=double_sided,
        )
        idx = len(self.gltf.materials)
        self.gltf.materials.append(mat)
        return idx

    def add_primitive(self, positions: np.ndarray, normals: np.ndarray, uvs: np.ndarray,
                      indices: np.ndarray, material_idx: int) -> pygltflib.Primitive:
        # Deduplicate identical (position, normal, uv) vertices to shrink GLB size dramatically
        cols = [np.round(positions, 4)]
        has_norm = normals is not None and len(normals) == len(positions)
        has_uv = uvs is not None and len(uvs) == len(positions)
        if has_norm:
            cols.append(np.round(normals, 3))
        if has_uv:
            cols.append(np.round(uvs, 4))
        packed = np.hstack(cols).astype(np.float32)
        packed_view = np.ascontiguousarray(packed).view(np.dtype((np.void, packed.dtype.itemsize * packed.shape[1])))
        _, unique_idx, inv_idx = np.unique(packed_view, return_index=True, return_inverse=True)
        unique_idx = unique_idx.ravel()
        inv_idx = inv_idx.ravel()
        positions = positions[unique_idx]
        if has_norm:
            normals = normals[unique_idx]
        if has_uv:
            uvs = uvs[unique_idx]
        indices = inv_idx[indices.reshape(-1)].astype(np.uint32)

        positions = np.ascontiguousarray(positions, dtype=np.float32)
        pos_bv = self.add_bytes(positions.tobytes(), target=pygltflib.ARRAY_BUFFER)
        pos_acc = len(self.gltf.accessors)
        self.gltf.accessors.append(pygltflib.Accessor(
            bufferView=pos_bv,
            byteOffset=0,
            componentType=pygltflib.FLOAT,
            count=len(positions),
            type=pygltflib.VEC3,
            min=positions.min(axis=0).tolist(),
            max=positions.max(axis=0).tolist(),
        ))

        attrs = pygltflib.Attributes(POSITION=pos_acc)

        if normals is not None and len(normals) == len(positions):
            normals = np.ascontiguousarray(normals, dtype=np.float32)
            n_len = np.linalg.norm(normals, axis=1, keepdims=True)
            normals = np.where(n_len > 1e-6, normals / np.maximum(n_len, 1e-6), np.array([0.0, 1.0, 0.0], dtype=np.float32))
            norm_bv = self.add_bytes(normals.astype(np.float32).tobytes(), target=pygltflib.ARRAY_BUFFER)
            norm_acc = len(self.gltf.accessors)
            self.gltf.accessors.append(pygltflib.Accessor(
                bufferView=norm_bv,
                byteOffset=0,
                componentType=pygltflib.FLOAT,
                count=len(normals),
                type=pygltflib.VEC3,
            ))
            attrs.NORMAL = norm_acc

        if uvs is not None and len(uvs) == len(positions):
            uvs = np.ascontiguousarray(uvs, dtype=np.float32)
            uv_bv = self.add_bytes(uvs.tobytes(), target=pygltflib.ARRAY_BUFFER)
            uv_acc = len(self.gltf.accessors)
            self.gltf.accessors.append(pygltflib.Accessor(
                bufferView=uv_bv,
                byteOffset=0,
                componentType=pygltflib.FLOAT,
                count=len(uvs),
                type=pygltflib.VEC2,
            ))
            attrs.TEXCOORD_0 = uv_acc

        indices = np.ascontiguousarray(indices.reshape(-1), dtype=np.uint32)
        idx_bv = self.add_bytes(indices.tobytes(), target=pygltflib.ELEMENT_ARRAY_BUFFER)
        idx_acc = len(self.gltf.accessors)
        self.gltf.accessors.append(pygltflib.Accessor(
            bufferView=idx_bv,
            byteOffset=0,
            componentType=pygltflib.UNSIGNED_INT,
            count=len(indices),
            type=pygltflib.SCALAR,
        ))

        return pygltflib.Primitive(attributes=attrs, indices=idx_acc, material=material_idx)

    def add_node(self, name, primitives=None, translation=None, children=None, root=True) -> int:
        mesh_idx = None
        if primitives:
            mesh_idx = len(self.gltf.meshes)
            self.gltf.meshes.append(pygltflib.Mesh(name=name, primitives=primitives))
        node_idx = len(self.gltf.nodes)
        node = pygltflib.Node(
            name=name,
            mesh=mesh_idx,
            translation=[float(x) for x in translation] if translation is not None else None,
            children=children or None,
        )
        self.gltf.nodes.append(node)
        if root:
            self.gltf.scenes[0].nodes.append(node_idx)
        return node_idx

    def save(self, out_path: str):
        self._align4()
        self.gltf.buffers = [pygltflib.Buffer(byteLength=len(self.blob))]
        self.gltf.set_binary_blob(bytes(self.blob))
        self.gltf.save_binary(out_path)


def extract_usd_materials(stage, zf: zipfile.ZipFile, builder: GLBBuilder, is_track=False):
    """Build glTF materials from UsdPreviewSurface materials inside a USDZ stage."""
    mat_map = {}
    zip_names = set(zf.namelist())

    for prim in stage.Traverse():
        if not prim.IsA(UsdShade.Material):
            continue
        mat_path = prim.GetPath().pathString
        mat_name = prim.GetName()
        base_color = [1.0, 1.0, 1.0, 1.0]
        metallic = 0.05 if is_track else 0.25
        roughness = 0.85 if is_track else 0.45
        emissive = [0.0, 0.0, 0.0]
        opacity_val = 1.0
        has_opacity_conn = False
        tex_file = None

        for child in prim.GetChildren():
            if not child.IsA(UsdShade.Shader):
                continue
            sh = UsdShade.Shader(child)
            sid = sh.GetIdAttr().Get()
            if sid == "UsdPreviewSurface":
                for inp in sh.GetInputs():
                    bname = inp.GetBaseName()
                    val = inp.Get()
                    src = inp.GetConnectedSource()
                    if bname == "diffuseColor" and val is not None and not src:
                        base_color[:3] = [float(val[0]), float(val[1]), float(val[2])]
                    elif bname == "metallic" and val is not None and not src:
                        metallic = float(val)
                    elif bname == "roughness" and val is not None and not src:
                        roughness = float(val)
                    elif bname == "emissiveColor" and val is not None and not src:
                        emissive = [float(val[0]), float(val[1]), float(val[2])]
                    elif bname == "opacity":
                        if src:
                            has_opacity_conn = True
                        elif val is not None:
                            opacity_val = float(val)
            elif sid == "UsdUVTexture":
                f_inp = sh.GetInput("file")
                if f_inp and f_inp.Get() is not None:
                    ap = f_inp.Get().path
                    # Prefer diffuse/baseColor texture
                    if tex_file is None or "basecolor" in ap.lower():
                        tex_file = ap

        tex_idx = None
        if tex_file and tex_file in zip_names:
            raw = zf.read(tex_file)
            tex_idx = builder.add_texture_bytes(tex_file, raw, tex_file, has_alpha=has_opacity_conn)

        alpha_mode = "OPAQUE"
        alpha_cutoff = None
        double_sided = False
        if has_opacity_conn:
            alpha_mode = "MASK"
            alpha_cutoff = 0.38
            double_sided = True
        elif opacity_val < 0.96:
            alpha_mode = "BLEND"
            base_color[3] = max(0.28, opacity_val)
            roughness = min(roughness, 0.15)
            double_sided = True

        # Give car body paint nicer gloss if car asset
        if not is_track and any(k in mat_name.lower() for k in ["body", "remap180"]):
            metallic = max(metallic, 0.35)
            roughness = min(roughness, 0.28)

        if is_track:
            double_sided = True

        m_idx = builder.add_material(
            name=mat_name,
            base_color=base_color,
            base_tex=tex_idx,
            metallic=metallic,
            roughness=roughness,
            emissive=emissive,
            alpha_mode=alpha_mode,
            alpha_cutoff=alpha_cutoff,
            double_sided=double_sided,
        )
        mat_map[mat_path] = m_idx

    default_mat = builder.add_material("DefaultMat", base_color=(0.8, 0.8, 0.8, 1.0))
    return mat_map, default_mat


def extract_usd_mesh_geometry(prim, xform_cache, extra_matrix=None):
    """Extract triangulated world-space positions, normals, and glTF-convention UVs from a UsdGeom.Mesh."""
    m = UsdGeom.Mesh(prim)
    pts = m.GetPointsAttr().Get()
    if not pts or len(pts) == 0:
        return None
    pts = np.array(pts, dtype=np.float64)
    counts = np.array(m.GetFaceVertexCountsAttr().Get(), dtype=np.int32)
    f_idxs = np.array(m.GetFaceVertexIndicesAttr().Get(), dtype=np.int32)
    if len(counts) == 0 or len(f_idxs) == 0:
        return None

    mat = np.array(xform_cache.GetLocalToWorldTransform(prim), dtype=np.float64)
    if extra_matrix is not None:
        mat = mat @ extra_matrix

    wpts = (np.hstack([pts, np.ones((len(pts), 1))]) @ mat)[:, :3]
    det = np.linalg.det(mat[:3, :3])
    flip_winding = det < 0

    # Normals
    raw_normals = m.GetNormalsAttr().Get()
    n_interp = m.GetNormalsInterpolation()
    rot_inv_t = np.linalg.inv(mat[:3, :3]).T if abs(det) > 1e-12 else np.eye(3)

    # UVs (st0)
    pv = UsdGeom.PrimvarsAPI(prim).GetPrimvar("st0")
    uv_data = None
    uv_interp = None
    uv_indices = None
    if pv and pv.IsDefined() and pv.Get() is not None:
        uv_data = np.array(pv.Get(), dtype=np.float32).copy()
        # Flip V from Sketchfab USDZ convention to glTF convention
        uv_data[:, 1] = 1.0 - uv_data[:, 1]
        uv_interp = pv.GetInterpolation()
        if pv.IsIndexed():
            uv_indices = np.array(pv.GetIndicesAttr().Get(), dtype=np.int32)

    # Check if simple vertex-indexed attributes
    can_share_verts = (
        (raw_normals is None or (n_interp == "vertex" and len(raw_normals) == len(pts)))
        and (uv_data is None or (uv_interp == "vertex" and uv_indices is None and len(uv_data) == len(pts)))
    )

    if can_share_verts:
        tris = []
        pos = 0
        for c in counts:
            for k in range(1, c - 1):
                i0, i1, i2 = f_idxs[pos], f_idxs[pos + k], f_idxs[pos + k + 1]
                tris.append([i0, i2, i1] if flip_winding else [i0, i1, i2])
            pos += c
        if not tris:
            return None
        tris = np.array(tris, dtype=np.uint32)

        if raw_normals is not None:
            wnorms = np.array(raw_normals, dtype=np.float64) @ rot_inv_t
        else:
            wnorms = compute_vertex_normals(wpts, tris)
        return wpts.astype(np.float32), wnorms.astype(np.float32), uv_data, tris
    else:
        # Unroll face-varying attributes cleanly
        out_pos = []
        out_uv = []
        out_norm = []
        has_fv_norm = raw_normals is not None and n_interp == "faceVarying"
        rn_arr = np.array(raw_normals, dtype=np.float64) @ rot_inv_t if raw_normals is not None else None

        pos = 0
        for c in counts:
            for k in range(1, c - 1):
                corners = [pos, pos + k + 1, pos + k] if flip_winding else [pos, pos + k, pos + k + 1]
                for ci in corners:
                    vi = f_idxs[ci]
                    out_pos.append(wpts[vi])
                    if uv_data is not None:
                        if uv_interp == "faceVarying":
                            ui = uv_indices[ci] if uv_indices is not None else ci
                            out_uv.append(uv_data[min(ui, len(uv_data) - 1)])
                        else:
                            ui = uv_indices[vi] if uv_indices is not None else vi
                            out_uv.append(uv_data[min(ui, len(uv_data) - 1)])
                    if rn_arr is not None:
                        ni = ci if has_fv_norm else vi
                        out_norm.append(rn_arr[min(ni, len(rn_arr) - 1)])
            pos += c

        if not out_pos:
            return None
        p_arr = np.array(out_pos, dtype=np.float32)
        tris = np.arange(len(p_arr), dtype=np.uint32).reshape(-1, 3)
        n_arr = np.array(out_norm, dtype=np.float32) if out_norm else compute_vertex_normals(p_arr, tris)
        u_arr = np.array(out_uv, dtype=np.float32) if out_uv else None
        return p_arr, n_arr, u_arr, tris


def compute_vertex_normals(verts: np.ndarray, tris: np.ndarray) -> np.ndarray:
    normals = np.zeros_like(verts, dtype=np.float64)
    v0 = verts[tris[:, 0]]
    v1 = verts[tris[:, 1]]
    v2 = verts[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    np.add.at(normals, tris[:, 0], fn)
    np.add.at(normals, tris[:, 1], fn)
    np.add.at(normals, tris[:, 2], fn)
    lens = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.where(lens > 1e-8, normals / np.maximum(lens, 1e-8), np.array([0.0, 1.0, 0.0]))
    return normals.astype(np.float32)


def subset_mesh_triangles(verts, norms, uvs, tris, tri_mask):
    """Extract a subset of triangles and compact vertex arrays."""
    sel_tris = tris[tri_mask]
    if len(sel_tris) == 0:
        return None
    used_v, new_indices = np.unique(sel_tris.reshape(-1), return_inverse=True)
    new_verts = verts[used_v]
    new_norms = norms[used_v] if norms is not None else None
    new_uvs = uvs[used_v] if uvs is not None else None
    return new_verts, new_norms, new_uvs, new_indices.astype(np.uint32).reshape(-1, 3)


def build_track():
    print("Building Cougar Circuit Drift Track (track.glb + track_physics.bin + track_meta.json)...")
    SCALE = 0.35
    scale_mat = np.diag([SCALE, SCALE, SCALE, 1.0])

    usdz_path = "Cougar_Circuit_Drift_Track.usdz"
    stage = Usd.Stage.Open(usdz_path)
    xc = UsdGeom.XformCache(Usd.TimeCode.Default())
    builder = GLBBuilder()

    with zipfile.ZipFile(usdz_path) as zf:
        mat_map, default_mat = extract_usd_materials(stage, zf, builder, is_track=True)

    prims_by_group = []
    ground_tris = []  # [x0,y0,z0, x1,y1,z1, x2,y2,z2, surf_type]
    wall_tris = []    # [x0,y0,z0, x1,y1,z1, x2,y2,z2, nx,ny,nz]
    road_sample_pts = []

    for prim in stage.Traverse():
        if not prim.IsA(UsdGeom.Mesh):
            continue
        res = extract_usd_mesh_geometry(prim, xc, extra_matrix=scale_mat)
        if res is None:
            continue
        verts, norms, uvs, tris = res
        mat_rel = UsdShade.MaterialBindingAPI(prim).GetDirectBinding().GetMaterial()
        m_idx = mat_map.get(mat_rel.GetPath().pathString, default_mat) if mat_rel else default_mat

        prims_by_group.append(builder.add_primitive(verts, norms, uvs, tris, m_idx))

        suffix = prim.GetName().split("_DFF_")[-1].lower()
        v0, v1, v2 = verts[tris[:, 0]], verts[tris[:, 1]], verts[tris[:, 2]]
        fn = np.cross(v1 - v0, v2 - v0)
        fn_len = np.linalg.norm(fn, axis=1, keepdims=True)
        valid = (fn_len[:, 0] > 1e-5)
        fn = fn / np.maximum(fn_len, 1e-8)

        # Ground classification
        surf_type = None
        if any(suffix.startswith(k) for k in ["roadmd_", "roadmdc_", "road05a_", "road05c_", "slab64", "slabtograss"]):
            surf_type = 0.0  # Asphalt / concrete
            if suffix.startswith("roadmd_") or suffix.startswith("roadmdc_") or suffix.startswith("road05a_"):
                centroids = (v0 + v1 + v2) / 3.0
                road_sample_pts.append(centroids[::max(1, len(centroids)//120)])
        elif suffix.startswith("kerb55"):
            surf_type = 1.0  # Kerb
        elif any(suffix.startswith(k) for k in ["roadmdgrav", "grass_grass88", "sand_grass88", "sand_grasstrs", "grasstrs0", "untitled2"]):
            surf_type = 2.0  # Offroad / gravel / grass

        if surf_type is not None:
            up_mask = valid & (np.abs(fn[:, 1]) > 0.45)
            if up_mask.any():
                st_col = np.full((up_mask.sum(), 1), surf_type, dtype=np.float32)
                gt = np.hstack([v0[up_mask], v1[up_mask], v2[up_mask], st_col])
                ground_tris.append(gt)

        # Wall / barrier classification
        is_wall_mesh = any(suffix.startswith(k) for k in [
            "spg_wall", "wall", "guardr", "guarda", "tire03a", "tires1",
            "fence55", "drcomplex", "containers", "ebsnack", "metalplate2", "cliff"
        ])
        if is_wall_mesh:
            w_mask = valid & (np.abs(fn[:, 1]) < 0.52)
            if w_mask.any():
                wt = np.hstack([v0[w_mask], v1[w_mask], v2[w_mask], fn[w_mask]])
                wall_tris.append(wt)

    builder.add_node("CougarCircuitTrack", primitives=prims_by_group, root=True)
    track_glb_path = os.path.join(OUT_DIR, "track.glb")
    builder.save(track_glb_path)

    gt_arr = np.vstack(ground_tris).astype(np.float32)
    wt_arr = np.vstack(wall_tris).astype(np.float32)
    r_pts = np.vstack(road_sample_pts).astype(np.float32)

    # Save compact binary physics file: [uint32 nGround, uint32 nWall, float32 ground[nGround*10], float32 wall[nWall*12]]
    phys_bin_path = os.path.join(OUT_DIR, "track_physics.bin")
    with open(phys_bin_path, "wb") as f:
        f.write(struct.pack("<II", len(gt_arr), len(wt_arr)))
        f.write(gt_arr.tobytes())
        f.write(wt_arr.tobytes())

    track_meta = {
        "groundTriCount": int(len(gt_arr)),
        "wallTriCount": int(len(wt_arr)),
        "boundsMin": gt_arr[:, [0, 1, 2]].min(axis=0).round(2).tolist(),
        "boundsMax": gt_arr[:, [0, 1, 2]].max(axis=0).round(2).tolist(),
        "spawn": {
            "x": 6.0,
            "y": 1.18,
            "z": -26.5,
            "heading": 1.5707963  # +X direction down the main Start/Finish straight
        },
        "presets": [
            {"name": "Başlangıç Düzlüğü (Ana Pist)", "x": 6.0, "y": 1.18, "z": -26.5, "heading": 1.5708},
            {"name": "Viraj Serisi (Drift Bölgesi)", "x": 260.0, "y": -1.20, "z": -26.5, "heading": 1.5708},
            {"name": "Touge Dağ Etabı (Üst Yol)", "x": 70.8, "y": 20.5, "z": -232.8, "heading": -0.582},
            {"name": "Paddock / Pit Alanı", "x": 20.0, "y": 1.45, "z": 2.0, "heading": 1.5708},
        ],
        "roadMinimapPoints": np.round(r_pts[:, [0, 2]], 1).tolist(),
        "respawnPoints": np.round(r_pts[::3], 2).tolist(),
    }
    with open(os.path.join(OUT_DIR, "track_meta.json"), "w") as f:
        json.dump(track_meta, f)

    print(f"  -> track.glb: {os.path.getsize(track_glb_path)/1e6:.2f} MB | groundTris={len(gt_arr)} | wallTris={len(wt_arr)}")


def assemble_car_glb(out_filename: str, builder: GLBBuilder, body_items, wheel_buckets):
    """
    Centers the car horizontally (X=0, Z=0), puts bottom of wheels at Y=0,
    and creates hierarchical nodes:
      CarRoot -> CarBody, Steer_FL->Spin_FL, Steer_FR->Spin_FR, Spin_RL, Spin_RR
    Returns metadata dict for cars_meta.json.
    """
    all_pts = [it[0] for it in body_items]
    for k in ["FL", "FR", "RL", "RR"]:
        all_pts.extend([it[0] for it in wheel_buckets[k]])
    stacked = np.vstack(all_pts)
    bmin = stacked.min(axis=0)
    bmax = stacked.max(axis=0)

    # Center X and Z, set lowest Y to 0.0
    offset = np.array([-(bmin[0] + bmax[0]) * 0.5, -bmin[1], -(bmin[2] + bmax[2]) * 0.5], dtype=np.float32)

    body_prims = []
    for verts, norms, uvs, tris, m_idx in body_items:
        body_prims.append(builder.add_primitive(verts + offset, norms, uvs, tris, m_idx))

    children_nodes = []
    body_node = builder.add_node("CarBody", primitives=body_prims, root=False)
    children_nodes.append(body_node)

    wheel_info = {}
    for k in ["FL", "FR", "RL", "RR"]:
        w_items = wheel_buckets[k]
        if not w_items:
            continue
        w_pts = np.vstack([it[0] + offset for it in w_items])
        wmin, wmax = w_pts.min(axis=0), w_pts.max(axis=0)
        pivot = ((wmin + wmax) * 0.5).tolist()
        radius = float((wmax[1] - wmin[1]) * 0.5)
        w_prims = []
        for verts, norms, uvs, tris, m_idx in w_items:
            local_v = (verts + offset) - np.array(pivot, dtype=np.float32)
            w_prims.append(builder.add_primitive(local_v, norms, uvs, tris, m_idx))

        if k in ("FL", "FR"):
            spin_node = builder.add_node(f"Spin_{k}", primitives=w_prims, root=False)
            steer_node = builder.add_node(f"Steer_{k}", translation=pivot, children=[spin_node], root=False)
            children_nodes.append(steer_node)
        else:
            spin_node = builder.add_node(f"Spin_{k}", primitives=w_prims, translation=pivot, root=False)
            children_nodes.append(spin_node)

        wheel_info[k] = {"pivot": [round(v, 4) for v in pivot], "radius": round(radius, 4)}

    builder.add_node("CarRoot", children=children_nodes, root=True)
    out_path = os.path.join(OUT_DIR, out_filename)
    builder.save(out_path)
    size = (bmax - bmin).tolist()
    print(f"  -> {out_filename}: {os.path.getsize(out_path)/1e6:.2f} MB | size={[round(s,2) for s in size]} | wheels={list(wheel_info.keys())}")
    return {
        "size": [round(s, 3) for s in size],
        "wheels": wheel_info,
    }


def build_usdz_car(usdz_path: str, out_filename: str, target_length: float, wheel_mat_keywords, wheel_node_keywords):
    print(f"Building {out_filename} from {usdz_path}...")
    stage = Usd.Stage.Open(usdz_path)
    xc = UsdGeom.XformCache(Usd.TimeCode.Default())
    bbox_cache = UsdGeom.BBoxCache(Usd.TimeCode.Default(), [UsdGeom.Tokens.default_])
    rb = bbox_cache.ComputeWorldBound(stage.GetPseudoRoot()).ComputeAlignedRange()
    raw_len = rb.GetSize()[2]
    s = target_length / raw_len

    # Rotate 180 deg around Y so -Z (front in USDZ) becomes +Z (canonical forward), +X becomes Left
    rot180_scale = np.array([
        [-s, 0.0, 0.0, 0.0],
        [0.0,  s, 0.0, 0.0],
        [0.0, 0.0, -s, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ], dtype=np.float64)

    builder = GLBBuilder()
    with zipfile.ZipFile(usdz_path) as zf:
        mat_map, default_mat = extract_usd_materials(stage, zf, builder, is_track=False)

    body_items = []
    wheel_buckets = {"FL": [], "FR": [], "RL": [], "RR": []}

    for prim in stage.Traverse():
        if not prim.IsA(UsdGeom.Mesh):
            continue
        res = extract_usd_mesh_geometry(prim, xc, extra_matrix=rot180_scale)
        if res is None:
            continue
        verts, norms, uvs, tris = res
        mat_rel = UsdShade.MaterialBindingAPI(prim).GetDirectBinding().GetMaterial()
        m_path = mat_rel.GetPath().pathString if mat_rel else ""
        m_name = m_path.split("/")[-1].lower()
        m_idx = mat_map.get(m_path, default_mat)
        p_path = prim.GetPath().pathString.lower()

        is_wheel_part = (
            any(k in m_name for k in wheel_mat_keywords)
            or any(k in p_path for k in wheel_node_keywords)
        )
        # Keep brake discs/rotors/calipers on body or spin rotors with wheel; exclude interior steering wheel!
        if "steer" in p_path or "steering" in m_name:
            is_wheel_part = False

        if is_wheel_part:
            # Split triangles into 4 quadrants: FL (x>0, z>0), FR (x<0, z>0), RL (x>0, z<0), RR (x<0, z<0)
            centroids = (verts[tris[:, 0]] + verts[tris[:, 1]] + verts[tris[:, 2]]) / 3.0
            quads = {
                "FL": (centroids[:, 0] >= 0) & (centroids[:, 2] >= 0),
                "FR": (centroids[:, 0] < 0) & (centroids[:, 2] >= 0),
                "RL": (centroids[:, 0] >= 0) & (centroids[:, 2] < 0),
                "RR": (centroids[:, 0] < 0) & (centroids[:, 2] < 0),
            }
            for qk, mask in quads.items():
                if mask.any():
                    sub = subset_mesh_triangles(verts, norms, uvs, tris, mask)
                    if sub:
                        wheel_buckets[qk].append((*sub, m_idx))
        else:
            body_items.append((verts, norms, uvs, tris, m_idx))

    return assemble_car_glb(out_filename, builder, body_items, wheel_buckets)


def build_bmw_car():
    print("Building bmw_m3_gt2.glb from 2009_bmw_m3_gt2_92_rahal_letterman_racing.zip...")
    import trimesh
    builder = GLBBuilder()
    body_items = []
    wheel_buckets = {"FL": [], "FR": [], "RL": [], "RR": []}

    with tempfile.TemporaryDirectory() as td:
        with zipfile.ZipFile("2009_bmw_m3_gt2_92_rahal_letterman_racing.zip") as zf:
            zf.extractall(td)
        with open(os.path.join(td, "scene.gltf")) as f:
            gltf_json = json.load(f)

        # Build materials directly from scene.gltf so all textures & factors are exact
        images_list = gltf_json.get("images", [])
        textures_list = gltf_json.get("textures", [])
        gltf_mat_to_builder = {}

        for mi, gm in enumerate(gltf_json.get("materials", [])):
            pbr = gm.get("pbrMetallicRoughness", {})
            bcf = pbr.get("baseColorFactor", [1.0, 1.0, 1.0, 1.0])
            met = pbr.get("metallicFactor", 0.3)
            rou = pbr.get("roughnessFactor", 0.4)
            em = gm.get("emissiveFactor", [0.0, 0.0, 0.0])
            amode = gm.get("alphaMode", "OPAQUE")
            acut = gm.get("alphaCutoff", 0.5)
            ds = gm.get("doubleSided", False)
            mname = gm.get("name", f"mat_{mi}")

            tex_idx = None
            bct = pbr.get("baseColorTexture")
            if bct is not None:
                ti = bct["index"]
                si = textures_list[ti]["source"]
                uri = images_list[si]["uri"]
                img_path = os.path.join(td, uri)
                if os.path.exists(img_path):
                    with open(img_path, "rb") as imf:
                        tex_idx = builder.add_texture_bytes(
                            f"bmw_{uri}", imf.read(), uri, has_alpha=(amode != "OPAQUE")
                        )
            if "window" in mname.lower() or "glass" in mname.lower():
                if amode == "OPAQUE" and "black" not in mname.lower():
                    amode = "BLEND"
                    bcf = [bcf[0], bcf[1], bcf[2], 0.42]

            gltf_mat_to_builder[mi] = builder.add_material(
                name=mname,
                base_color=bcf,
                base_tex=tex_idx,
                metallic=met,
                roughness=rou,
                emissive=em,
                alpha_mode=amode,
                alpha_cutoff=acut,
                double_sided=ds,
            )

        default_mat = builder.add_material("BMWDefault", base_color=(0.9, 0.9, 0.92, 1.0), metallic=0.4, roughness=0.25)

        scene = trimesh.load(os.path.join(td, "scene.gltf"))
        # Map trimesh geometry name -> gltf material index via primitive order
        geom_mat_lookup = {}
        for gmesh in gltf_json.get("meshes", []):
            gm_name = gmesh.get("name", "")
            for prim in gmesh.get("primitives", []):
                geom_mat_lookup[gm_name] = prim.get("material", 0)

        for node_name in scene.graph.nodes_geometry:
            mat4, gname = scene.graph[node_name]
            geom = scene.geometry[gname]
            verts = trimesh.transform_points(geom.vertices, mat4).astype(np.float32)
            tris = np.array(geom.faces, dtype=np.uint32)
            if np.linalg.det(mat4[:3, :3]) < 0:
                tris = tris[:, [0, 2, 1]]

            if geom.vertex_normals is not None and len(geom.vertex_normals) == len(verts):
                rot_inv_t = np.linalg.inv(mat4[:3, :3]).T
                norms = (geom.vertex_normals @ rot_inv_t).astype(np.float32)
            else:
                norms = compute_vertex_normals(verts, tris)

            uvs = None
            if hasattr(geom.visual, "uv") and geom.visual.uv is not None and len(geom.visual.uv) == len(verts):
                uvs = np.array(geom.visual.uv, dtype=np.float32).copy()
                # trimesh flips UV V to OpenGL bottom-left on load; convert back to glTF top-left!
                uvs[:, 1] = 1.0 - uvs[:, 1]

            # Match material by name
            matched_mi = None
            for k_gm, v_mi in geom_mat_lookup.items():
                if k_gm and (k_gm in gname or gname in k_gm or k_gm in node_name):
                    matched_mi = v_mi
                    break
            if matched_mi is None:
                # Fallback match by material name suffix in node_name
                for mi, gm in enumerate(gltf_json.get("materials", [])):
                    mn = gm.get("name", "")
                    if mn and f"_{mn}_" in node_name or node_name.endswith(f"_{mn}_0"):
                        matched_mi = mi
                        break

            m_idx = gltf_mat_to_builder.get(matched_mi, default_mat)

            lname = node_name.lower()
            if "wheel_wheel_tire" in lname:
                c = verts.mean(axis=0)
                if c[0] >= 0 and c[2] >= 0:
                    wheel_buckets["FL"].append((verts, norms, uvs, tris, m_idx))
                elif c[0] < 0 and c[2] >= 0:
                    wheel_buckets["FR"].append((verts, norms, uvs, tris, m_idx))
                elif c[0] >= 0 and c[2] < 0:
                    wheel_buckets["RL"].append((verts, norms, uvs, tris, m_idx))
                else:
                    wheel_buckets["RR"].append((verts, norms, uvs, tris, m_idx))
            else:
                body_items.append((verts, norms, uvs, tris, m_idx))

    return assemble_car_glb("bmw_m3_gt2.glb", builder, body_items, wheel_buckets)


if __name__ == "__main__":
    build_track()
    s15_meta = build_usdz_car(
        "Nissan_S15_Drift_FREE.usdz",
        "nissan_s15.glb",
        target_length=4.68,
        wheel_mat_keywords=["blitz03", "blitz_bolts", "blitz_cap", "tire2__spec", "tire__spec"],
        wheel_node_keywords=[],
    )
    s13_meta = build_usdz_car(
        "Nissan_240sx_FREE.usdz",
        "nissan_240sx.glb",
        target_length=4.62,
        wheel_mat_keywords=["tire3__spec", "advan__env", "vs_kf__env", "brakedisc__spec"],
        wheel_node_keywords=["/wheel/", "/wheel2/"],
    )
    bmw_meta = build_bmw_car()

    meta_path = os.path.join(OUT_DIR, "cars_meta_partial.json")
    with open(meta_path, "w") as f:
        json.dump({"s15": s15_meta, "240sx": s13_meta, "bmw": bmw_meta}, f, indent=2)
    print("Python USDZ/GLTF asset build complete!")
