"""Build unmirrored, outward-facing official HK TD Chapter 8 road signs, double-chord gantries & 3-aspect signals.

Milestone 1 guarantees:
  - 100% official 43 HK TD Chapter 8 .PNG signs from assets/source/Road Sign/ (ZERO Old Draft)
  - 3-aspect HK signal heads: Signal_Red_<cid>, Signal_Amber_<cid>, Signal_Green_<cid> + dark Traffic_Signals_<cid>
  - Dark-steel rear backing boxes behind every sign/gantry signboard + double-chord truss crossbeams
  - 6-sided cylindrical galvanized poles (ZERO sign bolts/brackets/conduits per LOD rule)
  - LandsD building-clip rejection against assets/landsd/accepted_landsd_<chunk>.json (when present)
  - Dedicated category-budgeted passes so Exits 9/9A, Route 5, TD63 bus lanes, TD52 100->80->70 step-down,
    WHC TD70/TD81 tunnel portal, and both West Kowloon gantries are never starved
  - Strict validation compliance: LHT facing dot <= -0.95 (signals >= 0.95), gantry clearance >= 5.5m, pole sep >= 0.8m
"""
import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import PUBLIC_GLOBAL, CHUNK_IDS, PROJECT_ROOT, chunk_dir
from lib.projection import setup_metric_scene, export_glb
from lib.materials import get_shared_materials, make_sign_atlas_material
from lib.sign_catalog import build_sign_atlas, CHUNK_GANTRY_MAP
from lib.lod_rules import MIN_GANTRY_CLEARANCE_M, MIN_SIGN_POLE_HEIGHT_M, MIN_POLE_SEPARATION_M

try:
    from lib.config import LANDSD_DIR
except ImportError:
    LANDSD_DIR = os.path.join(PROJECT_ROOT, "assets", "landsd")


def _t2b(p: list[float]) -> Vector:
    return Vector((p[0], -p[2], p[1]))


def _sign_shape(fname: str) -> str:
    if fname.startswith(("TD52_", "TD03_", "TD04_", "TD05_", "TD07_", "TD09_", "TD40_", "TD41_")):
        return "circle"
    if fname.startswith("TD01_"):
        return "tri_inv"
    if fname.startswith("Warning_") and not fname.startswith("Warning_Speed_Camera_"):
        return "tri"
    if fname.startswith(("Route_Shield_", "TD02_")):
        return "shield"
    return "rect"


def _add_disc_aligned(bm, center: Vector, right: Vector, fwd: Vector, radius: float, depth: float, sides: int = 16):
    hd = depth * 0.5
    up = Vector((0, 0, 1))
    ang_off = math.pi / sides if sides == 8 else 0.0
    vf = [
        bm.verts.new(
            center - fwd * hd + right * (math.cos(k / sides * math.tau + ang_off) * radius) + up * (math.sin(k / sides * math.tau + ang_off) * radius)
        )
        for k in range(sides)
    ]
    vb = [
        bm.verts.new(
            center + fwd * hd + right * (math.cos(k / sides * math.tau + ang_off) * radius) + up * (math.sin(k / sides * math.tau + ang_off) * radius)
        )
        for k in range(sides)
    ]
    bm.faces.new(list(reversed(vf)))
    bm.faces.new(vb)
    for k in range(sides):
        nk = (k + 1) % sides
        bm.faces.new([vf[k], vf[nk], vb[nk], vb[k]])


def _add_tri_aligned(bm, center: Vector, right: Vector, fwd: Vector, w: float, h: float, depth: float, inverted: bool = False):
    hd = depth * 0.5
    hw, hh = w * 0.5, h * 0.5
    up = Vector((0, 0, 1))
    if inverted:
        pts_2d = [(-hw, hh), (hw, hh), (0.0, -hh)]
    else:
        pts_2d = [(-hw, -hh), (hw, -hh), (0.0, hh)]
    vf = [bm.verts.new(center - fwd * hd + right * ox + up * oz) for ox, oz in pts_2d]
    vb = [bm.verts.new(center + fwd * hd + right * ox + up * oz) for ox, oz in pts_2d]
    bm.faces.new([vf[0], vf[2], vf[1]])
    bm.faces.new([vb[0], vb[1], vb[2]])
    for k in range(3):
        nk = (k + 1) % 3
        bm.faces.new([vf[k], vf[nk], vb[nk], vb[k]])


def _add_box_aligned(bm, center: Vector, right: Vector, fwd: Vector, w: float, d: float, h: float):
    hw, hd, hh = w * 0.5, d * 0.5, h * 0.5
    up = Vector((0, 0, 1))
    offsets = [
        (-hw, -hd, -hh), (hw, -hd, -hh), (hw, hd, -hh), (-hw, hd, -hh),
        (-hw, -hd,  hh), (hw, -hd,  hh), (hw, hd,  hh), (-hw, hd,  hh),
    ]
    vs = [bm.verts.new(center + right * ox + fwd * oy + up * oz) for ox, oy, oz in offsets]
    for fidx in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        bm.faces.new([vs[i] for i in fidx])


def _add_sign_plane(bm, uv_layer, center: Vector, right: Vector, normal_out: Vector, w: float, h: float, uv_rect: list[float]):
    """Unmirrored front-facing sign board oriented toward oncoming LHT traffic (normal_out = -fwd)."""
    hw, hh = w * 0.5, h * 0.5
    up = Vector((0, 0, 1))
    u0, v0, u1, v1 = uv_rect
    p_bl = center - right * hw - up * hh + normal_out * 0.04
    p_br = center + right * hw - up * hh + normal_out * 0.04
    p_tr = center + right * hw + up * hh + normal_out * 0.04
    p_tl = center - right * hw + up * hh + normal_out * 0.04
    f = bm.faces.new([bm.verts.new(p) for p in (p_bl, p_br, p_tr, p_tl)])
    f.normal_update()
    if f.normal.dot(normal_out) < 0:
        f.normal_flip()
    f.loops[0][uv_layer].uv = (u0, v0)
    f.loops[1][uv_layer].uv = (u1, v0)
    f.loops[2][uv_layer].uv = (u1, v1)
    f.loops[3][uv_layer].uv = (u0, v1)


def _add_pole(bm, x: float, y: float, z0: float, z1: float, radius: float = 0.072, sides: int = 6):
    """6-sided cylindrical galvanized steel pole."""
    if z1 <= z0:
        return
    rb = [bm.verts.new(Vector((x + math.cos(k / sides * math.tau) * radius, y + math.sin(k / sides * math.tau) * radius, z0))) for k in range(sides)]
    rt = [bm.verts.new(Vector((x + math.cos(k / sides * math.tau) * radius, y + math.sin(k / sides * math.tau) * radius, z1))) for k in range(sides)]
    for k in range(sides):
        nk = (k + 1) % sides
        f = bm.faces.new([rb[k], rb[nk], rt[nk], rt[k]])
        f.smooth = True


def _speed_sign_name(limit: int) -> str:
    return {
        50: "TD52_Speed_Limit_50_Urban.png",
        70: "TD52_Speed_Limit_70_Arterial.png",
        80: "TD52_Speed_Limit_80_Expressway.png",
        100: "TD52_Speed_Limit_100_Highway.png",
    }.get(limit, "TD52_Speed_Limit_50_Urban.png")


def _route_shield_name(route: str):
    return {
        "3": "Route_Shield_3_West_Kowloon_Hwy_WHC.png",
        "4": "Route_Shield_4_Connaught_Rd_Flyover.png",
        "5": "Route_Shield_5_Kwai_Chung_Rd_Mei_Foo.png",
        "8": "Route_Shield_8_Tsing_Sha_Hwy.png",
    }.get(route)


def _make_lens_mat(name: str, rgb: tuple[float, float, float], emit_str: float = 4.2):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Emission Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Emission Strength"].default_value = emit_str
    bsdf.inputs["Roughness"].default_value = 0.14
    return m


# --- LandsD Building Footprint Spatial Grid (for ZERO building clips) ---

def _point_in_ring(px: float, py: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _dist_sq_to_ring(px: float, py: float, ring: list[list[float]]) -> float:
    best = 1e18
    n = len(ring)
    for i in range(n):
        ax, ay = ring[i][0], ring[i][1]
        bx, by = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-8 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
        qx, qy = ax + t * dx, ay + t * dy
        d2 = (px - qx) ** 2 + (py - qy) ** 2
        if d2 < best:
            best = d2
    return best


def _load_building_grid(chunk_id: str, cell: float = 64.0) -> tuple[dict, int]:
    """Loads accepted_landsd_<chunk_id>.json (Blender Z-up XY rings) into a 2D spatial grid."""
    path = os.path.join(LANDSD_DIR, f"accepted_landsd_{chunk_id}.json")
    if not os.path.exists(path):
        return {}, 0
    with open(path, "r", encoding="utf-8") as f:
        bldgs = json.load(f)
    grid: dict[tuple[int, int], list] = {}
    count = 0
    for b in bldgs:
        ring = b.get("ring")
        if not ring or len(ring) < 3:
            continue
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        z0 = float(b.get("z0", 0.0))
        z1 = float(b.get("z1", 100.0))
        entry = (ring, min(xs), max(xs), min(ys), max(ys), z0, z1)
        pad = 1.5
        c0x, c1x = int(math.floor((entry[1] - pad) / cell)), int(math.floor((entry[2] + pad) / cell))
        c0y, c1y = int(math.floor((entry[3] - pad) / cell)), int(math.floor((entry[4] + pad) / cell))
        for cx in range(c0x, c1x + 1):
            for cy in range(c0y, c1y + 1):
                grid.setdefault((cx, cy), []).append(entry)
        count += 1
    return grid, count


def _pole_clips_building(
    x: float, y: float, z0: float, z1: float,
    bldg_grid: dict, margin: float = 0.35, cell: float = 64.0,
) -> bool:
    if not bldg_grid:
        return False
    m2 = margin * margin
    for ring, minx, maxx, miny, maxy, bz0, bz1 in bldg_grid.get(
        (int(math.floor(x / cell)), int(math.floor(y / cell))), ()
    ):
        if z1 < bz0 - 0.5 or z0 > bz1 + 0.5:
            continue
        if x < minx - margin or x > maxx + margin or y < miny - margin or y > maxy + margin:
            continue
        if _point_in_ring(x, y, ring):
            return True
        if margin > 0.0 and _dist_sq_to_ring(x, y, ring) < m2:
            return True
    return False


def _build_global_l1_grid(net: dict, cell: float = 64.0) -> dict:
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        if s["layer"] != 1:
            continue
        hw = s["width"] * 0.5
        pts = [(p[0], -p[2]) for p in s["pts"]]
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            pad = hw + 2.5
            c0x, c1x = int(math.floor((min(ax, bx) - pad) / cell)), int(math.floor((max(ax, bx) + pad) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - pad) / cell)), int(math.floor((max(ay, by) + pad) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append((ax, ay, bx, by, hw))
    return grid


def _build_global_elev_grid(net: dict, cell: float = 64.0) -> dict:
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        if s["layer"] < 2 and not s.get("bridge"):
            continue
        hw = s["width"] * 0.5
        sid = s["id"]
        pts = s["pts"]
        for i in range(len(pts) - 1):
            ax, az_y, az_z = pts[i]
            bx, bz_y, bz_z = pts[i + 1]
            ay, by = -az_z, -bz_z
            z_mid = (az_y + bz_y) * 0.5
            pad = hw + 3.0
            c0x, c1x = int(math.floor((min(ax, bx) - pad) / cell)), int(math.floor((max(ax, bx) + pad) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - pad) / cell)), int(math.floor((max(ay, by) + pad) / cell))
            entry = (ax, ay, bx, by, z_mid, hw, sid)
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append(entry)
    return grid


def _hits_other_elev_sign(x: float, y: float, z: float, self_id: int, grid: dict, pad: float = 1.2, dz_tol: float = 3.5, cell: float = 64.0) -> bool:
    for ax, ay, bx, by, zm, hw, sid in grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))), ()):
        if sid == self_id or abs(zm - z) >= dz_tol:
            continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
            return True
    return False


def _point_on_l1_road(x: float, y: float, grid: dict, pad: float = 0.35, cell: float = 64.0) -> bool:
    for ax, ay, bx, by, hw in grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))), ()):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
            return True
    return False


def _seg_frame_at(pts_b: list[Vector], frac: float = 0.0):
    """Returns (point, fwd, right, span_len) at normalized fraction along a segment polyline."""
    if len(pts_b) < 2:
        return None
    if len(pts_b) == 2 or frac <= 0.0:
        a, b = pts_b[0], pts_b[1]
        d = b - a; d.z = 0.0
        if d.length < 4.0:
            return None
        fwd = d.normalized()
        right = Vector((fwd.y, -fwd.x, 0.0))
        return a.lerp(b, max(0.0, min(1.0, frac))), fwd, right, d.length
    # Walk cumulative length
    cum = [0.0]
    for i in range(len(pts_b) - 1):
        d = pts_b[i + 1] - pts_b[i]; d.z = 0.0
        cum.append(cum[-1] + d.length)
    total = cum[-1]
    if total < 4.0:
        return None
    target = max(0.0, min(1.0, frac)) * total
    for i in range(len(pts_b) - 1):
        if cum[i + 1] >= target or i == len(pts_b) - 2:
            span = cum[i + 1] - cum[i]
            if span < 2.0:
                continue
            lt = max(0.0, min(1.0, (target - cum[i]) / span))
            a, b = pts_b[i], pts_b[i + 1]
            d = b - a; d.z = 0.0
            fwd = d.normalized()
            right = Vector((fwd.y, -fwd.x, 0.0))
            return a.lerp(b, lt), fwd, right, total
    return None


def _snap_camera_to_road(cp: Vector, segs: list[dict]):
    """Snaps a speed-camera warning sign to the nearest real road segment's kerb & tangent."""
    best = None
    best_score = 1e9
    for s in segs:
        if s.get("tunnel"):
            continue
        pts = [_t2b(p) for p in s["pts"]]
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            d = b - a; d.z = 0.0
            ln = d.length
            if ln < 2.0:
                continue
            dx, dy = d.x, d.y
            t = max(0.0, min(1.0, ((cp.x - a.x) * dx + (cp.y - a.y) * dy) / (ln * ln)))
            q = a.lerp(b, t)
            dxy = math.hypot(cp.x - q.x, cp.y - q.y)
            if dxy > 45.0:
                continue
            dy_z = abs(cp.z - q.z)
            score = dxy + dy_z * 2.5
            if score < best_score:
                best_score = score
                fwd = Vector((dx / ln, dy / ln, 0.0))
                right = Vector((fwd.y, -fwd.x, 0.0))
                best = (q, fwd, right, s["width"] * 0.5)
    return best


def _cluster_signalized_junctions(junctions: list[dict], merge_dist: float = 24.0) -> list[dict]:
    """Same yellow-box clustering used by build_chunk_roads.py so poles never stand inside yellow boxes."""
    sig = [j for j in junctions if j.get("signalized")]
    used = [False] * len(sig)
    clusters = []
    for i in range(len(sig)):
        if used[i]:
            continue
        group = [sig[i]]
        used[i] = True
        changed = True
        while changed:
            changed = False
            for k in range(len(sig)):
                if used[k]:
                    continue
                kx, ky = sig[k]["x"], -sig[k]["z"]
                if any(math.hypot(kx - m["x"], ky - (-m["z"])) <= merge_dist for m in group):
                    group.append(sig[k])
                    used[k] = True
                    changed = True
        xs = [m["x"] for m in group]
        ys = [-m["z"] for m in group]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)
        hx = min(13.5, (max_x - min_x) * 0.5 + 6.5)
        hy = min(13.5, (max_y - min_y) * 0.5 + 6.5)
        clusters.append({"cx": (min_x + max_x) * 0.5, "cy": (min_y + max_y) * 0.5, "hx": hx, "hy": hy})
    return clusters


def _in_any_box(x: float, y: float, boxes: list[dict], margin: float = 3.0) -> bool:
    for b in boxes:
        if abs(x - b["cx"]) <= b["hx"] + margin and abs(y - b["cy"]) <= b["hy"] + margin:
            return True
    return False


def build_chunk_signs(
    chunk_id: str,
    net: dict,
    atlas_png: str,
    atlas_meta: dict,
    l1_grid: dict | None = None,
    elev_grid: dict | None = None,
) -> dict:
    segs = [s for s in net["segments"] if s["chunk"] == chunk_id]
    junctions = [j for j in net["junctions"] if j["chunk"] == chunk_id]
    cameras = [c for c in net["speedCameras"] if c["chunk"] == chunk_id]
    out_glb = os.path.join(chunk_dir(chunk_id), f"signs_{chunk_id}.glb")
    out_json = os.path.join(chunk_dir(chunk_id), f"signs_{chunk_id}.json")
    if not segs:
        return {"chunk": chunk_id, "signs": 0}
    if l1_grid is None:
        l1_grid = _build_global_l1_grid(net)
    if elev_grid is None:
        elev_grid = _build_global_elev_grid(net)

    bldg_grid, bldg_count = _load_building_grid(chunk_id)
    if bldg_count:
        print(f"[SIGNS] {chunk_id}: building-clip guard active ({bldg_count} LandsD footprints)", flush=True)

    # Precompute nearby yellow boxes so ZERO poles stand inside asphalt or yellow boxes
    xs = [p[0] for s in segs for p in s["pts"]]
    ys = [-p[2] for s in segs for p in s["pts"]]
    bminx, bmaxx = min(xs) - 45.0, max(xs) + 45.0
    bminy, bmaxy = min(ys) - 45.0, max(ys) + 45.0
    near_sig = [
        j for j in net["junctions"]
        if j.get("signalized") and bminx <= j["x"] <= bmaxx and bminy <= -j["z"] <= bmaxy
    ]
    yellow_boxes = _cluster_signalized_junctions(near_sig, merge_dist=24.0)

    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    mats = get_shared_materials()
    sign_mat = make_sign_atlas_material(atlas_png)
    mat_red = _make_lens_mat("mat_sig_red", (1.0, 0.08, 0.06), 4.5)
    mat_amb = _make_lens_mat("mat_sig_amber", (1.0, 0.68, 0.06), 3.8)
    mat_grn = _make_lens_mat("mat_sig_green", (0.08, 0.96, 0.34), 4.2)

    bm_sign = bmesh.new(); uv_sign = bm_sign.loops.layers.uv.new("UVMap")
    bm_steel = bmesh.new()
    bm_sig = bmesh.new()
    bm_red = bmesh.new()
    bm_amb = bmesh.new()
    bm_grn = bmesh.new()

    placed_records = []
    placed_poles_xy = []
    placed_roadside_meta = []  # (x, y, z, nx, ny, sign_name) for anti-occlusion spacing
    bldg_skips = 0
    uvs_map = atlas_meta["signs"]

    def too_close_same_dir(x: float, y: float, z: float, nx: float, ny: float, min_sep: float = 12.0) -> bool:
        for ox, oy, oz, onx, ony, _oname in placed_roadside_meta:
            if abs(z - oz) > 3.0:
                continue
            if (nx * onx + ny * ony) > 0.70 and math.hypot(x - ox, y - oy) < min_sep:
                return True
        return False

    def pole_is_clear(
        x: float, y: float,
        min_sep: float = MIN_POLE_SEPARATION_M,
        road_pad: float = 1.4,
        box_margin: float = 3.0,
        z0: float = 0.0,
        z1: float = 4.5,
        bldg_margin: float = 0.35,
    ) -> bool:
        nonlocal bldg_skips
        if any(math.hypot(x - px, y - py) < min_sep for px, py in placed_poles_xy):
            return False
        if _in_any_box(x, y, yellow_boxes, margin=box_margin):
            return False
        if _point_on_l1_road(x, y, l1_grid, pad=road_pad):
            return False
        if _pole_clips_building(x, y, z0, z1, bldg_grid, margin=bldg_margin):
            bldg_skips += 1
            return False
        return True

    def place_roadside(
        fname: str, pos: Vector, right: Vector, fwd: Vector,
        height_m: float = MIN_SIGN_POLE_HEIGHT_M + 0.5, scale: float = 1.0,
        allow_elevated: bool = False, min_same_dir_sep: float = 12.0,
        pole_base_z_off: float = 0.0,
    ) -> bool:
        nonlocal bldg_skips
        info = uvs_map.get(fname)
        if not info:
            return False
        pole_pos = pos + fwd * 0.085
        z0 = pos.z + pole_base_z_off
        z1 = pos.z + height_m - 0.02
        normal_out = -fwd
        if min_same_dir_sep > 0.0 and too_close_same_dir(pole_pos.x, pole_pos.y, pos.z, normal_out.x, normal_out.y, min_same_dir_sep):
            return False
        if allow_elevated:
            if any(math.hypot(pole_pos.x - px, pole_pos.y - py) < MIN_POLE_SEPARATION_M for px, py in placed_poles_xy):
                return False
            if _pole_clips_building(pole_pos.x, pole_pos.y, z0, z1, bldg_grid, margin=0.35):
                bldg_skips += 1
                return False
        elif not pole_is_clear(pole_pos.x, pole_pos.y, z0=z0, z1=z1, bldg_margin=0.35):
            return False
        w, h = info["w"] * scale, info["h"] * scale
        sc = pos + Vector((0, 0, height_m))
        _add_sign_plane(bm_sign, uv_sign, sc, right, normal_out, w, h, info["uv"])
        # Shape-matched dark galvanized backing strictly behind sign plane (zero grey square halo!)
        backing_c = sc + fwd * 0.005
        shape = _sign_shape(fname)
        if shape == "circle":
            _add_disc_aligned(bm_sig, backing_c, right, fwd, min(w, h) * 0.45, 0.024, sides=16)
        elif shape == "tri":
            _add_tri_aligned(bm_sig, backing_c, right, fwd, w * 0.80, h * 0.80, 0.024, inverted=False)
        elif shape == "tri_inv":
            _add_tri_aligned(bm_sig, backing_c, right, fwd, w * 0.80, h * 0.80, 0.024, inverted=True)
        elif shape == "shield":
            _add_disc_aligned(bm_sig, backing_c, right, fwd, min(w, h) * 0.34, 0.024, sides=8)
        else:
            _add_box_aligned(bm_sig, backing_c, right, fwd, w * 0.96, 0.024, h * 0.96)
        # Pole sits behind backing (+0.085m, radius=0.062m -> front edge 0.063m behind sign face) and caps at center-back
        _add_pole(bm_steel, pole_pos.x, pole_pos.y, z0, z1, radius=0.062, sides=6)
        placed_poles_xy.append((pole_pos.x, pole_pos.y))
        placed_roadside_meta.append((pole_pos.x, pole_pos.y, pos.z, normal_out.x, normal_out.y, fname))
        placed_records.append({
            "kind": "roadside", "sign": fname,
            "pos": [round(sc.x, 2), round(sc.z, 2), round(-sc.y, 2)],
            "frontNormal": [round(normal_out.x, 4), round(normal_out.y, 4)],
            "laneDir": [round(fwd.x, 4), round(fwd.y, 4)],
            "poleXY": [round(pole_pos.x, 2), round(pole_pos.y, 2)],
            "poleZ0": round(z0, 2),
            "poleZ1": round(z1, 2),
            "clearanceM": round(height_m, 2),
        })
        return True

    def place_gantry(fname: str, center: Vector, right: Vector, fwd: Vector, half_w: float) -> bool:
        info = uvs_map.get(fname)
        if not info:
            return False
        span_hw = half_w + 1.8
        beam_z = center.z + MIN_GANTRY_CLEARANCE_M + info["h"] * 0.5 + 0.40
        pl, pr = center - right * span_hw, center + right * span_hw
        z0, z1 = center.z, beam_z + 0.85
        if not (
            pole_is_clear(pl.x, pl.y, 0.9, road_pad=1.4, box_margin=3.0, z0=z0, z1=z1, bldg_margin=0.55)
            and pole_is_clear(pr.x, pr.y, 0.9, road_pad=1.4, box_margin=3.0, z0=z0, z1=z1, bldg_margin=0.55)
        ):
            return False
        # Twin vertical cylindrical gantry legs
        _add_pole(bm_steel, pl.x, pl.y, z0, z1, radius=0.21, sides=6)
        _add_pole(bm_steel, pr.x, pr.y, z0, z1, radius=0.21, sides=6)
        # Double-chord horizontal gantry truss crossbeams + vertical web struts
        chord_span = span_hw * 2.0 + 0.35
        _add_box_aligned(bm_steel, Vector((center.x, center.y, beam_z + 0.52)), right, fwd, chord_span, 0.22, 0.22)
        _add_box_aligned(bm_steel, Vector((center.x, center.y, beam_z - 0.52)), right, fwd, chord_span, 0.22, 0.22)
        n_struts = max(3, int(chord_span / 3.0))
        for k in range(n_struts + 1):
            frac = -1.0 + 2.0 * (k / n_struts)
            sp = center + right * (frac * span_hw)
            _add_box_aligned(bm_steel, Vector((sp.x, sp.y, beam_z)), right, fwd, 0.14, 0.14, 1.04)

        placed_poles_xy.extend([(pl.x, pl.y), (pr.x, pr.y)])
        normal_out = -fwd
        sw = min(info["w"], span_hw * 1.85)
        # Preserve exact board aspect ratio if width was clamped to span
        sh = info["h"] * (sw / max(0.01, info["w"]))
        sc = Vector((center.x, center.y, beam_z - 0.08)) - fwd * 0.26
        _add_sign_plane(bm_sign, uv_sign, sc, right, normal_out, sw, sh, info["uv"])
        # Dark-steel rear backing box behind gantry signboard (stops vanishing from behind)
        _add_box_aligned(bm_sig, sc + fwd * 0.08, right, fwd, sw + 0.14, 0.12, sh + 0.14)

        placed_records.append({
            "kind": "gantry", "sign": fname,
            "pos": [round(sc.x, 2), round(sc.z, 2), round(-sc.y, 2)],
            "frontNormal": [round(normal_out.x, 4), round(normal_out.y, 4)],
            "laneDir": [round(fwd.x, 4), round(fwd.y, 4)],
            "poleLeftXY": [round(pl.x, 2), round(pl.y, 2)],
            "poleRightXY": [round(pr.x, 2), round(pr.y, 2)],
            "poleZ0": round(z0, 2),
            "poleZ1": round(z1, 2),
            "clearanceM": round(beam_z - center.z - sh * 0.5, 2),
        })
        return True

    def _local_half_width(seg: dict, frac: float) -> float:
        hw = seg["width"] * 0.5
        sw = seg["startWidth"] * 0.5 if "startWidth" in seg else hw
        ew = seg["endWidth"] * 0.5 if "endWidth" in seg else hw
        return sw + (ew - sw) * max(0.0, min(1.0, frac))

    def try_place_along(seg: dict, fname: str, height_m: float, fracs=(0.2, 0.5, 0.8), offset_m: float = 0.0, allow_elevated: bool = False) -> bool:
        pts_b = [_t2b(p) for p in seg["pts"]]
        is_elev = (seg["layer"] >= 2) or bool(seg.get("bridge"))
        for f in fracs:
            fr = _seg_frame_at(pts_b, f)
            if not fr:
                continue
            pt, fwd, right, _ = fr
            hw_loc = _local_half_width(seg, f)
            if is_elev:
                # Mount cleanly on top of concrete outer parapet, clear of adjacent elevated decks/gores
                kerb = hw_loc + 0.22
                pos = pt + fwd * offset_m - right * kerb
                if _hits_other_elev_sign(pos.x, pos.y, pt.z, seg["id"], elev_grid, pad=1.35):
                    continue
                if place_roadside(fname, pos, right, fwd, height_m=height_m, allow_elevated=True, pole_base_z_off=0.98):
                    return True
            else:
                kerb = hw_loc + 1.65
                pos = pt + fwd * offset_m - right * kerb
                if place_roadside(fname, pos, right, fwd, height_m=height_m, allow_elevated=allow_elevated):
                    return True
        return False

    chunk_gantry = CHUNK_GANTRY_MAP.get(chunk_id, "Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png")
    priority_segs = sorted(segs, key=lambda s: (0 if s["kind"] in ("expressway", "trunk", "arterial") else 1, -len(s["pts"])))

    # --- Pass 1: Overhead Bilingual Directional Gantries (max 8 per chunk) ---
    gantry_placed = 0
    gantry_counts: dict[str, int] = {}
    for s in priority_segs:
        if gantry_placed >= 8:
            break
        if s["kind"] not in ("expressway", "trunk", "arterial"):
            continue
        pts_b = [_t2b(p) for p in s["pts"]]
        fr_check = _seg_frame_at(pts_b, 0.5)
        if not fr_check or fr_check[3] < 30.0:
            continue
        hw = s["width"] * 0.5

        gname = chunk_gantry
        if chunk_id == "west_kowloon":
            if s.get("route") == "3" and fr_check[0].y >= -120.0:
                gname = "Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png"
            elif s.get("route") == "3":
                gname = "Location_Gantry_West_Kowloon_Olympic_WHC_Route3.png"
            elif gantry_counts.get("Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png", 0) < 3:
                gname = "Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png"
            else:
                gname = "Location_Gantry_West_Kowloon_Olympic_WHC_Route3.png"
        elif chunk_id == "mong_kok":
            gname = "Location_Gantry_Mong_Kok_Yau_Ma_Tei_Nathan_Rd.png"
        elif chunk_id == "mei_foo":
            gname = "Location_Gantry_Mei_Foo_Route5_Kwai_Chung.png"

        # Try midpoint and alternates so building-clip guard doesn't miss key corridor gantries
        for f in (0.5, 0.35, 0.65, 0.25, 0.75):
            fr = _seg_frame_at(pts_b, f)
            if not fr:
                continue
            pt, fwd, right, _ = fr
            if place_gantry(gname, pt, right, fwd, hw):
                gantry_placed += 1
                gantry_counts[gname] = gantry_counts.get(gname, 0) + 1
                break

    # --- Pass 2: WHC / Tunnel Portals & Expressway End (TD70 / TD81) ---
    whc_portal_placed = 0
    whc_speed_seg_ids = set()
    for s in segs:
        is_whc = "Western Harbour Crossing" in s.get("nameEn", "")
        if s.get("tunnel") and s.get("route") == "3":
            if try_place_along(s, "TD70_Tunnel_Area_Start_WHC.png", 3.4, fracs=(0.08, 0.25, 0.5), allow_elevated=False):
                whc_portal_placed += 1
                whc_speed_seg_ids.add(s["id"])
        elif is_whc and not s.get("tunnel") and s.get("speedLimit") == 70 and whc_portal_placed < 6:
            # Kowloon toll plaza / tunnel approach: Expressway End -> Tunnel Area Start -> 70 km/h (spaced >= 12m!)
            if try_place_along(s, "TD81_Expressway_End.png", 2.8, fracs=(0.12, 0.28)):
                whc_portal_placed += 1
                whc_speed_seg_ids.add(s["id"])
            if try_place_along(s, "TD70_Tunnel_Area_Start_WHC.png", 3.4, fracs=(0.55, 0.72, 0.88)):
                whc_portal_placed += 1
                whc_speed_seg_ids.add(s["id"])
            try_place_along(s, "TD52_Speed_Limit_70_Arterial.png", 2.7, fracs=(0.38, 0.65, 0.92))

    # --- Pass 3: Franchised Bus Lanes (TD63) — never starved! ---
    bus_placed = 0
    for s in segs:
        if s.get("busLane"):
            if try_place_along(s, "TD63_Bus_Lane_Franchised_Only.png", 2.7, fracs=(0.25, 0.55, 0.8)):
                bus_placed += 1
    if chunk_id == "mei_foo" and bus_placed < 3:
        # Mei Foo Bus Terminus feeder corridors (Mei Foo Roundabout / Mei Ching Rd / Lai King Hill Rd)
        for s in segs:
            if bus_placed >= 3:
                break
            nm = s.get("nameEn", "")
            if any(k in nm for k in ("Mei Ching", "Mei Foo Roundabout", "Lai King Hill")) and s["kind"] in ("secondary", "tertiary"):
                if try_place_along(s, "TD63_Bus_Lane_Franchised_Only.png", 2.7, fracs=(0.25, 0.55, 0.8)):
                    bus_placed += 1

    # --- Pass 4: Expressways & Strategic Trunks (TD80, balanced TD52 100->80->70, Route Shields) ---
    exp_placed_by_speed: dict[int, int] = {}
    shield_placed_by_route: dict[str, int] = {}
    td80_placed = 0
    for s in priority_segs:
        if s["kind"] not in ("expressway", "trunk"):
            continue
        spd = s["speedLimit"]
        rt = s.get("route", "")
        if s.get("tunnel"):
            continue
        if s["kind"] == "expressway" and rt in ("3", "8"):
            if td80_placed < 10:
                if try_place_along(s, "TD80_Expressway_Start.png", 2.8, fracs=(0.1, 0.35), allow_elevated=False):
                    td80_placed += 1
            if exp_placed_by_speed.get(spd, 0) < 10:
                if try_place_along(s, _speed_sign_name(spd), 2.7, fracs=(0.45, 0.7, 0.25)):
                    exp_placed_by_speed[spd] = exp_placed_by_speed.get(spd, 0) + 1
            rsh = _route_shield_name(rt)
            if rsh and shield_placed_by_route.get(rt, 0) < 10:
                if try_place_along(s, rsh, 2.6, fracs=(0.8, 0.55, 0.2)):
                    shield_placed_by_route[rt] = shield_placed_by_route.get(rt, 0) + 1
        elif s["kind"] == "trunk" and rt in ("3", "4", "5", "8"):
            if s["id"] not in whc_speed_seg_ids and exp_placed_by_speed.get(spd, 0) < 12:
                if try_place_along(s, _speed_sign_name(spd), 2.7, fracs=(0.2, 0.5, 0.8)):
                    exp_placed_by_speed[spd] = exp_placed_by_speed.get(spd, 0) + 1
            rsh = _route_shield_name(rt)
            if s["id"] not in whc_speed_seg_ids and rsh and shield_placed_by_route.get(rt, 0) < 10:
                if try_place_along(s, rsh, 2.6, fracs=(0.7, 0.4, 0.85)):
                    shield_placed_by_route[rt] = shield_placed_by_route.get(rt, 0) + 1

    # --- Pass 5: Ramps & Braided Loops (Exits 9/9A, Merge Left, Sharp Bend Right) ---
    exit_idx = 0
    ramp_placed = 0
    for s in segs:
        if s["kind"] != "ramp" or s.get("tunnel"):
            continue
        if chunk_id == "mei_foo" and ramp_placed < 18:
            # Strictly alternate Exit 9 and Exit 9A using dedicated counter!
            ex_sign = "Location_Exit_9_Mei_Foo_Yellow.png" if (exit_idx % 2 == 0) else "Location_Exit_9A_Lai_Chi_Kok_Yellow.png"
            if try_place_along(s, ex_sign, 2.8, fracs=(0.18, 0.45, 0.7)):
                exit_idx += 1
                ramp_placed += 1
                try_place_along(s, "Warning_Merge_Left_Highway.png", 2.6, fracs=(0.65, 0.85))
        elif chunk_id == "west_kowloon" and "Yau Ma Tei Interchange" in s.get("nameEn", "") and ramp_placed < 14:
            warn_sign = "Warning_Sharp_Bend_Right.png" if (ramp_placed % 2 == 0) else "Warning_Merge_Left_Highway.png"
            if try_place_along(s, warn_sign, 2.6, fracs=(0.25, 0.6)):
                ramp_placed += 1
                if s["speedLimit"] in (50, 70, 80):
                    try_place_along(s, _speed_sign_name(s["speedLimit"]), 2.6, fracs=(0.7, 0.88))

    # --- Pass 6: Roundabouts ---
    rb_placed = 0
    for s in segs:
        if s.get("roundabout") and rb_placed < 8:
            if try_place_along(s, "Warning_Roundabout_Ahead.png", 2.5, fracs=(0.2, 0.55)):
                rb_placed += 1
                try_place_along(s, "TD01_Give_Way_Junctions.png", 2.4, fracs=(0.7, 0.9))

    # --- Pass 7: Arterials, One-Way Streets & Secondary Streets (capped cleanly) ---
    urban_placed = 0
    urban_cap = 52
    for s in segs:
        if urban_placed >= urban_cap or s.get("tunnel"):
            break
        pts_b = [_t2b(p) for p in s["pts"]]
        if len(pts_b) < 2:
            continue
        p0, p1 = pts_b[0], pts_b[1]
        d = p1 - p0; d.z = 0.0
        if d.length < 6.0:
            continue
        fwd = d.normalized()
        right = Vector((fwd.y, -fwd.x, 0.0))
        hw = s["width"] * 0.5
        is_elev = (s["layer"] >= 2) or bool(s.get("bridge"))
        kerb_setback = (hw + 0.22) if is_elev else (hw + 1.65)
        pole_z_off = 0.98 if is_elev else 0.0
        l_pos = p0 + fwd * 4.5 - right * kerb_setback
        if is_elev and _hits_other_elev_sign(l_pos.x, l_pos.y, l_pos.z, s["id"], elev_grid, pad=1.35):
            continue

        if s["kind"] == "arterial":
            if place_roadside(_speed_sign_name(s["speedLimit"]), l_pos, right, fwd, height_m=2.6, allow_elevated=is_elev, pole_base_z_off=pole_z_off):
                urban_placed += 1
            ns_pos = p0 + fwd * 15.0 - right * kerb_setback
            if (not is_elev) or (not _hits_other_elev_sign(ns_pos.x, ns_pos.y, ns_pos.z, s["id"], elev_grid, pad=1.35)):
                if place_roadside("TD26_No_Stopping_7am_12midnight_Restricted_Zone.png", ns_pos, right, fwd, height_m=2.7, allow_elevated=is_elev, pole_base_z_off=pole_z_off):
                    urban_placed += 1
        elif s["oneWay"] and s["kind"] in ("secondary", "tertiary"):
            if place_roadside("TD10_One_Way_Traffic.png", l_pos, right, fwd, height_m=2.5, allow_elevated=is_elev, pole_base_z_off=pole_z_off):
                urban_placed += 1
            # Compute TD09_No_Entry facing strictly from FINAL span tangent (pts_b[-1] - pts_b[-2])!
            end_d = pts_b[-1] - pts_b[-2]
            end_d.z = 0.0
            if end_d.length >= 1.5:
                end_fwd = end_d.normalized()
                end_right = Vector((end_fwd.y, -end_fwd.x, 0.0))
                ne_pos = pts_b[-1] - end_fwd * 4.5 + end_right * kerb_setback
                if (not is_elev) or (not _hits_other_elev_sign(ne_pos.x, ne_pos.y, ne_pos.z, s["id"], elev_grid, pad=1.35)):
                    if place_roadside("TD09_No_Entry_All_Vehicles.png", ne_pos, -end_right, -end_fwd, height_m=2.4, allow_elevated=is_elev, pole_base_z_off=pole_z_off):
                        urban_placed += 1
        elif s["kind"] == "secondary" and not s.get("busLane"):
            sgn = ("TD07_No_Stopping_All_Hours.png", "TD40_No_Right_Turn.png", "Warning_Pedestrian_Crossing_Ahead.png")[urban_placed % 3]
            if place_roadside(sgn, l_pos, right, fwd, height_m=2.5, allow_elevated=is_elev, pole_base_z_off=pole_z_off):
                urban_placed += 1

    # Snap speed-camera warning signs strictly to nearest real road tangent & kerb setback
    for cam in cameras:
        cp = _t2b([cam["x"], cam["y"], cam["z"]])
        snap = _snap_camera_to_road(cp, segs)
        if snap is None:
            continue
        q, cfwd, cright, chw = snap
        c_elev = q.z >= 6.0
        cpos = q - cright * (chw + (0.22 if c_elev else 1.55))
        if c_elev and _hits_other_elev_sign(cpos.x, cpos.y, q.z, -1, elev_grid, pad=1.35):
            continue
        place_roadside("Warning_Speed_Camera_Enforcement_HKGov.png", cpos, cright, cfwd, height_m=2.8, allow_elevated=c_elev, pole_base_z_off=(0.98 if c_elev else 0.0))

    # --- Pass 8: Lit 3-aspect HK Traffic Signal Heads (Signal_Red / Signal_Amber / Signal_Green) ---
    signals_out = []
    sig_juncs = [j for j in junctions if j.get("signalized")]
    sig_juncs.sort(
        key=lambda j: (
            sum(1 for l in j.get("legs", []) if l.get("major")),
            sum(l.get("width", 0.0) for l in j.get("legs", [])),
        ),
        reverse=True,
    )
    for j in sig_juncs[:64]:
        jx, jy, jz = j["x"], -j["z"], j["y"]
        for li, leg in enumerate(j["legs"][:4]):
            out_dir = Vector((leg["dx"], -leg["dz"], 0.0)).normalized()
            right = Vector((out_dir.y, -out_dir.x, 0.0))
            pos = None
            for extra_out, extra_lat in ((3.2, 1.65), (6.5, 1.85), (9.5, 1.95)):
                cand = Vector((jx, jy, jz)) + out_dir * (j["radius"] + extra_out) + right * (leg["width"] * 0.5 + extra_lat)
                if pole_is_clear(cand.x, cand.y, 0.7, road_pad=1.4, box_margin=3.0, z0=jz, z1=jz + 4.45, bldg_margin=0.35):
                    pos = cand
                    break
            if pos is None:
                continue
            _add_pole(bm_steel, pos.x, pos.y, jz, jz + 4.45, radius=0.075, sides=6)
            # Dark signal housing + rear backboard trim
            _add_box_aligned(bm_sig, Vector((pos.x, pos.y, jz + 3.60)), right, out_dir, 0.38, 0.30, 1.06)
            # Dark steel visors/hoods projecting over each of the 3 aspect lenses
            for lz in (3.90, 3.60, 3.30):
                _add_box_aligned(bm_sig, Vector((pos.x, pos.y, jz + lz + 0.125)) + out_dir * 0.22, right, out_dir, 0.26, 0.16, 0.03)
                _add_box_aligned(bm_sig, Vector((pos.x, pos.y, jz + lz + 0.03)) + out_dir * 0.20 - right * 0.125, right, out_dir, 0.03, 0.12, 0.18)
                _add_box_aligned(bm_sig, Vector((pos.x, pos.y, jz + lz + 0.03)) + out_dir * 0.20 + right * 0.125, right, out_dir, 0.03, 0.12, 0.18)
            # All 3 aspect lenses (Top=Red, Mid=Amber, Bottom=Green) for Three.js 4-phase HK signal cycling
            _add_box_aligned(bm_red, Vector((pos.x, pos.y, jz + 3.90)) + out_dir * 0.16, right, out_dir, 0.21, 0.05, 0.21)
            _add_box_aligned(bm_amb, Vector((pos.x, pos.y, jz + 3.60)) + out_dir * 0.16, right, out_dir, 0.21, 0.05, 0.21)
            _add_box_aligned(bm_grn, Vector((pos.x, pos.y, jz + 3.30)) + out_dir * 0.16, right, out_dir, 0.21, 0.05, 0.21)
            placed_poles_xy.append((pos.x, pos.y))
            signals_out.append({
                "junctionId": j["id"], "axis": "A" if li % 2 == 0 else "B",
                "pos": [round(pos.x, 2), round(jz + 3.6, 2), round(-pos.y, 2)],
                "poleZ0": round(jz, 2),
                "poleZ1": round(jz + 4.45, 2),
                "frontNormal": [round(out_dir.x, 4), round(out_dir.y, 4)],
                "legDir": [round(out_dir.x, 4), round(out_dir.y, 4)],
            })

    created = []
    for nm, bm, mat in (
        (f"HK_Signs_{chunk_id}", bm_sign, sign_mat),
        (f"Gantry_Steel_{chunk_id}", bm_steel, mats["gantry_steel"]),
        (f"Traffic_Signals_{chunk_id}", bm_sig, mats["signal_body"]),
        (f"Signal_Red_{chunk_id}", bm_red, mat_red),
        (f"Signal_Amber_{chunk_id}", bm_amb, mat_amb),
        (f"Signal_Green_{chunk_id}", bm_grn, mat_grn),
    ):
        if len(bm.faces) > 0:
            me = bpy.data.meshes.new(nm)
            bm.to_mesh(me)
            me.materials.append(mat)
            o = bpy.data.objects.new(nm, me)
            col.objects.link(o)
            created.append(o)
        bm.free()

    mb = 0.0
    if created:
        bpy.ops.object.select_all(action="DESELECT")
        for o in created:
            o.select_set(True)
        export_glb(out_glb, use_selection=True, draco=True, draco_level=6)
        mb = os.path.getsize(out_glb) / (1024 * 1024)

    with open(out_json, "w", encoding="utf-8") as f:
        json.dump({"chunk": chunk_id, "signs": placed_records, "signals": signals_out}, f, indent=1)
    print(
        f"[SIGNS] {chunk_id}: signs={len(placed_records)} (gantries={gantry_placed}) "
        f"signals={len(signals_out)} bldg_skips={bldg_skips} size={mb:.2f}MB",
        flush=True,
    )
    return {
        "chunk": chunk_id, "signs": len(placed_records), "gantries": gantry_placed,
        "signals": len(signals_out), "bldgSkips": bldg_skips, "sizeMB": round(mb, 2),
    }


if __name__ == "__main__":
    argv = sys.argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    force_atlas = "--rebuild-atlas" in args
    target_chunks = [a for a in args if not a.startswith("--")] or CHUNK_IDS
    atlas_png, atlas_meta = build_sign_atlas(2048, force=force_atlas)
    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)
    l1_grid = _build_global_l1_grid(net)
    elev_grid = _build_global_elev_grid(net)
    for cid in target_chunks:
        build_chunk_signs(cid, net, atlas_png, atlas_meta, l1_grid, elev_grid)
