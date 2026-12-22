"""Build always-loaded global HK landmasses, seawalls, subdivided harbour water, parks, hills & distant skyline.

Outputs:
  public/assets/global/harbour_terrain.glb
  public/assets/global/skyline_lod2.glb   (OFF-MAP Central / Kowloon Tong / Hung Hom skyline silhouettes!)
"""
import json
import os
import sys
import math
import bpy
import bmesh
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import PUBLIC_GLOBAL
from lib.projection import wgs84_to_blender, setup_metric_scene, export_glb
from lib.materials import get_shared_materials
from lib.terrain_field import TerrainCarver, get_hills_union_bbox, raw_hill_z


def _ensure_ccw_xy(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    area = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area += x1 * y2 - x2 * y1
    return pts if area > 0 else list(reversed(pts))


def _load_depressed_spans_xy(extra_pad: float = 1.4, cell: float = 64.0) -> tuple[list, dict]:
    """Loads road spans in open-cut trench band (-5.5m < z_mid < 4.30m) for cutting clean portal holes."""
    rn = os.path.join(PUBLIC_GLOBAL, "road_network.json")
    if not os.path.exists(rn):
        return [], {}
    with open(rn, "r", encoding="utf-8") as f:
        net = json.load(f)
    spans = []
    grid: dict[tuple[int, int], list] = {}
    for s in net.get("segments", []):
        hw = s["width"] * 0.5
        pad = hw + extra_pad
        pts = s["pts"]
        for i in range(len(pts) - 1):
            z_mid = (pts[i][1] + pts[i + 1][1]) * 0.5
            if not (-5.5 < z_mid < 4.30):
                continue
            ax, ay = pts[i][0], -pts[i][2]
            bx, by = pts[i + 1][0], -pts[i + 1][2]
            sp = (ax, ay, bx, by, pad)
            spans.append(sp)
            m = pad + 40.0
            c0x, c1x = int(math.floor((min(ax, bx) - m) / cell)), int(math.floor((max(ax, bx) + m) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - m) / cell)), int(math.floor((max(ay, by) + m) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append(sp)
    return spans, grid


def _pt_to_seg_dist(x: float, y: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
    return math.hypot(x - (ax + t * dx), y - (ay + t * dy))


def _clip_poly_halfplane(poly: list[tuple[float, float]], nx: float, ny: float, c: float) -> list[tuple[float, float]]:
    """Sutherland-Hodgman clip against nx*x + ny*y >= c."""
    if not poly:
        return []
    out = []
    n = len(poly)
    for i in range(n):
        p0 = poly[i]
        p1 = poly[(i + 1) % n]
        d0 = nx * p0[0] + ny * p0[1] - c
        d1 = nx * p1[0] + ny * p1[1] - c
        in0 = d0 >= -1e-6
        in1 = d1 >= -1e-6
        if in0:
            out.append(p0)
        if in0 != in1:
            denom = d0 - d1
            t = d0 / denom if abs(denom) > 1e-9 else 0.0
            out.append((p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t))
    return out


def _clip_poly_rect(poly: list[tuple[float, float]], x0: float, y0: float, x1: float, y1: float) -> list[tuple[float, float]]:
    p = _clip_poly_halfplane(poly, 1.0, 0.0, x0)
    p = _clip_poly_halfplane(p, -1.0, 0.0, -x1)
    p = _clip_poly_halfplane(p, 0.0, 1.0, y0)
    p = _clip_poly_halfplane(p, 0.0, -1.0, -y1)
    return p


def _query_spans_in_aabb(x0: float, y0: float, x1: float, y1: float, dep_grid: dict, cell: float = 64.0) -> list:
    out = []
    seen = set()
    c0x, c1x = int(math.floor(x0 / cell)), int(math.floor(x1 / cell))
    c0y, c1y = int(math.floor(y0 / cell)), int(math.floor(y1 / cell))
    for cx in range(c0x, c1x + 1):
        for cy in range(c0y, c1y + 1):
            for sp in dep_grid.get((cx, cy), ()):
                if sp not in seen:
                    seen.add(sp)
                    out.append(sp)
    return out


def _rect_near_span(x0: float, y0: float, x1: float, y1: float, spans: list, margin: float = 35.0) -> bool:
    for ax, ay, bx, by, pad in spans:
        m = pad + margin
        if max(ax, bx) >= x0 - m and min(ax, bx) <= x1 + m and max(ay, by) >= y0 - m and min(ay, by) <= y1 + m:
            return True
    return False


def _cell_hits_depressed(x0: float, y0: float, x1: float, y1: float, spans: list) -> bool:
    cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
    for ax, ay, bx, by, pad in spans:
        if max(ax, bx) < x0 - pad or min(ax, bx) > x1 + pad or max(ay, by) < y0 - pad or min(ay, by) > y1 + pad:
            continue
        if _pt_to_seg_dist(cx, cy, ax, ay, bx, by) < pad:
            return True
        if any(_pt_to_seg_dist(px, py, ax, ay, bx, by) < pad * 0.85 for px, py in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))):
            return True
    return False


def _emit_tri_cut_poly(bm_top, uv_top, poly_xy: list[tuple[float, float]], z_top: float, tile: float):
    """O(1) convex fan triangulation — exact for Sutherland-Hodgman clipped triangles, zero O(N^2) bmesh overhead."""
    if len(poly_xy) < 3:
        return
    clean = []
    for p in poly_xy:
        if not clean or abs(p[0] - clean[-1][0]) > 0.05 or abs(p[1] - clean[-1][1]) > 0.05:
            clean.append(p)
    if len(clean) >= 2 and abs(clean[0][0] - clean[-1][0]) <= 0.05 and abs(clean[0][1] - clean[-1][1]) <= 0.05:
        clean.pop()
    if len(clean) < 3:
        return
    vs = [bm_top.verts.new(Vector((px, py, z_top))) for px, py in clean]
    v0 = vs[0]
    for i in range(1, len(vs) - 1):
        v1, v2 = vs[i], vs[i + 1]
        # Skip degenerate slivers
        area2 = (v1.co.x - v0.co.x) * (v2.co.y - v0.co.y) - (v1.co.y - v0.co.y) * (v2.co.x - v0.co.x)
        if abs(area2) < 1e-3:
            continue
        tri_vs = [v0, v1, v2] if area2 > 0 else [v0, v2, v1]
        try:
            f = bm_top.faces.new(tri_vs)
            for l in f.loops:
                l[uv_top].uv = (l.vert.co.x / tile, l.vert.co.y / tile)
        except ValueError:
            pass


def _add_landmass(bm_top, uv_top, bm_wall, uv_wall, latlon_poly, z_bot=-2.0, z_top=4.36, tile=24.0, dep_grid=None):
    pts = _ensure_ccw_xy([wgs84_to_blender(lat, lon, 0.0)[:2] for lat, lon in latlon_poly])
    # First triangulate convexly via temp bmesh so Sutherland-Hodgman clips exact triangles!
    bm_tmp = bmesh.new()
    tmp_vs = [bm_tmp.verts.new(Vector((px, py, z_top))) for px, py in pts]
    tris = []
    try:
        ft = bm_tmp.faces.new(tmp_vs)
        ret = bmesh.ops.triangulate(bm_tmp, faces=[ft], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        for tf in ret.get("faces", []):
            tris.append([(v.co.x, v.co.y) for v in tf.verts])
    except ValueError:
        pass
    bm_tmp.free()

    coarse_step = 80.0
    fine_step = 5.0
    for tri in tris:
        tx0 = min(p[0] for p in tri); tx1 = max(p[0] for p in tri)
        ty0 = min(p[1] for p in tri); ty1 = max(p[1] for p in tri)
        near_tri = _query_spans_in_aabb(tx0, ty0, tx1, ty1, dep_grid) if dep_grid else []
        if not near_tri or not _rect_near_span(tx0, ty0, tx1, ty1, near_tri, margin=35.0):
            _emit_tri_cut_poly(bm_top, uv_top, tri, z_top, tile)
            continue
        gx0 = int(math.floor(tx0 / coarse_step))
        gx1 = int(math.floor(tx1 / coarse_step))
        gy0 = int(math.floor(ty0 / coarse_step))
        gy1 = int(math.floor(ty1 / coarse_step))
        for gx in range(gx0, gx1 + 1):
            cx0, cx1 = gx * coarse_step, (gx + 1) * coarse_step
            for gy in range(gy0, gy1 + 1):
                cy0, cy1 = gy * coarse_step, (gy + 1) * coarse_step
                # Fast per-cell span filter so most coarse cells skip immediately
                cell_spans = [
                    sp for sp in near_tri
                    if max(sp[0], sp[2]) >= cx0 - sp[4] - 35.0
                    and min(sp[0], sp[2]) <= cx1 + sp[4] + 35.0
                    and max(sp[1], sp[3]) >= cy0 - sp[4] - 35.0
                    and min(sp[1], sp[3]) <= cy1 + sp[4] + 35.0
                ]
                c_poly = _clip_poly_rect(tri, cx0, cy0, cx1, cy1)
                if len(c_poly) < 3:
                    continue
                if not cell_spans:
                    _emit_tri_cut_poly(bm_top, uv_top, c_poly, z_top, tile)
                    continue
                # Even tighter check: if NO depressed span's cutout actually comes near this cell (margin 10m), emit whole coarse cell!
                tight_spans = [
                    sp for sp in cell_spans
                    if max(sp[0], sp[2]) >= cx0 - sp[4] - 10.0
                    and min(sp[0], sp[2]) <= cx1 + sp[4] + 10.0
                    and max(sp[1], sp[3]) >= cy0 - sp[4] - 10.0
                    and min(sp[1], sp[3]) <= cy1 + sp[4] + 10.0
                ]
                if not tight_spans:
                    _emit_tri_cut_poly(bm_top, uv_top, c_poly, z_top, tile)
                    continue
                # Fine 5m hybrid grid around open-trench depressed spans!
                fx0 = int(math.floor(max(cx0, min(p[0] for p in c_poly)) / fine_step))
                fx1 = int(math.floor(min(cx1, max(p[0] for p in c_poly)) / fine_step))
                fy0 = int(math.floor(max(cy0, min(p[1] for p in c_poly)) / fine_step))
                fy1 = int(math.floor(min(cy1, max(p[1] for p in c_poly)) / fine_step))
                for fx in range(fx0, fx1 + 1):
                    px0, px1 = fx * fine_step, (fx + 1) * fine_step
                    for fy in range(fy0, fy1 + 1):
                        py0, py1 = fy * fine_step, (fy + 1) * fine_step
                        if _cell_hits_depressed(px0, py0, px1, py1, tight_spans):
                            continue
                        f_poly = _clip_poly_rect(c_poly, px0, py0, px1, py1)
                        if len(f_poly) >= 3:
                            _emit_tri_cut_poly(bm_top, uv_top, f_poly, z_top, tile)

    # Keep vertical granite HK_Seawalls intact!
    n = len(pts)
    for i in range(n):
        ax, ay = pts[i]
        bx, by = pts[(i + 1) % n]
        seg_l = math.hypot(bx - ax, by - ay)
        vs = [
            bm_wall.verts.new(Vector((ax, ay, z_bot))),
            bm_wall.verts.new(Vector((bx, by, z_bot))),
            bm_wall.verts.new(Vector((bx, by, z_top))),
            bm_wall.verts.new(Vector((ax, ay, z_top))),
        ]
        try:
            f = bm_wall.faces.new(vs)
            f.loops[0][uv_wall].uv = (0.0, 0.0)
            f.loops[1][uv_wall].uv = (seg_l / 12.0, 0.0)
            f.loops[2][uv_wall].uv = (seg_l / 12.0, 1.0)
            f.loops[3][uv_wall].uv = (0.0, 1.0)
        except ValueError:
            pass


def _load_tunnel_segs_xy() -> list[tuple[float, float, float, float, float]]:
    """Loads all tunnel/L0 segments for clipping HK_Parks clear of tunnel portals & bores (B146)."""
    rn = os.path.join(PUBLIC_GLOBAL, "road_network.json")
    if not os.path.exists(rn):
        return []
    with open(rn, "r", encoding="utf-8") as f:
        net = json.load(f)
    out = []
    for s in net.get("segments", []):
        if s.get("tunnel") or s.get("layer") == 0:
            hw = s["width"] * 0.5 + 10.0
            pts = s["pts"]
            for i in range(len(pts) - 1):
                out.append((pts[i][0], -pts[i][2], pts[i + 1][0], -pts[i + 1][2], hw))
    return out


def _near_any_tunnel(x: float, y: float, t_segs: list) -> bool:
    for ax, ay, bx, by, pad in t_segs:
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < pad:
            return True
    return False


def _add_park_rect(bm, uv, lat0, lat1, lon0, lon1, z=4.41, tunnel_segs: list | None = None, cell: float = 16.0):
    """Emits park grass clipped strictly clear of WHC & all other tunnel portal corridors (B146)."""
    p00 = wgs84_to_blender(lat0, lon0, 0.0)[:2]
    p11 = wgs84_to_blender(lat1, lon1, 0.0)[:2]
    min_x, max_x = min(p00[0], p11[0]), max(p00[0], p11[0])
    min_y, max_y = min(p00[1], p11[1]), max(p00[1], p11[1])
    if not tunnel_segs:
        vs = [
            bm.verts.new(Vector((min_x, min_y, z))),
            bm.verts.new(Vector((max_x, min_y, z))),
            bm.verts.new(Vector((max_x, max_y, z))),
            bm.verts.new(Vector((min_x, max_y, z))),
        ]
        f = bm.faces.new(vs)
        for l in f.loops:
            l[uv].uv = (l.vert.co.x * 0.045, l.vert.co.y * 0.045)
        return
    nx = max(1, int(math.ceil((max_x - min_x) / cell)))
    ny = max(1, int(math.ceil((max_y - min_y) / cell)))
    dx = (max_x - min_x) / nx
    dy = (max_y - min_y) / ny
    for ix in range(nx):
        x0, x1 = min_x + ix * dx, min_x + (ix + 1) * dx
        for iy in range(ny):
            y0, y1 = min_y + iy * dy, min_y + (iy + 1) * dy
            cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
            # Skip any cell center OR corner inside tunnel/portal exclusion zone
            if any(_near_any_tunnel(px, py, tunnel_segs) for px, py in ((cx, cy), (x0, y0), (x1, y0), (x1, y1), (x0, y1))):
                continue
            vs = [
                bm.verts.new(Vector((x0, y0, z))),
                bm.verts.new(Vector((x1, y0, z))),
                bm.verts.new(Vector((x1, y1, z))),
                bm.verts.new(Vector((x0, y1, z))),
            ]
            f = bm.faces.new(vs)
            if f.normal.z < 0:
                f.normal_flip()
            for l in f.loops:
                l[uv].uv = (l.vert.co.x * 0.045, l.vert.co.y * 0.045)


def _add_prism_uv(bm, uv, bm_roof, uv_roof, ring_xy, z0: float, z1: float, u_tile=22.0, v_tile=36.0):
    ring = _ensure_ccw_xy(ring_xy)
    n = len(ring)
    if n < 3 or z1 <= z0:
        return
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        seg_l = math.hypot(bx - ax, by - ay)
        if seg_l < 0.2:
            continue
        u1 = seg_l / u_tile
        v1 = (z1 - z0) / v_tile
        f = bm.faces.new([
            bm.verts.new(Vector((ax, ay, z0))),
            bm.verts.new(Vector((bx, by, z0))),
            bm.verts.new(Vector((bx, by, z1))),
            bm.verts.new(Vector((ax, ay, z1))),
        ])
        f.loops[0][uv].uv = (0.0, 0.0)
        f.loops[1][uv].uv = (u1, 0.0)
        f.loops[2][uv].uv = (u1, v1)
        f.loops[3][uv].uv = (0.0, v1)
    try:
        rf = bm_roof.faces.new([bm_roof.verts.new(Vector((px, py, z1))) for px, py in ring])
        ret = bmesh.ops.triangulate(bm_roof, faces=[rf], quad_method="BEAUTY", ngon_method="EAR_CLIP")
        for tf in ret.get("faces", []):
            tf.normal_update()
            if tf.normal.z < 0:
                tf.normal_flip()
            for l in tf.loops:
                l[uv_roof].uv = (l.vert.co.x * 0.04, l.vert.co.y * 0.04)
    except ValueError:
        pass


def _rect_ring(x, y, w, d, yaw_deg=0.0):
    a = math.radians(yaw_deg)
    ca, sa = math.cos(a), math.sin(a)
    hw, hd = w * 0.5, d * 0.5
    return _ensure_ccw_xy([
        (x + (-hw) * ca - (-hd) * sa, y + (-hw) * sa + (-hd) * ca),
        (x + (hw) * ca - (-hd) * sa,  y + (hw) * sa + (-hd) * ca),
        (x + (hw) * ca - (hd) * sa,   y + (hw) * sa + (hd) * ca),
        (x + (-hw) * ca - (hd) * sa,  y + (-hw) * sa + (hd) * ca),
    ])


def _chamfer_rect_ring(x, y, w, d, cut=6.0):
    hw, hd = w * 0.5, d * 0.5
    c = min(cut, hw * 0.45, hd * 0.45)
    return _ensure_ccw_xy([
        (x - hw + c, y - hd), (x + hw - c, y - hd),
        (x + hw, y - hd + c), (x + hw, y + hd - c),
        (x + hw - c, y + hd), (x - hw + c, y + hd),
        (x - hw, y + hd - c), (x - hw, y - hd + c),
    ])


def _tri_ring(x, y, radius, yaw_deg=0.0):
    a0 = math.radians(yaw_deg)
    return _ensure_ccw_xy([
        (x + math.cos(a0 + k * math.tau / 3.0) * radius, y + math.sin(a0 + k * math.tau / 3.0) * radius)
        for k in range(3)
    ])


def _add_tapered_pyramid(bm, uv, ring_bot, z0, apex_xy, z1, u_tile=22.0, v_tile=36.0):
    ring = _ensure_ccw_xy(ring_bot)
    n = len(ring)
    apex = bm.verts.new(Vector((apex_xy[0], apex_xy[1], z1)))
    vs = [bm.verts.new(Vector((px, py, z0))) for px, py in ring]
    for i in range(n):
        ni = (i + 1) % n
        seg_l = math.hypot(ring[ni][0] - ring[i][0], ring[ni][1] - ring[i][1])
        f = bm.faces.new([vs[i], vs[ni], apex])
        f.loops[0][uv].uv = (0.0, 0.0)
        f.loops[1][uv].uv = (seg_l / u_tile, 0.0)
        f.loops[2][uv].uv = (0.5 * seg_l / u_tile, (z1 - z0) / v_tile)


def _add_ridge_hill(bm, uv, lat, lon, rx, ry, height, segs=28, rings=4, phase=0.0):
    """Smooth multi-ridge subtropical HK mountain silhouette with natural planar UVs."""
    cx, cy, _ = wgs84_to_blender(lat, lon, 0.0)
    top_v = bm.verts.new(Vector((cx, cy, height)))
    ring_verts = []
    for ri in range(1, rings + 1):
        frac = ri / rings
        # Concave-convex ridge slope curve (sharper peak ridge, gentle foothills)
        elev_base = height * ((1.0 - frac) ** 1.38)
        if ri == rings:
            elev_base = -2.5
        rv = []
        for si in range(segs):
            a = (si / segs) * math.tau
            ridge_mod = (
                1.0
                + 0.16 * math.sin(a * 2.0 + phase)
                + 0.10 * math.cos(a * 3.0 - phase * 0.7)
                + 0.06 * math.sin(a * 5.0 + phase * 1.3)
            )
            elev_mod = 1.0 + 0.14 * math.sin(a * 3.0 + phase + frac * 1.5)
            r_x = rx * frac * ridge_mod
            r_y = ry * frac * ridge_mod
            z = elev_base * (elev_mod if ri < rings else 1.0)
            rv.append(bm.verts.new(Vector((cx + math.cos(a) * r_x, cy + math.sin(a) * r_y, z))))
        ring_verts.append(rv)

    # Peak fan
    for si in range(segs):
        nsi = (si + 1) % segs
        f = bm.faces.new([ring_verts[0][si], ring_verts[0][nsi], top_v])
        f.smooth = True
        for l in f.loops:
            l[uv].uv = (l.vert.co.x * 0.0022, l.vert.co.y * 0.0022)

    # Outer slope quads
    for ri in range(rings - 1):
        inner = ring_verts[ri]
        outer = ring_verts[ri + 1]
        for si in range(segs):
            nsi = (si + 1) % segs
            f = bm.faces.new([outer[si], outer[nsi], inner[nsi], inner[si]])
            f.smooth = True
            for l in f.loops:
                l[uv].uv = (l.vert.co.x * 0.0022, l.vert.co.y * 0.0022)


def _build_carved_hills_bmesh(bm_h, uv_h, carver: TerrainCarver):
    """Conforming 2:1 balanced quadtree HK hills carved clear of all open-air roads & tunnel portals.

    Resolution:
      - 160m far peaks & slopes
      - 40m / 20m within 160m of roads/portals
      - 10m within 48m of open-air roads or 36m of true tunnel portals
    """
    min_x, min_y, max_x, max_y = get_hills_union_bbox(pad=120.0)
    base_size = 160.0
    max_depth = 4  # 160 -> 80 -> 40 -> 20 -> 10m

    # Quantize root grid origin cleanly
    ox = math.floor(min_x / base_size) * base_size
    oy = math.floor(min_y / base_size) * base_size
    nx = int(math.ceil((max_x - ox) / base_size))
    ny = int(math.ceil((max_y - oy) / base_size))

    # Leaf dict keyed by (ix_at_max, iy_at_max, depth) where size = base_size / (1 << depth)
    # Using canonical integer grid coordinates at depth max_depth (unit = 10m).
    unit = base_size / (1 << max_depth)
    leaves: dict[tuple[int, int, int], int] = {}

    def _has_hill(x0: float, y0: float, x1: float, y1: float) -> bool:
        cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
        if raw_hill_z(cx, cy) > 2.5:
            return True
        if raw_hill_z(x0, y0) > 2.5 or raw_hill_z(x1, y0) > 2.5 or raw_hill_z(x1, y1) > 2.5 or raw_hill_z(x0, y1) > 2.5:
            return True
        # Check edge midpoints for ridge accuracy
        if (
            raw_hill_z(cx, y0) > 2.5
            or raw_hill_z(cx, y1) > 2.5
            or raw_hill_z(x0, cy) > 2.5
            or raw_hill_z(x1, cy) > 2.5
        ):
            return True
        return False

    def _want_depth(x0: float, y0: float, x1: float, y1: float) -> int:
        if carver.cell_has_road_tight(x0, y0, x1, y1, margin=48.0):
            return max_depth  # 10m
        if carver.cell_has_road_near(x0, y0, x1, y1, margin=160.0):
            return 2  # 40m
        return 0  # 160m

    def _subdivide(gx: int, gy: int, depth: int):
        span = 1 << (max_depth - depth)
        x0 = ox + gx * unit
        y0 = oy + gy * unit
        x1 = x0 + span * unit
        y1 = y0 + span * unit
        if not _has_hill(x0, y0, x1, y1):
            return
        wd = _want_depth(x0, y0, x1, y1)
        if depth < wd and depth < max_depth:
            hs = span >> 1
            _subdivide(gx, gy, depth + 1)
            _subdivide(gx + hs, gy, depth + 1)
            _subdivide(gx, gy + hs, depth + 1)
            _subdivide(gx + hs, gy + hs, depth + 1)
        else:
            leaves[(gx, gy, depth)] = span

    for ix in range(nx):
        for iy in range(ny):
            step = 1 << max_depth
            _subdivide(ix * step, iy * step, 0)

    # Track all active corner coordinates (int unit grid) so conforming midpoints are detected in O(1)
    active_verts_xy: set[tuple[int, int]] = set()
    for (gx, gy, _d), span in leaves.items():
        active_verts_xy.add((gx, gy))
        active_verts_xy.add((gx + span, gy))
        active_verts_xy.add((gx + span, gy + span))
        active_verts_xy.add((gx, gy + span))

    # Build lightweight spatial split balance: split any leaf whose edge midpoint is in active_verts_xy (2 passes)
    for _pass in range(3):
        to_split = []
        for key, span in leaves.items():
            gx, gy, d = key
            if d >= max_depth:
                continue
            hs = span >> 1
            if (
                (gx + hs, gy) in active_verts_xy
                or (gx + hs, gy + span) in active_verts_xy
                or (gx, gy + hs) in active_verts_xy
                or (gx + span, gy + hs) in active_verts_xy
            ):
                # Only split further if more than 1 level difference remains on next pass, handled cleanly by fan otherwise
                if _pass < 2:
                    to_split.append((key, span))
        if not to_split:
            break
        for key, span in to_split:
            del leaves[key]
            gx, gy, d = key
            hs = span >> 1
            for ng in ((gx, gy), (gx + hs, gy), (gx, gy + hs), (gx + hs, gy + hs)):
                leaves[(ng[0], ng[1], d + 1)] = hs
                active_verts_xy.add((ng[0], ng[1]))
                active_verts_xy.add((ng[0] + hs, ng[1]))
                active_verts_xy.add((ng[0] + hs, ng[1] + hs))
                active_verts_xy.add((ng[0], ng[1] + hs))

    vert_cache: dict[tuple[int, int], bmesh.types.BMVert] = {}

    def _get_vert(ix: int, iy: int) -> bmesh.types.BMVert:
        v = vert_cache.get((ix, iy))
        if v is not None:
            return v
        wx = ox + ix * unit
        wy = oy + iy * unit
        rz = raw_hill_z(wx, wy)
        wz = -2.5 if rz <= -1.0 else carver.carved_hill_z(wx, wy)
        v = bm_h.verts.new(Vector((wx, wy, wz)))
        vert_cache[(ix, iy)] = v
        return v

    skipped_portals = 0
    for (gx, gy, _d), span in leaves.items():
        # Collect CCW boundary corners, inserting any existing mid-edge vertices (prevents T-junction cracks!)
        hs = span >> 1
        pts_ij: list[tuple[int, int]] = [(gx, gy)]
        if (gx + hs, gy) in active_verts_xy and hs > 0:
            pts_ij.append((gx + hs, gy))
        pts_ij.append((gx + span, gy))
        if (gx + span, gy + hs) in active_verts_xy and hs > 0:
            pts_ij.append((gx + span, gy + hs))
        pts_ij.append((gx + span, gy + span))
        if (gx + hs, gy + span) in active_verts_xy and hs > 0:
            pts_ij.append((gx + hs, gy + span))
        pts_ij.append((gx, gy + span))
        if (gx, gy + hs) in active_verts_xy and hs > 0:
            pts_ij.append((gx, gy + hs))

        ring_v = [_get_vert(ix, iy) for ix, iy in pts_ij]
        # Skip completely underwater quads below sea level
        if max(v.co.z for v in ring_v) <= -1.5:
            continue

        # Check tunnel portal hollow cutout against centroid & edge midpoints
        cx_w = sum(v.co.x for v in ring_v) / len(ring_v)
        cy_w = sum(v.co.y for v in ring_v) / len(ring_v)
        cz_w = sum(v.co.z for v in ring_v) / len(ring_v)
        if carver.in_portal_throat(cx_w, cy_w, cz_w):
            skipped_portals += 1
            continue
        hit_p = False
        rn = len(ring_v)
        for k in range(rn):
            va, vb = ring_v[k], ring_v[(k + 1) % rn]
            if carver.in_portal_throat(0.5 * (va.co.x + vb.co.x), 0.5 * (va.co.y + vb.co.y), 0.5 * (va.co.z + vb.co.z)):
                hit_p = True
                break
        if hit_p:
            skipped_portals += 1
            continue

        try:
            if len(ring_v) == 4:
                f = bm_h.faces.new(ring_v)
                f.smooth = True
                if f.normal.z < 0:
                    f.normal_flip()
                for l in f.loops:
                    l[uv_h].uv = (l.vert.co.x * 0.0022, l.vert.co.y * 0.0022)
            else:
                vc = _get_vert(gx + hs, gy + hs)
                for k in range(rn):
                    va, vb = ring_v[k], ring_v[(k + 1) % rn]
                    f = bm_h.faces.new([va, vb, vc])
                    f.smooth = True
                    f.normal_update()
                    if f.normal.z < 0:
                        f.normal_flip()
                    for l in f.loops:
                        l[uv_h].uv = (l.vert.co.x * 0.0022, l.vert.co.y * 0.0022)
        except ValueError:
            pass

    # Exact post-carve road-clearance enforcement pass (4 passes) so 0 triangles exceed road_z - 0.30m
    bm_h.faces.ensure_lookup_table()
    clamped_verts = 0
    for _p in range(4):
        hit_any = False
        for f in bm_h.faces:
            vs = f.verts
            xs = [v.co.x for v in vs]
            ys = [v.co.y for v in vs]
            fx0, fx1 = min(xs), max(xs)
            fy0, fy1 = min(ys), max(ys)
            if not carver.cell_has_road_tight(fx0, fy0, fx1, fy1, margin=12.0):
                continue
            fmax_z = max(v.co.z for v in vs)
            # Gather all candidate open-air road spans intersecting face AABB (+4m margin)
            cell = carver.cell
            c0x = int(math.floor((fx0 - 4.0) / cell))
            c1x = int(math.floor((fx1 + 4.0) / cell))
            c0y = int(math.floor((fy0 - 4.0) / cell))
            c1y = int(math.floor((fy1 + 4.0) / cell))
            seen_sp = set()
            worst_cap = None
            nv = len(vs)
            cx = sum(xs) / nv
            cy = sum(ys) / nv
            cz = sum(v.co.z for v in vs) / nv
            # Sample face verts + edge midpoints + centroid + sub-points along road spans inside face
            for gcx in range(c0x, c1x + 1):
                for gcy in range(c0y, c1y + 1):
                    for sp in carver.span_grid.get((gcx, gcy), ()):
                        if sp in seen_sp:
                            continue
                        seen_sp.add(sp)
                        ax, ay, az, bx, by, bz, hw = sp
                        sp_pad = hw + 3.0
                        if max(ax, bx) < fx0 - sp_pad or min(ax, bx) > fx1 + sp_pad or max(ay, by) < fy0 - sp_pad or min(ay, by) > fy1 + sp_pad:
                            continue
                        min_rz = min(az, bz)
                        if fmax_z <= min_rz - 0.35:
                            continue
                        # Sample road span centerline directly against face 2D bounds
                        ln = math.hypot(bx - ax, by - ay)
                        steps = max(1, int(math.ceil(ln / 6.0)))
                        for k in range(steps + 1):
                            tt = k / steps
                            rx = ax + (bx - ax) * tt
                            ry = ay + (by - ay) * tt
                            rz = az + (bz - az) * tt
                            if fx0 - 1.5 <= rx <= fx1 + 1.5 and fy0 - 1.5 <= ry <= fy1 + 1.5:
                                # Approximate face Z conservatively as max vertex Z overlapping the span
                                if fmax_z > rz - 0.32:
                                    cap = rz - 0.50
                                    if worst_cap is None or cap < worst_cap:
                                        worst_cap = cap
            # Also direct check on face verts/edges/centroid
            checks = [(cx, cy, cz)]
            for k in range(nv):
                va, vb = vs[k], vs[(k + 1) % nv]
                checks.append((va.co.x, va.co.y, va.co.z))
                checks.append((0.5 * (va.co.x + vb.co.x), 0.5 * (va.co.y + vb.co.y), 0.5 * (va.co.z + vb.co.z)))
            for sx, sy, sz in checks:
                cap = carver.max_allowed_z_under_roads(sx, sy, extra_pad=3.0, clear_m=0.50)
                if cap is not None and sz > cap + 0.16:
                    if worst_cap is None or cap < worst_cap:
                        worst_cap = cap
            if worst_cap is not None:
                for v in vs:
                    if v.co.z > worst_cap:
                        v.co.z = worst_cap
                        clamped_verts += 1
                        hit_any = True
        if not hit_any:
            break

    # Remove any face whose centroid still pokes into a portal throat after clamping
    del_faces = [
        f for f in bm_h.faces
        if carver.in_portal_throat(
            sum(v.co.x for v in f.verts) / len(f.verts),
            sum(v.co.y for v in f.verts) / len(f.verts),
            sum(v.co.z for v in f.verts) / len(f.verts),
        )
    ]
    if del_faces:
        bmesh.ops.delete(bm_h, geom=del_faces, context="FACES")

    bm_h.normal_update()
    print(
        f"[BACKDROP] Carved hills: leaves={len(leaves)} verts={len(bm_h.verts)} "
        f"faces={len(bm_h.faces)} portal_cutouts={skipped_portals + len(del_faces)} clamped_verts={clamped_verts}",
        flush=True,
    )


def build_harbour_terrain():
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    mats = get_shared_materials()

    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as rnf:
        net = json.load(rnf)
    carver = TerrainCarver(net)

    # 1. Subdivided 32x32 Victoria Harbour / Rambler Channel / Ma Wan Channel water plane with clean planar UVs (B074)
    bm_w = bmesh.new()
    uv_w = bm_w.loops.layers.uv.new("UVMap")
    nx, ny = 32, 32
    x0, x1 = -16000.0, 10000.0
    y0, y1 = -10000.0, 12000.0
    grid_v = []
    for iy in range(ny + 1):
        ty = iy / ny
        wy = y0 + (y1 - y0) * ty
        row = []
        for ix in range(nx + 1):
            tx = ix / nx
            wx = x0 + (x1 - x0) * tx
            row.append(bm_w.verts.new(Vector((wx, wy, 0.0))))
        grid_v.append(row)
    for iy in range(ny):
        for ix in range(nx):
            v00 = grid_v[iy][ix]
            v10 = grid_v[iy][ix + 1]
            v11 = grid_v[iy + 1][ix + 1]
            v01 = grid_v[iy + 1][ix]
            f = bm_w.faces.new([v00, v10, v11, v01])
            f.smooth = True
            f.loops[0][uv_w].uv = (ix / nx, iy / ny)
            f.loops[1][uv_w].uv = ((ix + 1) / nx, iy / ny)
            f.loops[2][uv_w].uv = ((ix + 1) / nx, (iy + 1) / ny)
            f.loops[3][uv_w].uv = (ix / nx, (iy + 1) / ny)
    mw = bpy.data.meshes.new("Victoria_Harbour_Water")
    bm_w.to_mesh(mw)
    bm_w.free()
    mw.materials.append(mats["water_harbour"])
    col.objects.link(bpy.data.objects.new("Victoria_Harbour_Water", mw))

    # 2. Solid Hong Kong Landmasses (granite seawall + concrete urban deck at Z=+4.36m, cut clear of open-trench ramps!)
    dep_spans, dep_grid = _load_depressed_spans_xy(extra_pad=1.4)
    print(f"[BACKDROP] Open-trench depressed spans for landmass clipping: {len(dep_spans)}", flush=True)
    bm_land = bmesh.new(); uv_land = bm_land.loops.layers.uv.new("UVMap")
    bm_sea = bmesh.new(); uv_sea = bm_sea.loops.layers.uv.new("UVMap")

    kowloon_poly = [
        (22.2925, 114.1682), (22.2930, 114.1720), (22.2940, 114.1745), (22.2965, 114.1795),
        (22.2990, 114.1825), (22.3070, 114.1900), (22.3560, 114.1980), (22.3700, 114.1980),
        (22.3700, 114.1120), (22.3380, 114.1120), (22.3295, 114.1245), (22.3338, 114.1325),
        (22.3305, 114.1445), (22.3265, 114.1475), (22.3195, 114.1505), (22.3115, 114.1525),
        (22.2998, 114.1540), (22.2986, 114.1575), (22.2988, 114.1620), (22.2985, 114.1658),
        (22.2938, 114.1668), (22.2930, 114.1672),
    ]
    _add_landmass(bm_land, uv_land, bm_sea, uv_sea, kowloon_poly, z_bot=-2.0, z_top=4.36, dep_grid=dep_grid)

    tsing_yi_poly = [
        (22.3235, 114.0885), (22.3220, 114.1045), (22.3300, 114.1125), (22.3490, 114.1125),
        (22.3620, 114.1040), (22.3610, 114.0840), (22.3530, 114.0790), (22.3400, 114.0810),
    ]
    _add_landmass(bm_land, uv_land, bm_sea, uv_sea, tsing_yi_poly, z_bot=-2.0, z_top=4.36, dep_grid=dep_grid)

    hk_island_poly = [
        (22.2750, 114.1200), (22.2850, 114.1240), (22.2896, 114.1360), (22.2912, 114.1430),
        (22.2886, 114.1510), (22.2876, 114.1590), (22.2845, 114.1720), (22.2750, 114.1720),
    ]
    _add_landmass(bm_land, uv_land, bm_sea, uv_sea, hk_island_poly, z_bot=-2.0, z_top=4.36, dep_grid=dep_grid)

    ml = bpy.data.meshes.new("HK_Landmasses")
    bm_land.to_mesh(ml); bm_land.free(); ml.materials.append(mats["urban_ground_hk"])
    col.objects.link(bpy.data.objects.new("HK_Landmasses", ml))

    ms = bpy.data.meshes.new("HK_Seawalls")
    bm_sea.to_mesh(ms); bm_sea.free(); ms.materials.append(mats["kerb_granite"])
    col.objects.link(bpy.data.objects.new("HK_Seawalls", ms))

    # 3. Natural Lush Green HK Parks & Sports Grounds (clipped strictly clear of WHC & tunnel portals! B146)
    tunnel_segs = _load_tunnel_segs_xy()
    bm_p = bmesh.new(); uv_p = bm_p.loops.layers.uv.new("UVMap")
    _add_park_rect(bm_p, uv_p, 22.2990, 22.3030, 114.1701, 114.1716, tunnel_segs=tunnel_segs)  # Kowloon Park
    _add_park_rect(bm_p, uv_p, 22.3348, 22.3385, 114.1334, 114.1359, tunnel_segs=tunnel_segs)  # Lai Chi Kok Park
    _add_park_rect(bm_p, uv_p, 22.3358, 22.3375, 114.1512, 114.1536, tunnel_segs=tunnel_segs)  # SSP Sports Ground
    _add_park_rect(bm_p, uv_p, 22.2990, 22.3022, 114.1544, 114.1602, tunnel_segs=tunnel_segs)  # West Kowloon Art Park
    _add_park_rect(bm_p, uv_p, 22.2896, 22.2912, 114.1422, 114.1462, tunnel_segs=tunnel_segs)  # Sun Yat Sen Memorial Park
    _add_park_rect(bm_p, uv_p, 22.3270, 22.3283, 114.1704, 114.1732, tunnel_segs=tunnel_segs)  # Fa Hui Park
    _add_park_rect(bm_p, uv_p, 22.2988, 22.3005, 114.1770, 114.1788, tunnel_segs=tunnel_segs)  # Centenary Garden
    mp = bpy.data.meshes.new("HK_Parks")
    bm_p.to_mesh(mp); bm_p.free(); mp.materials.append(mats["park_grass"])
    col.objects.link(bpy.data.objects.new("HK_Parks", mp))

    # 4. Adaptive road-carved HK Mountain Silhouettes with hollow tunnel portal cutouts
    bm_h = bmesh.new(); uv_h = bm_h.loops.layers.uv.new("UVMap")
    _build_carved_hills_bmesh(bm_h, uv_h, carver)
    mh = bpy.data.meshes.new("HK_Hills_Backdrop")
    bm_h.to_mesh(mh)
    bm_h.free()
    mh.materials.append(mats["hillside_green"])
    col.objects.link(bpy.data.objects.new("HK_Hills_Backdrop", mh))

    out_path = os.path.join(PUBLIC_GLOBAL, "harbour_terrain.glb")
    bpy.ops.object.select_all(action="SELECT")
    export_glb(out_path, use_selection=True, draco=True)
    print(f"[BACKDROP] EXPORTED {out_path} ({os.path.getsize(out_path)//1024} KB)", flush=True)


def build_skyline_lod2():
    """Off-map Central, Kowloon Tong & Hung Hom skyline with iconic tapered HK crowns (B074)."""
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    mats = get_shared_materials()

    bm_g = bmesh.new(); uv_g = bm_g.loops.layers.uv.new("UVMap")
    bm_gg = bmesh.new(); uv_gg = bm_gg.loops.layers.uv.new("UVMap")
    bm_r = bmesh.new(); uv_r = bm_r.loops.layers.uv.new("UVMap")

    # 1. Two IFC (415m iconic stepped chamfered crown)
    x, y, _ = wgs84_to_blender(22.2852, 114.1582, 0.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _chamfer_rect_ring(x, y, 72, 72, 9), 4.3, 290.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _chamfer_rect_ring(x, y, 62, 62, 10), 290.0, 368.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _chamfer_rect_ring(x, y, 50, 50, 10), 368.0, 415.0)

    # 2. Bank of China Tower (367m asymmetric triangular diagrid peaks + twin spires)
    x, y, _ = wgs84_to_blender(22.2793, 114.1616, 0.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _rect_ring(x, y, 58, 58, 12), 4.3, 175.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _tri_ring(x - 8, y + 6, 36, 12), 175.0, 255.0)
    _add_tapered_pyramid(bm_g, uv_g, _tri_ring(x - 8, y + 6, 36, 12), 255.0, (x + 12, y - 4), 315.0)
    _add_tapered_pyramid(bm_g, uv_g, _tri_ring(x + 6, y - 4, 24, 132), 175.0, (x + 10, y - 2), 367.0)

    # 3. Central Plaza (374m triangular stepped tower + slender spire)
    x, y, _ = wgs84_to_blender(22.2800, 114.1736, 0.0)
    _add_prism_uv(bm_gg, uv_gg, bm_r, uv_r, _tri_ring(x, y, 36, 30), 4.3, 275.0)
    _add_prism_uv(bm_gg, uv_gg, bm_r, uv_r, _tri_ring(x, y, 28, 30), 275.0, 315.0)
    _add_tapered_pyramid(bm_gg, uv_gg, _tri_ring(x, y, 20, 30), 315.0, (x, y), 374.0)

    # 3b. Hopewell Centre (216m iconic cylindrical tower in Wan Chai!)
    hx, hy, _ = wgs84_to_blender(22.2747, 114.1718, 0.0)
    hopewell_ring = _ensure_ccw_xy([
        (hx + math.cos(k / 16 * math.tau) * 24.0, hy + math.sin(k / 16 * math.tau) * 24.0)
        for k in range(16)
    ])
    _add_prism_uv(bm_r, uv_r, bm_r, uv_r, hopewell_ring, 4.3, 216.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _ensure_ccw_xy([
        (hx + math.cos(k / 16 * math.tau) * 25.2, hy + math.sin(k / 16 * math.tau) * 25.2)
        for k in range(16)
    ]), 204.0, 214.0)

    # 3c. HKCEC (Hong Kong Convention & Exhibition Centre — sweeping curved harbourfront wing roof!)
    cx_e, cy_e, _ = wgs84_to_blender(22.2832, 114.1731, 0.0)
    _add_prism_uv(bm_g, uv_g, bm_r, uv_r, _rect_ring(cx_e, cy_e, 145, 76, 8.0), 4.3, 28.0)
    # Iconic vaulted wing shells layered upward
    for wing_i, (wy_off, ww, wd, wz0, wz1) in enumerate((
        (0.0, 152.0, 62.0, 28.0, 36.0),
        (6.0, 134.0, 44.0, 36.0, 44.0),
        (10.0, 108.0, 28.0, 44.0, 50.0),
    )):
        _add_prism_uv(bm_r, uv_r, bm_r, uv_r, _chamfer_rect_ring(cx_e, cy_e + wy_off, ww, wd, 10.0), wz0, wz1)

    # 4. Supporting off-map Central / Wan Chai / Kowloon Tong / Hung Hom towers (stepped setbacks)
    support_towers = [
        # Central / Wan Chai (HK Island)
        (22.2792, 114.1636, 56, 46, 305.0, False),
        (22.2802, 114.1695, 58, 50, 290.0, True),
        (22.2790, 114.1670, 50, 48, 245.0, False),
        # North Kowloon Tong / Lok Fu foothills (far north behind Prince Edward)
        (22.3400, 114.1765, 62, 54, 155.0, False),
        (22.3435, 114.1725, 58, 52, 130.0, True),
        (22.3460, 114.1680, 64, 52, 145.0, False),
        (22.3455, 114.1620, 60, 52, 128.0, False),
        (22.3485, 114.1565, 62, 50, 140.0, True),
        (22.3505, 114.1660, 66, 56, 165.0, False),
        # Hung Hom / Kai Tak (far east backdrop)
        (22.3075, 114.1875, 62, 56, 160.0, True),
        (22.3135, 114.1890, 58, 52, 142.0, False),
        (22.3205, 114.1895, 64, 54, 172.0, False),
        (22.3275, 114.1890, 60, 54, 150.0, True),
    ]
    for lat, lon, w, d, h, use_gold in support_towers:
        tx, ty, _ = wgs84_to_blender(lat, lon, 0.0)
        bm_t, uv_t = (bm_gg, uv_gg) if use_gold else (bm_g, uv_g)
        _add_prism_uv(bm_t, uv_t, bm_r, uv_r, _rect_ring(tx, ty, w, d, 0.0), 4.3, h * 0.84)
        _add_prism_uv(bm_t, uv_t, bm_r, uv_r, _rect_ring(tx, ty, w * 0.78, d * 0.78, 0.0), h * 0.84, h)

    for nm, bm, mat in (
        ("Skyline_Central_LOD2", bm_g, mats["facade_glass"]),
        ("Skyline_Gold_LOD2", bm_gg, mats["facade_goldglass"]),
        ("Skyline_Roofs_LOD2", bm_r, mats["roof_concrete"]),
    ):
        if len(bm.faces) > 0:
            me = bpy.data.meshes.new(nm)
            bm.to_mesh(me)
            me.materials.append(mat)
            col.objects.link(bpy.data.objects.new(nm, me))
        bm.free()

    out_path = os.path.join(PUBLIC_GLOBAL, "skyline_lod2.glb")
    bpy.ops.object.select_all(action="SELECT")
    export_glb(out_path, use_selection=True, draco=True, image_format="JPEG")
    print(f"[BACKDROP] EXPORTED {out_path} ({os.path.getsize(out_path)//1024} KB)", flush=True)


if __name__ == "__main__":
    build_harbour_terrain()
    build_skyline_lod2()
