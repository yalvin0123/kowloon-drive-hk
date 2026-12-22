"""Build ONE unified hero model for the Mei Foo / Route 5 Exits 9 & 9A / Butterfly Valley Interchange.

Outputs:
  public/assets/chunks/mei_foo_interchange_hero.glb  (<= 8 batched meshes, Draco lvl 6)
  public/assets/chunks/colliders_mei_foo_hero.glb    (COL_ASPHALT + COL_BARRIER, Draco lvl 6)
  assets/osm/piers_mei_foo_hero.json
"""
from __future__ import annotations

import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import PUBLIC_GLOBAL, PUBLIC_CHUNKS, OSM_DIR
from lib.projection import setup_metric_scene, export_glb
from lib.materials import get_shared_materials
from lib.terrain_field import TerrainCarver
from lib.mei_foo_hero import is_mei_foo_hero_segment, HERO_BBOX
from lib.gore_zones import GoreAnalyzer, get_unified_loft_seg_ids

import build_chunk_roads as bcr
import build_chunk_colliders as bcc


def _t2b(p: list[float]) -> Vector:
    return Vector((p[0], -p[2], p[1]))


def build_mei_foo_hero(net: dict | None = None) -> dict:
    if net is None:
        with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
            net = json.load(f)

    hero_segs = [s for s in net["segments"] if is_mei_foo_hero_segment(s)]
    hero_ids = {s["id"] for s in hero_segs}
    print(f"[HERO] Unified Mei Foo interchange segments: {len(hero_segs)} in bbox {HERO_BBOX}", flush=True)
    if not hero_segs:
        raise RuntimeError("No Mei Foo hero segments matched HERO_BBOX!")

    global_l1_grid = bcr._build_global_l1_grid(net)
    global_elev_grid = bcr._build_global_elev_grid(net)
    carver = TerrainCarver(net)
    gore = GoreAnalyzer(net)

    # Index non-hero endpoints for exact boundary expansion-joint collars
    ext_ep_grid: dict[tuple[int, int], list[tuple[int, float, float, float, float]]] = {}
    for s in net["segments"]:
        if s["id"] in hero_ids:
            continue
        for ep in (s["pts"][0], s["pts"][-1]):
            ex, ey, ez = ep[0], -ep[2], ep[1]
            ext_ep_grid.setdefault((int(math.floor(ex / 4.0)), int(math.floor(ey / 4.0))), []).append(
                (s["id"], ex, ey, ez, float(s["width"]) * 0.5)
            )

    def _is_boundary_collar(pt: Vector) -> bool:
        gx, gy = int(math.floor(pt.x / 4.0)), int(math.floor(pt.y / 4.0))
        for dx_c in (-1, 0, 1):
            for dy_c in (-1, 0, 1):
                for _oid, ex, ey, ez, _ehw in ext_ep_grid.get((gx + dx_c, gy + dy_c), ()):
                    if math.hypot(pt.x - ex, pt.y - ey) <= 1.8 and abs(pt.z - ez) <= 0.6:
                        return True
        return False

    # Tunnel portal list so piers never encroach
    tunnel_portals = []
    tun_ep_grid: dict[tuple[int, int], list[tuple[int, float, float]]] = {}
    for ts in net["segments"]:
        if ts.get("tunnel"):
            for ep in (ts["pts"][0], ts["pts"][-1]):
                ex, ey = ep[0], -ep[2]
                tunnel_portals.append((ex, ey))
                tun_ep_grid.setdefault((int(math.floor(ex / 2.0)), int(math.floor(ey / 2.0))), []).append((ts["id"], ex, ey))

    def _is_true_portal(pt: Vector, self_id: int) -> bool:
        gx, gy = int(math.floor(pt.x / 2.0)), int(math.floor(pt.y / 2.0))
        for dx_c in (-1, 0, 1):
            for dy_c in (-1, 0, 1):
                for oid, ex, ey in tun_ep_grid.get((gx + dx_c, gy + dy_c), ()):
                    if oid != self_id and math.hypot(pt.x - ex, pt.y - ey) <= 1.5:
                        return False
        return True

    true_portal_pts = []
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

    # Merge/diverge tip index for clean gore openings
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
    merge_tips = list(ramp_tips)
    for ts in net["segments"]:
        if ts.get("tunnel") or (ts["layer"] < 2 and not ts.get("bridge")):
            continue
        for ep_i in (0, -1):
            eb = _t2b(ts["pts"][ep_i])
            ek = (int(round(eb.x / 1.5)), int(round(eb.y / 1.5)), int(round(eb.z / 2.2)))
            if elev_ep_counts.get(ek, 0) >= 3:
                merge_tips.append((eb.x, eb.y, eb.z))
    merge_grid: dict[tuple[int, int], list[tuple[float, float, float]]] = {}
    for mx, my, mz in merge_tips:
        merge_grid.setdefault((int(math.floor(mx / 16.0)), int(math.floor(my / 16.0))), []).append((mx, my, mz))

    def _near_merge_tip(x: float, y: float, z: float, rad: float = 2.2) -> bool:
        r2 = rad * rad
        gx, gy = int(math.floor(x / 16.0)), int(math.floor(y / 16.0))
        for dx_c in (-1, 0, 1):
            for dy_c in (-1, 0, 1):
                for mx, my, mz in merge_grid.get((gx + dx_c, gy + dy_c), ()):
                    if abs(z - mz) < 2.2 and (x - mx) ** 2 + (y - my) ** 2 < r2:
                        return True
        return False

    # Pier lower-road clearance grid across ALL segments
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

    # Global endpoint tangent map across ALL segments (flush internal + external boundary collars!)
    _ep_tangents: dict[tuple[int, int, int, bool], list[Vector]] = {}
    for _ns in net["segments"]:
        _npts = _ns["pts"]
        if len(_npts) < 2:
            continue
        _ef = bool(_ns["layer"] >= 2 or _ns.get("bridge"))
        _p0, _p1 = _t2b(_npts[0]), _t2b(_npts[1])
        _t0 = _p1 - _p0; _t0.z = 0.0
        if _t0.length > 1e-4:
            _t0.normalize()
            _ep_tangents.setdefault((int(round(_p0.x * 10)), int(round(_p0.y * 10)), int(round(_p0.z * 10)), _ef), []).append(_t0)
        _q0, _q1 = _t2b(_npts[-2]), _t2b(_npts[-1])
        _t1 = _q1 - _q0; _t1.z = 0.0
        if _t1.length > 1e-4:
            _t1.normalize()
            _ep_tangents.setdefault((int(round(_q1.x * 10)), int(round(_q1.y * 10)), int(round(_q1.z * 10)), _ef), []).append(_t1)

    node_tangent_map: dict[tuple[int, int, int, bool], Vector] = {}
    for _k, _tlist in _ep_tangents.items():
        if len(_tlist) == 2 and _tlist[0].dot(_tlist[1]) > 0.72:
            _avg = _tlist[0] + _tlist[1]
            if _avg.length > 1e-4:
                node_tangent_map[_k] = _avg.normalized()

    # All junctions near hero bbox for at-grade ramp/trunk clipping
    all_juncs_xy = [
        (j["x"], -j["z"], max(5.5, j["radius"]))
        for j in net["junctions"]
        if HERO_BBOX[0] - 40 <= j["x"] <= HERO_BBOX[1] + 40 and HERO_BBOX[2] - 40 <= -j["z"] <= HERO_BBOX[3] + 40
    ]

    # ---------- 1. VISUAL HERO SCENE ----------
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    mats = get_shared_materials()

    def new_bm():
        bm = bmesh.new()
        uv = bm.loops.layers.uv.new("UVMap")
        return bm, uv

    bm_urb, uv_urb = new_bm()
    bm_exp, uv_exp = new_bm()
    bm_wht, uv_wht = new_bm()
    bm_via, uv_via = new_bm()
    bm_bar, uv_bar = new_bm()
    bm_kerb, uv_kerb = new_bm()
    bm_lpole, uv_lpole = new_bm()
    bm_lglow, uv_lglow = new_bm()

    # ---------- 2. MATCHING COLLIDER BMESHES ----------
    bm_casph = bmesh.new()
    bm_cbarr = bmesh.new()

    kind_z_bias = {
        "service": 0.000, "local": 0.000, "tertiary": 0.002, "secondary": 0.002,
        "arterial": 0.004, "busway": 0.005, "ramp": 0.006, "trunk": 0.010, "expressway": 0.012,
    }

    placed_lamps: list[tuple[float, float]] = []
    piers_out: list[dict] = []
    collar_count = 0

    def _span_meta(pa: Vector, pb: Vector):
        t = pb - pa; t.z = 0.0
        ln = t.length
        if ln < 1e-4:
            return None
        tx, ty = t.x / ln, t.y / ln
        return (tx, ty), Vector((ty, -tx, 0.0)), ln

    def _lamp_ok(x: float, y: float, z: float, sid: int, min_sep: float = 26.0) -> bool:
        if bcr._near_junction(x, y, all_juncs_xy, 7.5):
            return False
        if _near_true_portal(x, y, z, 12.0):
            return False
        if 6.0 <= z < 9.5:
            return False
        if bcr._hits_other_l1(x, y, sid if z < 6.0 else -1, global_l1_grid, pad=2.0):
            return False
        if bcr._hits_other_elev(x, y, z, sid if z >= 9.5 else -1, global_elev_grid, pad=2.0, dz_tol=4.5):
            return False
        if z < 6.0 and bcr._hits_under_elev(x, y, z, global_elev_grid, pad=2.0, min_above=2.0):
            return False
        for lx, ly in placed_lamps:
            if (x - lx) ** 2 + (y - ly) ** 2 < min_sep * min_sep:
                return False
        return True

    unified_ids = get_unified_loft_seg_ids()
    for s in hero_segs:
        if s["id"] in unified_ids:
            continue
        pts_b = gore.snap_segment_points(s)
        if len(pts_b) < 2:
            continue
        sid = s["id"]
        hw = float(s["width"]) * 0.5
        hw_s = s["startWidth"] * 0.5 if "startWidth" in s else None
        hw_e = s["endWidth"] * 0.5 if "endWidth" in s else None
        kind = s["kind"]
        layer = int(s["layer"])
        is_elev_seg = bool(layer >= 2 or s.get("bridge"))
        z_bias = kind_z_bias.get(kind, 0.008)

        _ts = gore.get_node_tangent(pts_b[0], is_elev_seg)
        _te = gore.get_node_tangent(pts_b[-1], is_elev_seg)

        # Asphalt deck + collider ribbon
        if layer >= 3 or kind in ("expressway", "trunk"):
            bcr._sweep_ribbon(
                bm_exp, uv_exp, pts_b, hw, z_off=z_bias, u_scale=0.36, v_scale=0.22,
                hw_start=hw_s, hw_end=hw_e, t_start=_ts, t_end=_te, extend_ends=0.06,
            )
        else:
            bcr._sweep_ribbon(
                bm_urb, uv_urb, pts_b, hw, z_off=z_bias, u_scale=0.36, v_scale=0.22,
                hw_start=hw_s, hw_end=hw_e, t_start=_ts, t_end=_te, extend_ends=0.06,
            )
        bcc._sweep_col_ribbon(
            bm_casph, pts_b, hw + 0.45, z_off=0.0,
            hw_start=(hw_s + 0.45 if hw_s is not None else None),
            hw_end=(hw_e + 0.45 if hw_e is not None else None),
        )

        # Boundary expansion-joint collar where hero connects to non-hero chunks
        for ep_i, nxt_i, t_ov in ((0, 1, _ts), (-1, -2, _te)):
            pe = pts_b[ep_i]
            if not _is_boundary_collar(pe):
                continue
            td = t_ov.copy() if t_ov is not None else (pts_b[ep_i] - pts_b[nxt_i])
            td.z = 0.0
            if td.length < 1e-4:
                continue
            td.normalize()
            rd = Vector((td.y, -td.x, 0.0))
            hw_end = (hw_s if ep_i == 0 else hw_e)
            hw_c = hw_end if hw_end is not None else hw
            # Flush dark steel expansion-joint strip across carriageway
            bcr._sweep_solid_strip(
                bm_bar, uv_bar,
                [pe - td * 0.11, pe + td * 0.11],
                hw_c, z_bias - 0.02, z_bias + 0.008, x_off=0.0,
            )
            collar_count += 1

        # Solid box-girder deck slab (down to 4.60m!)
        def _near_elev_merge(pt: Vector, _sid=sid) -> bool:
            return bcr._hits_other_elev(pt.x, pt.y, pt.z, _sid, global_elev_grid, pad=hw + 1.8)

        pts_sub_e = bcr._subdivide_polyline_adaptive(pts_b, _near_elev_merge, fine_step=3.5, coarse_step=14.0)
        hw_sub_e = bcr._calc_tapered_hw_list(pts_sub_e, hw, hw_s, hw_e)
        g_depth = 1.50 if (layer >= 3 or s.get("bridge")) else 1.25

        gird_keep = [(((pts_sub_e[i] + pts_sub_e[i + 1]) * 0.5).z >= 4.60) for i in range(len(pts_sub_e) - 1)]

        def _girder_side_clear(pt_e: Vector, _sgn: float) -> bool:
            return not bcr._hits_other_elev(pt_e.x, pt_e.y, pt_e.z, sid, global_elev_grid, pad=0.45, dz_tol=2.8)

        gi = 0
        while gi < len(gird_keep):
            if not gird_keep[gi]:
                gi += 1; continue
            gj = gi
            while gj < len(gird_keep) and gird_keep[gj]:
                gj += 1
            run = pts_sub_e[gi:gj + 1]
            run_hw = hw_sub_e[gi:gj + 1]
            run_len = sum((run[k + 1] - run[k]).length for k in range(len(run) - 1))
            if len(run) >= 2 and run_len >= 0.5:
                bcr._sweep_box_girder(
                    bm_via, uv_via, run, hw, depth=g_depth, taper_from_z=4.60, full_z=7.0,
                    edge_clear_fn=_girder_side_clear, hw_list=run_hw,
                )
            gi = gj

        # Continuous outer white edge-lines + Jersey parapets + galvanized top steel rails
        # Compute arc-length along pts_sub_e so fork/merge gore openings (0..35m) omit connecting-side barrier cleanly
        arc_sub = [0.0] * len(pts_sub_e)
        for _ai in range(1, len(pts_sub_e)):
            arc_sub[_ai] = arc_sub[_ai - 1] + math.hypot(
                pts_sub_e[_ai].x - pts_sub_e[_ai - 1].x,
                pts_sub_e[_ai].y - pts_sub_e[_ai - 1].y,
            )
        tot_sub = arc_sub[-1]
        for sgn in (-1.0, 1.0):
            edge_offs = [sgn * max(0.5, h_i - 0.16) for h_i in hw_sub_e]
            b_offs = [sgn * (h_i + 0.22) for h_i in hw_sub_e]
            bar_keep = []
            edge_keep = []
            for i in range(len(pts_sub_e) - 1):
                pa, pb = pts_sub_e[i], pts_sub_e[i + 1]
                meta = _span_meta(pa, pb)
                if meta is None:
                    bar_keep.append(False); edge_keep.append(False); continue
                sdir, r_dir, _ = meta
                mid = (pa + pb) * 0.5
                s_from_start = 0.5 * (arc_sub[i] + arc_sub[i + 1])
                s_from_end = tot_sub - s_from_start
                is_gore_open = gore.is_gore_open_side(sid, s_from_start, s_from_end, sgn)
                o_a, o_b = b_offs[i], b_offs[i + 1]
                o_m = 0.5 * (o_a + o_b)
                pa_bar = pa + r_dir * o_a
                mid_bar = mid + r_dir * o_m
                pb_bar = pb + r_dir * o_b
                ok_l1 = (mid.z >= 9.0) or (not bcr._hits_other_l1(mid_bar.x, mid_bar.y, sid, global_l1_grid, pad=1.8))
                hit_same_dir = gore.hits_elev_with_dir(
                    mid_bar.x, mid_bar.y, mid.z, sid, self_dir=sdir, pad=1.4, same_dir_only=True
                )
                hit_ov = (
                    hit_same_dir
                    or bcr._hits_other_elev(pa_bar.x, pa_bar.y, pa.z, sid, global_elev_grid, pad=0.35)
                    or bcr._hits_other_elev(mid_bar.x, mid_bar.y, mid.z, sid, global_elev_grid, pad=0.35)
                    or bcr._hits_other_elev(pb_bar.x, pb_bar.y, pb.z, sid, global_elev_grid, pad=0.35)
                )
                # Shared central median barrier ONLY between OPPOSING dual carriageways (dot < -0.50), NEVER same-dir ramps!
                if hit_ov and not hit_same_dir:
                    hit_strict = gore.hits_elev_with_dir(mid_bar.x, mid_bar.y, mid.z, sid, self_dir=sdir, pad=-0.15, opposing_only=True)
                    hit_opp_lower = gore.hits_elev_with_dir(mid_bar.x, mid_bar.y, mid.z, sid, self_dir=sdir, pad=0.90, opposing_only=True, lower_id_only=True)
                    if not hit_strict and not hit_opp_lower:
                        hit_ov = False
                ok_bar = (
                    (not is_gore_open)
                    and (mid.z >= 4.55 or (layer == 1 and kind in ("expressway", "trunk", "ramp")))
                    and ok_l1
                    and not hit_ov
                    and not _near_merge_tip(mid_bar.x, mid_bar.y, mid.z, 2.2)
                    and not _near_true_portal(mid_bar.x, mid_bar.y, mid.z, 12.0)
                )
                bar_keep.append(ok_bar)
                edge_keep.append((not is_gore_open) and (ok_bar or (not hit_ov)))

            # Crisp white outer edge lines (batched into Hero_Markings_White)
            ei = 0
            while ei < len(edge_keep):
                if not edge_keep[ei]:
                    ei += 1; continue
                ej = ei
                while ej < len(edge_keep) and edge_keep[ej]:
                    ej += 1
                if ej - ei >= 1:
                    run = pts_sub_e[ei:ej + 1]
                    run_eo = edge_offs[ei:ej + 1]
                    # Sweep edge stripe with per-vertex lateral offset
                    prev_l = prev_r = None
                    for k in range(len(run)):
                        p = run[k]
                        tv = run[min(k + 1, len(run) - 1)] - run[max(k - 1, 0)]
                        tv.z = 0.0
                        if tv.length < 1e-4:
                            continue
                        tv.normalize()
                        rv = Vector((tv.y, -tv.x, 0.0))
                        ec = Vector((p.x, p.y, p.z + z_bias + 0.022)) + rv * run_eo[k]
                        pl = ec - rv * 0.075
                        pr = ec + rv * 0.075
                        if prev_l is not None:
                            f = bcr._add_quad(bm_wht, uv_wht, prev_l, prev_r, pr, pl)
                            if f:
                                f.normal_update()
                                if f.normal.z < 0:
                                    f.normal_flip()
                        prev_l, prev_r = pl, pr
                ei = ej

            # Solid Jersey parapet + galvanized top steel rail + matching COL_BARRIER
            bi = 0
            while bi < len(bar_keep):
                if not bar_keep[bi]:
                    bi += 1; continue
                bj = bi
                while bj < len(bar_keep) and bar_keep[bj]:
                    bj += 1
                run = pts_sub_e[bi:bj + 1]
                run_offs = b_offs[bi:bj + 1]
                run_len = sum((run[k + 1] - run[k]).length for k in range(len(run) - 1))
                if len(run) >= 2 and run_len >= 1.5:
                    z1_r = [bcr._parapet_top_h(p.z) for p in run]
                    cap_s = (bi > 0) or (_ts is None)
                    cap_e = (bj < len(bar_keep)) or (_te is None)
                    bcr._sweep_jersey_barrier(
                        bm_kerb, uv_kerb, run, 0.0, 1.02, x_offs=run_offs, taper_caps=True,
                        cap_start=cap_s, cap_end=cap_e, z1_list=z1_r,
                        t_start=(_ts if bi == 0 else None), t_end=(_te if bj == len(bar_keep) else None),
                    )
                    if max(z1_r) >= 0.55:
                        bcr._sweep_solid_strip(
                            bm_bar, uv_bar, run, 0.045, 1.02, 1.10, x_offs=run_offs,
                            z0_list=z1_r, z1_list=[h + 0.08 for h in z1_r],
                            t_start=(_ts if bi == 0 else None), t_end=(_te if bj == len(bar_keep) else None),
                        )
                    # Matching solid 0.56m thick collision wall
                    mean_off = sum(run_offs) / len(run_offs)
                    bcc._sweep_solid_wall(bm_cbarr, run, mean_off, height=1.8, half_thick=0.28)
                bi = bj

        # Dashed LHT lane dividers
        if s["lanes"] >= 2:
            lw = s["width"] / s["lanes"]
            for li in range(1, s["lanes"]):
                lx = -hw + li * lw
                if not s["oneWay"] and li == s["lanes"] // 2 and not s.get("hasMedian"):
                    bcr._sweep_ribbon(bm_wht, uv_wht, pts_b, 0.08, z_off=z_bias + 0.022, x_off=lx - 0.14)
                    bcr._sweep_ribbon(bm_wht, uv_wht, pts_b, 0.08, z_off=z_bias + 0.022, x_off=lx + 0.14)
                else:
                    bcr._add_dashed_line(bm_wht, uv_wht, pts_b, z_bias + 0.022, lx, [])

        # Central median Jersey barrier on divided mainlines
        if (not s["oneWay"] and (layer >= 2 or kind in ("expressway", "trunk"))) or s.get("hasMedian"):
            med_keep = [((pts_sub_e[i] + pts_sub_e[i + 1]) * 0.5).z >= 4.50 for i in range(len(pts_sub_e) - 1)]
            bcr._emit_kept_runs(
                pts_sub_e, med_keep, 3.0,
                lambda run: (
                    bcr._sweep_jersey_barrier(bm_kerb, uv_kerb, run, 0.0, 0.95, x_off=0.0, taper_caps=True),
                    bcc._sweep_solid_wall(bm_cbarr, run, 0.0, height=1.5, half_thick=0.25),
                ),
            )

        # Painted white gore chevrons at BOTH diverging exit noses & converging merge noses
        if kind == "ramp" and len(pts_b) >= 2:
            if pts_b[0].z >= 4.2:
                bcr._add_gore_chevrons(bm_wht, uv_wht, pts_b[0], pts_b[1], z_bias + 0.026, reverse=False)
            if pts_b[-1].z >= 4.2 and (pts_b[-1] - pts_b[-2]).length > 3.5:
                bcr._add_gore_chevrons(bm_wht, uv_wht, pts_b[-2], pts_b[-1], z_bias + 0.026, reverse=True)

        # Deeply grounded hammerhead bridge piers (z >= 6.0m)
        pier_step = 38.0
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
                        and not bcr._hits_other_l1(pt.x, pt.y, -1, global_l1_grid, pad=4.0)
                        and not bcr._hits_lower_elev(pt.x, pt.y, pt.z, sid, global_elev_grid, pad=3.2, min_below=1.5)
                        and not _pier_hits_any_lower_road(pt.x, pt.y, pt.z - 1.5)
                    ):
                        rad = 0.95 if layer >= 3 else 0.78
                        if bcr._hits_other_elev(pt.x, pt.y, pt.z - 1.5, sid, global_elev_grid, pad=0.8, dz_tol=2.5):
                            continue
                        side_hit = any(
                            bcr._hits_other_elev(pt.x + sgn * rd.x * hw, pt.y + sgn * rd.y * hw, pt.z - 1.5, sid, global_elev_grid, pad=0.8, dz_tol=2.5)
                            for sgn in (-1.0, 1.0)
                        )
                        cap_hw = min(hw, 2.2) if side_hit else hw
                        gz = carver.terrain_ground_z(pt.x, pt.y)
                        pier_z_bot = min(-2.0, gz - 1.5) if gz <= 4.5 else min(pt.z - 2.0, gz - 1.5)
                        pier_z_top = pt.z - g_depth
                        if pier_z_top - pier_z_bot >= 1.5:
                            bcr._add_pier(bm_via, uv_via, pt.x, pt.y, pier_z_bot, pier_z_top, radius=rad, deck_right=rd, deck_hw=cap_hw)
                            ring_p = [[pt.x - rad, pt.y - rad], [pt.x + rad, pt.y - rad], [pt.x + rad, pt.y + rad], [pt.x - rad, pt.y + rad]]
                            bcc._add_closed_prism(bm_cbarr, ring_p, pier_z_bot, pier_z_top)
                            piers_out.append({
                                "x": round(pt.x, 2), "y": round(pt.y, 2),
                                "z0": round(pier_z_bot, 2), "z1": round(pier_z_top, 2), "r": rad,
                            })

        # Cut-and-fill retaining walls where hero ramps skirt Lai King hillside
        for sgn in (-1.0, 1.0):
            w_off = sgn * (hw + 1.40)
            for i in range(len(pts_sub_e) - 1):
                pa, pb = pts_sub_e[i], pts_sub_e[i + 1]
                meta = _span_meta(pa, pb)
                if meta is None:
                    continue
                _, r_dir, ln = meta
                if ln < 0.5:
                    continue
                mid = (pa + pb) * 0.5
                mside = mid + r_dir * w_off
                wh = carver.needs_cut_wall(mside.x, mside.y, mid.z)
                if wh > 0.0 and not bcr._hits_other_l1(mside.x, mside.y, sid, global_l1_grid, pad=1.2):
                    bcr._sweep_solid_strip(bm_via, uv_via, [pa, pb], 0.275, -0.5, wh, x_off=w_off)
                    bcr._sweep_solid_strip(bm_kerb, uv_kerb, [pa, pb], 0.34, wh, wh + 0.24, x_off=w_off)
                    bcc._sweep_solid_wall(bm_cbarr, [pa, pb], w_off, height=wh + 0.25, half_thick=0.30)

        # Curved-arm HK galvanized streetlamps along mainlines & viaducts
        if kind in ("expressway", "trunk") or s.get("bridge"):
            lamp_spacing = 46.0
            acc_l = lamp_spacing * 0.5
            side_idx = sid % 2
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
                pos_s = 0.0
                while pos_s < ln:
                    need = lamp_spacing - acc_l
                    if pos_s + need > ln:
                        acc_l += ln - pos_s
                        break
                    pos_s += need
                    acc_l = 0.0
                    c_pt = a.lerp(b, pos_s / ln)
                    sgn = -1.0 if (side_idx % 2 == 0) else 1.0
                    side_idx += 1
                    base = c_pt + rd * (sgn * (hw + 0.45))
                    base.z = c_pt.z + 1.02
                    if _lamp_ok(base.x, base.y, c_pt.z, sid, min_sep=26.0):
                        bcr._add_streetlamp(bm_lpole, uv_lpole, bm_lglow, uv_lglow, base, -rd * sgn, height=9.2, arm_len=1.85)
                        placed_lamps.append((base.x, base.y))

    # Unified lofted ramp-to-mainline junction decks (ONE continuous mesh, zero interior wall/overlap!)
    lofted_n = gore.emit_unified_junction_lofts(
        hero_ids,
        bm_exp, uv_exp,
        bm_via, uv_via,
        bm_kerb, uv_kerb,
        bm_bar, uv_bar,
        bm_wht, uv_wht,
        bm_casph=bm_casph,
        bm_cbarr=bm_cbarr,
        piers_out=piers_out,
        carver=carver,
        add_pier_fn=bcr._add_pier,
        sweep_jersey_fn=bcr._sweep_jersey_barrier,
        sweep_strip_fn=bcr._sweep_solid_strip,
        sweep_col_wall_fn=bcc._sweep_solid_wall,
        add_col_prism_fn=bcc._add_closed_prism,
        l1_grid=global_l1_grid,
        hits_l1_fn=bcr._hits_other_l1,
    )
    print(f"[HERO] Unified junction lofts emitted: {lofted_n}", flush=True)

    # Blended widening gore deck wedges, solid concrete slabs, white V-borders, V-chevrons & COL_ASPHALT
    gore_wedges = gore.emit_gore_wedges(
        hero_ids, bm_exp, uv_exp, bm_urb, uv_urb, bm_via, uv_via, bm_wht, uv_wht, bm_casph=bm_casph
    )
    print(f"[HERO] Blended gore wedges emitted: {gore_wedges}", flush=True)

    # Save hero piers JSON
    with open(os.path.join(OSM_DIR, "piers_mei_foo_hero.json"), "w", encoding="utf-8") as pf:
        json.dump(piers_out, pf)

    # Export VISUAL hero GLB (strictly <= 8 draw calls!)
    created_vis = [
        bcr._build_mesh_obj("Hero_Roads_Expressway_mei_foo", bm_exp, mats["asphalt_expressway"], col, force_up_tri=True, weld_dist=0.03),
        bcr._build_mesh_obj("Hero_Roads_Urban_mei_foo", bm_urb, mats["asphalt_urban"], col, force_up_tri=True, weld_dist=0.03),
        bcr._build_mesh_obj("Hero_Markings_White_mei_foo", bm_wht, mats["marking_white"], col, force_up_tri=True),
        bcr._build_mesh_obj("Hero_Viaduct_Concrete_mei_foo", bm_via, mats["concrete_viaduct"], col),
        bcr._build_mesh_obj("Hero_Barriers_Steel_mei_foo", bm_bar, mats["barrier_steel"], col),
        bcr._build_mesh_obj("Hero_Kerbs_Granite_mei_foo", bm_kerb, mats["kerb_granite"], col),
        bcr._build_mesh_obj("Hero_Streetlamps_Pole_mei_foo", bm_lpole, mats["streetlamp_pole"], col),
        bcr._build_mesh_obj("Hero_Streetlamps_Glow_mei_foo", bm_lglow, mats["streetlamp_glow"], col),
    ]
    created_vis = [o for o in created_vis if o is not None]

    vis_path = os.path.join(PUBLIC_CHUNKS, "mei_foo_interchange_hero.glb")
    bpy.ops.object.select_all(action="DESELECT")
    for o in created_vis:
        o.select_set(True)
    export_glb(vis_path, use_selection=True, draco=True, draco_level=6, image_format="JPEG")
    vis_mb = os.path.getsize(vis_path) / (1024 * 1024)

    # Export MATCHING collider GLB (export_materials="NONE")
    setup_metric_scene(clear_objects=True)
    ccol = bpy.context.scene.collection
    created_col = []
    for name, bm in (("COL_ASPHALT", bm_casph), ("COL_BARRIER", bm_cbarr)):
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
            ccol.objects.link(o)
            created_col.append(o)
        bm.free()

    col_path = os.path.join(PUBLIC_CHUNKS, "colliders_mei_foo_hero.glb")
    bpy.ops.object.select_all(action="DESELECT")
    for o in created_col:
        o.select_set(True)
    export_glb(col_path, use_selection=True, draco=True, export_materials="NONE", draco_level=6)
    col_mb = os.path.getsize(col_path) / (1024 * 1024)

    print(
        f"[HERO] EXPORTED mei_foo_interchange_hero.glb ({vis_mb:.2f}MB, {len(created_vis)} dc) "
        f"+ colliders_mei_foo_hero.glb ({col_mb:.2f}MB) | segs={len(hero_segs)} piers={len(piers_out)} collars={collar_count}",
        flush=True,
    )
    return {
        "segs": len(hero_segs),
        "piers": len(piers_out),
        "collars": collar_count,
        "drawCalls": len(created_vis),
        "visualMB": round(vis_mb, 2),
        "colliderMB": round(col_mb, 2),
    }


if __name__ == "__main__":
    build_mei_foo_hero()
