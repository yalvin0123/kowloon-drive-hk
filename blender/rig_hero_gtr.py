"""Rig & optimize 2013 Nissan GT-R Black Edition Ultimate Patrol .glb in Blender 5.3.1.

Locked Milestone 1/2 Vehicle Rigging Contract:
  - Forward axis: +Z forward in glTF Y-up (Blender -Y forward with export_yup=True;
    Blender +X -> glTF +X, Blender +Z -> glTF +Y, Blender -Y -> glTF +Z).
  - Driver-relative L/R (facing -Y in Blender, +Z in glTF):
    right = fwd x up = (-Y) x (+Z) = -X  ->  LEFT = +X, RIGHT = -X.
  - Real-world scale: 4.68 m length, tires grounded flush at Z = 0.0 (|min_z| < 0.04 m).
  - 4 separated hub-pivoted wheels (Wheel_FL, Wheel_FR, Wheel_RL, Wheel_RR)
    + steerable front knuckles (Knuckle_FL, Knuckle_FR).
  - Draw-call budget: <= 14 primitives total (13 exact!):
      * 4 wheels (shared 1024x1024 mat_gtr_wheel_atlas: tire + rim + rotor)
      * 1 Chassis_Livery (hero clearcoat body)
      * 1 Chassis_Trim (shared 1024x1024 mat_gtr_trim_atlas: chassis, calipers,
        cop_prop, plate, badges, carbon, internal, grille, swatches, mirror,
        glass_surr, mat_gtr_taillight_housing)
      * 1 Chassis_Windows (merged windows + light_glass)
      * 1 Chassis_Headlights (light)
      * 1 Chassis_Taillights (red_glass)
      * 2 Chassis_Indicators (mat_gtr_ind_l, mat_gtr_ind_r)
      * 2 Chassis_Lightbar (mat_gtr_lightbar_red, mat_gtr_lightbar_blue)
  - Camera anchor empties: Cam_Chase (+Y / -Z rear), Cam_Hood (-Y / +Z), Cam_Bumper (-Y / +Z), Cam_Orbit.
  - Embedded textures capped <= 2048px, Draco compressed <= 6.0 MB.
  - Exports to public/assets/vehicles/hero_gtr_patrol.glb AND copies to public/assets/global/hero_gtr_patrol.glb.
  - Emits public/assets/vehicles/vehicles_manifest.json documenting all 7 vehicles.
"""
import json
import math
import os
import shutil
import sys
import numpy as np
import bpy
import bmesh
from mathutils import Vector, Matrix

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import HERO_GTR_SOURCE, PUBLIC_GLOBAL, PUBLIC_ASSETS
from lib.projection import setup_metric_scene, blender_to_three
from lib.vehicle_rig_lib import (
    strip_transmission_all,
    make_standard_mat,
    export_vehicle_glb,
    write_vehicle_meta,
    count_tris,
)

PUBLIC_VEHICLES = os.path.join(PUBLIC_ASSETS, "vehicles")
os.makedirs(PUBLIC_VEHICLES, exist_ok=True)


def _get_base_color_image(mat: bpy.types.Material | None) -> bpy.types.Image | None:
    if not mat or not mat.use_nodes:
        return None
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return None
    inp = bsdf.inputs.get("Base Color")
    if inp and inp.is_linked:
        node = inp.links[0].from_node
        if node.type == "TEX_IMAGE" and node.image:
            return node.image
        # Walk one level back (e.g. Mix/Multiply)
        for ni in node.inputs:
            if ni.is_linked and ni.links[0].from_node.type == "TEX_IMAGE" and ni.links[0].from_node.image:
                return ni.links[0].from_node.image
    return None


def _sample_image_rgba(img: bpy.types.Image, out_w: int, out_h: int) -> np.ndarray:
    """Resamples a Blender image to (out_h, out_w, 4) float32 RGBA in [0, 1]."""
    iw, ih = img.size[0], img.size[1]
    if iw <= 0 or ih <= 0:
        return np.ones((out_h, out_w, 4), dtype=np.float32)
    buf = np.empty(iw * ih * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    src = buf.reshape((ih, iw, 4))
    if iw == out_w and ih == out_h:
        return src.copy()
    ys = np.clip((np.linspace(0, ih - 1, out_h)).astype(np.int32), 0, ih - 1)
    xs = np.clip((np.linspace(0, iw - 1, out_w)).astype(np.int32), 0, iw - 1)
    return src[np.ix_(ys, xs)].copy()


def _build_grid_atlas(
    name: str,
    size: int,
    grid_n: int,
    tiles: list[tuple[str, bpy.types.Image | None, tuple[float, float, float, float]]],
    rough: float = 0.42,
    metal: float = 0.25,
) -> tuple[bpy.types.Material, dict[str, tuple[float, float, float, float]]]:
    """Packs tiles into a grid_n x grid_n sRGB atlas image + Principled BSDF material.

    Each tile tuple is (key, optional_blender_image, fallback_rgba).
    Returns (material, {key: (u0, v0, u1, v1)}).
    """
    tile_px = size // grid_n
    canvas = np.zeros((size, size, 4), dtype=np.float32)
    canvas[:, :, 3] = 1.0
    uv_rects: dict[str, tuple[float, float, float, float]] = {}

    for idx, (key, img, rgba) in enumerate(tiles):
        if idx >= grid_n * grid_n:
            break
        col = idx % grid_n
        row = idx // grid_n
        x0 = col * tile_px
        y0 = row * tile_px
        if img is not None:
            patch = _sample_image_rgba(img, tile_px, tile_px)
        else:
            patch = np.empty((tile_px, tile_px, 4), dtype=np.float32)
            patch[:, :] = np.array(rgba, dtype=np.float32)
        canvas[y0:y0 + tile_px, x0:x0 + tile_px] = patch
        # Inset by 2 texels to eliminate bilinear bleed across adjacent tiles
        pad = 2.0 / size
        uv_rects[key] = (
            x0 / size + pad,
            y0 / size + pad,
            (x0 + tile_px) / size - pad,
            (y0 + tile_px) / size - pad,
        )

    atlas_img = bpy.data.images.new(name + "_img", width=size, height=size, alpha=False)
    # CRITICAL Blender 5.3.1 rule: set colorspace BEFORE pixels.foreach_set!
    atlas_img.colorspace_settings.name = "sRGB"
    atlas_img.pixels.foreach_set(canvas.ravel())
    atlas_img.pack()

    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = atlas_img
    tex.extension = "CLIP"
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat, uv_rects


def _remap_obj_uv_to_rect(
    obj: bpy.types.Object,
    rect: tuple[float, float, float, float],
    solid_center: bool = False,
    wrap_per_face: bool = True,
) -> None:
    """Remaps all UVs on obj into rect=(u0, v0, u1, v1)."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
    uvl = me.uv_layers.active
    u0, v0, u1, v1 = rect
    du = u1 - u0
    dv = v1 - v0

    if solid_center:
        cu = (u0 + u1) * 0.5
        cv = (v0 + v1) * 0.5
        for loop_uv in uvl.data:
            loop_uv.uv = (cu, cv)
        return

    for poly in me.polygons:
        lis = list(poly.loop_indices)
        if not lis:
            continue
        if wrap_per_face:
            avg_u = sum(uvl.data[li].uv.x for li in lis) / len(lis)
            avg_v = sum(uvl.data[li].uv.y for li in lis) / len(lis)
            su = math.floor(avg_u)
            sv = math.floor(avg_v)
        else:
            su = 0.0
            sv = 0.0
        for li in lis:
            u = max(0.0, min(1.0, uvl.data[li].uv.x - su))
            v = max(0.0, min(1.0, uvl.data[li].uv.y - sv))
            uvl.data[li].uv = (u0 + u * du, v0 + v * dv)


def _set_single_material(obj: bpy.types.Object, mat: bpy.types.Material) -> None:
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.material_index = 0


def _ensure_single_mat_emissive(
    mat_name: str,
    base_rgba=None,
    emit_rgb=None,
    emit_str: float = 0.0,
    rough=None,
    metal=None,
    alpha=None,
):
    mat = bpy.data.materials.get(mat_name)
    if mat is None:
        return None
    if not mat.use_nodes:
        mat.use_nodes = True
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return mat
    if base_rgba is not None and not bsdf.inputs["Base Color"].is_linked:
        bsdf.inputs["Base Color"].default_value = base_rgba
    if rough is not None and not bsdf.inputs["Roughness"].is_linked:
        bsdf.inputs["Roughness"].default_value = rough
    if metal is not None and not bsdf.inputs["Metallic"].is_linked:
        bsdf.inputs["Metallic"].default_value = metal
    if alpha is not None:
        bsdf.inputs["Alpha"].default_value = alpha
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND" if alpha < 0.99 else "OPAQUE"
    if emit_rgb is not None:
        bsdf.inputs["Emission Color"].default_value = (*emit_rgb, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emit_str
    return mat


def _clone_mat(
    src_mat,
    new_name: str,
    base_rgba=None,
    emit_rgb=None,
    emit_str: float = 0.0,
    rough: float = 0.16,
    metal: float | None = None,
):
    mat = src_mat.copy() if src_mat else bpy.data.materials.new(new_name)
    mat.name = new_name
    if not mat.use_nodes:
        mat.use_nodes = True
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf:
        if base_rgba is not None:
            for lnk in list(bsdf.inputs["Base Color"].links):
                mat.node_tree.links.remove(lnk)
            bsdf.inputs["Base Color"].default_value = base_rgba
        if emit_rgb is not None:
            for lnk in list(bsdf.inputs["Emission Color"].links):
                mat.node_tree.links.remove(lnk)
            bsdf.inputs["Emission Color"].default_value = (*emit_rgb, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emit_str
        bsdf.inputs["Roughness"].default_value = rough
        if metal is not None:
            bsdf.inputs["Metallic"].default_value = metal
    return mat


def _split_mesh_by_predicate(
    obj: bpy.types.Object,
    groups: dict[str, callable],
    collection,
) -> dict[str, bpy.types.Object]:
    """Splits a world-baked mesh object into separate objects by face-center predicate."""
    bm_src = bmesh.new()
    bm_src.from_mesh(obj.data)
    bm_src.faces.ensure_lookup_table()
    mat_slots = list(obj.data.materials)

    face_groups: dict[str, list[int]] = {k: [] for k in groups}
    for f in bm_src.faces:
        c = f.calc_center_median()
        for k, pred in groups.items():
            if pred(c):
                face_groups[k].append(f.index)
                break

    created: dict[str, bpy.types.Object] = {}
    for gname, f_indices in face_groups.items():
        if not f_indices:
            continue
        bm = bm_src.copy()
        bm.faces.ensure_lookup_table()
        keep = set(f_indices)
        del_faces = [f for f in bm.faces if f.index not in keep]
        if del_faces:
            bmesh.ops.delete(bm, geom=del_faces, context="FACES")
        loose = [v for v in bm.verts if not v.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="VERTS")
        me = bpy.data.meshes.new(gname)
        bm.to_mesh(me)
        bm.free()
        for m in mat_slots:
            me.materials.append(m)
        new_obj = bpy.data.objects.new(gname, me)
        collection.objects.link(new_obj)
        created[gname] = new_obj

    bm_src.free()
    return created


def _join_objects(objs: list[bpy.types.Object], name: str) -> bpy.types.Object:
    objs = [o for o in objs if o is not None and o.name in bpy.data.objects]
    if len(objs) == 1:
        objs[0].name = name
        return objs[0]
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        # Ensure active UV layer shares same name before joining
        if not o.data.uv_layers:
            o.data.uv_layers.new(name="UVMap")
        else:
            o.data.uv_layers[0].name = "UVMap"
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    return joined


def _set_origin_to_world_point(obj: bpy.types.Object, pivot: Vector) -> None:
    for v in obj.data.vertices:
        v.co -= pivot
    obj.data.update()
    obj.location = pivot


def _world_bbox(objs: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            wc = o.matrix_world @ Vector(c)
            for i in range(3):
                mn[i] = min(mn[i], wc[i])
                mx[i] = max(mx[i], wc[i])
    return mn, mx


def _r3(vec) -> list[float]:
    return [round(float(v), 4) for v in vec]


def _emit_manifest(
    size_mb: float,
    dims_blender: Vector,
    wheel_pivots_bl: dict[str, Vector],
    wheel_radii: dict[str, float],
    anchors_bl: dict[str, tuple[float, float, float]],
    prim_count: int,
) -> str:
    fl = wheel_pivots_bl["FL"]
    fr = wheel_pivots_bl["FR"]
    rl = wheel_pivots_bl["RL"]
    rr = wheel_pivots_bl["RR"]

    wheelbase = round(abs(rl.y - fl.y), 4)
    front_track = round(abs(fl.x - fr.x), 4)
    rear_track = round(abs(rl.x - rr.x), 4)
    avg_track = round((front_track + rear_track) * 0.5, 4)
    avg_radius = round(sum(wheel_radii.values()) / max(1, len(wheel_radii)), 4)

    wheel_hubs_gltf = {k: _r3(blender_to_three(p.x, p.y, p.z)) for k, p in wheel_pivots_bl.items()}
    anchors_gltf = {
        k.replace("Cam_", "").lower(): _r3(blender_to_three(v[0], v[1], v[2]))
        for k, v in anchors_bl.items()
    }

    manifest = {
        "schemaVersion": 1,
        "forwardAxis": "+Z",
        "coordinateSystem": "glTF Y-up (+X left, +Y up, +Z forward)",
        "runtimeMount": "Mount gltf.scene inside visualPivot with rotation.y = Math.PI for -Z physics forward",
        "vehicles": [
            {
                "id": "gtr_patrol",
                "name": "2013 Nissan GT-R R35 Patrol",
                "shortName": "GT-R R35 Patrol",
                "category": "Sports Patrol",
                "ready": True,
                "milestone": 1,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/hero_gtr_patrol.glb",
                "sizeMB": round(size_mb, 3),
                "primitiveCount": prim_count,
                "dimensionsM": {
                    "width": round(float(dims_blender.x), 4),
                    "length": round(float(dims_blender.y), 4),
                    "height": round(float(dims_blender.z), 4),
                },
                "wheelbaseM": wheelbase,
                "trackWidthM": avg_track,
                "frontTrackWidthM": front_track,
                "rearTrackWidthM": rear_track,
                "wheelRadiusM": avg_radius,
                "wheelRadiiM": {k: round(v, 4) for k, v in wheel_radii.items()},
                "wheelHubsGltf": wheel_hubs_gltf,
                "cameraAnchorsGltf": anchors_gltf,
            },
            {
                "id": "tesla_model3",
                "name": "Tesla Model 3 Long Range",
                "shortName": "Tesla Model 3",
                "category": "EV Sedan",
                "ready": False,
                "milestone": 2,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/tesla_model3.glb",
                "targetDimensionsM": {"width": 1.85, "length": 4.72, "height": 1.44},
                "targetWheelbaseM": 2.875,
                "targetTrackWidthM": 1.58,
                "targetWheelRadiusM": 0.34,
                "targetMaxSizeMB": 6.0,
            },
            {
                "id": "hk_taxi",
                "name": "HK Urban Red Taxi (Comfort)",
                "shortName": "HK Red Taxi",
                "category": "Taxi",
                "ready": False,
                "milestone": 2,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/hk_taxi.glb",
                "targetDimensionsM": {"width": 1.695, "length": 4.59, "height": 1.505},
                "targetWheelbaseM": 2.68,
                "targetTrackWidthM": 1.47,
                "targetWheelRadiusM": 0.315,
                "targetMaxSizeMB": 5.0,
            },
            {
                "id": "hk_bus",
                "name": "HK Double-Decker (Enviro500)",
                "shortName": "HK Bus (E500)",
                "category": "Double-Decker Bus",
                "ready": False,
                "milestone": 2,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/hk_bus.glb",
                "targetDimensionsM": {"width": 2.55, "length": 12.0, "height": 4.40},
                "targetWheelbaseM": 5.85,
                "targetTrackWidthM": 2.10,
                "targetWheelRadiusM": 0.51,
                "targetMaxSizeMB": 6.0,
            },
            {
                "id": "hk_bus_2",
                "name": "HK Double-Decker 2 (Volvo B8L)",
                "shortName": "HK Bus 2 (B8L)",
                "category": "Double-Decker Bus",
                "ready": False,
                "milestone": 2,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/hk_bus_2.glb",
                "targetDimensionsM": {"width": 2.55, "length": 12.0, "height": 4.42},
                "targetWheelbaseM": 5.90,
                "targetTrackWidthM": 2.12,
                "targetWheelRadiusM": 0.51,
                "targetMaxSizeMB": 6.0,
            },
            {
                "id": "toyota_fortuner",
                "name": "Toyota Fortuner 2.8 GD-6",
                "shortName": "Toyota Fortuner",
                "category": "SUV",
                "ready": False,
                "milestone": 2,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/toyota_fortuner.glb",
                "targetDimensionsM": {"width": 1.855, "length": 4.795, "height": 1.835},
                "targetWheelbaseM": 2.745,
                "targetTrackWidthM": 1.545,
                "targetWheelRadiusM": 0.39,
                "targetMaxSizeMB": 6.0,
            },
            {
                "id": "toyota_alphard",
                "name": "Toyota Alphard 3.5 V6",
                "shortName": "Toyota Alphard",
                "category": "Executive MPV",
                "ready": False,
                "milestone": 2,
                "forwardAxis": "+Z",
                "glbUrl": "./assets/vehicles/toyota_alphard.glb",
                "targetDimensionsM": {"width": 1.85, "length": 4.945, "height": 1.89},
                "targetWheelbaseM": 3.00,
                "targetTrackWidthM": 1.575,
                "targetWheelRadiusM": 0.355,
                "targetMaxSizeMB": 6.0,
            },
        ],
    }

    manifest_path = os.path.join(PUBLIC_VEHICLES, "vehicles_manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"[GTR] WROTE {manifest_path}", flush=True)
    return manifest_path


def main():
    if not os.path.exists(HERO_GTR_SOURCE):
        raise FileNotFoundError(f"Hero GT-R source GLB missing: {HERO_GTR_SOURCE}")

    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection

    print(f"[GTR] Importing {HERO_GTR_SOURCE}...", flush=True)
    bpy.ops.import_scene.gltf(filepath=HERO_GTR_SOURCE)
    bpy.context.view_layer.update()

    # 1. Bake world transforms onto every mesh so hierarchy scale (0.01) becomes explicit vertices
    meshes = [o for o in list(bpy.data.objects) if o.type == "MESH"]
    baked_meshes = []
    for o in meshes:
        world_m = o.matrix_world.copy()
        orig_name = o.name
        me = o.data.copy()
        me.transform(world_m)
        no = bpy.data.objects.new(orig_name + "_baked", me)
        no["_orig_name"] = orig_name
        col.objects.link(no)
        baked_meshes.append(no)

    for o in list(bpy.data.objects):
        if o not in baked_meshes:
            bpy.data.objects.remove(o, do_unlink=True)

    for o in baked_meshes:
        o.name = o.pop("_orig_name")

    # 2. Rescale to 4.68 m length, keep raw -Y forward (-> +Z forward in glTF Y-up)
    mn, mx = _world_bbox(baked_meshes)
    scale_factor = 4.68 / (mx.y - mn.y)
    center_xy = Vector(((mn.x + mx.x) * 0.5, (mn.y + mx.y) * 0.5, 0.0))
    mat_norm = Matrix.Scale(scale_factor, 4) @ Matrix.Translation(-center_xy)
    for o in baked_meshes:
        o.data.transform(mat_norm)
        o.data.update()

    mn2, mx2 = _world_bbox(baked_meshes)
    mat_lift = Matrix.Translation((0.0, 0.0, -mn2.z))
    for o in baked_meshes:
        o.data.transform(mat_lift)
        o.data.update()

    mn3, mx3 = _world_bbox(baked_meshes)
    dims_bl = mx3 - mn3
    print(f"[GTR] Normalized size (m, -Y fwd): {[round(dims_bl[i], 4) for i in range(3)]} min_z={mn3.z:.4f}", flush=True)

    # 3. Cap embedded images <= 2048px (downscale secondary 2K textures -> 1K)
    for img in bpy.data.images:
        w, h = img.size[0], img.size[1]
        if w > 2048 or h > 2048:
            img.scale(min(2048, w), min(2048, h))
            img.pack()
        elif max(w, h) == 2048:
            img.scale(max(1, w // 2), max(1, h // 2))
            img.pack()

    # Lookup helper by primary material name
    def _find_by_mat(mname: str) -> bpy.types.Object | None:
        return next(
            (o for o in baked_meshes if any(m and m.name == mname for m in o.data.materials)),
            None,
        )

    def _find_all_by_mat(mname: str) -> list[bpy.types.Object]:
        return [o for o in baked_meshes if any(m and m.name == mname for m in o.data.materials)]

    tire_obj = _find_by_mat("tire")
    rim_obj = _find_by_mat("material")
    disc_obj = _find_by_mat("breaks")
    caliper_obj = _find_by_mat("Caliper")
    coplight_obj = _find_by_mat("CopLight")
    light_obj = _find_by_mat("light")
    orange_objs = _find_all_by_mat("orange_glass")
    red_objs = _find_all_by_mat("red_glass")
    windows_obj = _find_by_mat("windows")
    light_glass_obj = _find_by_mat("light_glass")
    livery_obj = _find_by_mat("livery")

    # 4. Build 1024x1024 Wheel Atlas (tire, rim, rotor, caliper) -> 1 prim per wheel!
    wheel_atlas_mat, w_rects = _build_grid_atlas(
        "mat_gtr_wheel_atlas",
        size=1024,
        grid_n=2,
        tiles=[
            ("tire", _get_base_color_image(bpy.data.materials.get("tire")), (0.07, 0.07, 0.08, 1.0)),
            ("rim", _get_base_color_image(bpy.data.materials.get("material")), (0.38, 0.40, 0.44, 1.0)),
            ("disc", _get_base_color_image(bpy.data.materials.get("breaks")), (0.55, 0.56, 0.58, 1.0)),
            ("caliper", _get_base_color_image(bpy.data.materials.get("Caliper")), (0.72, 0.48, 0.12, 1.0)),
        ],
        rough=0.46,
        metal=0.45,
    )

    # Quadrant predicates in Blender Z-up (-Y fwd, +Z up -> LEFT = +X, RIGHT = -X)
    quad_preds = {
        "FL": lambda c: c.x > 0 and c.y < 0,
        "FR": lambda c: c.x <= 0 and c.y < 0,
        "RL": lambda c: c.x > 0 and c.y >= 0,
        "RR": lambda c: c.x <= 0 and c.y >= 0,
    }

    wheel_pivots: dict[str, Vector] = {}
    wheel_radii: dict[str, float] = {}
    wheel_parts: dict[str, list[bpy.types.Object]] = {k: [] for k in quad_preds}

    if tire_obj:
        t_splits = _split_mesh_by_predicate(tire_obj, {f"Tire_{k}": p for k, p in quad_preds.items()}, col)
        for k in quad_preds:
            to = t_splits.get(f"Tire_{k}")
            if to:
                tmn, tmx = _world_bbox([to])
                piv = (tmn + tmx) * 0.5
                rad = (tmx.z - tmn.z) * 0.5
                wheel_pivots[k] = piv
                wheel_radii[k] = rad
                _remap_obj_uv_to_rect(to, w_rects["tire"], wrap_per_face=True)
                _set_single_material(to, wheel_atlas_mat)
                wheel_parts[k].append(to)
                print(f"[GTR] Wheel_{k} hub={tuple(round(v, 4) for v in piv)} radius={round(rad, 4)}m", flush=True)
        bpy.data.objects.remove(tire_obj, do_unlink=True)
        baked_meshes.remove(tire_obj)

    for src, key, prefix in ((rim_obj, "rim", "Rim"), (disc_obj, "disc", "Disc")):
        if src:
            splits = _split_mesh_by_predicate(src, {f"{prefix}_{k}": p for k, p in quad_preds.items()}, col)
            for k in quad_preds:
                po = splits.get(f"{prefix}_{k}")
                if po:
                    _remap_obj_uv_to_rect(po, w_rects[key], wrap_per_face=True)
                    _set_single_material(po, wheel_atlas_mat)
                    wheel_parts[k].append(po)
            bpy.data.objects.remove(src, do_unlink=True)
            baked_meshes.remove(src)

    # 5. Split front headlight emitters (y < 0) vs rear reverse lenses (lower/inner) vs reflector housings
    rear_housing_obj = None
    reverse_obj = None
    headlight_obj = None
    if light_obj:
        l_splits = _split_mesh_by_predicate(
            light_obj,
            {"Headlights": lambda c: c.y < 0, "RearHousing": lambda c: c.y >= 0},
            col,
        )
        headlight_obj = l_splits.get("Headlights")
        raw_rear = l_splits.get("RearHousing")
        if raw_rear:
            # Split the small lower center reverse lamp cluster (if present) from outer reflector housing
            r_splits = _split_mesh_by_predicate(
                raw_rear,
                {
                    "Chassis_Reverse": lambda c: abs(c.x) < 0.25 and c.z < 0.72,
                    "RearHousing": lambda c: True,
                },
                col,
            )
            reverse_obj = r_splits.get("Chassis_Reverse")
            rear_housing_obj = r_splits.get("RearHousing")
            bpy.data.objects.remove(raw_rear, do_unlink=True)
        bpy.data.objects.remove(light_obj, do_unlink=True)
        baked_meshes.remove(light_obj)

    # 6. Build 1024x1024 Static Trim Atlas -> merges 12 static chassis meshes into 1 single draw call!
    trim_tiles = [
        ("chassis",   None, (0.055, 0.06, 0.072, 1.0)),
        ("swatches",  None, (0.38, 0.025, 0.035, 1.0)),   # deep crimson grille/bumper lip
        ("internal",  None, (0.07, 0.075, 0.09, 1.0)),    # matte charcoal wheel wells / interior
        ("rear_h",    None, (0.14, 0.15, 0.18, 1.0)),     # dark chrome taillight reflector housing
        ("carbon",    None, (0.05, 0.055, 0.065, 1.0)),   # carbon rear wing / diffuser
        ("cop_prop",  _get_base_color_image(bpy.data.materials.get("cop_prop")), (0.06, 0.065, 0.08, 1.0)),
        ("glass_surr",None, (0.035, 0.04, 0.045, 1.0)),
        ("mirror",    None, (0.06, 0.065, 0.075, 1.0)),
        ("grille",    None, (0.08, 0.085, 0.095, 1.0)),
        ("plate",     _get_base_color_image(bpy.data.materials.get("plate")), (0.85, 0.85, 0.86, 1.0)),
        ("badges",    None, (0.76, 0.78, 0.82, 1.0)),
        ("caliper",   _get_base_color_image(bpy.data.materials.get("Caliper")), (0.72, 0.48, 0.12, 1.0)),
    ]
    trim_atlas_mat, t_rects = _build_grid_atlas(
        "mat_gtr_trim_atlas",
        size=1024,
        grid_n=4,
        tiles=trim_tiles,
        rough=0.38,
        metal=0.36,
    )

    trim_spec = [
        ("chassis",  "chassis",  True),
        ("swatches", "swatches", True),
        ("internal", "internal", True),
        ("carbon",   "carbon",   True),
        ("cop_prop", "cop_prop", False),
        ("glass_surr", "glass_surr", True),
        ("mirror",   "mirror",   True),
        ("grille",   "grille",   True),
        ("plate",    "plate",    False),
        ("Badges",   "badges",   True),
        ("Caliper",  "caliper",  False),
    ]
    trim_objs: list[bpy.types.Object] = []
    for mname, tkey, is_solid in trim_spec:
        obj = _find_by_mat(mname)
        if obj:
            _remap_obj_uv_to_rect(obj, t_rects[tkey], solid_center=is_solid, wrap_per_face=True)
            _set_single_material(obj, trim_atlas_mat)
            trim_objs.append(obj)
            baked_meshes.remove(obj)

    if rear_housing_obj:
        _remap_obj_uv_to_rect(rear_housing_obj, t_rects["rear_h"], solid_center=True)
        _set_single_material(rear_housing_obj, trim_atlas_mat)
        trim_objs.append(rear_housing_obj)

    chassis_trim_obj = _join_objects(trim_objs, "Chassis_Trim")

    # 7. Merge glass (windows + light_glass), taillights (red_glass), L/R indicators, and split R/B patrol bar
    glass_objs = [o for o in (windows_obj, light_glass_obj) if o]
    win_mat = _ensure_single_mat_emissive("windows", base_rgba=(0.06, 0.09, 0.12, 0.48), rough=0.06, metal=0.1, alpha=0.48)
    for o in glass_objs:
        _set_single_material(o, win_mat)
        baked_meshes.remove(o)
    chassis_windows_obj = _join_objects(glass_objs, "Chassis_Windows")

    _ensure_single_mat_emissive("light", emit_rgb=(1.0, 0.97, 0.88), emit_str=2.2)
    headlight_obj.name = "Chassis_Headlights"

    # Standardized non-transmissive reverse lamp material (driven at runtime in reverse gear)
    mat_reverse = make_standard_mat("mat_veh_reverse")
    if reverse_obj:
        _set_single_material(reverse_obj, mat_reverse)
    else:
        # Create minimal flush dual reverse lenses inside rear bumper fascia if source lacked separate cluster
        bm_rev = bmesh.new()
        for rx in (-0.28, 0.28):
            mat_t = Matrix.Translation((rx, 2.31, 0.56)) @ Matrix.Diagonal((0.12, 0.015, 0.045, 1.0))
            bmesh.ops.create_cube(bm_rev, size=1.0, matrix=mat_t)
        me_rev = bpy.data.meshes.new("Chassis_Reverse")
        bm_rev.to_mesh(me_rev)
        bm_rev.free()
        me_rev.materials.append(mat_reverse)
        reverse_obj = bpy.data.objects.new("Chassis_Reverse", me_rev)
        col.objects.link(reverse_obj)

    red_mat = _ensure_single_mat_emissive(
        "red_glass",
        base_rgba=(0.75, 0.04, 0.04, 0.92),
        emit_rgb=(1.0, 0.05, 0.04),
        emit_str=0.8,
        rough=0.12,
    )
    for o in red_objs:
        _set_single_material(o, red_mat)
        baked_meshes.remove(o)
    chassis_taillights_obj = _join_objects(red_objs, "Chassis_Taillights")

    # Split orange side-markers into 2 single-material meshes: Chassis_Ind_L (+X) and Chassis_Ind_R (-X)
    ind_l_parts, ind_r_parts = [], []
    src_orange = orange_objs[0].data.materials[0] if orange_objs and orange_objs[0].data.materials else None
    mat_ind_l = _clone_mat(src_orange, "mat_gtr_ind_l", (0.85, 0.38, 0.03, 0.95), (1.0, 0.52, 0.04), 0.0, rough=0.14)
    mat_ind_r = _clone_mat(src_orange, "mat_gtr_ind_r", (0.85, 0.38, 0.03, 0.95), (1.0, 0.52, 0.04), 0.0, rough=0.14)
    for o in orange_objs:
        sp = _split_mesh_by_predicate(o, {"L": lambda c: c.x > 0, "R": lambda c: c.x <= 0}, col)
        if "L" in sp:
            _set_single_material(sp["L"], mat_ind_l)
            ind_l_parts.append(sp["L"])
        if "R" in sp:
            _set_single_material(sp["R"], mat_ind_r)
            ind_r_parts.append(sp["R"])
        bpy.data.objects.remove(o, do_unlink=True)
        baked_meshes.remove(o)
    chassis_ind_l = _join_objects(ind_l_parts, "Chassis_Ind_L")
    chassis_ind_r = _join_objects(ind_r_parts, "Chassis_Ind_R")

    # Split patrol lightbar into 2 single-material meshes: L-Red (+X) and R-Blue (-X)
    orig_cop = coplight_obj.data.materials[0] if coplight_obj and coplight_obj.data.materials else None
    mat_red = _clone_mat(orig_cop, "mat_gtr_lightbar_red", (0.95, 0.08, 0.08, 1.0), (1.0, 0.08, 0.06), 3.0)
    mat_blue = _clone_mat(orig_cop, "mat_gtr_lightbar_blue", (0.08, 0.25, 0.98, 1.0), (0.06, 0.30, 1.0), 3.0)
    bar_splits = _split_mesh_by_predicate(
        coplight_obj,
        {"Chassis_Lightbar_Red": lambda c: c.x > 0, "Chassis_Lightbar_Blue": lambda c: c.x <= 0},
        col,
    )
    bar_red = bar_splits["Chassis_Lightbar_Red"]
    bar_blue = bar_splits["Chassis_Lightbar_Blue"]
    _set_single_material(bar_red, mat_red)
    _set_single_material(bar_blue, mat_blue)
    bpy.data.objects.remove(coplight_obj, do_unlink=True)
    baked_meshes.remove(coplight_obj)

    # Clearcoat hero livery
    livery_obj.name = "Chassis_Livery"
    baked_meshes.remove(livery_obj)
    livery_mat = bpy.data.materials.get("livery")
    if livery_mat and livery_mat.use_nodes:
        bsdf = next((n for n in livery_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf and "Coat Weight" in bsdf.inputs:
            bsdf.inputs["Coat Weight"].default_value = 0.85
            bsdf.inputs["Coat Roughness"].default_value = 0.06

    # Clean up any leftover unused meshes
    for leftover in list(baked_meshes):
        bpy.data.objects.remove(leftover, do_unlink=True)

    # 8. Build clean scene hierarchy under Hero_GTR_Root
    root = bpy.data.objects.new("Hero_GTR_Root", None)
    root.empty_display_type = "PLAIN_AXES"
    col.objects.link(root)

    chassis_group = bpy.data.objects.new("Chassis", None)
    chassis_group.parent = root
    col.objects.link(chassis_group)

    chassis_children = [
        livery_obj,
        chassis_trim_obj,
        chassis_windows_obj,
        headlight_obj,
        chassis_taillights_obj,
        reverse_obj,
        chassis_ind_l,
        chassis_ind_r,
        bar_red,
        bar_blue,
    ]
    for co in chassis_children:
        co.parent = chassis_group

    for k in ("FL", "FR", "RL", "RR"):
        piv = wheel_pivots.get(k, Vector((0, 0, 0.355)))
        w_obj = _join_objects(wheel_parts[k], f"Wheel_{k}")
        _set_origin_to_world_point(w_obj, piv)
        if k in ("FL", "FR"):
            knuckle = bpy.data.objects.new(f"Knuckle_{k}", None)
            knuckle.location = piv
            knuckle.parent = root
            col.objects.link(knuckle)
            w_obj.parent = knuckle
            w_obj.location = Vector((0.0, 0.0, 0.0))
        else:
            w_obj.parent = root

    # 9. Camera anchor empties (in Blender Z-up; -Y is forward -> +Z in glTF Y-up)
    anchors = {
        "Cam_Chase":  (0.0,  5.65, 1.85),
        "Cam_Hood":   (0.0, -0.65, 1.28),
        "Cam_Bumper": (0.0, -2.38, 0.78),
        "Cam_Orbit":  (0.0,  0.00, 0.92),
    }
    for aname, loc in anchors.items():
        emp = bpy.data.objects.new(aname, None)
        emp.location = loc
        emp.empty_display_type = "SPHERE"
        emp.empty_display_size = 0.12
        emp.parent = root
        col.objects.link(emp)

    # Count total exported primitives (must be <= 14!)
    prim_count = sum(
        max(1, len(o.data.materials)) for o in bpy.data.objects if o.type == "MESH"
    )
    print(f"[GTR] Total merged primitives: {prim_count} (budget <= 14)", flush=True)
    assert prim_count <= 14, f"Primitive budget exceeded: {prim_count} > 14"

    # Purge unused orphan data (old wheel/trim images) so exported GLB stays tiny
    for block in (bpy.data.materials, bpy.data.images, bpy.data.meshes):
        for item in list(block):
            if item.users == 0:
                block.remove(item)

    # Strip transmission natively on ALL materials before export (ZERO KHR_materials_transmission!)
    stripped_cnt = strip_transmission_all()
    print(f"[GTR] Stripped transmission from {stripped_cnt} materials", flush=True)

    # 10. Export Draco GLB to public/assets/vehicles/ and copy to public/assets/global/
    out_vehicles_glb = os.path.join(PUBLIC_VEHICLES, "hero_gtr_patrol.glb")
    out_global_glb = os.path.join(PUBLIC_GLOBAL, "hero_gtr_patrol.glb")
    bpy.ops.object.select_all(action="SELECT")
    size_mb = export_vehicle_glb(out_vehicles_glb, draco_level=6, image_format="AUTO", use_selection=True)
    shutil.copy2(out_vehicles_glb, out_global_glb)
    tri_count = count_tris([o for o in bpy.data.objects if o.type == "MESH"])
    print(f"[GTR] EXPORTED {out_vehicles_glb} ({size_mb:.2f} MB, {prim_count} prims, {tri_count} tris) & copied to {out_global_glb}", flush=True)

    meta_path = write_vehicle_meta(
        vehicle_id="gtr_patrol",
        name="2013 Nissan GT-R R35 Patrol",
        short_name="GT-R R35 Patrol",
        category="Sports Patrol",
        milestone=1,
        glb_url="./assets/vehicles/hero_gtr_patrol.glb",
        size_mb=size_mb,
        prim_count=prim_count,
        dims_blender=dims_bl,
        wheel_pivots_bl=wheel_pivots,
        wheel_radii=wheel_radii,
        anchors_bl=anchors,
        tri_count=tri_count,
    )
    print(f"[GTR] WROTE {meta_path}", flush=True)


if __name__ == "__main__":
    main()
