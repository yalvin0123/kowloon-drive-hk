"""Extract BUILDING/ entries ONLY from LandsD 3D Spatial Data zip archives.

HARD BAN enforcement:
  - Strictly extracts entries under top-level BUILDING/ ONLY.
  - NEVER extracts TERRAIN(TB)/, INFRASTRUCTURE(TB)/, VEGETATION(TB)/,
    INFRASTRUCTURE/, GENERIC/, or WATERBODY/.

Usage:
  py scripts/extract_landsd_buildings.py --sheets 11-NW-1D 11-NW-6B ...
  py scripts/extract_landsd_buildings.py  # extracts all 15 Milestone 1 sheets
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
import time
import zipfile

DEFAULT_LANDSD_ROOT = os.path.expandvars(r"%USERPROFILE%\Downloads\LandsD_3D")
DEFAULT_OUT_ROOT = os.path.join(DEFAULT_LANDSD_ROOT, "_extracted")

MILESTONE_1_SHEETS = [
    # Mei Foo
    "11-NW-1D",
    "11-NW-6B",
    "11-NW-7A",
    "11-NW-7C",
    "11-NW-7B",
    "11-NW-7D",
    # West Kowloon
    "11-NW-14C",
    "11-NW-13D",
    "11-NW-18B",
    "11-NW-19A",
    "11-NW-19C",
    "11-NW-23D",
    "11-NW-24A",
    "11-NW-24C",
    "11-SW-3B",
]

SOURCES = ("non_textured", "Individualised")

BANNED_PREFIXES = (
    "TERRAIN(TB)",
    "INFRASTRUCTURE(TB)",
    "VEGETATION(TB)",
    "INFRASTRUCTURE",
    "GENERIC",
    "WATERBODY",
)


def _is_allowed_building_entry(name: str) -> bool:
    norm = name.replace("\\", "/").lstrip("/")
    if not norm:
        return False
    upper = norm.upper()
    if "(TB)" in upper:
        return False
    parts = [p for p in norm.split("/") if p]
    if not parts:
        return False
    top = parts[0].upper()
    if top != "BUILDING":
        return False
    for p in parts:
        if p.upper() in BANNED_PREFIXES:
            return False
    return True


def _extract_sheet_source(
    zip_path: str,
    dest_dir: str,
    force: bool = False,
) -> dict:
    t0 = time.time()
    os.makedirs(dest_dir, exist_ok=True)
    dest_abs = os.path.abspath(dest_dir)
    extracted = 0
    skipped_existing = 0
    skipped_banned = 0
    total_bytes = 0

    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        for info in infos:
            if not _is_allowed_building_entry(info.filename):
                skipped_banned += 1
                continue
            rel = info.filename.replace("\\", "/").lstrip("/")
            if ".." in rel.split("/"):
                raise ValueError(f"Unsafe zip entry path: {info.filename}")
            target = os.path.abspath(os.path.join(dest_abs, rel.replace("/", os.sep)))
            if not (target == dest_abs or target.startswith(dest_abs + os.sep)):
                raise ValueError(f"Zip slip blocked: {info.filename}")
            if info.is_dir():
                os.makedirs(target, exist_ok=True)
                continue
            if not force and os.path.exists(target) and os.path.getsize(target) == info.file_size:
                skipped_existing += 1
                total_bytes += info.file_size
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info, "r") as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst, length=1024 * 1024)
            extracted += 1
            total_bytes += info.file_size

    dt = time.time() - t0
    return {
        "extracted": extracted,
        "skipped_existing": skipped_existing,
        "skipped_non_building": skipped_banned,
        "mb": total_bytes / (1024 * 1024),
        "sec": dt,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract BUILDING/ only from LandsD zips.")
    parser.add_argument("--sheets", nargs="+", default=MILESTONE_1_SHEETS, help="Sheet IDs to extract.")
    parser.add_argument("--root", default=DEFAULT_LANDSD_ROOT, help="LandsD_3D root directory.")
    parser.add_argument("--out", default=DEFAULT_OUT_ROOT, help="Output _extracted root directory.")
    parser.add_argument("--force", action="store_true", help="Re-extract even if files already exist.")
    args = parser.parse_args()

    # Deduplicate sheet names while preserving order
    seen = set()
    sheets = []
    for s in args.sheets:
        key = s.strip().upper()
        if key and key not in seen:
            seen.add(key)
            sheets.append(key)

    print(f"[EXTRACT] Root: {args.root}")
    print(f"[EXTRACT] Out:  {args.out}")
    print(f"[EXTRACT] Sheets ({len(sheets)}): {', '.join(sheets)}")

    total_extracted = 0
    total_mb = 0.0
    missing_sheets = []

    for sheet in sheets:
        found_any = False
        for src in SOURCES:
            zp = os.path.join(args.root, src, f"{sheet}.zip")
            if not os.path.exists(zp):
                continue
            found_any = True
            dest = os.path.join(args.out, src, sheet)
            stats = _extract_sheet_source(zp, dest, force=args.force)
            total_extracted += stats["extracted"]
            total_mb += stats["mb"]
            print(
                f"  [{src:14s}] {sheet:10s}: +{stats['extracted']:4d} files "
                f"(cached={stats['skipped_existing']:4d}, ignored_non_bldg={stats['skipped_non_building']:4d}) "
                f"{stats['mb']:6.1f} MB in {stats['sec']:.1f}s",
                flush=True,
            )
        if not found_any:
            missing_sheets.append(sheet)
            print(f"  [WARNING] Sheet not found in either source: {sheet}", flush=True)

    # Final safety verification: assert zero (TB) or non-BUILDING directories exist in _extracted
    bad = []
    for src in SOURCES:
        sdir = os.path.join(args.out, src)
        if not os.path.isdir(sdir):
            continue
        for sheet_name in os.listdir(sdir):
            shdir = os.path.join(sdir, sheet_name)
            if not os.path.isdir(shdir):
                continue
            for entry in os.listdir(shdir):
                if entry.upper() != "BUILDING":
                    bad.append(os.path.join(shdir, entry))
    if bad:
        print(f"[ERROR] Unexpected non-BUILDING entries found: {bad}", file=sys.stderr)
        return 1

    print(
        f"[EXTRACT] Done. Newly extracted={total_extracted} files, "
        f"total BUILDING payload={total_mb:.1f} MB, missing={missing_sheets}",
        flush=True,
    )
    return 0 if not missing_sheets else 2


if __name__ == "__main__":
    raise SystemExit(main())
