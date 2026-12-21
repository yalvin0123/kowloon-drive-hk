"""Smoke test: export a 10m x 10m x 10m metric PBR cube via Blender 5.3.1 Draco GLB."""
import os
import sys
import struct
import json
import bpy

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(SCRIPT_DIR, ".."))

from lib.config import PUBLIC_GLOBAL
from lib.projection import setup_metric_scene, export_glb
from lib.materials import get_shared_materials

def main():
    setup_metric_scene(clear_objects=True)
    mats = get_shared_materials()

    bpy.ops.mesh.primitive_cube_add(size=10.0, location=(0.0, 0.0, 5.0))
    cube = bpy.context.active_object
    cube.name = "SmokeCube_10m"
    cube.data.materials.append(mats["asphalt_urban"])

    out_path = os.path.join(PUBLIC_GLOBAL, "_smoke_cube.glb")
    export_glb(out_path, use_selection=True, draco=True)

    size_b = os.path.getsize(out_path)
    with open(out_path, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        chunk_len, chunk_type = struct.unpack("<I4s", f.read(8))
        gltf_json = json.loads(f.read(chunk_len).decode("utf-8"))

    exts = gltf_json.get("extensionsUsed", [])
    has_draco = "KHR_draco_mesh_compression" in exts

    # Re-import to verify exact 10m dimensions in Y-up roundtrip
    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=out_path)
    imp = [o for o in bpy.data.objects if o.type == "MESH"][0]
    dims = [round(d, 4) for d in imp.dimensions]

    print(f"SMOKE_OK size={size_b}B magic={magic.decode()} ver={ver} dims={dims} draco={has_draco} exts={exts}")
    assert magic == b"glTF" and ver == 2
    assert all(abs(d - 10.0) < 0.05 for d in dims), f"Bad dims: {dims}"
    assert has_draco, f"Draco missing in {exts}"

    os.remove(out_path)
    print("SMOKE_CLEANED")

if __name__ == "__main__":
    main()
