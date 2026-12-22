"""Build authoritative multi-level HK LHT road graph from real Geofabrik OSM data.

Inputs:
  assets/osm/hk_corridor_osm.json
Outputs:
  public/assets/global/road_network.json   (full bilingual L0-L3 graph + junctions + mergeNodes + speed cameras)
  public/assets/global/road_minimap.json   (compact 2D spatial tile index for 30 Hz Canvas2D minimap)

Coordinate convention in output JSON (glTF / Three.js Y-up, exported 1:1 metric):
  Origin: 22.315°N, 114.165°E
  +X = East, +Y = Elevation MSL (m), -Z = North
"""
import heapq
import json
import math
import os
import sys
from collections import defaultdict

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import (
    CHUNK_META,
    MASTER_BOUNDS,
    OSM_ROADS_JSON,
    PUBLIC_GLOBAL,
    assign_chunk,
)
from lib.projection import ORIGIN_LAT, ORIGIN_LON, blender_to_three, wgs84_to_blender

NETWORK_OUT = os.path.join(PUBLIC_GLOBAL, "road_network.json")
MINIMAP_OUT = os.path.join(PUBLIC_GLOBAL, "road_minimap.json")

# Highway class metadata: (default_lanes, lane_width_m, default_speed_kmh, kind)
HW_DEFAULTS = {
    "motorway":       (3, 3.6, 100, "expressway"),
    "motorway_link":  (2, 3.5, 70,  "ramp"),
    "trunk":          (3, 3.5, 80,  "trunk"),
    "trunk_link":     (2, 3.4, 70,  "ramp"),
    "primary":        (2, 3.35, 50, "arterial"),
    "primary_link":   (1, 3.3, 50,  "ramp"),
    "secondary":      (2, 3.25, 50, "secondary"),
    "secondary_link": (1, 3.2, 50,  "ramp"),
    "tertiary":       (2, 3.1, 50,  "tertiary"),
    "tertiary_link":  (1, 3.0, 50,  "ramp"),
    "residential":    (1, 3.0, 50,  "local"),
    "unclassified":   (1, 3.0, 50,  "local"),
    "living_street":  (1, 2.8, 50,  "local"),
    "service":        (1, 2.8, 50,  "service"),
    "busway":         (1, 3.4, 50,  "busway"),
}

# Known HK Strategic Route shields (maps road name substrings -> route code)
ROUTE_HINTS = [
    ("West Kowloon Highway", "3"),
    ("西九龍公路", "3"),
    ("Tsing Kwai Highway", "3"),
    ("青葵公路", "3"),
    ("Cheung Tsing Highway", "3"),
    ("長青公路", "3"),
    ("Cheung Tsing Bridge", "3"),
    ("Cheung Tsing Tunnel", "3"),
    ("Ting Kau Bridge", "3"),
    ("Tsing Long Highway", "3"),
    ("Western Harbour Crossing", "3"),
    ("西區海底隧道", "3"),
    ("Connaught Road West Flyover", "4"),
    ("Connaught Road Central Flyover", "4"),
    ("干諾道西天橋", "4"),
    ("干諾道中天橋", "4"),
    ("Rumsey Street Flyover", "4"),
    ("Kwai Chung Road", "5"),
    ("葵涌道", "5"),
    ("Lai Chi Kok Bridge", "5"),
    ("West Kowloon Corridor", "5"),
    ("西九龍走廊", "5"),
    ("Ferry Street Flyover", "5"),
    ("渡船街天橋", "5"),
    ("Gascoigne Road Flyover", "5"),
    ("Ching Cheung Road", "7"),
    ("呈祥道", "7"),
    ("Tsing Sha Highway", "8"),
    ("青沙公路", "8"),
    ("Stonecutters Bridge", "8"),
    ("昂船洲大橋", "8"),
    ("Nam Wan Tunnel", "8"),
    ("Tsing Ma Bridge", "8"),
    ("青馬大橋", "8"),
    ("Lantau Link", "8"),
    ("北大嶼山公路", "8"),
]

# Known bus lane corridors (HK TD63 franchised bus lanes — normal dark asphalt, NO red paint)
BUS_LANE_STREETS = (
    "Nathan Road", "彌敦道",
    "Cheung Sha Wan Road", "長沙灣道",
    "Connaught Road Central", "干諾道中",
    "Salisbury Road", "梳士巴利道",
    "Lai Wan Road", "荔灣道",
)

# Canonical HK Speed Cameras (lat, lon, speedLimit, roadNameEn, roadNameZh)
SPEED_CAMERAS_SPEC = [
    (22.3135, 114.1582, 100, "West Kowloon Highway", "西九龍公路"),
    (22.3270, 114.1488, 100, "West Kowloon Highway", "西九龍公路"),
    (22.3385, 114.1292, 80,  "Tsing Kwai Highway", "青葵公路"),
    (22.3045, 114.1560, 70,  "Western Harbour Crossing Approach", "西區海底隧道引道"),
    (22.2889, 114.1462, 70,  "Connaught Road West Flyover", "干諾道西天橋"),
    (22.2873, 114.1544, 70,  "Connaught Road Central Flyover", "干諾道中天橋"),
    (22.3338, 114.1475, 70,  "West Kowloon Corridor", "西九龍走廊"),
    (22.3195, 114.1695, 50,  "Nathan Road", "彌敦道"),
    (22.3358, 114.1538, 50,  "Cheung Sha Wan Road", "長沙灣道"),
    (22.2974, 114.1726, 50,  "Salisbury Road", "梳士巴利道"),
]

# Fallback bilingual names for unnamed local OSM segments
FALLBACK_DISTRICT_NAME = {
    cid: (m["nameEn"] + " Street", m["nameZh"] + "街道")
    for cid, m in CHUNK_META.items()
}

TUNNEL_TAGS = ("yes", "building_passage", "avalanche_protector")
MOUNTAIN_TUNNEL_KW = ("cheung tsing", "nam wan", "eagle's nest", "kai tak")
SUBSEA_TUNNEL_KW = ("western harbour crossing", "西區海底隧道", "cross-harbour tunnel", "海底隧道")
FLYOVER_KEYWORDS = (
    "flyover", "corridor", "bridge", "viaduct", "interchange",
    "highway", "link", "天橋", "走廊", "大橋", "公路",
)


def _parse_int(val: str | None, default: int) -> int:
    if not val:
        return default
    try:
        return int(str(val).split(";")[0].split("-")[0].strip())
    except Exception:
        return default


def _parse_speed(raw: str | None, default_spd: int, kind: str, route: str) -> int:
    if raw:
        s = str(raw).lower().replace("km/h", "").replace("kph", "").strip().split(";")[0]
        try:
            v = int(float(s))
            if v >= 95:
                return 100
            if v >= 75:
                return 80
            if v >= 60:
                return 70
            return 50
        except Exception:
            pass
    if route == "3" and kind == "expressway":
        return 100
    if route == "8" and kind in ("expressway", "trunk"):
        return 80
    if route in ("3", "8") and kind in ("trunk", "ramp"):
        return 80 if kind == "trunk" else 70
    if route in ("4", "5", "7") and kind in ("expressway", "trunk", "arterial", "ramp"):
        return 70
    return default_spd


def _detect_route(tags: dict, name_en: str, name_zh: str) -> str:
    ref = str(tags.get("ref", ""))
    for tok in ("3", "4", "5", "7", "8"):
        if ref == tok or f"Route {tok}" in ref or f"R{tok}" in ref:
            return tok
    combined = f"{name_en} {name_zh}"
    for substr, rcode in ROUTE_HINTS:
        if substr.lower() in combined.lower():
            return rcode
    return ""


def _osm_key(lat: float, lon: float) -> tuple[float, float]:
    return (round(lat, 6), round(lon, 6))


def _base_elevation(tags: dict, name_en: str, route: str) -> tuple[float, int]:
    """Returns (target_elevation_m_MSL, logical_layer L0..L3). Strictly respects true OSM tunnel & layer tags."""
    hw = tags.get("highway", "")
    is_tunnel = tags.get("tunnel") in TUNNEL_TAGS
    is_bridge = tags.get("bridge") in ("yes", "viaduct", "cantilever", "cable_stayed", "suspension")
    layer_tag = _parse_int(tags.get("layer"), 0)
    nl = name_en.lower()

    # L0: Genuine OSM-tagged tunnels! (Never force open-air WHC/CHT approaches into tunnels.)
    if is_tunnel:
        if any(k in nl for k in MOUNTAIN_TUNNEL_KW):
            return (12.0 if "cheung tsing" in nl or "nam wan" in nl else 4.5, 0)
        # WHC/CHT subsea bores & urban underpasses start at 4.5m; profile solver sculpts exact cosine bore below!
        return (4.5, 0)

    # L0: Depressed open-cut approaches / underpasses with OSM layer <= -1 (e.g., Central Kowloon Bypass, Lin Cheung Rd underpass)
    if layer_tag <= -1 and not is_bridge:
        if (
            hw in ("motorway", "trunk", "motorway_link", "trunk_link", "primary", "primary_link", "secondary", "secondary_link")
            or "bypass" in nl
            or "underpass" in nl
        ):
            return (-3.2, 0)

    # Open-air WHC & CHT approaches stay clean L1 surface trunk/expressway roads leading into portals
    if ("western harbour crossing" in nl or "cross-harbour tunnel" in nl) and not is_bridge and layer_tag <= 0:
        return (4.5, 1)

    # L3: Iconic Major Bridges
    if "tsing ma bridge" in nl:
        return (62.0, 3)
    if "stonecutters bridge" in nl:
        return (66.0, 3)
    if "ting kau bridge" in nl:
        return (54.0, 3)
    if "cheung tsing bridge" in nl:
        return (26.0, 3)

    # Multi-tier elevated expressways & genuine flyovers honoring OSM `layer` (12.5m / 19.5m / 26.0m)
    is_flyover_name = any(k in nl or k in name_en for k in FLYOVER_KEYWORDS)
    if is_bridge or layer_tag >= 1:
        is_elev_class = (
            route in ("3", "4", "5", "7", "8")
            or hw in ("motorway", "trunk", "motorway_link", "trunk_link")
            or is_flyover_name
        )
        if not is_elev_class:
            return (4.5, 1)
        if layer_tag >= 3:
            return (26.0, 3)
        if layer_tag == 2:
            return (19.5, 3)
        # layer_tag <= 1 (standard L2 flyover / viaduct tier)
        return (12.5, 2)

    # Expressways on embankment / viaduct
    if hw in ("motorway", "trunk") and route in ("3", "8"):
        return (12.5, 2)

    # L1: Surface Grid
    return (4.5, 1)


def _subdivide_latlon_with_keys(
    geom: list,
    max_step_m: float,
) -> tuple[list[tuple[float, float]], list[tuple[float, float] | None]]:
    """Subdivides long raw OSM spans BEFORE elevation solving, preserving exact OSM keys."""
    lats_out: list[tuple[float, float]] = [(geom[0][0], geom[0][1])]
    keys_out: list[tuple[float, float] | None] = [_osm_key(geom[0][0], geom[0][1])]
    for i in range(len(geom) - 1):
        lat0, lon0 = geom[i]
        lat1, lon1 = geom[i + 1]
        bx0, by0, _ = wgs84_to_blender(lat0, lon0, 0.0)
        bx1, by1, _ = wgs84_to_blender(lat1, lon1, 0.0)
        ln = math.hypot(bx1 - bx0, by1 - by0)
        if ln > max_step_m:
            n = max(2, int(math.ceil(ln / max_step_m)))
            for k in range(1, n):
                f = k / n
                lats_out.append((lat0 + (lat1 - lat0) * f, lon0 + (lon1 - lon0) * f))
                keys_out.append(None)
        lats_out.append((lat1, lon1))
        keys_out.append(_osm_key(lat1, lon1))
    return lats_out, keys_out


def _simplify_pts_3d(
    pts: list[list[float]],
    keys: list[tuple[float, float] | None],
    pinned_idx: set[int],
    tol_m: float = 0.55,
    max_span_m: float = 45.0,
) -> tuple[list[list[float]], list[tuple[float, float] | None]]:
    """Collinear simplification that NEVER drops any vertex in pinned_idx (all shared OSM nodes!)."""
    if len(pts) <= 2:
        return pts, keys
    out_p = [pts[0]]
    out_k = [keys[0]]
    for i in range(1, len(pts) - 1):
        if i in pinned_idx:
            out_p.append(pts[i])
            out_k.append(keys[i])
            continue
        ax, ay, az = out_p[-1]
        bx, by, bz = pts[i]
        cx, cy, cz = pts[i + 1]
        vx, vz = cx - ax, cz - az
        seg_l = math.hypot(vx, vz)
        if seg_l < 1.2:
            continue
        dist = abs((bx - ax) * vz - (bz - az) * vx) / seg_l
        span_l = math.hypot(bx - ax, bz - az)
        if dist >= tol_m or abs(by - ay) >= 0.8 or span_l >= max_span_m:
            out_p.append(pts[i])
            out_k.append(keys[i])
    out_p.append(pts[-1])
    out_k.append(keys[-1])
    return out_p, out_k


def _smooth_sharp_bends(
    pts: list[list[float]],
    keys: list[tuple[float, float] | None],
    pinned_idx: set[int],
    min_dot: float = 0.45,
    width_m: float = 6.0,
) -> tuple[list[list[float]], list[tuple[float, float] | None]]:
    """Arc-fillets sharp non-pinned interior bends (>63° turn) using a 3-point quadratic Bezier curve.
    NEVER moves any vertex in pinned_idx (shared OSM junction vertices stay 0.00m exact)."""
    if len(pts) < 3:
        return pts, keys
    out_p = [pts[0]]
    out_k = [keys[0]]
    for i in range(1, len(pts) - 1):
        if i in pinned_idx:
            out_p.append(pts[i])
            out_k.append(keys[i])
            continue
        p_prev = out_p[-1]
        p_cur = pts[i]
        p_next = pts[i + 1]
        v1x, v1z = p_cur[0] - p_prev[0], p_cur[2] - p_prev[2]
        v2x, v2z = p_next[0] - p_cur[0], p_next[2] - p_cur[2]
        l1 = math.hypot(v1x, v1z)
        l2 = math.hypot(v2x, v2z)
        if l1 < 0.8 or l2 < 0.8:
            out_p.append(p_cur)
            out_k.append(keys[i])
            continue
        u1x, u1z = v1x / l1, v1z / l1
        u2x, u2z = v2x / l2, v2z / l2
        dot = u1x * u2x + u1z * u2z
        if dot >= min_dot:
            out_p.append(p_cur)
            out_k.append(keys[i])
            continue
        offset = min(0.35 * l1, 0.35 * l2, max(3.5, width_m * 0.85))
        f1 = offset / l1
        f2 = offset / l2
        sx, sy, sz = p_cur[0] - u1x * offset, p_cur[1] + (p_prev[1] - p_cur[1]) * f1, p_cur[2] - u1z * offset
        ex, ey, ez = p_cur[0] + u2x * offset, p_cur[1] + (p_next[1] - p_cur[1]) * f2, p_cur[2] + u2z * offset
        cx, cy, cz = p_cur[0], p_cur[1], p_cur[2]
        ts = (0.0, 0.33, 0.67, 1.0) if dot < -0.20 else (0.0, 0.5, 1.0)
        for t in ts:
            mt = 1.0 - t
            bx = mt * mt * sx + 2.0 * mt * t * cx + t * t * ex
            by = mt * mt * sy + 2.0 * mt * t * cy + t * t * ey
            bz = mt * mt * sz + 2.0 * mt * t * cz + t * t * ez
            out_p.append([round(bx, 2), round(by, 2), round(bz, 2)])
            out_k.append(None)
    out_p.append(pts[-1])
    out_k.append(keys[-1])
    return out_p, out_k


def _enforce_statutory_speed(seg: dict) -> None:
    """Enforces authoritative HK statutory speed zoning on Route 3 (WKH/WHC) & Route 5 (Kwai Chung Rd/WKC/LCK Bridge)."""
    route = seg["route"]
    kind = seg["kind"]
    nl = seg["nameEn"].lower()
    pts = seg["pts"]
    mz = sum(p[2] for p in pts) / len(pts)
    min_y = min(p[1] for p in pts)

    # Route 5 mainline: 70 km/h
    is_r5_main = (
        route == "5"
        or "kwai chung road" in nl
        or "west kowloon corridor" in nl
        or "lai chi kok bridge" in nl
    )
    if is_r5_main and kind in ("expressway", "trunk"):
        seg["speedLimit"] = 70
        return

    # Route 3: West Kowloon Highway & Western Harbour Crossing
    is_r3_wkh_whc = (
        (route == "3" and ("west kowloon highway" in nl or "western harbour crossing" in nl))
        or "west kowloon highway" in nl
        or "western harbour crossing" in nl
    )
    if is_r3_wkh_whc and kind in ("expressway", "trunk"):
        if seg.get("tunnel"):
            # Subsea WHC bore: 80 km/h (70 km/h on portal threshold approach)
            seg["speedLimit"] = 70 if (min_y > -4.0 and 1150.0 <= mz <= 1650.0) else 80
        else:
            if mz < 200.0:
                seg["speedLimit"] = 100
            elif mz < 1150.0:
                seg["speedLimit"] = 80
            elif mz <= 1650.0:
                seg["speedLimit"] = 70
            elif mz > 2300.0:
                seg["speedLimit"] = 70


def _ensure_clockwise_xz(
    pts: list[list[float]],
    keys: list[tuple[float, float] | None],
) -> tuple[list[list[float]], list[tuple[float, float] | None]]:
    """Enforces CLOCKWISE winding in Three.js XZ (+X East, -Z North) for CLOSED HK LHT roundabout loops only.
    Open arc fragments are NOT origin-invariant under the shoelace formula and are oriented per-component
    around their ring centroid post-merge."""
    if len(pts) < 3:
        return pts, keys
    if math.hypot(pts[0][0] - pts[-1][0], pts[0][2] - pts[-1][2]) > 1.5:
        return pts, keys
    area = 0.0
    for i in range(len(pts) - 1):
        x1, _, z1 = pts[i]
        x2, _, z2 = pts[i + 1]
        area += (x2 - x1) * (z2 + z1)
    if area > 0:
        return list(reversed(pts)), list(reversed(keys))
    return pts, keys


def _is_main_span_landmark_vertex(name_en: str, tx: float, tz: float) -> bool:
    """True ONLY for over-water main spans of Tsing Ma, Ting Kau & Stonecutters (approaches stay free!)."""
    nl = name_en.lower()
    if "tsing ma bridge" in nl:
        return -10320.0 <= tx <= -8920.0
    if "ting kau bridge" in nl:
        return -5620.0 <= tz <= -5020.0
    if "stonecutters bridge" in nl:
        return -5200.0 <= tx <= -4380.0
    return False


def main():
    if not os.path.exists(OSM_ROADS_JSON):
        raise FileNotFoundError(f"Missing OSM roads file: {OSM_ROADS_JSON}")

    print("[GRAPH] Loading OSM corridor JSON...", flush=True)
    with open(OSM_ROADS_JSON, "r", encoding="utf-8") as f:
        osm = json.load(f)

    ways = osm.get("ways", [])
    stations = osm.get("stations", [])
    coastlines = osm.get("coastlines", [])
    print(f"[GRAPH] Input ways={len(ways)}, stations={len(stations)}, coastlines={len(coastlines)}", flush=True)

    # Pass 0: Filter kept road ways & count raw OSM node occurrences across distinct ways
    kept_ways = []
    tram_lines = []
    osm_key_way_count: dict[tuple[float, float], int] = defaultdict(int)

    for w in ways:
        tags = w.get("tags", {})
        geom = w.get("geom", [])
        if len(geom) < 2:
            continue

        if tags.get("railway") == "tram":
            tpts = []
            for lat, lon in geom:
                bx, by, bz = wgs84_to_blender(lat, lon, 4.56)
                tx, ty, tz = blender_to_three(bx, by, bz)
                tpts.append([round(tx, 2), round(ty, 2), round(tz, 2)])
            tram_lines.append(tpts)
            continue

        hw = tags.get("highway")
        if hw not in HW_DEFAULTS:
            continue

        svc = tags.get("service", "")
        if hw == "service" and svc in ("parking_aisle", "driveway", "alley"):
            continue
        if hw == "service" and (tags.get("layer") or tags.get("bridge") or tags.get("tunnel")):
            continue

        kept_ways.append(w)
        way_keys = {_osm_key(lat, lon) for lat, lon in geom}
        for k in way_keys:
            osm_key_way_count[k] += 1

    shared_osm_keys = {k for k, cnt in osm_key_way_count.items() if cnt >= 2}
    print(f"[GRAPH] Kept road ways={len(kept_ways)}, shared OSM topological nodes={len(shared_osm_keys)}", flush=True)

    # Pass 1: Build raw segments with preserved shared OSM keys & pre-elevation subdivision
    segments = []
    seg_osm_keys: list[list[tuple[float, float] | None]] = []
    seg_osm_layer: list[int] = []
    seg_id = 0

    for w in kept_ways:
        tags = w.get("tags", {})
        geom = w.get("geom", [])
        hw = tags["highway"]
        def_lanes, lane_w, def_spd, kind = HW_DEFAULTS[hw]
        lanes = max(1, min(6, _parse_int(tags.get("lanes"), def_lanes)))
        one_way = (
            tags.get("oneway") in ("yes", "1", "true")
            or hw in ("motorway", "motorway_link")
            or tags.get("junction") == "roundabout"
        )
        if tags.get("oneway") == "-1":
            geom = list(reversed(geom))
            one_way = True

        name_en = tags.get("name:en") or tags.get("name") or ""
        name_zh = tags.get("name:zh-Hant") or tags.get("name:zh") or ""
        route = _detect_route(tags, name_en, name_zh)
        speed_limit = _parse_speed(tags.get("maxspeed"), def_spd, kind, route)
        is_rbt = tags.get("junction") == "roundabout"
        is_bridge = tags.get("bridge") in ("yes", "viaduct", "cantilever", "cable_stayed", "suspension")
        is_tunnel = tags.get("tunnel") in TUNNEL_TAGS
        bus_lane = bool(tags.get("bus:lanes")) or any(b in name_en or b in name_zh for b in BUS_LANE_STREETS)

        mid = geom[len(geom) // 2]
        chunk_id = assign_chunk(mid[0], mid[1])

        if not name_en and not name_zh:
            fb_en, fb_zh = FALLBACK_DISTRICT_NAME[chunk_id]
            name_en, name_zh = fb_en, fb_zh
        elif not name_zh:
            name_zh = name_en
        elif not name_en:
            name_en = name_zh

        # Subdivide long tunnel spans (<= 28m) and long highway/bridge/ramp spans (<= 35m) BEFORE elevation solving
        if is_tunnel:
            max_step = 28.0
        elif hw in ("motorway", "trunk", "motorway_link", "trunk_link") or is_bridge or route in ("3", "4", "5", "7", "8"):
            max_step = 35.0
        else:
            max_step = 45.0

        sub_ll, sub_keys = _subdivide_latlon_with_keys(geom, max_step_m=max_step)
        osm_layer_tag = _parse_int(tags.get("layer"), 0)
        elev_m, lyr = _base_elevation(tags, name_en, route)

        pts3 = []
        for lat, lon in sub_ll:
            bx, by, bz = wgs84_to_blender(lat, lon, elev_m)
            tx, ty, tz = blender_to_three(bx, by, bz)
            pts3.append([round(tx, 2), round(ty, 2), round(tz, 2)])

        if is_rbt:
            pts3, sub_keys = _ensure_clockwise_xz(pts3, sub_keys)
            one_way = True

        # NEVER drop shared OSM vertices during simplification!
        pinned_idx = {i for i, k in enumerate(sub_keys) if k is not None and k in shared_osm_keys}
        pts3, sub_keys = _simplify_pts_3d(pts3, sub_keys, pinned_idx, tol_m=0.55, max_span_m=max_step)
        if len(pts3) < 2:
            continue

        has_median = (not one_way and lanes >= 4 and kind in ("arterial", "trunk", "expressway"))
        width_m = round(lanes * lane_w + (1.4 if has_median else 0.0) + (1.2 if kind in ("expressway", "trunk") else 0.0), 2)

        # Arc-fillet sharp non-pinned horizontal bends (>63° turn) BEFORE node merging (keeps pinned junctions 0.00m exact!)
        pinned_after = {i for i, k in enumerate(sub_keys) if k is not None and k in shared_osm_keys}
        pinned_after.add(0)
        pinned_after.add(len(pts3) - 1)
        pts3, sub_keys = _smooth_sharp_bends(pts3, sub_keys, pinned_after, min_dot=0.45, width_m=width_m)

        seg = {
            "id": seg_id,
            "chunk": chunk_id,
            "nameEn": name_en,
            "nameZh": name_zh,
            "kind": kind,
            "route": route,
            "layer": lyr,
            "bridge": is_bridge or lyr >= 2,
            "tunnel": is_tunnel,
            "oneWay": one_way,
            "roundabout": is_rbt,
            "lanes": lanes,
            "width": width_m,
            "hasMedian": has_median,
            "busLane": bus_lane and kind in ("arterial", "secondary", "busway") and lyr == 1,
            "speedLimit": speed_limit,
            "pts": pts3,
        }
        segments.append(seg)
        seg_osm_keys.append(sub_keys)
        seg_osm_layer.append(osm_layer_tag)
        seg_id += 1

    # --- True Continuous Shared-Node Graph Merging ---
    # Rule 1: Merge ALL vertices (endpoints AND interior!) sharing exact raw OSM key (except subsea < -2 vs sky > 20)
    # Rule 2: Merge non-identical endpoints within 0.85m XZ ONLY if same elevation band (<=3.0m) OR ramp matching route/name
    n_segs = len(segments)
    node_pos: list[tuple[float, float]] = []
    node_raw_ys: list[list[float]] = []
    node_pinned: list[bool] = []
    osm_key_to_nodes: dict[tuple[float, float], list[int]] = defaultdict(list)
    ep_grid: dict[tuple[int, int], list[tuple[int, str, str, str]]] = defaultdict(list)
    seg_nids: list[list[int]] = []

    def _new_node(x: float, z: float, y: float, pinned: bool = False) -> int:
        nid = len(node_pos)
        node_pos.append((x, z))
        node_raw_ys.append([y])
        node_pinned.append(pinned)
        return nid

    # First assign nodes using exact raw OSM key matching (both endpoints AND interior vertices!)
    for si, s in enumerate(segments):
        pts = s["pts"]
        keys = seg_osm_keys[si]
        nids: list[int] = []
        for vi, p in enumerate(pts):
            px, py, pz = p
            ok = keys[vi]
            matched = -1
            if ok is not None and ok in osm_key_to_nodes:
                for cand in osm_key_to_nodes[ok]:
                    cy_avg = sum(node_raw_ys[cand]) / len(node_raw_ys[cand])
                    if (py < -2.0 and cy_avg > 20.0) or (cy_avg < -2.0 and py > 20.0):
                        continue
                    matched = cand
                    break
            if matched >= 0:
                node_raw_ys[matched].append(py)
                nids.append(matched)
            else:
                nid = _new_node(px, pz, py, False)
                if ok is not None:
                    osm_key_to_nodes[ok].append(nid)
                nids.append(nid)
        seg_nids.append(nids)

    # Second pass: weld unshared endpoints within 0.85m XZ ONLY under safe elevation/route rule
    union_parent = list(range(len(node_pos)))

    def _find(a: int) -> int:
        while union_parent[a] != a:
            union_parent[a] = union_parent[union_parent[a]]
            a = union_parent[a]
        return a

    def _union(a: int, b: int) -> int:
        ra, rb = _find(a), _find(b)
        if ra == rb:
            return ra
        if ra > rb:
            ra, rb = rb, ra
        union_parent[rb] = ra
        node_raw_ys[ra].extend(node_raw_ys[rb])
        return ra

    ep_welds = 0
    for si, s in enumerate(segments):
        pts = s["pts"]
        nids = seg_nids[si]
        s_kind = s["kind"]
        s_route = s["route"]
        s_name = s["nameEn"].lower()
        for end_vi in (0, len(pts) - 1):
            nid = _find(nids[end_vi])
            px, pz = node_pos[nid]
            py = sum(node_raw_ys[nid]) / len(node_raw_ys[nid])
            gx, gz = int(math.floor(px / 1.5)), int(math.floor(pz / 1.5))
            best_cand = -1
            best_d = 0.851
            for dx_c in (-1, 0, 1):
                for dz_c in (-1, 0, 1):
                    for cand_raw, c_kind, c_route, c_name in ep_grid.get((gx + dx_c, gz + dz_c), ()):
                        cand = _find(cand_raw)
                        if cand == nid:
                            continue
                        cx, cz = node_pos[cand]
                        d = math.hypot(px - cx, pz - cz)
                        if d >= best_d:
                            continue
                        cy_avg = sum(node_raw_ys[cand]) / len(node_raw_ys[cand])
                        if (py < -2.0 and cy_avg > 20.0) or (cy_avg < -2.0 and py > 20.0):
                            continue
                        same_band = abs(py - cy_avg) <= 3.0
                        same_ramp_route = (
                            (s_kind == "ramp" or c_kind == "ramp")
                            and ((s_route and s_route == c_route) or (s_name and s_name == c_name))
                        )
                        if same_band or same_ramp_route:
                            best_d = d
                            best_cand = cand
            if best_cand >= 0:
                _union(nid, best_cand)
                ep_welds += 1
            else:
                ep_grid[(gx, gz)].append((nid, s_kind, s_route, s_name))

    # Remap node IDs compactly after union-find
    root_to_new: dict[int, int] = {}
    new_pos: list[tuple[float, float]] = []
    for old_id in range(len(node_pos)):
        r = _find(old_id)
        if r not in root_to_new:
            root_to_new[r] = len(new_pos)
            new_pos.append(node_pos[r])
    node_pos = new_pos
    n_nodes = len(node_pos)
    seg_nids = [[root_to_new[_find(nid)] for nid in nids] for nids in seg_nids]
    print(f"[GRAPH] Merged nodes={n_nodes}, extra_safe_ep_welds={ep_welds}", flush=True)

    # Drop tiny non-drivable service-to-expressway stub segments (< 35m touching elevated expressway >= 10m)
    def _seg_horiz_len(s: dict) -> float:
        pts = s["pts"]
        return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]) for i in range(len(pts) - 1))

    seg_target_y = [sum(p[1] for p in s["pts"]) / len(s["pts"]) for s in segments]
    node_segs_all: dict[int, list[int]] = defaultdict(list)
    for si, nids in enumerate(seg_nids):
        for nid in set(nids):
            node_segs_all[nid].append(si)

    dropped_stubs = set()
    for si, s in enumerate(segments):
        if s["kind"] == "service" and not s["tunnel"] and _seg_horiz_len(s) < 65.0:
            touches_elev = False
            for nid in set(seg_nids[si]):
                for nb in node_segs_all[nid]:
                    if nb != si and seg_target_y[nb] >= 7.0:
                        touches_elev = True
                        break
                if touches_elev:
                    break
            if touches_elev:
                dropped_stubs.add(si)

    if dropped_stubs:
        segments = [s for si, s in enumerate(segments) if si not in dropped_stubs]
        seg_nids = [n for si, n in enumerate(seg_nids) if si not in dropped_stubs]
        seg_target_y = [y for si, y in enumerate(seg_target_y) if si not in dropped_stubs]
        seg_osm_layer = [l for si, l in enumerate(seg_osm_layer) if si not in dropped_stubs]
        for new_si, s in enumerate(segments):
            s["id"] = new_si
        n_segs = len(segments)
        print(f"[GRAPH] Dropped short elevated service stubs (pre-solve)={len(dropped_stubs)}", flush=True)

    # Rebuild node->segments maps (all vertices, including interior T-junction hits!)
    node_segs_all = defaultdict(list)
    node_segs_end = defaultdict(list)
    for si, nids in enumerate(seg_nids):
        for nid in set(nids):
            node_segs_all[nid].append(si)
        node_segs_end[nids[0]].append(si)
        if nids[-1] != nids[0]:
            node_segs_end[nids[-1]].append(si)

    # --- Viaduct Continuity Gap-Bridging ---
    # Promote short (< 260m) non-bridge expressway/trunk/ramp segments (or 2-seg chains < 260m)
    # whose BOTH ends connect to elevated L2/L3 (>= 10.5m) segments of same route/name AND no L1 cross-street
    promoted_gaps = 0

    def _has_l1_cross_street(nid: int, exclude_set: set[int]) -> bool:
        for nb in node_segs_all.get(nid, ()):
            if nb in exclude_set:
                continue
            ns = segments[nb]
            if ns["kind"] in ("local", "tertiary", "secondary", "arterial") and seg_target_y[nb] <= 6.5:
                return True
        return False

    def _find_elev_neighbor_y(nid: int, exclude_set: set[int], route: str, name_en: str) -> float | None:
        ys = []
        nl = name_en.lower()
        for nb in node_segs_all.get(nid, ()):
            if nb in exclude_set:
                continue
            ns = segments[nb]
            if seg_target_y[nb] >= 10.5 and (
                (route and ns["route"] == route) or (nl and ns["nameEn"].lower() == nl)
            ):
                ys.append(seg_target_y[nb])
        return sum(ys) / len(ys) if ys else None

    # Single-segment gap bridging
    for si, s in enumerate(segments):
        if s["tunnel"] or s["kind"] not in ("expressway", "trunk", "ramp") or seg_target_y[si] >= 10.0:
            continue
        if _seg_horiz_len(s) >= 260.0:
            continue
        nids = seg_nids[si]
        if any(_has_l1_cross_street(nid, {si}) for nid in nids):
            continue
        y0 = _find_elev_neighbor_y(nids[0], {si}, s["route"], s["nameEn"])
        y1 = _find_elev_neighbor_y(nids[-1], {si}, s["route"], s["nameEn"])
        if y0 is not None and y1 is not None:
            new_y = 0.5 * (y0 + y1)
            seg_target_y[si] = new_y
            for p in s["pts"]:
                p[1] = new_y
            promoted_gaps += 1

    # 2-segment chain gap bridging
    for mid_nid, inc in node_segs_end.items():
        if len(inc) != 2:
            continue
        s0, s1 = inc[0], inc[1]
        if s0 == s1:
            continue
        seg0, seg1 = segments[s0], segments[s1]
        if seg0["tunnel"] or seg1["tunnel"]:
            continue
        if seg0["kind"] not in ("expressway", "trunk", "ramp") or seg1["kind"] not in ("expressway", "trunk", "ramp"):
            continue
        if seg_target_y[s0] >= 10.0 or seg_target_y[s1] >= 10.0:
            continue
        if _seg_horiz_len(seg0) + _seg_horiz_len(seg1) >= 260.0:
            continue
        if any(_has_l1_cross_street(nid, {s0, s1}) for nid in set(seg_nids[s0]) | set(seg_nids[s1])):
            continue
        end0 = seg_nids[s0][-1] if seg_nids[s0][0] == mid_nid else seg_nids[s0][0]
        end1 = seg_nids[s1][-1] if seg_nids[s1][0] == mid_nid else seg_nids[s1][0]
        y0 = _find_elev_neighbor_y(end0, {s0, s1}, seg0["route"], seg0["nameEn"])
        y1 = _find_elev_neighbor_y(end1, {s0, s1}, seg1["route"], seg1["nameEn"])
        if y0 is not None and y1 is not None:
            new_y = 0.5 * (y0 + y1)
            for si_p in (s0, s1):
                seg_target_y[si_p] = new_y
                for p in segments[si_p]["pts"]:
                    p[1] = new_y
            promoted_gaps += 2

    # Prune tiny isolated floating viaduct stubs (< 130m total, non-landmark, non-R3/4/5/7/8 core)
    LANDMARK_KW = ("tsing ma bridge", "stonecutters bridge", "ting kau bridge", "cheung tsing bridge")
    is_landmark_seg = [any(k in s["nameEn"].lower() for k in LANDMARK_KW) for s in segments]
    elev_visited = [False] * n_segs
    pruned_stubs = 0
    for si in range(n_segs):
        if elev_visited[si] or seg_target_y[si] <= 6.5 or is_landmark_seg[si] or segments[si]["tunnel"]:
            continue
        comp = []
        stack = [si]
        elev_visited[si] = True
        has_core = False
        total_len = 0.0
        while stack:
            cur = stack.pop()
            comp.append(cur)
            cs = segments[cur]
            if is_landmark_seg[cur] or (cs["route"] in ("3", "4", "5", "7", "8") and cs["kind"] in ("expressway", "trunk")):
                has_core = True
            total_len += _seg_horiz_len(cs)
            for nid in set(seg_nids[cur]):
                for nxt in node_segs_all.get(nid, ()):
                    if not elev_visited[nxt] and seg_target_y[nxt] > 6.5:
                        elev_visited[nxt] = True
                        stack.append(nxt)
        if not has_core and total_len < 130.0:
            for ci in comp:
                seg_target_y[ci] = 4.5
                for p in segments[ci]["pts"]:
                    p[1] = 4.5
                segments[ci]["bridge"] = False
                segments[ci]["layer"] = 1
                pruned_stubs += 1

    print(f"[GRAPH] Gap-bridged viaduct segments={promoted_gaps}, pruned_floating_stubs={pruned_stubs}", flush=True)

    # --- Build Node Adjacency & Initial Elevations ---
    node_y = [4.5] * n_nodes
    node_raw_lists: list[list[float]] = [[] for _ in range(n_nodes)]
    node_is_lm_pin = [False] * n_nodes
    node_is_tun_pin = [False] * n_nodes
    node_is_rbt_pin = [False] * n_nodes
    node_anchor_y: list[float | None] = [None] * n_nodes
    node_anchor_alpha: list[float] = [0.0] * n_nodes
    is_transition_seed = [False] * n_nodes
    is_lm_transition_seed = [False] * n_nodes

    adj: list[list[tuple[int, float]]] = [[] for _ in range(n_nodes)]
    edge_set: set[tuple[int, int]] = set()
    edges: list[tuple[int, int, float]] = []

    for si, s in enumerate(segments):
        nids = seg_nids[si]
        pts = s["pts"]
        is_ramp = s["kind"] == "ramp"
        is_rbt = s["roundabout"]
        is_tun = s["tunnel"]
        nl = s["nameEn"].lower()
        for vi, nid in enumerate(nids):
            if not is_tun:
                node_raw_lists[nid].append(pts[vi][1])
            if is_ramp or seg_target_y[si] < 0.0:
                is_transition_seed[nid] = True
            if is_rbt:
                node_is_rbt_pin[nid] = True
            if _is_main_span_landmark_vertex(s["nameEn"], pts[vi][0], pts[vi][2]):
                node_is_lm_pin[nid] = True
                node_y[nid] = pts[vi][1]
        for vi in range(len(nids) - 1):
            u, v = nids[vi], nids[vi + 1]
            if u == v:
                continue
            hl = math.hypot(pts[vi + 1][0] - pts[vi][0], pts[vi + 1][2] - pts[vi][2])
            ln = max(1.0, hl)
            w = 1.0 / ln
            adj[u].append((v, w))
            adj[v].append((u, w))
            ek = (u, v) if u < v else (v, u)
            if ek not in edge_set:
                edge_set.add(ek)
                edges.append((u, v, hl))

    # Initialize non-tunnel nodes to average of non-tunnel target elevations (preferring higher pinned landmark!)
    for nid in range(n_nodes):
        if node_is_lm_pin[nid]:
            # Already set to exact landmark deck height (62 / 54 / 66)
            continue
        ys = node_raw_lists[nid]
        if ys:
            node_y[nid] = sum(ys) / len(ys)
            if max(ys) - min(ys) > 0.5:
                is_transition_seed[nid] = True
        else:
            node_y[nid] = 4.5
        if node_is_rbt_pin[nid]:
            node_y[nid] = 4.5

    # --- Subsea & Underpass Tunnel Elevation Profiles ---
    tun_segs = [si for si, s in enumerate(segments) if s["tunnel"]]
    tun_node_adj: dict[int, list[tuple[int, float]]] = defaultdict(list)
    tun_node_segs: dict[int, list[int]] = defaultdict(list)
    for si in tun_segs:
        nids = seg_nids[si]
        pts = segments[si]["pts"]
        for nid in set(nids):
            tun_node_segs[nid].append(si)
        for vi in range(len(nids) - 1):
            u, v = nids[vi], nids[vi + 1]
            if u == v:
                continue
            hl = math.hypot(pts[vi + 1][0] - pts[vi][0], pts[vi + 1][2] - pts[vi][2])
            tun_node_adj[u].append((v, hl))
            tun_node_adj[v].append((u, hl))

    # Connected components of tunnel nodes
    tun_visited = set()
    subsea_nodes = 0
    underpass_nodes = 0
    mountain_nodes = 0
    for start_nid in list(tun_node_segs.keys()):
        if start_nid in tun_visited:
            continue
        comp_nodes = set()
        comp_segs = set()
        stack = [start_nid]
        tun_visited.add(start_nid)
        while stack:
            cur = stack.pop()
            comp_nodes.add(cur)
            for si in tun_node_segs[cur]:
                comp_segs.add(si)
            for nb, _hl in tun_node_adj[cur]:
                if nb not in tun_visited:
                    tun_visited.add(nb)
                    stack.append(nb)

        comp_len = sum(_seg_horiz_len(segments[si]) for si in comp_segs)
        comp_names = " ".join((segments[si]["nameEn"] + " " + segments[si]["nameZh"]).lower() for si in comp_segs)
        is_subsea = any(k in comp_names for k in SUBSEA_TUNNEL_KW)
        is_mountain = any(k in comp_names for k in MOUNTAIN_TUNNEL_KW)

        # True portal nodes connect to >= 1 NON-tunnel segment OR have tunnel degree <= 1
        portal_nodes = []
        for nid in comp_nodes:
            has_nontun = any(not segments[si]["tunnel"] for si in node_segs_all[nid])
            tun_deg = len({nb for nb, _ in tun_node_adj[nid]})
            if has_nontun or tun_deg <= 1:
                portal_nodes.append(nid)

        if is_subsea and comp_len >= 500.0 and portal_nodes:
            # WHC & Cross-Harbour Tunnel: smooth symmetric cosine subsea profile 4.5m -> -16.0m!
            # Ramp length 590m -> peak grade = 10.25 * pi / 590 = 5.46% <= 5.5%!
            # Flat -16.0m mid-harbour floor on BOTH bores identically!
            dist_p = {nid: 1e9 for nid in comp_nodes}
            pq_t = []
            for p_nid in portal_nodes:
                dist_p[p_nid] = 0.0
                heapq.heappush(pq_t, (0.0, p_nid))
            while pq_t:
                d, u = heapq.heappop(pq_t)
                if d > dist_p[u]:
                    continue
                for v, hl in tun_node_adj[u]:
                    if v in comp_nodes and d + hl < dist_p[v]:
                        dist_p[v] = d + hl
                        heapq.heappush(pq_t, (d + hl, v))

            ramp_len = 590.0
            for nid in comp_nodes:
                d = dist_p[nid]
                if d >= ramp_len:
                    y_prof = -16.0
                else:
                    y_prof = 4.5 + (-16.0 - 4.5) * 0.5 * (1.0 - math.cos(math.pi * d / ramp_len))
                node_y[nid] = y_prof
                node_is_tun_pin[nid] = True
                subsea_nodes += 1
        elif (not is_mountain) and comp_len > 115.0 and portal_nodes:
            # Long urban underpasses: descend smoothly from portal_y (4.5m) down to -3.8m interior (<= 6% grade)
            dist_p = {nid: 1e9 for nid in comp_nodes}
            pq_t = []
            for p_nid in portal_nodes:
                dist_p[p_nid] = 0.0
                heapq.heappush(pq_t, (0.0, p_nid))
            while pq_t:
                d, u = heapq.heappop(pq_t)
                if d > dist_p[u]:
                    continue
                for v, hl in tun_node_adj[u]:
                    if v in comp_nodes and d + hl < dist_p[v]:
                        dist_p[v] = d + hl
                        heapq.heappush(pq_t, (d + hl, v))

            max_d = max(d for d in dist_p.values() if d < 1e8)
            portal_ys = [node_y[p] for p in portal_nodes if node_raw_lists[p]]
            base_py = sum(portal_ys) / len(portal_ys) if portal_ys else 4.5
            # If portals are high elevated flyovers (> 7.5m), keep tunnel aligned rather than plunging
            if base_py <= 7.5:
                ramp_len = max(45.0, min(max_d, 220.0))
                # Peak slope of cosine(0..R) is (dy / 2) * pi / R <= 0.06
                max_safe_dip = 0.06 * ramp_len * 2.0 / math.pi
                floor_y = max(-3.8, 4.5 - max_safe_dip)
                for nid in comp_nodes:
                    d = dist_p[nid]
                    if d >= ramp_len:
                        y_prof = floor_y
                    else:
                        y_prof = 4.5 + (floor_y - 4.5) * 0.5 * (1.0 - math.cos(math.pi * d / ramp_len))
                    node_y[nid] = y_prof
                    node_is_tun_pin[nid] = True
                    underpass_nodes += 1
        else:
            # Short <= 115m passages (e.g. Ching Cheung Rd under Butterfly Valley, id=12016) & mountain tunnels:
            # keep flat/aligned at connected road elevation instead of plunging unnecessarily!
            for si_m in comp_segs:
                if (not is_mountain) and comp_len <= 115.0 and "ching cheung" in segments[si_m]["nameEn"].lower():
                    segments[si_m]["tunnel"] = False
                    segments[si_m]["layer"] = 1
            for nid in comp_nodes:
                if not node_raw_lists[nid]:
                    p_ys = [node_y[p] for p in portal_nodes if node_raw_lists[p]]
                    node_y[nid] = sum(p_ys) / len(p_ys) if p_ys else 4.5
                is_transition_seed[nid] = True
                mountain_nodes += 1

    print(f"[GRAPH] Tunnel profiles: subsea_nodes={subsea_nodes}, underpass_nodes={underpass_nodes}, aligned_mountain/short_nodes={mountain_nodes}", flush=True)

    # Identify landmark bridge transition seeds (where pinned main span meets approach!)
    for nid in range(n_nodes):
        if node_is_lm_pin[nid]:
            for v, _ in adj[nid]:
                if not node_is_lm_pin[v]:
                    is_lm_transition_seed[v] = True
                    is_transition_seed[v] = True

    # Shortest-path distance from landmark bridge transitions (capped at 950m)
    MAX_LM_DIST = 950.0
    dist_lm = [1e9] * n_nodes
    pq: list[tuple[float, int]] = []
    for nid in range(n_nodes):
        if is_lm_transition_seed[nid]:
            dist_lm[nid] = 0.0
            heapq.heappush(pq, (0.0, nid))
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist_lm[u] or d >= MAX_LM_DIST:
            continue
        for v, w in adj[u]:
            if node_is_lm_pin[v] or node_is_tun_pin[v] or node_is_rbt_pin[v]:
                continue
            nd = d + 1.0 / w
            if nd < dist_lm[v] and nd <= MAX_LM_DIST:
                dist_lm[v] = nd
                heapq.heappush(pq, (nd, v))

    # Shortest-path distance from standard elevation transitions / ramps (capped at 220m)
    MAX_TRANS_DIST = 220.0
    dist_trans = [1e9] * n_nodes
    pq = []
    for nid in range(n_nodes):
        if is_transition_seed[nid] and not node_is_lm_pin[nid] and not node_is_tun_pin[nid]:
            dist_trans[nid] = 0.0
            heapq.heappush(pq, (0.0, nid))
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist_trans[u] or d >= MAX_TRANS_DIST:
            continue
        for v, w in adj[u]:
            if node_is_lm_pin[v] or node_is_tun_pin[v] or node_is_rbt_pin[v]:
                continue
            nd = d + 1.0 / w
            if nd < dist_trans[v] and nd <= MAX_TRANS_DIST:
                dist_trans[v] = nd
                heapq.heappush(pq, (nd, v))

    # Mainline stiffness soft anchor (alpha=0.28) on elevated expressway/trunk core nodes
    # so ramps climb UP smoothly to meet a steady level viaduct instead of sagging it down!
    for nid in range(n_nodes):
        if node_is_lm_pin[nid] or node_is_tun_pin[nid] or node_is_rbt_pin[nid]:
            continue
        if dist_lm[nid] <= 600.0:
            # Let landmark bridge approach slopes form a clean smooth grade without fighting anchors
            continue
        inc = node_segs_all.get(nid, ())
        core_ys = []
        core_names = set()
        for si in inc:
            s = segments[si]
            if s["kind"] in ("expressway", "trunk") and seg_target_y[si] >= 11.0 and not s["tunnel"]:
                core_ys.append(seg_target_y[si])
                core_names.add(s["nameEn"].lower())
        if not core_ys:
            # Also softly anchor depressed open-cut approaches (layer <= -1) at -3.2m
            dep_ys = [seg_target_y[si] for si in inc if seg_osm_layer[si] <= -1 and seg_target_y[si] < 0.0 and not segments[si]["tunnel"]]
            if dep_ys:
                dep_names = {segments[si]["nameEn"].lower() for si in inc if seg_osm_layer[si] <= -1}
                adj_gnd = any(segments[si]["nameEn"].lower() in dep_names and seg_target_y[si] > 1.0 for si in inc)
                if not adj_gnd:
                    node_anchor_y[nid] = sum(dep_ys) / len(dep_ys)
                    node_anchor_alpha[nid] = 0.30
            continue
        # Exclude if directly adjacent to a 4.5m node on the SAME road name
        adj_ground_same_name = False
        for si in inc:
            s = segments[si]
            if s["nameEn"].lower() in core_names and seg_target_y[si] <= 6.5:
                adj_ground_same_name = True
                break
        if not adj_ground_same_name:
            node_anchor_y[nid] = sum(core_ys) / len(core_ys)
            node_anchor_alpha[nid] = 0.28

    def _is_pinned(nid: int) -> bool:
        return node_is_lm_pin[nid] or node_is_tun_pin[nid] or node_is_rbt_pin[nid]

    # Free nodes = within 950m of landmark bridge transition OR within 220m of standard transition (and NOT pinned)
    free_nodes = [
        nid for nid in range(n_nodes)
        if not _is_pinned(nid) and adj[nid] and (dist_lm[nid] <= MAX_LM_DIST or dist_trans[nid] <= MAX_TRANS_DIST)
    ]

    # Wait: ensure nodes whose initial y differs wildly from a neighbor landmark are included
    free_set = set(free_nodes)

    # 140 passes of inverse-length-weighted Laplacian relaxation with mainline stiffness anchor
    for _pass in range(140):
        next_vals = []
        for nid in free_nodes:
            sw = 0.0
            sy = 0.0
            for v, w in adj[nid]:
                sw += w
                sy += w * node_y[v]
            if sw > 0.0:
                ny = sy / sw
                alpha = node_anchor_alpha[nid]
                if alpha > 0.0 and node_anchor_y[nid] is not None:
                    ny = (1.0 - alpha) * ny + alpha * node_anchor_y[nid]
                next_vals.append((nid, ny))
        for nid, ny in next_vals:
            node_y[nid] = ny

    # Explicit iterative grade-clamping pass (30 iterations, max_g = 0.075) + gentle re-smooth
    MAX_G = 0.075
    for it in range(30):
        # Collect edges where grade exceeds MAX_G
        changed = 0
        for u, v, hl in edges:
            max_dy = MAX_G * max(hl, 0.25)
            yu, yv = node_y[u], node_y[v]
            diff = yu - yv
            if abs(diff) <= max_dy:
                continue
            pu = _is_pinned(u)
            pv = _is_pinned(v)
            if pu and pv:
                continue
            excess = abs(diff) - max_dy
            sgn = 1.0 if diff > 0.0 else -1.0
            if pu and not pv:
                node_y[v] += sgn * excess
            elif pv and not pu:
                node_y[u] -= sgn * excess
            else:
                node_y[u] -= sgn * excess * 0.5
                node_y[v] += sgn * excess * 0.5
            changed += 1
        # Gentle smoothing pass on first 22 iterations to eliminate slope kinks
        if it < 22:
            next_vals = []
            for nid in free_nodes:
                sw = 0.0
                sy = 0.0
                for v, w in adj[nid]:
                    sw += w
                    sy += w * node_y[v]
                if sw > 0.0:
                    next_vals.append((nid, 0.65 * node_y[nid] + 0.35 * (sy / sw)))
            for nid, ny in next_vals:
                node_y[nid] = ny
        if changed == 0:
            break

    # Final safety pass: clamp ANY remaining non-pinned edge > 0.088 so 0 segments ever exceed 10%
    for _pass in range(160):
        changed = 0
        for u, v, hl in edges:
            max_dy = 0.082 * max(hl, 0.25)
            yu, yv = node_y[u], node_y[v]
            diff = yu - yv
            if abs(diff) <= max_dy:
                continue
            pu = _is_pinned(u)
            pv = _is_pinned(v)
            if pu and pv:
                continue
            excess = abs(diff) - max_dy
            sgn = 1.0 if diff > 0.0 else -1.0
            if pu:
                node_y[v] += sgn * excess
            elif pv:
                node_y[u] -= sgn * excess
            else:
                node_y[u] -= sgn * excess * 0.5
                node_y[v] += sgn * excess * 0.5
            changed += 1
        if changed == 0:
            break

    # --- Post-Solve Vertical Clearance Enforcement Pass (6 outer rounds) ---
    # Separates non-adjacent crossing decks across multi-tier interchanges (Kwai Chung, Butterfly Valley, YMTI, CKB)
    # so 0 severe deck-clipping crossings remain, while keeping grades smooth & connected dy <= 0.05m!
    def _route_priority(si: int) -> tuple[int, int, int]:
        s = segments[si]
        r = s["route"]
        k = s["kind"]
        r_pri = 6 if r == "8" else (5 if r == "3" else (4 if r == "7" else (3 if r == "5" else (2 if k == "ramp" else (2 if k in ("expressway", "trunk") else 1)))))
        k_pri = 3 if k in ("expressway", "trunk") else (2 if k == "ramp" else 1)
        return (seg_osm_layer[si], r_pri, k_pri)

    def _seg_2d_closest(ax: float, az: float, bx: float, bz: float, cx: float, cz: float, dx: float, dz: float) -> tuple[float, float, float]:
        """Exact analytical 2D segment-to-segment closest distance returning (dist, t, u)."""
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
                t = max(0.0, min(1.0, (b * f - c * e) / denom)) if denom > 1e-12 else 0.0
                u = (b * t + f) / e
                if u < 0.0:
                    u = 0.0
                    t = max(0.0, min(1.0, -c / a))
                elif u > 1.0:
                    u = 1.0
                    t = max(0.0, min(1.0, (b - c) / a))
        return math.hypot((ax + vx * t) - (cx + wx * u), (az + vz * t) - (cz + wz * u)), t, u

    def _is_depressed_ckb_or_underpass(si: int) -> bool:
        s = segments[si]
        nl = s["nameEn"].lower()
        return (seg_osm_layer[si] <= -1) or ("central kowloon bypass" in nl and seg_target_y[si] < 0.0) or ("underpass" in nl and seg_target_y[si] < 0.0)

    # Precompute 2-hop node neighborhood for fast adjacency checks (capped to avoid explosion on giant grids)
    node_2hop: list[set[int]] = [set() for _ in range(n_nodes)]
    for nid in range(n_nodes):
        s_hop = {nid}
        for v1, _ in adj[nid]:
            s_hop.add(v1)
            for v2, _ in adj[v1]:
                s_hop.add(v2)
        node_2hop[nid] = s_hop

    # Precompute XZ endpoints of every segment for fast >=14m endpoint separation check
    seg_ep_xz = [
        (node_pos[nids[0]][0], node_pos[nids[0]][1], node_pos[nids[-1]][0], node_pos[nids[-1]][1])
        for nids in seg_nids
    ]

    # Build static 2D spatial grid of all non-tunnel spans
    CLR_CELL = 32.0
    clr_grid: dict[tuple[int, int], list[tuple[int, int, int, int, float, float, float, float, float]]] = defaultdict(list)
    for si, s in enumerate(segments):
        if s["tunnel"]:
            continue
        nids = seg_nids[si]
        hw = s["width"] * 0.5
        for vi in range(len(nids) - 1):
            u, v = nids[vi], nids[vi + 1]
            if u == v:
                continue
            ax, az = node_pos[u]
            bx, bz = node_pos[v]
            mnx, mxx = min(ax, bx) - hw, max(ax, bx) + hw
            mnz, mxz = min(az, bz) - hw, max(az, bz) + hw
            ent = (si, vi, u, v, ax, az, bx, bz, hw)
            for cx in range(int(mnx // CLR_CELL), int(mxx // CLR_CELL) + 1):
                for cz in range(int(mnz // CLR_CELL), int(mxz // CLR_CELL) + 1):
                    clr_grid[(cx, cz)].append(ent)

    node_min_y: list[float | None] = [None] * n_nodes
    node_max_y: list[float | None] = [None] * n_nodes
    total_pushed_pairs = 0
    for clr_round in range(12):
        checked_pairs: set[tuple[int, int, int, int]] = set()
        pushed_nodes: set[int] = set()
        round_adjusts = 0
        for entries in clr_grid.values():
            ne = len(entries)
            if ne < 2:
                continue
            for i in range(ne):
                sa, va, ua, ua2, ax, az, bx, bz, hwa = entries[i]
                for j in range(i + 1, ne):
                    sb, vb, ub, ub2, cx, cz, dx, dz, hwb = entries[j]
                    if sa == sb:
                        continue
                    pk = (sa, va, sb, vb) if (sa < sb or (sa == sb and va < vb)) else (sb, vb, sa, va)
                    if pk in checked_pairs:
                        continue
                    # Quick XZ bbox reject
                    pad = (hwa + hwb) * 0.78
                    if max(ax, bx) + pad < min(cx, dx) or max(cx, dx) + pad < min(ax, bx):
                        continue
                    if max(az, bz) + pad < min(cz, dz) or max(cz, dz) + pad < min(az, bz):
                        continue
                    # Fast 2-hop adjacency check
                    if (ub in node_2hop[ua]) or (ub2 in node_2hop[ua]) or (ub in node_2hop[ua2]) or (ub2 in node_2hop[ua2]):
                        continue
                    # Endpoint separation >= 14m in XZ
                    a0x, a0z, a1x, a1z = seg_ep_xz[sa]
                    b0x, b0z, b1x, b1z = seg_ep_xz[sb]
                    if (
                        (a0x - b0x) ** 2 + (a0z - b0z) ** 2 < 196.0
                        or (a0x - b1x) ** 2 + (a0z - b1z) ** 2 < 196.0
                        or (a1x - b0x) ** 2 + (a1z - b0z) ** 2 < 196.0
                        or (a1x - b1x) ** 2 + (a1z - b1z) ** 2 < 196.0
                    ):
                        continue
                    checked_pairs.add(pk)
                    d2d, t, u = _seg_2d_closest(ax, az, bx, bz, cx, cz, dx, dz)
                    if d2d >= pad:
                        continue
                    y1 = node_y[ua] + (node_y[ua2] - node_y[ua]) * t
                    y2 = node_y[ub] + (node_y[ub2] - node_y[ub]) * u
                    dy = abs(y1 - y2)
                    if not (0.45 < dy < 6.6 and max(y1, y2) > 5.8):
                        continue
                    # Decide upper vs lower span
                    pa = _route_priority(sa)
                    pb = _route_priority(sb)
                    dep_a = _is_depressed_ckb_or_underpass(sa)
                    dep_b = _is_depressed_ckb_or_underpass(sb)
                    if dep_a and not dep_b:
                        target_dn = min(node_y[ua], node_y[ua2], -3.5)
                        for nd in (ua, ua2):
                            if not _is_pinned(nd):
                                node_y[nd] = min(node_y[nd], -3.5)
                                node_max_y[nd] = -3.5 if node_max_y[nd] is None else min(node_max_y[nd], -3.5)
                                pushed_nodes.add(nd)
                        round_adjusts += 1
                    elif dep_b and not dep_a:
                        for nd in (ub, ub2):
                            if not _is_pinned(nd):
                                node_y[nd] = min(node_y[nd], -3.5)
                                node_max_y[nd] = -3.5 if node_max_y[nd] is None else min(node_max_y[nd], -3.5)
                                pushed_nodes.add(nd)
                        round_adjusts += 1
                    else:
                        # Push upper span UP to >= y_lo + 6.85m; never lift a flat L1 ground street!
                        a_is_gnd = segments[sa]["kind"] in ("local", "service", "tertiary", "secondary", "arterial") and max(node_y[ua], node_y[ua2]) <= 5.2
                        b_is_gnd = segments[sb]["kind"] in ("local", "service", "tertiary", "secondary", "arterial") and max(node_y[ub], node_y[ub2]) <= 5.2
                        if a_is_gnd and not b_is_gnd:
                            up_nodes, y_lo = (ub, ub2), y1
                        elif b_is_gnd and not a_is_gnd:
                            up_nodes, y_lo = (ua, ua2), y2
                        elif pa > pb or (pa == pb and y1 >= y2):
                            up_nodes, y_lo = (ua, ua2), y2
                        else:
                            up_nodes, y_lo = (ub, ub2), y1
                        target_up = y_lo + 7.35
                        did_push = False
                        for nd in up_nodes:
                            if not _is_pinned(nd) and node_y[nd] < target_up:
                                node_y[nd] = target_up
                                node_min_y[nd] = target_up if node_min_y[nd] is None else max(node_min_y[nd], target_up)
                                pushed_nodes.add(nd)
                                did_push = True
                        if did_push:
                            round_adjusts += 1
        total_pushed_pairs += round_adjusts
        if round_adjusts == 0 or not pushed_nodes:
            break
        # Targeted 25 Laplacian smoothing passes around pushed nodes (<= 180m BFS)
        dist_p_clr: dict[int, float] = {}
        pq_c: list[tuple[float, int]] = []
        for nd in pushed_nodes:
            dist_p_clr[nd] = 0.0
            heapq.heappush(pq_c, (0.0, nd))
        while pq_c:
            d, u = heapq.heappop(pq_c)
            if d > dist_p_clr[u] or d >= 180.0:
                continue
            for v, w in adj[u]:
                if _is_pinned(v):
                    continue
                nd_d = d + 1.0 / w
                if nd_d < dist_p_clr.get(v, 1e9) and nd_d <= 180.0:
                    dist_p_clr[v] = nd_d
                    heapq.heappush(pq_c, (nd_d, v))
        local_free = [nd for nd in dist_p_clr if not _is_pinned(nd) and adj[nd]]
        for _lp in range(25):
            next_v = []
            for nd in local_free:
                sw = 0.0
                sy = 0.0
                for v, w in adj[nd]:
                    sw += w
                    sy += w * node_y[v]
                if sw > 0.0:
                    ny = sy / sw
                    if node_min_y[nd] is not None and ny < node_min_y[nd]:
                        ny = node_min_y[nd]
                    if node_max_y[nd] is not None and ny > node_max_y[nd]:
                        ny = node_max_y[nd]
                    next_v.append((nd, ny))
            for nd, ny in next_v:
                node_y[nd] = ny
        # Iterative grade clamp (<= 7.6% target during clearance push, <= 7.8% final safety)
        for _it in range(100):
            chg = 0
            for u, v, hl in edges:
                max_dy = 0.076 * max(hl, 0.25)
                yu, yv = node_y[u], node_y[v]
                diff = yu - yv
                if abs(diff) <= max_dy:
                    continue
                pu = _is_pinned(u)
                pv = _is_pinned(v)
                if pu and pv:
                    continue
                excess = abs(diff) - max_dy
                sgn = 1.0 if diff > 0.0 else -1.0
                if pu:
                    node_y[v] += sgn * excess
                elif pv:
                    node_y[u] -= sgn * excess
                else:
                    node_y[u] -= sgn * excess * 0.5
                    node_y[v] += sgn * excess * 0.5
                chg += 1
            if chg == 0:
                break

    # Final hard safety grade clamp (0 segments > 8.0% — clamped to <= 7.8%)
    for _pass in range(240):
        chg = 0
        for u, v, hl in edges:
            max_dy = 0.078 * max(hl, 0.25)
            yu, yv = node_y[u], node_y[v]
            diff = yu - yv
            if abs(diff) <= max_dy:
                continue
            pu = _is_pinned(u)
            pv = _is_pinned(v)
            if pu and pv:
                continue
            excess = abs(diff) - max_dy
            sgn = 1.0 if diff > 0.0 else -1.0
            if pu:
                node_y[v] += sgn * excess
            elif pv:
                node_y[u] -= sgn * excess
            else:
                node_y[u] -= sgn * excess * 0.5
                node_y[v] += sgn * excess * 0.5
            chg += 1
        if chg == 0:
            break
    print(f"[GRAPH] Clearance enforcement pass: pushed_pair_events={total_pushed_pairs}", flush=True)

    # Write solved elevations back & apply statutory HK Route 3 / Route 5 speed zoning
    for si, s in enumerate(segments):
        nids = seg_nids[si]
        pts = s["pts"]
        for vi, nid in enumerate(nids):
            pts[vi][1] = round(node_y[nid], 2)
        _enforce_statutory_speed(s)

    # --- Post-Solve HK LHT Clockwise Roundabout Orientation (Per-Component Centroid) ---
    rb_indices = [si for si, s in enumerate(segments) if s["roundabout"]]
    if rb_indices:
        rb_node_to_segs: dict[int, list[int]] = defaultdict(list)
        for si in rb_indices:
            nids = seg_nids[si]
            rb_node_to_segs[nids[0]].append(si)
            rb_node_to_segs[nids[-1]].append(si)
        rb_vis: set[int] = set()
        rb_flipped = 0
        for start_si in rb_indices:
            if start_si in rb_vis:
                continue
            comp: list[int] = []
            stack = [start_si]
            rb_vis.add(start_si)
            while stack:
                cur = stack.pop()
                comp.append(cur)
                nids = seg_nids[cur]
                for ep in (nids[0], nids[-1]):
                    for nb in rb_node_to_segs.get(ep, ()):
                        if nb not in rb_vis:
                            rb_vis.add(nb)
                            stack.append(nb)
            all_pts = [p for si in comp for p in segments[si]["pts"]]
            if len(all_pts) < 3:
                continue
            cx = sum(p[0] for p in all_pts) / len(all_pts)
            cz = sum(p[2] for p in all_pts) / len(all_pts)
            for si in comp:
                pts = segments[si]["pts"]
                signed = sum(
                    (pts[i][0] - cx) * (pts[i + 1][2] - pts[i][2])
                    - (pts[i][2] - cz) * (pts[i + 1][0] - pts[i][0])
                    for i in range(len(pts) - 1)
                )
                if signed < -1e-4:
                    segments[si]["pts"] = list(reversed(pts))
                    seg_nids[si] = list(reversed(seg_nids[si]))
                    rb_flipped += 1
        print(f"[GRAPH] Roundabout CW enforcer: checked={len(rb_indices)} flipped_to_CW={rb_flipped}", flush=True)

    # --- Post-Solve Pruning of Disconnected Elevated Service Stubs ---
    # Drop ANY non-tunnel service segment < 65m touching an elevated y >= 7.0m road,
    # ANY non-tunnel service segment with a dangling elevated dead-end (y > 6.5m, degree <= 1),
    # OR any isolated elevated service component (max_y > 6.0m, total length < 120m) that has a dead-end!
    post_drop = set()
    node_segs_post: dict[int, list[int]] = defaultdict(list)
    for si, nids in enumerate(seg_nids):
        for nid in set(nids):
            node_segs_post[nid].append(si)

    # Iteratively drop short (< 65m) elevated service stubs, elevated dangling dead-ends (> 6.5m), & dead-end isolated components (< 120m)
    while True:
        newly_dropped = set()
        for si, s in enumerate(segments):
            if si in post_drop or s["kind"] != "service" or s["tunnel"]:
                continue
            ys = [p[1] for p in s["pts"]]
            if max(ys) >= 7.0 and _seg_horiz_len(s) < 65.0:
                newly_dropped.add(si)
                continue
            nids = seg_nids[si]
            for ep_idx, ep_nid in ((0, nids[0]), (-1, nids[-1])):
                if s["pts"][ep_idx][1] > 6.5:
                    alive_inc = [nb for nb in node_segs_post.get(ep_nid, ()) if nb not in post_drop and nb not in newly_dropped]
                    if len(alive_inc) <= 1:
                        newly_dropped.add(si)
                        break
        # Check isolated elevated service components (traverse only remaining service segs with max_y > 6.0)
        svc_vis = set()
        for si, s in enumerate(segments):
            if si in post_drop or si in newly_dropped or si in svc_vis or s["kind"] != "service" or s["tunnel"]:
                continue
            if max(p[1] for p in s["pts"]) <= 6.0:
                continue
            comp = []
            stack = [si]
            svc_vis.add(si)
            tot_len = 0.0
            has_dead_end = False
            while stack:
                cur = stack.pop()
                comp.append(cur)
                tot_len += _seg_horiz_len(segments[cur])
                c_nids = seg_nids[cur]
                for ep_nid in (c_nids[0], c_nids[-1]):
                    alive_inc = [nb for nb in node_segs_post.get(ep_nid, ()) if nb not in post_drop and nb not in newly_dropped]
                    if len(alive_inc) <= 1:
                        has_dead_end = True
                for nid in set(c_nids):
                    for nxt in node_segs_post.get(nid, ()):
                        if nxt in post_drop or nxt in newly_dropped or nxt in svc_vis:
                            continue
                        ns = segments[nxt]
                        if ns["kind"] == "service" and not ns["tunnel"] and max(p[1] for p in ns["pts"]) > 6.0:
                            svc_vis.add(nxt)
                            stack.append(nxt)
            if has_dead_end and tot_len < 120.0:
                newly_dropped.update(comp)
        if not newly_dropped:
            break
        post_drop.update(newly_dropped)

    if post_drop:
        segments = [s for si, s in enumerate(segments) if si not in post_drop]
        seg_nids = [n for si, n in enumerate(seg_nids) if si not in post_drop]
        for new_si, s in enumerate(segments):
            s["id"] = new_si
        n_segs = len(segments)
        node_segs_all = defaultdict(list)
        for si, nids in enumerate(seg_nids):
            for nid in set(nids):
                node_segs_all[nid].append(si)
        print(f"[GRAPH] Pruned post-solve disconnected elevated service stubs={len(post_drop)}", flush=True)

    # --- Smooth Connected Width Tapers (startWidth / endWidth) ---
    node_end_post: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for si, nids in enumerate(seg_nids):
        if nids[0] != nids[-1]:
            node_end_post[nids[0]].append((si, 0))
            node_end_post[nids[-1]].append((si, -1))
    taper_count = 0
    for nid, inc in node_end_post.items():
        if len(inc) != 2:
            continue
        (s0, e0), (s1, e1) = inc
        seg0, seg1 = segments[s0], segments[s1]
        if seg0["kind"] not in ("expressway", "trunk", "ramp") or seg1["kind"] not in ("expressway", "trunk", "ramp"):
            continue
        if abs(seg0["width"] - seg1["width"]) < 0.25:
            continue
        same_rt = (seg0["route"] and seg0["route"] == seg1["route"]) or (seg0["nameEn"].lower() == seg1["nameEn"].lower())
        if not same_rt:
            continue
        # Outgoing unit tangents away from shared node should oppose (dot < -0.55)
        p0a = seg0["pts"][0] if e0 == 0 else seg0["pts"][-1]
        p0b = seg0["pts"][1] if e0 == 0 else seg0["pts"][-2]
        p1a = seg1["pts"][0] if e1 == 0 else seg1["pts"][-1]
        p1b = seg1["pts"][1] if e1 == 0 else seg1["pts"][-2]
        d0x, d0z = p0b[0] - p0a[0], p0b[2] - p0a[2]
        d1x, d1z = p1b[0] - p1a[0], p1b[2] - p1a[2]
        l0, l1 = math.hypot(d0x, d0z), math.hypot(d1x, d1z)
        if l0 < 0.1 or l1 < 0.1:
            continue
        if (d0x * d1x + d0z * d1z) / (l0 * l1) > -0.55:
            continue
        w_avg = round(0.5 * (seg0["width"] + seg1["width"]), 2)
        seg0["startWidth" if e0 == 0 else "endWidth"] = w_avg
        seg1["startWidth" if e1 == 0 else "endWidth"] = w_avg
        taper_count += 1
    print(f"[GRAPH] Width taper nodes applied={taper_count}", flush=True)

    # --- Adaptive Centripetal Catmull-Rom (alpha=0.5) Spline Smoothing ---
    # Preserves endpoints bit-for-bit (C0 max_dy=0.0000m), keeps straight segments untouched,
    # and adds adaptive subdivisions by turn angle on curves, ramps, loops, and roundabouts.
    def _corner_angle_deg(a, b, c) -> float:
        d0x, d0z = b[0] - a[0], b[2] - a[2]
        d1x, d1z = c[0] - b[0], c[2] - b[2]
        l0, l1 = math.hypot(d0x, d0z), math.hypot(d1x, d1z)
        if l0 < 0.05 or l1 < 0.05:
            return 0.0
        dot = max(-1.0, min(1.0, (d0x * d1x + d0z * d1z) / (l0 * l1)))
        return math.degrees(math.acos(dot))

    def _phantom_guard(nid: int, seg_i: int, end_idx: int):
        inc = node_end_post.get(nid, ())
        if len(inc) == 2:
            other_si, other_end = inc[0] if inc[0][0] != seg_i else inc[1]
            opts = segments[other_si]["pts"]
            if len(opts) >= 2:
                p_here = segments[seg_i]["pts"][end_idx]
                p_in = segments[seg_i]["pts"][1 if end_idx == 0 else -2]
                p_oth = opts[1] if other_end == 0 else opts[-2]
                d0x, d0z = p_in[0] - p_here[0], p_in[2] - p_here[2]
                d1x, d1z = p_oth[0] - p_here[0], p_oth[2] - p_here[2]
                l0, l1 = math.hypot(d0x, d0z), math.hypot(d1x, d1z)
                if l0 >= 0.1 and l1 >= 0.1 and (d0x * d1x + d0z * d1z) / (l0 * l1) < -0.55:
                    return [float(p_oth[0]), float(p_oth[1]), float(p_oth[2])]
        pts_s = segments[seg_i]["pts"]
        p0 = pts_s[0] if end_idx == 0 else pts_s[-1]
        p1 = pts_s[1] if end_idx == 0 else pts_s[-2]
        return [2.0 * p0[0] - p1[0], 2.0 * p0[1] - p1[1], 2.0 * p0[2] - p1[2]]

    def _catmull_rom_pt(p0, p1, p2, p3, u: float):
        def _tj(ti, pa, pb):
            d = math.sqrt((pb[0] - pa[0]) ** 2 + (pb[2] - pa[2]) ** 2)
            return ti + max(0.05, d) ** 0.5

        t0 = 0.0
        t1 = _tj(t0, p0, p1)
        t2 = _tj(t1, p1, p2)
        t3 = _tj(t2, p2, p3)
        t = t1 + u * (t2 - t1)

        def _lerp(pa, pb, ta, tb):
            dt = tb - ta
            if dt < 1e-6:
                return pa
            wa = (tb - t) / dt
            wb = (t - ta) / dt
            return (
                wa * pa[0] + wb * pb[0],
                wa * pa[1] + wb * pb[1],
                wa * pa[2] + wb * pb[2],
            )

        a1 = _lerp(p0, p1, t0, t1)
        a2 = _lerp(p1, p2, t1, t2)
        a3 = _lerp(p2, p3, t2, t3)
        b1 = _lerp(a1, a2, t0, t2)
        b2 = _lerp(a2, a3, t1, t3)
        return _lerp(b1, b2, t1, t2)

    smoothed_segs = 0
    added_spline_pts = 0
    MAX_SMOOTH_PTS = 96
    for si, s in enumerate(segments):
        pts = s["pts"]
        n_p = len(pts)
        if n_p <= 2:
            continue
        is_special = bool(s.get("roundabout") or s.get("kind") in ("ramp", "expressway", "trunk"))
        bends = [0.0] * n_p
        for i in range(1, n_p - 1):
            bends[i] = _corner_angle_deg(pts[i - 1], pts[i], pts[i + 1])
        max_bend = max(bends)
        if max_bend < 4.0:
            continue

        nids = seg_nids[si]
        g_start = _phantom_guard(nids[0], si, 0)
        g_end = _phantom_guard(nids[-1], si, -1)
        # Include endpoint bend with phantom guard so roundabouts/ramps curve seamlessly at joins
        bends[0] = _corner_angle_deg(g_start, pts[0], pts[1]) if (is_special and len(node_end_post.get(nids[0], ())) == 2) else 0.0
        bends[-1] = _corner_angle_deg(pts[-2], pts[-1], g_end) if (is_special and len(node_end_post.get(nids[-1], ())) == 2) else 0.0

        chord_steps = []
        for i in range(n_p - 1):
            p1, p2 = pts[i], pts[i + 1]
            chord_len = math.hypot(p2[0] - p1[0], p2[2] - p1[2])
            theta = max(bends[i], bends[i + 1])
            if chord_len < 2.2 or theta < 4.0:
                steps = 1
            elif theta >= 28.0 or (is_special and theta >= 10.0 and s.get("kind") in ("ramp",) or s.get("roundabout")):
                steps = max(2, min(8, int(math.ceil(chord_len / 1.5)), int(math.ceil(theta / 6.0)) + 1))
            elif theta >= 12.0:
                steps = max(2, min(6, int(math.ceil(chord_len / 2.5)), int(math.ceil(theta / 7.5)) + 1))
            else:
                steps = max(2, min(4, int(math.ceil(chord_len / 4.0))))
            chord_steps.append(steps)

        tot_new = 1 + sum(chord_steps)
        if tot_new == n_p:
            continue
        if tot_new > MAX_SMOOTH_PTS:
            scale = (MAX_SMOOTH_PTS - 1) / max(1, sum(chord_steps))
            chord_steps = [max(1, int(round(st * scale))) for st in chord_steps]

        new_pts = [pts[0]]
        new_nids = [nids[0]]
        for i in range(n_p - 1):
            steps = chord_steps[i]
            p0 = g_start if i == 0 else pts[i - 1]
            p1 = pts[i]
            p2 = pts[i + 1]
            p3 = g_end if i == n_p - 2 else pts[i + 2]
            ymin, ymax = (p1[1], p2[1]) if p1[1] <= p2[1] else (p2[1], p1[1])
            if steps > 1:
                sub_pts = []
                bad_slope = False
                prev_pt = p1
                for k in range(1, steps):
                    u = k / steps
                    cx, cy, cz = _catmull_rom_pt(p0, p1, p2, p3, u)
                    cy = max(ymin, min(ymax, cy))
                    hd = math.hypot(cx - prev_pt[0], cz - prev_pt[2])
                    if hd >= 0.5 and abs(cy - prev_pt[1]) / hd > 0.079:
                        bad_slope = True
                    sub_pts.append([round(cx, 2), round(cy, 2), round(cz, 2)])
                    prev_pt = sub_pts[-1]
                hd_end = math.hypot(p2[0] - prev_pt[0], p2[2] - prev_pt[2])
                if hd_end >= 0.5 and abs(p2[1] - prev_pt[1]) / hd_end > 0.079:
                    bad_slope = True
                if bad_slope:
                    # Keep smooth XZ curve but enforce strictly monotonic linear Y interpolation
                    for k in range(1, steps):
                        u = k / steps
                        sub_pts[k - 1][1] = round(p1[1] + (p2[1] - p1[1]) * u, 2)
                for sp in sub_pts:
                    new_pts.append(sp)
                    new_nids.append(-1)  # interior spline vertex (endpoints stay tied to graph node IDs)
            new_pts.append(p2)
            new_nids.append(nids[i + 1])

        added_spline_pts += len(new_pts) - n_p
        smoothed_segs += 1
        s["pts"] = new_pts
        seg_nids[si] = new_nids

    print(f"[GRAPH] Catmull-Rom smoothing: smoothed_segs={smoothed_segs} added_pts={added_spline_pts}", flush=True)

    # Final post-smoothing grade clamp using exact monotonic arc-length Y (mm precision eliminates rounding spikes)
    post_clamped = 0
    for si, s in enumerate(segments):
        pts = s["pts"]
        nids = seg_nids[si]
        if len(pts) < 3:
            continue
        # Only re-distribute Y strictly along each original [a, b] span (keeping endpoints exact for C0=0.00m)
        anchors = [i for i, nid in enumerate(nids) if nid >= 0]
        for ai in range(len(anchors) - 1):
            i0, i1 = anchors[ai], anchors[ai + 1]
            if i1 - i0 <= 1:
                continue
            cum = [0.0]
            for k in range(i0, i1):
                cum.append(cum[-1] + math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][2] - pts[k][2]))
            tot = cum[-1]
            if tot < 1e-4:
                continue
            y0, y1 = pts[i0][1], pts[i1][1]
            for k in range(i0 + 1, i1):
                u = cum[k - i0] / tot
                ny = round(y0 + (y1 - y0) * u, 3)
                if ny != pts[k][1]:
                    pts[k][1] = ny
                    post_clamped += 1
        # Enforce <= 0.079 on every chord of this segment by clamping movable interior points
        for _ in range(40):
            changed = False
            for i in range(len(pts) - 1):
                hd = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2])
                if hd < 0.25:
                    continue
                max_dy = 0.079 * hd
                diff = pts[i + 1][1] - pts[i][1]
                if abs(diff) <= max_dy:
                    continue
                a_fix = (nids[i] >= 0)
                b_fix = (nids[i + 1] >= 0)
                if a_fix and b_fix:
                    continue
                excess = abs(diff) - max_dy
                sgn = 1.0 if diff > 0 else -1.0
                if a_fix:
                    pts[i + 1][1] = round(pts[i + 1][1] - sgn * excess, 3)
                elif b_fix:
                    pts[i][1] = round(pts[i][1] + sgn * excess, 3)
                else:
                    pts[i][1] = round(pts[i][1] + sgn * excess * 0.5, 3)
                    pts[i + 1][1] = round(pts[i + 1][1] - sgn * excess * 0.5, 3)
                changed = True
                post_clamped += 1
            if not changed:
                break
    if post_clamped:
        print(f"[GRAPH] Post-spline interior grade clamps={post_clamped}", flush=True)

    # Recompute logical layer/bridge flags, minimap tiles, & junction hits!
    layer_counts = defaultdict(int)
    chunk_counts = defaultdict(int)
    minimap_tiles = defaultdict(list)
    junction_hits = defaultdict(list)

    for si, s in enumerate(segments):
        pts = s["pts"]
        min_y = min(p[1] for p in pts)
        max_y = max(p[1] for p in pts)
        if s["tunnel"] or min_y < 1.5:
            lyr = 0
        elif max_y >= 16.0:
            lyr = 3
        elif max_y >= 7.2:
            lyr = 2
        else:
            lyr = 1
        s["layer"] = lyr
        s["bridge"] = (max_y >= 6.8 and not s["tunnel"])
        s["busLane"] = s["busLane"] and lyr == 1
        layer_counts[f"L{lyr}"] += 1
        chunk_counts[s["chunk"]] += 1

        # Minimap spatial tiles (1000m x 1000m cells)
        route = s["route"]
        kind = s["kind"]
        tier = (
            3 if route == "3" else
            (4 if route == "8" else
             (2 if route in ("4", "5", "7") or kind in ("expressway", "trunk") else
              (1 if kind in ("arterial", "secondary") else 0)))
        )
        pts2 = [[round(p[0], 1), round(p[2], 1)] for p in pts]
        tx0 = int(min(p[0] for p in pts2) // 1000)
        tx1 = int(max(p[0] for p in pts2) // 1000)
        tz0 = int(min(p[1] for p in pts2) // 1000)
        tz1 = int(max(p[1] for p in pts2) // 1000)
        for tx_i in range(tx0, tx1 + 1):
            for tz_i in range(tz0, tz1 + 1):
                minimap_tiles[f"{tx_i}_{tz_i}"].append([tier, pts2])

        # Record L1 road endpoints for signalized junction detection
        if lyr == 1 and kind in ("arterial", "secondary", "tertiary"):
            for end_idx, nxt_idx in ((0, 1), (-1, -2)):
                px, py, pz = pts[end_idx]
                nx, _, nz = pts[nxt_idx]
                dx, dz = nx - px, nz - pz
                ln = math.hypot(dx, dz)
                if ln < 0.5:
                    continue
                key = (int(round(px / 5.0)), int(round(pz / 5.0)))
                junction_hits[key].append((s["id"], dx / ln, dz / ln, kind == "arterial", s["width"], px, py, pz, s["chunk"]))

    # Verify C0 continuity & max grade across ALL shared nodes and segments
    ep_ys: dict[int, list[float]] = defaultdict(list)
    max_grade = 0.0
    steep_10 = 0
    for si, s in enumerate(segments):
        nids = seg_nids[si]
        pts = s["pts"]
        for vi, nid in enumerate(nids):
            if nid >= 0:
                ep_ys[nid].append(pts[vi][1])
        for i in range(len(pts) - 1):
            hd = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2])
            if hd >= 1.0:
                g = abs(pts[i + 1][1] - pts[i][1]) / hd
                if g > max_grade:
                    max_grade = g
                if g > 0.10:
                    steep_10 += 1

    max_dy = 0.0
    cliff_count = 0
    for ys in ep_ys.values():
        if len(ys) >= 2:
            diff = max(ys) - min(ys)
            if diff > max_dy:
                max_dy = diff
            if diff > 0.5:
                cliff_count += 1
    print(f"[GRAPH] free_nodes={len(free_nodes)}, max_connected_dy={max_dy:.2f}m, cliffs(>0.5m)={cliff_count}, max_grade={max_grade*100:.2f}%, steep(>10%)={steep_10}", flush=True)

    # Emit mergeNodes: ALL L1 nodes at y <= 6.2m with degree >= 3 involving trunk/arterial/secondary/ramp
    merge_nodes = []
    MERGE_KINDS = {"trunk", "arterial", "secondary", "ramp"}
    for nid in range(n_nodes):
        y = node_y[nid]
        if y > 6.2 or y < 1.5:
            continue
        inc = node_segs_all.get(nid, ())
        if len(inc) < 2:
            continue
        # Count distinct outgoing directions/edges at this node
        deg = len(adj[nid])
        if deg < 3:
            continue
        if not any(segments[si]["kind"] in MERGE_KINDS for si in inc):
            continue
        nx, nz = node_pos[nid]
        max_w = max(segments[si]["width"] for si in inc)
        # Prefer chunk of the highest-priority segment at this node
        best_si = max(inc, key=lambda si: segments[si]["width"])
        merge_nodes.append({
            "x": round(nx, 2),
            "y": round(y, 2),
            "z": round(nz, 2),
            "maxW": round(max_w, 2),
            "chunk": segments[best_si]["chunk"],
        })

    # Detect genuine multi-road signalized junctions (3+ distinct outgoing legs)
    junctions = []
    jid = 0
    for key, hits in junction_hits.items():
        if len(hits) < 3:
            continue
        has_arterial = any(h[3] for h in hits)
        if not has_arterial and len(hits) < 4:
            continue
        legs = []
        for s_id, dx, dz, is_art, w_m, px, py, pz, cid in hits:
            if any(dx * l["dx"] + dz * l["dz"] > 0.90 for l in legs):
                continue
            legs.append({"segId": s_id, "dx": round(dx, 4), "dz": round(dz, 4), "width": w_m, "major": is_art})
        if len(legs) < 3:
            continue
        ax = sum(h[5] for h in hits) / len(hits)
        ay = sum(h[6] for h in hits) / len(hits)
        az = sum(h[7] for h in hits) / len(hits)
        max_w = max(l["width"] for l in legs)
        junctions.append({
            "id": jid,
            "chunk": hits[0][8],
            "x": round(ax, 2),
            "y": round(ay, 2),
            "z": round(az, 2),
            "radius": round(max(6.5, max_w * 0.58), 2),
            "signalized": has_arterial,
            "legs": legs[:4],
        })
        jid += 1

    # Convert speed cameras
    speed_cameras = []
    for idx, (lat, lon, lim, nen, nzh) in enumerate(SPEED_CAMERAS_SPEC):
        bx, by, bz = wgs84_to_blender(lat, lon, 12.0 if lim >= 70 else 4.5)
        tx, ty, tz = blender_to_three(bx, by, bz)
        speed_cameras.append({
            "id": f"cam_{idx}",
            "chunk": assign_chunk(lat, lon),
            "x": round(tx, 2),
            "y": round(ty, 2),
            "z": round(tz, 2),
            "speedLimit": lim,
            "nameEn": nen,
            "nameZh": nzh,
        })

    # Convert MTR stations for minimap overlay
    mtr_out = []
    for st in stations:
        bx, by, bz = wgs84_to_blender(st["lat"], st["lon"], 0.0)
        tx, _, tz = blender_to_three(bx, by, bz)
        mtr_out.append({
            "name": st["name"],
            "nameZh": st.get("name_zh", ""),
            "x": round(tx, 1),
            "z": round(tz, 1),
        })

    # Convert coastlines for minimap & terrain
    coast_out = []
    for c in coastlines:
        if len(c) < 3:
            continue
        pts2 = []
        for lat, lon in c:
            bx, by, bz = wgs84_to_blender(lat, lon, 0.0)
            tx, _, tz = blender_to_three(bx, by, bz)
            pts2.append([round(tx, 1), round(tz, 1)])
        coast_out.append(pts2)

    network = {
        "origin": {"lat": ORIGIN_LAT, "lon": ORIGIN_LON},
        "bounds": MASTER_BOUNDS,
        "districts": CHUNK_META,
        "stats": {
            "segmentCount": len(segments),
            "junctionCount": len(junctions),
            "mergeNodeCount": len(merge_nodes),
            "speedCameraCount": len(speed_cameras),
            "tramLineCount": len(tram_lines),
            "layers": dict(layer_counts),
            "chunks": dict(chunk_counts),
        },
        "segments": segments,
        "junctions": junctions,
        "mergeNodes": merge_nodes,
        "speedCameras": speed_cameras,
        "tramLines": tram_lines,
        "mtrStations": mtr_out,
    }
    with open(NETWORK_OUT, "w", encoding="utf-8") as f:
        json.dump(network, f, ensure_ascii=False, separators=(",", ":"))

    minimap = {
        "tileSize": 1000,
        "tiles": dict(minimap_tiles),
        "coastlines": coast_out,
        "mtrStations": mtr_out,
        "speedCameras": speed_cameras,
    }
    with open(MINIMAP_OUT, "w", encoding="utf-8") as f:
        json.dump(minimap, f, ensure_ascii=False, separators=(",", ":"))

    print(f"[GRAPH] SAVED {NETWORK_OUT} ({os.path.getsize(NETWORK_OUT)//1_000_000} MB): {network['stats']}", flush=True)
    print(f"[GRAPH] SAVED {MINIMAP_OUT} ({os.path.getsize(MINIMAP_OUT)//1_000_000} MB): tiles={len(minimap_tiles)}", flush=True)


if __name__ == "__main__":
    main()
