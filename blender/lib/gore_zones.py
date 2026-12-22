"""Shared elevated fork/merge gore-zone analyzer, elevation blender & wedge generator.

Fixes walled-off highway exits/merges and deck height drops by providing ONE source of truth for:
  1. Clustering degree >= 3 fork/merge nodes across ALL segments (z >= 4.75m, non-tunnel).
  2. Computing exact node (x, y, z) and mainline flow tangents for 2-way AND 3+-way nodes.
  3. Snapping segment endpoints + smoothly blending link/ramp Z onto parent mainline (0..35m)
     so exit/merge decks stay strictly co-planar while overlapping.
  4. Omitting concrete Jersey parapets & COL_BARRIER strictly on the CONNECTING side of every
     fork/merge pair across the gore opening (0..35m), leaving outer barriers 100% continuous.
  5. Distinguishing same-direction adjacent carriageways (exit/merge ramps: dot > 0.40) from
     opposing dual carriageways (NB/SB medians: dot < -0.50).
  6. Generating blended widening asphalt gore deck wedges, solid concrete underside slabs,
     matching COL_ASPHALT colliders, solid white V-borders & painted white V-gore chevrons.
"""
from __future__ import annotations

import math
from collections import defaultdict
from mathutils import Vector

_KIND_RANK = {
    "expressway": 5,
    "trunk": 4,
    "arterial": 3,
    "busway": 3,
    "ramp": 2,
    "secondary": 2,
    "tertiary": 1,
    "local": 0,
    "service": 0,
}


def _t2b(p: list[float]) -> Vector:
    return Vector((float(p[0]), float(-p[2]), float(p[1])))


def _smoothstep01(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def _polyline_arc_lengths(pts: list[Vector]) -> list[float]:
    arc = [0.0] * len(pts)
    for i in range(1, len(pts)):
        d = pts[i] - pts[i - 1]
        arc[i] = arc[i - 1] + math.hypot(d.x, d.y)
    return arc


def _sample_polyline_at_s(pts: list[Vector], arc: list[float], s_dist: float) -> tuple[Vector, Vector]:
    """Samples (pos, unit_fwd_xy) at arc distance s_dist from pts[0]."""
    if len(pts) < 2:
        return pts[0].copy(), Vector((1.0, 0.0, 0.0))
    total = arc[-1]
    s = max(0.0, min(total, s_dist))
    for i in range(len(pts) - 1):
        s0, s1 = arc[i], arc[i + 1]
        if s <= s1 or i == len(pts) - 2:
            span = max(1e-6, s1 - s0)
            f = max(0.0, min(1.0, (s - s0) / span))
            pos = pts[i].lerp(pts[i + 1], f)
            t = pts[i + 1] - pts[i]
            t.z = 0.0
            if t.length < 1e-5:
                t = pts[-1] - pts[0]
                t.z = 0.0
            t = t.normalized() if t.length > 1e-5 else Vector((1.0, 0.0, 0.0))
            return pos, t
    t = pts[-1] - pts[-2]
    t.z = 0.0
    return pts[-1].copy(), (t.normalized() if t.length > 1e-5 else Vector((1.0, 0.0, 0.0)))


def _subdivide_head(pts: list[Vector], max_len: float = 38.0, step: float = 4.0) -> list[Vector]:
    """Subdivides the first `max_len` meters from pts[0] so smooth Z blending has fine vertices."""
    if len(pts) < 2:
        return pts
    out = [pts[0].copy()]
    acc = 0.0
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        seg_l = math.hypot(b.x - a.x, b.y - a.y)
        if acc < max_len and seg_l > step:
            n = max(2, int(math.ceil(seg_l / step)))
            for k in range(1, n + 1):
                out.append(a.lerp(b, k / n))
        else:
            out.append(b.copy())
        acc += seg_l
    return out


def _pchip_eval(z0: float, z1: float, m0: float, m1: float, s: float, total_s: float) -> float:
    """Monotonic cubic Hermite (Fritsch-Carlson) evaluation over [0, total_s]."""
    if total_s <= 1e-4:
        return z0
    t = max(0.0, min(1.0, s / total_s))
    h00 = 2.0 * t * t * t - 3.0 * t * t + 1.0
    h10 = t * t * t - 2.0 * t * t + t
    h01 = -2.0 * t * t * t + 3.0 * t * t
    h11 = t * t * t - t * t
    return h00 * z0 + h10 * total_s * m0 + h01 * z1 + h11 * total_s * m1


def _fit_monotonic_hermite_tangents(z0: float, z1: float, total_s: float, flat_start: bool, flat_end: bool, max_grade: float = 0.078) -> tuple[float, float] | None:
    """Returns monotonic endpoint tangents (m0, m1) guaranteeing zero overshoot & |z'(s)| <= max_grade.

    Returns None when straight linear chord should be used (|delta| >= max_grade or flat chord).
    """
    if total_s <= 1e-3:
        return None
    delta = (z1 - z0) / total_s
    if abs(delta) < 1e-5 or abs(delta) >= max_grade:
        return None
    sgn = 1.0 if delta > 0.0 else -1.0
    ad = abs(delta)
    # Departing/arriving a mainline fork/merge node starts flat (m=0) with ZERO overshoot hump/dip!
    if flat_start and flat_end:
        a, b = 0.0, 0.0
    elif flat_start:
        a, b = 0.0, min(1.35 * ad, max_grade * 0.92)
    elif flat_end:
        a, b = min(1.35 * ad, max_grade * 0.92), 0.0
    else:
        a, b = ad, ad
    # Enforce Fritsch-Carlson monotonicity (alpha^2 + beta^2 <= 9) and |z'(s)| <= max_grade numerically
    m0 = sgn * a
    m1 = sgn * b
    for _ in range(10):
        alpha = a / ad
        beta = b / ad
        r2 = alpha * alpha + beta * beta
        if r2 > 8.8:
            sc = math.sqrt(8.8 / r2)
            a *= sc
            b *= sc
            m0, m1 = sgn * a, sgn * b
        worst = 0.0
        for k in range(1, 20):
            t = k / 20.0
            dh00 = 6.0 * t * t - 6.0 * t
            dh10 = 3.0 * t * t - 4.0 * t + 1.0
            dh01 = -6.0 * t * t + 6.0 * t
            dh11 = 3.0 * t * t - 2.0 * t
            g = dh00 * (z0 / total_s) + dh10 * m0 + dh01 * (z1 / total_s) + dh11 * m1
            if abs(g) > worst:
                worst = abs(g)
        if worst <= max_grade:
            break
        # Blend tangents smoothly toward chord slope delta (guaranteed <= max_grade)
        m0 = m0 * 0.65 + delta * 0.35
        m1 = m1 * 0.65 + delta * 0.35
        a, b = abs(m0), abs(m1)
    return m0, m1


def _subdivide_ends(pts: list[Vector], subdiv_start: bool, subdiv_end: bool, max_len: float = 38.0, step: float = 4.0) -> list[Vector]:
    res = [p.copy() for p in pts]
    if subdiv_start:
        res = _subdivide_head(res, max_len=max_len, step=step)
    if subdiv_end:
        res = list(reversed(_subdivide_head(list(reversed(res)), max_len=max_len, step=step)))
    return res


def _project_onto_polyline_xy(pt: Vector, pts: list[Vector]) -> tuple[float, float, float]:
    """Returns (lateral_dist, along_from_start, projected_z) onto polyline pts."""
    best_d = 1e9
    best_z = pts[0].z
    best_s = 0.0
    acc = 0.0
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        dx, dy = b.x - a.x, b.y - a.y
        l2 = dx * dx + dy * dy
        seg_l = math.sqrt(l2)
        t = 0.0 if l2 < 1e-6 else max(0.0, min(1.0, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / l2))
        px = a.x + t * dx
        py = a.y + t * dy
        d = math.hypot(pt.x - px, pt.y - py)
        if d < best_d:
            best_d = d
            best_z = a.z + t * (b.z - a.z)
            best_s = acc + t * seg_l
        acc += seg_l
    return best_d, best_s, best_z


def _add_quad_up(bm, uv_layer, p0, p1, p2, p3, u0=0.0, v0=0.0, u1=1.0, v1=1.0, flip_down: bool = False):
    try:
        vs = [bm.verts.new(p0), bm.verts.new(p1), bm.verts.new(p2), bm.verts.new(p3)]
        f = bm.faces.new(vs)
        if uv_layer is not None:
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u1, v0)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u0, v1)
        f.normal_update()
        if flip_down:
            if f.normal.z > 0.0:
                f.normal_flip()
        else:
            if f.normal.z < 0.0:
                f.normal_flip()
        return f
    except ValueError:
        return None


def _add_quad_raw(bm, uv_layer, p0, p1, p2, p3, u0=0.0, v0=0.0, u1=1.0, v1=1.0):
    try:
        vs = [bm.verts.new(p0), bm.verts.new(p1), bm.verts.new(p2), bm.verts.new(p3)]
        f = bm.faces.new(vs)
        if uv_layer is not None:
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u1, v0)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u0, v1)
        return f
    except ValueError:
        return None


def _hw_at_s(seg: dict, s_dist: float, total_len: float) -> float:
    hw = float(seg["width"]) * 0.5
    hw_s = float(seg["startWidth"]) * 0.5 if "startWidth" in seg else None
    hw_e = float(seg["endWidth"]) * 0.5 if "endWidth" in seg else None
    if hw_s is None and hw_e is None or total_len <= 0.1:
        return hw
    hs = hw_s if hw_s is not None else hw
    he = hw_e if hw_e is not None else hw
    if total_len <= 50.0:
        return hs + (he - hs) * (s_dist / total_len)
    if s_dist < 25.0:
        return hs + (hw - hs) * (s_dist / 25.0)
    if s_dist > total_len - 25.0:
        return hw + (he - hw) * ((s_dist - (total_len - 25.0)) / 25.0)
    return hw


UNIFIED_JUNCTION_PAIRS = (
    {
        "name": "eb_exit_lai_chi_kok",
        "main_id": 3112,
        "link_id": 15762,
        "node_end": 0,          # shared split node at index 0 (-2740.18, 2483.45, 12.01)
        "link_side": -1.0,      # LEFT side of EB travel direction
        "hw_main": 5.85,        # w=11.7 / 2
        "hw_link": 3.35,        # w=6.7 / 2
        "hw_outer_a_start": 9.35,  # matches upstream seg 15759 (w=18.7 / 2) at t=0
        "hw_outer_a_end": 5.85,    # matches downstream seg 15751 (w=11.7 / 2) at t=1
        "hw_outer_b_start": 9.35,  # flush with upstream 15759 left edge at t=0
        "open_after_main": (15751, 0, -1.0, 12.0),
        "open_after_link": (15756, 0, 1.0, 12.0),
    },
    {
        "name": "wb_merge_lai_chi_kok",
        "main_id": 15754,
        "link_id": 6027,
        "node_end": -1,         # shared merge node at index -1 (-2742.04, 2471.27, 11.21)
        "link_side": -1.0,      # LEFT side of WB travel direction
        "hw_main": 5.85,        # w=11.7 / 2
        "hw_link": 3.35,        # w=6.7 / 2
        "hw_outer_a_start": 5.85,  # matches downstream seg 15771 at node_end
        "hw_outer_a_end": 5.85,    # matches upstream seg 15755 at separated end
        "hw_outer_b_start": 5.85,  # flush with downstream 15771 left edge at node_end
        "open_after_main": (15755, -1, -1.0, 12.0),
        "open_after_link": (15753, -1, 1.0, 12.0),
    },
)

_UNIFIED_LOFT_SEG_IDS: set[int] = {
    sid for cfg in UNIFIED_JUNCTION_PAIRS for sid in (cfg["main_id"], cfg["link_id"])
}


def get_unified_loft_seg_ids() -> set[int]:
    return set(_UNIFIED_LOFT_SEG_IDS)


def _eval_pts_t(pts: list[Vector], arc: list[float], t: float) -> tuple[Vector, Vector]:
    return _sample_polyline_at_s(pts, arc, max(0.0, min(1.0, t)) * arc[-1])


class GoreAnalyzer:
    """Global elevated fork/merge analyzer for seamless ramp openings, Z blending & gore wedges."""

    MIN_ELEV_Z = 4.75
    FORK_DOT_MIN = 0.45
    SAME_DIR_DOT = 0.40
    OPP_DIR_DOT = -0.50
    OPEN_LEN_MIN = 20.0
    OPEN_LEN_MAX = 42.0
    GORE_MAX_LEN = 38.0
    GORE_SEP_STOP = 2.4

    def __init__(self, net: dict, cell: float = 64.0):
        self.cell = cell
        self.seg_by_id: dict[int, dict] = {s["id"]: s for s in net.get("segments", [])}
        # Exact snapped endpoint override: (seg_id, end_flag) -> Vector(nx, ny, nz)
        self._ep_snap: dict[tuple[int, int], Vector] = {}
        # Node flow tangent map keyed by (round(x*10), round(y*10), round(z*10), is_elev)
        self._node_tangents: dict[tuple[int, int, int, bool], Vector] = {}
        # Connecting-side open zones: seg_id -> list[(end_flag, connecting_sgn, open_len)]
        self._open_zones: dict[int, list[tuple[int, float, float]]] = defaultdict(list)
        # Cached blended Blender polylines for segments participating in gore pairs
        self._snapped_pts_cache: dict[int, list[Vector]] = {}
        # Unique elevated fork/merge pairs for wedge generation:
        # (main_id, main_end, main_sgn, link_id, link_end, link_sgn, open_len, node_pos)
        self.gore_pairs: list[tuple[int, int, float, int, int, float, float, Vector]] = []
        # Elevated span grid with unit direction (ux, uy):
        # (ax, ay, bx, by, z_mid, hw, sid, ux, uy)
        self.elev_dir_grid: dict[tuple[int, int], list[tuple[float, float, float, float, float, float, int, float, float]]] = defaultdict(list)

        self._build_all(net)

    def _build_all(self, net: dict) -> None:
        segs = net.get("segments", [])

        # 1. Build directional elevated spatial grid for ALL segments with max_y >= 4.65m
        cell = self.cell
        for s in segs:
            pts = s.get("pts", [])
            if len(pts) < 2 or max(p[1] for p in pts) < 4.65:
                continue
            hw = float(s["width"]) * 0.5
            sid = s["id"]
            for i in range(len(pts) - 1):
                ax, az_y, az_z = pts[i]
                bx, bz_y, bz_z = pts[i + 1]
                ay, by = -az_z, -bz_z
                dx, dy = bx - ax, by - ay
                ln = math.hypot(dx, dy)
                if ln < 0.05:
                    continue
                ux, uy = dx / ln, dy / ln
                z_mid = (az_y + bz_y) * 0.5
                pad = hw + 3.0
                ent = (ax, ay, bx, by, z_mid, hw, sid, ux, uy)
                for cx in range(int(math.floor((min(ax, bx) - pad) / cell)), int(math.floor((max(ax, bx) + pad) / cell)) + 1):
                    for cy in range(int(math.floor((min(ay, by) - pad) / cell)), int(math.floor((max(ay, by) + pad) / cell)) + 1):
                        self.elev_dir_grid[(cx, cy)].append(ent)

        # 2. Cluster non-tunnel segment endpoints (1.5m XY, 1.5m Z)
        ep_items: list[tuple[int, int, Vector]] = []
        ep_bins: dict[tuple[int, int, int], list[int]] = defaultdict(list)
        for s in segs:
            if s.get("tunnel"):
                continue
            pts = s.get("pts", [])
            if len(pts) < 2:
                continue
            sid = s["id"]
            for ef in (0, -1):
                v = _t2b(pts[ef])
                idx = len(ep_items)
                ep_items.append((sid, ef, v))
                bk = (int(math.floor(v.x / 1.5)), int(math.floor(v.y / 1.5)), int(math.floor(v.z / 1.5)))
                ep_bins[bk].append(idx)

        parent = list(range(len(ep_items)))

        def find(i: int) -> int:
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        def union(a: int, b: int) -> None:
            ra, rb = find(a), find(b)
            if ra != rb:
                parent[ra] = rb

        for i, (_sid, _ef, vi) in enumerate(ep_items):
            bx, by, bz = int(math.floor(vi.x / 1.5)), int(math.floor(vi.y / 1.5)), int(math.floor(vi.z / 1.5))
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for dz in (-1, 0, 1):
                        for j in ep_bins.get((bx + dx, by + dy, bz + dz), ()):
                            if j <= i:
                                continue
                            vj = ep_items[j][2]
                            if abs(vi.z - vj.z) <= 1.5 and math.hypot(vi.x - vj.x, vi.y - vj.y) <= 1.5:
                                union(i, j)

        clusters: dict[int, list[tuple[int, int, Vector]]] = defaultdict(list)
        for i, item in enumerate(ep_items):
            clusters[find(i)].append(item)

        def _seg_priority(s: dict) -> tuple[int, float, int]:
            return (_KIND_RANK.get(s.get("kind", ""), 0), float(s.get("width", 7.0)), -s["id"])

        def _dir_out_of_node(s: dict, ef: int) -> Vector:
            pts = s["pts"]
            if ef == 0:
                d = _t2b(pts[1]) - _t2b(pts[0])
            else:
                d = _t2b(pts[-2]) - _t2b(pts[-1])
            d.z = 0.0
            return d.normalized() if d.length > 1e-4 else Vector((1.0, 0.0, 0.0))

        def _flow_dir(s: dict, ef: int) -> Vector:
            # Forward travel direction of the segment at endpoint ef
            pts = s["pts"]
            d = (_t2b(pts[1]) - _t2b(pts[0])) if ef == 0 else (_t2b(pts[-1]) - _t2b(pts[-2]))
            d.z = 0.0
            return d.normalized() if d.length > 1e-4 else Vector((1.0, 0.0, 0.0))

        # 3. For each cluster: compute exact node snap pos, mainline tangent, and fork/merge pairs
        blend_requests: dict[int, list[tuple[int, int, int]]] = defaultdict(list)  # link_id -> [(link_ef, main_id, main_ef)]
        for members in clusters.values():
            if len(members) < 2:
                continue
            # Deduplicate same seg appearing twice (rare loop)
            uniq = []
            seen_m = set()
            for m in members:
                if (m[0], m[1]) not in seen_m:
                    seen_m.add((m[0], m[1]))
                    uniq.append(m)
            if len(uniq) < 2:
                continue

            # Determine reference node pos from highest-priority member (parent mainline)
            ranked = sorted(uniq, key=lambda m: _seg_priority(self.seg_by_id[m[0]]), reverse=True)
            node_pos = ranked[0][2].copy()
            # Keep exact mainline (x, y, z) for every member of this node
            for sid, ef, _v in uniq:
                self._ep_snap[(sid, ef)] = node_pos.copy()

            # Compute mainline flow tangent (works for 2-way AND 3+-way nodes!)
            t_best = None
            if len(uniq) == 2:
                s0, e0, _ = uniq[0]
                s1, e1, _ = uniq[1]
                f0 = _flow_dir(self.seg_by_id[s0], e0)
                f1 = _flow_dir(self.seg_by_id[s1], e1)
                if f0.dot(f1) > 0.72:
                    avg = f0 + f1
                    if avg.length > 1e-4:
                        t_best = avg.normalized()
            else:
                # Prefer highest-priority aligned pair (expressway/trunk through-line)
                best_score = -1.0
                for a_i in range(len(ranked)):
                    sa, ea, _ = ranked[a_i]
                    fa = _flow_dir(self.seg_by_id[sa], ea)
                    ra = _KIND_RANK.get(self.seg_by_id[sa].get("kind", ""), 0)
                    for b_i in range(a_i + 1, len(ranked)):
                        sb, eb, _ = ranked[b_i]
                        fb = _flow_dir(self.seg_by_id[sb], eb)
                        d = fa.dot(fb)
                        if d > 0.65:
                            rb = _KIND_RANK.get(self.seg_by_id[sb].get("kind", ""), 0)
                            sc = (ra + rb) * 2.0 + d
                            if sc > best_score:
                                best_score = sc
                                avg = fa + fb
                                if avg.length > 1e-4:
                                    t_best = avg.normalized()
            if t_best is not None:
                for is_elev in (False, True):
                    k = (int(round(node_pos.x * 10)), int(round(node_pos.y * 10)), int(round(node_pos.z * 10)), is_elev)
                    self._node_tangents[k] = t_best.copy()

            # Fork/merge detection strictly on elevated degree >= 3 nodes (z >= 4.75m)
            if len(uniq) < 3 or node_pos.z < self.MIN_ELEV_Z:
                continue

            for i in range(len(ranked)):
                sa, ea, _ = ranked[i]
                seg_a = self.seg_by_id[sa]
                dout_a = _dir_out_of_node(seg_a, ea)
                for j in range(i + 1, len(ranked)):
                    sb, eb, _ = ranked[j]
                    seg_b = self.seg_by_id[sb]
                    dout_b = _dir_out_of_node(seg_b, eb)
                    if dout_a.dot(dout_b) <= self.FORK_DOT_MIN:
                        continue
                    # Found a same-direction fork or merge pair: seg_a (parent mainline) vs seg_b (branch/ramp)!
                    pts_a_raw = [_t2b(p) for p in seg_a["pts"]]
                    pts_b_raw = [_t2b(p) for p in seg_b["pts"]]
                    pa_dir = pts_a_raw if ea == 0 else list(reversed(pts_a_raw))
                    pb_dir = pts_b_raw if eb == 0 else list(reversed(pts_b_raw))
                    arc_a = _polyline_arc_lengths(pa_dir)
                    arc_b = _polyline_arc_lengths(pb_dir)
                    if arc_a[-1] < 2.0 or arc_b[-1] < 2.0:
                        continue

                    # Determine connecting lateral side (+1 right / -1 left) from point 15..25m away from node
                    probe_s = min(20.0, max(6.0, min(arc_a[-1], arc_b[-1]) * 0.7))
                    p_a, t_a_out = _sample_polyline_at_s(pa_dir, arc_a, probe_s)
                    p_b, t_b_out = _sample_polyline_at_s(pb_dir, arc_b, probe_s)
                    # Convert outward tangent to forward-travel tangent for seg_a & seg_b
                    f_a = t_a_out if ea == 0 else -t_a_out
                    f_b = t_b_out if eb == 0 else -t_b_out
                    r_a = Vector((f_a.y, -f_a.x, 0.0))
                    r_b = Vector((f_b.y, -f_b.x, 0.0))
                    vec_ab = p_b - p_a
                    vec_ab.z = 0.0
                    if vec_ab.length < 0.05:
                        # Fallback to initial tangents
                        vec_ab = (dout_b - dout_a)
                    sgn_a = 1.0 if vec_ab.dot(r_a) >= 0.0 else -1.0
                    sgn_b = 1.0 if (-vec_ab).dot(r_b) >= 0.0 else -1.0

                    # Measure arc distance from node until inner asphalt edges separate by >= 2.2m
                    open_len = self.OPEN_LEN_MIN
                    max_probe = min(self.OPEN_LEN_MAX, max(arc_a[-1], arc_b[-1]))
                    s_check = 2.0
                    found_sep = False
                    while s_check <= max_probe:
                        qa, ta = _sample_polyline_at_s(pa_dir, arc_a, s_check)
                        qb, tb = _sample_polyline_at_s(pb_dir, arc_b, s_check)
                        fa_c = ta if ea == 0 else -ta
                        fb_c = tb if eb == 0 else -tb
                        ra_c = Vector((fa_c.y, -fa_c.x, 0.0))
                        rb_c = Vector((fb_c.y, -fb_c.x, 0.0))
                        sa_orig = s_check if ea == 0 else (arc_a[-1] - s_check)
                        sb_orig = s_check if eb == 0 else (arc_b[-1] - s_check)
                        hwa = _hw_at_s(seg_a, sa_orig, arc_a[-1])
                        hwb = _hw_at_s(seg_b, sb_orig, arc_b[-1])
                        ea_edge = qa + ra_c * (sgn_a * hwa)
                        eb_edge = qb + rb_c * (sgn_b * hwb)
                        # Check signed separation along outward direction from A toward B
                        sep = (eb_edge - ea_edge).dot(ra_c * sgn_a)
                        if sep >= 2.2 and s_check >= self.OPEN_LEN_MIN:
                            open_len = min(self.OPEN_LEN_MAX, s_check)
                            found_sep = True
                            break
                        s_check += 2.0
                    if not found_sep:
                        open_len = min(self.OPEN_LEN_MAX, max(self.OPEN_LEN_MIN, max_probe))

                    self._open_zones[sa].append((ea, sgn_a, open_len))
                    self._open_zones[sb].append((eb, sgn_b, open_len))
                    self.gore_pairs.append((sa, ea, sgn_a, sb, eb, sgn_b, open_len, node_pos.copy()))
                    blend_requests[sb].append((eb, sa, ea))

        # Also register short mouth openings on the continuation segments directly exiting/entering unified lofts
        for cfg in UNIFIED_JUNCTION_PAIRS:
            for key in ("open_after_main", "open_after_link"):
                o_sid, o_ef, o_sgn, o_len = cfg[key]
                self._open_zones[o_sid].append((o_ef, o_sgn, o_len))

        # 4. Smooth monotonic cubic Hermite (PCHIP) elevation profiles for all branch/link segments
        # Eliminates the 30%-62% cliff/hump kinks caused by the old s<=35m hard-cut blend!
        for link_id, reqs in blend_requests.items():
            seg_l = self.seg_by_id[link_id]
            raw_l = [_t2b(p) for p in seg_l["pts"]]
            if (link_id, 0) in self._ep_snap:
                raw_l[0] = self._ep_snap[(link_id, 0)].copy()
            if (link_id, -1) in self._ep_snap:
                raw_l[-1] = self._ep_snap[(link_id, -1)].copy()
            flat_start = any(r[0] == 0 for r in reqs)
            flat_end = any(r[0] == -1 for r in reqs)
            pts_l = _subdivide_ends(raw_l, flat_start, flat_end, max_len=48.0, step=4.0)
            arc_l = _polyline_arc_lengths(pts_l)
            tot_l = arc_l[-1]
            z0 = pts_l[0].z
            z1 = pts_l[-1].z
            if tot_l > 1.0:
                tangents = _fit_monotonic_hermite_tangents(z0, z1, tot_l, flat_start, flat_end, max_grade=0.078)
                for i in range(1, len(pts_l) - 1):
                    if tangents is None:
                        pts_l[i].z = z0 + (z1 - z0) * (arc_l[i] / tot_l)
                    else:
                        pts_l[i].z = _pchip_eval(z0, z1, tangents[0], tangents[1], arc_l[i], tot_l)
            self._snapped_pts_cache[link_id] = pts_l

    def snap_segment_points(self, seg: dict) -> list[Vector]:
        """Returns Blender-space polyline with exact snapped node (x,y,z) & co-planar gore Z blending."""
        sid = seg["id"]
        if sid in self._snapped_pts_cache:
            return [p.copy() for p in self._snapped_pts_cache[sid]]
        pts = [_t2b(p) for p in seg["pts"]]
        if len(pts) >= 2:
            if (sid, 0) in self._ep_snap:
                pts[0] = self._ep_snap[(sid, 0)].copy()
            if (sid, -1) in self._ep_snap:
                pts[-1] = self._ep_snap[(sid, -1)].copy()
        return pts

    def get_node_tangent(self, pt: Vector, is_elev: bool) -> Vector | None:
        k = (int(round(pt.x * 10)), int(round(pt.y * 10)), int(round(pt.z * 10)), bool(is_elev))
        t = self._node_tangents.get(k)
        return t.copy() if t is not None else None

    def is_gore_open_side(self, seg_id: int, s_from_start: float, s_from_end: float, sgn: float) -> bool:
        """True strictly on the CONNECTING lateral side within the 0..35m fork/merge gore opening."""
        zones = self._open_zones.get(seg_id)
        if not zones:
            return False
        for ef, conn_sgn, open_len in zones:
            if sgn != conn_sgn:
                continue
            s_node = s_from_start if ef == 0 else s_from_end
            if s_node <= open_len:
                return True
        return False

    def hits_elev_with_dir(
        self,
        x: float,
        y: float,
        z: float,
        self_id: int,
        self_dir: tuple[float, float] | None = None,
        pad: float = 0.35,
        dz_tol: float = 3.2,
        opposing_only: bool = False,
        same_dir_only: bool = False,
        lower_id_only: bool = False,
    ) -> bool:
        cell = self.cell
        for ax, ay, bx, by, zm, hw, sid, ux, uy in self.elev_dir_grid.get(
            (int(math.floor(x / cell)), int(math.floor(y / cell))), ()
        ):
            if sid == self_id or abs(zm - z) >= dz_tol:
                continue
            if lower_id_only and sid >= self_id:
                continue
            if self_dir is not None and (opposing_only or same_dir_only):
                dot = self_dir[0] * ux + self_dir[1] * uy
                if opposing_only and dot >= self.OPP_DIR_DOT:
                    continue
                if same_dir_only and dot <= self.SAME_DIR_DOT:
                    continue
            dx, dy = bx - ax, by - ay
            l2 = dx * dx + dy * dy
            t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
            if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw + pad:
                return True
        return False

    def emit_gore_wedges(
        self,
        target_seg_ids: set[int],
        bm_exp,
        uv_exp,
        bm_urb,
        uv_urb,
        bm_via,
        uv_via,
        bm_wht,
        uv_wht,
        bm_casph=None,
    ) -> int:
        """Emits seamless blended gore widening decks, solid underside slabs, white V-borders & V-chevrons."""
        emitted = 0
        step = 3.0
        for main_id, main_ef, main_sgn, link_id, link_ef, link_sgn, open_len, _npos in self.gore_pairs:
            if main_id in _UNIFIED_LOFT_SEG_IDS or link_id in _UNIFIED_LOFT_SEG_IDS:
                continue
            if main_id not in target_seg_ids and link_id not in target_seg_ids:
                continue
            seg_a = self.seg_by_id[main_id]
            seg_b = self.seg_by_id[link_id]
            pts_a = self.snap_segment_points(seg_a)
            pts_b = self.snap_segment_points(seg_b)
            pa_dir = pts_a if main_ef == 0 else list(reversed(pts_a))
            pb_dir = pts_b if link_ef == 0 else list(reversed(pts_b))
            arc_a = _polyline_arc_lengths(pa_dir)
            arc_b = _polyline_arc_lengths(pb_dir)
            tot_a, tot_b = arc_a[-1], arc_b[-1]
            max_s = min(self.GORE_MAX_LEN, max(open_len, 24.0), tot_a, tot_b)
            if max_s < 4.0:
                continue

            is_exp = (int(seg_a.get("layer", 1)) >= 3 or seg_a.get("kind") in ("expressway", "trunk"))
            bm_deck, uv_deck = (bm_exp, uv_exp) if is_exp else (bm_urb, uv_urb)
            slab_d = 1.50 if int(seg_a.get("layer", 1)) >= 3 else 1.25
            z_bias = 0.008  # strictly co-planar just below trunk (0.010), above ramp (0.006)

            samples: list[tuple[Vector, Vector, float, float]] = []
            s = 0.0
            while s <= max_s + 0.01:
                sc = min(s, max_s)
                qa, ta = _sample_polyline_at_s(pa_dir, arc_a, sc)
                qb, tb = _sample_polyline_at_s(pb_dir, arc_b, sc)
                fa_c = ta if main_ef == 0 else -ta
                fb_c = tb if link_ef == 0 else -tb
                ra_c = Vector((fa_c.y, -fa_c.x, 0.0))
                rb_c = Vector((fb_c.y, -fb_c.x, 0.0))
                sa_orig = sc if main_ef == 0 else (tot_a - sc)
                sb_orig = sc if link_ef == 0 else (tot_b - sc)
                hwa = _hw_at_s(seg_a, sa_orig, tot_a)
                hwb = _hw_at_s(seg_b, sb_orig, tot_b)
                # Connecting inner asphalt edges (slightly tucked under parent decks by 0.25m to avoid cracks!)
                ea_in = qa + ra_c * (main_sgn * (hwa - 0.25))
                eb_in = qb + rb_c * (link_sgn * (hwb - 0.25))
                # True visible edge positions for white V-border & chevrons
                ea_vis = qa + ra_c * (main_sgn * hwa)
                eb_vis = qb + rb_c * (link_sgn * hwb)
                sep = (eb_vis - ea_vis).dot(ra_c * main_sgn)
                # Keep exact Z at both connecting edges (ea_in.z on A, eb_in.z on B) for zero lip/seam!
                samples.append((ea_in, eb_in, sc, sep))
                if sep >= self.GORE_SEP_STOP and sc >= 14.0:
                    break
                s += step

            if len(samples) < 2:
                continue

            # Emit continuous asphalt wedge, solid concrete slab underside & COL_ASPHALT
            chevron_acc = 0.0
            for i in range(len(samples) - 1):
                a0, b0, s0, sep0 = samples[i]
                a1, b1, s1, sep1 = samples[i + 1]
                # Skip zero-area degenerate overlap before the edges start separating cleanly
                if sep0 < -0.5 and sep1 < -0.5:
                    continue
                z0 = a0.z + z_bias
                z1 = a1.z + z_bias
                p0 = Vector((a0.x, a0.y, z0))
                p1 = Vector((b0.x, b0.y, z0))
                p2 = Vector((b1.x, b1.y, z1))
                p3 = Vector((a1.x, a1.y, z1))
                w_m = max((p1 - p0).length, (p2 - p3).length)
                if w_m < 0.15:
                    continue
                if bm_deck is not None:
                    _add_quad_up(bm_deck, uv_deck, p0, p1, p2, p3, 0.0, s0 * 0.22, w_m * 0.36, s1 * 0.22)
                if bm_casph is not None:
                    _add_quad_up(
                        bm_casph, None,
                        Vector((a0.x, a0.y, a0.z)),
                        Vector((b0.x, b0.y, b0.z)),
                        Vector((b1.x, b1.y, b1.z)),
                        Vector((a1.x, a1.y, a1.z)),
                    )
                if bm_via is not None:
                    # Solid concrete gore slab (top flange -0.03m + bottom soffit -slab_d)
                    t0 = Vector((a0.x, a0.y, a0.z - 0.03))
                    t1 = Vector((b0.x, b0.y, b0.z - 0.03))
                    t2 = Vector((b1.x, b1.y, b1.z - 0.03))
                    t3 = Vector((a1.x, a1.y, a1.z - 0.03))
                    d0 = Vector((a0.x, a0.y, a0.z - slab_d))
                    d1 = Vector((b0.x, b0.y, b0.z - slab_d))
                    d2 = Vector((b1.x, b1.y, b1.z - slab_d))
                    d3 = Vector((a1.x, a1.y, a1.z - slab_d))
                    _add_quad_up(bm_via, uv_via, t0, t1, t2, t3, 0, 0, 1, 1)
                    _add_quad_up(bm_via, uv_via, d0, d3, d2, d1, 0, 0, 1, 1, flip_down=True)
                    # Outer nose bulkhead cap at final separated slice
                    if i == len(samples) - 2 and sep1 >= 0.45:
                        _add_quad_raw(bm_via, uv_via, d3, d2, t2, t3, 0, 0, 1, 1)

                # Painted white solid V-borders & V-chevrons where edges have opened (>= 0.45m)
                if bm_wht is not None and sep1 >= 0.45:
                    va0 = Vector((a0.x, a0.y, a0.z + z_bias + 0.026))
                    vb0 = Vector((b0.x, b0.y, b0.z + z_bias + 0.026))
                    va1 = Vector((a1.x, a1.y, a1.z + z_bias + 0.026))
                    vb1 = Vector((b1.x, b1.y, b1.z + z_bias + 0.026))
                    fwd = (0.5 * (va1 + vb1)) - (0.5 * (va0 + vb0))
                    fwd.z = 0.0
                    seg_len = fwd.length
                    if seg_len > 0.3:
                        fwd.normalize()
                        lat_a = (vb0 - va0); lat_a.z = 0.0
                        if lat_a.length > 0.2:
                            # Side V-border lines along inner edge
                            na = Vector((-fwd.y, fwd.x, 0.0)) * 0.08
                            _add_quad_up(bm_wht, uv_wht, va0 - na, va0 + na, va1 + na, va1 - na)
                            _add_quad_up(bm_wht, uv_wht, vb0 - na, vb0 + na, vb1 + na, vb1 - na)
                            # Chevron stripes spaced every 2.6m across the gore wedge
                            chevron_acc += seg_len
                            if chevron_acc >= 2.6 and (vb1 - va1).length >= 0.9:
                                chevron_acc = 0.0
                                mid_tip = 0.5 * (va0 + vb0)
                                side_a = va1
                                side_b = vb1
                                # V pointing back toward the split nose (standard HK TD gore hatch)
                                _add_quad_up(
                                    bm_wht, uv_wht,
                                    mid_tip - fwd * 0.18, mid_tip + fwd * 0.18,
                                    side_a + fwd * 0.18, side_a - fwd * 0.18,
                                )
                                _add_quad_up(
                                    bm_wht, uv_wht,
                                    mid_tip - fwd * 0.18, mid_tip + fwd * 0.18,
                                    side_b + fwd * 0.18, side_b - fwd * 0.18,
                                )
            emitted += 1
        return emitted

    def emit_unified_junction_lofts(
        self,
        target_seg_ids: set[int],
        bm_exp,
        uv_exp,
        bm_via,
        uv_via,
        bm_kerb,
        uv_kerb,
        bm_bar,
        uv_bar,
        bm_wht,
        uv_wht,
        bm_casph=None,
        bm_cbarr=None,
        piers_out: list[dict] | None = None,
        carver=None,
        add_pier_fn=None,
        sweep_jersey_fn=None,
        sweep_strip_fn=None,
        sweep_col_wall_fn=None,
        add_col_prism_fn=None,
        l1_grid=None,
        hits_l1_fn=None,
    ) -> int:
        """Lofts each unified ramp-to-mainline pair into ONE welded continuous deck, solid slab,
        outer-only parapets, gore chevrons & matching COL_ASPHALT/COL_BARRIER collider.

        ZERO duplicate overlapping slabs, ZERO height step, ZERO interior wall or pier!
        """
        emitted = 0
        n_stations = 16
        slab_d = 1.25
        z_bias = 0.010

        for cfg in UNIFIED_JUNCTION_PAIRS:
            main_id = cfg["main_id"]
            link_id = cfg["link_id"]
            if main_id not in target_seg_ids and link_id not in target_seg_ids:
                continue
            seg_m = self.seg_by_id.get(main_id)
            seg_l = self.seg_by_id.get(link_id)
            if seg_m is None or seg_l is None:
                continue

            pts_m_raw = [_t2b(p) for p in seg_m["pts"]]
            pts_l_raw = [_t2b(p) for p in seg_l["pts"]]
            # Orient BOTH polylines starting from the shared split/merge node (t=0) -> separated end (t=1)
            rev = (cfg["node_end"] == -1)
            pm = list(reversed(pts_m_raw)) if rev else pts_m_raw
            pl = list(reversed(pts_l_raw)) if rev else pts_l_raw
            arc_m = _polyline_arc_lengths(pm)
            arc_l = _polyline_arc_lengths(pl)

            hw_m = cfg["hw_main"]
            hw_l = cfg["hw_link"]
            hw_oa0 = cfg["hw_outer_a_start"]
            hw_oa1 = cfg["hw_outer_a_end"]
            hw_ob0 = cfg["hw_outer_b_start"]
            link_side = cfg["link_side"]

            outer_a: list[Vector] = []
            seam: list[Vector] = []
            outer_b: list[Vector] = []
            outer_a_col: list[Vector] = []
            outer_b_col: list[Vector] = []
            center_line: list[Vector] = []
            rights_m: list[Vector] = []
            arc_s: list[float] = [0.0] * (n_stations + 1)

            for i in range(n_stations + 1):
                t = i / n_stations
                qm, tm_out = _eval_pts_t(pm, arc_m, t)
                ql, tl_out = _eval_pts_t(pl, arc_l, t)
                # Forward travel-direction tangent & right vector
                fm = -tm_out if rev else tm_out
                fl = -tl_out if rev else tl_out
                rm = Vector((fm.y, -fm.x, 0.0))
                rl = Vector((fl.y, -fl.x, 0.0))
                z_u = qm.z  # exact unified co-planar deck elevation

                # Smooth taper on outer edge A (e.g., 15759 w=18.7 -> 15751 w=11.7 by t=0.45)
                ta = _smoothstep01(t / 0.45)
                hw_oa = hw_oa0 + (hw_oa1 - hw_oa0) * ta
                pa = qm + rm * (-link_side * hw_oa)
                pa.z = z_u
                pa_c = qm + rm * (-link_side * (hw_oa + 0.45))
                pa_c.z = z_u

                # Exact shared interior rail p_seam along mainline inner edge
                ps = qm + rm * (link_side * hw_m)
                ps.z = z_u

                # Smoothly blend outer edge B from upstream outer edge at t=0 to link outer edge at t=1
                pb_start = qm + rm * (link_side * hw_ob0)
                pb_link = ql + rl * (link_side * hw_l)
                tb = _smoothstep01(t / 0.35)
                pb = pb_start.lerp(pb_link, tb)
                pb.z = z_u
                pb_c = pb + rm * (link_side * 0.45)
                pb_c.z = z_u

                # Guarantee p_outer_B strictly stays on link_side of p_seam (prevents bowtie at t=0)
                if (pb - ps).dot(rm * link_side) < 0.05:
                    pb = ps + rm * (link_side * 0.05)
                    pb.z = z_u
                    pb_c = pb + rm * (link_side * 0.45)
                    pb_c.z = z_u

                outer_a.append(pa)
                seam.append(ps)
                outer_b.append(pb)
                outer_a_col.append(pa_c)
                outer_b_col.append(pb_c)
                center_line.append(qm)
                rights_m.append(rm)
                if i > 0:
                    arc_s[i] = arc_s[i - 1] + math.hypot(qm.x - center_line[i - 1].x, qm.y - center_line[i - 1].y)

            # 1. Unified Asphalt Deck (shared seam BMVerts — ONE welded surface!)
            if bm_exp is not None:
                va_l = [bm_exp.verts.new(Vector((p.x, p.y, p.z + z_bias))) for p in outer_a]
                vs_l = [bm_exp.verts.new(Vector((p.x, p.y, p.z + z_bias))) for p in seam]
                vb_l = [bm_exp.verts.new(Vector((p.x, p.y, p.z + z_bias))) for p in outer_b]
                for i in range(n_stations):
                    for qv, p0, p1, p2, p3 in (
                        ((va_l[i], vs_l[i], vs_l[i + 1], va_l[i + 1]), outer_a[i], seam[i], seam[i + 1], outer_a[i + 1]),
                        ((vs_l[i], vb_l[i], vb_l[i + 1], vs_l[i + 1]), seam[i], outer_b[i], outer_b[i + 1], seam[i + 1]),
                    ):
                        try:
                            f = bm_exp.faces.new(qv)
                            f.normal_update()
                            if f.normal.z < 0:
                                f.normal_flip()
                            if uv_exp is not None:
                                for lp, pc in zip(f.loops, (p0, p1, p2, p3)):
                                    lp[uv_exp].uv = (pc.x * 0.28, pc.y * 0.22)
                        except ValueError:
                            pass

            # 2. Unified Solid Concrete Box-Girder Slab (ZERO interior concrete wall!)
            if bm_via is not None:
                lip_h = 0.30
                prev_ring = None
                first_ring = None
                last_ring = None
                for i in range(n_stations + 1):
                    pa, pb, rm = outer_a[i], outer_b[i], rights_m[i]
                    ext_a = pa + rm * (-link_side * 0.30)
                    ext_b = pb + rm * (link_side * 0.30)
                    mid_ab = 0.5 * (ext_a + ext_b)
                    ta_p = ext_a + Vector((0, 0, -0.03))
                    tb_p = ext_b + Vector((0, 0, -0.03))
                    ma_p = ext_a + Vector((0, 0, -0.03 - lip_h))
                    mb_p = ext_b + Vector((0, 0, -0.03 - lip_h))
                    ba_p = mid_ab + (ext_a - mid_ab) * 0.84 + Vector((0, 0, -slab_d))
                    bb_p = mid_ab + (ext_b - mid_ab) * 0.84 + Vector((0, 0, -slab_d))
                    ring = (ta_p, ma_p, ba_p, bb_p, mb_p, tb_p)
                    if first_ring is None:
                        first_ring = ring
                    last_ring = ring
                    if prev_ring is not None:
                        pta, pma, pba, pbb, pmb, ptb = prev_ring
                        _add_quad_up(bm_via, uv_via, pta, ptb, tb_p, ta_p)
                        _add_quad_raw(bm_via, uv_via, pma, pta, ta_p, ma_p)
                        _add_quad_raw(bm_via, uv_via, pba, pma, ma_p, ba_p)
                        _add_quad_up(bm_via, uv_via, pba, ba_p, bb_p, pbb, flip_down=True)
                        _add_quad_raw(bm_via, uv_via, pmb, pbb, bb_p, mb_p)
                        _add_quad_raw(bm_via, uv_via, ptb, pmb, mb_p, tb_p)
                    prev_ring = ring
                if first_ring is not None and last_ring is not None:
                    ta, ma, ba, bb, mb, tb = first_ring
                    _add_quad_raw(bm_via, uv_via, ma, mb, tb, ta)
                    _add_quad_raw(bm_via, uv_via, ba, bb, mb, ma)
                    ta, ma, ba, bb, mb, tb = last_ring
                    _add_quad_raw(bm_via, uv_via, ta, tb, mb, ma)
                    _add_quad_raw(bm_via, uv_via, ma, mb, bb, ba)

            # 3. Continuous OUTER Parapets & Steel Top Rails ONLY (zero interior wall!)
            # Reverse order when rev=True so right vector matches forward travel direction cleanly
            seq_a = list(reversed(outer_a)) if rev else outer_a
            seq_b = list(reversed(outer_b)) if rev else outer_b
            seq_ac = list(reversed(outer_a_col)) if rev else outer_a_col
            seq_bc = list(reversed(outer_b_col)) if rev else outer_b_col
            # Offset parapet centerline 0.22m outward from asphalt edge
            par_a = []
            par_b = []
            for i in range(n_stations + 1):
                rm = rights_m[n_stations - i if rev else i]
                par_a.append(seq_a[i] + rm * (-link_side * 0.22))
                par_b.append(seq_b[i] + rm * (link_side * 0.22))

            if sweep_jersey_fn is not None and bm_kerb is not None:
                z1_a = [1.02] * len(par_a)
                z1_b = [1.02] * len(par_b)
                sweep_jersey_fn(bm_kerb, uv_kerb, par_a, 0.0, 1.02, x_off=0.0, taper_caps=False, cap_start=False, cap_end=False, z1_list=z1_a)
                sweep_jersey_fn(bm_kerb, uv_kerb, par_b, 0.0, 1.02, x_off=0.0, taper_caps=False, cap_start=False, cap_end=False, z1_list=z1_b)
                if sweep_strip_fn is not None and bm_bar is not None:
                    sweep_strip_fn(bm_bar, uv_bar, par_a, 0.045, 1.02, 1.10, x_off=0.0, z0_list=z1_a, z1_list=[h + 0.08 for h in z1_a])
                    sweep_strip_fn(bm_bar, uv_bar, par_b, 0.045, 1.02, 1.10, x_off=0.0, z0_list=z1_b, z1_list=[h + 0.08 for h in z1_b])

            # 4. Painted Edge Lines, Lane Dividers & Gore Chevrons directly on unified deck (+0.014m)
            if bm_wht is not None:
                mz_off = z_bias + 0.014
                for i in range(n_stations):
                    t0, t1 = i / n_stations, (i + 1) / n_stations
                    rm0, rm1 = rights_m[i], rights_m[i + 1]
                    # Solid outer white edge lines inset 0.16m
                    for edge_arr, out_sgn in ((outer_a, -link_side), (outer_b, link_side)):
                        p0 = edge_arr[i] - rm0 * (out_sgn * 0.16) + Vector((0, 0, mz_off))
                        p1 = edge_arr[i + 1] - rm1 * (out_sgn * 0.16) + Vector((0, 0, mz_off))
                        _add_quad_up(bm_wht, uv_wht, p0 - rm0 * 0.08, p0 + rm0 * 0.08, p1 + rm1 * 0.08, p1 - rm1 * 0.08)
                    # Mainline dashed lane dividers (3 lanes across A)
                    if (int(arc_s[i] / 8.0) % 1 == 0) and (arc_s[i] % 8.0) < 4.0:
                        for f_lane in (1.0 / 3.0, 2.0 / 3.0):
                            l0 = outer_a[i].lerp(seam[i], f_lane) + Vector((0, 0, mz_off))
                            l1 = outer_a[i + 1].lerp(seam[i + 1], f_lane) + Vector((0, 0, mz_off))
                            _add_quad_up(bm_wht, uv_wht, l0 - rm0 * 0.07, l0 + rm0 * 0.07, l1 + rm1 * 0.07, l1 - rm1 * 0.07)
                    # First 60%: dashed exit-taper divider along shared seam
                    if t0 < 0.60 and (arc_s[i] % 7.5) < 3.6:
                        s0 = seam[i] + Vector((0, 0, mz_off))
                        s1 = seam[i + 1] + Vector((0, 0, mz_off))
                        _add_quad_up(bm_wht, uv_wht, s0 - rm0 * 0.085, s0 + rm0 * 0.085, s1 + rm1 * 0.085, s1 - rm1 * 0.085)
                    # Last 40%: painted white gore wedge V-border + V-chevrons between mainline edge & exit ramp inner edge!
                    if t0 >= 0.60:
                        g_frac0 = (t0 - 0.60) / 0.40
                        g_frac1 = (t1 - 0.60) / 0.40
                        gap0 = (outer_b[i] - seam[i])
                        gap1 = (outer_b[i + 1] - seam[i + 1])
                        va0 = seam[i] + Vector((0, 0, mz_off))
                        va1 = seam[i + 1] + Vector((0, 0, mz_off))
                        vb0 = seam[i] + gap0 * (0.42 * g_frac0) + Vector((0, 0, mz_off))
                        vb1 = seam[i + 1] + gap1 * (0.42 * g_frac1) + Vector((0, 0, mz_off))
                        # Side V-border stripes
                        _add_quad_up(bm_wht, uv_wht, va0 - rm0 * 0.075, va0 + rm0 * 0.075, va1 + rm1 * 0.075, va1 - rm1 * 0.075)
                        _add_quad_up(bm_wht, uv_wht, vb0 - rm0 * 0.075, vb0 + rm0 * 0.075, vb1 + rm1 * 0.075, vb1 - rm1 * 0.075)
                        # Chevron diagonal stripe across the gore wedge
                        if (i % 2 == 0) and (vb1 - va1).length >= 0.65:
                            mid_c = 0.5 * (va0 + vb0)
                            fwd = (0.5 * (va1 + vb1)) - mid_c; fwd.z = 0.0
                            if fwd.length > 0.2:
                                fwd.normalize()
                                _add_quad_up(bm_wht, uv_wht, mid_c - fwd * 0.16, mid_c + fwd * 0.16, va1 + fwd * 0.16, va1 - fwd * 0.16)
                                _add_quad_up(bm_wht, uv_wht, mid_c - fwd * 0.16, mid_c + fwd * 0.16, vb1 + fwd * 0.16, vb1 - fwd * 0.16)

            # 5. Unified COL_ASPHALT (shared seam BMVerts!) + outer-only COL_BARRIER
            if bm_casph is not None:
                ca_l = [bm_casph.verts.new(Vector((p.x, p.y, p.z))) for p in outer_a_col]
                cs_l = [bm_casph.verts.new(Vector((p.x, p.y, p.z))) for p in seam]
                cb_l = [bm_casph.verts.new(Vector((p.x, p.y, p.z))) for p in outer_b_col]
                for i in range(n_stations):
                    for qv in (
                        (ca_l[i], cs_l[i], cs_l[i + 1], ca_l[i + 1]),
                        (cs_l[i], cb_l[i], cb_l[i + 1], cs_l[i + 1]),
                    ):
                        try:
                            f = bm_casph.faces.new(qv)
                            f.normal_update()
                            if f.normal.z < 0:
                                f.normal_flip()
                        except ValueError:
                            pass
            if bm_cbarr is not None and sweep_col_wall_fn is not None:
                sweep_col_wall_fn(bm_cbarr, par_a, 0.0, height=1.8, half_thick=0.28)
                sweep_col_wall_fn(bm_cbarr, par_b, 0.0, height=1.8, half_thick=0.28)

            # 6. ONE centered hammerhead pier under unified slab midpoint (clear of L1 roads!)
            if add_pier_fn is not None and bm_via is not None and carver is not None:
                mi = n_stations // 2
                pc = 0.5 * (outer_a[mi] + outer_b[mi])
                half_span = 0.5 * (outer_b[mi] - outer_a[mi]).length
                hit_l1 = (hits_l1_fn is not None and l1_grid is not None and hits_l1_fn(pc.x, pc.y, -1, l1_grid, pad=3.5))
                if not hit_l1 and pc.z >= 6.0:
                    gz = carver.terrain_ground_z(pc.x, pc.y)
                    z0_p = min(-2.0, gz - 1.5) if gz <= 4.5 else min(pc.z - 2.0, gz - 1.5)
                    z1_p = pc.z - slab_d
                    if z1_p - z0_p >= 1.5:
                        add_pier_fn(bm_via, uv_via, pc.x, pc.y, z0_p, z1_p, radius=0.95, deck_right=rights_m[mi], deck_hw=half_span)
                        if bm_cbarr is not None and add_col_prism_fn is not None:
                            rad = 0.95
                            add_col_prism_fn(bm_cbarr, [[pc.x - rad, pc.y - rad], [pc.x + rad, pc.y - rad], [pc.x + rad, pc.y + rad], [pc.x - rad, pc.y + rad]], z0_p, z1_p)
                        if piers_out is not None:
                            piers_out.append({"x": round(pc.x, 2), "y": round(pc.y, 2), "z0": round(z0_p, 2), "z1": round(z1_p, 2), "r": 0.95})

            emitted += 1
        return emitted
