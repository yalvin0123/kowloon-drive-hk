"""Build watertight physics collider GLB per chunk for Rapier3D.

Includes:
  COL_ASPHALT   (upward +Z drivable road decks across L0-L3 + land-only urban base slab)
  COL_KERB      (urban raised kerb shoulders)
  COL_BARRIER   (solid 0.5m thick viaduct parapets, tunnel walls, and viaduct pier boxes)
  COL_BUILDING  (EXACT 1:1 closed solid boxes matching every visible building & landmark!)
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

from lib.config import PUBLIC_GLOBAL, OSM_DIR, LANDSD_DIR, CHUNK_IDS, chunk_dir
from lib.projection import setup_metric_scene, export_glb, wgs84_to_blender
from lib.terrain_field import TerrainCarver
from lib.mei_foo_hero import is_mei_foo_hero_segment
from lib.gore_zones import GoreAnalyzer, get_unified_loft_seg_ids

LAND_CHUNKS = {
    "tst", "west_kowloon", "yau_ma_tei", "mong_kok", "prince_edward",
    "sham_shui_po", "cheung_sha_wan", "lai_chi_kok", "mei_foo",
    "sai_ying_pun", "sheung_wan",
}


def _t2b(p: list[float]) -> Vector:
    return Vector((p[0], -p[2], p[1]))


def _add_quad(bm, p0, p1, p2, p3, force_up=False):
    try:
        f = bm.faces.new([bm.verts.new(p0), bm.verts.new(p1), bm.verts.new(p2), bm.verts.new(p3)])
        if force_up:
            f.normal_update()
            if f.normal.z < 0:
                f.normal_flip()
        return f
    except ValueError:
        return None


def _sweep_col_ribbon(
    bm,
    pts_b: list[Vector],
    half_w: float,
    z_off: float = 0.0,
    x_off: float = 0.0,
    hw_start: float | None = None,
    hw_end: float | None = None,
):
    n = len(pts_b)
    if n < 2:
        return
    arc_s = [0.0] * n
    for i in range(1, n):
        arc_s[i] = arc_s[i - 1] + (pts_b[i] - pts_b[i - 1]).length
    tot_s = arc_s[-1]
    use_taper = (hw_start is not None or hw_end is not None) and tot_s > 0.1
    hw_s = hw_start if hw_start is not None else half_w
    hw_e = hw_end if hw_end is not None else half_w

    def _local_hw(s_pos: float) -> float:
        if not use_taper:
            return half_w
        if tot_s <= 50.0:
            return hw_s + (hw_e - hw_s) * (s_pos / tot_s)
        if s_pos < 25.0:
            return hw_s + (half_w - hw_s) * (s_pos / 25.0)
        if s_pos > tot_s - 25.0:
            return half_w + (hw_e - half_w) * ((s_pos - (tot_s - 25.0)) / 25.0)
        return half_w

    prev_l = prev_r = prev_c = None
    for i in range(n):
        p = pts_b[i]
        t = pts_b[min(i + 1, n - 1)] - pts_b[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        r = Vector((t.y, -t.x, 0.0))
        hw_loc = _local_hw(arc_s[i])
        c = Vector((p.x, p.y, p.z + z_off)) + r * x_off
        pl = c - r * hw_loc
        pr = c + r * hw_loc
        if prev_l is not None:
            fwd = c - prev_c
            fwd.z = 0.0
            if fwd.length < 1e-4:
                continue
            fwd.normalize()
            fold_l = (pl - prev_l).dot(fwd) <= 0.05
            fold_r = (pr - prev_r).dot(fwd) <= 0.05
            if fold_l and fold_r:
                continue
            if fold_l and not fold_r:
                pl = prev_l
                try:
                    f = bm.faces.new([bm.verts.new(prev_l), bm.verts.new(prev_r), bm.verts.new(pr)])
                    f.normal_update()
                    if f.normal.z < 0:
                        f.normal_flip()
                except ValueError:
                    pass
            elif fold_r and not fold_l:
                pr = prev_r
                try:
                    f = bm.faces.new([bm.verts.new(prev_l), bm.verts.new(prev_r), bm.verts.new(pl)])
                    f.normal_update()
                    if f.normal.z < 0:
                        f.normal_flip()
                except ValueError:
                    pass
            else:
                _add_quad(bm, prev_l, prev_r, pr, pl, force_up=True)
        prev_l, prev_r, prev_c = pl, pr, c


def _simplify_run(run: list[Vector], tol: float = 0.08) -> list[Vector]:
    if len(run) <= 2:
        return run
    out = [run[0]]
    for i in range(1, len(run) - 1):
        a, b, c = out[-1], run[i], run[i + 1]
        ac = c - a
        ln = ac.length
        if ln < 1e-4:
            continue
        t = max(0.0, min(1.0, (b - a).dot(ac) / (ln * ln)))
        if (b - (a + ac * t)).length > tol:
            out.append(b)
    out.append(run[-1])
    return out


def _sweep_solid_wall(bm, pts_b: list[Vector], x_off: float, height: float = 1.6, half_thick: float = 0.28):
    """Real 0.56m thick closed collision wall (prevents high-speed tunneling!)."""
    pts_b = _simplify_run(pts_b)
    prev = None
    for i in range(len(pts_b)):
        p = pts_b[i]
        t = pts_b[min(i + 1, len(pts_b) - 1)] - pts_b[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        r = Vector((t.y, -t.x, 0.0))
        c = p + r * x_off
        bl = c - r * half_thick
        br = c + r * half_thick
        tl = bl + Vector((0, 0, height))
        tr = br + Vector((0, 0, height))
        if prev is not None:
            pbl, pbr, ptl, ptr = prev
            _add_quad(bm, pbl, ptl, tl, bl)
            _add_quad(bm, pbr, br, tr, ptr)
            _add_quad(bm, ptl, ptr, tr, tl, force_up=True)
        prev = (bl, br, tl, tr)


def _add_closed_prism(bm, ring: list[list[float]], z0: float, z1: float):
    n = len(ring)
    if n < 3 or z1 <= z0:
        return
    for i in range(n):
        ax, ay = ring[i]
        bx, by = ring[(i + 1) % n]
        _add_quad(bm, Vector((ax, ay, z0)), Vector((bx, by, z0)), Vector((bx, by, z1)), Vector((ax, ay, z1)))
    try:
        top = bm.faces.new([bm.verts.new(Vector((p[0], p[1], z1))) for p in ring])
        top.normal_update()
        if top.normal.z < 0:
            top.normal_flip()
    except ValueError:
        pass


def _build_l1_grid(net: dict, cell: float = 64.0) -> dict:
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        if s["layer"] != 1:
            continue
        hw = s["width"] * 0.5
        sid = s["id"]
        pts = [(p[0], -p[2]) for p in s["pts"]]
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            pad = hw + 2.0
            c0x, c1x = int(math.floor((min(ax, bx) - pad) / cell)), int(math.floor((max(ax, bx) + pad) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - pad) / cell)), int(math.floor((max(ay, by) + pad) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append((ax, ay, bx, by, hw, sid))
    return grid


def _hits_other_l1(x: float, y: float, self_id: int, grid: dict, pad: float = 0.65, cell: float = 64.0) -> bool:
    for ax, ay, bx, by, hw, sid in grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))), ()):
        if sid == self_id:
            continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
            return True
    return False


def _subdivide_pts_adaptive(pts_b: list[Vector], near_fn, fine_step: float = 3.5, coarse_step: float = 16.0) -> list[Vector]:
    out = [pts_b[0]]
    for i in range(len(pts_b) - 1):
        a, b = pts_b[i], pts_b[i + 1]
        ln = (b - a).length
        if ln <= fine_step:
            out.append(b)
            continue
        mid = (a + b) * 0.5
        step = fine_step if (near_fn(a) or near_fn(mid) or near_fn(b)) else coarse_step
        if ln <= step:
            out.append(b)
        else:
            n = max(2, int(math.ceil(ln / step)))
            for k in range(1, n + 1):
                out.append(a.lerp(b, k / n))
    return out


def _build_elev_grid(net: dict, cell: float = 64.0) -> dict:
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        pts = s["pts"]
        if max(p[1] for p in pts) < 4.65:
            continue
        hw = s["width"] * 0.5
        sid = s["id"]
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


def _hits_other_elev(x: float, y: float, z: float, self_id: int, grid: dict, pad: float = 0.65, dz_tol: float = 3.2, cell: float = 64.0, lower_id_only: bool = False) -> bool:
    for ax, ay, bx, by, zm, hw, sid in grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))), ()):
        if sid == self_id or abs(zm - z) >= dz_tol:
            continue
        if lower_id_only and sid >= self_id:
            continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
            return True
    return False


def _build_depressed_grid(net: dict, extra_pad: float = 1.2, cell: float = 64.0) -> dict:
    """Spatial grid of open-trench road spans (-5.5m < z_mid < 4.30m) for cutting COL_ASPHALT safety slab."""
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        pad = s["width"] * 0.5 + extra_pad
        pts = s["pts"]
        for i in range(len(pts) - 1):
            z_mid = (pts[i][1] + pts[i + 1][1]) * 0.5
            if not (-5.5 < z_mid < 4.30):
                continue
            ax, ay = pts[i][0], -pts[i][2]
            bx, by = pts[i + 1][0], -pts[i + 1][2]
            sp = (ax, ay, bx, by, pad)
            m = pad + 32.0
            c0x, c1x = int(math.floor((min(ax, bx) - m) / cell)), int(math.floor((max(ax, bx) + m) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - m) / cell)), int(math.floor((max(ay, by) + m) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append(sp)
    return grid


def _build_all_node_grid(net: dict, cell: float = 4.0) -> dict:
    """Spatial grid of ALL road vertices (endpoints + interior) for detecting elevated map-border dead-ends."""
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        sid = s["id"]
        for p in s["pts"]:
            px, py = p[0], -p[2]
            grid.setdefault((int(math.floor(px / cell)), int(math.floor(py / cell))), []).append((sid, px, py))
    return grid


def _has_neighbor_within(x: float, y: float, self_id: int, grid: dict, radius: float = 2.0, cell: float = 4.0) -> bool:
    gx, gy = int(math.floor(x / cell)), int(math.floor(y / cell))
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for sid, nx, ny in grid.get((gx + dx, gy + dy), ()):
                if sid != self_id and math.hypot(nx - x, ny - y) <= radius:
                    return True
    return False


def _pt_seg_dist(x: float, y: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
    return math.hypot(x - (ax + t * dx), y - (ay + t * dy))


def _emit_holed_slab(bm, min_x: float, max_x: float, min_y: float, max_y: float, z: float, dep_grid: dict, coarse: float = 60.0, fine: float = 6.0):
    """Hybrid-grid COL_ASPHALT safety slab (60m coarse, 6m fine near depressed -5.5..4.30m spans)."""
    nx = max(1, int(math.ceil((max_x - min_x) / coarse)))
    ny = max(1, int(math.ceil((max_y - min_y) / coarse)))
    dx = (max_x - min_x) / nx
    dy = (max_y - min_y) / ny
    cell_g = 64.0
    for ix in range(nx):
        cx0, cx1 = min_x + ix * dx, min_x + (ix + 1) * dx
        for iy in range(ny):
            cy0, cy1 = min_y + iy * dy, min_y + (iy + 1) * dy
            near = []
            seen = set()
            for gx in range(int(math.floor(cx0 / cell_g)), int(math.floor(cx1 / cell_g)) + 1):
                for gy in range(int(math.floor(cy0 / cell_g)), int(math.floor(cy1 / cell_g)) + 1):
                    for sp in dep_grid.get((gx, gy), ()):
                        if sp not in seen:
                            ax, ay, bx, by, pad = sp
                            m = pad + 18.0
                            if max(ax, bx) >= cx0 - m and min(ax, bx) <= cx1 + m and max(ay, by) >= cy0 - m and min(ay, by) <= cy1 + m:
                                seen.add(sp)
                                near.append(sp)
            if not near:
                _add_quad(bm, Vector((cx0, cy0, z)), Vector((cx1, cy0, z)), Vector((cx1, cy1, z)), Vector((cx0, cy1, z)), force_up=True)
                continue
            fnx = max(1, int(math.ceil((cx1 - cx0) / fine)))
            fny = max(1, int(math.ceil((cy1 - cy0) / fine)))
            fdx = (cx1 - cx0) / fnx
            fdy = (cy1 - cy0) / fny
            for fx in range(fnx):
                px0, px1 = cx0 + fx * fdx, cx0 + (fx + 1) * fdx
                for fy in range(fny):
                    py0, py1 = cy0 + fy * fdy, cy0 + (fy + 1) * fdy
                    mcx, mcy = (px0 + px1) * 0.5, (py0 + py1) * 0.5
                    hit = False
                    for ax, ay, bx, by, pad in near:
                        if _pt_seg_dist(mcx, mcy, ax, ay, bx, by) < pad:
                            hit = True
                            break
                    if not hit:
                        _add_quad(bm, Vector((px0, py0, z)), Vector((px1, py0, z)), Vector((px1, py1, z)), Vector((px0, py1, z)), force_up=True)


def build_chunk_colliders(
    chunk_id: str,
    net: dict,
    l1_grid: dict | None = None,
    elev_grid: dict | None = None,
    dep_grid: dict | None = None,
    node_grid: dict | None = None,
    carver: TerrainCarver | None = None,
    gore: GoreAnalyzer | None = None,
    skip_hero: bool = True,
) -> dict:
    segs = [
        s for s in net["segments"]
        if s["chunk"] == chunk_id and (not skip_hero or not is_mei_foo_hero_segment(s))
    ]
    if not segs:
        return {"chunk": chunk_id, "segs": 0}
    if l1_grid is None:
        l1_grid = _build_l1_grid(net)
    if elev_grid is None:
        elev_grid = _build_elev_grid(net)
    if dep_grid is None:
        dep_grid = _build_depressed_grid(net)
    if node_grid is None:
        node_grid = _build_all_node_grid(net)
    if carver is None:
        carver = TerrainCarver(net)
    if gore is None:
        gore = GoreAnalyzer(net)

    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection

    bm_asph = bmesh.new()
    bm_barr = bmesh.new()
    bm_kerb = bmesh.new()
    bm_bldg = bmesh.new()

    # Strict 12m clearance set containing ONLY true non-tunnel-connected mouths of tunnel=True segments
    tun_ep_grid: dict[tuple[int, int], list[tuple[int, float, float]]] = {}
    for ts in net["segments"]:
        if ts.get("tunnel"):
            for ep in (ts["pts"][0], ts["pts"][-1]):
                ex, ey = ep[0], -ep[2]
                tun_ep_grid.setdefault((int(math.floor(ex / 2.0)), int(math.floor(ey / 2.0))), []).append((ts["id"], ex, ey))

    def _is_true_portal(pt: Vector, self_id: int) -> bool:
        gx, gy = int(math.floor(pt.x / 2.0)), int(math.floor(pt.y / 2.0))
        for dx_c in (-1, 0, 1):
            for dy_c in (-1, 0, 1):
                for oid, ex, ey in tun_ep_grid.get((gx + dx_c, gy + dy_c), ()):
                    if oid != self_id and math.hypot(pt.x - ex, pt.y - ey) <= 1.5:
                        return False
        return True

    true_portal_pts: list[tuple[float, float, float]] = []
    for ts in net["segments"]:
        if ts.get("tunnel"):
            for ep in (ts["pts"][0], ts["pts"][-1]):
                eb = _t2b(ep)
                if _is_true_portal(eb, ts["id"]):
                    true_portal_pts.append((eb.x, eb.y, eb.z))

    def _near_true_portal(x: float, y: float, z: float, rad: float = 12.0, dz_max: float = 4.5) -> bool:
        r2 = rad * rad
        for px, py, pz in true_portal_pts:
            if abs(z - pz) < dz_max and (x - px) ** 2 + (y - py) ** 2 < r2:
                return True
        return False

    # Build merge/diverge endpoint proximity set so barrier tips never protrude into adjacent ramp openings
    elev_ep_counts: dict[tuple[int, int, int], int] = {}
    ramp_tips: list[tuple[float, float, float]] = []
    for ts in net["segments"]:
        if ts.get("tunnel"):
            continue
        t_elev = ts["layer"] >= 2 or ts.get("bridge")
        if not t_elev and ts.get("kind") != "ramp":
            continue
        for ep_i in (0, -1):
            eb = _t2b(ts["pts"][ep_i])
            if ts.get("kind") == "ramp":
                ramp_tips.append((eb.x, eb.y, eb.z))
            ek = (int(round(eb.x / 1.5)), int(round(eb.y / 1.5)), int(round(eb.z / 2.2)))
            elev_ep_counts[ek] = elev_ep_counts.get(ek, 0) + 1
    merge_tips: list[tuple[float, float, float]] = list(ramp_tips)
    for ts in net["segments"]:
        if ts.get("tunnel"):
            continue
        if ts["layer"] < 2 and not ts.get("bridge"):
            continue
        for ep_i in (0, -1):
            eb = _t2b(ts["pts"][ep_i])
            ek = (int(round(eb.x / 1.5)), int(round(eb.y / 1.5)), int(round(eb.z / 2.2)))
            if elev_ep_counts.get(ek, 0) >= 3:
                merge_tips.append((eb.x, eb.y, eb.z))
    merge_grid: dict[tuple[int, int], list[tuple[float, float, float]]] = {}
    for mx, my, mz in merge_tips:
        merge_grid.setdefault((int(math.floor(mx / 16.0)), int(math.floor(my / 16.0))), []).append((mx, my, mz))

    def _near_merge_tip(x: float, y: float, z: float, rad: float = 3.2) -> bool:
        r2 = rad * rad
        gx, gy = int(math.floor(x / 16.0)), int(math.floor(y / 16.0))
        for dx_c in (-1, 0, 1):
            for dy_c in (-1, 0, 1):
                for mx, my, mz in merge_grid.get((gx + dx_c, gy + dy_c), ()):
                    if abs(z - mz) < 2.2 and (x - mx) ** 2 + (y - my) ** 2 < r2:
                        return True
        return False

    min_x = min_y = 1e9
    max_x = max_y = -1e9

    unified_ids = get_unified_loft_seg_ids()
    for s in segs:
        if s["id"] in unified_ids:
            continue
        pts_b = gore.snap_segment_points(s)
        if len(pts_b) < 2:
            continue
        hw = s["width"] * 0.5
        hw_s = s["startWidth"] * 0.5 + 0.45 if "startWidth" in s else None
        hw_e = s["endWidth"] * 0.5 + 0.45 if "endWidth" in s else None
        layer = s["layer"]
        _sweep_col_ribbon(bm_asph, pts_b, hw + 0.45, z_off=0.0, hw_start=hw_s, hw_end=hw_e)
        for p in pts_b:
            min_x = min(min_x, p.x); max_x = max(max_x, p.x)
            min_y = min(min_y, p.y); max_y = max(max_y, p.y)
        has_elev_span = (not s.get("tunnel")) and bool(layer >= 2 or s.get("bridge") or max(p.z for p in pts_b) > 4.65)
        if has_elev_span:
            sid = s["id"]
            kind = s["kind"]
            is_hwy = chunk_id.startswith("highway_")
            pts_sub_e = _subdivide_pts_adaptive(
                pts_b,
                lambda pt, _sid=sid, _hw=hw: _hits_other_elev(pt.x, pt.y, pt.z, _sid, elev_grid, pad=_hw + 1.8),
                fine_step=6.0 if is_hwy else 3.5,
                coarse_step=20.0 if is_hwy else 16.0,
            )
            arc_sub = [0.0] * len(pts_sub_e)
            for _ai in range(1, len(pts_sub_e)):
                arc_sub[_ai] = arc_sub[_ai - 1] + math.hypot(
                    pts_sub_e[_ai].x - pts_sub_e[_ai - 1].x,
                    pts_sub_e[_ai].y - pts_sub_e[_ai - 1].y,
                )
            tot_sub = arc_sub[-1]
            for sgn in (-1.0, 1.0):
                b_off = sgn * (hw + 0.25)
                run = []
                for i in range(len(pts_sub_e) - 1):
                    pa, pb = pts_sub_e[i], pts_sub_e[i + 1]
                    t = pb - pa; t.z = 0.0
                    if t.length < 1e-4:
                        continue
                    t.normalize()
                    sdir = (t.x, t.y)
                    r = Vector((t.y, -t.x, 0.0))
                    mid = (pa + pb) * 0.5
                    s_from_start = 0.5 * (arc_sub[i] + arc_sub[i + 1])
                    s_from_end = tot_sub - s_from_start
                    is_gore_open = gore.is_gore_open_side(sid, s_from_start, s_from_end, sgn)
                    pa_b = pa + r * b_off
                    mid_b = mid + r * b_off
                    pb_b = pb + r * b_off
                    ok_l1 = (mid.z >= 9.0) or (not _hits_other_l1(mid_b.x, mid_b.y, sid, l1_grid, pad=2.0))
                    hit_same_dir = gore.hits_elev_with_dir(
                        mid_b.x, mid_b.y, mid.z, sid, self_dir=sdir, pad=1.4, same_dir_only=True
                    )
                    hit_ov = (
                        hit_same_dir
                        or _hits_other_elev(pa_b.x, pa_b.y, pa.z, sid, elev_grid, pad=0.35)
                        or _hits_other_elev(mid_b.x, mid_b.y, mid.z, sid, elev_grid, pad=0.35)
                        or _hits_other_elev(pb_b.x, pb_b.y, pb.z, sid, elev_grid, pad=0.35)
                    )
                    if hit_ov and not hit_same_dir:
                        hit_strict = gore.hits_elev_with_dir(mid_b.x, mid_b.y, mid.z, sid, self_dir=sdir, pad=-0.15, opposing_only=True)
                        hit_opp_lower = gore.hits_elev_with_dir(mid_b.x, mid_b.y, mid.z, sid, self_dir=sdir, pad=0.90, opposing_only=True, lower_id_only=True)
                        if not hit_strict and not hit_opp_lower:
                            hit_ov = False
                    if (
                        (not is_gore_open)
                        and mid.z >= 4.55
                        and ok_l1
                        and not hit_ov
                        and not _near_merge_tip(mid_b.x, mid_b.y, mid.z, 2.2)
                        and not _near_true_portal(mid_b.x, mid_b.y, mid_b.z, 12.0)
                    ):
                        if not run:
                            run = [pa, pb]
                        else:
                            run.append(pb)
                    else:
                        if len(run) >= 2:
                            _sweep_solid_wall(bm_barr, run, b_off, height=1.8, half_thick=0.28)
                        run = []
                if len(run) >= 2:
                    _sweep_solid_wall(bm_barr, run, b_off, height=1.8, half_thick=0.28)
            # Central median collision wall matching visual Jersey divider
            if (not s["oneWay"] and (layer >= 2 or kind in ("expressway", "trunk"))) or (layer >= 2 and s.get("hasMedian")):
                run_m = []
                for i in range(len(pts_sub_e) - 1):
                    pa, pb = pts_sub_e[i], pts_sub_e[i + 1]
                    if ((pa + pb) * 0.5).z >= 4.75:
                        if not run_m:
                            run_m = [pa, pb]
                        else:
                            run_m.append(pb)
                    else:
                        if len(run_m) >= 2:
                            _sweep_solid_wall(bm_barr, run_m, 0.0, height=1.5, half_thick=0.25)
                        run_m = []
                if len(run_m) >= 2:
                    _sweep_solid_wall(bm_barr, run_m, 0.0, height=1.5, half_thick=0.25)
        elif layer == 0 or s.get("tunnel"):
            _sweep_solid_wall(bm_barr, pts_b, -(hw + 0.55), height=4.2, half_thick=0.35)
            _sweep_solid_wall(bm_barr, pts_b, (hw + 0.55), height=4.2, half_thick=0.35)
        elif s["kind"] in ("expressway", "trunk", "ramp") and layer == 1:
            sid = s["id"]
            pts_sub = _subdivide_pts_adaptive(
                pts_b,
                lambda pt, _sid=sid, _hw=hw: _hits_other_l1(pt.x, pt.y, _sid, l1_grid, pad=_hw + 2.0),
                fine_step=4.0,
                coarse_step=14.0,
            )
            for sgn in (-1.0, 1.0):
                k_off = sgn * (hw + 0.35)
                run = []
                for i in range(len(pts_sub) - 1):
                    pa, pb = pts_sub[i], pts_sub[i + 1]
                    t = pb - pa; t.z = 0.0
                    if t.length < 1e-4:
                        continue
                    t.normalize()
                    r = Vector((t.y, -t.x, 0.0))
                    mid = (pa + pb) * 0.5 + r * k_off
                    if mid.z >= 4.25 and not _hits_other_l1(mid.x, mid.y, sid, l1_grid, pad=1.2) and not _near_true_portal(mid.x, mid.y, mid.z, 12.0):
                        if not run:
                            run = [pa, pb]
                        else:
                            run.append(pb)
                    else:
                        if len(run) >= 2:
                            _sweep_solid_wall(bm_barr, run, k_off, height=1.2, half_thick=0.22)
                        run = []
                if len(run) >= 2:
                    _sweep_solid_wall(bm_barr, run, k_off, height=1.2, half_thick=0.22)
        elif s["kind"] in ("arterial", "secondary") and layer == 1:
            sid = s["id"]
            pts_sub = _subdivide_pts_adaptive(
                pts_b,
                lambda pt, _sid=sid, _hw=hw: _hits_other_l1(pt.x, pt.y, _sid, l1_grid, pad=_hw + 3.0),
                fine_step=3.5,
                coarse_step=12.0,
            )
            for sgn in (-1.0, 1.0):
                k_off = sgn * (hw + 0.45)
                run = []
                for i in range(len(pts_sub) - 1):
                    pa, pb = pts_sub[i], pts_sub[i + 1]
                    t = pb - pa; t.z = 0.0
                    if t.length < 1e-4:
                        continue
                    t.normalize()
                    r = Vector((t.y, -t.x, 0.0))
                    mid = (pa + pb) * 0.5 + r * k_off
                    if not _hits_other_l1(mid.x, mid.y, sid, l1_grid, pad=0.65):
                        if not run:
                            run = [pa, pb]
                        else:
                            run.append(pb)
                    else:
                        if len(run) >= 2:
                            _sweep_col_ribbon(bm_kerb, run, 0.4, z_off=0.10, x_off=k_off)
                        run = []
                if len(run) >= 2:
                    _sweep_col_ribbon(bm_kerb, run, 0.4, z_off=0.10, x_off=k_off)

        # Cut-and-fill hillside retaining wall colliders matching visual walls
        if not s.get("tunnel") and layer >= 1:
            sid = s["id"]
            for sgn in (-1.0, 1.0):
                w_off = sgn * (hw + 1.40)
                for i in range(len(pts_b) - 1):
                    pa, pb = pts_b[i], pts_b[i + 1]
                    t = pb - pa; t.z = 0.0
                    if t.length < 0.5:
                        continue
                    t.normalize()
                    r = Vector((t.y, -t.x, 0.0))
                    mid = (pa + pb) * 0.5
                    mside = mid + r * w_off
                    wh = carver.needs_cut_wall(mside.x, mside.y, mid.z)
                    if wh > 0.0 and not _hits_other_l1(mside.x, mside.y, sid, l1_grid, pad=1.2) and not _near_true_portal(mside.x, mside.y, mside.z, 12.0):
                        _sweep_solid_wall(bm_barr, [pa, pb], w_off, height=wh + 0.25, half_thick=0.30)

    # Unified lofted ramp-to-mainline COL_ASPHALT/COL_BARRIER (if any unified pair belongs to this non-hero chunk)
    chunk_seg_ids = {s["id"] for s in segs}
    gore.emit_unified_junction_lofts(
        chunk_seg_ids,
        None, None, None, None, None, None, None, None, None, None,
        bm_casph=bm_asph,
        bm_cbarr=bm_barr,
        sweep_col_wall_fn=_sweep_solid_wall,
    )

    # Blended gore deck COL_ASPHALT wedges matching visual gore decks
    gore.emit_gore_wedges(chunk_seg_ids, None, None, None, None, None, None, None, None, bm_casph=bm_asph)

    # Solid end-of-world COL_BARRIER caps across elevated dead-ends (y > 6.5m with 0 connected neighbors within 2.0m XZ)
    dead_caps = 0
    unified_ids = get_unified_loft_seg_ids()
    for s in segs:
        if s["id"] in unified_ids:
            continue
        pts_b = gore.snap_segment_points(s)
        if len(pts_b) < 2:
            continue
        hw = s["width"] * 0.5
        sid = s["id"]
        for end_i, nxt_i in ((0, 1), (-1, -2)):
            pe = pts_b[end_i]
            if pe.z <= 6.5:
                continue
            if not _has_neighbor_within(pe.x, pe.y, sid, node_grid, radius=2.0):
                td = pe - pts_b[nxt_i]; td.z = 0.0
                if td.length < 1e-4:
                    continue
                td.normalize()
                rd = Vector((td.y, -td.x, 0.0))
                _sweep_solid_wall(bm_barr, [pe - rd * (hw + 0.5), pe + rd * (hw + 0.5)], 0.0, height=2.0, half_thick=0.35)
                dead_caps += 1

    # Solid waterfront seawall COL_BARRIER (1.8m tall, 0.6m thick) on TST & Sheung Wan harbourfronts!
    if chunk_id == "tst":
        sw_ll = [
            (22.2929, 114.1672), (22.2932, 114.1718), (22.2942, 114.1745),
            (22.2966, 114.1792), (22.2989, 114.1820),
        ]
        sw_pts = [Vector((*wgs84_to_blender(la, lo, 0.0)[:2], 4.48)) for la, lo in sw_ll]
        _sweep_solid_wall(bm_barr, sw_pts, 0.0, height=1.8, half_thick=0.30)
    elif chunk_id == "sheung_wan":
        sw_ll = [(22.2886, 114.1510), (22.2876, 114.1590)]
        sw_pts = [Vector((*wgs84_to_blender(la, lo, 0.0)[:2], 4.48)) for la, lo in sw_ll]
        _sweep_solid_wall(bm_barr, sw_pts, 0.0, height=1.8, half_thick=0.30)

    # Add land-only safety ground slab cut cleanly around open-trench depressed spans (-5.5 < z < 4.30)
    if chunk_id in LAND_CHUNKS and max_x > min_x:
        pad = 120.0
        _emit_holed_slab(bm_asph, min_x - pad, max_x + pad, min_y - pad, max_y + pad, 4.44, dep_grid, coarse=60.0, fine=6.0)

    # Exact 1:1 SOLID COL_BUILDING boxes matching every visible building & landmark
    # Prefer LandsD accepted buildings over OSM fallback
    landsd_acc_path = os.path.join(LANDSD_DIR, f"accepted_landsd_{chunk_id}.json")
    osm_acc_path = os.path.join(OSM_DIR, f"accepted_bldgs_{chunk_id}.json")
    acc_path = landsd_acc_path if os.path.exists(landsd_acc_path) else osm_acc_path
    bldg_source = "landsd" if acc_path == landsd_acc_path and os.path.exists(landsd_acc_path) else "osm"
    bldg_count = 0
    if os.path.exists(acc_path):
        with open(acc_path, "r", encoding="utf-8") as af:
            prisms = json.load(af)
        for pr in prisms:
            _add_closed_prism(bm_bldg, pr["ring"], pr["z0"], pr["z1"])
            bldg_count += 1

    # Solid viaduct pier collision boxes
    piers_path = os.path.join(OSM_DIR, f"piers_{chunk_id}.json")
    pier_count = 0
    if os.path.exists(piers_path):
        with open(piers_path, "r") as pf:
            piers = json.load(pf)
        for pr in piers:
            px, py, z0, z1, rad = pr["x"], pr["y"], pr.get("z0", -2.0), pr["z1"], pr["r"]
            ring = [[px - rad, py - rad], [px + rad, py - rad], [px + rad, py + rad], [px - rad, py + rad]]
            _add_closed_prism(bm_barr, ring, z0, z1)
            pier_count += 1

    created = []
    for name, bm in (("COL_ASPHALT", bm_asph), ("COL_BARRIER", bm_barr), ("COL_KERB", bm_kerb), ("COL_BUILDING", bm_bldg)):
        if len(bm.faces) > 0:
            if name == "COL_ASPHALT":
                bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.03)
                bmesh.ops.triangulate(bm, faces=bm.faces[:])
                tiny = [f for f in bm.faces if f.calc_area() < 1e-4]
                if tiny:
                    bmesh.ops.delete(bm, geom=tiny, context="FACES")
                for f in bm.faces:
                    f.normal_update()
                    if f.normal.z < 0:
                        f.normal_flip()
            bm.normal_update()
            me = bpy.data.meshes.new(name)
            bm.to_mesh(me)
            o = bpy.data.objects.new(name, me)
            col.objects.link(o)
            created.append(o)
        bm.free()

    out_path = os.path.join(chunk_dir(chunk_id), f"colliders_{chunk_id}.glb")
    bpy.ops.object.select_all(action="DESELECT")
    for o in created:
        o.select_set(True)
    export_glb(out_path, use_selection=True, draco=True, export_materials="NONE", draco_level=6)
    mb = os.path.getsize(out_path) / (1024 * 1024)
    print(f"[COL] {chunk_id}: bldgs={bldg_count}({bldg_source}) piers={pier_count} dead_caps={dead_caps} objs={len(created)} size={mb:.2f}MB", flush=True)
    return {"chunk": chunk_id, "bldgs": bldg_count, "bldgSource": bldg_source, "piers": pier_count, "deadCaps": dead_caps, "sizeMB": round(mb, 2)}


if __name__ == "__main__":
    argv = sys.argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    target_chunks = args if args else CHUNK_IDS
    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)
    l1_grid = _build_l1_grid(net)
    elev_grid = _build_elev_grid(net)
    dep_grid = _build_depressed_grid(net)
    node_grid = _build_all_node_grid(net)
    carver = TerrainCarver(net)
    gore = GoreAnalyzer(net)
    for cid in target_chunks:
        build_chunk_colliders(cid, net, l1_grid, elev_grid, dep_grid, node_grid, carver=carver, gore=gore, skip_hero=True)
