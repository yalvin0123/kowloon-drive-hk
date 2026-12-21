"""Automated zero-regression placement validator enforcing all 9 Game Bugs & Milestone 1 rules.

Checks requested chunks (defaults to all 13 chunks):
  1. 100% official 43 HK TD Chapter 8 Road Sign/*.PNG (ZERO Old Draft)
  2. Strict LHT facing orientation: signs dot <= -0.95, traffic signals dot >= 0.95
  3. Zero overlapping poles (sep >= 0.7m, including gantry legs when recorded)
  4. Overhead gantry clearance >= 5.5m
  5. Zero poles clipping into LandsD buildings (assets/landsd/accepted_landsd_<chunk>.json when present)
  6. Valid statutory HK speed limits (50/70/80/100) & bilingual nameEn/nameZh on 100% of road_network.json segments
Exits non-zero on ANY error!
"""
import json
import math
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import CHUNK_IDS, PUBLIC_GLOBAL, PROJECT_ROOT, chunk_dir
from lib.sign_catalog import SIGN_BY_NAME, ATLAS_JSON
from lib.lod_rules import VALID_HK_SPEED_LIMITS, MIN_GANTRY_CLEARANCE_M, MIN_FACING_DOT

try:
    from lib.config import LANDSD_DIR
except ImportError:
    LANDSD_DIR = os.path.join(PROJECT_ROOT, "assets", "landsd")


def _point_in_ring(px: float, py: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _dist_sq_to_ring(px: float, py: float, ring: list[list[float]]) -> float:
    best = 1e18
    n = len(ring)
    for i in range(n):
        ax, ay = ring[i][0], ring[i][1]
        bx, by = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-8 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
        qx, qy = ax + t * dx, ay + t * dy
        d2 = (px - qx) ** 2 + (py - qy) ** 2
        if d2 < best:
            best = d2
    return best


def _load_building_grid(chunk_id: str, cell: float = 64.0) -> tuple[dict, int]:
    path = os.path.join(LANDSD_DIR, f"accepted_landsd_{chunk_id}.json")
    if not os.path.exists(path):
        return {}, 0
    with open(path, "r", encoding="utf-8") as f:
        bldgs = json.load(f)
    grid: dict[tuple[int, int], list] = {}
    count = 0
    for b in bldgs:
        ring = b.get("ring")
        if not ring or len(ring) < 3:
            continue
        xs = [p[0] for p in ring]
        ys = [p[1] for p in ring]
        entry = (
            b.get("id", "?"),
            ring,
            min(xs), max(xs), min(ys), max(ys),
            float(b.get("z0", 0.0)), float(b.get("z1", 100.0)),
        )
        pad = 1.0
        c0x, c1x = int(math.floor((entry[2] - pad) / cell)), int(math.floor((entry[3] + pad) / cell))
        c0y, c1y = int(math.floor((entry[4] - pad) / cell)), int(math.floor((entry[5] + pad) / cell))
        for cx in range(c0x, c1x + 1):
            for cy in range(c0y, c1y + 1):
                grid.setdefault((cx, cy), []).append(entry)
        count += 1
    return grid, count


def _check_building_clip(x: float, y: float, z0: float, z1: float, bldg_grid: dict, tol: float = 0.05, cell: float = 64.0):
    if not bldg_grid:
        return None
    tol2 = tol * tol
    for bid, ring, minx, maxx, miny, maxy, bz0, bz1 in bldg_grid.get(
        (int(math.floor(x / cell)), int(math.floor(y / cell))), ()
    ):
        if z1 < bz0 or z0 > bz1:
            continue
        if x < minx - tol or x > maxx + tol or y < miny - tol or y > maxy + tol:
            continue
        if _point_in_ring(x, y, ring):
            return bid
        if tol > 0.0 and _dist_sq_to_ring(x, y, ring) < tol2:
            return bid
    return None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    target_chunks = args if args else CHUNK_IDS
    unknown = [c for c in target_chunks if c not in CHUNK_IDS]
    if unknown:
        print(f"[VALIDATE] Unknown chunk IDs: {unknown}", flush=True)
        sys.exit(2)

    errors = []
    warnings = []

    # 0. Verify atlas integrity (strictly 43 official signs, zero Old Draft)
    if os.path.exists(ATLAS_JSON):
        with open(ATLAS_JSON, "r", encoding="utf-8") as f:
            atlas = json.load(f)
        atlas_signs = atlas.get("signs", {})
        if len(atlas_signs) != 43:
            errors.append(f"hk_signs_atlas.json expected 43 signs, found {len(atlas_signs)}")
        for sname in atlas_signs:
            if sname not in SIGN_BY_NAME or "old draft" in sname.lower():
                errors.append(f"hk_signs_atlas.json contains non-official sign: {sname}")
    else:
        warnings.append(f"Missing {ATLAS_JSON}")

    with open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8") as f:
        net = json.load(f)

    # 1. Validate road_network.json schema & speed limits
    bad_speed = 0
    bad_name = 0
    for s in net["segments"]:
        if s["speedLimit"] not in VALID_HK_SPEED_LIMITS:
            bad_speed += 1
        if not s.get("nameEn") or not s.get("nameZh"):
            bad_name += 1
    if bad_speed:
        errors.append(f"road_network.json has {bad_speed} segments with invalid HK speed limits")
    if bad_name:
        errors.append(f"road_network.json has {bad_name} segments missing bilingual nameEn/nameZh")

    # 2. Validate requested chunks' signs & signals JSON
    total_signs = 0
    total_gantries = 0
    total_signals = 0
    total_bldgs_checked = 0
    total_bldg_clips = 0
    used_sign_names = set()

    for cid in target_chunks:
        sp = os.path.join(chunk_dir(cid), f"signs_{cid}.json")
        if not os.path.exists(sp):
            warnings.append(f"Missing {sp}")
            continue
        with open(sp, "r", encoding="utf-8") as f:
            data = json.load(f)

        bldg_grid, bldg_count = _load_building_grid(cid)
        total_bldgs_checked += bldg_count
        chunk_clips = 0
        chunk_gantries = 0

        poles = []
        for rec in data.get("signs", []):
            total_signs += 1
            sname = rec["sign"]
            if sname not in SIGN_BY_NAME or "old draft" in sname.lower():
                errors.append(f"[{cid}] Non-official sign texture: {sname}")
            used_sign_names.add(sname)

            fn = rec["frontNormal"]
            ld = rec["laneDir"]
            dot = fn[0] * ld[0] + fn[1] * ld[1]
            if dot > -MIN_FACING_DOT:
                errors.append(f"[{cid}] Sign {sname} misoriented (dot={dot:.3f}, expected <= -{MIN_FACING_DOT})")

            if rec["kind"] == "gantry":
                chunk_gantries += 1
                total_gantries += 1
                if rec["clearanceM"] < MIN_GANTRY_CLEARANCE_M:
                    errors.append(f"[{cid}] Gantry {sname} clearance too low ({rec['clearanceM']}m < {MIN_GANTRY_CLEARANCE_M}m)")

            # Collect pole XY positions (roadside pole + both gantry legs if recorded)
            rec_poles = []
            if "poleXY" in rec:
                rec_poles.append(rec["poleXY"])
            if "poleLeftXY" in rec:
                rec_poles.append(rec["poleLeftXY"])
            if "poleRightXY" in rec:
                rec_poles.append(rec["poleRightXY"])

            pz0 = float(rec.get("poleZ0", rec["pos"][1] - rec.get("clearanceM", 2.5)))
            pz1 = float(rec.get("poleZ1", rec["pos"][1]))
            for px, py in rec_poles:
                for ox, oy in poles:
                    if math.hypot(px - ox, py - oy) < 0.7:
                        errors.append(f"[{cid}] Overlapping sign poles at ({px}, {py})")
                        break
                poles.append((px, py))

                hit = _check_building_clip(px, py, pz0, pz1, bldg_grid, tol=0.05)
                if hit is not None:
                    chunk_clips += 1
                    total_bldg_clips += 1
                    errors.append(f"[{cid}] Sign {sname} pole ({px},{py}) clips LandsD building {hit}")

        for sig in data.get("signals", []):
            total_signals += 1
            fn = sig["frontNormal"]
            ld = sig["legDir"]
            dot = fn[0] * ld[0] + fn[1] * ld[1]
            if dot < MIN_FACING_DOT:
                errors.append(f"[{cid}] Traffic signal misoriented (dot={dot:.3f}, expected >= {MIN_FACING_DOT})")

            # Convert Three.js Y-up [x, y_elev, z] -> Blender Z-up XY (x, -z)
            sx, sy = sig["pos"][0], -sig["pos"][2]
            sz0 = float(sig.get("poleZ0", sig["pos"][1] - 3.6))
            sz1 = float(sig.get("poleZ1", sig["pos"][1] + 0.85))
            hit = _check_building_clip(sx, sy, sz0, sz1, bldg_grid, tol=0.05)
            if hit is not None:
                chunk_clips += 1
                total_bldg_clips += 1
                errors.append(f"[{cid}] Signal j={sig.get('junctionId')} ({sx},{sy}) clips LandsD building {hit}")

        bldg_note = f"landsd_bldgs={bldg_count} clips={chunk_clips}" if bldg_count else "landsd_bldgs=none"
        print(f"  [{cid}] signs={len(data.get('signs', []))} gantries={chunk_gantries} signals={len(data.get('signals', []))} {bldg_note}", flush=True)

    print(
        f"[VALIDATE] chunks={len(target_chunks)} segments={len(net['segments'])} signs={total_signs} "
        f"gantries={total_gantries} signals={total_signals} landsd_checked={total_bldgs_checked} "
        f"bldg_clips={total_bldg_clips} unique_official_signs={len(used_sign_names)}/43",
        flush=True,
    )
    for w in warnings:
        print(f"  WARN: {w}", flush=True)
    if errors:
        for e in errors[:25]:
            print(f"  ERROR: {e}", flush=True)
        print(f"[VALIDATE] FAILED with {len(errors)} errors", flush=True)
        sys.exit(1)
    print("[VALIDATE] PASSED — 0 errors (all 9 Game Bugs & Milestone 1 rules satisfied)", flush=True)


if __name__ == "__main__":
    main()
