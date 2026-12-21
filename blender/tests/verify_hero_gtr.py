"""Verify rigged public/assets/global/hero_gtr_patrol.glb meets all Phase 4 checkpoints."""
import os
import sys
import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(SCRIPT_DIR, ".."))
from lib.config import PUBLIC_GLOBAL
from lib.projection import setup_metric_scene

def main():
    glb = os.path.join(PUBLIC_GLOBAL, "hero_gtr_patrol.glb")
    assert os.path.exists(glb), f"Missing {glb}"
    size_mb = os.path.getsize(glb) / (1024 * 1024)

    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    bpy.context.view_layer.update()

    names = {o.name for o in bpy.data.objects}
    required = [
        "Hero_GTR_Root", "Chassis",
        "Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR",
        "Knuckle_FL", "Knuckle_FR",
        "Cam_Chase", "Cam_Hood", "Cam_Bumper", "Cam_Orbit",
    ]
    missing = [r for r in required if r not in names]
    assert not missing, f"Missing required rigged nodes: {missing}"

    # Overall bounding box in Blender space (re-imported from Y-up glTF)
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            wc = o.matrix_world @ Vector(c)
            for i in range(3):
                mn[i] = min(mn[i], wc[i])
                mx[i] = max(mx[i], wc[i])

    dims = mx - mn
    length_m = max(dims.x, dims.y)
    width_m = min(dims.x, dims.y)
    height_m = dims.z
    assert 4.55 <= length_m <= 4.80, f"Expected ~4.68m length, got {length_m:.3f}m"
    assert abs(mn.z) < 0.04, f"Expected tires resting near Z=0, got {mn.z:.4f}m"
    assert size_mb <= 5.5, f"GLB too large: {size_mb:.2f} MB"

    # Check wheel pivot centering
    for wk in ("Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"):
        w = bpy.data.objects[wk]
        wmn = Vector((1e9, 1e9, 1e9))
        wmx = Vector((-1e9, -1e9, -1e9))
        for c in w.bound_box:
            wc = w.matrix_world @ Vector(c)
            for i in range(3):
                wmn[i] = min(wmn[i], wc[i])
                wmx[i] = max(wmx[i], wc[i])
        center = (wmn + wmx) * 0.5
        piv = w.matrix_world.translation
        err = (center - piv).length
        assert err < 0.05, f"{wk} pivot off-center by {err:.4f}m"
        print(f"  {wk}: pivot={[round(v,3) for v in piv]} err={err:.4f}m radius={round((wmx.z-wmn.z)*0.5,3)}m")

    print(f"HERO_GTR_VERIFY_OK size={size_mb:.2f}MB L={length_m:.3f}m W={width_m:.3f}m H={height_m:.3f}m min_z={mn.z:.4f}m")

if __name__ == "__main__":
    main()
