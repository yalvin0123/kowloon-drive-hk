"""Verify ALL 7 Milestone 2 rigged vehicles + 6 traffic LOD .glb files in Blender 5.3.1.

Usage:
  blender --background --factory-startup --python blender/tests/verify_vehicles.py
  blender --background --factory-startup --python blender/tests/verify_vehicles.py -- gtr_patrol tesla_model3 hk_bus
"""
from __future__ import annotations

import json
import os
import struct
import sys
import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(SCRIPT_DIR, ".."))
from lib.config import PUBLIC_ASSETS, PUBLIC_GLOBAL
from lib.projection import setup_metric_scene

PUBLIC_VEHICLES = os.path.join(PUBLIC_ASSETS, "vehicles")
PUBLIC_VEHICLES_LOD = os.path.join(PUBLIC_VEHICLES, "lod")

VEHICLE_SPECS = [
    {
        "id": "gtr_patrol",
        "glb": "hero_gtr_patrol.glb",
        "lod": None,
        "max_mb": 6.0,
        "strict_lt": False,
        "max_lod_mb": None,
        "lod_strict_lt": False,
        "max_prims": 14,
        "max_tex": 2048,
        "len_range": (4.55, 4.80),
        "wb_range": (2.65, 2.90),
        "check_global_copy": True,
        "is_bus": False,
    },
    {
        "id": "tesla_model3",
        "glb": "tesla_model3.glb",
        "lod": "tesla_model3_lod.glb",
        "max_mb": 4.0,
        "strict_lt": False,
        "max_lod_mb": 1.5,
        "lod_strict_lt": False,
        "max_prims": 14,
        "max_tex": 1024,
        "len_range": (4.60, 4.84),
        "wb_range": (2.72, 3.02),
        "check_global_copy": False,
        "is_bus": False,
    },
    {
        "id": "hk_taxi",
        "glb": "hk_taxi.glb",
        "lod": "hk_taxi_lod.glb",
        "max_mb": 5.0,
        "strict_lt": False,
        "max_lod_mb": 1.2,
        "lod_strict_lt": False,
        "max_prims": 16,
        "max_tex": 1024,
        "len_range": (4.40, 4.78),
        "wb_range": (2.48, 2.90),
        "check_global_copy": False,
        "is_bus": False,
    },
    {
        "id": "hk_bus",
        "glb": "hk_bus.glb",
        "lod": "hk_bus_lod.glb",
        "max_mb": 1.0,
        "strict_lt": True,
        "max_lod_mb": 1.0,
        "lod_strict_lt": True,
        "max_prims": 14,
        "max_tex": 1024,
        "len_range": (11.50, 12.50),
        "wb_range": (4.50, 8.20),
        "check_global_copy": False,
        "is_bus": True,
    },
    {
        "id": "hk_bus_2",
        "glb": "hk_bus_2.glb",
        "lod": "hk_bus_2_lod.glb",
        "max_mb": 6.0,
        "strict_lt": False,
        "max_lod_mb": 1.5,
        "lod_strict_lt": False,
        "max_prims": 16,
        "max_tex": 1024,
        "len_range": (11.50, 12.50),
        "wb_range": (4.50, 8.50),
        "check_global_copy": False,
        "is_bus": True,
    },
    {
        "id": "toyota_fortuner",
        "glb": "toyota_fortuner.glb",
        "lod": "toyota_fortuner_lod.glb",
        "max_mb": 6.0,
        "strict_lt": False,
        "max_lod_mb": 1.5,
        "lod_strict_lt": False,
        "max_prims": 16,
        "max_tex": 1024,
        "len_range": (4.65, 4.95),
        "wb_range": (2.55, 2.95),
        "check_global_copy": False,
        "is_bus": False,
    },
    {
        "id": "toyota_alphard",
        "glb": "toyota_alphard.glb",
        "lod": "toyota_alphard_lod.glb",
        "max_mb": 6.0,
        "strict_lt": False,
        "max_lod_mb": 1.5,
        "lod_strict_lt": False,
        "max_prims": 16,
        "max_tex": 1024,
        "len_range": (4.80, 5.10),
        "wb_range": (2.80, 3.20),
        "check_global_copy": False,
        "is_bus": False,
    },
]

EXPECTED_IDS = [s["id"] for s in VEHICLE_SPECS]


def _read_glb_json(glb_path: str) -> tuple[dict, bytes]:
    with open(glb_path, "rb") as f:
        header = f.read(12)
        assert len(header) == 12, f"Truncated GLB header: {glb_path}"
        magic, _ver, _total_len = struct.unpack("<4sII", header)
        assert magic == b"glTF", f"Bad GLB magic: {glb_path}"
        clen, ctype = struct.unpack("<II", f.read(8))
        assert ctype == 0x4E4F534A, f"First chunk is not JSON: {glb_path}"
        raw = f.read(clen)
    return json.loads(raw.decode("utf-8")), raw


def _assert_no_transmission(glb_path: str) -> dict:
    doc, raw = _read_glb_json(glb_path)
    assert b"KHR_materials_transmission" not in raw, (
        f"KHR_materials_transmission bytes present in {glb_path}!"
    )
    assert "KHR_materials_transmission" not in doc.get("extensionsUsed", []), (
        f"KHR_materials_transmission in extensionsUsed of {glb_path}!"
    )
    for m in doc.get("materials", []):
        assert "KHR_materials_transmission" not in m.get("extensions", {}), (
            f"KHR_materials_transmission on material {m.get('name')} in {glb_path}!"
        )
    return doc


def _world_bbox_all_meshes() -> tuple[Vector, Vector]:
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in bpy.data.objects:
        if o.type != "MESH" or not o.data or len(o.data.vertices) == 0:
            continue
        for c in o.bound_box:
            wc = o.matrix_world @ Vector(c)
            for i in range(3):
                mn[i] = min(mn[i], wc[i])
                mx[i] = max(mx[i], wc[i])
    return mn, mx


def _mat_y_center(exact_names: tuple[str, ...], substrs: tuple[str, ...] = ()) -> float | None:
    ys = []
    ex_low = {s.lower() for s in exact_names}
    sub_low = tuple(s.lower() for s in substrs)
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        mats = list(o.data.materials)
        wm = o.matrix_world
        for p in o.data.polygons:
            if p.material_index >= len(mats) or not mats[p.material_index]:
                continue
            mn = mats[p.material_index].name.lower()
            if mn in ex_low or (sub_low and any(sub in mn for sub in sub_low)):
                ys.append((wm @ p.center).y)
    return (sum(ys) / len(ys)) if ys else None


def _count_prims() -> int:
    return sum(
        max(1, len({p.material_index for p in o.data.polygons}))
        for o in bpy.data.objects
        if o.type == "MESH" and len(o.data.polygons) > 0
    )


def _count_tris() -> int:
    return sum(
        sum(max(1, len(p.vertices) - 2) for p in o.data.polygons)
        for o in bpy.data.objects
        if o.type == "MESH"
    )


def verify_player_vehicle(spec: dict) -> dict:
    vid = spec["id"]
    glb_path = os.path.join(PUBLIC_VEHICLES, spec["glb"])
    assert os.path.exists(glb_path), f"Missing player GLB: {glb_path}"

    raw_bytes = os.path.getsize(glb_path)
    size_mb = raw_bytes / (1024 * 1024)
    if spec["strict_lt"]:
        assert size_mb < spec["max_mb"], f"{vid}: {size_mb:.3f} MB >= {spec['max_mb']} MB"
    else:
        assert size_mb <= spec["max_mb"], f"{vid}: {size_mb:.3f} MB > {spec['max_mb']} MB"

    if spec["check_global_copy"]:
        glo_path = os.path.join(PUBLIC_GLOBAL, spec["glb"])
        assert os.path.exists(glo_path), f"Missing global copy: {glo_path}"
        assert os.path.getsize(glo_path) == raw_bytes, f"Global copy size mismatch for {vid}"

    _assert_no_transmission(glb_path)

    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    bpy.context.view_layer.update()

    names = {o.name for o in bpy.data.objects}
    required = [
        "Chassis",
        "Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR",
        "Knuckle_FL", "Knuckle_FR",
        "Cam_Chase", "Cam_Hood", "Cam_Bumper", "Cam_Orbit",
    ]
    missing = [r for r in required if r not in names]
    assert not missing, f"{vid}: missing required nodes: {missing}"

    mn, mx = _world_bbox_all_meshes()
    dims = mx - mn
    lo_l, hi_l = spec["len_range"]
    assert lo_l <= dims.y <= hi_l, f"{vid}: length {dims.y:.3f}m outside [{lo_l}, {hi_l}]"
    assert abs(mn.z) < 0.03, f"{vid}: not grounded, min_z={mn.z:.4f}m (limit +-0.03m)"

    # Forward axis contract (-Y Blender == +Z glTF)
    head_y = _mat_y_center(("light",), ("mat_veh_headlight",))
    tail_y = _mat_y_center((), ("mat_veh_taillight", "red_glass"))
    # Exclude lightbar from headlight test if object named lightbar
    if head_y is not None:
        assert head_y < -0.5, f"{vid}: headlights expected at -Y (glTF +Z), got y={head_y:.3f}"
    if tail_y is not None:
        assert tail_y > 0.5, f"{vid}: taillights expected at +Y (glTF -Z), got y={tail_y:.3f}"

    chase_y = bpy.data.objects["Cam_Chase"].matrix_world.translation.y
    bumper_y = bpy.data.objects["Cam_Bumper"].matrix_world.translation.y
    assert chase_y > dims.y * 0.6, f"{vid}: Cam_Chase not behind car: y={chase_y:.3f}"
    assert bumper_y < -dims.y * 0.4, f"{vid}: Cam_Bumper not at nose: y={bumper_y:.3f}"

    if spec["is_bus"]:
        chase_z = bpy.data.objects["Cam_Chase"].matrix_world.translation.z
        assert chase_z >= 4.5, f"{vid}: double-decker Cam_Chase too low: z={chase_z:.3f}"

    # Primitives & textures
    prims = _count_prims()
    tris = _count_tris()
    assert prims <= spec["max_prims"], f"{vid}: prims {prims} > {spec['max_prims']}"
    max_tex_seen = 0
    for img in bpy.data.images:
        iw, ih = int(img.size[0]), int(img.size[1])
        max_tex_seen = max(max_tex_seen, iw, ih)
        assert iw <= spec["max_tex"] and ih <= spec["max_tex"], (
            f"{vid}: texture {img.name} {iw}x{ih} exceeds {spec['max_tex']}px"
        )

    # Wheel hub wobble check (< 0.025 m) + L/R/F/R signs
    wheel_keys = ["FL", "FR", "RL", "RR"]
    if "Wheel_ML" in names and "Wheel_MR" in names:
        wheel_keys.extend(["ML", "MR"])
    sign_map = {
        "FL": (+1, -1), "FR": (-1, -1),
        "ML": (+1, +1), "MR": (-1, +1),
        "RL": (+1, +1), "RR": (-1, +1),
    }
    max_err = 0.0
    pivots = {}
    for wk in wheel_keys:
        w = bpy.data.objects[f"Wheel_{wk}"]
        wmn = Vector((1e9, 1e9, 1e9))
        wmx = Vector((-1e9, -1e9, -1e9))
        for c in w.bound_box:
            wc = w.matrix_world @ Vector(c)
            for i in range(3):
                wmn[i] = min(wmn[i], wc[i])
                wmx[i] = max(wmx[i], wc[i])
        ctr = (wmn + wmx) * 0.5
        piv = w.matrix_world.translation
        err = (ctr - piv).length
        max_err = max(max_err, err)
        assert err < 0.025, f"{vid} Wheel_{wk}: hub wobble {err:.4f}m >= 0.025m"
        sx, sy = sign_map[wk]
        assert piv.x * sx > 0.4, f"{vid} Wheel_{wk}: wrong X side {piv.x:.3f}"
        assert piv.y * sy > 0.5, f"{vid} Wheel_{wk}: wrong Y end {piv.y:.3f}"
        pivots[wk] = piv

    wb = abs(pivots["RL"].y - pivots["FL"].y)
    lo_wb, hi_wb = spec["wb_range"]
    assert lo_wb <= wb <= hi_wb, f"{vid}: wheelbase {wb:.3f}m outside [{lo_wb}, {hi_wb}]"

    # Special GT-R patrol lightbar L=Red (+X), R=Blue (-X) check
    if vid == "gtr_patrol":
        assert "Chassis_Lightbar_Red" in names and "Chassis_Lightbar_Blue" in names
        assert "Chassis_Reverse" in names, "gtr_patrol missing Chassis_Reverse"
        r_x = bpy.data.objects["Chassis_Lightbar_Red"].matrix_world.translation.x
        b_x = bpy.data.objects["Chassis_Lightbar_Blue"].matrix_world.translation.x
        # Use mesh centroid in world space
        for nm, want_pos in (("Chassis_Lightbar_Red", True), ("Chassis_Lightbar_Blue", False)):
            obj = bpy.data.objects[nm]
            cx = sum((obj.matrix_world @ p.center).x for p in obj.data.polygons) / len(obj.data.polygons)
            assert (cx > 0) == want_pos, f"gtr_patrol {nm} wrong X side: {cx:.3f}"

    return {
        "id": vid,
        "sizeMB": round(size_mb, 3),
        "prims": prims,
        "tris": tris,
        "maxTex": max_tex_seen,
        "dims": [round(dims.x, 3), round(dims.y, 3), round(dims.z, 3)],
        "minZ": round(mn.z, 4),
        "wb": round(wb, 3),
        "wheels": len(wheel_keys),
        "maxHubErr": round(max_err, 5),
    }


def verify_lod_vehicle(spec: dict) -> dict | None:
    if not spec["lod"]:
        return None
    vid = spec["id"]
    lod_path = os.path.join(PUBLIC_VEHICLES_LOD, spec["lod"])
    assert os.path.exists(lod_path), f"Missing LOD GLB: {lod_path}"

    size_mb = os.path.getsize(lod_path) / (1024 * 1024)
    if spec["lod_strict_lt"]:
        assert size_mb < spec["max_lod_mb"], f"{vid} LOD: {size_mb:.3f} MB >= {spec['max_lod_mb']} MB"
    else:
        assert size_mb <= spec["max_lod_mb"], f"{vid} LOD: {size_mb:.3f} MB > {spec['max_lod_mb']} MB"

    _assert_no_transmission(lod_path)

    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=lod_path)
    bpy.context.view_layer.update()

    prims = _count_prims()
    tris = _count_tris()
    assert prims <= 3, f"{vid} LOD: prims {prims} > 3"

    mn, mx = _world_bbox_all_meshes()
    dims = mx - mn
    assert abs(mn.z) < 0.03, f"{vid} LOD: not grounded, min_z={mn.z:.4f}m"
    lo_l, hi_l = spec["len_range"]
    assert lo_l <= dims.y <= hi_l, f"{vid} LOD: length {dims.y:.3f}m outside [{lo_l}, {hi_l}]"

    max_tex_seen = 0
    for img in bpy.data.images:
        iw, ih = int(img.size[0]), int(img.size[1])
        max_tex_seen = max(max_tex_seen, iw, ih)
        assert iw <= 512 and ih <= 512, f"{vid} LOD: texture {img.name} {iw}x{ih} > 512px"

    return {
        "id": vid,
        "lodSizeMB": round(size_mb, 3),
        "lodPrims": prims,
        "lodTris": tris,
        "lodMaxTex": max_tex_seen,
        "lodMinZ": round(mn.z, 4),
    }


def verify_manifest(filter_ids: set[str] | None):
    manifest_path = os.path.join(PUBLIC_VEHICLES, "vehicles_manifest.json")
    assert os.path.exists(manifest_path), f"Missing {manifest_path}"
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    assert manifest.get("forwardAxis") == "+Z"
    vehicles = manifest.get("vehicles", [])
    if filter_ids is None:
        assert len(vehicles) == 7, f"Expected 7 vehicles in manifest, got {len(vehicles)}"
        ids = [v["id"] for v in vehicles]
        assert ids == EXPECTED_IDS, f"Manifest IDs mismatch: {ids}"
        for v in vehicles:
            assert v.get("ready") is True, f"Manifest {v['id']} ready != True"
            assert v.get("forwardAxis") == "+Z"
            assert set(v.get("cameraAnchorsGltf", {}).keys()) == {"chase", "hood", "bumper", "orbit"}
            assert v["cameraAnchorsGltf"]["chase"][2] < -2.0
            assert v["cameraAnchorsGltf"]["bumper"][2] > 1.5
            if v["id"] != "gtr_patrol":
                assert v.get("lodUrl"), f"Manifest {v['id']} missing lodUrl"


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    filter_ids = set(args) if args else None

    specs = [s for s in VEHICLE_SPECS if filter_ids is None or s["id"] in filter_ids]
    assert specs, f"No matching vehicles for filter: {filter_ids}"

    print(f"=== VERIFYING {len(specs)} VEHICLE(S) + LODs ===", flush=True)
    for spec in specs:
        p = verify_player_vehicle(spec)
        l = verify_lod_vehicle(spec)
        lod_str = (
            f" | LOD {l['lodSizeMB']:.3f}MB {l['lodPrims']}p {l['lodTris']}t tex={l['lodMaxTex']} minZ={l['lodMinZ']}"
            if l else ""
        )
        print(
            f"  PASS {p['id']:16s} | {p['sizeMB']:.3f}MB {p['prims']:2d}p {p['tris']:6d}t "
            f"tex={p['maxTex']:4d} dims={p['dims']} minZ={p['minZ']:+.4f} "
            f"wb={p['wb']:.3f} w={p['wheels']} err={p['maxHubErr']:.5f}m{lod_str}",
            flush=True,
        )

    verify_manifest(filter_ids)
    if filter_ids is None:
        print("VEHICLES_VERIFY_OK: ALL 7/7 player GLBs + 6/6 LOD GLBs + manifest PASS!", flush=True)
    else:
        print(f"VEHICLES_VERIFY_SUBSET_OK: {sorted(filter_ids)}", flush=True)


if __name__ == "__main__":
    main()
