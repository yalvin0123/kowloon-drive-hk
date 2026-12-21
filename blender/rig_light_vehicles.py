"""Rig & optimize Milestone 2 light vehicles in Blender 5.3.1:
  1. tesla_model3.glb (<= 4.0 MB, <= 1024px tex, <= 40k tris, <= 14 prims)
     + lod/tesla_model3_lod.glb (<= 1.5 MB, <= 3 prims, <= 512px tex)
     + meta_tesla_model3.json
  2. hk_bus.glb (< 1.0 MB, <= 14 prims, 6 hub-pivoted wheels FL/FR/ML/MR/RL/RR, 12.0 m)
     + lod/hk_bus_lod.glb (< 1.0 MB, <= 3 prims)
     + meta_hk_bus.json

Follows locked Milestone 2 Vehicle Rigging Contract:
  - +Z forward / +Y up / +X left / -X right in glTF Y-up (-Y fwd, +Z up in Blender).
  - Grounded flush at Z = 0.0 (Y = 0.0 in glTF), centered at X = 0, Y ~ 0.
  - ZERO KHR_materials_transmission in ANY player or LOD .glb.
"""
from __future__ import annotations

import os
import sys
import numpy as np
import bpy
import bmesh
from mathutils import Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import ASSETS_SOURCE, PUBLIC_ASSETS
from lib.projection import setup_metric_scene
from lib.vehicle_rig_lib import (
    PUBLIC_VEHICLES,
    PUBLIC_VEHICLES_LOD,
    bake_world_transforms,
    build_grid_atlas,
    build_traffic_lod,
    count_primitives,
    count_tris,
    decimate_mesh,
    export_vehicle_glb,
    get_base_color_image,
    get_base_color_rgba,
    ground_and_center_objects,
    join_objects,
    make_standard_mat,
    purge_orphans,
    remap_obj_uv_to_rect,
    resize_all_images_numpy,
    set_origin_to_world_point,
    set_single_material,
    split_mesh_by_predicate,
    strip_transmission_all,
    world_bbox,
    write_vehicle_meta,
)

VEHICLES_SOURCE_DIR = os.path.join(ASSETS_SOURCE, "vehicles")
TESLA_SOURCE = os.path.join(VEHICLES_SOURCE_DIR, "tesla_2018_model_3.glb")
HK_BUS_SOURCE = os.path.join(VEHICLES_SOURCE_DIR, "HK bus.glb")


def _sample_palette_rgb(img: bpy.types.Image) -> np.ndarray:
    iw, ih = int(img.size[0]), int(img.size[1])
    buf = np.empty(iw * ih * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    return buf.reshape((ih, iw, 4))


def _poly_palette_rgb(poly, uvl, px: np.ndarray) -> tuple[float, float, float]:
    h, w = px.shape[0], px.shape[1]
    lis = poly.loop_indices
    n = len(lis)
    if n == 0:
        return (0.0, 0.0, 0.0)
    u = sum(uvl.data[li].uv.x for li in lis) / n
    v = sum(uvl.data[li].uv.y for li in lis) / n
    ix = min(w - 1, max(0, int(u * w)))
    iy = min(h - 1, max(0, int(v * h)))
    return (round(float(px[iy, ix, 0]), 2), round(float(px[iy, ix, 1]), 2), round(float(px[iy, ix, 2]), 2))


def _max_wheel_hub_error(wheel_objs: dict[str, bpy.types.Object]) -> float:
    max_err = 0.0
    for wk, w in wheel_objs.items():
        wmn, wmx = world_bbox([w])
        center = (wmn + wmx) * 0.5
        piv = w.matrix_world.translation
        err = (center - piv).length
        max_err = max(max_err, err)
        print(
            f"    {wk}: pivot={[round(v, 4) for v in piv]} hub_err={err:.5f}m r={round((wmx.z - wmn.z) * 0.5, 4)}m",
            flush=True,
        )
    return max_err


def _attach_camera_anchors(root: bpy.types.Object, anchors_bl: dict[str, tuple[float, float, float]], col):
    for aname, loc in anchors_bl.items():
        emp = bpy.data.objects.new(aname, None)
        emp.location = loc
        emp.empty_display_type = "SPHERE"
        emp.empty_display_size = 0.14
        emp.parent = root
        col.objects.link(emp)


# ---------------------------------------------------------------------------
# 1. Tesla Model 3 (<= 4.0 MB, <= 1024px tex, <= 40k tris, <= 14 prims)
# ---------------------------------------------------------------------------

_TESLA_DROP_SUBSTRS = (
    "carpet",
    "seat leather",
    "leather_white",
    "texture_leather",
    "belt",
    "texture_buttons",
    "lcds",
    "suspensi",
    "hub_",
    "putih",
    "whiteleather",
    "frunkplastic",
    "interiorlights",
    "movsteer_1.0",
    "chassis_chassis",
    "black.001",
    "black.002",
    "black.005",
    "aluminium_movsteer",
    "wheels_wheels.0",
    "wheels.001_wheels.0",
    "dvorright_dvorright",
    "dvorleft_dvorright",
    "door_lf_just_black",
    "door_lr_just_black",
    "door_rf_just_black",
    "door_rr_just_black",
    "door_lf_plastic",
    "door_lr_plastic",
    "door_rf_plastic",
    "door_rr_plastic",
    "door_lf_aluminium2",
    "door_lr_aluminium2",
    "door_rf_aluminium2",
    "door_rr_aluminium2",
    "door_lf_dvorright",
    "door_lr_dvorright",
    "door_rf_dvorright",
    "door_rr_dvorright",
    "door_lf_door_lf",
    "door_lr_door_lf",
    "door_rf_door_lf",
    "door_rr_door_lf",
    "door_lf_mirror_inside",
    "door_lr_mirror_inside",
    "door_rf_mirror_inside",
    "door_rr_mirror_inside",
    "door_lf_movsteer_1.0.0",
    "door_lr_movsteer_1.0.0",
    "door_rf_movsteer_1.0.0",
    "door_rr_movsteer_1.0.0",
    "mirror_inside_mirror_inside",
    "base_dvorright",
    "plastic_plastic",
    "aluminium2_aluminium2",
    "hitam.002",
    "hitam.003",
    "hitam.004",
    "hitam.005",
    "hitam.006",
    "hitam_dvorright",
    "hitam.001",
    "paint_black",
    "satin_red",
    "pantulans",
    "light_pantulan",
)


def rig_tesla_model3() -> dict:
    if not os.path.exists(TESLA_SOURCE):
        raise FileNotFoundError(f"Tesla source GLB missing: {TESLA_SOURCE}")

    print("[TESLA] === Rigging Tesla Model 3 ===", flush=True)
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection

    bpy.ops.import_scene.gltf(filepath=TESLA_SOURCE)
    baked = bake_world_transforms(col)
    print(f"[TESLA] Imported {len(baked)} baked meshes ({count_tris(baked)} tris)", flush=True)

    # Rotate +Y forward raw nose -> -Y forward Blender (+Z glTF), scale to 4.72 m, ground Z=0
    dims_bl, mn, mx, scale_f = ground_and_center_objects(
        baked, target_length_m=4.72, source_forward="+Y", ground_z=0.0
    )
    print(
        f"[TESLA] Normalized dims={[round(dims_bl[i], 4) for i in range(3)]} "
        f"min_z={mn.z:.4f} scale={scale_f:.6f}",
        flush=True,
    )

    # Resize any textures > 1024px (all source textures are already <= 1024px, but enforce contract)
    resized = resize_all_images_numpy(max_px=1024, pack=True)
    if resized:
        print(f"[TESLA] Resized {len(resized)} images to <=1024px", flush=True)

    # Drop hidden interior / underbody high-poly micro-meshes
    kept: list[bpy.types.Object] = []
    dropped_tris = 0
    for o in list(baked):
        low = o.name.lower()
        # Keep exterior window frames & door handles (movsteer_1.0.1), drop steering wheel (movsteer_1.0_*)
        is_drop = False
        if low.startswith("movsteer_1.0_"):
            is_drop = True
        else:
            for pat in _TESLA_DROP_SUBSTRS:
                if pat in low:
                    is_drop = True
                    break
        if is_drop:
            dropped_tris += count_tris([o])
            bpy.data.objects.remove(o, do_unlink=True)
        else:
            kept.append(o)
    print(f"[TESLA] Dropped {dropped_tris} hidden/interior tris, kept {len(kept)} meshes ({count_tris(kept)} tris)", flush=True)

    # Separate objects into logical groups
    wheel_src_objs: list[bpy.types.Object] = []
    tire_src_objs: list[bpy.types.Object] = []
    headlight_src: list[bpy.types.Object] = []
    taillight_src: list[bpy.types.Object] = []
    reverse_src: list[bpy.types.Object] = []
    ind_l_src: list[bpy.types.Object] = []
    ind_r_src: list[bpy.types.Object] = []
    glass_src: list[bpy.types.Object] = []
    paint_src: list[bpy.types.Object] = []
    trim_src: list[bpy.types.Object] = []

    for o in kept:
        low = o.name.lower()
        m = o.data.materials[0] if o.data.materials else None
        mname = (m.name if m else "").lower()
        omn, omx = world_bbox([o])
        ctr = (omn + omx) * 0.5

        if low.startswith("wheels_") or low.startswith("wheels.001_"):
            if "wheels.3" in mname:
                tire_src_objs.append(o)
            wheel_src_objs.append(o)
        elif "revlight" in mname or "lightrevese" in low:
            reverse_src.append(o)
        elif "indicator_lf" in mname or "indicator_lr" in mname or "indicator_lights_l" in low or "turn_indicat_l" in low or "light_turn_lr" in low:
            ind_l_src.append(o)
        elif "indicator_rf" in mname or "indicator_rr" in mname or "indicator_lights_r" in low or "turn_indicat_r" in low or "light_turn_rr" in low:
            ind_r_src.append(o)
        elif any(k in mname for k in ("left_front_light", "right_front_light", "foglight")):
            headlight_src.append(o)
        elif "tembus_depan" in low:
            headlight_src.append(o)
        elif any(k in mname for k in ("left_rear_light", "right_rear_light", "breaklight", "tembus_red")):
            if ctr.y < -0.5:
                headlight_src.append(o)
            else:
                taillight_src.append(o)
        elif "glass.0" in mname or "glass.1" in mname or "windscreen" in low:
            glass_src.append(o)
        elif mname in ("primary",) or (mname.startswith("primary.") and "ok" in low):
            paint_src.append(o)
        elif mname.startswith("primary"):
            paint_src.append(o)
        else:
            trim_src.append(o)

    # 1. Build 512x512 Wheel Atlas (1 prim per wheel -> 4 wheel prims total)
    wheel_atlas_mat, w_rects = build_grid_atlas(
        "mat_tesla_wheel_atlas",
        size=512,
        grid_n=3,
        tiles=[
            ("wheels.3", get_base_color_image(bpy.data.materials.get("wheels.3")), (0.06, 0.06, 0.07, 1.0)),  # tire
            ("wheels.6", get_base_color_image(bpy.data.materials.get("wheels.6")), (0.34, 0.36, 0.40, 1.0)),  # alloy rim
            ("wheels.2", get_base_color_image(bpy.data.materials.get("wheels.2")), (0.22, 0.24, 0.27, 1.0)),  # barrel
            ("wheels.4", get_base_color_image(bpy.data.materials.get("wheels.4")), (0.58, 0.60, 0.63, 1.0)),  # brake rotor
            ("wheels.1", get_base_color_image(bpy.data.materials.get("wheels.1")), (0.14, 0.14, 0.16, 1.0)),  # center cap
            ("movsteer_1.0.1", None, (0.72, 0.74, 0.78, 1.0)),  # lug nuts/chrome
        ],
        rough=0.40,
        metal=0.48,
    )

    quad_preds = {
        "FL": lambda c: c.x > 0 and c.y < 0,
        "FR": lambda c: c.x <= 0 and c.y < 0,
        "RL": lambda c: c.x > 0 and c.y >= 0,
        "RR": lambda c: c.x <= 0 and c.y >= 0,
    }

    wheel_pivots: dict[str, Vector] = {}
    wheel_radii: dict[str, float] = {}
    wheel_parts: dict[str, list[bpy.types.Object]] = {k: [] for k in quad_preds}

    # First derive EXACT hub pivot & radius from tire mesh only (zero wobble!)
    for to in tire_src_objs:
        t_splits = split_mesh_by_predicate(to, quad_preds, col)
        for k, piece in t_splits.items():
            tmn, tmx = world_bbox([piece])
            wheel_pivots[k] = (tmn + tmx) * 0.5
            wheel_radii[k] = (tmx.z - tmn.z) * 0.5
            remap_obj_uv_to_rect(piece, w_rects["wheels.3"], wrap_per_face=True)
            set_single_material(piece, wheel_atlas_mat)
            wheel_parts[k].append(piece)

    for wo in wheel_src_objs:
        if wo in tire_src_objs:
            bpy.data.objects.remove(wo, do_unlink=True)
            continue
        m = wo.data.materials[0] if wo.data.materials else None
        mname = m.name if m else "wheels.6"
        tkey = mname if mname in w_rects else "wheels.6"
        # Heavy rim spokes (.6) -> decimate before splitting so each wheel stays sleek
        if "wheels.6" in mname and count_tris([wo]) > 6000:
            decimate_mesh(wo, 4200)
        elif "movsteer" in mname and count_tris([wo]) > 2000:
            decimate_mesh(wo, 1200)
        splits = split_mesh_by_predicate(wo, quad_preds, col)
        for k, piece in splits.items():
            remap_obj_uv_to_rect(piece, w_rects[tkey], solid_center=(tkey == "movsteer_1.0.1"), wrap_per_face=True)
            set_single_material(piece, wheel_atlas_mat)
            wheel_parts[k].append(piece)
        bpy.data.objects.remove(wo, do_unlink=True)

    # Ensure grounded Z=0 exact against tire bottoms after splitting
    all_tire_min_z = min(wheel_pivots[k].z - wheel_radii[k] for k in wheel_pivots)

    # 2. Chassis Paint (Tesla Pearl White Multi-Coat metallic clearcoat)
    mat_paint = make_standard_mat(
        "mat_tesla_paint",
        base_rgba=(0.88, 0.90, 0.93, 1.0),
        rough=0.19,
        metal=0.22,
        alpha=1.0,
        coat_weight=0.92,
        coat_rough=0.04,
        reuse=False,
    )
    for po in paint_src:
        set_single_material(po, mat_paint)
    chassis_paint = join_objects(paint_src, "Chassis_Paint")
    decimate_mesh(chassis_paint, 12500)
    set_single_material(chassis_paint, mat_paint)

    # 3. Chassis Trim Atlas (1024x1024 -> 1 draw call for chrome, dark plastic, underbody, plates!)
    trim_tiles = [
        ("dark_trim", None, (0.045, 0.048, 0.055, 1.0)),
        ("chrome", None, (0.76, 0.78, 0.82, 1.0)),
        ("plate", None, (0.86, 0.86, 0.88, 1.0)),
        ("housing", None, (0.14, 0.15, 0.17, 1.0)),
    ]
    trim_mat, t_rects = build_grid_atlas(
        "mat_tesla_trim_atlas",
        size=256,
        grid_n=2,
        tiles=trim_tiles,
        rough=0.34,
        metal=0.45,
    )
    for to in trim_src:
        m = to.data.materials[0] if to.data.materials else None
        mn = (m.name if m else "").lower()
        low = to.name.lower()
        if "chrome" in mn or "aluminium" in mn or "movsteer_1.0.1" in mn:
            tk = "chrome"
        elif "platnomor.1" in mn or "platnomor.2" in mn:
            tk = "plate"
        elif "back_chrome" in mn or "light" in low:
            tk = "housing"
        else:
            tk = "dark_trim"
        remap_obj_uv_to_rect(to, t_rects[tk], solid_center=True)
        set_single_material(to, trim_mat)
    chassis_trim = join_objects(trim_src, "Chassis_Trim")
    decimate_mesh(chassis_trim, 8500)
    set_single_material(chassis_trim, trim_mat)

    # 4. Windows (reflective tinted glass, ZERO transmission!)
    mat_glass = make_standard_mat("mat_veh_glass")
    for go in glass_src:
        set_single_material(go, mat_glass)
    chassis_windows = join_objects(glass_src, "Chassis_Windows")
    decimate_mesh(chassis_windows, 3200)
    set_single_material(chassis_windows, mat_glass)

    # 5. Standardized Emissive Lights (ZERO transmission!)
    mat_head = make_standard_mat("mat_veh_headlight")
    mat_tail = make_standard_mat("mat_veh_taillight")
    mat_rev = make_standard_mat("mat_veh_reverse")
    mat_ind_l = make_standard_mat("mat_veh_ind_l")
    mat_ind_r = make_standard_mat("mat_veh_ind_r")

    chassis_head = join_objects(headlight_src, "Chassis_Headlights")
    if chassis_head:
        decimate_mesh(chassis_head, 1600)
        set_single_material(chassis_head, mat_head)

    chassis_tail = join_objects(taillight_src, "Chassis_Taillights")
    if chassis_tail:
        decimate_mesh(chassis_tail, 1600)
        set_single_material(chassis_tail, mat_tail)

    chassis_rev = join_objects(reverse_src, "Chassis_Reverse")
    if chassis_rev:
        decimate_mesh(chassis_rev, 400)
        set_single_material(chassis_rev, mat_rev)

    # Re-verify L/R indicator split by X coordinate (+X LEFT, -X RIGHT)
    all_ind_l, all_ind_r = [], []
    for o in ind_l_src + ind_r_src:
        sp = split_mesh_by_predicate(o, {"L": lambda c: c.x > 0, "R": lambda c: c.x <= 0}, col)
        if "L" in sp:
            all_ind_l.append(sp["L"])
        if "R" in sp:
            all_ind_r.append(sp["R"])
        bpy.data.objects.remove(o, do_unlink=True)
    chassis_ind_l = join_objects(all_ind_l, "Chassis_Ind_L")
    if chassis_ind_l:
        decimate_mesh(chassis_ind_l, 500)
        set_single_material(chassis_ind_l, mat_ind_l)
    chassis_ind_r = join_objects(all_ind_r, "Chassis_Ind_R")
    if chassis_ind_r:
        decimate_mesh(chassis_ind_r, 500)
        set_single_material(chassis_ind_r, mat_ind_r)

    # 6. Build hierarchy under Tesla_Model3_Root
    root = bpy.data.objects.new("Tesla_Model3_Root", None)
    root.empty_display_type = "PLAIN_AXES"
    col.objects.link(root)

    chassis_grp = bpy.data.objects.new("Chassis", None)
    chassis_grp.parent = root
    col.objects.link(chassis_grp)

    for co in (
        chassis_paint, chassis_trim, chassis_windows,
        chassis_head, chassis_tail, chassis_rev,
        chassis_ind_l, chassis_ind_r,
    ):
        if co:
            co.parent = chassis_grp

    # Lift everything if tire bottoms drifted from Z=0 by >0.002 m
    z_lift = -all_tire_min_z
    if abs(z_lift) > 0.002:
        lift_m = Matrix.Translation((0.0, 0.0, z_lift))
        for co in chassis_grp.children:
            co.data.transform(lift_m)
            co.data.update()
        for k in list(wheel_pivots.keys()):
            wheel_pivots[k].z += z_lift
            for wp in wheel_parts[k]:
                wp.data.transform(lift_m)
                wp.data.update()

    wheel_objs: dict[str, bpy.types.Object] = {}
    for k in ("FL", "FR", "RL", "RR"):
        piv = wheel_pivots[k]
        w_obj = join_objects(wheel_parts[k], f"Wheel_{k}")
        decimate_mesh(w_obj, 2200)
        set_single_material(w_obj, wheel_atlas_mat)
        # Re-sync origin strictly to exact tire center (hub wobble < 0.005 m!)
        set_origin_to_world_point(w_obj, piv)
        if k in ("FL", "FR"):
            knuckle = bpy.data.objects.new(f"Knuckle_{k}", None)
            knuckle.location = piv
            knuckle.parent = root
            col.objects.link(knuckle)
            w_obj.parent = knuckle
            w_obj.location = Vector((0.0, 0.0, 0.0))
        else:
            w_obj.parent = root
        wheel_objs[k] = w_obj

    bpy.context.view_layer.update()
    max_err = _max_wheel_hub_error(wheel_objs)

    # Double-check final grounding & bbox
    all_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    mn_f, mx_f = world_bbox(all_meshes)
    dims_f = mx_f - mn_f
    if abs(mn_f.z) > 0.015:
        print(f"[TESLA] Adjusting final grounding by {-mn_f.z:.4f}m", flush=True)
        for o in all_meshes:
            o.data.transform(Matrix.Translation((0.0, 0.0, -mn_f.z)))
            o.data.update()
        bpy.context.view_layer.update()
        mn_f, mx_f = world_bbox(all_meshes)
        dims_f = mx_f - mn_f

    anchors_bl = {
        "Cam_Chase": (0.0, 5.70, 1.80),
        "Cam_Hood": (0.0, -0.75, 1.25),
        "Cam_Bumper": (0.0, -2.42, 0.72),
        "Cam_Orbit": (0.0, 0.00, 0.90),
    }
    _attach_camera_anchors(root, anchors_bl, col)

    prim_count = count_primitives(all_meshes)
    tri_count = count_tris(all_meshes)
    print(
        f"[TESLA] Final: prims={prim_count} tris={tri_count} "
        f"dims={[round(dims_f[i], 4) for i in range(3)]} min_z={mn_f.z:.4f} max_hub_err={max_err:.5f}m",
        flush=True,
    )
    assert prim_count <= 14, f"Tesla prim budget exceeded: {prim_count} > 14"
    assert tri_count <= 40000, f"Tesla tri budget exceeded: {tri_count} > 40000"

    # Build traffic LOD BEFORE purging or after — non-destructive temp collection!
    lod_path = os.path.join(PUBLIC_VEHICLES_LOD, "tesla_model3_lod.glb")
    lod_info = build_traffic_lod([root], lod_path, max_tris=4800, max_tex_px=512, draco_level=6, image_format="JPEG")
    print(f"[TESLA] LOD: {lod_info}", flush=True)
    assert lod_info["sizeMB"] <= 1.5, f"Tesla LOD too large: {lod_info['sizeMB']} MB"
    assert lod_info["primCount"] <= 3, f"Tesla LOD prims > 3: {lod_info['primCount']}"

    # Export player GLB
    purge_orphans()
    strip_transmission_all()
    out_glb = os.path.join(PUBLIC_VEHICLES, "tesla_model3.glb")
    bpy.ops.object.select_all(action="SELECT")
    size_mb = export_vehicle_glb(out_glb, draco_level=6, image_format="JPEG", use_selection=True)
    print(f"[TESLA] EXPORTED {out_glb} ({size_mb:.3f} MB)", flush=True)
    assert size_mb <= 4.0, f"Tesla GLB too large: {size_mb:.3f} MB > 4.0 MB"

    meta_path = write_vehicle_meta(
        vehicle_id="tesla_model3",
        name="Tesla Model 3 Long Range",
        short_name="Tesla Model 3",
        category="EV Sedan",
        milestone=2,
        glb_url="./assets/vehicles/tesla_model3.glb",
        lod_url="./assets/vehicles/lod/tesla_model3_lod.glb",
        size_mb=size_mb,
        lod_size_mb=lod_info["sizeMB"],
        prim_count=prim_count,
        lod_prim_count=lod_info["primCount"],
        tri_count=tri_count,
        lod_tri_count=lod_info["triCount"],
        dims_blender=dims_f,
        wheel_pivots_bl={k: wheel_objs[k].matrix_world.translation.copy() for k in ("FL", "FR", "RL", "RR")},
        wheel_radii=wheel_radii,
        anchors_bl=anchors_bl,
        max_wheel_hub_error_m=max_err,
        extra={"isElectric": True},
    )
    print(f"[TESLA] WROTE {meta_path}", flush=True)
    return {"id": "tesla_model3", "sizeMB": size_mb, "prims": prim_count, "tris": tri_count, "lod": lod_info}


# ---------------------------------------------------------------------------
# 2. HK Double-Decker Bus (< 1.0 MB, <= 14 prims, 6 wheels FL/FR/ML/MR/RL/RR)
# ---------------------------------------------------------------------------

def rig_hk_bus() -> dict:
    if not os.path.exists(HK_BUS_SOURCE):
        raise FileNotFoundError(f"HK bus source GLB missing: {HK_BUS_SOURCE}")

    print("[HK_BUS] === Rigging HK Double-Decker Bus ===", flush=True)
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection

    bpy.ops.import_scene.gltf(filepath=HK_BUS_SOURCE)
    baked = bake_world_transforms(col)
    print(f"[HK_BUS] Imported {len(baked)} baked meshes ({count_tris(baked)} tris)", flush=True)

    # Already -Y forward! Normalize to exact 12.0 m length, center X/Y, ground Z=0.0
    dims_bl, mn, mx, scale_f = ground_and_center_objects(
        baked, target_length_m=12.0, source_forward="-Y", ground_z=0.0
    )
    print(
        f"[HK_BUS] Normalized dims={[round(dims_bl[i], 4) for i in range(3)]} "
        f"min_z={mn.z:.4f} scale={scale_f:.6f}",
        flush=True,
    )

    # Identify the 5 meshes deterministically by geometry (parent empty names were dropped during bake)
    body_obj = max(baked, key=lambda o: count_tris([o]))
    remaining = [o for o in baked if o != body_obj]
    mirror_obj = next((o for o in remaining if world_bbox([o])[0].z > 1.5), None)
    wheel_cands = [o for o in remaining if o != mirror_obj]
    wheel_back_src = max(wheel_cands, key=lambda o: count_tris([o]))
    front_wheels = [o for o in wheel_cands if o != wheel_back_src]
    assert len(front_wheels) == 2, f"Expected 2 front wheel meshes, got {len(front_wheels)}"
    # Driver-relative L/R (-Y forward): LEFT = +X, RIGHT = -X
    front_wheels.sort(key=lambda o: (world_bbox([o])[0].x + world_bbox([o])[1].x) * 0.5, reverse=True)
    wheel_fl_src, wheel_fr_src = front_wheels[0], front_wheels[1]
    print(
        f"[HK_BUS] Matched body={body_obj.name} mirror={mirror_obj.name if mirror_obj else None} "
        f"FL={wheel_fl_src.name} FR={wheel_fr_src.name} BACK={wheel_back_src.name}",
        flush=True,
    )

    # Sample palette image & classify BusBody faces cleanly into standardized emissive parts
    pal_img = bpy.data.images.get("Image_0") or get_base_color_image(body_obj.data.materials[0])
    px = _sample_palette_rgb(pal_img)
    uvl = body_obj.data.uv_layers.active

    # Scale-independent front/rear thresholds from normalized bbox
    front_y_thresh = mn.y + 0.45
    rear_y_thresh = mx.y - 0.35

    bm_src = bmesh.new()
    bm_src.from_mesh(body_obj.data)
    bm_src.faces.ensure_lookup_table()
    # Map polygon indices to color groups using original Blender mesh polygons (same order)
    groups: dict[str, list[int]] = {
        "Chassis_Headlights": [],
        "Chassis_Taillights": [],
        "Chassis_Reverse": [],
        "Chassis_Ind_L": [],
        "Chassis_Ind_R": [],
        "Chassis_Roofsign": [],
        "Chassis_Body": [],
    }
    for p in body_obj.data.polygons:
        c = p.center
        rgb = _poly_palette_rgb(p, uvl, px)
        if rgb == (0.93, 0.93, 0.93) and c.y < front_y_thresh and c.z < 1.80:
            groups["Chassis_Headlights"].append(p.index)
        elif rgb == (1.0, 0.0, 0.0) and c.y > rear_y_thresh:
            groups["Chassis_Taillights"].append(p.index)
        elif rgb == (1.0, 0.46, 0.0) and c.y > rear_y_thresh:
            if c.x > 0.0:
                groups["Chassis_Ind_L"].append(p.index)
            else:
                groups["Chassis_Ind_R"].append(p.index)
        elif rgb == (0.22, 0.22, 0.22) and c.y < front_y_thresh and c.z > 2.9:
            groups["Chassis_Roofsign"].append(p.index)
        elif rgb == (0.93, 0.93, 0.93) and c.y > rear_y_thresh and c.z < 1.35 and abs(c.x) > 0.95:
            groups["Chassis_Reverse"].append(p.index)
        else:
            groups["Chassis_Body"].append(p.index)

    orig_body_mat = body_obj.data.materials[0]
    created_parts: dict[str, bpy.types.Object] = {}
    for gname, f_indices in groups.items():
        if not f_indices:
            continue
        bm = bm_src.copy()
        bm.faces.ensure_lookup_table()
        keep = set(f_indices)
        del_f = [f for f in bm.faces if f.index not in keep]
        if del_f:
            bmesh.ops.delete(bm, geom=del_f, context="FACES")
        loose = [v for v in bm.verts if not v.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="VERTS")
        me = bpy.data.meshes.new(gname)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(orig_body_mat)
        obj = bpy.data.objects.new(gname, me)
        col.objects.link(obj)
        created_parts[gname] = obj
    bm_src.free()
    bpy.data.objects.remove(body_obj, do_unlink=True)

    # Ensure crisp body material with subtle glossy clearcoat & ZERO transmission
    if orig_body_mat and orig_body_mat.use_nodes:
        orig_body_mat.name = "mat_hk_bus_palette"
        bsdf = next((n for n in orig_body_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            bsdf.inputs["Roughness"].default_value = 0.36
            bsdf.inputs["Metallic"].default_value = 0.16
            if "Coat Weight" in bsdf.inputs:
                bsdf.inputs["Coat Weight"].default_value = 0.45
                bsdf.inputs["Coat Roughness"].default_value = 0.08
            if "Transmission Weight" in bsdf.inputs:
                bsdf.inputs["Transmission Weight"].default_value = 0.0

    # Join mirrors into Chassis_Body to save a primitive
    body_parts = [created_parts["Chassis_Body"]]
    if mirror_obj:
        set_single_material(mirror_obj, orig_body_mat)
        body_parts.append(mirror_obj)
    chassis_body = join_objects(body_parts, "Chassis_Body")
    set_single_material(chassis_body, orig_body_mat)

    # Standardized emissive materials
    chassis_head = created_parts.get("Chassis_Headlights")
    if chassis_head:
        set_single_material(chassis_head, make_standard_mat("mat_veh_headlight"))
    else:
        # Flush dual headlights fallback
        bm_h = bmesh.new()
        for hx in (-1.02, 1.02):
            m = Matrix.Translation((hx, mn.y + 0.06, 0.72)) @ Matrix.Diagonal((0.36, 0.04, 0.18, 1.0))
            bmesh.ops.create_cube(bm_h, size=1.0, matrix=m)
        me_h = bpy.data.meshes.new("Chassis_Headlights")
        bm_h.to_mesh(me_h); bm_h.free()
        chassis_head = bpy.data.objects.new("Chassis_Headlights", me_h)
        col.objects.link(chassis_head)
        set_single_material(chassis_head, make_standard_mat("mat_veh_headlight"))

    chassis_tail = created_parts.get("Chassis_Taillights")
    if chassis_tail:
        set_single_material(chassis_tail, make_standard_mat("mat_veh_taillight"))

    chassis_ind_l = created_parts.get("Chassis_Ind_L")
    if chassis_ind_l:
        set_single_material(chassis_ind_l, make_standard_mat("mat_veh_ind_l"))
    chassis_ind_r = created_parts.get("Chassis_Ind_R")
    if chassis_ind_r:
        set_single_material(chassis_ind_r, make_standard_mat("mat_veh_ind_r"))

    chassis_rev = created_parts.get("Chassis_Reverse")
    if chassis_rev:
        set_single_material(chassis_rev, make_standard_mat("mat_veh_reverse"))
    else:
        # Flush dual reverse lights on lower rear bumper corner
        bm_r = bmesh.new()
        for rx in (-1.08, 1.08):
            m = Matrix.Translation((rx, mx.y - 0.12, 1.24)) @ Matrix.Diagonal((0.20, 0.03, 0.09, 1.0))
            bmesh.ops.create_cube(bm_r, size=1.0, matrix=m)
        me_r = bpy.data.meshes.new("Chassis_Reverse")
        bm_r.to_mesh(me_r); bm_r.free()
        chassis_rev = bpy.data.objects.new("Chassis_Reverse", me_r)
        col.objects.link(chassis_rev)
        set_single_material(chassis_rev, make_standard_mat("mat_veh_reverse"))

    chassis_roofsign = created_parts.get("Chassis_Roofsign")
    if chassis_roofsign:
        set_single_material(
            chassis_roofsign,
            make_standard_mat(
                "mat_veh_roofsign",
                base_rgba=(0.98, 0.72, 0.18, 1.0),
                emit_rgb=(1.0, 0.68, 0.12),
                emit_str=2.1,
                rough=0.18,
            ),
        )

    # Split 6 hub-pivoted wheels: FL, FR, ML, MR, RL, RR!
    wb_mn, wb_mx = world_bbox([wheel_back_src])
    mid_y = (wb_mn.y + wb_mx.y) * 0.5
    rear_splits = split_mesh_by_predicate(
        wheel_back_src,
        {
            "Wheel_ML": lambda c: c.x > 0.0 and c.y < mid_y,
            "Wheel_MR": lambda c: c.x <= 0.0 and c.y < mid_y,
            "Wheel_RL": lambda c: c.x > 0.0 and c.y >= mid_y,
            "Wheel_RR": lambda c: c.x <= 0.0 and c.y >= mid_y,
        },
        col,
    )
    bpy.data.objects.remove(wheel_back_src, do_unlink=True)

    wheel_fl_src.name = "Wheel_FL"
    wheel_fr_src.name = "Wheel_FR"
    wheel_objs: dict[str, bpy.types.Object] = {
        "FL": wheel_fl_src,
        "FR": wheel_fr_src,
        "ML": rear_splits["Wheel_ML"],
        "MR": rear_splits["Wheel_MR"],
        "RL": rear_splits["Wheel_RL"],
        "RR": rear_splits["Wheel_RR"],
    }

    root = bpy.data.objects.new("HK_Bus_Root", None)
    root.empty_display_type = "PLAIN_AXES"
    col.objects.link(root)

    chassis_grp = bpy.data.objects.new("Chassis", None)
    chassis_grp.parent = root
    col.objects.link(chassis_grp)

    for co in (
        chassis_body, chassis_head, chassis_tail, chassis_rev,
        chassis_ind_l, chassis_ind_r, chassis_roofsign,
    ):
        if co:
            co.parent = chassis_grp

    wheel_pivots: dict[str, Vector] = {}
    wheel_radii: dict[str, float] = {}
    for k, w_obj in wheel_objs.items():
        set_single_material(w_obj, orig_body_mat)
        wmn, wmx = world_bbox([w_obj])
        piv = (wmn + wmx) * 0.5
        rad = (wmx.z - wmn.z) * 0.5
        wheel_pivots[k] = piv
        wheel_radii[k] = rad
        set_origin_to_world_point(w_obj, piv)
        if k in ("FL", "FR"):
            knuckle = bpy.data.objects.new(f"Knuckle_{k}", None)
            knuckle.location = piv
            knuckle.parent = root
            col.objects.link(knuckle)
            w_obj.parent = knuckle
            w_obj.location = Vector((0.0, 0.0, 0.0))
        else:
            w_obj.parent = root

    bpy.context.view_layer.update()
    max_err = _max_wheel_hub_error(wheel_objs)

    # Double-decker camera anchors (Blender Z-up, -Y fwd -> glTF +Z fwd)
    anchors_bl = {
        "Cam_Chase": (0.0, 14.0, 5.8),
        "Cam_Hood": (0.0, -5.2, 2.35),
        "Cam_Bumper": (0.0, -6.1, 1.1),
        "Cam_Orbit": (0.0, 0.0, 2.3),
    }
    _attach_camera_anchors(root, anchors_bl, col)

    all_meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    mn_f, mx_f = world_bbox(all_meshes)
    dims_f = mx_f - mn_f
    prim_count = count_primitives(all_meshes)
    tri_count = count_tris(all_meshes)
    print(
        f"[HK_BUS] Final: prims={prim_count} tris={tri_count} "
        f"dims={[round(dims_f[i], 4) for i in range(3)]} min_z={mn_f.z:.4f} max_hub_err={max_err:.5f}m",
        flush=True,
    )
    assert prim_count <= 14, f"HK Bus prim budget exceeded: {prim_count} > 14"

    # Build traffic LOD (<= 3 prims, < 1.0 MB)
    lod_path = os.path.join(PUBLIC_VEHICLES_LOD, "hk_bus_lod.glb")
    lod_info = build_traffic_lod([root], lod_path, max_tris=4500, max_tex_px=512, draco_level=6, image_format="JPEG")
    print(f"[HK_BUS] LOD: {lod_info}", flush=True)
    assert lod_info["sizeMB"] < 1.0, f"HK Bus LOD too large: {lod_info['sizeMB']} MB"
    assert lod_info["primCount"] <= 3, f"HK Bus LOD prims > 3: {lod_info['primCount']}"

    purge_orphans()
    strip_transmission_all()
    out_glb = os.path.join(PUBLIC_VEHICLES, "hk_bus.glb")
    bpy.ops.object.select_all(action="SELECT")
    size_mb = export_vehicle_glb(out_glb, draco_level=6, image_format="AUTO", use_selection=True)
    print(f"[HK_BUS] EXPORTED {out_glb} ({size_mb:.3f} MB)", flush=True)
    assert size_mb < 1.0, f"HK Bus GLB too large: {size_mb:.3f} MB >= 1.0 MB"

    meta_path = write_vehicle_meta(
        vehicle_id="hk_bus",
        name="HK Double-Decker (Enviro500)",
        short_name="HK Bus (E500)",
        category="Double-Decker Bus",
        milestone=2,
        glb_url="./assets/vehicles/hk_bus.glb",
        lod_url="./assets/vehicles/lod/hk_bus_lod.glb",
        size_mb=size_mb,
        lod_size_mb=lod_info["sizeMB"],
        prim_count=prim_count,
        lod_prim_count=lod_info["primCount"],
        tri_count=tri_count,
        lod_tri_count=lod_info["triCount"],
        dims_blender=dims_f,
        wheel_pivots_bl={k: wheel_objs[k].matrix_world.translation.copy() for k in ("FL", "FR", "ML", "MR", "RL", "RR")},
        wheel_radii=wheel_radii,
        anchors_bl=anchors_bl,
        max_wheel_hub_error_m=max_err,
        extra={"axleCount": 3, "hasMiddleAxle": True, "isDoubleDecker": True},
    )
    print(f"[HK_BUS] WROTE {meta_path}", flush=True)
    return {"id": "hk_bus", "sizeMB": size_mb, "prims": prim_count, "tris": tri_count, "lod": lod_info}


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    targets = set(a.lower() for a in args) if args else {"tesla_model3", "hk_bus"}
    results = []
    if "tesla_model3" in targets or "tesla" in targets:
        results.append(rig_tesla_model3())
    if "hk_bus" in targets or "bus" in targets:
        results.append(rig_hk_bus())
    print("LIGHT_VEHICLES_DONE:", results, flush=True)


if __name__ == "__main__":
    main()
