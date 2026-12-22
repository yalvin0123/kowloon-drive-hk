"""Build real Hong Kong LandsD 3D buildings (Individualised + non_textured) per chunk.

Pipeline:
  1. Scan %USERPROFILE%\\Downloads\\LandsD_3D\\_extracted\\{Individualised,non_textured}\\<sheet>\\BUILDING\\
     (HARD BAN: strictly BUILDING/ only; skips any (TB) or non-BUILDING path).
  2. Parse each .gltf + .bin directly in Python + numpy (fast; handles uint8/16/32 indices,
     byteOffset/byteStride, node transform matrix -> HK80 E/N/Elev_HKPD).
  3. Transform anchors/vertices via coord_transform.hk80_to_blender(E, N, Elev_HKPD, hkpd_offset=0.35).
  4. Zero-Duplicate Replacement:
       - Stage 1: match 16-char stem B<15digits> (Individualised replaces non_textured).
       - Stage 2: 2D HK80 bbox overlap (IoU >= 0.25 or centroid containment) so
         Individualised cleanly replaces non_textured across overlapping tiles/borders.
       - Also deduplicate exact same-ID border duplicates within the same source.
  5. Assign chunks via config.assign_chunk(lat, lon) (mei_foo, west_kowloon, ...).
  6. Road Clearance & Grounding against public/assets/global/road_network.json:
       - >= 2.0 m horizontal setback from L1 ground roads.
       - >= 5.1 m vertical clearance under L2/L3 elevated decks (skip deck-piercing structures).
       - Extend 3.0 m downward foundation skirt for low-lying buildings (base_z < 12.0 m).
  7. Micro-prop stripping (connected islands with max_dim < 0.8 m or volume < 0.5 m³)
     and decimation (<= 800 tris standard, <= 5,000 tris hero landmarks height >= 120 m).
  8. Shared PBR Atlases (<= 6 materials/draw calls per chunk):
       - Individualised: 1-2 shared 2048x2048 sRGB atlases + subtle night emissive map.
       - non_textured: 4 shared facade PBR materials + 1 roof_concrete with world-space box UVs,
         discarding FME metallicFactor=0.5 & vertex colors.
  9. Merge into ONE mesh object per material (<= 6 objects/draw calls per chunk), export Draco GLB
     (JPEG textures, target <= 5.0 MB), and emit exact 1:1 collider JSON to
     assets/landsd/accepted_landsd_<chunk_id>.json.

Usage:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" --background --factory-startup --python blender/build_landsd_buildings.py -- mei_foo west_kowloon
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, field

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.geometry import convex_hull_2d

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from lib.config import (
    LANDSD_DIR,
    PUBLIC_GLOBAL,
    assign_chunk,
    chunk_dir,
)
from lib.coord_transform import hk80_to_blender, hk80_to_wgs84
from lib.landsd_atlas import pack_chunk_atlases, remap_uv_to_slot
from lib.materials import get_shared_materials
from lib.projection import export_glb, setup_metric_scene
from lib.terrain_field import TerrainCarver

DEFAULT_EXTRACTED_ROOT = os.path.expandvars(r"%USERPROFILE%\Downloads\LandsD_3D\_extracted")
HKPD_OFFSET_M = 0.35

# LOD & engineering budgets
MICRO_MAX_DIM_M = 0.8
MICRO_MIN_VOL_M3 = 0.5
STD_MAX_TRIS = 800
HERO_HEIGHT_M = 120.0
HERO_MAX_TRIS = 2500
MEGA_HERO_HEIGHT_M = 350.0  # ICC
MEGA_HERO_MAX_TRIS = 5000
L1_ROAD_SETBACK_M = 3.0
L2_VERTICAL_CLEARANCE_M = 5.1
L2_EDGE_PAD_M = 3.0
GROUND_SKIRT_TARGET_Z = 3.5
SKIRT_BASE_Z_THRESHOLD_M = 5.0
SKIRT_DEPTH_M = 3.0
# True-to-scale HK architectural UV tiles matched to materials.py window grids:
#   facade_glass: 16x20 bays -> ~2.6m x 3.8m per bay = (42, 76) m
#   facade_goldglass: 14x18 bays -> ~2.7m x 3.8m per bay = (38, 68) m
#   facade_housing: 12x16 bays -> ~2.7m x 3.0m = (32, 48) m
#   facade_tonglau: 8x10 bays -> ~3.0m x 3.2m = (24, 32) m
#   facade_industrial: 10x12 bays -> ~3.2m x 3.7m = (32, 44) m
UV_TILE_BY_MAT = {
    "facade_glass": (42.0, 76.0),
    "facade_goldglass": (38.0, 68.0),
    "facade_housing": (32.0, 48.0),
    "facade_tonglau": (24.0, 32.0),
    "facade_industrial": (32.0, 44.0),
}
UV_TILE_U = 32.0
UV_TILE_V = 48.0
UV_ROOF_SCALE = 0.05

# Component types in glTF 2.0
_COMP_DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
_TYPE_COUNT = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
}


@dataclass
class BuildingMeta:
    bid: str
    stem16: str
    source: str  # "Individualised" | "non_textured"
    sheet: str
    gltf_path: str
    e_anchor: float
    n_anchor: float
    elev_hkpd: float
    lat: float
    lon: float
    chunk_id: str
    bbox_hk80: tuple[float, float, float, float]  # (e_min, n_min, e_max, n_max)
    z0_hkpd: float
    z1_hkpd: float
    height_m: float
    footprint_area_m2: float
    tex_paths: list[str] = field(default_factory=list)


@dataclass
class ParsedPrimitive:
    positions: np.ndarray  # (N, 3) float32 in local HK80-aligned meters relative to anchor
    normals: np.ndarray | None  # (N, 3) float32
    uvs: np.ndarray | None  # (N, 2) float32
    indices: np.ndarray  # (M,) uint32
    tex_path: str | None


def _read_accessor(gltf: dict, bin_data: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    comp_dtype = _COMP_DTYPE[acc["componentType"]]
    n_comp = _TYPE_COUNT[acc["type"]]
    count = int(acc["count"])
    bv_offset = int(bv.get("byteOffset", 0))
    acc_offset = int(acc.get("byteOffset", 0))
    start = bv_offset + acc_offset
    item_size = np.dtype(comp_dtype).itemsize
    elem_bytes = item_size * n_comp
    stride = int(bv.get("byteStride", 0))

    if stride == 0 or stride == elem_bytes:
        arr = np.frombuffer(bin_data, dtype=comp_dtype, count=count * n_comp, offset=start)
        arr = arr.reshape((count, n_comp)) if n_comp > 1 else arr
        return np.array(arr, copy=True)

    # Strided interleaved view
    total_bytes = stride * (count - 1) + elem_bytes
    raw = np.frombuffer(bin_data, dtype=np.uint8, count=total_bytes, offset=start)
    out = np.empty((count, n_comp), dtype=comp_dtype)
    for i in range(count):
        off = i * stride
        out[i] = np.frombuffer(raw[off: off + elem_bytes].tobytes(), dtype=comp_dtype, count=n_comp)
    return out if n_comp > 1 else out.reshape((count,))


def _extract_root_transform(gltf: dict) -> tuple[float, float, float, np.ndarray]:
    """Extracts HK80 anchor (E, N, Elev_HKPD) and 3x3 local->HK80 linear matrix from root node.

    LandsD FME glTF root matrix (column-major):
      [1,0,0,0,  0,0,-1,0,  0,1,0,0,  E_HK80, Elev_HKPD, -N_HK80, 1]
    In glTF Y-up:
      X_gltf = lx + E_HK80  -> E = E_HK80 + lx
      Y_gltf = lz + Elev    -> Elev = Elev_HKPD + lz
      Z_gltf = -ly - N_HK80 -> N = -Z_gltf = N_HK80 + ly
    """
    scene_idx = gltf.get("scene", 0)
    scenes = gltf.get("scenes", [])
    nodes = gltf.get("nodes", [])
    if not nodes:
        return (0.0, 0.0, 0.0, np.eye(3, dtype=np.float32))
    root_idx = scenes[scene_idx]["nodes"][0] if scenes and scenes[scene_idx].get("nodes") else 0
    root = nodes[root_idx]
    m = root.get("matrix")
    if not m or len(m) != 16:
        return (0.0, 0.0, 0.0, np.eye(3, dtype=np.float32))

    # Column-major glTF matrix -> row-major 4x4
    mat = np.array(m, dtype=np.float64).reshape((4, 4)).T
    e_anc = float(mat[0, 3])
    elev_anc = float(mat[1, 3])
    n_anc = float(-mat[2, 3])

    # Linear part mapping local glTF vertex to HK80 (E, N, Elev):
    # row0 = X_gltf, row1 = -Z_gltf (North), row2 = Y_gltf (Elev)
    lin = np.vstack([mat[0, :3], -mat[2, :3], mat[1, :3]]).astype(np.float32)
    return (e_anc, n_anc, elev_anc, lin)


def _scan_building_meta(extracted_root: str) -> list[BuildingMeta]:
    """Fast header-only scan of all BUILDING/<id>/<id>.gltf files across extracted sheets."""
    metas: list[BuildingMeta] = []
    for source in ("Individualised", "non_textured"):
        src_dir = os.path.join(extracted_root, source)
        if not os.path.isdir(src_dir):
            continue
        for sheet in sorted(os.listdir(src_dir)):
            if "(TB)" in sheet.upper():
                continue
            bldg_root = os.path.join(src_dir, sheet, "BUILDING")
            if not os.path.isdir(bldg_root):
                continue
            for bid in os.listdir(bldg_root):
                bdir = os.path.join(bldg_root, bid)
                if not os.path.isdir(bdir):
                    continue
                gltf_path = os.path.join(bdir, f"{bid}.gltf")
                if not os.path.isfile(gltf_path):
                    continue
                try:
                    with open(gltf_path, "r", encoding="utf-8") as f:
                        g = json.load(f)
                except Exception as exc:
                    print(f"[WARN] Failed reading {gltf_path}: {exc}", flush=True)
                    continue

                e_anc, n_anc, elev_anc, lin = _extract_root_transform(g)
                # Compute world HK80 bbox from POSITION accessor min/max
                pmins = []
                pmaxs = []
                accessors = g.get("accessors", [])
                for mesh in g.get("meshes", []):
                    for prim in mesh.get("primitives", []):
                        pi = prim.get("attributes", {}).get("POSITION")
                        if pi is None:
                            continue
                        acc = accessors[pi]
                        if "min" in acc and "max" in acc:
                            lo = np.array(acc["min"], dtype=np.float32)
                            hi = np.array(acc["max"], dtype=np.float32)
                            corners = np.array(
                                [
                                    [lo[0], lo[1], lo[2]],
                                    [hi[0], lo[1], lo[2]],
                                    [lo[0], hi[1], lo[2]],
                                    [hi[0], hi[1], lo[2]],
                                    [lo[0], lo[1], hi[2]],
                                    [hi[0], lo[1], hi[2]],
                                    [lo[0], hi[1], hi[2]],
                                    [hi[0], hi[1], hi[2]],
                                ],
                                dtype=np.float32,
                            )
                            hk = corners @ lin.T
                            pmins.append(hk.min(axis=0))
                            pmaxs.append(hk.max(axis=0))

                if not pmins:
                    continue
                mn = np.min(np.vstack(pmins), axis=0)
                mx = np.max(np.vstack(pmaxs), axis=0)

                e_min = float(e_anc + mn[0])
                n_min = float(n_anc + mn[1])
                z0_h = float(elev_anc + mn[2])
                e_max = float(e_anc + mx[0])
                n_max = float(n_anc + mx[1])
                z1_h = float(elev_anc + mx[2])

                e_mid = 0.5 * (e_min + e_max)
                n_mid = 0.5 * (n_min + n_max)
                lat, lon = hk80_to_wgs84(e_mid, n_mid, z0_h)
                chunk_id = assign_chunk(lat, lon)
                dx = max(0.0, e_max - e_min)
                dy = max(0.0, n_max - n_min)
                h = max(0.0, z1_h - z0_h)

                tex_paths: list[str] = []
                if source == "Individualised":
                    for img in g.get("images", []):
                        uri = img.get("uri", "")
                        if uri and not uri.startswith("data:"):
                            tp = os.path.join(bdir, uri)
                            if os.path.isfile(tp):
                                tex_paths.append(tp)

                metas.append(
                    BuildingMeta(
                        bid=bid,
                        stem16=bid[:16],
                        source=source,
                        sheet=sheet,
                        gltf_path=gltf_path,
                        e_anchor=e_anc,
                        n_anchor=n_anc,
                        elev_hkpd=elev_anc,
                        lat=lat,
                        lon=lon,
                        chunk_id=chunk_id,
                        bbox_hk80=(e_min, n_min, e_max, n_max),
                        z0_hkpd=z0_h,
                        z1_hkpd=z1_h,
                        height_m=h,
                        footprint_area_m2=dx * dy,
                        tex_paths=tex_paths,
                    )
                )
    return metas


def _bbox_area(b: tuple[float, float, float, float]) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def _bbox_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    iw = max(0.0, ix1 - ix0)
    ih = max(0.0, iy1 - iy0)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    union = _bbox_area(a) + _bbox_area(b) - inter
    return inter / max(1e-6, union)


def _centroid_inside(inner: tuple[float, float, float, float], outer: tuple[float, float, float, float]) -> bool:
    cx = 0.5 * (inner[0] + inner[2])
    cy = 0.5 * (inner[1] + inner[3])
    return outer[0] <= cx <= outer[2] and outer[1] <= cy <= outer[3]


def deduplicate_buildings(metas: list[BuildingMeta]) -> tuple[list[BuildingMeta], dict]:
    """Two-stage zero-duplicate replacement: Individualised cleanly replaces non_textured."""
    ind_raw = [m for m in metas if m.source == "Individualised"]
    nt_raw = [m for m in metas if m.source == "non_textured"]

    # Deduplicate exact same building ID appearing across adjacent overlapping sheet borders
    ind_by_id: dict[str, BuildingMeta] = {}
    dup_ind_id = 0
    for m in ind_raw:
        if m.bid in ind_by_id:
            dup_ind_id += 1
            if len(m.tex_paths) > len(ind_by_id[m.bid].tex_paths):
                ind_by_id[m.bid] = m
        else:
            ind_by_id[m.bid] = m
    ind_kept = list(ind_by_id.values())

    nt_by_id: dict[str, BuildingMeta] = {}
    dup_nt_id = 0
    for m in nt_raw:
        if m.bid in nt_by_id:
            dup_nt_id += 1
        else:
            nt_by_id[m.bid] = m
    nt_unique = list(nt_by_id.values())

    # Stage 1: Exact 16-char stem match (B<15digits>)
    ind_stems = {m.stem16 for m in ind_kept}
    stage1_dropped = 0
    nt_after_s1: list[BuildingMeta] = []
    for m in nt_unique:
        if m.stem16 in ind_stems:
            stage1_dropped += 1
        else:
            nt_after_s1.append(m)

    # Spatial grid index over Individualised HK80 bboxes (64m cells)
    cell = 64.0
    ind_grid: dict[tuple[int, int], list[int]] = defaultdict(list)
    for idx, m in enumerate(ind_kept):
        b = m.bbox_hk80
        c0x, c1x = int(math.floor(b[0] / cell)), int(math.floor(b[2] / cell))
        c0y, c1y = int(math.floor(b[1] / cell)), int(math.floor(b[3] / cell))
        for cx in range(c0x, c1x + 1):
            for cy in range(c0y, c1y + 1):
                ind_grid[(cx, cy)].append(idx)

    # Stage 2: 2D HK80 bbox overlap (IoU >= 0.25 or centroid containment) across borders
    stage2_dropped = 0
    stage2_z_saved = 0
    nt_kept: list[BuildingMeta] = []
    for m in nt_after_s1:
        b = m.bbox_hk80
        c0x, c1x = int(math.floor(b[0] / cell)), int(math.floor(b[2] / cell))
        c0y, c1y = int(math.floor(b[1] / cell)), int(math.floor(b[3] / cell))
        seen_idx = set()
        replaced = False
        for cx in range(c0x, c1x + 1):
            for cy in range(c0y, c1y + 1):
                for i_idx in ind_grid.get((cx, cy), ()):
                    if i_idx in seen_idx:
                        continue
                    seen_idx.add(i_idx)
                    ib = ind_kept[i_idx].bbox_hk80
                    if b[2] < ib[0] or ib[2] < b[0] or b[3] < ib[1] or ib[3] < b[1]:
                        continue
                    iou = _bbox_iou(b, ib)
                    if iou >= 0.25 or _centroid_inside(b, ib) or _centroid_inside(ib, b):
                        # Protect stacked podium-to-tower pairs (e.g. non-overlapping Z)
                        im = ind_kept[i_idx]
                        z_overlap = min(m.z1_hkpd, im.z1_hkpd) - max(m.z0_hkpd, im.z0_hkpd)
                        if z_overlap > -1.0:
                            replaced = True
                            break
                        stage2_z_saved += 1
                if replaced:
                    break
            if replaced:
                break
        if replaced:
            stage2_dropped += 1
        else:
            nt_kept.append(m)

    stats = {
        "ind_raw": len(ind_raw),
        "ind_dup_id": dup_ind_id,
        "ind_kept": len(ind_kept),
        "nt_raw": len(nt_raw),
        "nt_dup_id": dup_nt_id,
        "stage1_stem_replaced": stage1_dropped,
        "stage2_bbox_replaced": stage2_dropped,
        "stage2_stacked_preserved": stage2_z_saved,
        "nt_kept": len(nt_kept),
    }
    return ind_kept + nt_kept, stats


def _parse_gltf_building(meta: BuildingMeta) -> list[ParsedPrimitive]:
    """Reads glTF + .bin directly in Python + numpy into Blender-space delta-relative arrays."""
    with open(meta.gltf_path, "r", encoding="utf-8") as f:
        g = json.load(f)
    bdir = os.path.dirname(meta.gltf_path)
    buf_uri = g["buffers"][0]["uri"]
    bin_path = os.path.join(bdir, buf_uri)
    with open(bin_path, "rb") as bf:
        bin_data = bf.read()

    e_anc, n_anc, elev_anc, lin = _extract_root_transform(g)
    # Transform building anchor once via exact EPSG:1825 HK80 -> WGS84 -> Blender metric
    anc_bx, anc_by, anc_bz = hk80_to_blender(e_anc, n_anc, elev_anc, hkpd_offset=HKPD_OFFSET_M)
    anc_b = np.array([anc_bx, anc_by, anc_bz], dtype=np.float32)

    images = g.get("images", [])
    textures = g.get("textures", [])
    materials = g.get("materials", [])

    prims: list[ParsedPrimitive] = []
    for mesh in g.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mode = prim.get("mode", 4)
            if mode != 4:
                continue
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs:
                continue
            local_pos = _read_accessor(g, bin_data, attrs["POSITION"]).astype(np.float32, copy=False)
            # Local glTF -> HK80 delta (E, N, Elev) -> Blender Z-up (+X East, +Y North, +Z Elev)
            pos_b = (local_pos @ lin.T) + anc_b

            normals = None
            if "NORMAL" in attrs:
                local_n = _read_accessor(g, bin_data, attrs["NORMAL"]).astype(np.float32, copy=False)
                normals = local_n @ lin.T

            uvs = None
            if "TEXCOORD_0" in attrs:
                uvs = _read_accessor(g, bin_data, attrs["TEXCOORD_0"]).astype(np.float32, copy=False)

            idx_i = prim.get("indices")
            if idx_i is not None:
                indices = _read_accessor(g, bin_data, idx_i).astype(np.uint32, copy=False).ravel()
            else:
                indices = np.arange(len(pos_b), dtype=np.uint32)

            tex_path = None
            if meta.source == "Individualised" and "material" in prim:
                mat_def = materials[prim["material"]]
                pbr = mat_def.get("pbrMetallicRoughness", {})
                bct = pbr.get("baseColorTexture")
                if bct is not None and "index" in bct:
                    tex_idx = int(bct["index"])
                    if 0 <= tex_idx < len(textures):
                        src_idx = textures[tex_idx].get("source")
                        if src_idx is not None and 0 <= int(src_idx) < len(images):
                            uri = images[int(src_idx)].get("uri", "")
                            if uri and not uri.startswith("data:"):
                                cand = os.path.join(bdir, uri)
                                if os.path.isfile(cand):
                                    tex_path = cand

            prims.append(ParsedPrimitive(pos_b, normals, uvs, indices, tex_path))
    return prims


def _strip_micro_prop_triangles(
    positions: np.ndarray,
    uvs: np.ndarray | None,
    indices: np.ndarray,
) -> tuple[np.ndarray, np.ndarray | None, np.ndarray, int]:
    """Removes disconnected micro-prop islands (max_dim < 0.8 m or bbox volume < 0.5 m³).

    Welds vertex positions on a 5 mm grid purely for connectivity testing so split-normal
    glTF triangles don't get falsely fragmented.
    """
    n_tris = len(indices) // 3
    if n_tris <= 0:
        return positions, uvs, indices, 0
    tris = indices[: n_tris * 3].reshape((n_tris, 3))

    # Quantize vertex positions to 5 mm grid to find welded connected components
    q = np.round(positions * 200.0).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    wt = inv[tris]  # (n_tris, 3)

    n_w = int(inv.max()) + 1
    parent = list(range(n_w))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for a, b, c in wt.tolist():
        union(a, b)
        union(b, c)

    roots = np.array([find(int(a)) for a in wt[:, 0]], dtype=np.int32)
    tri_pos = positions[tris]  # (n_tris, 3, 3)
    tri_min = tri_pos.min(axis=1)
    tri_max = tri_pos.max(axis=1)

    comp_min: dict[int, list[float]] = {}
    comp_max: dict[int, list[float]] = {}
    for i, r in enumerate(roots.tolist()):
        mn = tri_min[i]
        mx = tri_max[i]
        if r not in comp_min:
            comp_min[r] = [float(mn[0]), float(mn[1]), float(mn[2])]
            comp_max[r] = [float(mx[0]), float(mx[1]), float(mx[2])]
        else:
            cmn = comp_min[r]
            cmx = comp_max[r]
            if mn[0] < cmn[0]: cmn[0] = float(mn[0])
            if mn[1] < cmn[1]: cmn[1] = float(mn[1])
            if mn[2] < cmn[2]: cmn[2] = float(mn[2])
            if mx[0] > cmx[0]: cmx[0] = float(mx[0])
            if mx[1] > cmx[1]: cmx[1] = float(mx[1])
            if mx[2] > cmx[2]: cmx[2] = float(mx[2])

    keep_comp: dict[int, bool] = {}
    for r in comp_min:
        cmn = comp_min[r]
        cmx = comp_max[r]
        dx = cmx[0] - cmn[0]
        dy = cmx[1] - cmn[1]
        dz = cmx[2] - cmn[2]
        max_dim = max(dx, dy, dz)
        vol = dx * dy * dz
        keep_comp[r] = not (max_dim < MICRO_MAX_DIM_M or vol < MICRO_MIN_VOL_M3)

    # Always keep the largest component if all would be dropped (safety for tiny kiosks)
    if not any(keep_comp.values()):
        return positions, uvs, indices, 0

    mask = np.array([keep_comp[int(r)] for r in roots], dtype=bool)
    removed = int(n_tris - int(mask.sum()))
    if removed == 0:
        return positions, uvs, indices, 0
    return positions, uvs, tris[mask].ravel().astype(np.uint32), removed


def _point_in_ring(x: float, y: float, ring: list[tuple[float, float]]) -> bool:
    """Ray-casting point-in-polygon test in 2D."""
    n = len(ring)
    if n < 3:
        return False
    inside = False
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / ((y2 - y1) + 1e-12) + x1):
            inside = not inside
    return inside


def _scale_ring(
    ring: list[tuple[float, float]],
    scale: float,
    dx: float = 0.0,
    dy: float = 0.0,
) -> list[tuple[float, float]]:
    """Scales a 2D ring about its centroid and applies an optional XY translation."""
    if not ring:
        return []
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    return [(cx + (p[0] - cx) * scale + dx, cy + (p[1] - cy) * scale + dy) for p in ring]


def _build_road_clearance_grid(net: dict) -> tuple[dict, dict]:
    """Spatial grids for L1 ground road setback (>= 2.0 m) and L2/L3 elevated deck clearance."""
    cell = 64.0
    l1_grid: dict[tuple[int, int], list] = defaultdict(list)
    l2_grid: dict[tuple[int, int], list] = defaultdict(list)

    for seg in net.get("segments", []):
        layer = int(seg.get("layer", 1))
        if layer == 0 or seg.get("tunnel"):
            continue
        pts = seg.get("pts", [])
        if len(pts) < 2:
            continue
        hw_base = float(seg.get("width", 7.0)) * 0.5
        is_elev = layer >= 2 or bool(seg.get("bridge"))
        hw = hw_base + (L2_EDGE_PAD_M if is_elev else L1_ROAD_SETBACK_M)
        is_minor = seg.get("kind") in ("service", "local")
        target = l2_grid if is_elev else l1_grid

        for i in range(len(pts) - 1):
            p0 = pts[i]
            p1 = pts[i + 1]
            # Three.js Y-up [x, y_elev, z_three] -> Blender Z-up (x, -z_three, y_elev)
            ax, ay, az = float(p0[0]), float(-p0[2]), float(p0[1])
            bx, by, bz = float(p1[0]), float(-p1[2]), float(p1[1])
            entry = (ax, ay, az, bx, by, bz, hw) if is_elev else (ax, ay, az, bx, by, bz, hw, is_minor)
            c0x = int(math.floor((min(ax, bx) - hw) / cell))
            c1x = int(math.floor((max(ax, bx) + hw) / cell))
            c0y = int(math.floor((min(ay, by) - hw) / cell))
            c1y = int(math.floor((max(ay, by) + hw) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    target[(cx, cy)].append(entry)
    return l1_grid, l2_grid


def _point_clear_roads(
    x: float,
    y: float,
    z0: float,
    z1: float,
    l1_grid: dict,
    l2_grid: dict,
    is_stacked: bool = False,
    ignore_minor_l1: bool = False,
    cell: float = 64.0,
) -> tuple[bool, str]:
    ck = (int(math.floor(x / cell)), int(math.floor(y / cell)))
    for ax, ay, _az, bx, by, _bz, hw, is_minor in l1_grid.get(ck, ()):
        if ignore_minor_l1 and is_minor:
            continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw:
            # Ground setback applies to ALL non-stacked buildings (prevents hillside towers floating over roads!)
            if not is_stacked or z0 < 8.0:
                return False, "l1_setback"
    for ax, ay, az, bx, by, bz, hw in l2_grid.get(ck, ()):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw:
            y_deck = az + t * (bz - az)
            # Non-stacked hillside buildings also cannot float directly over elevated decks
            if not is_stacked and z0 >= (y_deck - L2_VERTICAL_CLEARANCE_M):
                return False, "l2_clearance"
            # Encroaches if building top enters the 5.1m clearance zone under deck or pierces deck
            if z1 > (y_deck - L2_VERTICAL_CLEARANCE_M) and z0 < (y_deck + 6.0):
                return False, "l2_clearance"
    return True, ""


def _ring_clear_roads(
    ring: list[tuple[float, float]],
    z0: float,
    z1: float,
    l1_grid: dict,
    l2_grid: dict,
    is_stacked: bool = False,
    ignore_minor_l1: bool = False,
) -> tuple[bool, str]:
    if not ring:
        return True, ""
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    ok, reason = _point_clear_roads(
        cx, cy, z0, z1, l1_grid, l2_grid, is_stacked=is_stacked, ignore_minor_l1=ignore_minor_l1
    )
    if not ok:
        return False, reason
    n = len(ring)
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        steps = max(2, int(math.ceil(math.hypot(bx - ax, by - ay) / 4.0)))
        for k in range(steps):
            f = k / steps
            ok, reason = _point_clear_roads(
                ax + (bx - ax) * f,
                ay + (by - ay) * f,
                z0,
                z1,
                l1_grid,
                l2_grid,
                is_stacked=is_stacked,
                ignore_minor_l1=ignore_minor_l1,
            )
            if not ok:
                return False, reason
    return True, ""


def _ensure_ccw(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    area = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        area += x1 * y2 - x2 * y1
    return ring if area >= 0.0 else list(reversed(ring))


def _compute_hull_ring(positions_xy: np.ndarray, max_pts: int = 12) -> list[tuple[float, float]]:
    if len(positions_xy) < 3:
        return []
    # Deduplicate XY to keep hull call snappy
    q = np.round(positions_xy * 10.0).astype(np.int64)
    _, idx = np.unique(q, axis=0, return_index=True)
    pts = positions_xy[idx]
    if len(pts) < 3:
        return []
    if len(pts) > 600:
        step = max(1, len(pts) // 600)
        pts = pts[::step]
    vecs = [Vector((float(p[0]), float(p[1]))) for p in pts]
    hull_indices = convex_hull_2d(vecs)
    ring = [(float(vecs[i].x), float(vecs[i].y)) for i in hull_indices]
    # Remove near-collinear / tiny edges to stay <= max_pts
    if len(ring) > max_pts:
        step = len(ring) / max_pts
        ring = [ring[int(i * step)] for i in range(max_pts)]
    return _ensure_ccw(ring)


def _ring_area(ring: list[tuple[float, float]]) -> float:
    a = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def _closest_road_repulse(
    x: float,
    y: float,
    z0: float,
    z1: float,
    l1_grid: dict,
    l2_grid: dict,
    cell: float = 64.0,
) -> tuple[float, float] | None:
    """Returns outward unit vector (rx, ry) pointing away from closest encroaching road span, or None."""
    ck = (int(math.floor(x / cell)), int(math.floor(y / cell)))
    sx = sy = 0.0
    hits = 0
    for ax, ay, _az, bx, by, _bz, hw, _is_minor in l1_grid.get(ck, ()):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        px, py = ax + t * dx, ay + t * dy
        vx, vy = x - px, y - py
        d = math.hypot(vx, vy)
        if d < hw and z0 < 8.0:
            if d > 1e-3:
                sx += vx / d
                sy += vy / d
            else:
                ln = math.hypot(dx, dy) or 1.0
                sx += -dy / ln
                sy += dx / ln
            hits += 1
    for ax, ay, az, bx, by, bz, hw in l2_grid.get(ck, ()):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        px, py = ax + t * dx, ay + t * dy
        vx, vy = x - px, y - py
        d = math.hypot(vx, vy)
        if d < hw:
            y_deck = az + t * (bz - az)
            if (z0 >= y_deck - L2_VERTICAL_CLEARANCE_M) or (z1 > y_deck - L2_VERTICAL_CLEARANCE_M and z0 < y_deck + 6.0):
                if d > 1e-3:
                    sx += vx / d
                    sy += vy / d
                else:
                    ln = math.hypot(dx, dy) or 1.0
                    sx += -dy / ln
                    sy += dx / ln
                hits += 1
    if hits == 0:
        return None
    ln = math.hypot(sx, sy)
    return (sx / ln, sy / ln) if ln > 1e-4 else None


def _find_clear_building_shift(
    hull: list[tuple[float, float]],
    z0_test: float,
    z1_test: float,
    l1_grid: dict,
    l2_grid: dict,
    dists: tuple[float, ...] = (1.5, 3.0, 4.5, 6.0, 8.0),
    scales: tuple[float, ...] = (1.0, 0.92, 0.85),
) -> tuple[float, float, float] | None:
    """Returns smallest rigid whole-building (dx, dy, scale) clearing all roads, or None."""
    if _ring_clear_roads(hull, z0_test, z1_test, l1_grid, l2_grid, is_stacked=False)[0]:
        return (0.0, 0.0, 1.0)
    # Gather repulsive direction from offending hull verts & edge midpoints
    rx = ry = 0.0
    n = len(hull)
    for i in range(n):
        ax, ay = hull[i]
        bx, by = hull[(i + 1) % n]
        for px, py in ((ax, ay), (0.5 * (ax + bx), 0.5 * (ay + by))):
            rep = _closest_road_repulse(px, py, z0_test, z1_test, l1_grid, l2_grid)
            if rep is not None:
                rx += rep[0]
                ry += rep[1]
    ln = math.hypot(rx, ry)
    if ln > 1e-4:
        base_ang = math.atan2(ry / ln, rx / ln)
        angles = (base_ang, base_ang + math.radians(35.0), base_ang - math.radians(35.0))
    else:
        angles = (0.0, math.pi * 0.5, math.pi, -math.pi * 0.5)

    for scale in scales:
        if scale < 1.0:
            cand0 = _scale_ring(hull, scale, 0.0, 0.0)
            if _ring_area(cand0) >= 6.0 and _ring_clear_roads(cand0, z0_test, z1_test, l1_grid, l2_grid, is_stacked=False)[0]:
                return (0.0, 0.0, scale)
        for dist in dists:
            for ang in angles:
                dx = math.cos(ang) * dist
                dy = math.sin(ang) * dist
                cand = _scale_ring(hull, scale, dx, dy)
                if _ring_area(cand) >= 6.0 and _ring_clear_roads(cand, z0_test, z1_test, l1_grid, l2_grid, is_stacked=False)[0]:
                    return (dx, dy, scale)
    return None


def _apply_shift_to_prims_and_hull(
    cleaned_prims: list[ParsedPrimitive],
    hull: list[tuple[float, float]],
    dx: float,
    dy: float,
    scale: float,
) -> tuple[list[ParsedPrimitive], list[tuple[float, float]]]:
    if abs(dx) < 1e-5 and abs(dy) < 1e-5 and abs(scale - 1.0) < 1e-5:
        return cleaned_prims, hull
    cx = sum(p[0] for p in hull) / len(hull)
    cy = sum(p[1] for p in hull) / len(hull)
    new_hull = [(cx + (p[0] - cx) * scale + dx, cy + (p[1] - cy) * scale + dy) for p in hull]
    new_prims: list[ParsedPrimitive] = []
    for pr in cleaned_prims:
        pos = pr.positions.copy()
        pos[:, 0] = cx + (pos[:, 0] - cx) * scale + dx
        pos[:, 1] = cy + (pos[:, 1] - cy) * scale + dy
        new_prims.append(ParsedPrimitive(pos, pr.normals, pr.uvs, pr.indices, pr.tex_path))
    return new_prims, new_hull


def _build_tiered_prism_bmesh(
    bm_in: bmesh.types.BMesh,
    max_pts: int = 16,
    max_tiers: int = 4,
) -> bmesh.types.BMesh | None:
    """Rebuilds an ultra-dense (>target_tris) FME louver-bomb into crisp vertical stepped tiers.

    Preserves exact real-world podium/tower setbacks and height profile with edge-plane
    slice intersections so tall tower shafts NEVER lose middle slices or develop notches.
    """
    if len(bm_in.verts) < 4:
        return None
    pts = np.array([[v.co.x, v.co.y, v.co.z] for v in bm_in.verts], dtype=np.float32)
    edges_arr = [
        (e.verts[0].co.x, e.verts[0].co.y, e.verts[0].co.z, e.verts[1].co.x, e.verts[1].co.y, e.verts[1].co.z)
        for e in bm_in.edges
    ]
    z_min = float(pts[:, 2].min())
    z_max = float(pts[:, 2].max())
    h = z_max - z_min
    if h < 1.0:
        return None

    # Sample horizontal slices across building height (verts + exact edge-plane intersections!)
    n_slices = max(4, min(16, int(math.ceil(h / 12.0))))
    z_edges = np.linspace(z_min, z_max, n_slices + 1)
    slice_hulls: list[tuple[float, float, list[tuple[float, float]], float]] = []
    for i in range(n_slices):
        zl, zh = float(z_edges[i]), float(z_edges[i + 1])
        z_mid = 0.5 * (zl + zh)
        mask = (pts[:, 2] >= zl - 1.5) & (pts[:, 2] <= zh + 1.5)
        sub_list = pts[mask, :2].tolist()
        for ax, ay, az, bx, by, bz in edges_arr:
            dz = bz - az
            if abs(dz) > 1e-4 and (min(az, bz) <= z_mid <= max(az, bz)):
                t = (z_mid - az) / dz
                sub_list.append([ax + t * (bx - ax), ay + t * (by - ay)])
        if len(sub_list) < 3:
            continue
        sub = np.array(sub_list, dtype=np.float32)
        ring = _compute_hull_ring(sub, max_pts=max_pts)
        if len(ring) < 3:
            continue
        ring = _ensure_ccw(ring)
        area = _ring_area(ring)
        if area < 4.0:
            continue
        slice_hulls.append((zl, zh, ring, area))

    if not slice_hulls:
        return None

    # Guard against stray balcony/core artifacts carving notches out of a continuous middle shaft
    for i in range(1, len(slice_hulls) - 1):
        zl, zh, ring, area = slice_hulls[i]
        prev_ring, prev_area = slice_hulls[i - 1][2], slice_hulls[i - 1][3]
        next_ring, next_area = slice_hulls[i + 1][2], slice_hulls[i + 1][3]
        min_nb = min(prev_area, next_area)
        if area < 0.35 * min_nb:
            use_ring, use_area = (prev_ring, prev_area) if prev_area >= next_area else (next_ring, next_area)
            slice_hulls[i] = (zl, zh, use_ring, use_area)

    # Merge adjacent slices with similar footprint area (within 22%) into clean vertical tiers
    tiers: list[list] = []  # [z0, z1, ring, max_area]
    for zl, zh, ring, area in slice_hulls:
        if tiers:
            prev = tiers[-1]
            ratio = min(area, prev[3]) / max(area, prev[3], 1e-6)
            if ratio >= 0.78:
                prev[1] = zh
                if area > prev[3]:
                    prev[2] = ring
                    prev[3] = area
                continue
        tiers.append([zl, zh, ring, area])

    # Cap to max_tiers by merging smallest-height adjacent tiers
    while len(tiers) > max_tiers:
        best_i = min(range(len(tiers) - 1), key=lambda k: (tiers[k][1] - tiers[k][0]) + (tiers[k + 1][1] - tiers[k + 1][0]))
        a, b = tiers[best_i], tiers[best_i + 1]
        a[1] = b[1]
        if b[3] > a[3]:
            a[2] = b[2]
            a[3] = b[3]
        tiers.pop(best_i + 1)

    # Guarantee 100% contiguous vertical shaft coverage (ZERO floating crown/middle-band gaps!)
    tiers[0][0] = z_min
    for k in range(len(tiers) - 1):
        tiers[k][1] = tiers[k + 1][0]
    tiers[-1][1] = z_max

    out_bm = bmesh.new()
    out_bm.loops.layers.uv.new("UVMap")
    for z0, z1, ring, _area in tiers:
        if z1 <= z0 + 0.2 or len(ring) < 3:
            continue
        ring = _ensure_ccw(ring)
        n = len(ring)
        v_bot = [out_bm.verts.new(Vector((px, py, z0))) for px, py in ring]
        v_top = [out_bm.verts.new(Vector((px, py, z1))) for px, py in ring]
        for i in range(n):
            ni = (i + 1) % n
            try:
                out_bm.faces.new((v_bot[i], v_bot[ni], v_top[ni], v_top[i]))
            except ValueError:
                pass
        try:
            rf = out_bm.faces.new(v_top)
            rf.normal_update()
            if rf.normal.z < 0.0:
                rf.normal_flip()
            bmesh.ops.triangulate(out_bm, faces=[rf], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        except ValueError:
            pass
    out_bm.normal_update()
    return out_bm


def _decimate_bmesh_if_needed(
    bm: bmesh.types.BMesh,
    target_tris: int,
    weld_and_dissolve: bool = False,
    is_mega_hero: bool = False,
) -> None:
    """Gentle planar limited-dissolve + clean stepped-prism fallback (ZERO shredded spikes!)."""
    if weld_and_dissolve and len(bm.verts) > 0:
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.05)
        bmesh.ops.dissolve_limit(
            bm,
            angle_limit=math.radians(3.0),
            use_dissolve_boundaries=False,
            verts=bm.verts[:],
            edges=bm.edges[:],
        )
        bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="BEAUTY", ngon_method="EAR_CLIP")
    bm.normal_update()
    cur_tris = sum(max(1, len(f.verts) - 2) for f in bm.faces)
    if cur_tris <= target_tris or target_tris < 12:
        return

    # Gentle PLANAR pass first (merges nearly-flat wall/roof faces cleanly without diagonal spikes)
    if weld_and_dissolve:
        tmp_me = bpy.data.meshes.new("_tmp_planar")
        bm.to_mesh(tmp_me)
        tmp_obj = bpy.data.objects.new("_tmp_planar", tmp_me)
        bpy.context.scene.collection.objects.link(tmp_obj)
        pmod = tmp_obj.modifiers.new(name="PlanarDec", type="DECIMATE")
        pmod.decimate_type = "DISSOLVE"
        pmod.angle_limit = math.radians(5.0)
        pmod.delimit = set()
        deps = bpy.context.evaluated_depsgraph_get()
        eval_obj = tmp_obj.evaluated_get(deps)
        eval_me = eval_obj.to_mesh()
        bm.clear()
        bm.from_mesh(eval_me)
        eval_obj.to_mesh_clear()
        bpy.context.scene.collection.objects.unlink(tmp_obj)
        bpy.data.objects.remove(tmp_obj)
        bpy.data.meshes.remove(tmp_me)
        bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        bm.normal_update()
        cur_tris = sum(max(1, len(f.verts) - 2) for f in bm.faces)
        if cur_tris <= target_tris:
            return

        # For ultra-dense non-textured FME louver-bombs (NOT mega hero ICC), rebuild as crisp stepped
        # vertical architectural tiers instead of shredding walls into diagonal COLLAPSE triangles!
        if not is_mega_hero and cur_tris > int(target_tris * 1.15):
            tiered = _build_tiered_prism_bmesh(bm, max_pts=14, max_tiers=4)
            if tiered is not None and len(tiered.faces) > 0:
                bm.clear()
                tmp_me = bpy.data.meshes.new("_tmp_tiered")
                tiered.to_mesh(tmp_me)
                tiered.free()
                bm.from_mesh(tmp_me)
                bpy.data.meshes.remove(tmp_me)
                bm.normal_update()
                return

    # For Individualised (UV-preserving!) & mega hero (ICC): planar dissolve with UV delimit first
    if not weld_and_dissolve:
        tmp_me = bpy.data.meshes.new("_tmp_uvplanar")
        bm.to_mesh(tmp_me)
        tmp_obj = bpy.data.objects.new("_tmp_uvplanar", tmp_me)
        bpy.context.scene.collection.objects.link(tmp_obj)
        pmod = tmp_obj.modifiers.new(name="PlanarUV", type="DECIMATE")
        pmod.decimate_type = "DISSOLVE"
        pmod.angle_limit = math.radians(4.0)
        pmod.delimit = {"UV"}
        deps = bpy.context.evaluated_depsgraph_get()
        eval_obj = tmp_obj.evaluated_get(deps)
        eval_me = eval_obj.to_mesh()
        bm.clear()
        bm.from_mesh(eval_me)
        eval_obj.to_mesh_clear()
        bpy.context.scene.collection.objects.unlink(tmp_obj)
        bpy.data.objects.remove(tmp_obj)
        bpy.data.meshes.remove(tmp_me)
        bm.normal_update()
        cur_tris = sum(max(1, len(f.verts) - 2) for f in bm.faces)
        if cur_tris <= target_tris:
            return

    raw_ratio = float(target_tris) / float(cur_tris)
    ratio = max(0.08 if not is_mega_hero else 0.35, min(0.95, raw_ratio))

    tmp_me = bpy.data.meshes.new("_tmp_decimate")
    bm.to_mesh(tmp_me)
    tmp_obj = bpy.data.objects.new("_tmp_decimate", tmp_me)
    bpy.context.scene.collection.objects.link(tmp_obj)

    mod = tmp_obj.modifiers.new(name="Decimate", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    mod.use_collapse_triangulate = True

    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = tmp_obj.evaluated_get(deps)
    eval_me = eval_obj.to_mesh()

    bm.clear()
    bm.from_mesh(eval_me)

    eval_obj.to_mesh_clear()
    bpy.context.scene.collection.objects.unlink(tmp_obj)
    bpy.data.objects.remove(tmp_obj)
    bpy.data.meshes.remove(tmp_me)


def _classify_building_facade(bid: str, height_m: float, footprint_area_m2: float) -> str:
    """Classifies LandsD buildings into 5 crisp 1024px shared HK PBR facade archetypes."""
    h_id = sum(ord(c) for c in bid)
    if height_m >= 120.0:
        return "facade_goldglass" if (h_id % 3 == 0) else "facade_glass"
    if height_m >= 72.0:
        return "facade_goldglass" if (h_id % 4 == 0) else "facade_glass"
    if height_m >= 45.0:
        return "facade_glass" if (footprint_area_m2 < 1200.0 and h_id % 3 == 0) else "facade_housing"
    if footprint_area_m2 >= 1200.0 and height_m < 35.0:
        return "facade_industrial" if (h_id % 2 == 0) else "facade_housing"
    if height_m >= 24.0:
        return "facade_housing"
    return "facade_tonglau"


def _add_neutral_retaining_skirt(
    bm_concrete: bmesh.types.BMesh,
    uv_concrete,
    ring: list[tuple[float, float]],
    base_z: float,
    target_z: float,
) -> None:
    """Adds a clean neutral-concrete podium/retaining skirt from `base_z` down to `target_z`.

    NEVER stretches photographic atlas UVs down hillside retaining walls!
    """
    n = len(ring)
    if n < 3 or base_z <= target_z + 0.05:
        return
    depth = base_z - target_z
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        seg_l = math.hypot(bx - ax, by - ay)
        if seg_l < 0.25:
            continue
        try:
            vs = [
                bm_concrete.verts.new(Vector((ax, ay, target_z))),
                bm_concrete.verts.new(Vector((bx, by, target_z))),
                bm_concrete.verts.new(Vector((bx, by, base_z))),
                bm_concrete.verts.new(Vector((ax, ay, base_z))),
            ]
            f = bm_concrete.faces.new(vs)
            f.loops[0][uv_concrete].uv = (0.0, 0.0)
            f.loops[1][uv_concrete].uv = (seg_l * UV_ROOF_SCALE, 0.0)
            f.loops[2][uv_concrete].uv = (seg_l * UV_ROOF_SCALE, depth * UV_ROOF_SCALE)
            f.loops[3][uv_concrete].uv = (0.0, depth * UV_ROOF_SCALE)
        except ValueError:
            pass


def _add_facade_extension_skirt(
    bm_facade: bmesh.types.BMesh,
    uv_facade,
    ring: list[tuple[float, float]],
    top_z: float,
    bot_z: float,
    bcx: float,
    bcy: float,
    base_z_ref: float,
    u_tile: float,
    v_tile: float,
) -> None:
    """Extends a building's full 1.0x facade footprint downward with crisp local metric box UVs."""
    n = len(ring)
    if n < 3 or top_z <= bot_z + 0.05:
        return
    ring = _ensure_ccw(ring)
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        dx, dy = bx - ax, by - ay
        seg_l = math.hypot(dx, dy)
        if seg_l < 0.25:
            continue
        tx, ty = dx / seg_l, dy / seg_l
        try:
            vs = [
                bm_facade.verts.new(Vector((ax, ay, bot_z))),
                bm_facade.verts.new(Vector((bx, by, bot_z))),
                bm_facade.verts.new(Vector((bx, by, top_z))),
                bm_facade.verts.new(Vector((ax, ay, top_z))),
            ]
            f = bm_facade.faces.new(vs)
            for l in f.loops:
                co = l.vert.co
                l[uv_facade].uv = (((co.x - bcx) * tx + (co.y - bcy) * ty) / u_tile, (co.z - base_z_ref) / v_tile)
        except ValueError:
            pass


def _is_stacked_on_accepted(
    ring: list[tuple[float, float]],
    base_z: float,
    accepted_entries: list,
    accepted_bboxes: list[tuple[float, float, float, float]],
) -> float | None:
    """Returns supporting accepted podium top_z if centroid & >=75% of verts sit inside it, else None."""
    if base_z <= SKIRT_BASE_Z_THRESHOLD_M or not ring:
        return None
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    min_verts_in = math.ceil(0.75 * len(ring))
    for j, other in enumerate(accepted_entries):
        ob = accepted_bboxes[j]
        if not (ob[0] <= cx <= ob[2] and ob[1] <= cy <= ob[3]):
            continue
        other_hull, other_base, other_top = other[2], other[3], other[4]
        if not (other_base < base_z - 2.0 and other_top >= base_z - 3.5):
            continue
        if not _point_in_ring(cx, cy, other_hull):
            continue
        inside_cnt = sum(1 for px, py in ring if _point_in_ring(px, py, other_hull))
        if inside_cnt >= min_verts_in:
            return float(other_top)
    return None


def _append_prim_to_bmesh(
    bm: bmesh.types.BMesh,
    uv_layer,
    pos: np.ndarray,
    uvs: np.ndarray | None,
    indices: np.ndarray,
    mat_idx: int = 0,
    atlas_slot=None,
    flip_uv_v: bool = True,
) -> int:
    verts = [bm.verts.new(Vector((float(p[0]), float(p[1]), float(p[2])))) for p in pos]
    n_tris = len(indices) // 3
    tris = indices[: n_tris * 3].reshape((n_tris, 3))
    added = 0
    for i0, i1, i2 in tris.tolist():
        if i0 == i1 or i1 == i2 or i0 == i2:
            continue
        try:
            f = bm.faces.new((verts[i0], verts[i1], verts[i2]))
        except ValueError:
            continue
        f.material_index = mat_idx
        if uvs is not None and atlas_slot is not None:
            for loop, vi in zip(f.loops, (i0, i1, i2)):
                u = float(uvs[vi, 0])
                v = float(uvs[vi, 1])
                # glTF TEXCOORD_0 has origin top-left (V down); Blender image pixels are bottom-up (V up)
                if flip_uv_v:
                    v = 1.0 - v
                loop[uv_layer].uv = remap_uv_to_slot(u, v, atlas_slot)
        added += 1
    return added


def _build_chunk(
    chunk_id: str,
    chunk_metas: list[BuildingMeta],
    l1_grid: dict,
    l2_grid: dict,
    shared_mats: dict[str, bpy.types.Material],
    carver: TerrainCarver | None = None,
) -> dict:
    t0 = time.time()
    setup_metric_scene(clear_objects=True)
    # Re-fetch shared materials inside fresh scene
    mats = get_shared_materials()
    # Clamp non-glass facade metallic cleanly to 0.0 and soften night emissive strength
    nt_mat_keys = ("facade_glass", "facade_goldglass", "facade_housing", "facade_tonglau", "facade_industrial", "roof_concrete")
    for mk in nt_mat_keys:
        m = mats[mk]
        if m.node_tree is not None:
            bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf:
                if mk not in ("facade_glass", "facade_goldglass"):
                    bsdf.inputs["Metallic"].default_value = 0.0
                    if mk != "roof_concrete":
                        bsdf.inputs["Roughness"].default_value = 0.85
                else:
                    bsdf.inputs["Metallic"].default_value = 0.35
                if mk != "roof_concrete":
                    # Calm, subtle night glow (avoids harsh white static speckle on towers)
                    bsdf.inputs["Emission Strength"].default_value = 0.42 if mk in ("facade_glass", "facade_goldglass") else 0.35

    col = bpy.context.scene.collection

    # Step A: Parse geometry & strip micro-props FIRST (detect podium stacking before road culling)
    parsed_items = []
    skipped_l1 = 0
    skipped_l2 = 0
    skipped_empty = 0
    micro_tris_removed = 0

    # Sort tallest/largest first so prominent textures get priority slots in Atlas 0
    chunk_metas_sorted = sorted(
        chunk_metas,
        key=lambda m: (1 if m.source == "Individualised" else 0, m.height_m * max(1.0, math.sqrt(m.footprint_area_m2))),
        reverse=True,
    )

    for meta in chunk_metas_sorted:
        try:
            prims = _parse_gltf_building(meta)
        except Exception as exc:
            print(f"[WARN] Parse failed for {meta.bid}: {exc}", flush=True)
            skipped_empty += 1
            continue
        if not prims:
            skipped_empty += 1
            continue

        # Strip micro-prop islands per primitive
        cleaned_prims: list[ParsedPrimitive] = []
        all_pos = []
        for pr in prims:
            pos, uvs, idx, rem = _strip_micro_prop_triangles(pr.positions, pr.uvs, pr.indices)
            micro_tris_removed += rem
            if len(idx) >= 3:
                cleaned_prims.append(ParsedPrimitive(pos, pr.normals, uvs, idx, pr.tex_path))
                all_pos.append(pos[np.unique(idx)])
        if not cleaned_prims:
            skipped_empty += 1
            continue

        pts_cat = np.vstack(all_pos)
        base_z = float(pts_cat[:, 2].min())
        top_z = float(pts_cat[:, 2].max())
        height_m = max(0.0, top_z - base_z)
        hull = _compute_hull_ring(pts_cat[:, :2], max_pts=12)
        if len(hull) < 3 or _ring_area(hull) < 2.0:
            skipped_empty += 1
            continue
        parsed_items.append((meta, cleaned_prims, hull, base_z, top_z, height_m))

    # 3-pass post-cull convergence so ZERO towers float on culled podiums or diagonal AABB corners!
    accepted_items = []
    accepted_bboxes: list[tuple[float, float, float, float]] = []
    pending_elev = []
    skipped_floating = 0
    core_grounded = 0
    tex_importance: dict[str, float] = {}

    def _ground_z_for_hull(h_ring: list[tuple[float, float]]) -> float:
        if carver is None or not h_ring:
            return GROUND_SKIRT_TARGET_Z
        cx = sum(p[0] for p in h_ring) / len(h_ring)
        cy = sum(p[1] for p in h_ring) / len(h_ring)
        return min(GROUND_SKIRT_TARGET_Z, carver.terrain_ground_z(cx, cy) - 1.0)

    def _record_accepted(meta, cleaned_prims, hull, base_z, top_z, height_m, is_stacked, skirt_ring, skirt_target_override=None):
        accepted_items.append((meta, cleaned_prims, hull, base_z, top_z, height_m, is_stacked, skirt_ring, skirt_target_override))
        accepted_bboxes.append((min(p[0] for p in hull), min(p[1] for p in hull), max(p[0] for p in hull), max(p[1] for p in hull)))
        if meta.source == "Individualised":
            score = height_m * max(1.0, math.sqrt(meta.footprint_area_m2))
            for pr in cleaned_prims:
                if pr.tex_path:
                    tex_importance[pr.tex_path] = max(tex_importance.get(pr.tex_path, 0.0), score)

    nudged_count = 0

    # Pass 1: Ground / low buildings & podiums (base_z <= SKIRT_BASE_Z_THRESHOLD_M)
    # Try rigid whole-building nudge / gentle scale before ever dropping a podium!
    for item in parsed_items:
        meta, cleaned_prims, hull, base_z, top_z, height_m = item
        if base_z <= SKIRT_BASE_Z_THRESHOLD_M:
            gz_t = _ground_z_for_hull(hull)
            z0_test = min(base_z, gz_t)
            shift = _find_clear_building_shift(
                hull, z0_test, top_z, l1_grid, l2_grid, dists=(1.5, 3.0, 4.5, 6.0), scales=(1.0, 0.92, 0.88)
            )
            if shift is None:
                ok, reason = _ring_clear_roads(hull, z0_test, top_z, l1_grid, l2_grid, is_stacked=False)
                if reason == "l1_setback":
                    skipped_l1 += 1
                else:
                    skipped_l2 += 1
                continue
            dx, dy, sc = shift
            if abs(dx) > 1e-4 or abs(dy) > 1e-4 or abs(sc - 1.0) > 1e-4:
                cleaned_prims, hull = _apply_shift_to_prims_and_hull(cleaned_prims, hull, dx, dy, sc)
                nudged_count += 1
            _record_accepted(meta, cleaned_prims, hull, base_z, top_z, height_m, False, hull, gz_t)
        else:
            pending_elev.append(item)

    # Pass 2: Multi-tier stacked towers strictly on ACCEPTED podium polygons (with connecting skirt down into podium!)
    for _pass_i in range(3):
        if not pending_elev:
            break
        still_pending = []
        progressed = False
        for item in pending_elev:
            meta, cleaned_prims, hull, base_z, top_z, height_m = item
            pod_top = _is_stacked_on_accepted(hull, base_z, accepted_items, accepted_bboxes)
            if pod_top is not None:
                ok, reason = _ring_clear_roads(hull, base_z, top_z, l1_grid, l2_grid, is_stacked=True)
                if not ok:
                    if reason == "l1_setback":
                        skipped_l1 += 1
                    else:
                        skipped_l2 += 1
                    continue
                conn_z = min(pod_top - 1.5, base_z - 2.0)
                _record_accepted(meta, cleaned_prims, hull, base_z, top_z, height_m, True, hull, conn_z)
                progressed = True
            else:
                still_pending.append(item)
        pending_elev = still_pending
        if not progressed:
            break

    # Pass 3: Elevated towers without an accepted podium — NEVER emit skinny 0.46x core poles!
    # Shift/gently scale the whole building if needed and extend its FULL 1.0x footprint straight down to ground_target_z.
    for item in pending_elev:
        meta, cleaned_prims, hull, base_z, top_z, height_m = item
        gz_t = _ground_z_for_hull(hull)
        shift = _find_clear_building_shift(
            hull, gz_t, top_z, l1_grid, l2_grid, dists=(1.5, 3.0, 4.5, 6.0, 8.0), scales=(1.0, 0.92, 0.85)
        )
        if shift is not None:
            dx, dy, sc = shift
            if abs(dx) > 1e-4 or abs(dy) > 1e-4 or abs(sc - 1.0) > 1e-4:
                cleaned_prims, hull = _apply_shift_to_prims_and_hull(cleaned_prims, hull, dx, dy, sc)
                nudged_count += 1
            _record_accepted(meta, cleaned_prims, hull, base_z, top_z, height_m, False, hull, gz_t)
            core_grounded += 1
            continue
        ok, reason = _ring_clear_roads(hull, gz_t, top_z, l1_grid, l2_grid, is_stacked=False)
        if reason == "l2_clearance":
            skipped_l2 += 1
        skipped_floating += 1

    # Step B/C: Route ALL LandsD buildings onto 6 crisp 1024px shared PBR HK facade materials
    # using true face-tangent metric world-space box-projection UVs (zero blurry stretched 128px/64px atlases, <= 6 draw calls!)
    nt_bms: dict[str, bmesh.types.BMesh] = {}
    nt_uvs: dict[str, object] = {}
    for mk in nt_mat_keys:
        bm = bmesh.new()
        nt_uvs[mk] = bm.loops.layers.uv.new("UVMap")
        nt_bms[mk] = bm

    ind_bms: list[bmesh.types.BMesh] = []
    ind_uvs: list[object] = []

    collider_records: list[dict] = []
    kept_ind = 0
    kept_nt = 0
    skirted = 0
    stacked_kept = 0
    hero_count = 0

    for meta, cleaned_prims, hull, base_z, top_z, height_m, is_stacked, skirt_ring, skirt_target_override in accepted_items:
        is_mega = height_m >= MEGA_HERO_HEIGHT_M
        is_hero = height_m >= HERO_HEIGHT_M
        if is_hero:
            hero_count += 1
        target_tris = MEGA_HERO_MAX_TRIS if is_mega else (HERO_MAX_TRIS if is_hero else STD_MAX_TRIS)

        # Full 1.0x footprint grounding straight down to terrain_y - 1.0m (<= 3.5m) or supporting podium!
        skirt_target_z = skirt_target_override if skirt_target_override is not None else GROUND_SKIRT_TARGET_Z
        need_skirt = (skirt_ring is not None) and (base_z > skirt_target_z + 0.05)
        if is_stacked:
            stacked_kept += 1
        if need_skirt:
            if (not is_stacked) and base_z <= SKIRT_BASE_Z_THRESHOLD_M:
                skirt_target_z = min(skirt_target_z, base_z - SKIRT_DEPTH_M)
            col_z0 = skirt_target_z
            skirted += 1
        else:
            skirt_target_z = base_z
            col_z0 = base_z

        facade_key = _classify_building_facade(meta.bid, height_m, meta.footprint_area_m2)
        u_tile, v_tile = UV_TILE_BY_MAT.get(facade_key, (UV_TILE_U, UV_TILE_V))
        tmp = bmesh.new()
        tmp_uv = tmp.loops.layers.uv.new("UVMap")
        for pr in cleaned_prims:
            _append_prim_to_bmesh(tmp, tmp_uv, pr.positions, None, pr.indices, mat_idx=0)
        if len(tmp.faces) == 0:
            tmp.free()
            continue
        _decimate_bmesh_if_needed(tmp, target_tris, weld_and_dissolve=True, is_mega_hero=is_mega)
        tmp.normal_update()

        # Route roof faces (normal.z > 0.65) to roof_concrete, walls to facade_key
        # Subtract building centroid so UVs stay strictly local [-2..+2] (preserves full Draco precision — zero zebra stripes!)
        bcx = sum(p[0] for p in hull) / len(hull)
        bcy = sum(p[1] for p in hull) / len(hull)
        for f in tmp.faces:
            nrm = f.normal
            if nrm.z > 0.65:
                mk = "roof_concrete"
            else:
                mk = facade_key
            dst_bm = nt_bms[mk]
            dst_uv = nt_uvs[mk]
            try:
                nf = dst_bm.faces.new([dst_bm.verts.new(v.co) for v in f.verts])
            except ValueError:
                continue
            if mk == "roof_concrete":
                for l in nf.loops:
                    co = l.vert.co
                    l[dst_uv].uv = ((co.x - bcx) * UV_ROOF_SCALE, (co.y - bcy) * UV_ROOF_SCALE)
            else:
                t_len = math.hypot(nrm.x, nrm.y)
                if t_len > 1e-4:
                    tx, ty = -nrm.y / t_len, nrm.x / t_len
                    for l in nf.loops:
                        co = l.vert.co
                        l[dst_uv].uv = (((co.x - bcx) * tx + (co.y - bcy) * ty) / u_tile, (co.z - base_z) / v_tile)
                else:
                    for l in nf.loops:
                        co = l.vert.co
                        l[dst_uv].uv = ((co.x - bcx) / u_tile, (co.z - base_z) / v_tile)
        tmp.free()

        if need_skirt:
            # Architectural facade extension above 12m + solid concrete podium base down to terrain_y - 1.0m
            podium_top = max(skirt_target_z, min(base_z, 12.0))
            if base_z > podium_top + 0.05:
                _add_facade_extension_skirt(
                    nt_bms[facade_key], nt_uvs[facade_key], skirt_ring,
                    base_z, podium_top, bcx, bcy, base_z, u_tile, v_tile,
                )
            if podium_top > skirt_target_z + 0.05:
                _add_neutral_retaining_skirt(nt_bms["roof_concrete"], nt_uvs["roof_concrete"], skirt_ring, podium_top, skirt_target_z)
        if meta.source == "Individualised":
            kept_ind += 1
        else:
            kept_nt += 1

        collider_records.append(
            {
                "id": meta.bid,
                "source": meta.source,
                "ring": [[round(p[0], 2), round(p[1], 2)] for p in hull],
                "z0": round(col_z0, 2),
                "z1": round(top_z, 2),
            }
        )

    # Step D: Guarantee <= 6 merged mesh objects total!
    # If we ended up with 2 Individualised atlases AND all 5 non-textured materials (7),
    # merge facade_industrial into facade_housing (we already cap max_ind_atlases=1 for <=256 tex).
    non_empty_nt = [mk for mk in nt_mat_keys if len(nt_bms[mk].faces) > 0]
    while len(non_empty_nt) + len(ind_bms) > 6 and "facade_industrial" in non_empty_nt and "facade_housing" in non_empty_nt:
        src_bm = nt_bms["facade_industrial"]
        src_uv = nt_uvs["facade_industrial"]
        dst_bm = nt_bms["facade_housing"]
        dst_uv = nt_uvs["facade_housing"]
        for f in src_bm.faces:
            try:
                nf = dst_bm.faces.new([dst_bm.verts.new(v.co) for v in f.verts])
                for dl, sl in zip(nf.loops, f.loops):
                    dl[dst_uv].uv = sl[src_uv].uv
            except ValueError:
                pass
        src_bm.clear()
        non_empty_nt.remove("facade_industrial")

    created: list[bpy.types.Object] = []
    total_tris = 0

    for a_idx, bm in enumerate(ind_bms):
        if len(bm.faces) > 0:
            bm.normal_update()
            obj_name = f"LandsD_Individualised_{chunk_id}_{a_idx}"
            me = bpy.data.meshes.new(obj_name)
            bm.to_mesh(me)
            me.materials.append(atlas_res.materials[a_idx])
            obj = bpy.data.objects.new(obj_name, me)
            col.objects.link(obj)
            created.append(obj)
            total_tris += sum(max(1, len(p.vertices) - 2) for p in me.polygons)
        bm.free()

    for mk in nt_mat_keys:
        bm = nt_bms[mk]
        if len(bm.faces) > 0:
            if mk == "roof_concrete":
                bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.02)
            bm.normal_update()
            obj_name = f"LandsD_{mk}_{chunk_id}"
            me = bpy.data.meshes.new(obj_name)
            bm.to_mesh(me)
            me.materials.append(mats[mk])
            obj = bpy.data.objects.new(obj_name, me)
            col.objects.link(obj)
            created.append(obj)
            total_tris += sum(max(1, len(p.vertices) - 2) for p in me.polygons)
        bm.free()

    # Step E: Export collider JSON (exact 1:1 contract with build_chunk_colliders.py)
    os.makedirs(LANDSD_DIR, exist_ok=True)
    acc_path = os.path.join(LANDSD_DIR, f"accepted_landsd_{chunk_id}.json")
    with open(acc_path, "w", encoding="utf-8") as af:
        json.dump(collider_records, af)

    # Step F: Export Draco GLB
    out_glb = os.path.join(chunk_dir(chunk_id), f"buildings_{chunk_id}.glb")
    if created:
        bpy.ops.object.select_all(action="DESELECT")
        for o in created:
            o.select_set(True)
        export_glb(
            out_glb,
            use_selection=True,
            draco=True,
            draco_level=7,
            pos_quant=16,
            norm_quant=8,
            uv_quant=12,
            image_format="JPEG",
        )
    mb = os.path.getsize(out_glb) / (1024 * 1024) if os.path.exists(out_glb) else 0.0
    dt = time.time() - t0
    print(
        f"[LANDSD] {chunk_id}: ind={kept_ind} nt={kept_nt} total={kept_ind + kept_nt} "
        f"heroes={hero_count} stacked={stacked_kept} skirted={skirted} full_grounded={core_grounded} nudged={nudged_count} "
        f"skipped_l1={skipped_l1} skipped_l2={skipped_l2} skipped_floating={skipped_floating} "
        f"skipped_empty={skipped_empty} micro_tris_removed={micro_tris_removed} "
        f"draw_calls={len(created)} tris={total_tris} size={mb:.2f}MB in {dt:.1f}s",
        flush=True,
    )
    return {
        "chunk": chunk_id,
        "ind": kept_ind,
        "nt": kept_nt,
        "heroes": hero_count,
        "skirted": skirted,
        "core_grounded": core_grounded,
        "skipped_l1": skipped_l1,
        "skipped_l2": skipped_l2,
        "skipped_floating": skipped_floating,
        "micro_tris_removed": micro_tris_removed,
        "draw_calls": len(created),
        "tris": total_tris,
        "size_mb": round(mb, 2),
        "colliders": len(collider_records),
    }


def main() -> int:
    argv = sys.argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    target_chunks = [a for a in args if not a.startswith("--")]
    if not target_chunks:
        target_chunks = ["mei_foo", "west_kowloon"]

    print(f"[LANDSD] Scanning extracted root: {DEFAULT_EXTRACTED_ROOT}", flush=True)
    metas = _scan_building_meta(DEFAULT_EXTRACTED_ROOT)
    print(f"[LANDSD] Scanned {len(metas)} raw building glTF headers.", flush=True)

    deduped, dedup_stats = deduplicate_buildings(metas)
    print(f"[LANDSD] Dedup stats: {json.dumps(dedup_stats)}", flush=True)

    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)
    l1_grid, l2_grid = _build_road_clearance_grid(net)
    carver = TerrainCarver(net)

    by_chunk: dict[str, list[BuildingMeta]] = defaultdict(list)
    for m in deduped:
        by_chunk[m.chunk_id].append(m)

    for cid in target_chunks:
        items = by_chunk.get(cid, [])
        print(f"[LANDSD] Building chunk '{cid}' ({len(items)} deduped candidate buildings)...", flush=True)
        _build_chunk(cid, items, l1_grid, l2_grid, {}, carver=carver)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
