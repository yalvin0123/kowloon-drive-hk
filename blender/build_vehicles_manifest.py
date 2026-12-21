"""Merge all 7 per-vehicle meta_*.json files into public/assets/vehicles/vehicles_manifest.json."""
from __future__ import annotations

import json
import os
import sys

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import PUBLIC_ASSETS

PUBLIC_VEHICLES = os.path.join(PUBLIC_ASSETS, "vehicles")
ORDERED_IDS = [
    "gtr_patrol",
    "tesla_model3",
    "hk_taxi",
    "hk_bus",
    "hk_bus_2",
    "toyota_fortuner",
    "toyota_alphard",
]


def main():
    allow_partial = "--partial" in sys.argv
    vehicles = []
    missing = []

    for vid in ORDERED_IDS:
        meta_path = os.path.join(PUBLIC_VEHICLES, f"meta_{vid}.json")
        if not os.path.exists(meta_path):
            missing.append(vid)
            continue
        with open(meta_path, "r", encoding="utf-8") as f:
            entry = json.load(f)
        if entry.get("id") != vid:
            raise ValueError(f"ID mismatch in {meta_path}: expected {vid!r}, got {entry.get('id')!r}")
        if not entry.get("ready"):
            raise ValueError(f"Vehicle {vid} in {meta_path} is not marked ready=true")
        if entry.get("forwardAxis") != "+Z":
            raise ValueError(f"Vehicle {vid} forwardAxis != '+Z': {entry.get('forwardAxis')!r}")
        if vid != "gtr_patrol" and not entry.get("lodUrl"):
            raise ValueError(f"Traffic vehicle {vid} missing lodUrl in {meta_path}")
        vehicles.append(entry)

    if missing and not allow_partial:
        raise FileNotFoundError(f"Missing meta_*.json for vehicles: {missing}")

    manifest = {
        "schemaVersion": 2,
        "forwardAxis": "+Z",
        "coordinateSystem": "glTF Y-up (+X left, +Y up, +Z forward)",
        "runtimeMount": "Mount gltf.scene inside visualPivot with rotation.y = Math.PI for -Z physics forward",
        "vehicles": vehicles,
    }

    out_path = os.path.join(PUBLIC_VEHICLES, "vehicles_manifest.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(f"[MANIFEST] WROTE {out_path} ({len(vehicles)}/7 ready, missing={missing})", flush=True)


if __name__ == "__main__":
    main()
