"""Smooth Lai Chi Kok & Mei Foo L2/L3 ramp vertical profiles in road_network.json.

Uses monotonic cubic Hermite (PCHIP) interpolation via GoreAnalyzer so:
  - visual roads, Rapier physics colliders, AI traffic & HUD tracker match 1:1
  - slope <= 8.0% everywhere on affected ramps
  - zero hump/dip overshoot kinks
  - zero vertical step drops > 0.05m across connected nodes
"""
from __future__ import annotations

import json
import math
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import PUBLIC_GLOBAL
from lib.gore_zones import (
    GoreAnalyzer,
    _fit_monotonic_hermite_tangents,
    _pchip_eval,
    _polyline_arc_lengths,
    _project_onto_polyline_xy,
    _t2b,
)

TARGET_CHUNKS = {"lai_chi_kok", "mei_foo"}


def _apply_chain_pchip(seg_by_id: dict[int, dict], seg_ids: list[int], z_start: float, z_end: float, flat_start: bool, flat_end: bool, max_grade: float = 0.075) -> int:
    """Smooths a chain of connected same-direction segments monotonically from z_start -> z_end."""
    pts_chain = []
    ranges = []
    for idx, sid in enumerate(seg_ids):
        s = seg_by_id[sid]
        sp = [_t2b(p) for p in s["pts"]]
        start_i = len(pts_chain)
        if idx == 0:
            pts_chain.extend(sp)
        else:
            pts_chain.extend(sp[1:])
        ranges.append((sid, start_i - (0 if idx == 0 else 1), len(pts_chain) - 1))
    arc = _polyline_arc_lengths(pts_chain)
    tot = arc[-1]
    if tot <= 1.0:
        return 0
    tans = _fit_monotonic_hermite_tangents(z_start, z_end, tot, flat_start=flat_start, flat_end=flat_end, max_grade=max_grade)
    pts_chain[0].z = z_start
    pts_chain[-1].z = z_end
    for i in range(1, len(pts_chain) - 1):
        if tans is None:
            pts_chain[i].z = z_start + (z_end - z_start) * (arc[i] / tot)
        else:
            pts_chain[i].z = _pchip_eval(z_start, z_end, tans[0], tans[1], arc[i], tot)
    changed = 0
    for sid, i0, i1 in ranges:
        s = seg_by_id[sid]
        new_pts = [[round(p.x, 2), round(p.z, 2), round(-p.y, 2)] for p in pts_chain[i0:i1 + 1]]
        if new_pts != s["pts"]:
            s["pts"] = new_pts
            changed += 1
    return changed


def _lock_coplanar_pair(seg_by_id: dict[int, dict], main_id: int, link_id: int) -> int:
    """Locks every vertex of link_id to the exact projected elevation of main_id across the shared taper."""
    pm = [_t2b(p) for p in seg_by_id[main_id]["pts"]]
    sl = seg_by_id[link_id]
    pl = [_t2b(p) for p in sl["pts"]]
    for p in pl:
        _lat, _s, zm = _project_onto_polyline_xy(p, pm)
        p.z = zm
    new_pts = [[round(p.x, 2), round(p.z, 2), round(-p.y, 2)] for p in pl]
    if new_pts != sl["pts"]:
        sl["pts"] = new_pts
        return 1
    return 0


def _has_internal_kink(pts_b, max_g: float = 0.08, max_dg: float = 0.03) -> bool:
    slopes = []
    for i in range(len(pts_b) - 1):
        hd = math.hypot(pts_b[i + 1].x - pts_b[i].x, pts_b[i + 1].y - pts_b[i].y)
        if hd > 0.3:
            slopes.append((pts_b[i + 1].z - pts_b[i].z) / hd)
    if not slopes:
        return False
    if any(abs(g) > max_g for g in slopes):
        return True
    for k in range(len(slopes) - 1):
        if abs(slopes[k + 1] - slopes[k]) > max_dg:
            return True
        if slopes[k] * slopes[k + 1] < -0.0004:
            return True
    return False


def main() -> int:
    rn_path = os.path.join(PUBLIC_GLOBAL, "road_network.json")
    with open(rn_path, "r", encoding="utf-8") as f:
        net = json.load(f)

    seg_by_id = {s["id"]: s for s in net["segments"]}
    updated = 0

    # 1. Exact co-planar elevation unification for the two 55m Lai Chi Kok exit/merge tapers:
    #    EB Left Exit: 3112 (mainline) + 15762 (exit), then 15756 -> 5169 -> 2000 down to 6.86m
    #    WB Left Merge: 15754 (mainline) + 6027 (merge), preceded by 8068 -> 2003 -> 15753 up from 6.84m
    if 3112 in seg_by_id and 15762 in seg_by_id:
        updated += _lock_coplanar_pair(seg_by_id, 3112, 15762)
        z_eb_end = seg_by_id[15762]["pts"][-1][1]
        if all(sid in seg_by_id for sid in (15756, 5169, 2000)):
            z_2000_end = seg_by_id[2000]["pts"][-1][1]
            updated += _apply_chain_pchip(
                seg_by_id, [15756, 5169, 2000], z_eb_end, z_2000_end, flat_start=True, flat_end=False, max_grade=0.075
            )
    if 15754 in seg_by_id and 6027 in seg_by_id:
        updated += _lock_coplanar_pair(seg_by_id, 15754, 6027)
        z_wb_join = seg_by_id[6027]["pts"][0][1]
        if all(sid in seg_by_id for sid in (8068, 2003, 15753)):
            z_8068_start = seg_by_id[8068]["pts"][0][1]
            updated += _apply_chain_pchip(
                seg_by_id, [8068, 2003, 15753], z_8068_start, z_wb_join, flat_start=False, flat_end=True, max_grade=0.075
            )

    locked_ids = {3112, 15762, 15756, 5169, 2000, 15754, 6027, 8068, 2003, 15753}
    gore = GoreAnalyzer(net)
    for s in net["segments"]:
        if s.get("chunk") not in TARGET_CHUNKS or s.get("tunnel") or s["id"] in locked_ids:
            continue
        pts_b = gore.snap_segment_points(s)
        if len(pts_b) < 2 or max(p.z for p in pts_b) < 4.7:
            continue
        sid = s["id"]
        in_gore_cache = sid in gore._snapped_pts_cache
        has_kink = _has_internal_kink(pts_b, max_g=0.079, max_dg=0.03)
        if not in_gore_cache and not has_kink:
            continue
        # For non-gore segments with an internal kink (e.g. slope sign flip/dip), smooth monotonically between exact endpoints
        if (not in_gore_cache) and has_kink and len(pts_b) >= 3:
            arc = _polyline_arc_lengths(pts_b)
            tot = arc[-1]
            z0, z1 = pts_b[0].z, pts_b[-1].z
            if tot > 1.0:
                tans = _fit_monotonic_hermite_tangents(z0, z1, tot, flat_start=False, flat_end=False, max_grade=0.078)
                for i in range(1, len(pts_b) - 1):
                    if tans is None:
                        pts_b[i].z = z0 + (z1 - z0) * (arc[i] / tot)
                    else:
                        pts_b[i].z = _pchip_eval(z0, z1, tans[0], tans[1], arc[i], tot)

        # Write back to Three.js Y-up [x, y_elev, z_three] = [bx, bz, -by]
        new_pts = [[round(p.x, 2), round(p.z, 2), round(-p.y, 2)] for p in pts_b]
        if new_pts != s["pts"]:
            s["pts"] = new_pts
            updated += 1

    with open(rn_path, "w", encoding="utf-8") as f:
        json.dump(net, f, separators=(",", ":"))
    print(f"[SMOOTH_RAMPS] Updated {updated} segment elevation profiles in {rn_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
