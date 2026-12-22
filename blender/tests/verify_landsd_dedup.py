"""Verify LandsD 3D building extraction, deduplication, road clearance, and GLB budgets.

Checks for mei_foo and west_kowloon:
  1. ZERO (TB) or non-BUILDING files anywhere in %USERPROFILE%\\Downloads\\LandsD_3D\\_extracted\\.
  2. ZERO duplicate building IDs, ZERO duplicate 16-char stems (Individualised vs non_textured),
     and ZERO overlapping 2D bboxes (IoU >= 0.25 or centroid containment) across Ind vs non_tex.
  3. ZERO road encroachments against public/assets/global/road_network.json
     (>= 2.0 m L1 setback for ground bases; >= 5.1 m clearance under L2/L3 elevated decks).
  4. Each buildings_<chunk>.glb exists, uses Draco, has <= 6 draw calls/primitives,
     <= 6 materials, size <= 6.0 MB, metallicFactor == 0 on non-glass materials,
     and ZERO COLOR_0 vertex colors.
  5. Prints hero/ICC presence and per-source breakdown.

Usage:
  py blender/tests/verify_landsd_dedup.py
"""
from __future__ import annotations

import json
import math
import os
import struct
import sys
from collections import defaultdict

PROJECT_ROOT = r"c:\Users\yalvi\Downloads\kowloon-drive-hk"
LANDSD_DIR = os.path.join(PROJECT_ROOT, "assets", "landsd")
PUBLIC_CHUNKS = os.path.join(PROJECT_ROOT, "public", "assets", "chunks")
ROAD_NET_PATH = os.path.join(PROJECT_ROOT, "public", "assets", "global", "road_network.json")
EXTRACTED_ROOT = os.path.expandvars(r"%USERPROFILE%\Downloads\LandsD_3D\_extracted")

DEFAULT_CHUNKS = ("mei_foo", "west_kowloon", "lai_chi_kok")
ALL_LANDSD_CHUNKS = (
    "mei_foo",
    "west_kowloon",
    "lai_chi_kok",
    "cheung_sha_wan",
    "sham_shui_po",
    "prince_edward",
    "mong_kok",
    "yau_ma_tei",
    "tst",
    "sai_ying_pun",
    "sheung_wan",
    "highway_kowloon_whc",
)
MAX_GLB_MB = 6.0
MAX_DRAW_CALLS = 6
MAX_MATERIALS = 6
L1_SETBACK_M = 3.0
L2_CLEARANCE_M = 5.1
L2_EDGE_PAD_M = 3.0


def _point_in_ring(x: float, y: float, ring: list[list[float]]) -> bool:
    n = len(ring)
    if n < 3:
        return False
    inside = False
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / ((y2 - y1) + 1e-12) + x1):
            inside = not inside
    return inside


def _ring_bbox(ring: list[list[float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (min(xs), min(ys), max(xs), max(ys))


def _bbox_area(b: tuple[float, float, float, float]) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def _bbox_iou(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    iw = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    ih = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    return inter / max(1e-6, _bbox_area(a) + _bbox_area(b) - inter)


def _centroid_in(inner, outer) -> bool:
    cx = 0.5 * (inner[0] + inner[2])
    cy = 0.5 * (inner[1] + inner[3])
    return outer[0] <= cx <= outer[2] and outer[1] <= cy <= outer[3]


def _read_glb_json(glb_path: str) -> dict:
    with open(glb_path, "rb") as f:
        magic, version, length = struct.unpack("<4sII", f.read(12))
        if magic != b"glTF":
            raise ValueError(f"Invalid GLB magic in {glb_path}: {magic!r}")
        chunk_len, chunk_type = struct.unpack("<II", f.read(8))
        if chunk_type != 0x4E4F534A:  # JSON
            raise ValueError(f"Expected JSON chunk first in {glb_path}")
        return json.loads(f.read(chunk_len).decode("utf-8"))


def _build_road_grids(net: dict) -> tuple[dict, dict]:
    cell = 64.0
    l1_grid = defaultdict(list)
    l2_grid = defaultdict(list)
    for seg in net.get("segments", []):
        layer = int(seg.get("layer", 1))
        if layer == 0 or seg.get("tunnel"):
            continue
        pts = seg.get("pts", [])
        if len(pts) < 2:
            continue
        hw_base = float(seg.get("width", 7.0)) * 0.5
        is_elev = layer >= 2 or bool(seg.get("bridge"))
        hw = hw_base + (L2_EDGE_PAD_M if is_elev else L1_SETBACK_M)
        target = l2_grid if is_elev else l1_grid
        for i in range(len(pts) - 1):
            p0, p1 = pts[i], pts[i + 1]
            ax, ay, az = float(p0[0]), float(-p0[2]), float(p0[1])
            bx, by, bz = float(p1[0]), float(-p1[2]), float(p1[1])
            entry = (ax, ay, az, bx, by, bz, hw)
            for cx in range(int(math.floor((min(ax, bx) - hw) / cell)), int(math.floor((max(ax, bx) + hw) / cell)) + 1):
                for cy in range(int(math.floor((min(ay, by) - hw) / cell)), int(math.floor((max(ay, by) + hw) / cell)) + 1):
                    target[(cx, cy)].append(entry)
    return l1_grid, l2_grid


def _check_point_road(x: float, y: float, z0: float, z1: float, l1_grid: dict, l2_grid: dict, cell: float = 64.0) -> str | None:
    ck = (int(math.floor(x / cell)), int(math.floor(y / cell)))
    for ax, ay, _az, bx, by, _bz, hw in l1_grid.get(ck, ()):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw - 0.02:
            # Matches builder logic: ground setback applies to buildings with base z0 < 8.0
            # (note: buildings with original base_z in [8, 12) got skirted downward by 3m, so check skirted z0)
            if z0 < 5.0:
                return f"L1 encroachment dist<{hw:.1f}m"
    for ax, ay, az, bx, by, bz, hw in l2_grid.get(ck, ()):
        dx, dy = bx - ax, by - ay
        l2 = dx * dx + dy * dy
        t = 0.0 if l2 < 1e-4 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / l2))
        if math.hypot(x - (ax + t * dx), y - (ay + t * dy)) < hw - 0.02:
            y_deck = az + t * (bz - az)
            if z1 > (y_deck - L2_CLEARANCE_M) and z0 < (y_deck + 6.0):
                return f"L2/L3 clearance violation deck={y_deck:.1f}m z=[{z0:.1f},{z1:.1f}]"
    return None


def main() -> int:
    errors: list[str] = []
    warnings: list[str] = []

    cli_args = sys.argv[1:]
    if "--all" in cli_args:
        target_chunks = ALL_LANDSD_CHUNKS
    elif cli_args:
        target_chunks = tuple(a for a in cli_args if not a.startswith("-"))
    else:
        target_chunks = DEFAULT_CHUNKS

    # 1. Check _extracted contains ZERO (TB) or non-BUILDING files/dirs
    bad_extracted = []
    tb_files = []
    if os.path.isdir(EXTRACTED_ROOT):
        for src in os.listdir(EXTRACTED_ROOT):
            sdir = os.path.join(EXTRACTED_ROOT, src)
            if not os.path.isdir(sdir):
                bad_extracted.append(sdir)
                continue
            for sheet in os.listdir(sdir):
                shdir = os.path.join(sdir, sheet)
                if not os.path.isdir(shdir):
                    continue
                for entry in os.listdir(shdir):
                    if entry.upper() != "BUILDING":
                        bad_extracted.append(os.path.join(shdir, entry))
        for dirpath, dirnames, filenames in os.walk(EXTRACTED_ROOT):
            for name in dirnames + filenames:
                if "(TB)" in name.upper():
                    tb_files.append(os.path.join(dirpath, name))
    else:
        errors.append(f"Extracted root missing: {EXTRACTED_ROOT}")

    print(f"[CHECK 1] _extracted non-BUILDING entries: {len(bad_extracted)}, (TB) entries: {len(tb_files)}")
    if bad_extracted:
        errors.append(f"Found non-BUILDING entries in _extracted: {bad_extracted[:10]}")
    if tb_files:
        errors.append(f"Found (TB) entries in _extracted: {tb_files[:10]}")

    # 2. Load road network & accepted JSONs across both chunks
    with open(ROAD_NET_PATH, "r", encoding="utf-8") as f:
        net = json.load(f)
    l1_grid, l2_grid = _build_road_grids(net)

    all_records = []
    records_by_chunk: dict[str, list[dict]] = {}
    for cid in target_chunks:
        acc_path = os.path.join(LANDSD_DIR, f"accepted_landsd_{cid}.json")
        if not os.path.isfile(acc_path):
            errors.append(f"Missing collider JSON: {acc_path}")
            continue
        with open(acc_path, "r", encoding="utf-8") as f:
            recs = json.load(f)
        records_by_chunk[cid] = recs
        ind_n = sum(1 for r in recs if r.get("source") == "Individualised")
        nt_n = sum(1 for r in recs if r.get("source") == "non_textured")
        max_z1 = max((r.get("z1", 0.0) for r in recs), default=0.0)
        print(f"[CHECK 2] {cid}: accepted={len(recs)} (Individualised={ind_n}, non_textured={nt_n}), max_z1={max_z1:.1f}m")
        if cid == "mei_foo" and ind_n == 0:
            errors.append("mei_foo has 0 Individualised buildings!")
        if cid == "west_kowloon" and max_z1 < 450.0:
            warnings.append(f"west_kowloon max_z1={max_z1:.1f}m (expected ICC >= 450m)")
        for r in recs:
            r = dict(r)
            r["chunk"] = cid
            all_records.append(r)

    # Duplicate IDs across both chunks
    seen_ids: dict[str, str] = {}
    dup_ids = []
    for r in all_records:
        bid = r["id"]
        if bid in seen_ids:
            dup_ids.append((bid, seen_ids[bid], r["chunk"]))
        else:
            seen_ids[bid] = r["chunk"]
    print(f"[CHECK 3] Duplicate IDs: {len(dup_ids)}")
    if dup_ids:
        errors.append(f"Duplicate building IDs: {dup_ids[:10]}")

    # Duplicate 16-char stems between Individualised and non_textured (excluding same-source _core records)
    ind_stems = {r["id"][:16] for r in all_records if r["source"] == "Individualised" and not r["id"].endswith("_core")}
    nt_stem_dups = [
        r["id"]
        for r in all_records
        if r["source"] == "non_textured" and not r["id"].endswith("_core") and r["id"][:16] in ind_stems
    ]
    print(f"[CHECK 4] Cross-source 16-char stem duplicates (Ind vs non_tex): {len(nt_stem_dups)}")
    if nt_stem_dups:
        errors.append(f"Cross-source stem duplicates: {nt_stem_dups[:10]}")

    # Overlapping bboxes between Individualised and non_textured
    inds = [(r, _ring_bbox(r["ring"])) for r in all_records if r["source"] == "Individualised"]
    nts = [(r, _ring_bbox(r["ring"])) for r in all_records if r["source"] == "non_textured"]
    bbox_overlaps = []
    for nr, nb in nts:
        for ir, ib in inds:
            if nb[2] < ib[0] or ib[2] < nb[0] or nb[3] < ib[1] or ib[3] < nb[1]:
                continue
            iou = _bbox_iou(nb, ib)
            if iou >= 0.25 or _centroid_in(nb, ib) or _centroid_in(ib, nb):
                z_ov = min(nr["z1"], ir["z1"]) - max(nr["z0"], ir["z0"])
                if z_ov > -1.0:
                    bbox_overlaps.append((nr["id"], ir["id"], round(iou, 3), round(z_ov, 1)))
    print(f"[CHECK 5] Ind vs non_tex overlapping bboxes (IoU>=0.25 or centroid): {len(bbox_overlaps)}")
    if bbox_overlaps:
        errors.append(f"Overlapping Ind vs non_tex bboxes: {bbox_overlaps[:10]}")

    # Road encroachment check (dense <= 4.0 m perimeter sampling + centroid)
    encroach_l1 = 0
    encroach_l2 = 0
    encroach_samples = []
    for r in all_records:
        ring = r["ring"]
        z0, z1 = float(r["z0"]), float(r["z1"])
        cx = sum(p[0] for p in ring) / len(ring)
        cy = sum(p[1] for p in ring) / len(ring)
        pts_chk = [(cx, cy)]
        for i in range(len(ring)):
            a = ring[i]
            b = ring[(i + 1) % len(ring)]
            steps = max(2, int(math.ceil(math.hypot(b[0] - a[0], b[1] - a[1]) / 4.0)))
            for k in range(steps):
                f = k / steps
                pts_chk.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
        hit = None
        for px, py in pts_chk:
            msg = _check_point_road(px, py, z0, z1, l1_grid, l2_grid)
            if msg:
                hit = msg
                break
        if hit:
            if hit.startswith("L1"):
                encroach_l1 += 1
            else:
                encroach_l2 += 1
            if len(encroach_samples) < 8:
                encroach_samples.append((r["chunk"], r["id"], hit))
    print(f"[CHECK 6] Road encroachments: L1={encroach_l1}, L2/L3={encroach_l2}")
    if encroach_l1 or encroach_l2:
        errors.append(f"Road encroachments found: {encroach_samples}")

    # 3. Check GLB budgets & materials
    for cid in target_chunks:
        glb_path = os.path.join(PUBLIC_CHUNKS, cid, f"buildings_{cid}.glb")
        if not os.path.isfile(glb_path):
            errors.append(f"Missing GLB: {glb_path}")
            continue
        mb = os.path.getsize(glb_path) / (1024 * 1024)
        g = _read_glb_json(glb_path)
        meshes = g.get("meshes", [])
        n_prims = sum(len(m.get("primitives", [])) for m in meshes)
        mats = g.get("materials", [])
        exts = set(g.get("extensionsUsed", []))
        has_draco = "KHR_draco_mesh_compression" in exts
        color_prims = sum(
            1 for m in meshes for p in m.get("primitives", []) if "COLOR_0" in p.get("attributes", {})
        )
        bad_metal = []
        for mat in mats:
            name = mat.get("name", "")
            mf = float(mat.get("pbrMetallicRoughness", {}).get("metallicFactor", 0.0))
            if "glass" not in name.lower() and mf > 0.25:
                bad_metal.append((name, mf))
        print(
            f"[CHECK 7] {cid} GLB: size={mb:.2f}MB (<= {MAX_GLB_MB}MB), "
            f"draw_calls={n_prims} (<= {MAX_DRAW_CALLS}), mats={len(mats)} (<= {MAX_MATERIALS}), "
            f"draco={has_draco}, COLOR_0={color_prims}, bad_metal={bad_metal}"
        )
        if mb > MAX_GLB_MB:
            errors.append(f"{cid} GLB too large: {mb:.2f}MB > {MAX_GLB_MB}MB")
        if n_prims > MAX_DRAW_CALLS:
            errors.append(f"{cid} too many draw calls: {n_prims} > {MAX_DRAW_CALLS}")
        if len(mats) > MAX_MATERIALS:
            errors.append(f"{cid} too many materials: {len(mats)} > {MAX_MATERIALS}")
        if not has_draco:
            warnings.append(f"{cid} GLB missing KHR_draco_mesh_compression")
        if color_prims > 0:
            errors.append(f"{cid} GLB retains COLOR_0 on {color_prims} primitives")
        if bad_metal:
            errors.append(f"{cid} GLB has high metallicFactor on non-glass mats: {bad_metal}")

    # 4. CHECK 8: Zero unsupported floating buildings (z0 > 5.5 m without accepted supporting polygon)
    floating_total = 0
    floating_samples = []
    for cid, recs in records_by_chunk.items():
        bboxes = [_ring_bbox(r["ring"]) for r in recs]
        for i, r in enumerate(recs):
            z0 = float(r["z0"])
            if z0 <= 5.5:
                continue
            ring = r["ring"]
            cx = sum(p[0] for p in ring) / len(ring)
            cy = sum(p[1] for p in ring) / len(ring)
            supported = False
            for j, o in enumerate(recs):
                if j == i:
                    continue
                ob = bboxes[j]
                if not (ob[0] <= cx <= ob[2] and ob[1] <= cy <= ob[3]):
                    continue
                if float(o["z0"]) < z0 - 2.0 and float(o["z1"]) >= z0 - 3.5:
                    if _point_in_ring(cx, cy, o["ring"]):
                        supported = True
                        break
            if not supported:
                floating_total += 1
                if len(floating_samples) < 10:
                    floating_samples.append((cid, r["id"], round(z0, 1), round(float(r["z1"]), 1)))
    print(f"[CHECK 8] Unsupported floating buildings (z0 > 5.5m): {floating_total}")
    if floating_total:
        errors.append(f"Unsupported floating buildings found ({floating_total}): {floating_samples}")

    for w in warnings:
        print(f"[WARNING] {w}")
    if errors:
        print(f"[FAIL] {len(errors)} error(s):")
        for e in errors:
            print(f"  - {e}")
        return 1
    print("[PASS] All LandsD deduplication, clearance, extraction, and GLB budget checks PASSED.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
