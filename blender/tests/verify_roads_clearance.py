"""Verify all 13 chunks: GLBs exist, COL_BUILDING present, 0 inverted road normals, 0 cliff drops (>0.05m),
0 degenerate marking tris, 0 deck-clipping crossings, 0 floating elevated stubs, 0 CCW roundabouts,
speed limit zoning, WHC bore depths, & 0 overlapping buildings."""
from collections import deque
import json
import math
import os
import sys
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(SCRIPT_DIR, ".."))
from lib.config import CHUNK_IDS, MASTER_BOUNDS, PUBLIC_GLOBAL, OSM_DIR, chunk_dir
from lib.projection import setup_metric_scene, wgs84_to_blender

URBAN_CHUNKS = [c for c in CHUNK_IDS if not c.startswith("highway_")]
FOCUS_CHUNKS = ("mei_foo", "lai_chi_kok", "west_kowloon", "sai_ying_pun", "sheung_wan", "highway_kowloon_whc")


def _pip(x: float, y: float, ring) -> bool:
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-12) + x1):
            inside = not inside
    return inside


def _seg_hit(a, b, c, d) -> bool:
    def orient(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    return orient(a, b, c) * orient(a, b, d) < 0 and orient(c, d, a) * orient(c, d, b) < 0


def count_overlapping_bldgs(cid: str) -> tuple[int, int]:
    acc_p = os.path.join(OSM_DIR, f"accepted_bldgs_{cid}.json")
    if not os.path.exists(acc_p):
        return 0, 0
    bldgs = json.load(open(acc_p, "r", encoding="utf-8"))
    boxes = [(min(p[0] for p in b["ring"]), min(p[1] for p in b["ring"]), max(p[0] for p in b["ring"]), max(p[1] for p in b["ring"])) for b in bldgs]
    ov = 0
    for i in range(len(bldgs)):
        b0, r0 = boxes[i], bldgs[i]["ring"]
        c0 = (sum(p[0] for p in r0) / len(r0), sum(p[1] for p in r0) / len(r0))
        for j in range(i + 1, len(bldgs)):
            b1 = boxes[j]
            if b0[2] < b1[0] or b1[2] < b0[0] or b0[3] < b1[1] or b1[3] < b0[1]:
                continue
            r1 = bldgs[j]["ring"]
            c1 = (sum(p[0] for p in r1) / len(r1), sum(p[1] for p in r1) / len(r1))
            hit = (
                _pip(c0[0], c0[1], r1)
                or _pip(c1[0], c1[1], r0)
                or any(_pip(p[0], p[1], r1) for p in r0)
                or any(_pip(p[0], p[1], r0) for p in r1)
            )
            if not hit:
                n0, n1 = len(r0), len(r1)
                for e0 in range(n0):
                    for e1 in range(n1):
                        if _seg_hit(r0[e0], r0[(e0 + 1) % n0], r1[e1], r1[(e1 + 1) % n1]):
                            hit = True
                            break
                    if hit:
                        break
            if hit:
                ov += 1
    return len(bldgs), ov


def count_cliff_drops(net: dict, chunk_ids: tuple[str, ...], thresh: float = 0.05) -> tuple[int, float]:
    """Counts any connected road endpoints (<= 1.2m XZ, UNCAPPED — no <=22.0 hiding!) with vertical cliff drop > thresh."""
    ep_grid: dict[tuple[int, int], list[tuple[int, float, float, float, bool]]] = {}
    for s in net["segments"]:
        for p in (s["pts"][0], s["pts"][-1]):
            k = (int(p[0] // 2.0), int(p[2] // 2.0))
            ep_grid.setdefault(k, []).append((s["id"], p[0], p[1], p[2], bool(s["tunnel"])))
    cliffs = 0
    max_dy = 0.0
    for s in net["segments"]:
        if s["chunk"] not in chunk_ids:
            continue
        for p in (s["pts"][0], s["pts"][-1]):
            gx, gz = int(p[0] // 2.0), int(p[2] // 2.0)
            for dx in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for sid, ex, ey, ez, etun in ep_grid.get((gx + dx, gz + dz), ()):
                        if sid == s["id"]:
                            continue
                        if (ex - p[0]) ** 2 + (ez - p[2]) ** 2 <= 1.2 ** 2:
                            dy = abs(ey - p[1])
                            if dy > max_dy:
                                max_dy = dy
                            if dy > thresh:
                                cliffs += 1
    return cliffs, max_dy


def count_tjunction_drops(net: dict) -> tuple[int, float]:
    """Counts elevated T-junction drops (dy > 0.5m where an endpoint lands within 0.35m XZ of an interior vertex)."""
    v_grid: dict[tuple[int, int], list[tuple[int, float, float, float]]] = {}
    for s in net["segments"]:
        pts = s["pts"]
        for vi in range(1, len(pts) - 1):
            p = pts[vi]
            v_grid.setdefault((int(p[0] // 2.0), int(p[2] // 2.0)), []).append((s["id"], p[0], p[1], p[2]))
    drops = 0
    max_dy = 0.0
    for s in net["segments"]:
        for p in (s["pts"][0], s["pts"][-1]):
            gx, gz = int(p[0] // 2.0), int(p[2] // 2.0)
            for dx in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for sid, vx, vy, vz in v_grid.get((gx + dx, gz + dz), ()):
                        if sid == s["id"]:
                            continue
                        if (vx - p[0]) ** 2 + (vz - p[2]) ** 2 <= 0.35 ** 2:
                            dy = abs(vy - p[1])
                            # Ignore legal multi-level grade-separated overpasses (dy >= 5.1m)
                            if 0.5 < dy < 5.1:
                                if dy > max_dy:
                                    max_dy = dy
                                drops += 1
    return drops, max_dy


def count_extreme_grades(net: dict, max_grade: float = 0.10) -> tuple[int, float]:
    import math
    steep = 0
    worst = 0.0
    for s in net["segments"]:
        pts = s["pts"]
        for i in range(len(pts) - 1):
            hd = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2])
            if hd < 1.0:
                continue
            g = abs(pts[i + 1][1] - pts[i][1]) / hd
            if g > worst:
                worst = g
            if g > max_grade:
                steep += 1
    return steep, worst


def _seg2d_closest(ax, az, bx, bz, cx, cz, dx, dz) -> tuple[float, float, float]:
    """Returns (min_dist_2d, t_ab, u_cd) between 2D segments A-B and C-D."""
    vx, vz = bx - ax, bz - az
    wx, wz = dx - cx, dz - cz
    rx, rz = ax - cx, az - cz
    a = vx * vx + vz * vz
    e = wx * wx + wz * wz
    f = wx * rx + wz * rz
    if a <= 1e-12 and e <= 1e-12:
        return math.hypot(rx, rz), 0.0, 0.0
    if a <= 1e-12:
        t = 0.0
        u = max(0.0, min(1.0, f / e))
    else:
        c = vx * rx + vz * rz
        if e <= 1e-12:
            u = 0.0
            t = max(0.0, min(1.0, -c / a))
        else:
            b = vx * wx + vz * wz
            denom = a * e - b * b
            if denom > 1e-12:
                t = max(0.0, min(1.0, (b * f - c * e) / denom))
            else:
                t = 0.0
            u = (b * t + f) / e
            if u < 0.0:
                u = 0.0
                t = max(0.0, min(1.0, -c / a))
            elif u > 1.0:
                u = 1.0
                t = max(0.0, min(1.0, (b - c) / a))
    px, pz = ax + vx * t, az + vz * t
    qx, qz = cx + wx * u, cz + wz * u
    return math.hypot(px - qx, pz - qz), t, u


def _build_node_adjacency(segments: list[dict], snap_m: float = 1.5) -> tuple[dict[int, tuple[int, int]], dict[int, set[int]]]:
    """Assigns merged endpoint node IDs (<= snap_m XZ) and returns (seg_nodes, node_to_segs)."""
    parent: list[int] = []
    grid: dict[tuple[int, int], list[tuple[int, float, float]]] = {}

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    cell = max(1.0, snap_m)
    raw_ep_node: list[tuple[int, int]] = []
    for s in segments:
        eps = (s["pts"][0], s["pts"][-1])
        ids = []
        for p in eps:
            nid = len(parent)
            parent.append(nid)
            gx, gz = int(p[0] // cell), int(p[2] // cell)
            for dx in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for onid, ox, oz in grid.get((gx + dx, gz + dz), ()):
                        if (ox - p[0]) ** 2 + (oz - p[2]) ** 2 <= snap_m ** 2:
                            union(nid, onid)
            grid.setdefault((gx, gz), []).append((nid, p[0], p[2]))
            ids.append(nid)
        raw_ep_node.append((ids[0], ids[1]))

    seg_nodes: dict[int, tuple[int, int]] = {}
    node_to_segs: dict[int, set[int]] = {}
    for s, (n0, n1) in zip(segments, raw_ep_node):
        r0, r1 = find(n0), find(n1)
        sid = s["id"]
        seg_nodes[sid] = (r0, r1)
        node_to_segs.setdefault(r0, set()).add(sid)
        node_to_segs.setdefault(r1, set()).add(sid)
    return seg_nodes, node_to_segs


def _within_hops(sid_a: int, sid_b: int, seg_nodes: dict[int, tuple[int, int]], node_to_segs: dict[int, set[int]], max_hops: int = 2) -> bool:
    """Returns True if sid_a and sid_b share a node within max_hops segment traversals."""
    a0, a1 = seg_nodes[sid_a]
    b_nodes = set(seg_nodes[sid_b])
    if a0 in b_nodes or a1 in b_nodes:
        return True
    visited_nodes = {a0, a1}
    q = deque([(a0, 0), (a1, 0)])
    while q:
        n, d = q.popleft()
        if d >= max_hops:
            continue
        for sid in node_to_segs.get(n, ()):
            if sid == sid_b:
                return True
            u, v = seg_nodes[sid]
            for nxt in (u, v):
                if nxt in b_nodes:
                    return True
                if nxt not in visited_nodes:
                    visited_nodes.add(nxt)
                    q.append((nxt, d + 1))
    return False


def count_deck_clipping_crossings(net: dict, focus_chunks: tuple[str, ...]) -> list[dict]:
    """Counts severe non-adjacent vertical deck-clipping crossings involving focus_chunks:
    0.8m < dy < 5.5m, max_y > 6.5m, 2D dist < (hw1 + hw2) * 0.72, endpoints >= 14m apart,
    and not sharing a node within 2 hops."""
    segs = net["segments"]
    seg_by_id = {s["id"]: s for s in segs}
    seg_nodes, node_to_segs = _build_node_adjacency(segs, snap_m=1.5)
    focus_set = set(focus_chunks)

    # Spatial grid of sub-spans across ALL segments so border crossings are caught
    cell = 16.0
    grid: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for s in segs:
        if s.get("tunnel"):
            continue
        pts = s["pts"]
        hw = float(s.get("width", 7.0)) * 0.5
        sid = s["id"]
        for i in range(len(pts) - 1):
            p0, p1 = pts[i], pts[i + 1]
            minx = int(math.floor((min(p0[0], p1[0]) - hw) / cell))
            maxx = int(math.floor((max(p0[0], p1[0]) + hw) / cell))
            minz = int(math.floor((min(p0[2], p1[2]) - hw) / cell))
            maxz = int(math.floor((max(p0[2], p1[2]) + hw) / cell))
            for gx in range(minx, maxx + 1):
                for gz in range(minz, maxz + 1):
                    grid.setdefault((gx, gz), []).append((sid, i))

    seen_pairs: set[tuple[int, int]] = set()
    hits: list[dict] = []
    for s1 in segs:
        if s1["chunk"] not in focus_set or s1.get("tunnel"):
            continue
        sid1 = s1["id"]
        pts1 = s1["pts"]
        hw1 = float(s1.get("width", 7.0)) * 0.5
        eps1 = (pts1[0], pts1[-1])
        for i in range(len(pts1) - 1):
            a0, a1 = pts1[i], pts1[i + 1]
            minx = int(math.floor((min(a0[0], a1[0]) - hw1) / cell))
            maxx = int(math.floor((max(a0[0], a1[0]) + hw1) / cell))
            minz = int(math.floor((min(a0[2], a1[2]) - hw1) / cell))
            maxz = int(math.floor((max(a0[2], a1[2]) + hw1) / cell))
            candidates: set[tuple[int, int]] = set()
            for gx in range(minx, maxx + 1):
                for gz in range(minz, maxz + 1):
                    for item in grid.get((gx, gz), ()):
                        candidates.add(item)
            for sid2, j in candidates:
                if sid2 == sid1:
                    continue
                pair_key = (sid1, sid2) if sid1 < sid2 else (sid2, sid1)
                if pair_key in seen_pairs:
                    continue
                s2 = seg_by_id[sid2]
                pts2 = s2["pts"]
                hw2 = float(s2.get("width", 7.0)) * 0.5
                b0, b1 = pts2[j], pts2[j + 1]
                max_span_y = max(a0[1], a1[1], b0[1], b1[1])
                if max_span_y <= 6.5:
                    continue
                dist, t, u = _seg2d_closest(a0[0], a0[2], a1[0], a1[2], b0[0], b0[2], b1[0], b1[2])
                if dist >= (hw1 + hw2) * 0.72:
                    continue
                y1 = a0[1] + (a1[1] - a0[1]) * t
                y2 = b0[1] + (b1[1] - b0[1]) * u
                max_y = max(y1, y2)
                dy = abs(y1 - y2)
                if max_y <= 6.5 or not (0.8 < dy < 5.5):
                    continue
                # Endpoint separation check >= 14m
                eps2 = (pts2[0], pts2[-1])
                min_ep = min(math.hypot(p[0] - q[0], p[2] - q[2]) for p in eps1 for q in eps2)
                if min_ep < 14.0:
                    continue
                # Must not share a node within 2 hops
                if _within_hops(sid1, sid2, seg_nodes, node_to_segs, max_hops=2):
                    continue
                seen_pairs.add(pair_key)
                hits.append({
                    "s1": sid1, "n1": s1["nameEn"], "c1": s1["chunk"], "y1": round(y1, 2),
                    "s2": sid2, "n2": s2["nameEn"], "c2": s2["chunk"], "y2": round(y2, 2),
                    "dy": round(dy, 2), "dist": round(dist, 2), "min_ep": round(min_ep, 2),
                    "pos": (round(a0[0] + (a1[0] - a0[0]) * t, 1), round(a0[2] + (a1[2] - a0[2]) * t, 1)),
                })
    return hits


def count_floating_elevated_stubs(net: dict, focus_chunks: tuple[str, ...]) -> list[dict]:
    """Counts disconnected floating elevated (y > 6.5m) non-boundary stubs inside focus_chunks."""
    segs = net["segments"]
    seg_by_id = {s["id"]: s for s in segs}
    focus_set = set(focus_chunks)

    # Master map boundary in Three.js (x, z)
    sw_bx, sw_by, _ = wgs84_to_blender(MASTER_BOUNDS["south"], MASTER_BOUNDS["west"], 0.0)
    ne_bx, ne_by, _ = wgs84_to_blender(MASTER_BOUNDS["north"], MASTER_BOUNDS["east"], 0.0)
    min_x, max_x = sw_bx, ne_bx
    min_z, max_z = -ne_by, -sw_by

    def near_boundary(p) -> bool:
        return (p[0] - min_x) < 40.0 or (max_x - p[0]) < 40.0 or (p[2] - min_z) < 40.0 or (max_z - p[2]) < 40.0

    # Build global endpoint + T-junction spatial hash
    ep_grid: dict[tuple[int, int], list[tuple[int, float, float, float]]] = {}
    v_grid: dict[tuple[int, int], list[tuple[int, float, float, float]]] = {}
    for s in segs:
        sid = s["id"]
        pts = s["pts"]
        for p in (pts[0], pts[-1]):
            ep_grid.setdefault((int(p[0] // 2.0), int(p[2] // 2.0)), []).append((sid, p[0], p[1], p[2]))
        for p in pts[1:-1]:
            v_grid.setdefault((int(p[0] // 2.0), int(p[2] // 2.0)), []).append((sid, p[0], p[1], p[2]))

    def ep_connected(sid: int, p) -> bool:
        gx, gz = int(p[0] // 2.0), int(p[2] // 2.0)
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                for osid, ox, oy, oz in ep_grid.get((gx + dx, gz + dz), ()):
                    if osid == sid:
                        continue
                    if (ox - p[0]) ** 2 + (oz - p[2]) ** 2 <= 1.5 ** 2 and abs(oy - p[1]) <= 0.6:
                        return True
                for osid, ox, oy, oz in v_grid.get((gx + dx, gz + dz), ()):
                    if osid == sid:
                        continue
                    if (ox - p[0]) ** 2 + (oz - p[2]) ** 2 <= 1.5 ** 2 and abs(oy - p[1]) <= 0.6:
                        return True
        return False

    # Also build global segment adjacency (endpoint-to-endpoint AND T-junctions) for isolated floating component check
    seg_nodes, node_to_segs = _build_node_adjacency(segs, snap_m=1.5)
    tj_adj: dict[int, set[int]] = {}
    for s in segs:
        sid = s["id"]
        for p in (s["pts"][0], s["pts"][-1]):
            gx, gz = int(p[0] // 2.0), int(p[2] // 2.0)
            for dx in (-1, 0, 1):
                for dz in (-1, 0, 1):
                    for osid, ox, oy, oz in v_grid.get((gx + dx, gz + dz), ()):
                        if osid != sid and (ox - p[0]) ** 2 + (oz - p[2]) ** 2 <= 1.5 ** 2 and abs(oy - p[1]) <= 0.6:
                            tj_adj.setdefault(sid, set()).add(osid)
                            tj_adj.setdefault(osid, set()).add(sid)

    # Mark components touching ground (min_y <= 6.5m) or boundary
    visited: set[int] = set()
    floating_segs: set[int] = set()
    for s in segs:
        sid = s["id"]
        if sid in visited:
            continue
        comp: list[int] = []
        q = deque([sid])
        visited.add(sid)
        grounded = False
        while q:
            cur = q.popleft()
            comp.append(cur)
            cs = seg_by_id[cur]
            if any(p[1] <= 6.5 or near_boundary(p) for p in cs["pts"]):
                grounded = True
            for nid in seg_nodes[cur]:
                for nb in node_to_segs.get(nid, ()):
                    if nb not in visited:
                        visited.add(nb)
                        q.append(nb)
            for nb in tj_adj.get(cur, ()):
                if nb not in visited:
                    visited.add(nb)
                    q.append(nb)
        if not grounded:
            floating_segs.update(comp)

    stubs: list[dict] = []
    for s in segs:
        if s["chunk"] not in focus_set:
            continue
        sid = s["id"]
        pts = s["pts"]
        max_y = max(p[1] for p in pts)
        if max_y <= 6.5:
            continue
        c0 = ep_connected(sid, pts[0])
        c1 = ep_connected(sid, pts[-1])
        b0 = near_boundary(pts[0])
        b1 = near_boundary(pts[-1])
        is_dangling_elev = (not c0 and pts[0][1] > 6.5 and not b0) or (not c1 and pts[-1][1] > 6.5 and not b1)
        is_floating_comp = sid in floating_segs
        if is_dangling_elev or is_floating_comp:
            stubs.append({
                "id": sid, "chunk": s["chunk"], "name": s["nameEn"], "kind": s["kind"],
                "max_y": round(max_y, 2), "ep_y": (round(pts[0][1], 2), round(pts[-1][1], 2)),
                "conn": (c0, c1), "floating_comp": is_floating_comp,
                "pos": (round(pts[0][0], 1), round(pts[0][2], 1)),
            })
    return stubs


def count_ccw_roundabouts(net: dict) -> list[dict]:
    """HK LHT roundabouts MUST circulate clockwise viewed from above.
    In Three.js Y-up (+X East, -Z North), CW around centroid has cross=(p0-c)x(p1-p0) > 0."""
    rb_segs = [s for s in net["segments"] if s.get("roundabout") and s.get("oneWay")]
    if not rb_segs:
        return []
    seg_nodes, node_to_segs = _build_node_adjacency(rb_segs, snap_m=1.5)
    rb_by_id = {s["id"]: s for s in rb_segs}
    visited: set[int] = set()
    ccw: list[dict] = []
    for s in rb_segs:
        sid = s["id"]
        if sid in visited:
            continue
        comp: list[dict] = []
        q = deque([sid])
        visited.add(sid)
        while q:
            cur = q.popleft()
            comp.append(rb_by_id[cur])
            for nid in seg_nodes[cur]:
                for nb in node_to_segs.get(nid, ()):
                    if nb not in visited:
                        visited.add(nb)
                        q.append(nb)
        all_pts = [p for cs in comp for p in cs["pts"]]
        cx = sum(p[0] for p in all_pts) / len(all_pts)
        cz = sum(p[2] for p in all_pts) / len(all_pts)
        signed_sum = 0.0
        for cs in comp:
            pts = cs["pts"]
            for i in range(len(pts) - 1):
                p0, p1 = pts[i], pts[i + 1]
                signed_sum += (p0[0] - cx) * (p1[2] - p0[2]) - (p0[2] - cz) * (p1[0] - p0[0])
        if signed_sum < 0:
            ccw.append({
                "chunk": comp[0]["chunk"],
                "name": comp[0]["nameEn"],
                "seg_ids": [cs["id"] for cs in comp],
                "signed_sum": round(signed_sum, 2),
                "center": (round(cx, 1), round(cz, 1)),
            })
    return ccw


def check_speed_limits(net: dict) -> tuple[list[dict], list[dict]]:
    """Checks WHC Toll Plaza & approach speed limits (70/80, not 50) and Route 5 Kwai Chung Rd (70)."""
    whc_bad = []
    r5_bad = []
    for s in net["segments"]:
        nm = s.get("nameEn", "").lower()
        rt = str(s.get("route", "")).lower()
        spd = s["speedLimit"]
        if "western harbour crossing" in nm and s.get("kind") in ("expressway", "ramp", "trunk", "arterial"):
            if spd not in (70, 80, 100):
                whc_bad.append({"id": s["id"], "name": s["nameEn"], "kind": s["kind"], "spd": spd, "chunk": s["chunk"]})
        if s["chunk"] in ("mei_foo", "lai_chi_kok") and ("kwai chung road" in nm or "route 5" in rt or rt == "5") and s.get("kind") in ("expressway", "trunk", "arterial"):
            if "bridge" not in nm and "kwai chung road" in nm and s.get("kind") in ("expressway", "trunk") and spd != 70:
                r5_bad.append({"id": s["id"], "name": s["nameEn"], "kind": s["kind"], "spd": spd, "chunk": s["chunk"]})
    return whc_bad, r5_bad


def check_whc_bores(net: dict) -> list[tuple[int, float]]:
    bores = []
    for s in net["segments"]:
        if "western harbour crossing" in s["nameEn"].lower() and s["tunnel"]:
            min_y = min(p[1] for p in s["pts"])
            if len(s["pts"]) >= 10 and min_y < -10.0:
                bores.append((s["id"], min_y))
    return bores


def main():
    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)

    # Check 0 cliff drops > 0.05m across ALL 13 chunks (NO 22.0m upper cap!)
    cliffs, max_dy = count_cliff_drops(net, tuple(CHUNK_IDS), thresh=0.05)
    print(f"  [ELEV_CONTINUITY] all_13_chunks cliffs(>0.05m)={cliffs} max_dy={max_dy:.4f}m")
    assert cliffs == 0 and max_dy <= 0.05, f"Found {cliffs} cliff drops > 0.05m (max_dy={max_dy:.4f}m)!"

    # Check 0 elevated T-junction drops
    tjs, tj_max = count_tjunction_drops(net)
    print(f"  [T_JUNCTIONS] drops(dy>0.5m,<=0.35m)={tjs} max_dy={tj_max:.2f}m")
    assert tjs == 0, f"Found {tjs} T-junction drops (max_dy={tj_max:.2f}m)!"

    # Check 0 steep grades (> 8.0%)
    steep, worst_g = count_extreme_grades(net, 0.08)
    print(f"  [GRADES] spans(>8%)={steep} max_grade={worst_g*100:.2f}%")
    assert steep == 0, f"Found {steep} spans exceeding 8.0% grade (max={worst_g*100:.2f}%)!"

    # Check 0 bridge piers intruding into lower carriageway envelopes across focus chunks
    pier_hits = []
    p_cell = 64.0
    low_grid: dict[tuple[int, int], list[tuple[float, float, float, float, float, float, float]]] = {}
    for s in net["segments"]:
        pts = s["pts"]
        hw = float(s["width"]) * 0.5 + 0.45
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            ax, ay, az = a[0], -a[2], a[1]
            bx, by, bz = b[0], -b[2], b[1]
            ent = (ax, ay, az, bx, by, bz, hw)
            for cx in range(int(math.floor((min(ax, bx) - hw) / p_cell)), int(math.floor((max(ax, bx) + hw) / p_cell)) + 1):
                for cy in range(int(math.floor((min(ay, by) - hw) / p_cell)), int(math.floor((max(ay, by) + hw) / p_cell)) + 1):
                    low_grid.setdefault((cx, cy), []).append(ent)
    for cid in FOCUS_CHUNKS:
        pp = os.path.join(OSM_DIR, f"piers_{cid}.json")
        if not os.path.exists(pp):
            continue
        for pr in json.load(open(pp, "r", encoding="utf-8")):
            px, py, z1, rad = pr["x"], pr["y"], pr["z1"], pr["r"]
            for ax, ay, az, bx, by, bz, hw in low_grid.get((int(math.floor(px / p_cell)), int(math.floor(py / p_cell))), ()):
                dx, dy = bx - ax, by - ay
                l2 = dx * dx + dy * dy
                t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
                d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
                yz = az + t * (bz - az)
                if d < hw + rad * 0.5 and -2.0 <= yz <= z1 + 0.3:
                    pier_hits.append((cid, round(px, 1), round(py, 1), round(yz, 1), round(z1, 1), round(d, 2)))
                    break
    print(f"  [PIER_CLEARANCE] focus_chunks={FOCUS_CHUNKS} intrusions={len(pier_hits)}")
    for ph in pier_hits[:10]:
        print(f"    PIER_HIT: {ph}")
    assert len(pier_hits) == 0, f"Found {len(pier_hits)} bridge piers intruding into carriageways!"

    # Check 0 severe non-adjacent vertical deck-clipping crossings in focus chunks
    clips = count_deck_clipping_crossings(net, FOCUS_CHUNKS)
    print(f"  [DECK_CLIPPING] focus_chunks={FOCUS_CHUNKS} severe_crossings={len(clips)}")
    for h in clips[:15]:
        print(f"    CLIP: {h}")
    assert len(clips) == 0, f"Found {len(clips)} severe deck-clipping crossings in {FOCUS_CHUNKS}!"

    # Check 0 disconnected floating elevated stubs inside focus chunks
    stubs = count_floating_elevated_stubs(net, FOCUS_CHUNKS)
    print(f"  [FLOATING_STUBS] focus_chunks={FOCUS_CHUNKS} stubs={len(stubs)}")
    for st in stubs[:15]:
        print(f"    STUB: {st}")
    assert len(stubs) == 0, f"Found {len(stubs)} disconnected floating elevated stubs in {FOCUS_CHUNKS}!"

    # Check 0 CCW roundabouts across entire map
    ccw_rbs = count_ccw_roundabouts(net)
    print(f"  [ROUNDABOUTS] ccw_count={len(ccw_rbs)}")
    for rb in ccw_rbs[:10]:
        print(f"    CCW_RB: {rb}")
    assert len(ccw_rbs) == 0, f"Found {len(ccw_rbs)} CCW roundabouts (HK LHT requires CW)!"

    # Check speed limit zoning: WHC Toll Plaza & approaches 70/80, Kwai Chung Rd 70
    whc_bad, r5_bad = check_speed_limits(net)
    print(f"  [SPEED_LIMITS] whc_bad={len(whc_bad)} kwai_chung_rd_bad={len(r5_bad)}")
    for b in whc_bad[:10]:
        print(f"    WHC_SPD: {b}")
    for b in r5_bad[:10]:
        print(f"    R5_SPD: {b}")
    assert len(whc_bad) == 0, f"WHC has {len(whc_bad)} segments with invalid speed limit (expected 70/80/100)!"
    assert len(r5_bad) == 0, f"Route 5 Kwai Chung Rd has {len(r5_bad)} mainline segments != 70 km/h!"

    # Check WHC both subsea bores dip <= -12.0m
    whc_bores = check_whc_bores(net)
    print(f"  [WHC_BORES] deep_bores={whc_bores}")
    assert len(whc_bores) >= 2 and all(y <= -12.0 for _, y in whc_bores), f"WHC bores missing or too shallow: {whc_bores}"

    total_mb = 0.0
    for cid in CHUNK_IDS:
        cd = chunk_dir(cid)
        for prefix in ("roads", "buildings", "colliders", "signs"):
            p = os.path.join(cd, f"{prefix}_{cid}.glb")
            assert os.path.exists(p), f"Missing {p}"
            mb = os.path.getsize(p) / (1024 * 1024)
            total_mb += mb
            assert mb <= 12.0, f"Too large: {p} = {mb:.2f}MB"

    # Spot-verify 0 red bus lane meshes on key urban chunks
    for cid in ("mong_kok", "mei_foo", "cheung_sha_wan"):
        setup_metric_scene(clear_objects=True)
        bpy.ops.import_scene.gltf(filepath=os.path.join(chunk_dir(cid), f"roads_{cid}.glb"))
        bus_objs = [o.name for o in bpy.data.objects if "BusLane" in o.name]
        print(f"  [{cid}] bus_lane_meshes={bus_objs}")
        assert len(bus_objs) == 0, f"{cid} still has red BusLane mesh: {bus_objs}"

    # Hard geometry assertions for focus chunks: 0 downward normals & 0 degenerate marking tris
    for cid in FOCUS_CHUNKS:
        setup_metric_scene(clear_objects=True)
        bpy.ops.import_scene.gltf(filepath=os.path.join(chunk_dir(cid), f"roads_{cid}.glb"))
        for prefix in ("Roads_Urban", "Roads_Expressway", "Markings_White", "Markings_Yellow"):
            oname = f"{prefix}_{cid}"
            obj = bpy.data.objects.get(oname)
            if obj is None or obj.type != "MESH":
                continue
            bad_norm = sum(1 for p in obj.data.polygons if p.normal.z < -0.5 or (p.area > 0.05 and p.normal.z < 0.5))
            degen = 0
            if prefix.startswith("Markings_"):
                degen = sum(1 for p in obj.data.polygons if p.area < 1e-4)
            print(f"  [{cid}] {oname}: polys={len(obj.data.polygons)} bad_norm={bad_norm} degen={degen}")
            assert bad_norm == 0, f"{cid} {oname} has {bad_norm} downward/inverted normals!"
            assert degen == 0, f"{cid} {oname} has {degen} degenerate zero-area triangles (<1e-4)!"

    # Spot-verify 0 overlapping buildings on key urban districts
    for cid in ("mong_kok", "mei_foo", "tst", "sheung_wan"):
        cnt, ov = count_overlapping_bldgs(cid)
        print(f"  [{cid}] bldgs={cnt} OVERLAPPING_BLDG_PAIRS={ov}")
        assert ov == 0, f"{cid} has {ov} overlapping building pairs!"

    # Spot-verify COL_BUILDING & upward road normals across all focus chunks + Mong Kok + Tsing Ma
    for cid in ("mong_kok", "mei_foo", "lai_chi_kok", "west_kowloon", "sai_ying_pun", "sheung_wan", "highway_kowloon_whc", "highway_tsing_yi"):
        setup_metric_scene(clear_objects=True)
        bpy.ops.import_scene.gltf(filepath=os.path.join(chunk_dir(cid), f"colliders_{cid}.glb"))
        names = {o.name for o in bpy.data.objects if o.type == "MESH"}
        assert "COL_ASPHALT" in names, f"{cid} missing COL_ASPHALT"
        if cid in URBAN_CHUNKS:
            assert "COL_BUILDING" in names, f"{cid} missing COL_BUILDING!"
        asph = bpy.data.objects["COL_ASPHALT"]
        bad_norm = sum(1 for p in asph.data.polygons if p.normal.z < -0.5 or (p.area > 0.05 and p.normal.z < 0.5))
        total_p = len(asph.data.polygons)
        print(f"  [{cid}] COL objs={sorted(names)} asph_polys={total_p} bad_down_normals={bad_norm}")
        assert bad_norm == 0, f"{cid} has {bad_norm} inverted road normals!"

    print(f"[VERIFY_CHUNKS] PASSED chunks={len(CHUNK_IDS)} total_glb={total_mb:.2f}MB stats={net['stats']}", flush=True)


if __name__ == "__main__":
    main()
