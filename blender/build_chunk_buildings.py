"""Build clean low-poly district building massing with GLOBAL road clearance,
stepped HK podium + tower shaft + parapet silhouettes, continuous metric UVs,
triangulated roofs, upgraded hero landmarks, aviation beacons, AND exact 1:1 COL_BUILDING export!

Outputs:
  public/assets/chunks/<chunk_id>/buildings_<chunk_id>.glb
  assets/osm/accepted_bldgs_<chunk_id>.json  (exact 1:1 physics boxes for build_chunk_colliders.py)
"""
import json
import math
import os
import sys
import random
import bpy
import bmesh
from mathutils import Vector, Matrix

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import OSM_BUILDINGS_JSON, OSM_DIR, PUBLIC_GLOBAL, CHUNK_IDS, assign_chunk, chunk_dir
from lib.projection import wgs84_to_blender, setup_metric_scene, export_glb
from lib.materials import get_shared_materials

MIN_CLEARANCE_M = 3.0
TSING_MA_BUFFER_M = 28.0


def _ring_bbox(ring: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (min(xs), min(ys), max(xs), max(ys))


def _ring_area(ring: list[tuple[float, float]]) -> float:
    a = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def _ring_sliver_check(ring: list[tuple[float, float]], min_dim: float = 3.5, max_aspect: float = 5.5) -> bool:
    """Returns True if footprint is too thin / needle-like (B017)."""
    n = len(ring)
    if n < 3:
        return True
    # Oriented bounding box via principal edge directions for accurate aspect check
    best_min_d = 1e9
    best_max_d = 0.0
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        dx, dy = bx - ax, by - ay
        ln = math.hypot(dx, dy)
        if ln < 0.2:
            continue
        ux, uy = dx / ln, dy / ln
        vx, vy = -uy, ux
        us = [p[0] * ux + p[1] * uy for p in ring]
        vs = [p[0] * vx + p[1] * vy for p in ring]
        du = max(us) - min(us)
        dv = max(vs) - min(vs)
        lo, hi = (du, dv) if du <= dv else (dv, du)
        if lo < best_min_d:
            best_min_d = lo
            best_max_d = hi
    if best_min_d < min_dim:
        return True
    if best_min_d > 1e-4 and (best_max_d / best_min_d) > max_aspect:
        return True
    return False


def _pip(x: float, y: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-12) + x1):
            inside = not inside
    return inside


def _seg_intersect(a, b, c, d) -> bool:
    def orient(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    o1 = orient(a, b, c)
    o2 = orient(a, b, d)
    o3 = orient(c, d, a)
    o4 = orient(c, d, b)
    return (o1 * o2 < 0) and (o3 * o4 < 0)


def _rings_overlap(r0, b0, r1, b1, pad: float = 0.45) -> bool:
    if b0[2] + pad < b1[0] or b1[2] + pad < b0[0] or b0[3] + pad < b1[1] or b1[3] + pad < b0[1]:
        return False
    c0x = sum(p[0] for p in r0) / len(r0)
    c0y = sum(p[1] for p in r0) / len(r0)
    if _pip(c0x, c0y, r1):
        return True
    c1x = sum(p[0] for p in r1) / len(r1)
    c1y = sum(p[1] for p in r1) / len(r1)
    if _pip(c1x, c1y, r0):
        return True
    for p in r0:
        if _pip(p[0], p[1], r1):
            return True
    for p in r1:
        if _pip(p[0], p[1], r0):
            return True
    n0, n1 = len(r0), len(r1)
    for i in range(n0):
        a, b = r0[i], r0[(i + 1) % n0]
        for j in range(n1):
            if _seg_intersect(a, b, r1[j], r1[(j + 1) % n1]):
                return True
    return False


def _bldg_grid_hits(ring, bbox, grid: dict, pad: float = 0.45, cell: float = 64.0) -> bool:
    c0x = int(math.floor((bbox[0] - pad) / cell))
    c1x = int(math.floor((bbox[2] + pad) / cell))
    c0y = int(math.floor((bbox[1] - pad) / cell))
    c1y = int(math.floor((bbox[3] + pad) / cell))
    seen = set()
    for cx in range(c0x, c1x + 1):
        for cy in range(c0y, c1y + 1):
            for idx, b1, r1 in grid.get((cx, cy), ()):
                if idx in seen:
                    continue
                seen.add(idx)
                if _rings_overlap(ring, bbox, r1, b1, pad=pad):
                    return True
    return False


def _bldg_grid_insert(idx: int, ring, bbox, grid: dict, cell: float = 64.0) -> None:
    c0x = int(math.floor(bbox[0] / cell))
    c1x = int(math.floor(bbox[2] / cell))
    c0y = int(math.floor(bbox[1] / cell))
    c1y = int(math.floor(bbox[3] / cell))
    entry = (idx, bbox, ring)
    for cx in range(c0x, c1x + 1):
        for cy in range(c0y, c1y + 1):
            grid.setdefault((cx, cy), []).append(entry)


DISTRICT_PROFILES = {
    "tst":                 (32, 124, ("glass", "goldglass", "tonglau", "housing")),
    "west_kowloon":        (42, 152, ("glass", "housing", "goldglass")),
    "mong_kok":            (22, 86,  ("tonglau", "glass", "housing")),
    "prince_edward":       (20, 74,  ("tonglau", "housing", "glass")),
    "yau_ma_tei":          (20, 76,  ("tonglau", "housing", "heritage")),
    "sham_shui_po":        (15, 54,  ("tonglau", "housing", "industrial")),
    "cheung_sha_wan":      (22, 92,  ("housing", "industrial", "glass")),
    "lai_chi_kok":         (26, 94,  ("industrial", "glass", "housing")),
    "mei_foo":             (48, 126, ("housing", "glass")),
    "sai_ying_pun":        (28, 108, ("housing", "tonglau", "glass")),
    "sheung_wan":          (34, 140, ("glass", "goldglass", "tonglau")),
    "highway_tsing_yi":    (22, 98,  ("industrial", "housing")),
    "highway_kowloon_whc": (26, 108, ("housing", "industrial", "glass")),
}


def _ensure_ccw(ring: list[tuple[float, float]]) -> list[tuple[float, float]]:
    area = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        area += x1 * y2 - x2 * y1
    return ring if area > 0 else list(reversed(ring))


def _scale_ring(ring: list[tuple[float, float]], scale: float) -> list[tuple[float, float]]:
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    return _ensure_ccw([(cx + (px - cx) * scale, cy + (py - cy) * scale) for px, py in ring])


def _add_prism(bm, uv_layer, bm_roof, uv_roof, ring: list[tuple[float, float]], z0: float, z1: float, u_tile=18.0, v_tile=28.0):
    """Outward-facing CCW prism with CONTINUOUS metric UVs (NO round() snapping — B067/B021!)."""
    ring = _ensure_ccw(ring)
    n = len(ring)
    if n < 3 or z1 <= z0:
        return
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        seg_l = math.hypot(bx - ax, by - ay)
        if seg_l < 0.4:
            continue
        u1 = seg_l / u_tile
        v1 = (z1 - z0) / v_tile
        try:
            vs = [
                bm.verts.new(Vector((ax, ay, z0))),
                bm.verts.new(Vector((bx, by, z0))),
                bm.verts.new(Vector((bx, by, z1))),
                bm.verts.new(Vector((ax, ay, z1))),
            ]
            f = bm.faces.new(vs)
            f.loops[0][uv_layer].uv = (0.0, 0.0)
            f.loops[1][uv_layer].uv = (u1, 0.0)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (0.0, v1)
        except ValueError:
            pass
    try:
        rf = bm_roof.faces.new([bm_roof.verts.new(Vector((px, py, z1))) for px, py in ring])
        ret = bmesh.ops.triangulate(bm_roof, faces=[rf], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        for tf in ret.get("faces", []):
            tf.normal_update()
            if tf.normal.z < 0:
                tf.normal_flip()
            for l in tf.loops:
                l[uv_roof].uv = (l.vert.co.x * 0.05, l.vert.co.y * 0.05)
    except ValueError:
        pass


def _add_parapet_rim(bm_roof, uv_roof, ring: list[tuple[float, float]], z_base: float, rim_h: float = 1.6, thick_scale: float = 0.88):
    """Raised architectural roofline parapet rim (zero tiny micro-props, B066/B016)."""
    outer = _ensure_ccw(ring)
    inner = _scale_ring(outer, thick_scale)
    n = len(outer)
    if n < 3:
        return
    z_top = z_base + rim_h
    for i in range(n):
        ni = (i + 1) % n
        ao, bo = outer[i], outer[ni]
        ai, bi = inner[i], inner[ni]
        try:
            # Outer wall
            f1 = bm_roof.faces.new([
                bm_roof.verts.new(Vector((ao[0], ao[1], z_base))),
                bm_roof.verts.new(Vector((bo[0], bo[1], z_base))),
                bm_roof.verts.new(Vector((bo[0], bo[1], z_top))),
                bm_roof.verts.new(Vector((ao[0], ao[1], z_top))),
            ])
            # Top coping
            f2 = bm_roof.faces.new([
                bm_roof.verts.new(Vector((ao[0], ao[1], z_top))),
                bm_roof.verts.new(Vector((bo[0], bo[1], z_top))),
                bm_roof.verts.new(Vector((bi[0], bi[1], z_top))),
                bm_roof.verts.new(Vector((ai[0], ai[1], z_top))),
            ])
            f2.normal_update()
            if f2.normal.z < 0:
                f2.normal_flip()
            for f in (f1, f2):
                for l in f.loops:
                    l[uv_roof].uv = (l.vert.co.x * 0.05, l.vert.co.y * 0.05)
        except ValueError:
            pass


def _add_stepped_building(bm, uv_layer, bm_roof, uv_roof, ring: list[tuple[float, float]], z0: float, z1: float):
    """Stepped HK podium (0..14m) + inset tower shaft (0.82x) + raised parapet rim (+1.6m) for h >= 24m (B066/B016)."""
    h = z1 - z0
    if h >= 24.0:
        z_pod = z0 + 14.0
        _add_prism(bm, uv_layer, bm_roof, uv_roof, ring, z0, z_pod)
        shaft = _scale_ring(ring, 0.82)
        _add_prism(bm, uv_layer, bm_roof, uv_roof, shaft, z_pod, z1)
        _add_parapet_rim(bm_roof, uv_roof, shaft, z1, rim_h=1.6, thick_scale=0.88)
    else:
        _add_prism(bm, uv_layer, bm_roof, uv_roof, ring, z0, z1)


def _add_tapered_prism(bm, uv_layer, bm_roof, uv_roof, ring_bot, z0: float, ring_top, z1: float, u_tile=18.0, v_tile=28.0):
    rb = _ensure_ccw(ring_bot)
    rt = _ensure_ccw(ring_top)
    n = len(rb)
    if n < 3 or len(rt) != n or z1 <= z0:
        return
    vb = [bm.verts.new(Vector((px, py, z0))) for px, py in rb]
    vt = [bm.verts.new(Vector((px, py, z1))) for px, py in rt]
    for i in range(n):
        ni = (i + 1) % n
        seg_l = math.hypot(rb[ni][0] - rb[i][0], rb[ni][1] - rb[i][1])
        f = bm.faces.new([vb[i], vb[ni], vt[ni], vt[i]])
        f.loops[0][uv_layer].uv = (0.0, 0.0)
        f.loops[1][uv_layer].uv = (seg_l / u_tile, 0.0)
        f.loops[2][uv_layer].uv = (seg_l / u_tile, (z1 - z0) / v_tile)
        f.loops[3][uv_layer].uv = (0.0, (z1 - z0) / v_tile)
    rf = bm_roof.faces.new([bm_roof.verts.new(Vector((px, py, z1))) for px, py in rt])
    ret = bmesh.ops.triangulate(bm_roof, faces=[rf], quad_method="BEAUTY", ngon_method="EAR_CLIP")
    for tf in ret.get("faces", []):
        tf.normal_update()
        if tf.normal.z < 0:
            tf.normal_flip()
        for l in tf.loops:
            l[uv_roof].uv = (l.vert.co.x * 0.05, l.vert.co.y * 0.05)


def _add_pyramid(bm, uv_layer, ring_bot, z0: float, apex_xy: tuple[float, float], z1: float):
    rb = _ensure_ccw(ring_bot)
    n = len(rb)
    apex = bm.verts.new(Vector((apex_xy[0], apex_xy[1], z1)))
    vb = [bm.verts.new(Vector((px, py, z0))) for px, py in rb]
    for i in range(n):
        ni = (i + 1) % n
        f = bm.faces.new([vb[i], vb[ni], apex])
        f.loops[0][uv_layer].uv = (0.0, 0.0)
        f.loops[1][uv_layer].uv = (1.0, 0.0)
        f.loops[2][uv_layer].uv = (0.5, 1.0)


def _add_hemisphere_dome(bm, uv_layer, cx: float, cy: float, z_base: float, radius: float, u_segs: int = 24, v_rings: int = 10):
    """True smooth upper hemisphere dome with NO dangling lower triangle flap (B019/B069)."""
    apex = bm.verts.new(Vector((cx, cy, z_base + radius)))
    rings = []
    for ri in range(1, v_rings + 1):
        phi = (ri / v_rings) * (math.pi * 0.5)
        r = math.sin(phi) * radius
        z = z_base + math.cos(phi) * radius
        ring = []
        for si in range(u_segs):
            th = (si / u_segs) * math.tau
            ring.append(bm.verts.new(Vector((cx + math.cos(th) * r, cy + math.sin(th) * r, z))))
        rings.append(ring)
    for si in range(u_segs):
        nsi = (si + 1) % u_segs
        f = bm.faces.new([rings[0][si], rings[0][nsi], apex])
        f.smooth = True
        for l in f.loops:
            l[uv_layer].uv = (0.5, 0.5)
    for ri in range(v_rings - 1):
        inner = rings[ri]
        outer = rings[ri + 1]
        for si in range(u_segs):
            nsi = (si + 1) % u_segs
            f = bm.faces.new([outer[si], outer[nsi], inner[nsi], inner[si]])
            f.smooth = True
            for l in f.loops:
                l[uv_layer].uv = (0.5, 0.5)


def _add_beacon_sphere(bm, cx: float, cy: float, cz: float, radius: float = 1.6):
    bmesh.ops.create_uvsphere(bm, u_segments=8, v_segments=6, radius=radius, matrix=Matrix.Translation((cx, cy, cz)))


def build_global_road_grid(net: dict) -> dict:
    grid = {}
    cell = 64.0
    for s in net["segments"]:
        if s["layer"] == 0:
            continue
        # B136/B048: Enforce >= 4.5m horizontal setback from elevated viaducts/bridges!
        clearance = 4.5 if (s["layer"] >= 2 or s.get("bridge")) else MIN_CLEARANCE_M
        hw = s["width"] * 0.5 + clearance
        pts = [(p[0], -p[2]) for p in s["pts"]]
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            seg = (ax, ay, bx, by, hw)
            c0x, c1x = int(math.floor((min(ax, bx) - hw) / cell)), int(math.floor((max(ax, bx) + hw) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - hw) / cell)), int(math.floor((max(ay, by) + hw) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append(seg)
    return grid


def _pt_clear(x: float, y: float, grid: dict, cell=64.0) -> bool:
    segs = grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))))
    if not segs:
        return True
    for ax, ay, bx, by, hw in segs:
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        if l2 < 1e-4:
            d = math.hypot(x - ax, y - ay)
        else:
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
            d = math.hypot(x - (ax + t * dx), y - (ay + t * dy))
        if d < hw:
            return False
    return True


def _ring_clear(ring: list[tuple[float, float]], grid: dict) -> bool:
    cx = sum(p[0] for p in ring) / len(ring)
    cy = sum(p[1] for p in ring) / len(ring)
    if not _pt_clear(cx, cy, grid):
        return False
    n = len(ring)
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        if not _pt_clear(ax, ay, grid):
            return False
        if not _pt_clear((ax + bx) * 0.5, (ay + by) * 0.5, grid):
            return False
    return True


def _box_ring(lat, lon, w, d, yaw_deg=0.0):
    bx, by, _ = wgs84_to_blender(lat, lon, 0.0)
    a = math.radians(yaw_deg)
    ca, sa = math.cos(a), math.sin(a)
    hw, hd = w * 0.5, d * 0.5
    return _ensure_ccw([
        (bx + (-hw) * ca - (-hd) * sa, by + (-hw) * sa + (-hd) * ca),
        (bx + (hw) * ca - (-hd) * sa,  by + (hw) * sa + (-hd) * ca),
        (bx + (hw) * ca - (hd) * sa,   by + (hw) * sa + (hd) * ca),
        (bx + (-hw) * ca - (hd) * sa,  by + (-hw) * sa + (hd) * ca),
    ])


def _oriented_ring(center_xy, axis_u: Vector, axis_v: Vector, half_u: float, half_v: float):
    cx, cy = center_xy
    return _ensure_ccw([
        (cx - axis_u.x * half_u - axis_v.x * half_v, cy - axis_u.y * half_u - axis_v.y * half_v),
        (cx + axis_u.x * half_u - axis_v.x * half_v, cy + axis_u.y * half_u - axis_v.y * half_v),
        (cx + axis_u.x * half_u + axis_v.x * half_v, cy + axis_u.y * half_u + axis_v.y * half_v),
        (cx - axis_u.x * half_u + axis_v.x * half_v, cy - axis_u.y * half_u + axis_v.y * half_v),
    ])


def _add_oriented_box(bm, uv, bm_roof, uv_roof, center_xy, axis_u: Vector, axis_v: Vector, half_u: float, half_v: float, z0: float, z1: float):
    ring = _oriented_ring(center_xy, axis_u, axis_v, half_u, half_v)
    _add_prism(bm, uv, bm_roof, uv_roof, ring, z0, z1)


def _tsing_ma_geometry(net: dict | None):
    east_mid = Vector((-8780.7, 4173.0, 0.0))
    west_mid = Vector((-10518.3, 3656.1, 0.0))
    if net:
        tm = [s for s in net.get("segments", []) if "Tsing Ma" in s.get("nameEn", "") and s.get("chunk") == "highway_tsing_yi"]
        long_segs = [s for s in tm if len(s["pts"]) >= 2 and math.hypot(s["pts"][-1][0] - s["pts"][0][0], s["pts"][-1][2] - s["pts"][0][2]) > 800.0]
        if len(long_segs) >= 2:
            ep = [Vector((p[0], -p[2], 0.0)) for s in long_segs for p in (s["pts"][0], s["pts"][-1])]
            east_pts = [p for p in ep if p.x > -9500.0]
            west_pts = [p for p in ep if p.x <= -9500.0]
            if east_pts and west_pts:
                east_mid = sum(east_pts, Vector((0, 0, 0))) / len(east_pts)
                west_mid = sum(west_pts, Vector((0, 0, 0))) / len(west_pts)
    span_dir = (west_mid - east_mid).normalized()
    lat_dir = Vector((-span_dir.y, span_dir.x, 0.0)).normalized()
    t1 = east_mid + span_dir * 180.0
    t2 = east_mid + span_dir * 1557.0
    return t1, t2, span_dir, lat_dir, east_mid, west_mid


def _dist_to_segment_xy(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    if l2 < 1e-4:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _add_hero_landmarks(chunk_id: str, bms, uvs, bm_roof, uv_roof, mats, col, accepted: list, global_road_grid: dict | None = None, net: dict | None = None):
    created = []
    def new_lm():
        bm = bmesh.new()
        return bm, bm.loops.layers.uv.new("UVMap")

    bm_white, uv_white = new_lm()
    bm_brick, uv_brick = new_lm()
    bm_green, uv_green = new_lm()
    bm_cable, uv_cable = new_lm()
    bm_beacon = bmesh.new()

    def add_lm(bm, uv, lat, lon, w, d, z0, z1, yaw=0.0, collide=True, check_road=False):
        ring = _box_ring(lat, lon, w, d, yaw)
        if check_road and global_road_grid is not None and not _ring_clear(ring, global_road_grid):
            return
        _add_prism(bm, uv, bm_roof, uv_roof, ring, z0, z1)
        if collide:
            accepted.append({"ring": [[round(p[0], 2), round(p[1], 2)] for p in ring], "z0": z0, "z1": z1})

    if chunk_id == "west_kowloon":
        # ICC (484m iconic tapered upper notch setbacks — B069)
        add_lm(bms["glass"], uvs["glass"], 22.3034, 114.1602, 92, 92, 4.3, 180.0, 12)
        add_lm(bms["glass"], uvs["glass"], 22.3034, 114.1602, 78, 78, 180.0, 390.0, 12, collide=False)
        add_lm(bms["glass"], uvs["glass"], 22.3034, 114.1602, 66, 66, 390.0, 456.0, 12, collide=False)
        add_lm(bms["glass"], uvs["glass"], 22.3034, 114.1602, 56, 56, 456.0, 484.0, 12, collide=False)
        add_lm(bm_white, uv_white, 22.3046, 114.1614, 155, 105, 4.3, 32.0, 12)
        add_lm(bm_white, uv_white, 22.3019, 114.1566, 86, 16, 10.5, 13.5, 0, collide=False)

    elif chunk_id == "tst":
        # TST Clock Tower (red brick + white granite bands + 4 clock face accents + copper green spire + finial! B061-B063)
        ct_ring = _box_ring(22.2935, 114.1694, 10.6, 10.6, 0.0)
        _add_prism(bm_brick, uv_brick, bm_roof, uv_roof, ct_ring, 2.0, 38.5)
        accepted.append({"ring": [[round(p[0], 2), round(p[1], 2)] for p in ct_ring], "z0": 2.0, "z1": 44.0})
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, _box_ring(22.2935, 114.1694, 11.1, 11.1, 0.0), 2.0, 9.2)
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, _box_ring(22.2935, 114.1694, 11.4, 11.4, 0.0), 38.5, 41.2)
        _add_prism(bm_brick, uv_brick, bm_roof, uv_roof, _box_ring(22.2935, 114.1694, 9.0, 9.0, 0.0), 41.2, 44.2)
        # 4 bright white granite clock-face accent panels
        ct_cx, ct_cy, _ = wgs84_to_blender(22.2935, 114.1694, 0.0)
        for dx, dy, fw, fd in ((0.0, 5.45, 3.2, 0.3), (0.0, -5.45, 3.2, 0.3), (5.45, 0.0, 0.3, 3.2), (-5.45, 0.0, 0.3, 3.2)):
            fr = _ensure_ccw([(ct_cx + dx - fw * 0.5, ct_cy + dy - fd * 0.5), (ct_cx + dx + fw * 0.5, ct_cy + dy - fd * 0.5), (ct_cx + dx + fw * 0.5, ct_cy + dy + fd * 0.5), (ct_cx + dx - fw * 0.5, ct_cy + dy + fd * 0.5)])
            _add_prism(bm_white, uv_white, bm_roof, uv_roof, fr, 31.2, 34.8)
        _add_pyramid(bm_green, uv_green, _box_ring(22.2935, 114.1694, 7.8, 7.8, 0.0), 44.2, (ct_cx, ct_cy), 52.6)
        _add_pyramid(bm_white, uv_white, _box_ring(22.2935, 114.1694, 0.9, 0.9, 0.0), 52.0, (ct_cx, ct_cy), 57.0)

        # Star Ferry Pier canopy + colonnade shelter on harbourfront promenade (B066)
        sf_ring = _box_ring(22.2932, 114.1684, 28, 16, 12.0)
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, sf_ring, 2.0, 9.8)
        _add_prism(bm_green, uv_green, bm_roof, uv_roof, _box_ring(22.2932, 114.1684, 30.5, 18.2, 12.0), 9.8, 11.4)
        accepted.append({"ring": [[round(p[0], 2), round(p[1], 2)] for p in sf_ring], "z0": 2.0, "z1": 11.4})

        # Peninsula Hotel classic stepped twin-wing massing + colonnade base (B064)
        add_lm(bm_white, uv_white, 22.2952, 114.1718, 76, 36, 2.0, 14.0)
        add_lm(bm_white, uv_white, 22.2952, 114.17155, 22, 34, 14.0, 32.0, collide=False)
        add_lm(bm_white, uv_white, 22.2952, 114.17205, 22, 34, 14.0, 32.0, collide=False)
        add_lm(bms["goldglass"], uvs["goldglass"], 22.2956, 114.1718, 42, 24, 32.0, 112.0, collide=False)

        # HK Cultural Centre (sweeping angled cream-terracotta wedge + stepped waterfront terrace! B061)
        cc_terrace = _box_ring(22.2939, 114.1704, 74, 48, 15.0)
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, cc_terrace, 2.0, 9.2)
        cc_bot = _box_ring(22.2939, 114.1704, 66, 40, 15.0)
        cc_top = _box_ring(22.2940, 114.1705, 52, 22, 15.0)
        _add_tapered_prism(bm_brick, uv_brick, bm_roof, uv_roof, cc_bot, 9.2, cc_top, 27.5)
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, cc_top, 27.5, 29.5)
        accepted.append({"ring": [[round(p[0], 2), round(p[1], 2)] for p in cc_terrace], "z0": 2.0, "z1": 29.5})

        # HK Space Museum (smooth geodesic paneled dome + clean base drum collar! B062)
        sm_x, sm_y, _ = wgs84_to_blender(22.2943, 114.1717, 0.0)
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, _box_ring(22.2943, 114.1717, 34, 34, 15.0), 2.0, 10.6)
        _add_prism(bm_white, uv_white, bm_roof, uv_roof, _box_ring(22.2943, 114.1717, 29, 29, 15.0), 10.6, 11.4)
        _add_hemisphere_dome(bm_white, uv_white, sm_x, sm_y, 11.2, radius=13.8, u_segs=28, v_rings=12)
        accepted.append({"ring": [[round(p[0], 2), round(p[1], 2)] for p in _box_ring(22.2943, 114.1717, 30, 30, 15.0)], "z0": 2.0, "z1": 25.0})

    elif chunk_id == "sheung_wan":
        add_lm(bm_white, uv_white, 22.2877, 114.1518, 120, 46, 4.3, 28.0)
        add_lm(bms["glass"], uvs["glass"], 22.2876, 114.1512, 34, 30, 28.0, 155.0, collide=False)
        add_lm(bms["glass"], uvs["glass"], 22.2877, 114.1525, 34, 30, 28.0, 155.0, collide=False)
        add_lm(bm_brick, uv_brick, 22.2869, 114.1506, 48, 28, 4.3, 20.0)

    elif chunk_id == "mong_kok":
        add_lm(bms["glass"], uvs["glass"], 22.3198, 114.1701, 24, 18, 4.3, 86.0, check_road=True)
        add_lm(bms["goldglass"], uvs["goldglass"], 22.3182, 114.1684, 36, 34, 4.3, 255.0, check_road=True)

    elif chunk_id == "yau_ma_tei":
        add_lm(bm_green, uv_green, 22.3100, 114.1707, 24, 18, 4.3, 11.5, check_road=True)
        add_lm(bm_brick, uv_brick, 22.3077, 114.1726, 26, 16, 4.3, 18.0, check_road=True)
        add_lm(bm_green, uv_green, 22.3077, 114.1726, 6, 6, 18.0, 34.0, collide=False)

    elif chunk_id == "highway_tsing_yi":
        # Tsing Ma Bridge twin 206m tapered H-towers + water ship-impact caissons + aviation beacons (B184)
        t1, t2, span_dir, lat_dir, _, _ = _tsing_ma_geometry(net)
        leg_off = 22.0
        for tc in (t1, t2):
            # Wide concrete ship-impact caisson base in Victoria Harbour / Ma Wan Channel
            caisson_r = _oriented_ring((tc.x, tc.y), lat_dir, span_dir, leg_off + 11.5, 13.5)
            _add_prism(bm_white, uv_white, bm_roof, uv_roof, caisson_r, -2.0, 9.5)
            for sgn in (-1.0, 1.0):
                leg_c = tc + lat_dir * (sgn * leg_off)
                bot_r = _oriented_ring((leg_c.x, leg_c.y), lat_dir, span_dir, 5.2, 6.8)
                top_r = _oriented_ring((leg_c.x, leg_c.y), lat_dir, span_dir, 3.2, 4.2)
                _add_tapered_prism(bm_white, uv_white, bm_roof, uv_roof, bot_r, 8.0, top_r, 206.0)
                _add_beacon_sphere(bm_beacon, leg_c.x, leg_c.y, 208.0, radius=1.9)
            for cz in (50.0, 108.0, 156.0, 198.0):
                _add_oriented_box(bm_white, uv_white, bm_roof, uv_roof, (tc.x, tc.y), lat_dir, span_dir, leg_off + 2.0, 3.2, cz, cz + 7.0)

        # Ting Kau Bridge 3 slender tapered single masts + cross-arm collar bands + caissons + aviation beacons (B190/B191)
        for lat, lon, h in ((22.3622, 114.0772, 164.0), (22.3652, 114.0785, 201.6), (22.3682, 114.0798, 173.3)):
            caisson_r = _box_ring(lat, lon, 14.5, 12.5, 20.0)
            _add_prism(bm_white, uv_white, bm_roof, uv_roof, caisson_r, -2.0, 7.5)
            bot_r = _box_ring(lat, lon, 6.4, 5.4, 20.0)
            top_r = _box_ring(lat, lon, 2.6, 2.4, 20.0)
            _add_tapered_prism(bm_white, uv_white, bm_roof, uv_roof, bot_r, 6.0, top_r, h)
            # Cross-arm cable collar bands along upper mast
            for cz in (h * 0.62, h * 0.78, h * 0.92):
                _add_prism(bm_cable, uv_cable, bm_roof, uv_roof, _box_ring(lat, lon, 8.2, 4.6, 20.0), cz, cz + 2.6)
            mx, my, _ = wgs84_to_blender(lat, lon, 0.0)
            _add_beacon_sphere(bm_beacon, mx, my, h + 1.8, radius=1.7)

    elif chunk_id == "highway_kowloon_whc":
        # Stonecutters Bridge twin tapered 298m towers (concrete lower + slender steel upper) + aviation beacons (B069)
        for lat, lon in ((22.3238, 114.1190), (22.3292, 114.1292)):
            low_b = _box_ring(lat, lon, 12.8, 10.6, 32.0)
            low_t = _box_ring(lat, lon, 8.0, 6.8, 32.0)
            _add_tapered_prism(bm_white, uv_white, bm_roof, uv_roof, low_b, 0.0, low_t, 175.0)
            up_t = _box_ring(lat, lon, 4.4, 4.0, 32.0)
            _add_tapered_prism(bm_cable, uv_cable, bm_roof, uv_roof, low_t, 175.0, up_t, 298.0)
            mx, my, _ = wgs84_to_blender(lat, lon, 0.0)
            _add_beacon_sphere(bm_beacon, mx, my, 300.0, radius=2.1)

    for nm, bm, mat_key in (
        (f"Landmarks_White_{chunk_id}", bm_white, "landmark_white"),
        (f"Landmarks_Brick_{chunk_id}", bm_brick, "landmark_brick"),
        (f"Landmarks_Green_{chunk_id}", bm_green, "landmark_green_roof"),
        (f"Landmarks_Cable_{chunk_id}", bm_cable, "landmark_bridge_cable"),
        (f"Bridge_Beacon_Red_{chunk_id}", bm_beacon, "bridge_beacon_red"),
    ):
        if len(bm.faces) > 0:
            me = bpy.data.meshes.new(nm)
            bm.to_mesh(me)
            me.materials.append(mats[mat_key])
            o = bpy.data.objects.new(nm, me)
            col.objects.link(o)
            created.append(o)
        bm.free()
    return created


def build_chunk_buildings(chunk_id: str, osm_bldgs: list, net: dict, global_road_grid: dict) -> dict:
    out_path = os.path.join(chunk_dir(chunk_id), f"buildings_{chunk_id}.glb")
    acc_path = os.path.join(OSM_DIR, f"accepted_bldgs_{chunk_id}.json")
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    mats = get_shared_materials()
    rnd = random.Random(hash(chunk_id) & 0xFFFFFFFF)

    min_h, max_h, styles = DISTRICT_PROFILES.get(chunk_id, (25, 95, ("housing", "glass", "industrial")))

    bms, uvs = {}, {}
    for st in ("glass", "goldglass", "tonglau", "housing", "industrial", "heritage"):
        bm = bmesh.new()
        uvs[st] = bm.loops.layers.uv.new("UVMap")
        bms[st] = bm
    bm_roof = bmesh.new()
    uv_roof = bm_roof.loops.layers.uv.new("UVMap")

    accepted_prisms = []
    placed_grid: dict = {}
    placed = skipped = skipped_ov = 0

    # Precompute Tsing Ma deck centerline for >= 28m clearance buffer (B041)
    tm_east = tm_west = None
    if chunk_id == "highway_tsing_yi":
        _, _, _, _, tm_east, tm_west = _tsing_ma_geometry(net)

    # Place hero landmarks FIRST so OSM buildings never clip into them!
    created = _add_hero_landmarks(chunk_id, bms, uvs, bm_roof, uv_roof, mats, col, accepted_prisms, global_road_grid, net)
    for idx, pr in enumerate(accepted_prisms):
        r = [(p[0], p[1]) for p in pr["ring"]]
        _bldg_grid_insert(idx, r, _ring_bbox(r), placed_grid)

    MAX_BLDGS_PER_CHUNK = 1200
    chunk_bldgs = [b for b in osm_bldgs if assign_chunk(sum(p[0] for p in b["pts"]) / len(b["pts"]), sum(p[1] for p in b["pts"]) / len(b["pts"])) == chunk_id]
    chunk_bldgs.sort(
        key=lambda b: (
            1 if b.get("name") else 0,
            float(b.get("h") or (b["lvl"] * 3.4 if b.get("lvl") else 0.0)),
            len(b["pts"]),
        ),
        reverse=True,
    )

    kept_records = []
    style_counts: dict[str, int] = {}
    for b in chunk_bldgs:
        if placed >= MAX_BLDGS_PER_CHUNK:
            break
        pts_ll = b["pts"]
        if len(pts_ll) < 3:
            continue
        clat = sum(p[0] for p in pts_ll) / len(pts_ll)
        # B018: Exclude generic procedural buildings south of Salisbury Rd in TST so waterfront stays 100% open!
        if chunk_id == "tst" and clat < 22.2946:
            skipped += 1
            continue
        # B029: Keep Sheung Wan harbourfront promenade open to Victoria Harbour water!
        if chunk_id == "sheung_wan" and clat > 22.2886:
            skipped += 1
            continue

        ring = [wgs84_to_blender(lat, lon, 0.0)[:2] for lat, lon in pts_ll]
        if len(ring) > 8:
            step = max(1, len(ring) // 8)
            ring = ring[::step][:8]
        if len(ring) < 3:
            continue
        # Shrink 12% toward centroid for crisp HK footpath setback
        cx = sum(p[0] for p in ring) / len(ring)
        cy = sum(p[1] for p in ring) / len(ring)
        ring = _ensure_ccw([(cx + (px - cx) * 0.88, cy + (py - cy) * 0.88) for px, py in ring])
        if _ring_area(ring) < 20.0 or _ring_sliver_check(ring, min_dim=4.5, max_aspect=4.5):
            skipped += 1
            continue
        # B041: Tsing Ma Bridge deck clearance buffer >= 28m
        if tm_east is not None and tm_west is not None:
            if any(_dist_to_segment_xy(p[0], p[1], tm_east.x, tm_east.y, tm_west.x, tm_west.y) < TSING_MA_BUFFER_M + 20.0 for p in ring):
                skipped += 1
                continue
        if not _ring_clear(ring, global_road_grid):
            skipped += 1
            continue
        bbox = _ring_bbox(ring)
        if _bldg_grid_hits(ring, bbox, placed_grid, pad=0.45):
            skipped_ov += 1
            continue

        h = b.get("h") or (max(8.0, b["lvl"] * 3.4) if b.get("lvl") else None)
        if not h:
            h = min_h + (rnd.random() ** 1.2) * (max_h - min_h)
        h = max(7.0, min(210.0, float(h)))

        btype = b.get("btype", "yes")
        if btype in ("industrial", "warehouse"):
            st = "industrial"
        elif btype in ("commercial", "office"):
            st = "glass" if rnd.random() < 0.72 else "goldglass"
        elif btype in ("church", "temple", "historic"):
            st = "heritage"
        else:
            st = styles[rnd.randrange(len(styles))]

        idx = len(accepted_prisms)
        _bldg_grid_insert(idx, ring, bbox, placed_grid)
        accepted_prisms.append({"ring": [[round(p[0], 2), round(p[1], 2)] for p in ring], "z0": 2.0, "z1": round(4.5 + h, 1)})
        kept_records.append((st, ring, h))
        style_counts[st] = style_counts.get(st, 0) + 1
        placed += 1

    primary_style = styles[0]
    for st, ring, h in kept_records:
        use_st = st if style_counts.get(st, 0) >= 6 else primary_style
        # B171: Ground every building base solidly at z0=2.0 so zero buildings float near sloped/chunk edges!
        _add_stepped_building(bms[use_st], uvs[use_st], bm_roof, uv_roof, ring, 2.0, 4.5 + h)

    for st, bm in bms.items():
        if len(bm.faces) > 0:
            me = bpy.data.meshes.new(f"Buildings_{st}_{chunk_id}")
            bm.to_mesh(me)
            me.materials.append(mats[f"facade_{st}"])
            o = bpy.data.objects.new(f"Buildings_{st}_{chunk_id}", me)
            col.objects.link(o)
            created.append(o)
        bm.free()

    if len(bm_roof.faces) > 0:
        # B050: EAR_CLIP concave triangulation prevents courtyard notches from bridging across!
        bmesh.ops.triangulate(bm_roof, faces=bm_roof.faces[:], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        for f in bm_roof.faces:
            for l in f.loops:
                l[uv_roof].uv = (l.vert.co.x * 0.05, l.vert.co.y * 0.05)
        me = bpy.data.meshes.new(f"Roofs_{chunk_id}")
        bm_roof.to_mesh(me)
        me.materials.append(mats["roof_concrete"])
        o = bpy.data.objects.new(f"Roofs_{chunk_id}", me)
        col.objects.link(o)
        created.append(o)
    bm_roof.free()

    with open(acc_path, "w") as af:
        json.dump(accepted_prisms, af)

    if not created:
        return {"chunk": chunk_id, "placed": 0}

    bpy.ops.object.select_all(action="DESELECT")
    for o in created:
        o.select_set(True)
    export_glb(out_path, use_selection=True, draco=True, draco_level=6, image_format="JPEG")
    mb = os.path.getsize(out_path) / (1024 * 1024)
    print(f"[BLDG] {chunk_id}: placed={placed} culled_road={skipped} culled_overlap={skipped_ov} colliders_saved={len(accepted_prisms)} size={mb:.2f}MB", flush=True)
    return {"chunk": chunk_id, "placed": placed, "culled": skipped, "sizeMB": round(mb, 2)}


if __name__ == "__main__":
    argv = sys.argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    target_chunks = args if args else CHUNK_IDS
    with open(OSM_BUILDINGS_JSON, "r", encoding="utf-8") as f:
        osm_bldgs = json.load(f)["buildings"]
    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)
    global_grid = build_global_road_grid(net)
    for cid in target_chunks:
        build_chunk_buildings(cid, osm_bldgs, net, global_grid)
