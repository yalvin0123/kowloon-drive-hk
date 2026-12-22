"""Batch CLI runner for Milestone 3 — builds remaining 10 HK zones by reusing existing scripts.

Reuses WITHOUT modifying:
  - scripts/extract_landsd_buildings.py (BUILDING/ only; blocks all (TB)/non-BUILDING entries)
  - blender/lib/coord_transform.py (imported by build_landsd_buildings.py)
  - blender/build_chunk_roads.py (OSM L0-L3 roads)
  - blender/build_landsd_buildings.py (non_textured + Individualised swap, micro-prop strip, atlas)
  - blender/build_chunk_colliders.py (1:1 LandsD prism parity with OSM fallback for outer highway)
  - blender/build_chunk_signs.py (43 official HK TD Chapter 8 signs + 3-aspect signals)
  - blender/validate_placement.py & blender/tests/verify_roads_clearance.py

Usage:
  py scripts/build_all_districts.py
  py scripts/build_all_districts.py --rebuild-roads
  py scripts/build_all_districts.py --verify-only
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import struct
import subprocess
import sys
import time

PROJECT_ROOT = r"c:\Users\yalvi\Downloads\kowloon-drive-hk"
BLENDER_BIN = os.environ.get(
    "BLENDER_BIN",
    r"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe",
)
LANDSD_ROOT = os.path.expandvars(r"%USERPROFILE%\Downloads\LandsD_3D")
EXTRACTED_ROOT = os.path.join(LANDSD_ROOT, "_extracted")
LANDSD_DIR = os.path.join(PROJECT_ROOT, "assets", "landsd")
OSM_DIR = os.path.join(PROJECT_ROOT, "assets", "osm")
PUBLIC_GLOBAL = os.path.join(PROJECT_ROOT, "public", "assets", "global")
PUBLIC_CHUNKS = os.path.join(PROJECT_ROOT, "public", "assets", "chunks")
ROAD_NET_PATH = os.path.join(PUBLIC_GLOBAL, "road_network.json")
MANIFEST_OUT = os.path.join(PUBLIC_GLOBAL, "chunks_manifest.json")

M1_CHUNKS = ("mei_foo", "west_kowloon")
# 10 remaining zones covered by the 53 LandsD sheets
M3_LANDSD_CHUNKS = (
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
# Outer highway chunk outside the 53 LandsD sheets (keeps existing OSM massing)
OUTER_OSM_CHUNKS = ("highway_tsing_yi",)
M3_ALL_CHUNKS = M3_LANDSD_CHUNKS + OUTER_OSM_CHUNKS
ALL_CHUNKS = M1_CHUNKS + M3_ALL_CHUNKS
ALL_LANDSD_CHUNKS = M1_CHUNKS + M3_LANDSD_CHUNKS


def _run(cmd: list[str], label: str) -> None:
    print(f"\n=== [{label}] ===", flush=True)
    print("CMD:", " ".join(cmd), flush=True)
    t0 = time.time()
    proc = subprocess.run(cmd, cwd=PROJECT_ROOT)
    dt = time.time() - t0
    if proc.returncode != 0:
        raise SystemExit(f"[FAIL] {label} exited with code {proc.returncode} after {dt:.1f}s")
    print(f"[OK] {label} finished in {dt:.1f}s", flush=True)


def _discover_union_sheets() -> list[str]:
    sheets: set[str] = set()
    for src in ("non_textured", "Individualised"):
        sdir = os.path.join(LANDSD_ROOT, src)
        if not os.path.isdir(sdir):
            continue
        for zp in glob.glob(os.path.join(sdir, "*.zip")):
            sheets.add(os.path.splitext(os.path.basename(zp))[0].strip().upper())
    return sorted(sheets)


def _read_glb_json(glb_path: str) -> dict:
    with open(glb_path, "rb") as f:
        magic, _ver, _length = struct.unpack("<4sII", f.read(12))
        if magic != b"glTF":
            raise ValueError(f"Invalid GLB magic: {glb_path}")
        chunk_len, chunk_type = struct.unpack("<II", f.read(8))
        if chunk_type != 0x4E4F534A:
            raise ValueError(f"Missing JSON chunk: {glb_path}")
        return json.loads(f.read(chunk_len).decode("utf-8"))


def _file_mb(path: str) -> float:
    return os.path.getsize(path) / (1024 * 1024) if os.path.isfile(path) else -1.0


def _write_manifest(net: dict) -> dict:
    districts = net.get("districts", {})
    seg_counts: dict[str, int] = {}
    for s in net.get("segments", []):
        cid = s.get("chunk", "")
        seg_counts[cid] = seg_counts.get(cid, 0) + 1

    entries: list[dict] = []
    for cid in ALL_CHUNKS:
        d = districts.get(cid, {})
        cdir = os.path.join(PUBLIC_CHUNKS, cid)
        r_glb = os.path.join(cdir, f"roads_{cid}.glb")
        b_glb = os.path.join(cdir, f"buildings_{cid}.glb")
        c_glb = os.path.join(cdir, f"colliders_{cid}.glb")
        s_glb = os.path.join(cdir, f"signs_{cid}.glb")
        s_json = os.path.join(cdir, f"signs_{cid}.json")

        landsd_json = os.path.join(LANDSD_DIR, f"accepted_landsd_{cid}.json")
        osm_json = os.path.join(OSM_DIR, f"accepted_bldgs_{cid}.json")
        if cid in ALL_LANDSD_CHUNKS and os.path.isfile(landsd_json):
            bldg_src = "landsd"
            with open(landsd_json, "r", encoding="utf-8") as af:
                bldg_count = len(json.load(af))
        else:
            bldg_src = "osm_outer"
            bldg_count = len(json.load(open(osm_json, "r", encoding="utf-8"))) if os.path.isfile(osm_json) else 0

        b_prims = 0
        b_draco = False
        if os.path.isfile(b_glb):
            g = _read_glb_json(b_glb)
            b_prims = sum(len(m.get("primitives", [])) for m in g.get("meshes", []))
            b_draco = "KHR_draco_mesh_compression" in set(g.get("extensionsUsed", []))

        sign_count = 0
        signal_count = 0
        if os.path.isfile(s_json):
            sj = json.load(open(s_json, "r", encoding="utf-8"))
            sign_count = len(sj.get("signs", []))
            signal_count = len(sj.get("signals", []))

        entries.append(
            {
                "id": cid,
                "nameEn": d.get("nameEn", cid),
                "nameZh": d.get("nameZh", cid),
                "bounds": {
                    "south": d.get("south"),
                    "north": d.get("north"),
                    "west": d.get("west"),
                    "east": d.get("east"),
                },
                "milestone": 1 if cid in M1_CHUNKS else 3,
                "buildingSource": bldg_src,
                "buildingCount": bldg_count,
                "buildingDrawCalls": b_prims,
                "buildingDraco": b_draco,
                "roadSegments": seg_counts.get(cid, 0),
                "signCount": sign_count,
                "signalCount": signal_count,
                "files": {
                    "roads": f"./assets/chunks/{cid}/roads_{cid}.glb",
                    "buildings": f"./assets/chunks/{cid}/buildings_{cid}.glb",
                    "colliders": f"./assets/chunks/{cid}/colliders_{cid}.glb",
                    "signs": f"./assets/chunks/{cid}/signs_{cid}.glb",
                    "signsJson": f"./assets/chunks/{cid}/signs_{cid}.json",
                },
                "sizeMB": {
                    "roads": round(_file_mb(r_glb), 2),
                    "buildings": round(_file_mb(b_glb), 2),
                    "colliders": round(_file_mb(c_glb), 2),
                    "signs": round(_file_mb(s_glb), 2),
                },
            }
        )

    hero_models = []
    hero_vis = os.path.join(PUBLIC_CHUNKS, "mei_foo_interchange_hero.glb")
    hero_col = os.path.join(PUBLIC_CHUNKS, "colliders_mei_foo_hero.glb")
    if os.path.isfile(hero_vis) and os.path.isfile(hero_col):
        hg = _read_glb_json(hero_vis)
        h_prims = sum(len(m.get("primitives", [])) for m in hg.get("meshes", []))
        hero_models.append(
            {
                "id": "mei_foo_interchange_hero",
                "visual": "./assets/chunks/mei_foo_interchange_hero.glb",
                "colliders": "./assets/chunks/colliders_mei_foo_hero.glb",
                "bounds": {"minX": -3850.0, "maxX": -2220.0, "minZ": -3260.0, "maxZ": -2250.0},
                "drawCalls": h_prims,
                "sizeMB": {
                    "visual": round(_file_mb(hero_vis), 2),
                    "colliders": round(_file_mb(hero_col), 2),
                },
            }
        )

    manifest = {
        "schemaVersion": 1,
        "origin": net.get("origin"),
        "bounds": net.get("bounds"),
        "totalSegments": len(net.get("segments", [])),
        "chunkCount": len(entries),
        "heroModels": hero_models,
        "chunks": entries,
    }
    with open(MANIFEST_OUT, "w", encoding="utf-8") as mf:
        json.dump(manifest, mf, indent=2, ensure_ascii=False)
    print(f"[OK] Wrote {MANIFEST_OUT} ({len(entries)} chunks)", flush=True)
    return manifest


def _verify_all(manifest: dict) -> int:
    errors: list[str] = []

    # 1. Zero (TB) or non-BUILDING dirs anywhere in _extracted/
    bad_ext = []
    for src in ("non_textured", "Individualised"):
        sdir = os.path.join(EXTRACTED_ROOT, src)
        if not os.path.isdir(sdir):
            continue
        for sheet in os.listdir(sdir):
            shdir = os.path.join(sdir, sheet)
            if not os.path.isdir(shdir):
                continue
            for name in os.listdir(shdir):
                if name.upper() != "BUILDING" or "(TB)" in name.upper():
                    bad_ext.append(f"{src}/{sheet}/{name}")
    if bad_ext:
        errors.append(f"Non-BUILDING/(TB) dirs in _extracted: {bad_ext[:10]}")

    # 2. Zero missing GLBs across all 13 chunks + global GLBs
    for gname in ("harbour_terrain.glb", "skyline_lod2.glb", "hero_gtr_patrol.glb", "traffic_kit.glb"):
        gp = os.path.join(PUBLIC_GLOBAL, gname)
        if not os.path.isfile(gp) or os.path.getsize(gp) == 0:
            errors.append(f"Missing global GLB: {gp}")

    for ch in manifest["chunks"]:
        cid = ch["id"]
        for kind in ("roads", "buildings", "colliders", "signs"):
            sz = ch["sizeMB"][kind]
            if sz <= 0:
                errors.append(f"Missing/empty GLB: {cid}/{kind}_{cid}.glb")
            if sz > 50.0:
                errors.append(f"GLB > 50MB: {cid}/{kind}_{cid}.glb ({sz:.2f}MB)")

    # 3. LandsD dedup + material hygiene across all 12 LandsD chunks
    seen_ids: set[str] = set()
    dup_ids: list[str] = []
    for cid in ALL_LANDSD_CHUNKS:
        lp = os.path.join(LANDSD_DIR, f"accepted_landsd_{cid}.json")
        if not os.path.isfile(lp):
            errors.append(f"Missing LandsD collider JSON: {lp}")
            continue
        recs = json.load(open(lp, "r", encoding="utf-8"))
        for r in recs:
            rid = r.get("id", "")
            if rid in seen_ids:
                dup_ids.append(f"{cid}:{rid}")
            seen_ids.add(rid)

        bglb = os.path.join(PUBLIC_CHUNKS, cid, f"buildings_{cid}.glb")
        if os.path.isfile(bglb):
            g = _read_glb_json(bglb)
            meshes = g.get("meshes", [])
            n_prims = sum(len(m.get("primitives", [])) for m in meshes)
            mats = g.get("materials", [])
            color_prims = sum(
                1 for m in meshes for p in m.get("primitives", []) if "COLOR_0" in p.get("attributes", {})
            )
            bad_metal = [
                m.get("name", "")
                for m in mats
                if "glass" not in m.get("name", "").lower()
                and float(m.get("pbrMetallicRoughness", {}).get("metallicFactor", 0.0)) > 0.25
            ]
            if n_prims > 6:
                errors.append(f"{cid} buildings prims={n_prims} > 6")
            if color_prims > 0:
                errors.append(f"{cid} buildings has COLOR_0 on {color_prims} prims")
            if bad_metal:
                errors.append(f"{cid} buildings high metallicFactor on {bad_metal}")
    if dup_ids:
        errors.append(f"Cross-chunk duplicate LandsD IDs ({len(dup_ids)}): {dup_ids[:8]}")

    # 4. Run official placement validator + roads/seam clearance validator across all 13 chunks
    _run([sys.executable, os.path.join(PROJECT_ROOT, "blender", "validate_placement.py")], "VERIFY_SIGNS")
    _run(
        [
            BLENDER_BIN,
            "--background",
            "--factory-startup",
            "--python",
            os.path.join(PROJECT_ROOT, "blender", "tests", "verify_roads_clearance.py"),
        ],
        "VERIFY_ROADS_SEAMS",
    )

    # 5. Print compact summary table
    print("\n=== MILESTONE 3 CHUNK SUMMARY (ALL 13 CHUNKS) ===", flush=True)
    print(f"{'Chunk':<20} {'Src':<9} {'Bldgs':>5} {'Roads':>6} {'BldgMB':>6} {'ColMB':>6} {'SignMB':>6} {'DC':>3} {'Signs':>5} {'Sigs':>4}", flush=True)
    tot_mb = 0.0
    for ch in manifest["chunks"]:
        sm = ch["sizeMB"]
        tot_mb += sm["roads"] + sm["buildings"] + sm["colliders"] + sm["signs"]
        print(
            f"{ch['id']:<20} {ch['buildingSource']:<9} {ch['buildingCount']:>5} "
            f"{sm['roads']:>6.2f} {sm['buildings']:>6.2f} {sm['colliders']:>6.2f} {sm['signs']:>6.2f} "
            f"{ch['buildingDrawCalls']:>3} {ch['signCount']:>5} {ch['signalCount']:>4}",
            flush=True,
        )
    print(f"TOTAL_CHUNK_GLB_MB={tot_mb:.2f} UNIQUE_LANDSD_IDS={len(seen_ids)} BAD_EXTRACTED={len(bad_ext)}", flush=True)

    if errors:
        print(f"[FAIL] {len(errors)} verification error(s):", flush=True)
        for e in errors:
            print(f"  - {e}", flush=True)
        return 1
    print("[PASS] Zero missing GLBs, zero (TB)/non-BUILDING files, zero duplicate LandsD IDs, zero placement/seam errors.", flush=True)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Batch-build remaining 10 HK zones (Milestone 3).")
    parser.add_argument("--rebuild-roads", action="store_true", help="Force rebuild roads GLBs for M3 chunks.")
    parser.add_argument("--verify-only", action="store_true", help="Skip building; only write manifest + verify.")
    args = parser.parse_args()

    if not args.verify_only:
        # 1. Extract BUILDING/ only from all 53 union LandsD zip sheets (skips cached M1 sheets)
        sheets = _discover_union_sheets()
        print(f"[BATCH] Discovered {len(sheets)} unique LandsD sheets.", flush=True)
        _run(
            [sys.executable, os.path.join(PROJECT_ROOT, "scripts", "extract_landsd_buildings.py"), "--sheets", *sheets],
            "EXTRACT_LANDSD_53",
        )

        # 2. Ensure roads_*.glb exist (only rebuild if missing or --rebuild-roads)
        missing_roads = [
            cid
            for cid in M3_ALL_CHUNKS
            if not os.path.isfile(os.path.join(PUBLIC_CHUNKS, cid, f"roads_{cid}.glb"))
        ]
        if args.rebuild_roads or missing_roads:
            targets = list(M3_ALL_CHUNKS) if args.rebuild_roads else missing_roads
            _run(
                [
                    BLENDER_BIN,
                    "--background",
                    "--factory-startup",
                    "--python",
                    os.path.join(PROJECT_ROOT, "blender", "build_chunk_roads.py"),
                    "--",
                    *targets,
                ],
                "BUILD_ROADS",
            )
        else:
            print("[SKIP] All M3 roads_*.glb already exist (use --rebuild-roads to force).", flush=True)

        # 3. Build LandsD buildings for remaining 10 LandsD chunks (single Blender invocation scans headers once)
        _run(
            [
                BLENDER_BIN,
                "--background",
                "--factory-startup",
                "--python",
                os.path.join(PROJECT_ROOT, "blender", "build_landsd_buildings.py"),
                "--",
                *M3_LANDSD_CHUNKS,
            ],
            "BUILD_LANDSD_BUILDINGS_M3",
        )

        # 4. Rebuild colliders (1:1 LandsD prisms for 10 chunks + OSM fallback for highway_tsing_yi)
        _run(
            [
                BLENDER_BIN,
                "--background",
                "--factory-startup",
                "--python",
                os.path.join(PROJECT_ROOT, "blender", "build_chunk_colliders.py"),
                "--",
                *M3_ALL_CHUNKS,
            ],
            "BUILD_COLLIDERS_M3",
        )

        # 5. Rebuild signs & 3-aspect signals (LandsD building-clip safe)
        _run(
            [
                BLENDER_BIN,
                "--background",
                "--factory-startup",
                "--python",
                os.path.join(PROJECT_ROOT, "blender", "build_chunk_signs.py"),
                "--",
                *M3_ALL_CHUNKS,
            ],
            "BUILD_SIGNS_M3",
        )

    net = json.load(open(ROAD_NET_PATH, "r", encoding="utf-8"))
    manifest = _write_manifest(net)
    return _verify_all(manifest)


if __name__ == "__main__":
    raise SystemExit(main())
