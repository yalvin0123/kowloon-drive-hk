"""Build authentic, upward-normal (+Z) Hong Kong multi-level road, viaduct, bridge & tunnel meshes.

Fixes every road visual & design defect:
  - 100% +Z upward CCW face winding on all carriageways, markings, yellow boxes & sidewalks!
  - Raised tiled HK sidewalks (+0.15m) with granite kerbs along arterials & secondary streets.
  - Raised concrete central medians + trimmed green HK planter hedges (clipped back from junctions).
  - Kowloon-type galvanized steel pedestrian guardrails behind arterial kerbs.
  - Crisp LHT lane markings, double-yellow kerb lines, BUS ONLY lanes, yellow box junctions,
    white stop lines, yellow pedestrian crossings, and aligned LHT lane arrows (clipped clear of junctions!).
  - Iconic Tsing Ma Bridge (206m H-towers + catenary suspension cables + suspenders),
    Ting Kau Bridge (3 towers + stay cables), and Stonecutters Bridge (twin 298m towers + stay fans).
  - Saves pier positions per chunk to assets/osm/piers_<chunk>.json for matching COL_BARRIER collision boxes.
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

from lib.config import PUBLIC_GLOBAL, OSM_DIR, CHUNK_IDS, chunk_dir
from lib.projection import setup_metric_scene, export_glb, wgs84_to_blender
from lib.materials import get_shared_materials
from lib.terrain_field import TerrainCarver
from lib.mei_foo_hero import is_mei_foo_hero_segment
from lib.gore_zones import GoreAnalyzer, get_unified_loft_seg_ids


def _t2b(p: list[float]) -> Vector:
    """Three.js Y-up (x, y, z) -> Blender Z-up (x, -z, y)."""
    return Vector((p[0], -p[2], p[1]))


def _add_quad(bm, uv_layer, p0, p1, p2, p3, u0=0.0, v0=0.0, u1=1.0, v1=1.0):
    try:
        vs = [bm.verts.new(p0), bm.verts.new(p1), bm.verts.new(p2), bm.verts.new(p3)]
        f = bm.faces.new(vs)
        f.loops[0][uv_layer].uv = (u0, v0)
        f.loops[1][uv_layer].uv = (u1, v0)
        f.loops[2][uv_layer].uv = (u1, v1)
        f.loops[3][uv_layer].uv = (u0, v1)
        return f
    except ValueError:
        return None


def _add_tri(bm, uv_layer, p0, p1, p2):
    try:
        vs = [bm.verts.new(p0), bm.verts.new(p1), bm.verts.new(p2)]
        f = bm.faces.new(vs)
        for l in f.loops:
            l[uv_layer].uv = (0.5, 0.5)
        return f
    except ValueError:
        return None


def _build_mesh_obj(name: str, bm, mat, col, force_up_tri: bool = False, weld_dist: float = 0.0):
    if len(bm.faces) == 0:
        bm.free()
        return None
    if force_up_tri:
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        tiny = [f for f in bm.faces if f.calc_area() < 1e-4]
        if tiny:
            bmesh.ops.delete(bm, geom=tiny, context="FACES")
        for f in bm.faces:
            f.normal_update()
            if f.normal.z < 0.0:
                f.normal_flip()
        if len(bm.faces) == 0:
            bm.free()
            return None
    if weld_dist > 0.0:
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=weld_dist)
        bm.normal_update()
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    col.objects.link(obj)
    return obj


def _dist_to_l1(x: float, y: float, l1_segs) -> float:
    best = 1e9
    for ax, ay, bx, by, hw in l1_segs:
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        if l2 < 1e-4:
            d = math.hypot(x - ax, y - ay) - hw
        else:
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
            d = math.hypot(x - (ax + t * dx), y - (ay + t * dy)) - hw
        if d < best:
            best = d
    return best


def _near_junction(x: float, y: float, juncs: list[tuple[float, float, float]], extra: float = 0.0) -> bool:
    for jx, jy, rad in juncs:
        if math.hypot(x - jx, y - jy) < rad + extra:
            return True
    return False


def _calc_tapered_hw_list(
    pts_b: list[Vector],
    half_w: float,
    hw_start: float | None = None,
    hw_end: float | None = None,
) -> list[float]:
    n = len(pts_b)
    if n == 0:
        return []
    if hw_start is None and hw_end is None:
        return [half_w] * n
    arc_s = [0.0] * n
    for i in range(1, n):
        arc_s[i] = arc_s[i - 1] + (pts_b[i] - pts_b[i - 1]).length
    tot_s = arc_s[-1]
    if tot_s <= 0.1:
        return [half_w] * n
    hw_s = hw_start if hw_start is not None else half_w
    hw_e = hw_end if hw_end is not None else half_w
    out = []
    for s_pos in arc_s:
        if tot_s <= 50.0:
            out.append(hw_s + (hw_e - hw_s) * (s_pos / tot_s))
        elif s_pos < 25.0:
            out.append(hw_s + (half_w - hw_s) * (s_pos / 25.0))
        elif s_pos > tot_s - 25.0:
            out.append(half_w + (hw_e - half_w) * ((s_pos - (tot_s - 25.0)) / 25.0))
        else:
            out.append(half_w)
    return out


def _sweep_ribbon(
    bm,
    uv_layer,
    pts_b: list[Vector],
    half_w: float,
    z_off: float = 0.0,
    u_scale: float = 0.14,
    v_scale: float = 0.08,
    x_off: float = 0.0,
    hw_start: float | None = None,
    hw_end: float | None = None,
    t_start: Vector | None = None,
    t_end: Vector | None = None,
    extend_ends: float = 0.0,
    world_v_origin: bool = True,
):
    """Bowtie-safe CCW (+Z UP) road ribbon with continuous world V, shared endpoint tangents & width tapering."""
    n = len(pts_b)
    if n < 2:
        return
    work_pts = [p.copy() for p in pts_b]
    if extend_ends > 0.0:
        if t_start is None:
            d0 = work_pts[1] - work_pts[0]; d0.z = 0.0
            if d0.length > 1e-4:
                work_pts[0] = work_pts[0] - d0.normalized() * extend_ends
        if t_end is None:
            d1 = work_pts[-1] - work_pts[-2]; d1.z = 0.0
            if d1.length > 1e-4:
                work_pts[-1] = work_pts[-1] + d1.normalized() * extend_ends

    arc_s = [0.0] * n
    for i in range(1, n):
        arc_s[i] = arc_s[i - 1] + (work_pts[i] - work_pts[i - 1]).length
    hw_list = _calc_tapered_hw_list(work_pts, half_w, hw_start, hw_end)

    v_base = 0.0
    if world_v_origin:
        dref = work_pts[-1] - work_pts[0]; dref.z = 0.0
        if dref.length > 1e-4:
            dref.normalize()
            v_base = (work_pts[0].x * dref.x + work_pts[0].y * dref.y) * v_scale

    prev_l = prev_r = prev_c = None
    prev_v = v_base
    for i in range(n):
        p = work_pts[i]
        if i == 0 and t_start is not None:
            t = t_start.copy()
        elif i == n - 1 and t_end is not None:
            t = t_end.copy()
        else:
            t = work_pts[min(i + 1, n - 1)] - work_pts[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        right = Vector((t.y, -t.x, 0.0))
        hw_loc = hw_list[i]
        center = Vector((p.x, p.y, p.z + z_off)) + right * x_off
        pl = center - right * hw_loc
        pr = center + right * hw_loc
        acc_v = v_base + arc_s[i] * v_scale
        if prev_l is not None:
            fwd = center - prev_c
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
                f = _add_tri(bm, uv_layer, prev_l, prev_r, pr)
            elif fold_r and not fold_l:
                pr = prev_r
                f = _add_tri(bm, uv_layer, prev_l, prev_r, pl)
            else:
                f = _add_quad(bm, uv_layer, prev_l, prev_r, pr, pl, 0.0, prev_v, hw_loc * 2.0 * u_scale, acc_v)
            if f:
                f.normal_update()
                if f.normal.z < 0.0:
                    f.normal_flip()
        prev_l, prev_r, prev_c, prev_v = pl, pr, center, acc_v


def _parapet_top_h(z: float) -> float:
    """Continuous smooth cubic Hermite parapet top height: 0.22m (urban kerb) at z<=4.55m -> 1.02m at z>=5.50m."""
    if z >= 5.50:
        return 1.02
    if z <= 4.55:
        return 0.22
    t = (z - 4.55) / 0.95
    return 0.22 + 0.80 * (t * t * (3.0 - 2.0 * t))


def _sweep_solid_strip(
    bm,
    uv_layer,
    pts_b: list[Vector],
    half_w: float,
    z0: float,
    z1: float,
    x_off: float = 0.0,
    u_scale: float = 0.25,
    v_scale: float = 0.15,
    x_offs: list[float] | None = None,
    taper_caps: bool = False,
    z0_list: list[float] | None = None,
    z1_list: list[float] | None = None,
    t_start: Vector | None = None,
    t_end: Vector | None = None,
):
    """3D raised box ribbon (top + left + right vertical faces) with optional per-vertex lateral taper, Z heights & end tangents."""
    if len(pts_b) < 2:
        return
    prev = None
    acc_v = 0.0
    prev_v = 0.0
    first_meta = None
    last_meta = None
    n = len(pts_b)
    for i in range(n):
        p = pts_b[i]
        if i == 0 and t_start is not None:
            t = t_start.copy()
        elif i == n - 1 and t_end is not None:
            t = t_end.copy()
        else:
            t = pts_b[min(i + 1, n - 1)] - pts_b[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        r = Vector((t.y, -t.x, 0.0))
        xo = x_offs[i] if (x_offs is not None and i < len(x_offs)) else x_off
        za = z0_list[i] if (z0_list is not None and i < len(z0_list)) else z0
        zb = z1_list[i] if (z1_list is not None and i < len(z1_list)) else z1
        c = Vector((p.x, p.y, p.z)) + r * xo
        tl = c - r * half_w + Vector((0, 0, zb))
        tr = c + r * half_w + Vector((0, 0, zb))
        bl = c - r * half_w + Vector((0, 0, za))
        br = c + r * half_w + Vector((0, 0, za))
        if first_meta is None:
            first_meta = (c, t, r, tl, tr, bl, br)
        last_meta = (c, t, r, tl, tr, bl, br)
        if i > 0:
            acc_v += (pts_b[i] - pts_b[i - 1]).length * v_scale
        if prev is not None:
            ptl, ptr, pbl, pbr = prev
            f_top = _add_quad(bm, uv_layer, ptl, ptr, tr, tl, 0, prev_v, half_w * 2.0 * u_scale, acc_v)
            if f_top:
                f_top.normal_update()
                if f_top.normal.z < 0:
                    f_top.normal_flip()
            _add_quad(bm, uv_layer, pbl, ptl, tl, bl, prev_v, 0, acc_v, 1)
            _add_quad(bm, uv_layer, ptr, pbr, br, tr, prev_v, 0, acc_v, 1)
        prev = (tl, tr, bl, br)
        prev_v = acc_v

    if taper_caps and first_meta is not None and last_meta is not None and z1 > z0 + 0.25:
        cap_len = 1.2
        z_tip = z0 + 0.22
        for meta, dir_sign in ((first_meta, -1.0), (last_meta, 1.0)):
            c, t, r, tl, tr, bl, br = meta
            ext = t * (dir_sign * cap_len)
            tbl = bl + ext
            tbr = br + ext
            ttl = tbl + Vector((0, 0, z_tip - z0))
            ttr = tbr + Vector((0, 0, z_tip - z0))
            if dir_sign > 0:
                ft = _add_quad(bm, uv_layer, tl, tr, ttr, ttl, 0, 0, 1, 1)
                _add_quad(bm, uv_layer, bl, tl, ttl, tbl, 0, 0, 1, 1)
                _add_quad(bm, uv_layer, tr, br, tbr, ttr, 0, 0, 1, 1)
                _add_quad(bm, uv_layer, tbl, tbr, ttr, ttl, 0, 0, 1, 1)
            else:
                ft = _add_quad(bm, uv_layer, ttl, ttr, tr, tl, 0, 0, 1, 1)
                _add_quad(bm, uv_layer, tbl, ttl, tl, bl, 0, 0, 1, 1)
                _add_quad(bm, uv_layer, ttr, tbr, br, tr, 0, 0, 1, 1)
                _add_quad(bm, uv_layer, tbr, tbl, ttl, ttr, 0, 0, 1, 1)
            if ft:
                ft.normal_update()
                if ft.normal.z < 0:
                    ft.normal_flip()


def _sweep_jersey_barrier(
    bm,
    uv_layer,
    pts_b: list[Vector],
    z0: float = 0.0,
    z1: float = 1.02,
    x_off: float = 0.0,
    x_offs: list[float] | None = None,
    taper_caps: bool = True,
    cap_start: bool = True,
    cap_end: bool = True,
    z1_list: list[float] | None = None,
    t_start: Vector | None = None,
    t_end: Vector | None = None,
    base_hw: float = 0.25,
    mid_hw: float = 0.15,
    top_hw: float = 0.12,
    v_scale: float = 0.18,
):
    """Solid concrete HK Jersey parapet with continuous per-vertex top height, shared tangents & gated end caps."""
    if len(pts_b) < 2:
        return
    prev = None
    acc_v = 0.0
    prev_v = 0.0
    first_meta = None
    last_meta = None
    n = len(pts_b)
    for i in range(n):
        p = pts_b[i]
        if i == 0 and t_start is not None:
            t = t_start.copy()
        elif i == n - 1 and t_end is not None:
            t = t_end.copy()
        else:
            t = pts_b[min(i + 1, n - 1)] - pts_b[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        r = Vector((t.y, -t.x, 0.0))
        xo = x_offs[i] if (x_offs is not None and i < len(x_offs)) else x_off
        z_top = z1_list[i] if (z1_list is not None and i < len(z1_list)) else z1
        z_m = z0 + min(0.32, max(0.06, (z_top - z0) * 0.34))
        c = Vector((p.x, p.y, p.z)) + r * xo
        ring = (
            c - r * base_hw + Vector((0, 0, z0)),
            c - r * mid_hw + Vector((0, 0, z_m)),
            c - r * top_hw + Vector((0, 0, z_top)),
            c + r * top_hw + Vector((0, 0, z_top)),
            c + r * mid_hw + Vector((0, 0, z_m)),
            c + r * base_hw + Vector((0, 0, z0)),
        )
        if first_meta is None:
            first_meta = (t, ring, z_top)
        last_meta = (t, ring, z_top)
        if i > 0:
            acc_v += (pts_b[i] - pts_b[i - 1]).length * v_scale
        if prev is not None:
            for k in range(5):
                f = _add_quad(bm, uv_layer, prev[k], prev[k + 1], ring[k + 1], ring[k], prev_v, k * 0.25, acc_v, (k + 1) * 0.25)
                if k == 2 and f:
                    f.normal_update()
                    if f.normal.z < 0:
                        f.normal_flip()
        prev = ring
        prev_v = acc_v

    if taper_caps:
        cap_len = 1.2
        z_tip = z0 + 0.24
        for meta, dir_sign, emit_cap in ((first_meta, -1.0, cap_start), (last_meta, 1.0, cap_end)):
            if not emit_cap or meta is None:
                continue
            t, ring, z_top = meta
            if z_top <= z0 + 0.30:
                continue
            ext = t * (dir_sign * cap_len)
            tip = (
                ring[0] + ext,
                ring[0] + ext + Vector((0, 0, z_tip * 0.6)),
                ring[2] + ext + Vector((0, 0, z_tip - z_top)),
                ring[3] + ext + Vector((0, 0, z_tip - z_top)),
                ring[5] + ext + Vector((0, 0, z_tip * 0.6)),
                ring[5] + ext,
            )
            for k in range(5):
                if dir_sign > 0:
                    f = _add_quad(bm, uv_layer, ring[k], ring[k + 1], tip[k + 1], tip[k], 0, 0, 1, 1)
                else:
                    f = _add_quad(bm, uv_layer, tip[k], tip[k + 1], ring[k + 1], ring[k], 0, 0, 1, 1)
                if k == 2 and f:
                    f.normal_update()
                    if f.normal.z < 0:
                        f.normal_flip()
            _add_quad(bm, uv_layer, tip[0], tip[5], tip[3], tip[2], 0, 0, 1, 1)


def _sweep_box_girder(
    bm,
    uv_layer,
    pts_b: list[Vector],
    half_w: float,
    depth: float = 1.25,
    taper_from_z: float | None = 4.6,
    full_z: float = 7.0,
    edge_clear_fn=None,
    hw_list: list[float] | None = None,
):
    """Closed 3D concrete box-girder deck slab with vertical fascia lips, tapered webs, soffit & end bulkheads.

    Top flange sits at p.z - 0.03m (zero Z-fighting with asphalt).
    For 4.60 <= p.z < 7.0, slab depth smoothly embeds into the 4.36m urban ground slab.
    NEVER omits side fascia faces so elevated decks never appear paper-thin!
    """
    prev = None
    first_ring = None
    last_ring = None
    acc_v = 0.0
    prev_v = 0.0
    top_off = -0.03
    lip_h = 0.30
    for i in range(len(pts_b)):
        p = pts_b[i]
        t = pts_b[min(i + 1, len(pts_b) - 1)] - pts_b[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        r = Vector((t.y, -t.x, 0.0))
        hw_i = hw_list[i] if (hw_list is not None and i < len(hw_list)) else half_w
        if taper_from_z is not None and p.z < full_z:
            d_loc = min(depth, max(0.35, p.z - 4.30))
        else:
            d_loc = depth
        lip_loc = min(lip_h, d_loc * 0.55)
        l_clear = True
        r_clear = True
        if edge_clear_fn is not None:
            l_clear = bool(edge_clear_fn(p - r * (hw_i + 0.30), -1.0))
            r_clear = bool(edge_clear_fn(p + r * (hw_i + 0.30), 1.0))
        l_ext = (hw_i + 0.30) if l_clear else hw_i
        r_ext = (hw_i + 0.30) if r_clear else hw_i
        l_bot = hw_i * 0.76
        r_bot = hw_i * 0.76
        tl = p - r * l_ext + Vector((0, 0, top_off))
        tr = p + r * r_ext + Vector((0, 0, top_off))
        ml = p - r * l_ext + Vector((0, 0, top_off - lip_loc))
        mr = p + r * r_ext + Vector((0, 0, top_off - lip_loc))
        bl = p - r * l_bot + Vector((0, 0, -d_loc))
        br = p + r * r_bot + Vector((0, 0, -d_loc))
        ring = (tl, ml, bl, br, mr, tr)
        if first_ring is None:
            first_ring = ring
        last_ring = ring
        if i > 0:
            acc_v += (pts_b[i] - pts_b[i - 1]).length * 0.14
        if prev is not None:
            ptl, pml, pbl, pbr, pmr, ptr = prev
            # Top flange cap (just beneath asphalt)
            ft = _add_quad(bm, uv_layer, ptl, ptr, tr, tl, 0, prev_v, 2, acc_v)
            if ft:
                ft.normal_update()
                if ft.normal.z < 0:
                    ft.normal_flip()
            # Left vertical fascia lip + tapered web (ALWAYS emitted!)
            _add_quad(bm, uv_layer, pml, ptl, tl, ml, prev_v, 0.0, acc_v, 0.3)
            _add_quad(bm, uv_layer, pbl, pml, ml, bl, prev_v, 0.3, acc_v, 1.0)
            # Bottom soffit (downward normal)
            fb = _add_quad(bm, uv_layer, pbl, bl, br, pbr, 0, prev_v, 2, acc_v)
            if fb:
                fb.normal_update()
                if fb.normal.z > 0:
                    fb.normal_flip()
            # Right tapered web + vertical fascia lip (ALWAYS emitted!)
            _add_quad(bm, uv_layer, pmr, pbr, br, mr, prev_v, 0.3, acc_v, 1.0)
            _add_quad(bm, uv_layer, ptr, pmr, mr, tr, prev_v, 0.0, acc_v, 0.3)
        prev = ring
        prev_v = acc_v

    # Closed start & end bulkhead cap quads (zero hollow cross-section!)
    if first_ring is not None and last_ring is not None:
        tl, ml, bl, br, mr, tr = first_ring
        _add_quad(bm, uv_layer, ml, mr, tr, tl, 0, 0, 1, 0.3)
        _add_quad(bm, uv_layer, bl, br, mr, ml, 0, 0.3, 1, 1.0)
        tl, ml, bl, br, mr, tr = last_ring
        _add_quad(bm, uv_layer, tl, tr, mr, ml, 0, 0, 1, 0.3)
        _add_quad(bm, uv_layer, ml, mr, br, bl, 0, 0.3, 1, 1.0)


def _sweep_tunnel_tube(
    bm_wall,
    uv_w,
    bm_dado,
    uv_d,
    bm_light,
    uv_l,
    pts_b: list[Vector],
    half_w: float,
    height: float = 6.4,
    portal_start: bool = True,
    portal_end: bool = True,
):
    """Closed 3D thick-walled tunnel tube (0.65m walls, 0.75m roof slab), curbs, dado strips, ~14m lights & TRUE portals only."""
    prev = None
    acc = 0.0
    next_light_s = 4.0
    light_period = 14.0
    light_len = 3.2
    first_meta = None
    last_meta = None
    wall_t = 0.65
    roof_t = 0.75

    for i in range(len(pts_b)):
        p = pts_b[i]
        t = pts_b[min(i + 1, len(pts_b) - 1)] - pts_b[max(i - 1, 0)]
        t.z = 0.0
        if t.length < 1e-4:
            continue
        t.normalize()
        r = Vector((t.y, -t.x, 0.0))
        # Inner wall bottom & top
        bl_in = p - r * (half_w + 0.55)
        br_in = p + r * (half_w + 0.55)
        tl_in = bl_in + Vector((0, 0, height))
        tr_in = br_in + Vector((0, 0, height))
        # Outer wall bottom & top (closed 0.65m thick walls)
        bl_out = p - r * (half_w + 0.55 + wall_t)
        br_out = p + r * (half_w + 0.55 + wall_t)
        tl_out = bl_out + Vector((0, 0, height))
        tr_out = br_out + Vector((0, 0, height))
        # Outer roof top (closed 0.75m thick roof slab)
        tl_roof = tl_out + Vector((0, 0, roof_t))
        tr_roof = tr_out + Vector((0, 0, roof_t))
        # Raised side maintenance walkway curbs (z = 0..0.38m)
        cl_in = p - r * (half_w - 0.05) + Vector((0, 0, 0.38))
        cl_out = bl_in + Vector((0, 0, 0.38))
        cl_b = p - r * (half_w - 0.05)
        cr_in = p + r * (half_w - 0.05) + Vector((0, 0, 0.38))
        cr_out = br_in + Vector((0, 0, 0.38))
        cr_b = p + r * (half_w - 0.05)
        # Reflective lower dado strip (z = 0.62..1.90m, inset inside inner wall)
        dl_b = p - r * (half_w + 0.48) + Vector((0, 0, 0.62))
        dl_t = p - r * (half_w + 0.48) + Vector((0, 0, 1.90))
        dr_b = p + r * (half_w + 0.48) + Vector((0, 0, 0.62))
        dr_t = p + r * (half_w + 0.48) + Vector((0, 0, 1.90))

        seg_len = (pts_b[i] - pts_b[i - 1]).length if i > 0 else 0.0
        if i > 0:
            acc += seg_len * 0.1
        if first_meta is None:
            first_meta = (bl_in, br_in, tl_in, tr_in, bl_out, br_out, tl_roof, tr_roof, r, t)
        last_meta = (bl_in, br_in, tl_in, tr_in, bl_out, br_out, tl_roof, tr_roof, r, t)

        if prev is not None:
            (pbl_i, pbr_i, ptl_i, ptr_i, pbl_o, pbr_o, ptl_o, ptr_o, ptl_rf, ptr_rf,
             pdlb, pdlt, pdrb, pdrt, pclin, pclout, pclb, pcrin, pcrout, pcrb, pa, p_pt, p_s) = prev
            cur_s = p_s + seg_len
            # Left thick wall (inward tiled + outward + bottom edge)
            _add_quad(bm_wall, uv_w, pbl_i, bl_in, tl_in, ptl_i, pa, 0, acc, 1)
            _add_quad(bm_wall, uv_w, bl_out, pbl_o, ptl_o, tl_out, pa, 0, acc, 1)
            # Right thick wall (inward tiled + outward)
            _add_quad(bm_wall, uv_w, br_in, pbr_i, ptr_i, tr_in, pa, 0, acc, 1)
            _add_quad(bm_wall, uv_w, pbr_o, br_out, tr_out, ptr_o, pa, 0, acc, 1)
            # Closed thick roof slab (downward ceiling + upward top + left/right side caps)
            fc = _add_quad(bm_wall, uv_w, ptl_i, tl_in, tr_in, ptr_i, pa, 0, acc, 1)
            if fc and fc.normal.z > 0:
                fc.normal_flip()
            frf = _add_quad(bm_wall, uv_w, ptl_rf, ptr_rf, tr_roof, tl_roof, pa, 0, acc, 1)
            if frf and frf.normal.z < 0:
                frf.normal_flip()
            _add_quad(bm_wall, uv_w, ptl_o, tl_out, tl_roof, ptl_rf, pa, 0, acc, 0.25)
            _add_quad(bm_wall, uv_w, tr_out, ptr_o, ptr_rf, tr_roof, pa, 0, acc, 0.25)
            # Raised side maintenance curbs
            flt = _add_quad(bm_wall, uv_w, pclout, pclin, cl_in, cl_out, pa, 0, acc, 0.3)
            if flt and flt.normal.z < 0:
                flt.normal_flip()
            _add_quad(bm_wall, uv_w, pclb, pclin, cl_in, cl_b, pa, 0, acc, 0.2)
            frt = _add_quad(bm_wall, uv_w, pcrin, pcrout, cr_out, cr_in, pa, 0, acc, 0.3)
            if frt and frt.normal.z < 0:
                frt.normal_flip()
            _add_quad(bm_wall, uv_w, pcrb, cr_b, cr_in, pcrin, pa, 0, acc, 0.2)
            # Bright reflective dado strips on both walls
            _add_quad(bm_dado, uv_d, pdlb, dl_b, dl_t, pdlt, pa, 0, acc, 1)
            _add_quad(bm_dado, uv_d, dr_b, pdrb, pdrt, dr_t, pa, 0, acc, 1)

            # ~14m arc-length spaced overhead fluorescent light strips
            while next_light_s <= cur_s and seg_len > 0.2:
                f0 = max(0.0, (next_light_s - p_s) / seg_len)
                f1 = min(1.0, (next_light_s + light_len - p_s) / seg_len)
                if f1 > f0 + 0.01:
                    c0 = p_pt.lerp(p, f0) + Vector((0, 0, height - 0.10))
                    c1 = p_pt.lerp(p, f1) + Vector((0, 0, height - 0.10))
                    fl = _add_quad(bm_light, uv_l, c0 - r * 0.42, c1 - r * 0.42, c1 + r * 0.42, c0 + r * 0.42, 0, 0, 1, 1)
                    if fl and fl.normal.z > 0:
                        fl.normal_flip()
                next_light_s += light_period
            prev = (bl_in, br_in, tl_in, tr_in, bl_out, br_out, tl_out, tr_out, tl_roof, tr_roof,
                    dl_b, dl_t, dr_b, dr_t, cl_in, cl_out, cl_b, cr_in, cr_out, cr_b, acc, p, cur_s)
        else:
            prev = (bl_in, br_in, tl_in, tr_in, bl_out, br_out, tl_out, tr_out, tl_roof, tr_roof,
                    dl_b, dl_t, dr_b, dr_t, cl_in, cl_out, cl_b, cr_in, cr_out, cr_b, acc, p, 0.0)

    # ONLY true non-tunnel-connected portal mouths get headwalls & wing piers (ZERO mid-tunnel floating pillars!)
    for meta, sgn, emit_portal in ((first_meta, -1.0, portal_start), (last_meta, 1.0, portal_end)):
        if meta is None or not emit_portal:
            continue
        bl_in, br_in, tl_in, tr_in, bl_out, br_out, tl_roof, tr_roof, r, t = meta
        out_t = t * sgn
        # Top concrete headwall lintel beam across mouth (widened to collar cleanly into carved hillside cut!)
        lint_z0 = tl_in.z - 0.08
        lint_z1 = tl_in.z + 2.40
        p_l0 = bl_out - r * 1.60; p_l0.z = lint_z0
        p_r0 = br_out + r * 1.60; p_r0.z = lint_z0
        p_l1 = p_l0 + Vector((0, 0, lint_z1 - lint_z0))
        p_r1 = p_r0 + Vector((0, 0, lint_z1 - lint_z0))
        off = out_t * 1.55
        _add_quad(bm_wall, uv_w, p_l0, p_r0, p_r1, p_l1, 0, 0, 2, 1)
        _add_quad(bm_wall, uv_w, p_r0 + off, p_l0 + off, p_l1 + off, p_r1 + off, 0, 0, 2, 1)
        _add_quad(bm_wall, uv_w, p_l1, p_r1, p_r1 + off, p_l1 + off, 0, 0, 2, 1)
        _add_quad(bm_wall, uv_w, p_l0, p_l0 + off, p_r0 + off, p_r0, 0, 0, 2, 1)
        # Overhead portal threshold reflector strip
        ls_l = p_l0 + r * 2.50 + off + Vector((0, 0, 0.35))
        ls_r = p_r0 - r * 2.50 + off + Vector((0, 0, 0.35))
        _add_quad(bm_dado, uv_d, ls_l, ls_r, ls_r + Vector((0, 0, 0.38)), ls_l + Vector((0, 0, 0.38)), 0, 0, 2, 0.5)
        _add_quad(bm_dado, uv_d, ls_r - off, ls_l - off, ls_l - off + Vector((0, 0, 0.38)), ls_r - off + Vector((0, 0, 0.38)), 0, 0, 2, 0.5)
        # Flared concrete wing piers flanking portal mouth
        for base_in, base_out, wsgn in ((bl_in, bl_out, -1.0), (br_in, br_out, 1.0)):
            pi0 = base_out - r * 1.60 if wsgn < 0 else base_in - r * 0.05
            pi1 = base_in + r * 0.05 if wsgn < 0 else base_out + r * 1.60
            pt0 = pi0 + Vector((0, 0, lint_z0 - base_in.z))
            pt1 = pi1 + Vector((0, 0, lint_z0 - base_in.z))
            _add_quad(bm_wall, uv_w, pi0, pi1, pt1, pt0, 0, 0, 1, 2)
            _add_quad(bm_wall, uv_w, pi1 + off, pi0 + off, pt0 + off, pt1 + off, 0, 0, 1, 2)
            _add_quad(bm_wall, uv_w, pi0, pi0 + off, pt0 + off, pt0, 0, 0, 1, 2)
            _add_quad(bm_wall, uv_w, pi1 + off, pi1, pt1, pt1 + off, 0, 0, 1, 2)


def _add_pier(bm, uv_layer, x: float, y: float, z_bot: float, z_top: float, radius: float = 0.85, deck_right: Vector | None = None, deck_hw: float = 5.0):
    """Viaduct pier with flared hexagonal pedestal + shaft + chamfered hammerhead crosshead cap (B063)."""
    if z_top - z_bot < 1.5:
        return
    sides = 6
    # 1. Flared pedestal footing (bottom 1.6m)
    ped_h = min(1.6, (z_top - z_bot) * 0.25)
    ped_r = radius * 1.38
    ring_pb = [Vector((x + math.cos(k / sides * math.tau) * ped_r, y + math.sin(k / sides * math.tau) * ped_r, z_bot)) for k in range(sides)]
    ring_pt = [Vector((x + math.cos(k / sides * math.tau) * radius, y + math.sin(k / sides * math.tau) * radius, z_bot + ped_h)) for k in range(sides)]
    for k in range(sides):
        nk = (k + 1) % sides
        _add_quad(bm, uv_layer, ring_pb[k], ring_pb[nk], ring_pt[nk], ring_pt[k], 0, 0, 1, 0.6)

    # 2. Main cylindrical/octagonal pier column
    cap_h = min(1.85, (z_top - z_bot) * 0.28)
    col_top = z_top - cap_h
    ring_t = [Vector((x + math.cos(k / sides * math.tau) * radius, y + math.sin(k / sides * math.tau) * radius, col_top)) for k in range(sides)]
    for k in range(sides):
        nk = (k + 1) % sides
        _add_quad(bm, uv_layer, ring_pt[k], ring_pt[nk], ring_t[nk], ring_t[k], 0, 0, 1, max(1.0, (col_top - z_bot) / 6.0))

    # 3. Chamfered hammerhead crosshead pier cap aligned with deck axis
    if deck_right is None:
        deck_right = Vector((1.0, 0.0, 0.0))
    rd = deck_right.normalized()
    fd = Vector((-rd.y, rd.x, 0.0))
    c = Vector((x, y, 0.0))
    bot_hw = radius * 1.15
    top_hw = max(radius * 2.2, deck_hw * 0.78)
    hd = max(0.95, radius * 1.18)

    b0 = c - rd * bot_hw - fd * hd + Vector((0, 0, col_top))
    b1 = c + rd * bot_hw - fd * hd + Vector((0, 0, col_top))
    b2 = c + rd * bot_hw + fd * hd + Vector((0, 0, col_top))
    b3 = c - rd * bot_hw + fd * hd + Vector((0, 0, col_top))
    m_z = col_top + cap_h * 0.58
    t0 = c - rd * top_hw - fd * hd + Vector((0, 0, m_z))
    t1 = c + rd * top_hw - fd * hd + Vector((0, 0, m_z))
    t2 = c + rd * top_hw + fd * hd + Vector((0, 0, m_z))
    t3 = c - rd * top_hw + fd * hd + Vector((0, 0, m_z))
    u0 = c - rd * top_hw - fd * hd + Vector((0, 0, z_top))
    u1 = c + rd * top_hw - fd * hd + Vector((0, 0, z_top))
    u2 = c + rd * top_hw + fd * hd + Vector((0, 0, z_top))
    u3 = c - rd * top_hw + fd * hd + Vector((0, 0, z_top))

    # Haunched chamfer underside
    _add_quad(bm, uv_layer, b0, b1, t1, t0, 0, 0, 2, 0.6)
    _add_quad(bm, uv_layer, b2, b3, t3, t2, 0, 0, 2, 0.6)
    _add_quad(bm, uv_layer, b1, b2, t2, t1, 0, 0, 1, 0.6)
    _add_quad(bm, uv_layer, b3, b0, t0, t3, 0, 0, 1, 0.6)
    # Vertical head collar
    _add_quad(bm, uv_layer, t0, t1, u1, u0, 0, 0, 2, 0.5)
    _add_quad(bm, uv_layer, t2, t3, u3, u2, 0, 0, 2, 0.5)
    _add_quad(bm, uv_layer, t1, t2, u2, u1, 0, 0, 1, 0.5)
    _add_quad(bm, uv_layer, t3, t0, u0, u3, 0, 0, 1, 0.5)
    # Top flat seat
    ft = _add_quad(bm, uv_layer, u0, u1, u2, u3, 0, 0, 2, 1)
    if ft:
        ft.normal_update()
        if ft.normal.z < 0:
            ft.normal_flip()


def _add_cable_tube(bm, uv, a: Vector, b: Vector, r: float = 0.28, sides: int = 6):
    """Closed 6-sided cylindrical steel cable tube (visible from every angle, B056/B060)."""
    d = b - a
    if d.length < 0.4:
        return
    dn = d.normalized()
    ref = Vector((0, 0, 1)) if abs(dn.z) < 0.92 else Vector((1, 0, 0))
    u = dn.cross(ref).normalized()
    v = dn.cross(u).normalized()
    ring_a = []
    ring_b = []
    for k in range(sides):
        ang = (k / sides) * math.tau
        off = (u * math.cos(ang) + v * math.sin(ang)) * r
        ring_a.append(bm.verts.new(a + off))
        ring_b.append(bm.verts.new(b + off))
    for k in range(sides):
        nk = (k + 1) % sides
        try:
            f = bm.faces.new([ring_a[k], ring_a[nk], ring_b[nk], ring_b[k]])
            f.smooth = True
            f.loops[0][uv].uv = (k / sides, 0.0)
            f.loops[1][uv].uv = ((k + 1) / sides, 0.0)
            f.loops[2][uv].uv = ((k + 1) / sides, d.length * 0.25)
            f.loops[3][uv].uv = (k / sides, d.length * 0.25)
        except ValueError:
            pass


def _add_streetlamp(bm_pole, uv_p, bm_glow, uv_g, base_pos: Vector, arm_dir: Vector, height: float = 8.4, arm_len: float = 2.0):
    """Curved-arm HK galvanized streetlamp (batched into Streetlamps_Pole_<cid> & Streetlamps_Glow_<cid>, B059/B011)."""
    ad = Vector((arm_dir.x, arm_dir.y, 0.0))
    if ad.length < 1e-4:
        ad = Vector((1.0, 0.0, 0.0))
    ad.normalize()
    sd = Vector((-ad.y, ad.x, 0.0))

    # Tapered slim vertical mast (4-sided closed shaft for minimal triangle cost)
    def _post_seg(p0: Vector, p1: Vector, r0: float, r1: float):
        d = (p1 - p0)
        if d.length < 0.05:
            return
        dn = d.normalized()
        u = dn.cross(sd).normalized() if abs(dn.dot(sd)) < 0.92 else Vector((0, 0, 1))
        v = dn.cross(u).normalized()
        ra = [bm_pole.verts.new(p0 + (u * math.cos(k * math.pi * 0.5) + v * math.sin(k * math.pi * 0.5)) * r0) for k in range(4)]
        rb = [bm_pole.verts.new(p1 + (u * math.cos(k * math.pi * 0.5) + v * math.sin(k * math.pi * 0.5)) * r1) for k in range(4)]
        for k in range(4):
            nk = (k + 1) % 4
            try:
                f = bm_pole.faces.new([ra[k], ra[nk], rb[nk], rb[k]])
                for l in f.loops:
                    l[uv_p].uv = (0.5, 0.5)
            except ValueError:
                pass

    p0 = base_pos
    p1 = base_pos + Vector((0, 0, height * 0.80))
    p2 = base_pos + ad * (arm_len * 0.38) + Vector((0, 0, height * 0.94))
    p3 = base_pos + ad * arm_len + Vector((0, 0, height))
    _post_seg(p0, p1, 0.11, 0.075)
    _post_seg(p1, p2, 0.072, 0.055)
    _post_seg(p2, p3, 0.055, 0.045)

    # Luminaire hood + glowing downward diffuser head
    l_hw, l_hl = 0.22, 0.42
    c = p3 + ad * 0.18
    # Dark/steel top hood cap
    ht0 = c - sd * l_hw - ad * l_hl + Vector((0, 0, 0.08))
    ht1 = c + sd * l_hw - ad * l_hl + Vector((0, 0, 0.08))
    ht2 = c + sd * l_hw + ad * l_hl + Vector((0, 0, 0.08))
    ht3 = c - sd * l_hw + ad * l_hl + Vector((0, 0, 0.08))
    _add_quad(bm_pole, uv_p, ht0, ht1, ht2, ht3)
    # Warm emissive underside glow panel
    gl0 = c - sd * (l_hw * 0.88) - ad * (l_hl * 0.88) + Vector((0, 0, -0.05))
    gl1 = c + sd * (l_hw * 0.88) - ad * (l_hl * 0.88) + Vector((0, 0, -0.05))
    gl2 = c + sd * (l_hw * 0.88) + ad * (l_hl * 0.88) + Vector((0, 0, -0.05))
    gl3 = c - sd * (l_hw * 0.88) + ad * (l_hl * 0.88) + Vector((0, 0, -0.05))
    fg = _add_quad(bm_glow, uv_g, gl0, gl3, gl2, gl1)
    if fg:
        fg.normal_update()
        if fg.normal.z > 0:
            fg.normal_flip()
    # Thin glowing side band so visible cleanly from horizontal driving eye level too!
    _add_quad(bm_glow, uv_g, gl0, gl1, ht1, ht0)
    _add_quad(bm_glow, uv_g, gl1, gl2, ht2, ht1)
    _add_quad(bm_glow, uv_g, gl2, gl3, ht3, ht2)
    _add_quad(bm_glow, uv_g, gl3, gl0, ht0, ht3)


def _add_catenary_portal(bm_pole, uv_p, center: Vector, right: Vector, span_hw: float = 4.6, height: float = 6.2):
    """Clean HK Tramway overhead catenary pole portal across Des Voeux Rd Central (B030)."""
    r = right.normalized()
    f = Vector((-r.y, r.x, 0.0))
    for sgn in (-1.0, 1.0):
        pc = center + r * (sgn * span_hw)
        _sweep_solid_strip(bm_pole, uv_p, [pc - f * 0.11, pc + f * 0.11], 0.11, 0.0, height, x_off=0.0)
    # Overhead steel cross-arm wire beam
    _sweep_solid_strip(bm_pole, uv_p, [center - r * span_hw, center + r * span_hw], 0.07, height - 0.18, height, x_off=0.0)


def _add_hk_lane_arrow(bm, uv, center: Vector, in_d: Vector, r_d: Vector, z: float):
    """Elongated authentic HK TD straight-ahead shaft + arrowhead stencil pointing INTO junction (B064)."""
    c = Vector((center.x, center.y, z))
    shaft_hw = 0.17
    head_hw = 0.56
    # Tail of shaft behind arrow center -> head base -> arrowhead tip
    s0 = c - in_d * 2.2
    s1 = c + in_d * 0.65
    tip = c + in_d * 2.85
    # Rectangular elongated shaft
    fs = _add_quad(bm, uv, s0 - r_d * shaft_hw, s0 + r_d * shaft_hw, s1 + r_d * shaft_hw, s1 - r_d * shaft_hw)
    if fs:
        fs.normal_update()
        if fs.normal.z < 0:
            fs.normal_flip()
    # Triangular arrowhead
    fh = _add_tri(bm, uv, tip, s1 - r_d * head_hw, s1 + r_d * head_hw)
    if fh:
        fh.normal_update()
        if fh.normal.z < 0:
            fh.normal_flip()


def _add_dashed_line(bm, uv_layer, pts_b: list[Vector], z_off: float, x_off: float, juncs, dash_len=3.2, gap_len=4.8, line_hw=0.08):
    period = dash_len + gap_len
    acc = 0.0
    for i in range(len(pts_b) - 1):
        a, b = pts_b[i], pts_b[i + 1]
        d = b - a
        ln = d.length
        if ln < 0.5:
            continue
        t = d / ln
        r = Vector((t.y, -t.x, 0.0)).normalized() if math.hypot(t.x, t.y) > 1e-4 else Vector((1, 0, 0))
        s = 0.0
        while s < ln:
            phase = (acc + s) % period
            if phase < dash_len:
                step = min(dash_len - phase, ln - s)
                if step < 0.35:
                    s += max(0.35, step)
                    continue
                p0 = a + t * s + r * x_off + Vector((0, 0, z_off))
                p1 = a + t * (s + step) + r * x_off + Vector((0, 0, z_off))
                mid = (p0 + p1) * 0.5
                if not _near_junction(mid.x, mid.y, juncs, 2.0):
                    f = _add_quad(bm, uv_layer, p0 - r * line_hw, p0 + r * line_hw, p1 + r * line_hw, p1 - r * line_hw)
                    if f:
                        f.normal_update()
                        if f.normal.z < 0:
                            f.normal_flip()
                s += max(0.35, step)
            else:
                s += max(0.35, min(period - phase, ln - s))
        acc += ln


def _add_landmark_bridge_cables(chunk_id: str, net: dict, bm_cable, uv_cable, bm_truss=None, uv_truss=None):
    """Adds symmetrical 6-sided closed cables & Tsing Ma enclosed lower railway deck truss (B040/B042/B060)."""
    if chunk_id == "highway_tsing_yi":
        east_mid = Vector((-8780.7, 4173.0, 0.0))
        west_mid = Vector((-10518.3, 3656.1, 0.0))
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
        lat = Vector((-span_dir.y, span_dir.x, 0.0)).normalized()
        span_len = (west_mid - east_mid).length
        p1 = east_mid + span_dir * 180.0 + Vector((0, 0, 204.0))
        p2 = east_mid + span_dir * 1557.0 + Vector((0, 0, 204.0))

        # Enclosed lower railway deck truss soffit (z = 52..61m box girder + side steel bracing, B040)
        if bm_truss is not None and uv_truss is not None:
            truss_pts = []
            for k in range(21):
                t = k / 20.0
                cp = east_mid + span_dir * (t * span_len)
                truss_pts.append(Vector((cp.x, cp.y, 61.5)))
            _sweep_solid_strip(bm_truss, uv_truss, truss_pts, 20.5, -9.5, -0.35, x_off=0.0, u_scale=0.08, v_scale=0.08)
            # Outer truss edge wind-fairing / maintenance girder chords
            for sgn in (-1.0, 1.0):
                _sweep_solid_strip(bm_truss, uv_truss, truss_pts, 0.9, -9.8, 0.85, x_off=sgn * 21.2, u_scale=0.15, v_scale=0.15)
            # Visible vertical truss web posts along both sides every ~48m
            for k in range(0, 41):
                t = k / 40.0
                cp = east_mid + span_dir * (t * span_len)
                for sgn in (-1.0, 1.0):
                    pa = cp + lat * (sgn * 21.0) + Vector((0, 0, 52.0))
                    pb = cp + lat * (sgn * 21.0) + Vector((0, 0, 61.2))
                    _add_cable_tube(bm_cable, uv_cable, pa, pb, r=0.45, sides=4)

        # Symmetrical BOTH-side parabolic main suspension cables + cable-band clamps + crisp vertical suspenders + concrete anchorages (B181/B185)
        steps = 28
        for side in (-22.0, 22.0):
            prev_c = None
            for i in range(steps + 1):
                t = i / steps
                sag = 4.0 * t * (1.0 - t) * 130.0
                cp = p1.lerp(p2, t) + lat * side + Vector((0, 0, -sag))
                if prev_c is not None:
                    _add_cable_tube(bm_cable, uv_cable, prev_c, cp, r=0.96, sides=6)
                if 1 <= i < steps:
                    deck_pt = Vector((cp.x, cp.y, 62.0))
                    _add_cable_tube(bm_cable, uv_cable, cp, deck_pt, r=0.32, sides=6)
                    # Crisp thicker cable-band clamp collar at each suspender attachment (B185)
                    _add_cable_tube(bm_cable, uv_cable, cp - span_dir * 1.4, cp + span_dir * 1.4, r=1.42, sides=6)
                prev_c = cp
            # Smooth catenary backstay cables to Tsing Yi & Ma Wan concrete anchorages (B181)
            a1 = p1 - span_dir * 185.0 + lat * side
            a1.z = 62.0
            a2 = p2 + span_dir * 260.0 + lat * side
            a2.z = 62.0
            _add_cable_tube(bm_cable, uv_cable, p1 + lat * side, a1, r=0.88, sides=6)
            _add_cable_tube(bm_cable, uv_cable, p2 + lat * side, a2, r=0.88, sides=6)
            # Concrete anchorage / abutment saddle blocks grounding the main cables cleanly
            if bm_truss is not None and uv_truss is not None:
                for anc_pt in (a1, a2):
                    _sweep_solid_strip(
                        bm_truss, uv_truss,
                        [anc_pt - span_dir * 16.0, anc_pt + span_dir * 16.0],
                        5.2, -62.0, 5.5, x_off=0.0, u_scale=0.1, v_scale=0.1,
                    )

        # Ting Kau Bridge 3 single-mast stay-cable fans (thicker crisp closed tubes, r=0.34m + deck edge anchor blisters, B190/B191)
        for lat_t, lon_t, h in [(22.3622, 114.0772, 160.0), (22.3652, 114.0785, 198.0), (22.3682, 114.0798, 170.0)]:
            top = Vector((*wgs84_to_blender(lat_t, lon_t, 0.0)[:2], h))
            for k in range(-5, 6):
                if k == 0:
                    continue
                dk = Vector((top.x + k * 24.0, top.y + k * 42.0, 54.0))
                _add_cable_tube(bm_cable, uv_cable, top + Vector((0, 0, -abs(k) * 5.0)), dk, r=0.34, sides=6)
                if bm_truss is not None and uv_truss is not None:
                    # Anchor blister collar at deck edge
                    _add_cable_tube(bm_truss, uv_truss, dk + Vector((0, 0, -1.2)), dk + Vector((0, 0, 1.4)), r=1.15, sides=6)

    elif chunk_id == "highway_kowloon_whc":
        # Stonecutters Bridge twin 298m tapered towers with symmetric stay fans (closed 6-sided tubes)
        for lat_t, lon_t in [(22.3238, 114.1190), (22.3292, 114.1292)]:
            top = Vector((*wgs84_to_blender(lat_t, lon_t, 0.0)[:2], 292.0))
            for k in range(-6, 7):
                if k == 0:
                    continue
                dk = Vector((top.x + k * 34.0, top.y + k * 26.0, 66.0))
                _add_cable_tube(bm_cable, uv_cable, top + Vector((0, 0, -abs(k) * 8.0)), dk, r=0.30, sides=6)


def _subdivide_polyline(pts_b: list[Vector], max_step: float = 3.5) -> list[Vector]:
    """Subdivides long straight spans into <= max_step micro-segments for crisp cross-street clipping."""
    out = [pts_b[0]]
    for i in range(len(pts_b) - 1):
        a, b = pts_b[i], pts_b[i + 1]
        ln = (b - a).length
        if ln <= max_step:
            out.append(b)
        else:
            n = max(2, int(math.ceil(ln / max_step)))
            for k in range(1, n + 1):
                out.append(a.lerp(b, k / n))
    return out


def _subdivide_polyline_adaptive(pts_b: list[Vector], near_fn, fine_step: float = 3.5, coarse_step: float = 16.0) -> list[Vector]:
    """Adaptive subdivision (B057): fine_step near merges/crossings/junctions, coarse_step on long straight highway runs."""
    out = [pts_b[0]]
    for i in range(len(pts_b) - 1):
        a, b = pts_b[i], pts_b[i + 1]
        ln = (b - a).length
        if ln <= fine_step:
            out.append(b)
            continue
        mid = (a + b) * 0.5
        is_near = near_fn(a) or near_fn(mid) or near_fn(b)
        step = fine_step if is_near else coarse_step
        if ln <= step:
            out.append(b)
        else:
            n = max(2, int(math.ceil(ln / step)))
            for k in range(1, n + 1):
                out.append(a.lerp(b, k / n))
    return out


def _build_global_l1_grid(net: dict, cell: float = 64.0) -> dict:
    """Spatial grid of ALL individual road spans whose local elevation < 7.2m (includes low ramps of layer>=2 segments!)."""
    grid: dict[tuple[int, int], list] = {}
    for s in net["segments"]:
        if s.get("tunnel"):
            continue
        hw = s["width"] * 0.5
        sid = s["id"]
        pts = s["pts"]
        for i in range(len(pts) - 1):
            ax, az_y, az_z = pts[i]
            bx, bz_y, bz_z = pts[i + 1]
            if (az_y + bz_y) * 0.5 >= 7.2 or (az_y + bz_y) * 0.5 < 1.5:
                continue
            ay, by = -az_z, -bz_z
            dx, dy = bx - ax, by - ay
            ln = math.hypot(dx, dy)
            if ln < 0.05:
                continue
            ux, uy = dx / ln, dy / ln
            entry = (ax, ay, bx, by, hw, sid, ux, uy)
            pad = hw + 3.0
            c0x, c1x = int(math.floor((min(ax, bx) - pad) / cell)), int(math.floor((max(ax, bx) + pad) / cell))
            c0y, c1y = int(math.floor((min(ay, by) - pad) / cell)), int(math.floor((max(ay, by) + pad) / cell))
            for cx in range(c0x, c1x + 1):
                for cy in range(c0y, c1y + 1):
                    grid.setdefault((cx, cy), []).append(entry)
    return grid


def _hits_other_l1(
    x: float,
    y: float,
    self_id: int,
    grid: dict,
    pad: float = 0.5,
    crossing_only: bool = False,
    self_dir: tuple[float, float] | None = None,
    dot_thresh: float = 0.88,
    lower_id_only: bool = False,
    cell: float = 64.0,
) -> bool:
    entries = grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))))
    if not entries:
        return False
    for ax, ay, bx, by, hw, sid, ux, uy in entries:
        if sid == self_id:
            continue
        if self_dir is not None:
            adot = abs(self_dir[0] * ux + self_dir[1] * uy)
            if crossing_only and adot >= dot_thresh:
                continue
            if lower_id_only and adot >= 0.85 and sid >= self_id:
                continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        d = math.hypot(x - (ax + t * dx), y - (ay + t * dy))
        if d < hw + pad:
            return True
    return False


def _in_any_box(x: float, y: float, boxes: list[dict], margin: float = 0.0) -> bool:
    for b in boxes:
        if abs(x - b["cx"]) <= b["hx"] + margin and abs(y - b["cy"]) <= b["hy"] + margin:
            return True
    return False


def _cluster_signalized_junctions(junctions: list[dict], merge_dist: float = 24.0) -> list[dict]:
    """Greedy-clusters nearby signalized nodes (e.g. dual carriageway Nathan Rd NB/SB x Argyle St)
    into ONE clean rectangular yellow box junction instead of overlapping boxes."""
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
        cx = (min_x + max_x) * 0.5
        cy = (min_y + max_y) * 0.5
        cz = sum(m["y"] for m in group) / len(group)
        hx = min(13.5, (max_x - min_x) * 0.5 + 6.5)
        hy = min(13.5, (max_y - min_y) * 0.5 + 6.5)
        clusters.append({"cx": cx, "cy": cy, "cz": cz, "hx": hx, "hy": hy, "members": group})
    return clusters


def _simplify_kept_run(run: list[Vector], tol: float = 0.06) -> list[Vector]:
    """Collapses redundant collinear intermediate vertices along straight kept runs (massive GLB win, zero visual loss!)."""
    if len(run) <= 2:
        return run
    out = [run[0]]
    for i in range(1, len(run) - 1):
        a = out[-1]
        b = run[i]
        c = run[i + 1]
        ac = c - a
        ln = ac.length
        if ln < 1e-4:
            continue
        t = max(0.0, min(1.0, (b - a).dot(ac) / (ln * ln)))
        proj = a + ac * t
        if (b - proj).length > tol:
            out.append(b)
    out.append(run[-1])
    return out


def _emit_kept_runs(pts_sub: list[Vector], keep_flags: list[bool], min_len: float, fn):
    """Groups consecutive True micro-spans into contiguous runs >= min_len, simplifies collinear verts, and calls fn(run_pts)."""
    n = len(keep_flags)
    i = 0
    while i < n:
        if not keep_flags[i]:
            i += 1
            continue
        j = i
        while j < n and keep_flags[j]:
            j += 1
        run = pts_sub[i:j + 1]
        run_len = sum((run[k + 1] - run[k]).length for k in range(len(run) - 1))
        if len(run) >= 2 and run_len >= min_len:
            fn(_simplify_kept_run(run))
        i = j


def _add_dashed_line_clipped(
    bm,
    uv_layer,
    pts_b: list[Vector],
    z_off: float,
    x_off: float,
    self_id: int,
    global_l1_grid: dict,
    boxes: list[dict],
    dash_len: float = 3.6,
    gap_len: float = 4.4,
    line_hw: float = 0.085,
):
    period = dash_len + gap_len
    acc = 0.0
    for i in range(len(pts_b) - 1):
        a, b = pts_b[i], pts_b[i + 1]
        d = b - a
        ln = d.length
        if ln < 0.5:
            continue
        t = d / ln
        tlen = math.hypot(t.x, t.y)
        if tlen < 1e-4:
            continue
        sdir = (t.x / tlen, t.y / tlen)
        r = Vector((sdir[1], -sdir[0], 0.0))
        s = 0.0
        while s < ln:
            phase = (acc + s) % period
            if phase < dash_len:
                step = min(dash_len - phase, ln - s)
                if step < 0.35:
                    s += max(0.35, step)
                    continue
                p0 = a + t * s + r * x_off + Vector((0, 0, z_off))
                p1 = a + t * (s + step) + r * x_off + Vector((0, 0, z_off))
                mid = (p0 + p1) * 0.5
                if (
                    not _in_any_box(mid.x, mid.y, boxes, 2.2)
                    and not _hits_other_l1(mid.x, mid.y, self_id, global_l1_grid, pad=1.2, crossing_only=True, self_dir=sdir, dot_thresh=0.97)
                    and not _hits_other_l1(mid.x, mid.y, self_id, global_l1_grid, pad=0.6, crossing_only=False, self_dir=sdir, lower_id_only=True)
                ):
                    f = _add_quad(bm, uv_layer, p0 - r * line_hw, p0 + r * line_hw, p1 + r * line_hw, p1 - r * line_hw)
                    if f:
                        f.normal_update()
                        if f.normal.z < 0:
                            f.normal_flip()
                s += max(0.35, step)
            else:
                s += max(0.35, min(period - phase, ln - s))
        acc += ln


def _build_global_elev_grid(net: dict, cell: float = 64.0) -> dict:
    """Spatial grid of ALL elevated road segments (max_y >= 4.65m) for deck/barrier clipping."""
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


def _hits_under_elev(x: float, y: float, z: float, grid: dict, pad: float = 2.0, min_above: float = 2.0, cell: float = 64.0) -> bool:
    """Returns True if (x, y, z) lies underneath any elevated flyover deck soffit (B172)."""
    for ax, ay, bx, by, zm, hw, _sid in grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))), ()):
        if zm <= z + min_above:
            continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
            return True
    return False


def _hits_lower_elev(x: float, y: float, z_upper: float, self_id: int, grid: dict, pad: float = 2.5, min_below: float = 2.0, cell: float = 64.0) -> bool:
    """Returns True if (x, y) pier column would pierce any lower elevated deck (z < z_upper - min_below)."""
    for ax, ay, bx, by, zm, hw, sid in grid.get((int(math.floor(x / cell)), int(math.floor(y / cell))), ()):
        if sid == self_id or zm >= z_upper - min_below:
            continue
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
            return True
    return False


def _add_gore_chevrons(bm_wht, uv_wht, p0: Vector, p1: Vector, z_off: float, reverse: bool = False):
    """Flat painted white HK gore chevron hatching (+0.026m above deck, upward normal)."""
    rd_v = (p0 - p1) if reverse else (p1 - p0)
    rd_v.z = 0.0
    if rd_v.length <= 2.5:
        return
    tf = rd_v.normalized()
    tr = Vector((tf.y, -tf.x, 0.0))
    origin = p1 if reverse else p0
    for k_chev in range(4):
        base_c = Vector((origin.x, origin.y, origin.z + z_off)) + tf * (1.0 + k_chev * 2.15)
        tip_c = base_c + tf * 1.15
        hw_c = max(0.35, 1.25 - k_chev * 0.24)
        for s_c in (-1.0, 1.0):
            e_c = base_c + tr * (s_c * hw_c)
            f_ch = _add_quad(
                bm_wht, uv_wht,
                e_c - tr * (s_c * 0.14), e_c + tr * (s_c * 0.14),
                tip_c + tr * (s_c * 0.14), tip_c - tr * (s_c * 0.14),
            )
            if f_ch:
                f_ch.normal_update()
                if f_ch.normal.z < 0:
                    f_ch.normal_flip()


def build_chunk_roads(
    chunk_id: str,
    net: dict,
    global_l1_grid: dict | None = None,
    global_elev_grid: dict | None = None,
    carver: TerrainCarver | None = None,
    gore: GoreAnalyzer | None = None,
    skip_hero: bool = True,
) -> dict:
    segs = [
        s for s in net["segments"]
        if s["chunk"] == chunk_id and (not skip_hero or not is_mei_foo_hero_segment(s))
    ]
    junctions = [j for j in net["junctions"] if j["chunk"] == chunk_id]
    out_path = os.path.join(chunk_dir(chunk_id), f"roads_{chunk_id}.glb")
    if not segs:
        return {"chunk": chunk_id, "segs": 0}
    if carver is None:
        carver = TerrainCarver(net)
    if gore is None:
        gore = GoreAnalyzer(net)

    seg_by_id = {s["id"]: s for s in net["segments"]}
    tunnel_portals = []
    tun_ep_grid: dict[tuple[int, int], list[tuple[int, float, float]]] = {}
    for ts in net["segments"]:
        if ts.get("tunnel"):
            for ep in (ts["pts"][0], ts["pts"][-1]):
                ex, ey = ep[0], -ep[2]
                tunnel_portals.append((ex, ey))
                tun_ep_grid.setdefault((int(math.floor(ex / 2.0)), int(math.floor(ey / 2.0))), []).append((ts["id"], ex, ey))

    def _is_true_tunnel_portal(pt: Vector, self_id: int) -> bool:
        gx, gy = int(math.floor(pt.x / 2.0)), int(math.floor(pt.y / 2.0))
        for dx_c in (-1, 0, 1):
            for dy_c in (-1, 0, 1):
                for oid, ex, ey in tun_ep_grid.get((gx + dx_c, gy + dy_c), ()):
                    if oid != self_id and math.hypot(pt.x - ex, pt.y - ey) <= 1.5:
                        return False
        return True

    # Strict 12m clearance set containing ONLY true non-tunnel-connected mouths of tunnel=True segments
    true_portal_pts: list[tuple[float, float, float]] = []
    for ts in net["segments"]:
        if ts.get("tunnel"):
            t_sid = ts["id"]
            for ep in (ts["pts"][0], ts["pts"][-1]):
                eb = _t2b(ep)
                if _is_true_tunnel_portal(eb, t_sid):
                    true_portal_pts.append((eb.x, eb.y, eb.z))

    def _near_true_portal(x: float, y: float, z: float, rad: float = 12.0, dz_max: float = 4.5) -> bool:
        r2 = rad * rad
        for px, py, pz in true_portal_pts:
            if abs(z - pz) < dz_max and (x - px) ** 2 + (y - py) ** 2 < r2:
                return True
        return False

    # Build lightweight spatial list of tramway spans (for Des Voeux Rd lamp clearance)
    tram_spans = []
    if chunk_id == "sheung_wan":
        for tpts in net.get("tramLines", []):
            for i in range(len(tpts) - 1):
                tram_spans.append((tpts[i][0], -tpts[i][2], tpts[i + 1][0], -tpts[i + 1][2]))

    def _near_tram(x: float, y: float, min_clear: float = 4.5) -> bool:
        for ax, ay, bx, by in tram_spans:
            dx, dy = bx - ax, by - ay
            l2 = dx * dx + dy * dy
            t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
            if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < min_clear:
                return True
        return False

    if global_l1_grid is None:
        global_l1_grid = _build_global_l1_grid(net)
    if global_elev_grid is None:
        global_elev_grid = _build_global_elev_grid(net)

    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    mats = get_shared_materials()

    # Pre-index chunk L1 segments for pier ground clearance
    l1_index = []
    for s in segs:
        if s["layer"] == 1:
            hw = s["width"] * 0.5 + 1.2
            pts_b = [_t2b(p) for p in s["pts"]]
            for i in range(len(pts_b) - 1):
                l1_index.append((pts_b[i].x, pts_b[i].y, pts_b[i + 1].x, pts_b[i + 1].y, hw))

    # ALL junctions in chunk (signalized & unsignalized) for sidewalk/guardrail/median clipping
    all_juncs_xy = [(j["x"], -j["z"], max(5.5, j["radius"])) for j in junctions]
    # Also include nearby neighbor junctions within 35m of chunk bounds so borders stay clean
    if segs:
        xs = [p[0] for s in segs for p in s["pts"]]
        ys = [-p[2] for s in segs for p in s["pts"]]
        bminx, bmaxx = min(xs) - 35.0, max(xs) + 35.0
        bminy, bmaxy = min(ys) - 35.0, max(ys) + 35.0
        all_juncs_xy = [
            (j["x"], -j["z"], max(5.5, j["radius"]))
            for j in net["junctions"]
            if bminx <= j["x"] <= bmaxx and bminy <= -j["z"] <= bmaxy
        ]
        near_sig = [
            j for j in net["junctions"]
            if j.get("signalized") and bminx <= j["x"] <= bmaxx and bminy <= -j["z"] <= bmaxy
        ]
    else:
        near_sig = junctions

    merged_boxes = _cluster_signalized_junctions(near_sig, merge_dist=24.0)
    # Only render yellow boxes whose center lies in THIS chunk's primary junction set
    chunk_j_ids = {j["id"] for j in junctions}
    own_boxes = [b for b in merged_boxes if any(m["id"] in chunk_j_ids for m in b["members"])]

    def new_bm():
        bm = bmesh.new()
        uv = bm.loops.layers.uv.new("UVMap")
        return bm, uv

    bm_urb, uv_urb = new_bm()
    bm_exp, uv_exp = new_bm()
    bm_wht, uv_wht = new_bm()
    bm_yel, uv_yel = new_bm()
    bm_via, uv_via = new_bm()
    bm_bar, uv_bar = new_bm()
    bm_kerb, uv_kerb = new_bm()
    bm_sw, uv_sw = new_bm()
    bm_hdg, uv_hdg = new_bm()
    bm_tun, uv_tun = new_bm()
    bm_dado, uv_dado = new_bm()
    bm_tlt, uv_tlt = new_bm()
    bm_cable, uv_cable = new_bm()
    bm_tram, uv_tram = new_bm()
    bm_lpole, uv_lpole = new_bm()
    bm_lglow, uv_lglow = new_bm()
    placed_lamps: list[tuple[float, float]] = []

    def _lamp_ok(x: float, y: float, z: float, sid: int, min_sep: float = 22.0) -> bool:
        if _near_junction(x, y, all_juncs_xy, 7.5):
            return False
        if _in_any_box(x, y, merged_boxes, 6.0):
            return False
        if _near_true_portal(x, y, z, 12.0):
            return False
        if tram_spans and _near_tram(x, y, 4.5):
            return False
        # Skip awkward ramp transition heights (6.5 <= z < 10.5) so poles never slice ramps
        if 6.5 <= z < 10.5:
            return False
        # Strictly clear of ALL L1/low-ramp carriageways (pad=2.0m)
        if _hits_other_l1(x, y, sid if z < 6.5 else -1, global_l1_grid, pad=2.0):
            return False
        # Strictly clear of ALL elevated viaduct decks (pad=2.0m, dz_tol=4.5m) & never piercing elevated soffits
        if _hits_other_elev(x, y, z, sid if z >= 10.5 else -1, global_elev_grid, pad=2.0, dz_tol=4.5):
            return False
        if z < 6.5 and _hits_under_elev(x, y, z, global_elev_grid, pad=2.0, min_above=2.0):
            return False
        for lx, ly in placed_lamps:
            if (x - lx) ** 2 + (y - ly) ** 2 < min_sep * min_sep:
                return False
        return True

    # Deterministic deck elevation priority offsets (<= 0.012m << 0.05m) eliminate Z-fighting at merges/diverges
    kind_z_bias = {
        "service": 0.000, "local": 0.000, "tertiary": 0.002, "secondary": 0.002,
        "arterial": 0.004, "busway": 0.005, "ramp": 0.006, "trunk": 0.010, "expressway": 0.012,
    }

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

    # Spatial grid of ALL lower/tunnel road spans (L0/depressed) so elevated piers NEVER pierce tunnel bores or ramps
    all_road_pier_grid: dict[tuple[int, int], list[tuple[float, float, float, float, float, float, float]]] = {}
    for _s in net["segments"]:
        _pts = _s["pts"]
        _hw = float(_s["width"]) * 0.5 + 1.6
        for _i in range(len(_pts) - 1):
            _a, _b = _pts[_i], _pts[_i + 1]
            _ax, _ay, _az = _a[0], -_a[2], _a[1]
            _bx, _by, _bz = _b[0], -_b[2], _b[1]
            _ent = (_ax, _ay, _az, _bx, _by, _bz, _hw)
            for _cx in range(int(math.floor((min(_ax, _bx) - _hw) / 64.0)), int(math.floor((max(_ax, _bx) + _hw) / 64.0)) + 1):
                for _cy in range(int(math.floor((min(_ay, _by) - _hw) / 64.0)), int(math.floor((max(_ay, _by) + _hw) / 64.0)) + 1):
                    all_road_pier_grid.setdefault((_cx, _cy), []).append(_ent)

    def _pier_hits_any_lower_road(px: float, py: float, top_z: float) -> bool:
        for _ax, _ay, _az, _bx, _by, _bz, _hw in all_road_pier_grid.get((int(math.floor(px / 64.0)), int(math.floor(py / 64.0))), ()):
            _dx, _dy = _bx - _ax, _by - _ay
            _l2 = _dx * _dx + _dy * _dy
            _t = 0.0 if _l2 < 1e-4 else max(0.0, min(1.0, ((px - _ax) * _dx + (py - _ay) * _dy) / _l2))
            _yz = _az + _t * (_bz - _az)
            if -2.0 <= _yz <= top_z + 0.5 and math.hypot(px - (_ax + _t * _dx), py - (_ay + _t * _dy)) < _hw:
                return True
        return False

    # Shared endpoint tangent map across ALL chunks (seamless highway segment & chunk seams!)
    _ep_tangents: dict[tuple[int, int, int, bool], list[Vector]] = {}
    for _ns in net["segments"]:
        _npts = _ns["pts"]
        if len(_npts) < 2:
            continue
        _elev_flag = bool(_ns["layer"] >= 2 or _ns.get("bridge"))
        _p0, _p1 = _t2b(_npts[0]), _t2b(_npts[1])
        _t0 = _p1 - _p0; _t0.z = 0.0
        if _t0.length > 1e-4:
            _t0.normalize()
            _k0 = (int(round(_p0.x * 10)), int(round(_p0.y * 10)), int(round(_p0.z * 10)), _elev_flag)
            _ep_tangents.setdefault(_k0, []).append(_t0)
        _q0, _q1 = _t2b(_npts[-2]), _t2b(_npts[-1])
        _t1 = _q1 - _q0; _t1.z = 0.0
        if _t1.length > 1e-4:
            _t1.normalize()
            _k1 = (int(round(_q1.x * 10)), int(round(_q1.y * 10)), int(round(_q1.z * 10)), _elev_flag)
            _ep_tangents.setdefault(_k1, []).append(_t1)

    node_tangent_map: dict[tuple[int, int, int, bool], Vector] = {}
    for _k, _tlist in _ep_tangents.items():
        if len(_tlist) == 2 and _tlist[0].dot(_tlist[1]) > 0.72:
            _avg = _tlist[0] + _tlist[1]
            if _avg.length > 1e-4:
                node_tangent_map[_k] = _avg.normalized()

    unified_ids = get_unified_loft_seg_ids()
    piers_out = []
    for s in segs:
        if s["id"] in unified_ids:
            continue
        pts_b = gore.snap_segment_points(s)
        if len(pts_b) < 2:
            continue
        sid = s["id"]
        hw = s["width"] * 0.5
        hw_s = s["startWidth"] * 0.5 if "startWidth" in s else None
        hw_e = s["endWidth"] * 0.5 if "endWidth" in s else None
        kind = s["kind"]
        layer = s["layer"]
        is_elev_seg = bool(layer >= 2 or s.get("bridge"))
        dir_v = pts_b[-1] - pts_b[0]
        if is_elev_seg:
            # Zero per-segment Z step on elevated highways/viaducts -> seamless segment joins!
            z_bias = kind_z_bias.get(kind, 0.0)
        else:
            ns_boost = 0.002 if abs(dir_v.y) >= abs(dir_v.x) else 0.0
            z_bias = kind_z_bias.get(kind, 0.0) + ns_boost + (sid % 5) * 0.0005

        _ts = gore.get_node_tangent(pts_b[0], is_elev_seg)
        _te = gore.get_node_tangent(pts_b[-1], is_elev_seg)

        # 1. Asphalt deck (+Z UP verified, bowtie-safe, continuous world V, shared tangents & tapered!)
        if layer >= 3 or kind in ("expressway", "trunk"):
            _sweep_ribbon(
                bm_exp, uv_exp, pts_b, hw, z_off=z_bias, u_scale=0.36, v_scale=0.22,
                hw_start=hw_s, hw_end=hw_e, t_start=_ts, t_end=_te, extend_ends=0.05 if is_elev_seg else 0.0,
            )
        else:
            _sweep_ribbon(
                bm_urb, uv_urb, pts_b, hw, z_off=z_bias, u_scale=0.36, v_scale=0.22,
                hw_start=hw_s, hw_end=hw_e, t_start=_ts, t_end=_te, extend_ends=0.05 if is_elev_seg else 0.0,
            )

        # Precompute adaptive subdivided polyline for crisp L1 clipping while keeping highway runs lean (B057)
        if layer == 1:
            is_hwy_chunk = chunk_id.startswith("highway_")
            pts_sub = _subdivide_polyline_adaptive(
                pts_b,
                lambda pt, _sid=sid, _hw=hw: (
                    _near_junction(pt.x, pt.y, all_juncs_xy, 8.0)
                    or _hits_other_l1(pt.x, pt.y, _sid, global_l1_grid, pad=_hw + 2.5)
                ),
                fine_step=5.0 if is_hwy_chunk else 3.5,
                coarse_step=20.0 if is_hwy_chunk else 14.0,
            )
        else:
            pts_sub = pts_b

        def _span_meta(pa: Vector, pb: Vector):
            t = pb - pa
            t.z = 0.0
            ln = t.length
            if ln < 1e-4:
                return None
            tx, ty = t.x / ln, t.y / ln
            return (tx, ty), Vector((ty, -tx, 0.0)), ln

        # 2. Raised HK Sidewalks, Double-Yellow Kerbs & Posted Kowloon Guardrails (CLIPPED clear of ALL cross-streets & junctions!)
        if layer == 1 and kind in ("arterial", "secondary"):
            for sgn in (-1.0, 1.0):
                sw_off = sgn * (hw + 1.30)
                gr_off = sgn * (hw + 0.50)
                sw_keep = []
                gr_keep = []
                for i in range(len(pts_sub) - 1):
                    pa, pb = pts_sub[i], pts_sub[i + 1]
                    meta = _span_meta(pa, pb)
                    if meta is None:
                        sw_keep.append(False)
                        gr_keep.append(False)
                        continue
                    _, r_dir, _ = meta
                    mid = (pa + pb) * 0.5
                    pa_c = pa + r_dir * sw_off
                    mid_c = mid + r_dir * sw_off
                    pb_c = pb + r_dir * sw_off
                    mid_out = mid + r_dir * (sgn * (hw + 2.2))
                    # Sidewalk strictly avoids ALL other L1 roads + ALL junctions + ALL merged yellow boxes
                    ok_sw = (
                        not _hits_other_l1(pa_c.x, pa_c.y, sid, global_l1_grid, pad=0.65)
                        and not _hits_other_l1(mid_c.x, mid_c.y, sid, global_l1_grid, pad=0.65)
                        and not _hits_other_l1(pb_c.x, pb_c.y, sid, global_l1_grid, pad=0.65)
                        and not _hits_other_l1(mid_out.x, mid_out.y, sid, global_l1_grid, pad=0.45)
                        and not _in_any_box(mid_c.x, mid_c.y, merged_boxes, 3.0)
                        and not _near_junction(mid_c.x, mid_c.y, all_juncs_xy, 3.2)
                        and not _near_true_portal(mid_c.x, mid_c.y, mid_c.z, 12.0)
                    )
                    sw_keep.append(ok_sw)
                    if kind == "arterial" and ok_sw:
                        mid_gr = mid + r_dir * gr_off
                        ok_gr = (
                            not _hits_other_l1(mid_gr.x, mid_gr.y, sid, global_l1_grid, pad=2.0)
                            and not _in_any_box(mid_gr.x, mid_gr.y, merged_boxes, 5.0)
                            and not _near_junction(mid_gr.x, mid_gr.y, all_juncs_xy, 6.0)
                            and not _near_true_portal(mid_gr.x, mid_gr.y, mid_gr.z, 12.0)
                        )
                        gr_keep.append(ok_gr)
                    else:
                        gr_keep.append(False)

                _emit_kept_runs(
                    pts_sub, sw_keep, 3.0,
                    lambda run, o=sw_off: _sweep_solid_strip(bm_sw, uv_sw, run, 1.25, -0.08, 0.15, x_off=o, u_scale=0.25, v_scale=0.18),
                )

                if kind == "arterial":
                    def _emit_guardrail(run, o=gr_off):
                        # Slimmer darker galvanized HK pedestrian lattice railing (B013)
                        _sweep_solid_strip(bm_bar, uv_bar, run, 0.022, 0.88, 0.93, x_off=o)
                        _sweep_solid_strip(bm_bar, uv_bar, run, 0.018, 0.50, 0.54, x_off=o)
                        # Vertical posts anchored cleanly to sidewalk (wider spacing on outer highway chunks to keep GLB lean)
                        post_step = 6.0 if chunk_id.startswith("highway_") else 3.8
                        dist_acc = post_step
                        for k in range(len(run) - 1):
                            a, b = run[k], run[k + 1]
                            sl = (b - a).length
                            if sl < 0.2:
                                continue
                            td = b - a; td.z = 0.0
                            if td.length < 1e-4:
                                continue
                            td.normalize()
                            rd = Vector((td.y, -td.x, 0.0))
                            pos_s = 0.0
                            while pos_s <= sl:
                                if dist_acc >= post_step:
                                    pp = a.lerp(b, pos_s / sl) + rd * o
                                    _sweep_solid_strip(bm_bar, uv_bar, [pp - td * 0.022, pp + td * 0.022], 0.022, 0.14, 0.93, x_off=0.0)
                                    dist_acc = 0.0
                                step = min(post_step * 0.5, sl - pos_s)
                                if step <= 1e-4:
                                    break
                                pos_s += step
                                dist_acc += step
                        end_td = run[-1] - run[-2]; end_td.z = 0.0
                        if end_td.length > 1e-4:
                            end_td.normalize()
                            end_rd = Vector((end_td.y, -end_td.x, 0.0))
                            ep = run[-1] + end_rd * o
                            _sweep_solid_strip(bm_bar, uv_bar, [ep - end_td * 0.022, ep + end_td * 0.022], 0.022, 0.14, 0.93, x_off=0.0)

                    _emit_kept_runs(pts_sub, gr_keep, 4.5, _emit_guardrail)

                    # Double-yellow kerb no-stopping lines (clipped clear of yellow boxes & cross-streets!)
                    yel_keep = []
                    y_off = sgn * (hw - 0.28)
                    for i in range(len(pts_sub) - 1):
                        pa, pb = pts_sub[i], pts_sub[i + 1]
                        meta = _span_meta(pa, pb)
                        if meta is None:
                            yel_keep.append(False); continue
                        sdir, r_dir, _ = meta
                        mid = (pa + pb) * 0.5 + r_dir * y_off
                        ok = (
                            not _in_any_box(mid.x, mid.y, merged_boxes, 2.2)
                            and not _hits_other_l1(mid.x, mid.y, sid, global_l1_grid, pad=1.2, crossing_only=True, self_dir=sdir)
                        )
                        yel_keep.append(ok)
                    _emit_kept_runs(
                        pts_sub, yel_keep, 2.5,
                        lambda run, o=y_off, zb=z_bias: _sweep_ribbon(bm_yel, uv_yel, run, 0.09, z_off=zb + 0.032, x_off=o),
                    )

        # 3. Raised Central Concrete Median & Subtropical Green HK Hedge (clipped clear of crossing streets, junctions & 12m true portals!)
        if layer == 1 and s.get("hasMedian"):
            med_keep = []
            for i in range(len(pts_sub) - 1):
                pa, pb = pts_sub[i], pts_sub[i + 1]
                meta = _span_meta(pa, pb)
                if meta is None:
                    med_keep.append(False); continue
                sdir, _, _ = meta
                mid = (pa + pb) * 0.5
                ok = (
                    not _hits_other_l1(mid.x, mid.y, sid, global_l1_grid, pad=1.8, crossing_only=True, self_dir=sdir)
                    and not _in_any_box(mid.x, mid.y, merged_boxes, 4.0)
                    and not _near_junction(mid.x, mid.y, all_juncs_xy, 5.5)
                    and not _near_true_portal(mid.x, mid.y, mid.z, 12.0)
                )
                med_keep.append(ok)
            _emit_kept_runs(pts_sub, med_keep, 5.0, lambda run: _sweep_solid_strip(bm_kerb, uv_kerb, run, 0.55, 0.0, 0.34, x_off=0.0))
            _emit_kept_runs(pts_sub, med_keep, 5.0, lambda run: _sweep_solid_strip(bm_hdg, uv_hdg, run, 0.38, 0.34, 0.88, x_off=0.0, u_scale=0.5, v_scale=0.25))

        # 4. Authentic HK LHT Kerbside BUS LANE — normal dark asphalt + continuous 0.22m solid white divider + dashed entry taper (NO red paint! B040)
        has_bus_lane = bool(s.get("busLane") and s["lanes"] >= 2)
        if has_bus_lane:
            lw_bus = s["width"] / s["lanes"]
            bline_off = -hw + lw_bus
            if layer == 1:
                bl_keep = []
                for i in range(len(pts_sub) - 1):
                    pa, pb = pts_sub[i], pts_sub[i + 1]
                    meta = _span_meta(pa, pb)
                    if meta is None:
                        bl_keep.append(False); continue
                    sdir, r_dir, _ = meta
                    mid = (pa + pb) * 0.5 + r_dir * bline_off
                    ok = (
                        not _in_any_box(mid.x, mid.y, merged_boxes, 2.2)
                        and not _hits_other_l1(mid.x, mid.y, sid, global_l1_grid, pad=1.2, crossing_only=True, self_dir=sdir)
                    )
                    bl_keep.append(ok)
                _emit_kept_runs(
                    pts_sub, bl_keep, 2.5,
                    lambda run, o=bline_off, zb=z_bias: _sweep_ribbon(bm_wht, uv_wht, run, 0.11, z_off=zb + 0.022, x_off=o),
                )
            else:
                _sweep_ribbon(bm_wht, uv_wht, pts_b, 0.11, z_off=z_bias + 0.022, x_off=bline_off)
            # Dashed entry taper over the first 10m of the bus lane
            if len(pts_b) >= 2:
                seg0_d = pts_b[1] - pts_b[0]; seg0_d.z = 0.0
                if seg0_d.length >= 12.0:
                    t0 = seg0_d.normalized()
                    _add_dashed_line_clipped(
                        bm_wht, uv_wht, [pts_b[0], pts_b[0] + t0 * 10.0],
                        z_bias + 0.022, bline_off, sid, global_l1_grid, merged_boxes,
                        dash_len=1.8, gap_len=1.6, line_hw=0.095,
                    )

        # 5. Crisp Dashed Lane Dividers & Double White Centerline (clipped clear of yellow boxes & cross streets!)
        if s["lanes"] >= 2:
            lw = s["width"] / s["lanes"]
            for li in range(1, s["lanes"]):
                # Skip dashed line on li==1 when solid HK bus-lane line already occupies that boundary
                if has_bus_lane and li == 1:
                    continue
                lx = -hw + li * lw
                if not s["oneWay"] and li == s["lanes"] // 2 and not s.get("hasMedian"):
                    if layer == 1:
                        cw_keep = []
                        for i in range(len(pts_sub) - 1):
                            pa, pb = pts_sub[i], pts_sub[i + 1]
                            meta = _span_meta(pa, pb)
                            if meta is None:
                                cw_keep.append(False); continue
                            sdir, r_dir, _ = meta
                            mid = (pa + pb) * 0.5 + r_dir * lx
                            ok = (
                                not _in_any_box(mid.x, mid.y, merged_boxes, 2.2)
                                and not _hits_other_l1(mid.x, mid.y, sid, global_l1_grid, pad=1.2, crossing_only=True, self_dir=sdir)
                            )
                            cw_keep.append(ok)
                        _emit_kept_runs(pts_sub, cw_keep, 2.0, lambda run, o=lx - 0.14, zb=z_bias: _sweep_ribbon(bm_wht, uv_wht, run, 0.08, z_off=zb + 0.022, x_off=o))
                        _emit_kept_runs(pts_sub, cw_keep, 2.0, lambda run, o=lx + 0.14, zb=z_bias: _sweep_ribbon(bm_wht, uv_wht, run, 0.08, z_off=zb + 0.022, x_off=o))
                    else:
                        _sweep_ribbon(bm_wht, uv_wht, pts_b, 0.08, z_off=z_bias + 0.022, x_off=lx - 0.14)
                        _sweep_ribbon(bm_wht, uv_wht, pts_b, 0.08, z_off=z_bias + 0.022, x_off=lx + 0.14)
                else:
                    if layer == 1:
                        _add_dashed_line_clipped(bm_wht, uv_wht, pts_b, z_bias + 0.022, lx, sid, global_l1_grid, merged_boxes)
                    else:
                        _add_dashed_line(bm_wht, uv_wht, pts_b, z_bias + 0.022, lx, [])
        elif not s["oneWay"] and kind in ("secondary", "tertiary"):
            if layer == 1:
                _add_dashed_line_clipped(bm_wht, uv_wht, pts_b, z_bias + 0.022, 0.0, sid, global_l1_grid, merged_boxes)
            else:
                _add_dashed_line(bm_wht, uv_wht, pts_b, z_bias + 0.022, 0.0, [])

        # 6. L2/L3/Elevated-ramp solid box girders (down to z>=4.60!), Jersey parapets + top steel rails, medians & grounded piers
        has_elev_span = (not s.get("tunnel")) and bool(layer >= 2 or s.get("bridge") or max(p.z for p in pts_b) > 4.65)
        if has_elev_span:
            is_hwy_chunk = chunk_id.startswith("highway_")
            snl = s["nameEn"].lower()
            is_tsing_ma_seg = "tsing ma" in snl
            is_ting_kau_seg = "ting kau" in snl
            is_stonecutters_seg = "stonecutters" in snl

            def _in_tsing_ma_main(px: float, py: float) -> bool:
                return is_tsing_ma_seg and (-10380.0 <= px <= -8860.0) and (3500.0 <= py <= 4400.0)

            def _in_major_bridge_water_span(px: float, py: float) -> bool:
                if is_tsing_ma_seg and (-10380.0 <= px <= -8860.0):
                    return True
                if is_ting_kau_seg and (4960.0 <= py <= 5680.0):
                    return True
                if is_stonecutters_seg and (-5260.0 <= px <= -4320.0):
                    return True
                return False

            def _near_elev_merge(pt: Vector, _sid=sid) -> bool:
                return _hits_other_elev(pt.x, pt.y, pt.z, _sid, global_elev_grid, pad=hw + 1.8)

            pts_sub_e = _subdivide_polyline_adaptive(
                pts_b, _near_elev_merge, fine_step=6.0 if is_hwy_chunk else 3.5, coarse_step=20.0 if is_hwy_chunk else 16.0
            )
            # Solid deck slab down to mid.z >= 4.60m (skipping only Tsing Ma steel truss main span)
            gird_keep = [
                (((pts_sub_e[i] + pts_sub_e[i + 1]) * 0.5).z >= 4.60)
                and not _in_tsing_ma_main(((pts_sub_e[i] + pts_sub_e[i + 1]) * 0.5).x, ((pts_sub_e[i] + pts_sub_e[i + 1]) * 0.5).y)
                for i in range(len(pts_sub_e) - 1)
            ]
            def _girder_side_clear(pt_e: Vector, _sgn: float) -> bool:
                return not _hits_other_elev(pt_e.x, pt_e.y, pt_e.z, sid, global_elev_grid, pad=0.45, dz_tol=2.8)

            hw_sub_e = _calc_tapered_hw_list(pts_sub_e, hw, hw_s, hw_e)
            g_depth = 1.50 if (layer >= 3 or s.get("bridge")) else 1.25
            gi = 0
            while gi < len(gird_keep):
                if not gird_keep[gi]:
                    gi += 1
                    continue
                gj = gi
                while gj < len(gird_keep) and gird_keep[gj]:
                    gj += 1
                run = pts_sub_e[gi:gj + 1]
                run_hw = hw_sub_e[gi:gj + 1]
                run_len = sum((run[k + 1] - run[k]).length for k in range(len(run) - 1))
                if len(run) >= 2 and run_len >= 0.5:
                    _sweep_box_girder(
                        bm_via, uv_via, run, hw, depth=g_depth, taper_from_z=4.60, full_z=7.0,
                        edge_clear_fn=_girder_side_clear, hw_list=run_hw,
                    )
                gi = gj

            arc_sub = [0.0] * len(pts_sub_e)
            for _ai in range(1, len(pts_sub_e)):
                arc_sub[_ai] = arc_sub[_ai - 1] + math.hypot(
                    pts_sub_e[_ai].x - pts_sub_e[_ai - 1].x,
                    pts_sub_e[_ai].y - pts_sub_e[_ai - 1].y,
                )
            tot_sub = arc_sub[-1]
            for sgn in (-1.0, 1.0):
                b_offs = [sgn * (h_i + 0.22) for h_i in hw_sub_e]
                bar_keep = []
                for i in range(len(pts_sub_e) - 1):
                    pa, pb = pts_sub_e[i], pts_sub_e[i + 1]
                    meta = _span_meta(pa, pb)
                    if meta is None:
                        bar_keep.append(False); continue
                    sdir, r_dir, _ = meta
                    mid = (pa + pb) * 0.5
                    s_from_start = 0.5 * (arc_sub[i] + arc_sub[i + 1])
                    s_from_end = tot_sub - s_from_start
                    is_gore_open = gore.is_gore_open_side(sid, s_from_start, s_from_end, sgn)
                    o_a = b_offs[i]
                    o_b = b_offs[i + 1]
                    o_m = 0.5 * (o_a + o_b)
                    pa_bar = pa + r_dir * o_a
                    mid_bar = mid + r_dir * o_m
                    pb_bar = pb + r_dir * o_b
                    # Continuous Jersey parapet down to 4.75m; omit strictly on connecting side of gore openings!
                    ok_l1 = (mid.z >= 9.0) or (not _hits_other_l1(mid_bar.x, mid_bar.y, sid, global_l1_grid, pad=2.0))
                    hit_same_dir = gore.hits_elev_with_dir(
                        mid_bar.x, mid_bar.y, mid.z, sid, self_dir=sdir, pad=1.4, same_dir_only=True
                    )
                    hit_overlap = (
                        hit_same_dir
                        or _hits_other_elev(pa_bar.x, pa_bar.y, pa.z, sid, global_elev_grid, pad=0.35, lower_id_only=False)
                        or _hits_other_elev(mid_bar.x, mid_bar.y, mid.z, sid, global_elev_grid, pad=0.35, lower_id_only=False)
                        or _hits_other_elev(pb_bar.x, pb_bar.y, pb.z, sid, global_elev_grid, pad=0.35, lower_id_only=False)
                    )
                    # For tightly parallel OPPOSING dual carriageways ONLY (dot < -0.50), keep ONE shared median wall
                    if hit_overlap and not hit_same_dir:
                        hit_strict = gore.hits_elev_with_dir(mid_bar.x, mid_bar.y, mid.z, sid, self_dir=sdir, pad=-0.15, opposing_only=True)
                        hit_opp_lower = gore.hits_elev_with_dir(mid_bar.x, mid_bar.y, mid.z, sid, self_dir=sdir, pad=0.90, opposing_only=True, lower_id_only=True)
                        if not hit_strict and not hit_opp_lower:
                            hit_overlap = False
                    ok = (
                        (not is_gore_open)
                        and mid.z >= 4.55
                        and ok_l1
                        and not hit_overlap
                        and not _near_merge_tip(mid_bar.x, mid_bar.y, mid.z, 2.2)
                        and not _near_true_portal(mid_bar.x, mid_bar.y, mid_bar.z, 12.0)
                    )
                    bar_keep.append(ok)
                bi = 0
                while bi < len(bar_keep):
                    if not bar_keep[bi]:
                        bi += 1
                        continue
                    bj = bi
                    while bj < len(bar_keep) and bar_keep[bj]:
                        bj += 1
                    run = pts_sub_e[bi:bj + 1]
                    run_offs = b_offs[bi:bj + 1]
                    run_len = sum((run[k + 1] - run[k]).length for k in range(len(run) - 1))
                    if len(run) >= 2 and run_len >= 1.5:
                        z1_r = [_parapet_top_h(p.z) for p in run]
                        cap_s = (bi > 0) or (_ts is None)
                        cap_e = (bj < len(bar_keep)) or (_te is None)
                        _sweep_jersey_barrier(
                            bm_kerb, uv_kerb, run, 0.0, 1.02, x_offs=run_offs, taper_caps=True,
                            cap_start=cap_s, cap_end=cap_e, z1_list=z1_r,
                            t_start=(_ts if bi == 0 else None), t_end=(_te if bj == len(bar_keep) else None),
                        )
                        if max(z1_r) >= 0.55:
                            _sweep_solid_strip(
                                bm_bar, uv_bar, run, 0.045, 1.02, 1.10, x_offs=run_offs,
                                z0_list=z1_r, z1_list=[h + 0.08 for h in z1_r],
                                t_start=(_ts if bi == 0 else None), t_end=(_te if bj == len(bar_keep) else None),
                            )
                    bi = bj

            # Continuous central median Jersey barrier on ALL divided highways / elevated dual carriageways
            if (not s["oneWay"] and (layer >= 2 or kind in ("expressway", "trunk"))) or (layer >= 2 and s.get("hasMedian")):
                med_e_keep = [
                    ((pts_sub_e[i] + pts_sub_e[i + 1]) * 0.5).z >= 4.75
                    for i in range(len(pts_sub_e) - 1)
                ]
                _emit_kept_runs(
                    pts_sub_e, med_e_keep, 3.0,
                    lambda run: _sweep_jersey_barrier(bm_kerb, uv_kerb, run, 0.0, 0.95, x_off=0.0, taper_caps=True),
                )

            # Flat painted white gore chevron marking at ramp noses (zero-height obstacle, +0.026m above deck)
            if kind == "ramp" and len(pts_b) >= 2:
                if pts_b[0].z >= 4.0:
                    _add_gore_chevrons(bm_wht, uv_wht, pts_b[0], pts_b[1], z_bias + 0.026, reverse=False)
                if pts_b[-1].z >= 4.0 and (pts_b[-1] - pts_b[-2]).length > 4.0:
                    _add_gore_chevrons(bm_wht, uv_wht, pts_b[-2], pts_b[-1], z_bias + 0.026, reverse=True)

            pier_step = 48.0 if is_hwy_chunk else 36.0
            acc_p = pier_step * 0.45
            for i in range(len(pts_b) - 1):
                a, b = pts_b[i], pts_b[i + 1]
                seg_l = (b - a).length
                if seg_l < 0.5:
                    continue
                td = b - a; td.z = 0.0
                if td.length < 1e-4:
                    continue
                td.normalize()
                rd = Vector((td.y, -td.x, 0.0))
                s_pos = 0.0
                while s_pos < seg_l:
                    step = min(pier_step - acc_p, seg_l - s_pos)
                    s_pos += step
                    acc_p += step
                    if acc_p >= pier_step:
                        acc_p = 0.0
                        pt = a.lerp(b, s_pos / seg_l)
                        near_portal = any(math.hypot(pt.x - px, pt.y - py) < 12.0 for px, py in tunnel_portals)
                        if (
                            pt.z >= 6.0
                            and not near_portal
                            and not _in_major_bridge_water_span(pt.x, pt.y)
                            and not _hits_other_l1(pt.x, pt.y, -1, global_l1_grid, pad=4.0)
                            and not _hits_lower_elev(pt.x, pt.y, pt.z, sid, global_elev_grid, pad=3.2, min_below=1.5)
                            and not _pier_hits_any_lower_road(pt.x, pt.y, pt.z - 1.5)
                        ):
                            rad = 0.95 if layer >= 3 else 0.78
                            if _hits_other_elev(pt.x, pt.y, pt.z - 1.5, sid, global_elev_grid, pad=0.8, dz_tol=2.5):
                                continue
                            side_hit = any(
                                _hits_other_elev(pt.x + sgn * rd.x * hw, pt.y + sgn * rd.y * hw, pt.z - 1.5, sid, global_elev_grid, pad=0.8, dz_tol=2.5)
                                for sgn in (-1.0, 1.0)
                            )
                            cap_hw = min(hw, 2.2) if side_hit else hw
                            gz = carver.terrain_ground_z(pt.x, pt.y)
                            pier_z_bot = min(-2.0, gz - 1.5) if gz <= 4.5 else min(pt.z - 2.0, gz - 1.5)
                            pier_z_top = pt.z - (1.50 if (layer >= 3 or s.get("bridge")) else 1.25)
                            if pier_z_top - pier_z_bot >= 1.5:
                                _add_pier(bm_via, uv_via, pt.x, pt.y, pier_z_bot, pier_z_top, radius=rad, deck_right=rd, deck_hw=cap_hw)
                                piers_out.append({
                                    "x": round(pt.x, 2), "y": round(pt.y, 2),
                                    "z0": round(pier_z_bot, 2), "z1": round(pier_z_top, 2), "r": rad,
                                })

        # 6a. At-grade expressway / trunk / ramp outer concrete kerbs + steel W-beam guardrails
        if not s.get("tunnel") and layer == 1 and kind in ("expressway", "trunk", "ramp"):
            for sgn in (-1.0, 1.0):
                gr_off = sgn * (hw + 0.30)
                gr_keep = []
                for i in range(len(pts_sub) - 1):
                    pa, pb = pts_sub[i], pts_sub[i + 1]
                    meta = _span_meta(pa, pb)
                    if meta is None:
                        gr_keep.append(False); continue
                    _, r_dir, _ = meta
                    mid = (pa + pb) * 0.5
                    mid_gr = mid + r_dir * gr_off
                    ok = (
                        mid.z >= 4.25
                        and not _hits_other_l1(mid_gr.x, mid_gr.y, sid, global_l1_grid, pad=1.2)
                        and not _in_any_box(mid_gr.x, mid_gr.y, merged_boxes, 3.0)
                        and not _near_junction(mid_gr.x, mid_gr.y, all_juncs_xy, 4.5)
                        and not _near_true_portal(mid_gr.x, mid_gr.y, mid_gr.z, 12.0)
                    )
                    gr_keep.append(ok)

                def _emit_wbeam(run, o=gr_off):
                    _sweep_solid_strip(bm_kerb, uv_kerb, run, 0.16, -0.08, 0.20, x_off=o)
                    _sweep_solid_strip(bm_bar, uv_bar, run, 0.055, 0.55, 0.90, x_off=o, taper_caps=True)
                    post_step = 5.0
                    dist_acc = post_step
                    for k in range(len(run) - 1):
                        a, b = run[k], run[k + 1]
                        sl = (b - a).length
                        if sl < 0.2:
                            continue
                        td = b - a; td.z = 0.0
                        if td.length < 1e-4:
                            continue
                        td.normalize()
                        rd = Vector((td.y, -td.x, 0.0))
                        pos_s = 0.0
                        while pos_s <= sl:
                            if dist_acc >= post_step:
                                pp = a.lerp(b, pos_s / sl) + rd * o
                                _sweep_solid_strip(bm_bar, uv_bar, [pp - td * 0.04, pp + td * 0.04], 0.04, 0.16, 0.88, x_off=0.0)
                                dist_acc = 0.0
                            step = min(post_step * 0.5, sl - pos_s)
                            if step <= 1e-4:
                                break
                            pos_s += step
                            dist_acc += step

                _emit_kept_runs(pts_sub, gr_keep, 4.0, _emit_wbeam)

        # 6c. Concrete cut-and-fill retaining walls along steep carved hillside road edges
        if not s.get("tunnel") and layer >= 1:
            for sgn in (-1.0, 1.0):
                w_off = sgn * (hw + 1.40)
                for i in range(len(pts_sub) - 1):
                    pa, pb = pts_sub[i], pts_sub[i + 1]
                    meta = _span_meta(pa, pb)
                    if meta is None:
                        continue
                    _, r_dir, ln = meta
                    if ln < 0.5:
                        continue
                    mid = (pa + pb) * 0.5
                    if _near_junction(mid.x, mid.y, all_juncs_xy, 4.0) or _near_true_portal(mid.x, mid.y, mid.z, 12.0):
                        continue
                    mside = mid + r_dir * w_off
                    wh = carver.needs_cut_wall(mside.x, mside.y, mid.z)
                    if wh <= 0.0:
                        continue
                    if _hits_other_l1(mside.x, mside.y, sid, global_l1_grid, pad=1.2):
                        continue
                    _sweep_solid_strip(bm_via, uv_via, [pa, pb], 0.275, -0.5, wh, x_off=w_off)
                    _sweep_solid_strip(bm_kerb, uv_kerb, [pa, pb], 0.34, wh, wh + 0.24, x_off=w_off)

        # 6b. Batched Curved-Arm HK Galvanized Streetlamps every ~38m (B059/B011)
        if not s.get("tunnel") and layer >= 1 and (
            kind in ("arterial", "expressway", "trunk") or s.get("bridge")
        ):
            lamp_spacing = 42.0 if (layer >= 2 or kind in ("expressway", "trunk")) else 36.0
            acc_l = lamp_spacing * 0.5
            side_idx = sid % 2
            for i in range(len(pts_b) - 1):
                a, b = pts_b[i], pts_b[i + 1]
                d = b - a
                ln = d.length
                if ln < 0.5:
                    continue
                td = Vector((d.x, d.y, 0.0))
                if td.length < 1e-4:
                    continue
                td.normalize()
                rd = Vector((td.y, -td.x, 0.0))
                pos_s = 0.0
                while pos_s < ln:
                    need = lamp_spacing - acc_l
                    if pos_s + need > ln:
                        acc_l += ln - pos_s
                        break
                    pos_s += need
                    acc_l = 0.0
                    c_pt = a.lerp(b, pos_s / ln)
                    # Alternate kerb sides on ground arterials, outer edge on elevated decks/bridges
                    sgn = -1.0 if (side_idx % 2 == 0) else 1.0
                    side_idx += 1
                    l_off = sgn * (hw + (0.48 if layer >= 2 else 0.72))
                    base = c_pt + rd * l_off
                    if layer == 1:
                        base.z = c_pt.z + 0.14
                    else:
                        base.z = c_pt.z + 0.96
                    if _lamp_ok(base.x, base.y, c_pt.z, sid, min_sep=22.0):
                        arm_dir = -rd * sgn
                        l_h = 9.2 if (layer >= 2 or kind in ("expressway", "trunk")) else 7.8
                        _add_streetlamp(bm_lpole, uv_lpole, bm_lglow, uv_lglow, base, arm_dir, height=l_h, arm_len=1.85)
                        placed_lamps.append((base.x, base.y))

        # 7. Tunnel tubes (TRUE OSM tunnels only; portals emitted ONLY at non-tunnel-connected mouths!)
        if s.get("tunnel"):
            p_start = _is_true_tunnel_portal(pts_b[0], sid)
            p_end = _is_true_tunnel_portal(pts_b[-1], sid)
            _sweep_tunnel_tube(
                bm_tun, uv_tun, bm_dado, uv_dado, bm_tlt, uv_tlt,
                pts_b, hw, height=6.4, portal_start=p_start, portal_end=p_end,
            )
        # 7a. Open-cut tunnel approach retaining walls + top parapet coping (for depressed non-tunnel ramps!)
        elif min(p.z for p in pts_b) < 4.25 and max(p.z for p in pts_b) <= 5.5:
            for i in range(len(pts_b) - 1):
                pa, pb = pts_b[i], pts_b[i + 1]
                if (pa.z + pb.z) * 0.5 >= 4.35:
                    continue
                t_v = pb - pa; t_v.z = 0.0
                if t_v.length < 1e-4:
                    continue
                t_v.normalize()
                r_v = Vector((t_v.y, -t_v.x, 0.0))
                z_top = 4.58
                z_cope = 4.84
                for sgn in (-1.0, 1.0):
                    w_in = sgn * (hw + 0.35)
                    w_out = sgn * (hw + 0.80)
                    # Retaining wall from road deck - 0.5m up to ground 4.58m
                    a0 = Vector((pa.x, pa.y, pa.z - 0.5)) + r_v * w_in
                    b0 = Vector((pb.x, pb.y, pb.z - 0.5)) + r_v * w_in
                    a1 = Vector((pa.x, pa.y, z_top)) + r_v * w_in
                    b1 = Vector((pb.x, pb.y, z_top)) + r_v * w_in
                    ao0 = Vector((pa.x, pa.y, pa.z - 0.5)) + r_v * w_out
                    bo0 = Vector((pb.x, pb.y, pb.z - 0.5)) + r_v * w_out
                    ao1 = Vector((pa.x, pa.y, z_top)) + r_v * w_out
                    bo1 = Vector((pb.x, pb.y, z_top)) + r_v * w_out
                    _add_quad(bm_via, uv_via, a0, b0, b1, a1, 0, 0, 1, 1)
                    _add_quad(bm_via, uv_via, bo0, ao0, ao1, bo1, 0, 0, 1, 1)
                    # Top parapet coping block (z = 4.58..4.84m)
                    w_cmid = sgn * (hw + 0.575)
                    _sweep_solid_strip(bm_kerb, uv_kerb, [Vector((pa.x, pa.y, z_top)), Vector((pb.x, pb.y, z_top))], 0.275, 0.0, z_cope - z_top, x_off=w_cmid)

    # 7b. Seamless dark asphalt fill discs under every L1 junction AND mergeNode (closes bright grey acute-merge gores!)
    for j in junctions:
        if j["y"] > 6.5 or j["y"] < 1.5:
            continue
        jx, jy = j["x"], -j["z"]
        rad = min(11.5, max(5.5, j["radius"] * 0.95))
        jz_fill = j["y"] - 0.032
        sides = 8
        c_v = bm_urb.verts.new(Vector((jx, jy, jz_fill)))
        ring_v = [bm_urb.verts.new(Vector((jx + math.cos(k / sides * math.tau) * rad, jy + math.sin(k / sides * math.tau) * rad, jz_fill))) for k in range(sides)]
        for k in range(sides):
            nk = (k + 1) % sides
            try:
                f = bm_urb.faces.new([c_v, ring_v[k], ring_v[nk]])
                f.normal_update()
                if f.normal.z < 0:
                    f.normal_flip()
                for l in f.loops:
                    l[uv_urb].uv = (l.vert.co.x * 0.36, l.vert.co.y * 0.36)
            except ValueError:
                pass

    for mn in net.get("mergeNodes", []):
        if mn.get("chunk") != chunk_id:
            continue
        mx, my, mz = mn["x"], -mn["z"], mn["y"]
        if mz > 6.2 or mz < 1.5:
            continue
        rad = min(14.0, max(6.5, mn.get("maxW", 8.0) * 0.90))
        mz_fill = mz - 0.032
        sides = 10
        c_v = bm_urb.verts.new(Vector((mx, my, mz_fill)))
        ring_v = [bm_urb.verts.new(Vector((mx + math.cos(k / sides * math.tau) * rad, my + math.sin(k / sides * math.tau) * rad, mz_fill))) for k in range(sides)]
        for k in range(sides):
            nk = (k + 1) % sides
            try:
                f = bm_urb.faces.new([c_v, ring_v[k], ring_v[nk]])
                f.normal_update()
                if f.normal.z < 0:
                    f.normal_flip()
                for l in f.loops:
                    l[uv_urb].uv = (l.vert.co.x * 0.36, l.vert.co.y * 0.36)
            except ValueError:
                pass

    # 8. MERGED HK Yellow Box Junctions (ONE clean box per intersection cluster!) + Deduped Crosswalks + Stop Lines + Arrows
    placed_crosswalks: list[tuple[float, float]] = []
    for box in own_boxes:
        cx, cy, jz = box["cx"], box["cy"], box["cz"] + 0.095
        hx, hy = box["hx"], box["hy"]
        bw = 0.18
        for q in (
            (Vector((cx - hx, cy - hy, jz)), Vector((cx + hx, cy - hy, jz)), Vector((cx + hx, cy - hy + bw, jz)), Vector((cx - hx, cy - hy + bw, jz))),
            (Vector((cx - hx, cy + hy - bw, jz)), Vector((cx + hx, cy + hy - bw, jz)), Vector((cx + hx, cy + hy, jz)), Vector((cx - hx, cy + hy, jz))),
            (Vector((cx - hx, cy - hy, jz)), Vector((cx - hx + bw, cy - hy, jz)), Vector((cx - hx + bw, cy + hy, jz)), Vector((cx - hx, cy + hy, jz))),
            (Vector((cx + hx - bw, cy - hy, jz)), Vector((cx + hx, cy - hy, jz)), Vector((cx + hx, cy + hy, jz)), Vector((cx + hx - bw, cy + hy, jz))),
        ):
            f = _add_quad(bm_yel, uv_yel, *q)
            if f:
                f.normal_update()
                if f.normal.z < 0: f.normal_flip()
        # Clean diagonal cross-hatch strictly clipped inside [cx-hx, cx+hx] x [cy-hy, cy+hy] (B038/B039/B126)
        step = 3.0
        k_max = int((hx + hy) / step) + 1
        diag_hw = 0.10
        for sgn in (1.0, -1.0):
            for k in range(-k_max, k_max + 1):
                c0 = k * step
                pts_hit = []
                for ex in (-hx, hx):
                    ey = sgn * ex + c0
                    if -hy - 1e-4 <= ey <= hy + 1e-4:
                        pts_hit.append((ex, max(-hy, min(hy, ey))))
                for ey in (-hy, hy):
                    ex = (ey - c0) * sgn
                    if -hx - 1e-4 <= ex <= hx + 1e-4:
                        pts_hit.append((max(-hx, min(hx, ex)), ey))
                uniq = []
                for px, py in pts_hit:
                    if not any(math.hypot(px - ux, py - uy) < 0.15 for ux, uy in uniq):
                        uniq.append((px, py))
                if len(uniq) == 2:
                    p0 = Vector((cx + uniq[0][0], cy + uniq[0][1], jz))
                    p1 = Vector((cx + uniq[1][0], cy + uniq[1][1], jz))
                    if (p1 - p0).length >= 1.2:
                        dv = (p1 - p0).normalized()
                        nv = Vector((-dv.y, dv.x, 0.0)) * diag_hw
                        f = _add_quad(bm_yel, uv_yel, p0 - nv, p0 + nv, p1 + nv, p1 - nv)
                        if f:
                            f.normal_update()
                            if f.normal.z < 0: f.normal_flip()

        # Deduped crosswalks strictly OUTSIDE every merged yellow box!
        for m in box["members"]:
            mjx, mjy = m["x"], -m["z"]
            mrad = max(5.5, m["radius"])
            for leg in m.get("legs", [])[:4]:
                out_d = Vector((leg["dx"], -leg["dz"], 0.0))
                if out_d.length < 1e-4:
                    continue
                out_d.normalize()
                r_d = Vector((out_d.y, -out_d.x, 0.0))
                in_d = -out_d
                # Push crosswalk cleanly outside the merged box edge along out_d (B055/B175)
                if abs(out_d.x) >= abs(out_d.y):
                    dist_box = (hx + 3.0) / max(0.35, abs(out_d.x))
                    dist_need = max(mrad + 3.0, dist_box - (mjx - cx) * (1.0 if out_d.x > 0 else -1.0))
                else:
                    dist_box = (hy + 3.0) / max(0.35, abs(out_d.y))
                    dist_need = max(mrad + 3.0, dist_box - (mjy - cy) * (1.0 if out_d.y > 0 else -1.0))
                c_cross = Vector((mjx, mjy, jz + 0.002)) + out_d * dist_need
                if _in_any_box(c_cross.x, c_cross.y, merged_boxes, 1.8):
                    continue
                if any(math.hypot(c_cross.x - px, c_cross.y - py) < 7.5 for px, py in placed_crosswalks):
                    continue
                placed_crosswalks.append((c_cross.x, c_cross.y))

                # Keep crosswalk strictly inside carriageway width (<= 0.80 * width)
                lw = leg["width"] * 0.40
                n_stripes = max(4, min(9, int(leg["width"] / 1.35)))
                for si in range(n_stripes):
                    lat = -lw + (si + 0.5) * (lw * 2.0 / n_stripes)
                    sc = c_cross + r_d * lat
                    f = _add_quad(
                        bm_yel, uv_yel,
                        sc - r_d * 0.16 - out_d * 1.15,
                        sc + r_d * 0.16 - out_d * 1.15,
                        sc + r_d * 0.16 + out_d * 1.15,
                        sc - r_d * 0.16 + out_d * 1.15,
                    )
                    if f:
                        f.normal_update()
                        if f.normal.z < 0: f.normal_flip()

                # B031 [P0]: Check whether this leg is a ONE-WAY segment!
                # ONLY emit stop line & approaching lane arrows when the segment is ENTERING the junction (dot(seg_dir, in_d) > 0.45)!
                seg = seg_by_id.get(leg.get("segId"))
                is_one_way = bool(seg and seg.get("oneWay"))
                emit_approach = True
                if is_one_way and len(seg["pts"]) >= 2:
                    sp0 = _t2b(seg["pts"][0])
                    sp1 = _t2b(seg["pts"][-1])
                    d0 = math.hypot(sp0.x - mjx, sp0.y - mjy)
                    d1 = math.hypot(sp1.x - mjx, sp1.y - mjy)
                    if d1 <= d0:
                        # Segment ends at junction -> use final span tangent
                        sd = _t2b(seg["pts"][-1]) - _t2b(seg["pts"][-2])
                    else:
                        # Segment starts at junction -> use initial span tangent
                        sd = _t2b(seg["pts"][1]) - _t2b(seg["pts"][0])
                    sd.z = 0.0
                    if sd.length > 1e-4:
                        sd.normalize()
                        if sd.dot(in_d) <= 0.45:
                            emit_approach = False

                if not emit_approach:
                    continue

                if is_one_way:
                    # One-way ENTERING leg: stop line spans full carriageway & arrows spread across all approaching lanes
                    sl_c = c_cross + out_d * 2.0
                    if not _in_any_box(sl_c.x, sl_c.y, merged_boxes, 1.0):
                        f = _add_quad(
                            bm_wht, uv_wht,
                            sl_c - r_d * (lw * 0.90) - out_d * 0.18,
                            sl_c + r_d * (lw * 0.90) - out_d * 0.18,
                            sl_c + r_d * (lw * 0.90) + out_d * 0.18,
                            sl_c - r_d * (lw * 0.90) + out_d * 0.18,
                        )
                        if f:
                            f.normal_update()
                            if f.normal.z < 0: f.normal_flip()
                    n_lanes = max(1, min(4, int(seg.get("lanes", 2))))
                    lane_span = lw * 1.76
                    arrow_lats = [
                        -lane_span * 0.5 + (li + 0.5) * (lane_span / n_lanes)
                        for li in range(n_lanes)
                    ]
                else:
                    # Two-way HK LHT: r_d = (out_d.y, -out_d.x) is LEFT of in_d (-out_d)!
                    sl_c = c_cross + out_d * 2.0 + r_d * (lw * 0.5)
                    if not _in_any_box(sl_c.x, sl_c.y, merged_boxes, 1.0):
                        f = _add_quad(
                            bm_wht, uv_wht,
                            sl_c - r_d * (lw * 0.44) - out_d * 0.18,
                            sl_c + r_d * (lw * 0.44) - out_d * 0.18,
                            sl_c + r_d * (lw * 0.44) + out_d * 0.18,
                            sl_c - r_d * (lw * 0.44) + out_d * 0.18,
                        )
                        if f:
                            f.normal_update()
                            if f.normal.z < 0: f.normal_flip()
                    arrow_lats = (lw * 0.28, lw * 0.72) if leg["width"] >= 9.5 else (lw * 0.5,)

                for alat in arrow_lats:
                    ac = c_cross + out_d * 9.8 + r_d * alat
                    if not _in_any_box(ac.x, ac.y, merged_boxes, 1.5):
                        _add_hk_lane_arrow(bm_wht, uv_wht, ac, in_d, r_d, jz + 0.004)

    # 9. Iconic suspension & stay cables + Tsing Ma lower railway deck truss (B040/B042/B060)
    _add_landmark_bridge_cables(chunk_id, net, bm_cable, uv_cable, bm_via, uv_via)

    # 10. HK Tramway double-tracks along Des Voeux Rd Central in dedicated Tram_Tracks mesh + catenary portals (B030/B061)
    if chunk_id == "sheung_wan":
        tram_poles_acc = 20.0
        placed_catenary: list[tuple[float, float]] = []
        for tpts in net.get("tramLines", []):
            pts_b = [_t2b(p) for p in tpts]
            if len(pts_b) < 2:
                continue
            for ro in (-1.2, -0.14, 0.14, 1.2):
                _sweep_ribbon(bm_tram, uv_tram, pts_b, 0.06, z_off=0.055, x_off=ro)
            for i in range(len(pts_b) - 1):
                a, b = pts_b[i], pts_b[i + 1]
                ln = (b - a).length
                if ln < 0.5:
                    continue
                td = b - a; td.z = 0.0
                if td.length < 1e-4:
                    continue
                td.normalize()
                rd = Vector((td.y, -td.x, 0.0))
                tram_poles_acc += ln
                if tram_poles_acc >= 46.0:
                    mid = (a + b) * 0.5
                    if not _near_junction(mid.x, mid.y, all_juncs_xy, 7.0) and all(
                        (mid.x - px) ** 2 + (mid.y - py) ** 2 >= 36.0 ** 2 for px, py in placed_catenary
                    ):
                        _add_catenary_portal(bm_lpole, uv_lpole, mid, rd, span_hw=4.8, height=6.1)
                        placed_catenary.append((mid.x, mid.y))
                        tram_poles_acc = 0.0

    # 10b. TST Waterfront Promenade seawall railing along southern Salisbury Rd edge (B020)
    if chunk_id == "tst":
        sw_ll = [
            (22.2929, 114.1672), (22.2932, 114.1718), (22.2942, 114.1745),
            (22.2966, 114.1792), (22.2989, 114.1820),
        ]
        sw_pts = [Vector((*wgs84_to_blender(la, lo, 0.0)[:2], 4.48)) for la, lo in sw_ll]
        _sweep_solid_strip(bm_bar, uv_bar, sw_pts, 0.05, 0.96, 1.04, x_off=0.0)
        _sweep_solid_strip(bm_bar, uv_bar, sw_pts, 0.035, 0.56, 0.62, x_off=0.0)
        for i in range(len(sw_pts) - 1):
            a, b = sw_pts[i], sw_pts[i + 1]
            ln = (b - a).length
            td = (b - a); td.z = 0.0
            if td.length < 1e-4:
                continue
            td.normalize()
            n_posts = max(1, int(ln / 4.0))
            for k in range(n_posts + 1):
                pp = a.lerp(b, k / n_posts)
                _sweep_solid_strip(bm_bar, uv_bar, [pp - td * 0.04, pp + td * 0.04], 0.04, 0.0, 1.04, x_off=0.0)

    # Unified lofted ramp-to-mainline decks (if any unified pair belongs to this non-hero chunk)
    chunk_seg_ids = {s["id"] for s in segs}
    gore.emit_unified_junction_lofts(
        chunk_seg_ids,
        bm_exp, uv_exp,
        bm_via, uv_via,
        bm_kerb, uv_kerb,
        bm_bar, uv_bar,
        bm_wht, uv_wht,
        piers_out=piers_out,
        carver=carver,
        add_pier_fn=_add_pier,
        sweep_jersey_fn=_sweep_jersey_barrier,
        sweep_strip_fn=_sweep_solid_strip,
        l1_grid=global_l1_grid,
        hits_l1_fn=_hits_other_l1,
    )

    # Blended widening gore deck wedges, solid concrete slabs, white V-borders & V-chevrons (non-hero segments)
    gore.emit_gore_wedges(chunk_seg_ids, bm_exp, uv_exp, bm_urb, uv_urb, bm_via, uv_via, bm_wht, uv_wht)

    # Save pier locations for exact COL_BARRIER physics boxes
    with open(os.path.join(OSM_DIR, f"piers_{chunk_id}.json"), "w") as pf:
        json.dump(piers_out, pf)

    created = [
        _build_mesh_obj(f"Roads_Urban_{chunk_id}", bm_urb, mats["asphalt_urban"], col, force_up_tri=True, weld_dist=0.03),
        _build_mesh_obj(f"Roads_Expressway_{chunk_id}", bm_exp, mats["asphalt_expressway"], col, force_up_tri=True, weld_dist=0.03),
        _build_mesh_obj(f"Markings_White_{chunk_id}", bm_wht, mats["marking_white"], col, force_up_tri=True),
        _build_mesh_obj(f"Markings_Yellow_{chunk_id}", bm_yel, mats["marking_yellow"], col, force_up_tri=True),
        _build_mesh_obj(f"Viaduct_Concrete_{chunk_id}", bm_via, mats["concrete_viaduct"], col),
        _build_mesh_obj(f"Barriers_Steel_{chunk_id}", bm_bar, mats["barrier_steel"], col),
        _build_mesh_obj(f"Kerbs_Granite_{chunk_id}", bm_kerb, mats["kerb_granite"], col),
        _build_mesh_obj(f"Sidewalks_HK_{chunk_id}", bm_sw, mats["sidewalk_hk"], col),
        _build_mesh_obj(f"Median_Hedge_{chunk_id}", bm_hdg, mats["median_hedge"], col),
        _build_mesh_obj(f"Tunnel_Walls_{chunk_id}", bm_tun, mats["tunnel_wall"], col),
        _build_mesh_obj(f"Tunnel_Dado_{chunk_id}", bm_dado, mats["tunnel_dado"], col),
        _build_mesh_obj(f"Tunnel_Lights_{chunk_id}", bm_tlt, mats["tunnel_light"], col),
        _build_mesh_obj(f"Bridge_Cables_{chunk_id}", bm_cable, mats["landmark_bridge_cable"], col),
        _build_mesh_obj(f"Tram_Tracks_{chunk_id}", bm_tram, mats["tram_track"], col),
        _build_mesh_obj(f"Streetlamps_Pole_{chunk_id}", bm_lpole, mats["streetlamp_pole"], col),
        _build_mesh_obj(f"Streetlamps_Glow_{chunk_id}", bm_lglow, mats["streetlamp_glow"], col),
    ]
    created = [o for o in created if o is not None]

    bpy.ops.object.select_all(action="DESELECT")
    for o in created:
        o.select_set(True)
    export_glb(out_path, use_selection=True, draco=True, draco_level=6, image_format="JPEG")
    mb = os.path.getsize(out_path) / (1024 * 1024)
    print(f"[ROADS] {chunk_id}: segs={len(segs)} boxes={len(own_boxes)} xwalks={len(placed_crosswalks)} piers={len(piers_out)} meshes={len(created)} size={mb:.2f}MB", flush=True)
    return {"chunk": chunk_id, "segs": len(segs), "boxes": len(own_boxes), "piers": len(piers_out), "sizeMB": round(mb, 2)}


if __name__ == "__main__":
    argv = sys.argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    target_chunks = args if args else CHUNK_IDS
    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)
    global_l1_grid = _build_global_l1_grid(net)
    global_elev_grid = _build_global_elev_grid(net)
    carver = TerrainCarver(net)
    gore = GoreAnalyzer(net)
    for cid in target_chunks:
        build_chunk_roads(cid, net, global_l1_grid, global_elev_grid, carver=carver, gore=gore, skip_hero=True)
