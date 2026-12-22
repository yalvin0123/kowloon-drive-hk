"""Shared HK hillside terrain field, road cut-and-fill carver & tunnel portal throat mask.

Used by:
  - blender/build_global_backdrop.py  (adaptive carved HK_Hills_Backdrop mesh)
  - blender/build_chunk_roads.py      (cut-and-fill retaining walls + deeply grounded piers)
  - blender/build_chunk_colliders.py  (matching retaining wall colliders)
  - blender/build_mei_foo_hero.py     (grounded piers + cut/fill walls for hero interchange)
  - blender/tests/verify_solid_decks_and_terrain.py (automated clearance audit)
"""
from __future__ import annotations

import math
from lib.projection import wgs84_to_blender

# (name, lat, lon, rx, ry, height, phase)
HILLS_SPEC = [
    ("Victoria Peak",  22.2720, 114.1460, 2700.0, 1450.0, 540.0, 0.2),
    ("Mount Davis",    22.2760, 114.1220, 1550.0, 1050.0, 365.0, 1.1),
    ("Lion Rock",      22.3560, 114.1865, 2250.0, 1250.0, 495.0, 2.0),
    ("Beacon Hill",    22.3600, 114.1550, 1850.0, 1120.0, 370.0, 2.9),
    ("Tsing Yi Peak",  22.3400, 114.0980, 1450.0, 1750.0, 325.0, 0.7),
    ("Lai King Hill",  22.3575, 114.1280, 1050.0,  680.0, 210.0, 1.8),
    ("Ma Wan/Lantau",  22.3480, 114.0550, 1900.0, 1300.0, 315.0, 3.5),
]

_HILL_CENTERS: list[tuple[str, float, float, float, float, float, float]] | None = None


def _get_hills() -> list[tuple[str, float, float, float, float, float, float]]:
    global _HILL_CENTERS
    if _HILL_CENTERS is None:
        _HILL_CENTERS = []
        for name, lat, lon, rx, ry, h, phase in HILLS_SPEC:
            cx, cy, _ = wgs84_to_blender(lat, lon, 0.0)
            _HILL_CENTERS.append((name, cx, cy, rx, ry, h, phase))
    return _HILL_CENTERS


def get_hills_union_bbox(pad: float = 120.0) -> tuple[float, float, float, float]:
    """Returns (min_x, min_y, max_x, max_y) enclosing all 7 hills with ridge modulation."""
    min_x = min_y = 1e9
    max_x = max_y = -1e9
    max_rm = 1.34  # 1 + 0.16 + 0.10 + 0.06 + margin
    for _name, cx, cy, rx, ry, _h, _phase in _get_hills():
        min_x = min(min_x, cx - rx * max_rm - pad)
        max_x = max(max_x, cx + rx * max_rm + pad)
        min_y = min(min_y, cy - ry * max_rm - pad)
        max_y = max(max_y, cy + ry * max_rm + pad)
    return min_x, min_y, max_x, max_y


def raw_hill_z(x: float, y: float) -> float:
    """Uncarved analytical HK mountain heightfield in Blender Z-up meters."""
    best = -2.5
    for _name, cx, cy, rx, ry, h, phase in _get_hills():
        dx = x - cx
        dy = y - cy
        # Fast bounding cull before atan2/trig
        if abs(dx) > rx * 1.34 or abs(dy) > ry * 1.34:
            continue
        a = math.atan2(dy, dx)
        rm = (
            1.0
            + 0.16 * math.sin(a * 2.0 + phase)
            + 0.10 * math.cos(a * 3.0 - phase * 0.7)
            + 0.06 * math.sin(a * 5.0 + phase * 1.3)
        )
        frac = math.hypot(dx / (rx * rm), dy / (ry * rm))
        if frac < 1.0:
            em = 1.0 + 0.14 * math.sin(a * 3.0 + phase + frac * 1.5)
            z = h * ((1.0 - frac) ** 1.38) * em
            if z > best:
                best = z
    return best


def _closest_pt_on_span(
    x: float, y: float, ax: float, ay: float, az: float, bx: float, by: float, bz: float
) -> tuple[float, float]:
    """Returns (distance_2d, interpolated_z) from (x, y) to 2D span A->B."""
    dx = bx - ax
    dy = by - ay
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 < 1e-6 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
    px = ax + t * dx
    py = ay + t * dy
    pz = az + t * (bz - az)
    return math.hypot(x - px, y - py), pz


class TerrainCarver:
    """Spatial index of open-air roads & true tunnel portals for hillside carving."""

    BENCH_PAD_M = 3.5
    SLOPE_RUN_M = 45.0
    SLOPE_RATIO = 0.62
    CLEAR_UNDER_ROAD_M = 0.45

    def __init__(self, net: dict, cell: float = 64.0):
        self.cell = cell
        # (ax, ay, az, bx, by, bz, hw)
        self.span_grid: dict[tuple[int, int], list[tuple[float, float, float, float, float, float, float]]] = {}
        # (px, py, pz, tx_in, ty_in, hw)
        self.portals: list[tuple[float, float, float, float, float, float]] = []
        self.portal_grid: dict[tuple[int, int], list[tuple[float, float, float, float, float, float]]] = {}
        self.near_grid: set[tuple[int, int]] = set()
        self.tight_grid: set[tuple[int, int]] = set()

        segs = net.get("segments", [])
        tun_ep_grid: dict[tuple[int, int], list[tuple[int, float, float]]] = {}
        for s in segs:
            if s.get("tunnel"):
                sid = s["id"]
                for ep in (s["pts"][0], s["pts"][-1]):
                    ex, ey = ep[0], -ep[2]
                    tun_ep_grid.setdefault((int(math.floor(ex / 2.0)), int(math.floor(ey / 2.0))), []).append((sid, ex, ey))

        def _is_true_portal(ex: float, ey: float, self_id: int) -> bool:
            gx, gy = int(math.floor(ex / 2.0)), int(math.floor(ey / 2.0))
            for dx_c in (-1, 0, 1):
                for dy_c in (-1, 0, 1):
                    for oid, ox, oy in tun_ep_grid.get((gx + dx_c, gy + dy_c), ()):
                        if oid != self_id and math.hypot(ex - ox, ey - oy) <= 1.5:
                            return False
            return True

        reach = self.BENCH_PAD_M + self.SLOPE_RUN_M
        for s in segs:
            pts = s["pts"]
            if len(pts) < 2:
                continue
            hw = float(s["width"]) * 0.5
            if s.get("tunnel"):
                sid = s["id"]
                for ep_i, nxt_i in ((0, 1), (-1, -2)):
                    ex, ey, ez = pts[ep_i][0], -pts[ep_i][2], pts[ep_i][1]
                    if not _is_true_portal(ex, ey, sid):
                        continue
                    nx, ny = pts[nxt_i][0], -pts[nxt_i][2]
                    dx, dy = nx - ex, ny - ey
                    ln = math.hypot(dx, dy)
                    if ln < 1e-4:
                        continue
                    tx, ty = dx / ln, dy / ln
                    prec = (ex, ey, ez, tx, ty, hw)
                    self.portals.append(prec)
                    prad = hw + 36.0
                    c0x = int(math.floor((ex - prad) / cell))
                    c1x = int(math.floor((ex + prad) / cell))
                    c0y = int(math.floor((ey - prad) / cell))
                    c1y = int(math.floor((ey + prad) / cell))
                    for cx in range(c0x, c1x + 1):
                        for cy in range(c0y, c1y + 1):
                            self.portal_grid.setdefault((cx, cy), []).append(prec)
                            self.near_grid.add((cx, cy))
                            self.tight_grid.add((cx, cy))
                continue

            # Open-air road span indexing
            for i in range(len(pts) - 1):
                ax, az, ay = pts[i][0], pts[i][1], -pts[i][2]
                bx, bz, by = pts[i + 1][0], pts[i + 1][1], -pts[i + 1][2]
                ent = (ax, ay, az, bx, by, bz, hw)
                m = hw + reach
                c0x = int(math.floor((min(ax, bx) - m) / cell))
                c1x = int(math.floor((max(ax, bx) + m) / cell))
                c0y = int(math.floor((min(ay, by) - m) / cell))
                c1y = int(math.floor((max(ay, by) + m) / cell))
                for cx in range(c0x, c1x + 1):
                    for cy in range(c0y, c1y + 1):
                        self.span_grid.setdefault((cx, cy), []).append(ent)
                        self.tight_grid.add((cx, cy))
                # Broader 160m cell flag for mid-level 30m quadtree refinement
                m_near = hw + 160.0
                n0x = int(math.floor((min(ax, bx) - m_near) / cell))
                n1x = int(math.floor((max(ax, bx) + m_near) / cell))
                n0y = int(math.floor((min(ay, by) - m_near) / cell))
                n1y = int(math.floor((max(ay, by) + m_near) / cell))
                for cx in range(n0x, n1x + 1):
                    for cy in range(n0y, n1y + 1):
                        self.near_grid.add((cx, cy))

    def cell_has_road_near(self, x0: float, y0: float, x1: float, y1: float, margin: float = 160.0) -> bool:
        cell = self.cell
        c0x = int(math.floor((x0 - margin) / cell))
        c1x = int(math.floor((x1 + margin) / cell))
        c0y = int(math.floor((y0 - margin) / cell))
        c1y = int(math.floor((y1 + margin) / cell))
        for cx in range(c0x, c1x + 1):
            for cy in range(c0y, c1y + 1):
                if (cx, cy) in self.near_grid:
                    return True
        return False

    def cell_has_road_tight(self, x0: float, y0: float, x1: float, y1: float, margin: float = 48.0) -> bool:
        cell = self.cell
        c0x = int(math.floor((x0 - margin) / cell))
        c1x = int(math.floor((x1 + margin) / cell))
        c0y = int(math.floor((y0 - margin) / cell))
        c1y = int(math.floor((y1 + margin) / cell))
        for cx in range(c0x, c1x + 1):
            for cy in range(c0y, c1y + 1):
                if (cx, cy) in self.tight_grid:
                    return True
        return False

    def carved_hill_z(self, x: float, y: float) -> float:
        """Returns hillside Z strictly flattened below open-air roads with smooth embankment slopes."""
        h = raw_hill_z(x, y)
        if h <= 3.2:
            return h
        gx = int(math.floor(x / self.cell))
        gy = int(math.floor(y / self.cell))
        entries = self.span_grid.get((gx, gy))
        if entries:
            cap = h
            bp = self.BENCH_PAD_M
            sr = self.SLOPE_RUN_M
            srat = self.SLOPE_RATIO
            clr = self.CLEAR_UNDER_ROAD_M
            for ax, ay, az, bx, by, bz, hw in entries:
                d, rz = _closest_pt_on_span(x, y, ax, ay, az, bx, by, bz)
                d_out = d - (hw + bp)
                if d_out <= 0.0:
                    c_loc = rz - clr
                    if c_loc < cap:
                        cap = c_loc
                elif d_out < sr:
                    c_loc = (rz - clr) + d_out * srat
                    if c_loc < cap:
                        cap = c_loc
            h = cap
        # Gently keep tunnel approach mouth clear right in front of portals
        p_entries = self.portal_grid.get((gx, gy))
        if p_entries:
            for px, py, pz, tx, ty, hw in p_entries:
                dx, dy = x - px, y - py
                along = dx * tx + dy * ty
                lat = abs(-dx * ty + dy * tx)
                if -26.0 <= along <= 0.0 and lat < hw + 18.0:
                    d_lat = max(0.0, lat - (hw + 3.0))
                    c_loc = (pz - self.CLEAR_UNDER_ROAD_M) + d_lat * 0.65
                    if c_loc < h:
                        h = c_loc
        return h

    def in_portal_throat(self, x: float, y: float, z: float) -> bool:
        """True if (x, y, z) lies inside a true tunnel portal hollow cutout."""
        gx = int(math.floor(x / self.cell))
        gy = int(math.floor(y / self.cell))
        for px, py, pz, tx, ty, hw in self.portal_grid.get((gx, gy), ()):
            dx, dy = x - px, y - py
            along = dx * tx + dy * ty
            lat = abs(-dx * ty + dy * tx)
            if -8.0 <= along <= 22.0 and lat <= hw + 2.0 and z < pz + 7.4:
                return True
        return False

    def max_allowed_z_under_roads(self, x: float, y: float, extra_pad: float = 2.5, clear_m: float = 0.45) -> float | None:
        """Returns min(road_z - clear_m) if (x, y) overlaps any open-air road within extra_pad, else None."""
        gx = int(math.floor(x / self.cell))
        gy = int(math.floor(y / self.cell))
        best = None
        for ax, ay, az, bx, by, bz, hw in self.span_grid.get((gx, gy), ()):
            d, rz = _closest_pt_on_span(x, y, ax, ay, az, bx, by, bz)
            if d <= hw + extra_pad:
                c = rz - clear_m
                if best is None or c < best:
                    best = c
        return best

    def terrain_ground_z(self, x: float, y: float) -> float:
        """Conservative ground elevation for grounding bridge piers."""
        hz = self.carved_hill_z(x, y)
        return max(0.0, hz)

    def needs_cut_wall(self, x: float, y: float, road_z: float) -> float:
        """Returns required concrete cut-and-fill retaining wall height above road_z, or 0.0."""
        rh = raw_hill_z(x, y)
        if rh <= road_z + 2.0:
            return 0.0
        ch = self.carved_hill_z(x, y)
        if ch <= road_z + 0.8:
            return 0.0
        return min(8.0, max(2.2, ch - road_z + 0.6))
