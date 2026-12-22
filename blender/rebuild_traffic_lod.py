"""Rebuild clean traffic LOD GLBs from already-rigged player vehicle GLBs.

Usage:
  blender --background --factory-startup --python blender/rebuild_traffic_lod.py -- toyota_fortuner tesla_model3
"""
from __future__ import annotations

import json
import os
import sys

import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from lib.vehicle_rig_lib import (
    _exact_vertex_bbox,
    assert_glb_no_transmission,
    build_traffic_lod,
    read_glb_json,
)

REPO_ROOT = os.path.dirname(SCRIPT_DIR)
PUBLIC_VEHICLES = os.path.join(REPO_ROOT, "public", "assets", "vehicles")
PUBLIC_VEHICLES_LOD = os.path.join(PUBLIC_VEHICLES, "lod")
MANIFEST_PATH = os.path.join(PUBLIC_VEHICLES, "vehicles_manifest.json")


def _rebuild_one(vid: str, max_tris: int = 15000) -> dict:
    src_glb = os.path.join(PUBLIC_VEHICLES, f"{vid}.glb")
    lod_glb = os.path.join(PUBLIC_VEHICLES_LOD, f"{vid}_lod.glb")
    if not os.path.isfile(src_glb):
        raise FileNotFoundError(f"Missing source player GLB: {src_glb}")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=src_glb)
    bpy.context.view_layer.update()

    src_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    src_mn, src_mx = _exact_vertex_bbox(src_meshes)
    src_hl = [o for o in src_meshes if "headlight" in o.name.lower()]
    src_tl = [o for o in src_meshes if "taillight" in o.name.lower()]
    src_hl_z = (_exact_vertex_bbox(src_hl)[0].z, _exact_vertex_bbox(src_hl)[1].z) if src_hl else None
    src_tl_z = (_exact_vertex_bbox(src_tl)[0].z, _exact_vertex_bbox(src_tl)[1].z) if src_tl else None
    print(
        f"[LOD] {vid} src bbox min={tuple(round(v, 3) for v in src_mn)} "
        f"max={tuple(round(v, 3) for v in src_mx)} hl_z={src_hl_z} tl_z={src_tl_z}",
        flush=True,
    )

    info = build_traffic_lod(
        src_meshes,
        lod_glb,
        max_tris=max_tris,
        max_tex_px=512,
        draco_level=6,
        image_format="JPEG",
        ground_z=0.0,
    )
    assert_glb_no_transmission(lod_glb)

    # Validate freshly exported LOD GLB
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=lod_glb)
    bpy.context.view_layer.update()
    lobjs = [o for o in bpy.data.objects if o.type == "MESH"]
    lmn, lmx = _exact_vertex_bbox(lobjs)
    src_dims = src_mx - src_mn
    lod_dims = lmx - lmn
    diff = [abs(lod_dims[i] - src_dims[i]) for i in range(3)]
    max_uvs = max((len(o.data.uv_layers) for o in lobjs), default=0)

    l_hl = [o for o in lobjs if "headlight" in o.name.lower()]
    l_tl = [o for o in lobjs if "taillight" in o.name.lower()]
    l_hl_z = (_exact_vertex_bbox(l_hl)[0].z, _exact_vertex_bbox(l_hl)[1].z) if l_hl else None
    l_tl_z = (_exact_vertex_bbox(l_tl)[0].z, _exact_vertex_bbox(l_tl)[1].z) if l_tl else None

    doc = read_glb_json(lod_glb)
    assert info["sizeMB"] <= 1.5, f"{vid}_lod.glb too large: {info['sizeMB']} MB"
    assert info["primCount"] <= 3, f"{vid}_lod.glb too many prims: {info['primCount']}"
    assert max_uvs <= 1, f"{vid}_lod.glb has {max_uvs} UV layers!"
    assert all(d <= 0.06 for d in diff), f"{vid}_lod.glb bbox drifted vs source: {diff}"
    assert "KHR_materials_transmission" not in doc.get("extensionsUsed", []), "transmission leaked!"

    print(
        f"[LOD] {vid} OK: size={info['sizeMB']}MB tris={info['triCount']} prims={info['primCount']} "
        f"uv_layers={max_uvs} bbox_min={tuple(round(v, 3) for v in lmn)} "
        f"bbox_max={tuple(round(v, 3) for v in lmx)} dim_diff={tuple(round(d, 3) for d in diff)} "
        f"hl_z={l_hl_z} tl_z={l_tl_z}",
        flush=True,
    )

    # Update meta_<vid>.json
    meta_path = os.path.join(PUBLIC_VEHICLES, f"meta_{vid}.json")
    if os.path.isfile(meta_path):
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        meta["lodSizeMB"] = info["sizeMB"]
        meta["lodTriCount"] = info["triCount"]
        meta["lodPrimitiveCount"] = info["primCount"]
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(meta, f, indent=2)

    return {
        "id": vid,
        "lodSizeMB": info["sizeMB"],
        "lodTriCount": info["triCount"],
        "lodPrimitiveCount": info["primCount"],
        "uvLayers": max_uvs,
        "dimDiff": [round(d, 4) for d in diff],
    }


def main() -> int:
    argv = sys.argv
    args = argv[argv.index("--") + 1:] if "--" in argv else []
    vids = [a for a in args if not a.startswith("--")]
    if not vids:
        vids = ["toyota_fortuner", "tesla_model3"]

    results = [_rebuild_one(vid) for vid in vids]

    # Update vehicles_manifest.json
    if os.path.isfile(MANIFEST_PATH):
        with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
            man = json.load(f)
        by_id = {r["id"]: r for r in results}
        for entry in man.get("vehicles", []):
            r = by_id.get(entry.get("id"))
            if r:
                entry["lodSizeMB"] = r["lodSizeMB"]
                entry["lodTriCount"] = r["lodTriCount"]
                entry["lodPrimitiveCount"] = r["lodPrimitiveCount"]
        with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
            json.dump(man, f, indent=2)

    print("[LOD] DONE:", json.dumps(results), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
