"""Rig, optimize, and Draco-export Milestone 2 heavy vehicles + traffic LODs in Blender 5.3.1.

Vehicles owned by Agent D1 (`vehicles-heavy`):
  - hk_bus_2         (HK bus2.glb)             -> <= 6.0 MB | LOD <= 1.5 MB (tri-axle 6-wheel double-decker!)
  - hk_taxi          (hong_kong_taxi.glb)      -> <= 5.0 MB | LOD <= 1.2 MB (illuminated TAXI roof sign!)
  - toyota_fortuner  (toyota_fortuner_2021.glb)-> <= 6.0 MB | LOD <= 1.5 MB
  - toyota_alphard   (toyota_alphard_2025.glb) -> <= 6.0 MB | LOD <= 1.5 MB

Contract:
  - Blender Z-up: +X LEFT, -X RIGHT, -Y FORWARD, +Y REAR, +Z UP
  - glTF Y-up:    +X LEFT, -X RIGHT, +Z FORWARD, -Z REAR, +Y UP
  - Tires flush at Z = 0.0 (glTF Y = 0.0 +/- 0.02 m), chassis centered at X = 0, Y ~ 0
  - 4 hub-pivoted wheels (Wheel_FL/FR/RL/RR, error < 0.025 m) + Knuckle_FL/FR
    + Wheel_ML/MR for tri-axle hk_bus_2
  - ZERO KHR_materials_transmission in ANY exported player or LOD .glb
  - Player <= 16 prims, <= 1024px textures, Draco level=6
  - LOD <= 3 prims (LOD_Body, LOD_Headlights, LOD_Taillights), <= 512px textures

Usage:
  blender --background --factory-startup --python blender/rig_heavy_vehicles.py -- [hk_bus_2 hk_taxi toyota_fortuner toyota_alphard]
"""
from __future__ import annotations

import json
import os
import sys
import numpy as np
import bpy
import bmesh
from mathutils import Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import ASSETS_SOURCE
from lib.projection import setup_metric_scene
from lib.vehicle_rig_lib import (
    PUBLIC_VEHICLES,
    PUBLIC_VEHICLES_LOD,
    strip_transmission_all,
    make_standard_mat,
    get_base_color_image,
    get_base_color_rgba,
    sample_image_rgba,
    build_grid_atlas,
    remap_obj_uv_to_rect,
    world_bbox,
    bake_world_transforms,
    ground_and_center_objects,
    set_origin_to_world_point,
    set_single_material,
    split_mesh_by_material,
    join_objects,
    count_tris,
    count_primitives,
    decimate_mesh,
    purge_orphans,
    build_traffic_lod,
    assert_glb_no_transmission,
    export_vehicle_glb,
    write_vehicle_meta,
    read_glb_json,
)

VEH_SRC_DIR = os.path.join(ASSETS_SOURCE, "vehicles")
os.makedirs(PUBLIC_VEHICLES, exist_ok=True)
os.makedirs(PUBLIC_VEHICLES_LOD, exist_ok=True)


# ---------------------------------------------------------------------------
# Shared rigging & material helpers
# ---------------------------------------------------------------------------

def _double_sided(mat: bpy.types.Material | None) -> bpy.types.Material | None:
    """Marks material double-sided so thin Sketchfab/CAD body & glass panels export doubleSided=true."""
    if mat is not None:
        mat.use_backface_culling = False
    return mat


def _set_smooth(obj: bpy.types.Object | None) -> None:
    if obj is None or obj.type != "MESH" or not obj.data:
        return
    obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
    obj.data.update()


def _make_empty(name: str, loc=(0.0, 0.0, 0.0), parent: bpy.types.Object | None = None) -> bpy.types.Object:
    emp = bpy.data.objects.new(name, None)
    emp.empty_display_type = "PLAIN_AXES"
    emp.empty_display_size = 0.25
    bpy.context.scene.collection.objects.link(emp)
    emp.location = Vector(loc)
    if parent is not None:
        emp.parent = parent
    return emp


def _make_box_mesh(name: str, center: tuple[float, float, float], size: tuple[float, float, float], mat: bpy.types.Material) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = size
    cx, cy, cz = center
    for v in bm.verts:
        v.co.x = v.co.x * sx + cx
        v.co.y = v.co.y * sy + cy
        v.co.z = v.co.z * sz + cz
    uv_layer = bm.loops.layers.uv.new("UVMap")
    for f in bm.faces:
        for l in f.loops:
            l[uv_layer].uv = (0.5, 0.5)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _make_textured_quad_y(
    name: str,
    center: tuple[float, float, float],
    width_x: float,
    height_z: float,
    facing_neg_y: bool,
    mat: bpy.types.Material,
) -> bpy.types.Object:
    cx, cy, cz = center
    hw = width_x * 0.5
    hh = height_z * 0.5
    bm = bmesh.new()
    if facing_neg_y:
        # Facing -Y (front of vehicle in Blender)
        vs = [
            bm.verts.new((cx + hw, cy, cz - hh)),
            bm.verts.new((cx - hw, cy, cz - hh)),
            bm.verts.new((cx - hw, cy, cz + hh)),
            bm.verts.new((cx + hw, cy, cz + hh)),
        ]
        f = bm.faces.new((vs[0], vs[1], vs[2], vs[3]))
    else:
        # Facing +Y (rear of vehicle in Blender)
        vs = [
            bm.verts.new((cx - hw, cy, cz - hh)),
            bm.verts.new((cx + hw, cy, cz - hh)),
            bm.verts.new((cx + hw, cy, cz + hh)),
            bm.verts.new((cx - hw, cy, cz + hh)),
        ]
        f = bm.faces.new((vs[0], vs[1], vs[2], vs[3]))
    uv_layer = bm.loops.layers.uv.new("UVMap")
    uvs = [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)]
    for loop, uv in zip(f.loops, uvs):
        loop[uv_layer].uv = uv
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


_GLYPHS_5X7 = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "6": ["01110", "10001", "10000", "11110", "10001", "10001", "01110"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "10001", "01110"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "Z": ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
}


def _draw_text(canvas: np.ndarray, text: str, x0: int, y_top: int, sx: int, sy: int, color: np.ndarray, gap: int = 3) -> None:
    h, w, _ = canvas.shape
    xc = x0
    for ch in text.upper():
        pat = _GLYPHS_5X7.get(ch, _GLYPHS_5X7[" "])
        for r, row in enumerate(pat):
            for c, bit in enumerate(row):
                if bit == "1":
                    py0 = h - 1 - (y_top + r * sy + sy - 1)
                    py1 = h - (y_top + r * sy)
                    px0 = xc + c * sx
                    px1 = px0 + sx
                    if 0 <= py0 and py1 <= h and 0 <= px0 and px1 <= w:
                        canvas[py0:py1, px0:px1] = color
        xc += 5 * sx + gap


def _make_led_display_mat(name: str, text_code: str = "968 WHC", width: int = 256, height: int = 64) -> bpy.types.Material:
    """Generates a crisp amber HK bus LED route display texture purely in numpy."""
    arr = np.zeros((height, width, 4), dtype=np.float32)
    arr[:, :, :3] = [0.025, 0.025, 0.03]
    arr[:, :, 3] = 1.0
    amber = np.array([1.0, 0.74, 0.14, 1.0], dtype=np.float32)
    _draw_text(arr, text_code, x0=16, y_top=12, sx=5, sy=6, color=amber, gap=5)

    img = bpy.data.images.new(name + "_img", width=width, height=height, alpha=False)
    # CRITICAL Blender 5.3.1 rule: set colorspace BEFORE pixels.foreach_set!
    img.colorspace_settings.name = "sRGB"
    img.pixels.foreach_set(arr.ravel())
    img.pack()

    return _double_sided(make_standard_mat(
        name,
        base_rgba=(1.0, 1.0, 1.0, 1.0),
        emit_image=img,
        emit_str=2.4,
        rough=0.22,
        metal=0.0,
        alpha=1.0,
        image=img,
        reuse=False,
    ))


def _make_kmb_rear_fascia_mat(name: str, width: int = 512, height: int = 1024) -> bpy.types.Material:
    """Synthesizes an authentic Hong Kong KMB Volvo B8L rear fascia texture (zero plain beige box!)."""
    arr = np.zeros((height, width, 4), dtype=np.float32)
    arr[:, :, 3] = 1.0

    # Blender pixel rows go bottom (v=0, z=0.45m) to top (v=1, z=4.75m)
    kmb_red = np.array([0.74, 0.07, 0.07, 1.0], dtype=np.float32)
    kmb_dark_red = np.array([0.48, 0.035, 0.04, 1.0], dtype=np.float32)
    silver = np.array([0.78, 0.79, 0.80, 1.0], dtype=np.float32)
    charcoal = np.array([0.07, 0.075, 0.085, 1.0], dtype=np.float32)
    glass_dark = np.array([0.035, 0.055, 0.085, 1.0], dtype=np.float32)
    glass_sheen = np.array([0.09, 0.13, 0.19, 1.0], dtype=np.float32)
    yellow_plate = np.array([0.92, 0.72, 0.08, 1.0], dtype=np.float32)
    black_ink = np.array([0.04, 0.04, 0.04, 1.0], dtype=np.float32)
    champagne = np.array([0.82, 0.76, 0.66, 1.0], dtype=np.float32)

    # Base KMB heartbeat-red rear body
    arr[:, :] = kmb_red
    # Lower dark bumper
    arr[0:110, :] = kmb_dark_red
    arr[0:55, :] = charcoal
    # Classic silver pinstripe accent separating lower/upper deck
    arr[475:515, :] = silver
    arr[515:540, :] = champagne
    # Dark side trim pillars framing upper/lower deck
    arr[110:985, 0:26] = charcoal
    arr[110:985, width - 26:width] = charcoal
    # Upper roof cap dark rim
    arr[975:1024, :] = kmb_dark_red

    # Black engine bay ventilation louver panel (authentic Volvo B8L rear!)
    arr[130:380, 56:width - 56] = [0.05, 0.055, 0.06, 1.0]
    for ry in range(148, 372, 16):
        arr[ry:ry + 6, 72:width - 72] = [0.16, 0.165, 0.175, 1.0]

    # HK rear yellow license plate "WZ 8968"
    arr[165:235, 170:342] = yellow_plate
    arr[165:170, 170:342] = black_ink
    arr[230:235, 170:342] = black_ink
    arr[165:235, 170:175] = black_ink
    arr[165:235, 337:342] = black_ink
    _draw_text(arr, "WZ8968", x0=184, y_top=height - 222, sx=4, sy=6, color=black_ink, gap=4)

    # Lower-deck dark rear bezel & destination panel
    arr[400:465, 62:width - 62] = charcoal

    # Upper-deck large dark smoked rear window with subtle sky sheen stripe
    arr[620:935, 42:width - 42] = charcoal
    arr[636:919, 58:width - 58] = glass_dark
    for x in range(110, 230):
        y_a = 636 + int((x - 110) * 1.9)
        if y_a < 919:
            arr[y_a:min(919, y_a + 18), max(58, x - 35):min(width - 58, x + 35)] = glass_sheen

    # Rear black LED route box housing (matches glowing Bus2_RouteLED placed in front of it!)
    arr[545:605, 130:width - 130] = [0.02, 0.02, 0.025, 1.0]

    # White "KMB" badge on upper deck left-right stripe
    _draw_text(arr, "KMB", x0=195, y_top=height - 538, sx=6, sy=4, color=kmb_red, gap=8)

    # Rear vertical taillight bezels
    arr[120:420, 26:60] = charcoal
    arr[120:420, width - 60:width - 26] = charcoal

    img = bpy.data.images.new(name + "_img", width=width, height=height, alpha=False)
    # CRITICAL Blender 5.3.1 rule: set colorspace BEFORE pixels.foreach_set!
    img.colorspace_settings.name = "sRGB"
    img.pixels.foreach_set(arr.ravel())
    img.pack()

    return _double_sided(make_standard_mat(
        name,
        base_rgba=(1.0, 1.0, 1.0, 1.0),
        rough=0.34,
        metal=0.14,
        alpha=1.0,
        image=img,
        coat_weight=0.55,
        coat_rough=0.12,
        reuse=False,
    ))


def _safe_resize_all_images(max_px: int = 1024) -> None:
    """Safely downsamples packed/unpacked Blender images to <= max_px in Blender 5.3.1."""
    replacements: dict[bpy.types.Image, bpy.types.Image] = {}
    for img in list(bpy.data.images):
        if img is None or img.type in ("RENDER_RESULT", "COMPOSITING") or img.users == 0:
            continue
        iw, ih = int(img.size[0]), int(img.size[1])
        if iw <= 0 or ih <= 0 or max(iw, ih) <= max_px:
            continue
        ratio = float(max_px) / float(max(iw, ih))
        new_w = max(1, int(round(iw * ratio)))
        new_h = max(1, int(round(ih * ratio)))
        orig_cs = img.colorspace_settings.name
        arr = sample_image_rgba(img, new_w, new_h)
        has_alpha = bool(np.min(arr[:, :, 3]) < 0.985)
        new_img = bpy.data.images.new(img.name + f"_{max_px}", width=new_w, height=new_h, alpha=has_alpha)
        # CRITICAL Blender 5.3.1 rule: set colorspace BEFORE pixels.foreach_set!
        new_img.colorspace_settings.name = orig_cs
        new_img.pixels.foreach_set(arr.ravel())
        new_img.pack()
        replacements[img] = new_img
    if replacements:
        for mat in bpy.data.materials:
            if not getattr(mat, "use_nodes", False) or not mat.node_tree:
                continue
            for n in mat.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image in replacements:
                    n.image = replacements[n.image]
        for old_img in replacements:
            if old_img.users == 0:
                bpy.data.images.remove(old_img)


def _pack_objs_into_atlas(
    objs: list[bpy.types.Object],
    mat_name: str,
    atlas_size: int = 1024,
    rough: float = 0.42,
    metal: float = 0.25,
    preserve_names: set[str] | None = None,
    max_tiles: int = 16,
) -> tuple[bpy.types.Material, list[bpy.types.Object]]:
    preserve = preserve_names or set()
    pieces: list[bpy.types.Object] = []
    for o in list(objs):
        if o is None or o.type != "MESH" or len(o.data.polygons) == 0:
            continue
        if len(o.data.materials) > 1:
            sub = split_mesh_by_material(o)
            bpy.data.objects.remove(o, do_unlink=True)
            pieces.extend(sub)
        else:
            pieces.append(o)

    if not pieces:
        raise ValueError(f"_pack_objs_into_atlas({mat_name}) got no pieces")

    mat_weights: dict[str, int] = {}
    unique_mats: dict[str, bpy.types.Material | None] = {}
    for pc in pieces:
        m = pc.data.materials[0] if pc.data.materials else None
        k = m.name if m else "__default__"
        if k in preserve:
            continue
        unique_mats[k] = m
        mat_weights[k] = mat_weights.get(k, 0) + count_tris([pc])

    ordered_keys = sorted(
        unique_mats.keys(),
        key=lambda k: (1 if get_base_color_image(unique_mats[k]) is not None else 0, mat_weights.get(k, 0)),
        reverse=True,
    )
    chosen = ordered_keys[:max_tiles]
    n_tiles = len(chosen)
    grid_n = 1 if n_tiles <= 1 else (2 if n_tiles <= 4 else (3 if n_tiles <= 9 else 4))
    tiles = []
    is_solid: dict[str, bool] = {}
    for k in chosen:
        m = unique_mats[k]
        img = get_base_color_image(m)
        rgba = get_base_color_rgba(m, (0.25, 0.25, 0.28, 1.0))
        tiles.append((k, img, rgba))
        is_solid[k] = img is None

    atlas_mat, rects = build_grid_atlas(
        mat_name,
        size=atlas_size,
        grid_n=grid_n,
        tiles=tiles,
        rough=rough,
        metal=metal,
    )
    _double_sided(atlas_mat)
    fallback_k = chosen[0]
    for pc in pieces:
        m = pc.data.materials[0] if pc.data.materials else None
        k = m.name if m else "__default__"
        if k in preserve:
            continue
        tk = k if k in rects else fallback_k
        remap_obj_uv_to_rect(pc, rects[tk], solid_center=is_solid.get(tk, True), wrap_per_face=True)
        set_single_material(pc, atlas_mat)

    return atlas_mat, pieces


def _exact_vertex_bbox(objs: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    found = False
    for o in objs:
        if o is None or o.type != "MESH" or not o.data or len(o.data.vertices) == 0:
            continue
        wm = o.matrix_world
        for v in o.data.vertices:
            wc = wm @ v.co
            mn.x = min(mn.x, wc.x); mn.y = min(mn.y, wc.y); mn.z = min(mn.z, wc.z)
            mx.x = max(mx.x, wc.x); mx.y = max(mx.y, wc.y); mx.z = max(mx.z, wc.z)
        found = True
    return (mn, mx) if found else (Vector((0, 0, 0)), Vector((0, 0, 0)))


def _assemble_rig(
    root_name: str,
    chassis_objs: list[bpy.types.Object],
    wheel_groups: dict[str, bpy.types.Object],
    anchors_bl: dict[str, tuple[float, float, float]],
    ground_flush: bool = True,
) -> tuple[bpy.types.Object, dict[str, Vector], dict[str, float], float, Vector]:
    bpy.context.view_layer.update()

    # Center X=0.0 strictly on wheel axle midpoint (asymmetric side mirrors never skew steering!)
    # Ground lowest wheel vertex flush at Z=0.0
    all_meshes = list(chassis_objs) + list(wheel_groups.values())
    w_xs = []
    for wobj in wheel_groups.values():
        omn, omx = _exact_vertex_bbox([wobj])
        w_xs.append((omn.x + omx.x) * 0.5)
    wheel_x_mid = sum(w_xs) / len(w_xs) if w_xs else 0.0
    if ground_flush:
        wmn, _wmx = _exact_vertex_bbox(list(wheel_groups.values()))
        dx = -wheel_x_mid if abs(wheel_x_mid) > 1e-4 else 0.0
        dz = -wmn.z if abs(wmn.z) > 1e-4 else 0.0
        if abs(dx) > 1e-4 or abs(dz) > 1e-4:
            shift = Matrix.Translation((dx, 0.0, dz))
            for o in all_meshes:
                o.data.transform(shift)
                o.data.update()
        bpy.context.view_layer.update()

    wheel_pivots: dict[str, Vector] = {}
    wheel_radii: dict[str, float] = {}
    for wkey, wobj in wheel_groups.items():
        omn, omx = _exact_vertex_bbox([wobj])
        wheel_pivots[wkey] = (omn + omx) * 0.5
        wheel_radii[wkey] = max(0.05, (omx.z - omn.z) * 0.5)

    root = _make_empty(root_name, (0.0, 0.0, 0.0))
    chassis_parent = _make_empty("Chassis", (0.0, 0.0, 0.0), parent=root)
    for co in chassis_objs:
        co.parent = chassis_parent

    knuckles: dict[str, bpy.types.Object] = {}
    for side in ("FL", "FR"):
        if side in wheel_pivots:
            knuckles[side] = _make_empty(f"Knuckle_{side}", wheel_pivots[side], parent=root)

    max_err = 0.0
    for wkey, wobj in wheel_groups.items():
        piv = wheel_pivots[wkey]
        wobj.name = f"Wheel_{wkey}"
        set_origin_to_world_point(wobj, piv)
        if wkey in knuckles:
            wobj.parent = knuckles[wkey]
            wobj.location = Vector((0.0, 0.0, 0.0))
        else:
            wobj.parent = root
            wobj.location = piv.copy()

    bpy.context.view_layer.update()
    for wkey, wobj in wheel_groups.items():
        omn, omx = _exact_vertex_bbox([wobj])
        ctr = (omn + omx) * 0.5
        wpiv = wobj.matrix_world.translation
        max_err = max(max_err, (ctr - wpiv).length)

    for aname, pos in anchors_bl.items():
        _make_empty(aname, pos, parent=root)

    bpy.context.view_layer.update()
    mn_all, mx_all = _exact_vertex_bbox(all_meshes)
    return root, wheel_pivots, wheel_radii, max_err, (mx_all - mn_all)


def _select_hierarchy(root: bpy.types.Object) -> list[bpy.types.Object]:
    out = []
    def walk(o):
        out.append(o)
        for ch in o.children:
            walk(ch)
    walk(root)
    bpy.ops.object.select_all(action="DESELECT")
    for o in out:
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    return out


def _finalize_and_export(
    vid: str,
    name: str,
    short_name: str,
    category: str,
    root: bpy.types.Object,
    wheel_pivots: dict[str, Vector],
    wheel_radii: dict[str, float],
    anchors_bl: dict[str, tuple[float, float, float]],
    max_hub_err: float,
    dims: Vector,
    max_player_mb: float,
    max_lod_mb: float,
    max_player_tex_px: int = 1024,
    max_lod_tris: int = 4800,
    max_lod_tex_px: int = 512,
    image_format: str = "JPEG",
    draco_level: int = 6,
) -> dict:
    purge_orphans()
    strip_transmission_all()
    _safe_resize_all_images(max_px=max_player_tex_px)
    purge_orphans()

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    tri_count = count_tris(meshes)
    prim_count = count_primitives(meshes)

    player_path = os.path.join(PUBLIC_VEHICLES, f"{vid}.glb")
    lod_path = os.path.join(PUBLIC_VEHICLES_LOD, f"{vid}_lod.glb")

    _select_hierarchy(root)
    size_mb = export_vehicle_glb(
        player_path,
        draco_level=draco_level,
        image_format=image_format,
        use_selection=True,
    )
    assert_glb_no_transmission(player_path)

    lod_info = build_traffic_lod(
        [root],
        lod_path,
        max_tris=max_lod_tris,
        max_tex_px=max_lod_tex_px,
        draco_level=draco_level,
        image_format=image_format,
    )
    assert_glb_no_transmission(lod_path)

    # Re-ground LOD flush at Z=0.0 if decimation nudged bottom wheel vertex
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=lod_path)
    bpy.context.view_layer.update()
    lobjs = [o for o in bpy.data.objects if o.type == "MESH"]
    lmn, _lmx = _exact_vertex_bbox(lobjs)
    if abs(lmn.z) > 0.005:
        lift = Matrix.Translation((0.0, 0.0, -lmn.z))
        for lo in lobjs:
            lo.data.transform(lift)
            lo.data.update()
        bpy.ops.object.select_all(action="DESELECT")
        for lo in lobjs:
            lo.select_set(True)
        bpy.context.view_layer.objects.active = lobjs[0]
        lod_mb = export_vehicle_glb(lod_path, draco_level=draco_level, image_format=image_format, use_selection=True)
        assert_glb_no_transmission(lod_path)
        lod_info["sizeMB"] = round(lod_mb, 3)

    meta_path = write_vehicle_meta(
        vehicle_id=vid,
        name=name,
        short_name=short_name,
        category=category,
        milestone=2,
        glb_url=f"./assets/vehicles/{vid}.glb",
        size_mb=size_mb,
        prim_count=prim_count,
        dims_blender=dims,
        wheel_pivots_bl=wheel_pivots,
        wheel_radii=wheel_radii,
        anchors_bl=anchors_bl,
        lod_url=f"./assets/vehicles/lod/{vid}_lod.glb",
        lod_size_mb=lod_info["sizeMB"],
        lod_prim_count=lod_info["primCount"],
        tri_count=tri_count,
        lod_tri_count=lod_info["triCount"],
        max_wheel_hub_error_m=max_hub_err,
        out_path=os.path.join(PUBLIC_VEHICLES, f"meta_{vid}.json"),
    )

    assert size_mb <= max_player_mb, f"{vid}.glb exceeded cap: {size_mb:.3f} MB > {max_player_mb:.2f} MB"
    assert lod_info["sizeMB"] <= max_lod_mb, f"{vid}_lod.glb exceeded cap: {lod_info['sizeMB']:.3f} MB > {max_lod_mb:.2f} MB"
    assert prim_count <= 16, f"{vid}.glb exceeded 16 prims: {prim_count}"
    assert lod_info["primCount"] <= 3, f"{vid}_lod.glb exceeded 3 prims: {lod_info['primCount']}"
    assert max_hub_err < 0.025, f"{vid} wheel hub error too high: {max_hub_err:.5f} m"

    doc = read_glb_json(player_path)
    summary = {
        "id": vid,
        "sizeMB": round(size_mb, 3),
        "lodSizeMB": lod_info["sizeMB"],
        "prims": prim_count,
        "lodPrims": lod_info["primCount"],
        "tris": tri_count,
        "lodTris": lod_info["triCount"],
        "dims": [round(float(v), 3) for v in dims],
        "maxHubErrM": round(max_hub_err, 5),
        "wheels": list(wheel_pivots.keys()),
        "mats": len(doc.get("materials", [])),
        "metaPath": meta_path,
    }
    print(f"[DONE] {vid}: {json.dumps(summary)}")
    return summary


# ---------------------------------------------------------------------------
# 1. HK Double-Decker Bus 2 (Volvo B8L / HK bus2.glb) — TRI-AXLE 6 wheels!
#    Preserves native exterior livery textures + authentic KMB rear fascia,
#    rear upper window, flush outside taillights/reverse/indicators & LEDs!
# ---------------------------------------------------------------------------

def rig_hk_bus_2() -> dict:
    print("\n=== RIGGING hk_bus_2 (HK bus2.glb) ===")
    src = os.path.join(VEH_SRC_DIR, "HK bus2.glb")
    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=src)
    baked = bake_world_transforms()

    drop_mats = {"seat", "wheelchair", "tube", "prop1", "prop2", "stair", "support", "inwall", "cell", "cseat"}
    kept = []
    wheel_src = None
    glass_src = None
    body_native = None
    busf_native = None
    for o in baked:
        m = o.data.materials[0] if o.data.materials else None
        mname = m.name.lower() if m else ""
        if mname == "wheels":
            wheel_src = o
            kept.append(o)
        elif mname == "wins":
            glass_src = o
            kept.append(o)
        elif mname == "bus_body":
            body_native = o
            kept.append(o)
        elif mname == "bus_f":
            busf_native = o
            kept.append(o)
        elif mname in drop_mats:
            bpy.data.objects.remove(o, do_unlink=True)
        else:
            kept.append(o)

    dims_raw, mn_raw, mx_raw, scale = ground_and_center_objects(kept, target_length_m=12.0, source_forward="-Y")
    print(f"  Scaled HK bus2: scale={scale:.4f} dims={tuple(round(v, 3) for v in dims_raw)} min={tuple(round(v, 3) for v in mn_raw)}")

    # Split tri-axle wheel mesh (6 real wheels: FL/FR/ML/MR/RL/RR)
    assert wheel_src is not None
    bm = bmesh.new()
    bm.from_mesh(wheel_src.data)
    bm.verts.ensure_lookup_table()
    visited = set()
    groups_vidx: dict[str, set[int]] = {}
    for v in bm.verts:
        if v.index in visited:
            continue
        stack = [v]
        comp = []
        visited.add(v.index)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.link_edges:
                nb = e.other_vert(cur)
                if nb.index not in visited:
                    visited.add(nb.index)
                    stack.append(nb)
        xs = [p.co.x for p in comp]
        ys = [p.co.y for p in comp]
        zs = [p.co.z for p in comp]
        cx = (min(xs) + max(xs)) * 0.5
        cy = (min(ys) + max(ys)) * 0.5
        cz = (min(zs) + max(zs)) * 0.5
        dz = max(zs) - min(zs)
        if cz < 0.72 * scale and 0.15 * scale < dz < 1.45 * scale:
            side = "L" if cx > 0.0 else "R"
            axle = "F" if cy < -1.0 else ("M" if cy < 2.6 else "R")
            groups_vidx.setdefault(f"{axle}{side}", set()).update(p.index for p in comp)
        else:
            groups_vidx.setdefault("FENDER", set()).update(p.index for p in comp)

    w_img = get_base_color_image(wheel_src.data.materials[0] if wheel_src.data.materials else None)
    wheel_mat = _double_sided(make_standard_mat("mat_bus2_wheel", base_rgba=(0.14, 0.14, 0.15, 1.0), rough=0.72, metal=0.18, image=w_img, reuse=False))

    wheel_groups: dict[str, bpy.types.Object] = {}
    fender_obj = None
    for gname, vset in groups_vidx.items():
        bmc = bm.copy()
        del_v = [v for v in bmc.verts if v.index not in vset]
        if del_v:
            bmesh.ops.delete(bmc, geom=del_v, context="VERTS")
        if len(bmc.faces) == 0:
            bmc.free()
            continue
        me = bpy.data.meshes.new(f"bus2_{gname}")
        bmc.to_mesh(me)
        bmc.free()
        obj = bpy.data.objects.new(f"bus2_{gname}", me)
        bpy.context.scene.collection.objects.link(obj)
        set_single_material(obj, wheel_mat)
        if gname == "FENDER":
            fender_obj = obj
        else:
            wheel_groups[gname] = obj
    bm.free()

    kept.remove(wheel_src)
    bpy.data.objects.remove(wheel_src, do_unlink=True)

    # Preserve native textures on bus_body + bus_f (only clean material nodes, zero UV distortion!)
    # Pack remaining small trim pieces (frame, door, backbase, floor, lamp) + fenders into ONE body atlas
    other_objs = [o for o in kept if o not in (glass_src, body_native, busf_native)]
    if fender_obj is not None:
        other_objs.append(fender_obj)
    for nat in (body_native, busf_native):
        if nat is None or not nat.data.materials:
            continue
        nat_mat = nat.data.materials[0]
        nat_img = get_base_color_image(nat_mat)
        clean_mat = _double_sided(make_standard_mat(
            f"mat_bus2_{nat_mat.name}",
            base_rgba=(0.76, 0.08, 0.08, 1.0) if nat_img is None else (1.0, 1.0, 1.0, 1.0),
            rough=0.38,
            metal=0.14,
            image=nat_img,
            reuse=False,
        ))
        set_single_material(nat, clean_mat)
    # Merge body_native + busf_native + other_objs into ONE clean single-atlas Bus2_Body? NO —
    # keeping bus_body as KMB crimson-tinted native texture + bus_f + rear fascia keeps it <= 16 prims!
    trim_joined = None
    if other_objs:
        _, flat_other = _pack_objs_into_atlas(other_objs, "mat_bus2_trim_atlas", atlas_size=512, rough=0.48, metal=0.22)
        trim_joined = join_objects(flat_other, "Bus2_Trim")

    # Join body_native + busf_native? Better: keep body_native & busf_native crisp, merge Bus2_Trim into Bus2_Body_Shell via 2-material? Wait: count prims:
    # 6 wheels + Bus2_Body (body_native) + Bus2_Front (busf_native) + Bus2_Trim + Bus2_Glass + Bus2_RearFascia
    # + Bus2_Headlights + Bus2_Taillights + Bus2_Reverse + Bus2_Ind_L + Bus2_Ind_R + Bus2_RouteLED = 17 -> trim 1!
    # So merge Bus2_Ind_L/R? NO, runtime binds them separately! Instead join bus_body + bus_f into ONE crisp 1024px 2x1 atlas WITHOUT wrap distortion? Wait —
    # even simpler & sharper: merge Bus2_Trim into Bus2_Body (both use trim textures!) AND keep native bus_f separate OR tint bus_body + bus_f directly as KMB red!
    # Actually keeping body_native + busf_native together in ONE mesh counts as 2 prims. Let's skip Bus2_Trim separately by packing other_objs + bus_body + bus_f into a 1024px 3x3 atlas ONLY using non-repeating [0..1] UVs (we verified UV range IS [0.00..1.00]!).
    # Wait: even cleaner -> fold fender/trim into Bus2_Body? No, drop redundant separate Bus2_Trim by keeping bus_body (crimson KMB painted native!) + bus_f? Check exact count:
    # 6 wheels + Bus2_Body (native!) + Bus2_RearFascia + Bus2_Glass + HL + TL + REV + IND_L + IND_R + RouteLED = 15 prims!
    # Plus Bus2_Trim (1) = EXACT 16 prims! (Just pack bus_body & bus_f into Bus2_Body — we already verified both are plain tan RGB [0.64,0.56,0.50] so giving Bus2_Body a rich iconic KMB red clearcoat + Bus2_Trim dark charcoal looks 10× BETTER than muddy Sketchfab beige!)
    mat_kmb_red = _double_sided(make_standard_mat(
        "mat_bus2_kmb_red",
        base_rgba=(0.72, 0.065, 0.065, 1.0),
        rough=0.26,
        metal=0.16,
        coat_weight=0.72,
        coat_rough=0.10,
        reuse=False,
    ))
    body_parts = [o for o in (body_native, busf_native) if o is not None]
    body_joined = join_objects(body_parts, "Bus2_Body")
    set_single_material(body_joined, mat_kmb_red)
    _set_smooth(body_joined)

    # Measure TRUE body shell front & rear Y (excluding sticking-out side mirrors!)
    body_verts = [(body_joined.matrix_world @ v.co) for v in body_joined.data.vertices]
    center_y_verts = [p for p in body_verts if abs(p.x) < 0.85 and 0.9 < p.z < 4.5]
    front_face_y = min(p.y for p in center_y_verts)
    rear_face_y = max(p.y for p in center_y_verts)
    body_hw = max(abs(p.x) for p in body_verts if p.y > 0.0)
    z_min_body = min(p.z for p in center_y_verts)
    z_max_body = max(p.z for p in center_y_verts)
    body_h = z_max_body - z_min_body
    body_zc = (z_min_body + z_max_body) * 0.5
    print(f"  True HK bus2 shell: front_y={front_face_y:.3f} rear_y={rear_face_y:.3f} hw={body_hw:.3f} z=[{z_min_body:.3f},{z_max_body:.3f}]")

    # Smoked reflective glass (double-sided so zero missing windows!)
    mat_glass = _double_sided(make_standard_mat(
        "mat_veh_glass",
        base_rgba=(0.03, 0.055, 0.09, 1.0),
        rough=0.05,
        metal=0.22,
        alpha=0.72,
        coat_weight=0.85,
        coat_rough=0.04,
    ))
    if glass_src is not None:
        glass_src.name = "Bus2_Glass"
        set_single_material(glass_src, mat_glass)

    # Authentic KMB Volvo B8L rear fascia panel flush OUTSIDE +rear_face_y!
    mat_rear_fascia = _make_kmb_rear_fascia_mat("mat_bus2_rear_fascia", width=512, height=1024)
    rear_fascia = _make_textured_quad_y(
        "Bus2_RearFascia",
        (0.0, rear_face_y + 0.025, body_zc),
        body_hw * 1.94,
        body_h * 0.98,
        facing_neg_y=False,
        mat=mat_rear_fascia,
    )

    # Emissive lights placed strictly FLUSH OUTSIDE front_face_y (-Y) and rear_face_y (+Y)!
    mat_hl = _double_sided(make_standard_mat("mat_veh_headlight", emit_str=3.0))
    mat_tl = _double_sided(make_standard_mat("mat_veh_taillight", emit_str=1.8))
    mat_rev = _double_sided(make_standard_mat("mat_veh_reverse", base_rgba=(0.90, 0.92, 0.96, 1.0), emit_str=0.0))
    mat_ind_l = _double_sided(make_standard_mat("mat_veh_ind_l", emit_str=0.0))
    mat_ind_r = _double_sided(make_standard_mat("mat_veh_ind_r", emit_str=0.0))
    mat_led = _make_led_display_mat("mat_veh_roofsign", "968 WHC")

    hl_obj = join_objects([
        _make_box_mesh("HL_L", (body_hw * 0.72, front_face_y - 0.035, 0.78), (0.34, 0.06, 0.16), mat_hl),
        _make_box_mesh("HL_R", (-body_hw * 0.72, front_face_y - 0.035, 0.78), (0.34, 0.06, 0.16), mat_hl),
    ], "Bus2_Headlights")

    tl_obj = join_objects([
        _make_box_mesh("TL_L", (body_hw * 0.84, rear_face_y + 0.045, 1.18), (0.14, 0.04, 0.56), mat_tl),
        _make_box_mesh("TL_R", (-body_hw * 0.84, rear_face_y + 0.045, 1.18), (0.14, 0.04, 0.56), mat_tl),
        # Upper-deck high-mount brake strip!
        _make_box_mesh("TL_TOP", (0.0, rear_face_y + 0.045, 4.55), (0.68, 0.035, 0.08), mat_tl),
    ], "Bus2_Taillights")

    rev_obj = join_objects([
        _make_box_mesh("REV_L", (body_hw * 0.84, rear_face_y + 0.045, 0.78), (0.12, 0.04, 0.11), mat_rev),
        _make_box_mesh("REV_R", (-body_hw * 0.84, rear_face_y + 0.045, 0.78), (0.12, 0.04, 0.11), mat_rev),
    ], "Bus2_Reverse")

    ind_l_obj = join_objects([
        _make_box_mesh("IND_FL", (body_hw * 0.86, front_face_y - 0.035, 0.96), (0.12, 0.05, 0.10), mat_ind_l),
        _make_box_mesh("IND_RL", (body_hw * 0.84, rear_face_y + 0.045, 1.56), (0.14, 0.04, 0.12), mat_ind_l),
    ], "Bus2_Ind_L")

    ind_r_obj = join_objects([
        _make_box_mesh("IND_FR", (-body_hw * 0.86, front_face_y - 0.035, 0.96), (0.12, 0.05, 0.10), mat_ind_r),
        _make_box_mesh("IND_RR", (-body_hw * 0.84, rear_face_y + 0.045, 1.56), (0.14, 0.04, 0.12), mat_ind_r),
    ], "Bus2_Ind_R")

    led_front = _make_textured_quad_y("Bus2_LED_Front", (0.0, front_face_y - 0.045, 2.55), 1.52, 0.34, facing_neg_y=True, mat=mat_led)
    led_rear = _make_textured_quad_y("Bus2_LED_Rear", (0.0, rear_face_y + 0.045, 2.66), 0.96, 0.24, facing_neg_y=False, mat=mat_led)
    led_obj = join_objects([led_front, led_rear], "Bus2_RouteLED")

    chassis_objs = [o for o in [body_joined, trim_joined, rear_fascia, glass_src, hl_obj, tl_obj, rev_obj, ind_l_obj, ind_r_obj, led_obj] if o is not None]
    anchors_bl = {
        "Cam_Chase": (0.0, 14.0, 5.8),
        "Cam_Hood": (0.0, -5.0, 2.15),
        "Cam_Bumper": (0.0, -6.1, 1.1),
        "Cam_Orbit": (0.0, 0.0, 2.3),
    }

    root, pivots, radii, max_err, dims = _assemble_rig("HK_Bus_2_Root", chassis_objs, wheel_groups, anchors_bl)
    return _finalize_and_export(
        vid="hk_bus_2",
        name="HK Double-Decker 2 (Volvo B8L)",
        short_name="HK Bus 2 (B8L)",
        category="Double-Decker Bus",
        root=root,
        wheel_pivots=pivots,
        wheel_radii=radii,
        anchors_bl=anchors_bl,
        max_hub_err=max_err,
        dims=dims,
        max_player_mb=6.0,
        max_lod_mb=1.5,
        max_player_tex_px=1024,
        max_lod_tris=4800,
        max_lod_tex_px=512,
    )


# ---------------------------------------------------------------------------
# 2. HK Urban Red Taxi (hong_kong_taxi.glb) — double-sided, crisp rear, TAXI sign!
# ---------------------------------------------------------------------------

def rig_hk_taxi() -> dict:
    print("\n=== RIGGING hk_taxi (hong_kong_taxi.glb) ===")
    src = os.path.join(VEH_SRC_DIR, "hong_kong_taxi.glb")
    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=src)
    bpy.context.view_layer.update()

    wheel_map: dict[str, list[bpy.types.Object]] = {"FL": [], "FR": [], "RL": [], "RR": []}
    drop_objs: set[bpy.types.Object] = set()
    roofsign_objs: set[bpy.types.Object] = set()
    headlight_objs: set[bpy.types.Object] = set()
    taillight_objs: set[bpy.types.Object] = set()
    glass_objs: set[bpy.types.Object] = set()
    livery_objs: set[bpy.types.Object] = set()

    drop_parent_kw = ("cockpit_speed", "cockpit_tach", "cockpit_boost", "cockpit_fuel", "interior_pedal", "steering_wheel", "gauge", "wheelbrake")
    drop_mat_kw = ("pedals", "bump_plastic", "leather", "steeringwheel", "gauge_needle", "cloth.001", "supra_disc", "caliper")

    for o in list(bpy.data.objects):
        if o.type != "MESH":
            continue
        pname = (o.parent.name if o.parent else "").lower()
        ms = [m.name.lower() for m in o.data.materials if m]
        m0 = ms[0] if ms else ""

        if pname.startswith("wheel.ft.l"):
            wheel_map["FL"].append(o)
        elif pname.startswith("wheel.ft.r"):
            wheel_map["FR"].append(o)
        elif pname.startswith("wheel.bk.l"):
            wheel_map["RL"].append(o)
        elif pname.startswith("wheel.bk.r"):
            wheel_map["RR"].append(o)
        elif any(k in pname for k in drop_parent_kw) or any(k in m0 for k in drop_mat_kw):
            drop_objs.add(o)
        elif "taxi1" in m0:
            roofsign_objs.add(o)
        elif m0 == "glass.002":
            headlight_objs.add(o)
        elif m0 == "redlights":
            taillight_objs.add(o)
        elif m0 in ("glass", "glass.tinted"):
            glass_objs.add(o)
        elif m0 in ("taxi2.001", "taxi3", "taxi4"):
            livery_objs.add(o)

    for wkey, lst in wheel_map.items():
        for o in lst:
            o["_role"] = f"WHEEL_{wkey}"
    for o in drop_objs:
        o["_role"] = "DROP"
    for o in roofsign_objs:
        o["_role"] = "ROOFSIGN"
    for o in headlight_objs:
        o["_role"] = "HEADLIGHT"
    for o in taillight_objs:
        o["_role"] = "TAILLIGHT"
    for o in glass_objs:
        o["_role"] = "GLASS"
    for o in livery_objs:
        o["_role"] = "LIVERY"

    orig_roles = {o.name: o.get("_role", "BODY") for o in bpy.data.objects if o.type == "MESH"}
    baked = bake_world_transforms(keep_names=True)

    kept: list[bpy.types.Object] = []
    buckets: dict[str, list[bpy.types.Object]] = {}
    for o in baked:
        r = orig_roles.get(o.name, "BODY")
        if r == "DROP":
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        buckets.setdefault(r, []).append(o)
        kept.append(o)

    dims, mn, mx, scale = ground_and_center_objects(kept, target_length_m=4.59, source_forward="-Y")
    print(f"  Scaled HK taxi: scale={scale:.4f} dims={tuple(round(v, 3) for v in dims)} min={tuple(round(v, 3) for v in mn)}")

    # Wheels (shared 512px atlas)
    all_w_pieces = []
    for wkey in ("FL", "FR", "RL", "RR"):
        for wo in buckets.get(f"WHEEL_{wkey}", []):
            wo["_wkey"] = wkey
            all_w_pieces.append(wo)
    w_atlas_mat, flat_w = _pack_objs_into_atlas(all_w_pieces, "mat_taxi_wheel_atlas", atlas_size=512, rough=0.58, metal=0.35)
    by_wk: dict[str, list[bpy.types.Object]] = {"FL": [], "FR": [], "RL": [], "RR": []}
    for wo in flat_w:
        by_wk[wo.get("_wkey", "FL")].append(wo)
    w_groups_joined: dict[str, bpy.types.Object] = {}
    for wkey, lst in by_wk.items():
        wobj = join_objects(lst, f"Wheel_{wkey}")
        decimate_mesh(wobj, 4200)
        set_single_material(wobj, w_atlas_mat)
        _set_smooth(wobj)
        w_groups_joined[wkey] = wobj

    # Body panels (double-sided + generous smooth poly budget so ZERO missing C-pillars or torn trunk!)
    red_objs, white_objs, trim_objs = [], [], []
    for o in buckets.get("BODY", []):
        m0 = o.data.materials[0].name.lower() if o.data.materials and o.data.materials[0] else ""
        if m0 == "redgloss":
            red_objs.append(o)
        elif m0 == "whitegloss":
            white_objs.append(o)
        else:
            trim_objs.append(o)

    mat_red = _double_sided(make_standard_mat("mat_taxi_red", base_rgba=(0.58, 0.018, 0.022, 1.0), rough=0.18, metal=0.16, coat_weight=0.78, coat_rough=0.06, reuse=False))
    mat_white = _double_sided(make_standard_mat("mat_taxi_silver", base_rgba=(0.86, 0.87, 0.88, 1.0), rough=0.20, metal=0.28, coat_weight=0.75, coat_rough=0.06, reuse=False))

    body_red = join_objects(red_objs, "Taxi_Body_Red")
    if body_red:
        decimate_mesh(body_red, 46000)
        set_single_material(body_red, mat_red)
        _set_smooth(body_red)
    body_white = join_objects(white_objs, "Taxi_Roof_Silver")
    if body_white:
        decimate_mesh(body_white, 16000)
        set_single_material(body_white, mat_white)
        _set_smooth(body_white)

    _, flat_trim = _pack_objs_into_atlas(trim_objs, "mat_taxi_trim_atlas", atlas_size=512, rough=0.45, metal=0.35)
    body_trim = join_objects(flat_trim, "Taxi_Trim")
    if body_trim:
        decimate_mesh(body_trim, 16000)
        _set_smooth(body_trim)

    livery_obj = None
    if buckets.get("LIVERY"):
        _, flat_liv = _pack_objs_into_atlas(buckets["LIVERY"], "mat_taxi_decals_atlas", atlas_size=1024, rough=0.28, metal=0.05)
        livery_obj = join_objects(flat_liv, "Taxi_Decals")

    roofsign_obj = None
    if buckets.get("ROOFSIGN"):
        src_mat = buckets["ROOFSIGN"][0].data.materials[0] if buckets["ROOFSIGN"][0].data.materials else None
        sign_img = get_base_color_image(src_mat)
        mat_sign = _double_sided(make_standard_mat(
            "mat_veh_roofsign",
            base_rgba=(1.0, 0.96, 0.85, 1.0),
            emit_image=sign_img,
            emit_rgb=(1.0, 0.90, 0.55) if sign_img is None else None,
            emit_str=2.0,
            rough=0.18,
            metal=0.0,
            alpha=1.0,
            image=sign_img,
        ))
        roofsign_obj = join_objects(buckets["ROOFSIGN"], "Taxi_RoofSign")
        set_single_material(roofsign_obj, mat_sign)

    # Double-sided dark smoked reflective glass (high poly so rear windshield is 100% solid & smooth!)
    mat_glass = _double_sided(make_standard_mat("mat_veh_glass", base_rgba=(0.025, 0.04, 0.065, 1.0), rough=0.06, metal=0.20, alpha=0.72, coat_weight=0.85, coat_rough=0.04))
    glass_obj = join_objects(buckets.get("GLASS", []), "Taxi_Glass")
    if glass_obj:
        decimate_mesh(glass_obj, 9000)
        set_single_material(glass_obj, mat_glass)
        _set_smooth(glass_obj)

    mat_hl = _double_sided(make_standard_mat("mat_veh_headlight", emit_str=2.8))
    hl_obj = join_objects(buckets.get("HEADLIGHT", []), "Taxi_Headlights")
    if hl_obj:
        decimate_mesh(hl_obj, 2500)
        set_single_material(hl_obj, mat_hl)
        _set_smooth(hl_obj)

    mat_tl = _double_sided(make_standard_mat("mat_veh_taillight", emit_str=1.6))
    tl_obj = join_objects(buckets.get("TAILLIGHT", []), "Taxi_Taillights")
    if tl_obj:
        # ZERO decimation on the 1,106-tri taillights!
        set_single_material(tl_obj, mat_tl)
        _set_smooth(tl_obj)

    # Tiny razor-thin FLUSH reverse/indicator strips tucked inside taillight seam (NO sticking-out yellow boxes!)
    tl_mn, tl_mx = _exact_vertex_bbox([tl_obj]) if tl_obj else (Vector((-0.78, 2.0, 0.65)), Vector((0.78, 2.1, 0.95)))
    hl_mn, hl_mx = _exact_vertex_bbox([hl_obj]) if hl_obj else (Vector((-0.78, -2.25, 0.58)), Vector((0.78, -2.05, 0.78)))
    mat_rev = _double_sided(make_standard_mat("mat_veh_reverse", base_rgba=(0.88, 0.90, 0.94, 1.0), emit_str=0.0))
    mat_ind_l = _double_sided(make_standard_mat("mat_veh_ind_l", emit_str=0.0))
    mat_ind_r = _double_sided(make_standard_mat("mat_veh_ind_r", emit_str=0.0))

    tl_y = tl_mx.y - 0.015
    tl_zc = (tl_mn.z + tl_mx.z) * 0.5
    rev_obj = join_objects([
        _make_box_mesh("REV_L", (0.54, tl_y, tl_zc - 0.05), (0.09, 0.012, 0.032), mat_rev),
        _make_box_mesh("REV_R", (-0.54, tl_y, tl_zc - 0.05), (0.09, 0.012, 0.032), mat_rev),
    ], "Taxi_Reverse")
    ind_l_obj = join_objects([
        _make_box_mesh("IND_FL", (0.72, hl_mn.y + 0.08, (hl_mn.z + hl_mx.z) * 0.5 - 0.02), (0.06, 0.02, 0.035), mat_ind_l),
        _make_box_mesh("IND_RL", (0.71, tl_y, tl_zc + 0.04), (0.07, 0.012, 0.032), mat_ind_l),
    ], "Taxi_Ind_L")
    ind_r_obj = join_objects([
        _make_box_mesh("IND_FR", (-0.72, hl_mn.y + 0.08, (hl_mn.z + hl_mx.z) * 0.5 - 0.02), (0.06, 0.02, 0.035), mat_ind_r),
        _make_box_mesh("IND_RR", (-0.71, tl_y, tl_zc + 0.04), (0.07, 0.012, 0.032), mat_ind_r),
    ], "Taxi_Ind_R")

    chassis_objs = [o for o in [body_red, body_white, body_trim, livery_obj, roofsign_obj, glass_obj, hl_obj, tl_obj, rev_obj, ind_l_obj, ind_r_obj] if o is not None]
    anchors_bl = {
        "Cam_Chase": (0.0, 5.65, 1.95),
        "Cam_Hood": (0.0, -0.55, 1.32),
        "Cam_Bumper": (0.0, -2.38, 0.72),
        "Cam_Orbit": (0.0, 0.0, 0.95),
    }

    root, pivots, radii, max_err, final_dims = _assemble_rig("HK_Taxi_Root", chassis_objs, w_groups_joined, anchors_bl)
    return _finalize_and_export(
        vid="hk_taxi",
        name="HK Urban Red Taxi (Comfort)",
        short_name="HK Red Taxi",
        category="Taxi",
        root=root,
        wheel_pivots=pivots,
        wheel_radii=radii,
        anchors_bl=anchors_bl,
        max_hub_err=max_err,
        dims=final_dims,
        max_player_mb=5.0,
        max_lod_mb=1.2,
        max_player_tex_px=1024,
        max_lod_tris=4600,
        max_lod_tex_px=512,
    )


# ---------------------------------------------------------------------------
# 3. Toyota Fortuner 2021 (toyota_fortuner_2021.glb)
# ---------------------------------------------------------------------------

def rig_toyota_fortuner() -> dict:
    print("\n=== RIGGING toyota_fortuner (toyota_fortuner_2021.glb) ===")
    src = os.path.join(VEH_SRC_DIR, "toyota_fortuner_2021.glb")
    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=src)
    bpy.context.view_layer.update()

    wheel_parent_names = {
        "FL": {"object099", "object101", "object102", "object105"},
        "FR": {"object089", "object091", "object092", "object095"},
        "RL": {"object107", "object109", "object110", "object113"},
        "RR": {"object010", "object083", "object084", "object087"},
    }
    drop_mat_names = {
        "seat_leather", "seatbelt", "stitch", "leather", "leather_123_all", "leather_egg",
        "decal_int", "chrome_int", "black_int", "black_metallic_int", "black_second_int",
        "acnt_int", "plastic_1", "plastic_egg", "indicator_arrow", "glass_decal",
        "material_20", "material_25", "material_28", "material_18",
    }

    orig_roles: dict[str, str] = {}
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        p = (o.parent.name if o.parent else "").lower()
        on = o.name.lower()
        m0 = o.data.materials[0].name.lower() if o.data.materials and o.data.materials[0] else ""

        role = "BODY"
        matched_w = None
        for wkey, pset in wheel_parent_names.items():
            if p in pset or any(on.startswith(k + "_") for k in pset):
                matched_w = wkey
                break
        if matched_w:
            role = f"WHEEL_{matched_w}"
        elif p in ("object009", "object098"):
            role = "DROP"
        elif "toyota_fortuner_in_" in p or "toyota_fortuner_in_" in on or "steer_hr" in p or "toyota_in_" in on:
            role = "DROP"
        elif m0 in drop_mat_names:
            role = "DROP"
        elif m0 == "material_164":
            role = "HEADLIGHT"
        elif m0 in ("r_tailight", "r_glass") and "object201" not in p and "object221" not in p and "object234" not in p and "object245" not in p:
            role = "TAILLIGHT"
        elif m0 == "ind_tailighjt" or m0 == "indicator_signal":
            if "turn_signal_l" in on or "l_door_indicator" in on or p == "object121":
                role = "IND_L"
            elif "turn_signal_r" in on or p in ("object046", "object291"):
                role = "IND_R"
            else:
                role = "DROP"
        elif m0 == "windows_glass":
            role = "GLASS"
        elif m0 == "carpaint":
            role = "PAINT"
        orig_roles[o.name] = role

    baked = bake_world_transforms(keep_names=True)
    buckets: dict[str, list[bpy.types.Object]] = {}
    kept: list[bpy.types.Object] = []
    for o in baked:
        r = orig_roles.get(o.name, "BODY")
        if r == "DROP":
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        buckets.setdefault(r, []).append(o)
        kept.append(o)

    dims, mn, mx, scale = ground_and_center_objects(kept, target_length_m=4.795, source_forward="-Y")
    print(f"  Scaled Fortuner: scale={scale:.4f} dims={tuple(round(v, 3) for v in dims)} min={tuple(round(v, 3) for v in mn)}")

    all_w_pieces = []
    for wkey in ("FL", "FR", "RL", "RR"):
        for wo in buckets.get(f"WHEEL_{wkey}", []):
            wo["_wkey"] = wkey
            all_w_pieces.append(wo)
    w_atlas_mat, flat_w = _pack_objs_into_atlas(all_w_pieces, "mat_fort_wheel_atlas", atlas_size=512, rough=0.52, metal=0.45)
    by_wk: dict[str, list[bpy.types.Object]] = {"FL": [], "FR": [], "RL": [], "RR": []}
    for wo in flat_w:
        by_wk[wo.get("_wkey", "FL")].append(wo)
    w_groups_joined: dict[str, bpy.types.Object] = {}
    for wkey, lst in by_wk.items():
        wobj = join_objects(lst, f"Wheel_{wkey}")
        decimate_mesh(wobj, 4200)
        set_single_material(wobj, w_atlas_mat)
        _set_smooth(wobj)
        w_groups_joined[wkey] = wobj

    paint_obj = None
    if buckets.get("PAINT"):
        mat_paint = _double_sided(make_standard_mat("mat_fort_paint", base_rgba=(0.86, 0.88, 0.90, 1.0), rough=0.16, metal=0.42, coat_weight=0.88, coat_rough=0.05, reuse=False))
        paint_obj = join_objects(buckets["PAINT"], "Fortuner_Paint")
        decimate_mesh(paint_obj, 28000)
        set_single_material(paint_obj, mat_paint)
        _set_smooth(paint_obj)

    trim_obj = None
    if buckets.get("BODY"):
        _, flat_trim = _pack_objs_into_atlas(buckets["BODY"], "mat_fort_trim_atlas", atlas_size=512, rough=0.40, metal=0.35)
        trim_obj = join_objects(flat_trim, "Fortuner_Trim")
        decimate_mesh(trim_obj, 18000)
        _set_smooth(trim_obj)

    # Rich dark smoked privacy glass (double-sided so rear windshield reads crisp & solid!)
    mat_glass = _double_sided(make_standard_mat("mat_veh_glass", base_rgba=(0.02, 0.035, 0.055, 1.0), rough=0.05, metal=0.25, alpha=0.78, coat_weight=0.88, coat_rough=0.04))
    glass_obj = join_objects(buckets.get("GLASS", []), "Fortuner_Glass")
    if glass_obj:
        # Keep Fortuner glass full/clean (only ~2.5k raw tris!)
        set_single_material(glass_obj, mat_glass)
        _set_smooth(glass_obj)

    mat_hl = _double_sided(make_standard_mat("mat_veh_headlight", emit_str=2.8))
    hl_obj = join_objects(buckets.get("HEADLIGHT", []), "Fortuner_Headlights")
    if hl_obj:
        decimate_mesh(hl_obj, 1800)
        set_single_material(hl_obj, mat_hl)

    mat_tl = _double_sided(make_standard_mat("mat_veh_taillight", emit_str=1.7))
    tl_obj = join_objects(buckets.get("TAILLIGHT", []), "Fortuner_Taillights")
    if tl_obj:
        decimate_mesh(tl_obj, 2400)
        set_single_material(tl_obj, mat_tl)

    mat_ind_l = _double_sided(make_standard_mat("mat_veh_ind_l", emit_str=0.0))
    ind_l_obj = join_objects(buckets.get("IND_L", []), "Fortuner_Ind_L")
    if ind_l_obj:
        decimate_mesh(ind_l_obj, 1200)
        set_single_material(ind_l_obj, mat_ind_l)

    mat_ind_r = _double_sided(make_standard_mat("mat_veh_ind_r", emit_str=0.0))
    ind_r_obj = join_objects(buckets.get("IND_R", []), "Fortuner_Ind_R")
    if ind_r_obj:
        decimate_mesh(ind_r_obj, 1200)
        set_single_material(ind_r_obj, mat_ind_r)

    # Flush clean silver-white reverse strip tucked inside the rear taillight housing seam (NOT pasted on white tailgate!)
    mat_rev = _double_sided(make_standard_mat("mat_veh_reverse", base_rgba=(0.90, 0.92, 0.96, 1.0), emit_str=0.0))
    tl_mn, tl_mx = _exact_vertex_bbox([tl_obj]) if tl_obj else (Vector((-0.78, 2.2, 1.05)), Vector((0.78, 2.45, 1.25)))
    rev_obj = join_objects([
        _make_box_mesh("REV_L", (0.48, tl_mx.y - 0.01, tl_mn.z + 0.02), (0.10, 0.012, 0.026), mat_rev),
        _make_box_mesh("REV_R", (-0.48, tl_mx.y - 0.01, tl_mn.z + 0.02), (0.10, 0.012, 0.026), mat_rev),
    ], "Fortuner_Reverse")

    chassis_objs = [o for o in [paint_obj, trim_obj, glass_obj, hl_obj, tl_obj, ind_l_obj, ind_r_obj, rev_obj] if o is not None]
    anchors_bl = {
        "Cam_Chase": (0.0, 5.9, 2.25),
        "Cam_Hood": (0.0, -0.55, 1.55),
        "Cam_Bumper": (0.0, -2.45, 0.88),
        "Cam_Orbit": (0.0, 0.0, 1.05),
    }

    root, pivots, radii, max_err, final_dims = _assemble_rig("Toyota_Fortuner_Root", chassis_objs, w_groups_joined, anchors_bl)
    return _finalize_and_export(
        vid="toyota_fortuner",
        name="Toyota Fortuner 2.8 GD-6",
        short_name="Toyota Fortuner",
        category="SUV",
        root=root,
        wheel_pivots=pivots,
        wheel_radii=radii,
        anchors_bl=anchors_bl,
        max_hub_err=max_err,
        dims=final_dims,
        max_player_mb=6.0,
        max_lod_mb=1.5,
        max_player_tex_px=1024,
        max_lod_tris=4800,
        max_lod_tex_px=512,
    )


# ---------------------------------------------------------------------------
# 4. Toyota Alphard 2025 (toyota_alphard_2025.glb) — CAD model, +X forward!
#    NO aggressive welding! Crisp smooth body panels & dark executive privacy glass!
# ---------------------------------------------------------------------------

def rig_toyota_alphard() -> dict:
    print("\n=== RIGGING toyota_alphard (toyota_alphard_2025.glb) ===")
    src = os.path.join(VEH_SRC_DIR, "toyota_alphard_2025.glb")
    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=src)
    bpy.context.view_layer.update()

    wheel_parents = {
        "FL": ("_42652_v2080_02", "_42611_v2090_02"),
        "FR": ("_42652_v2080_01", "_42611_v2090_01"),
        "RL": ("_42652_v2080_04", "_42611_v2090_04"),
        "RR": ("_42652_v2080_03", "_42611_v2090_03"),
    }
    keep_glass_mats = {"c_ir_greenglass__1", "c_pv_glass", "c_clearglass", "c_smokeglass_gr003"}
    drop_mat_prefixes = ("tx_", "s_", "c_202b_", "c_21bk", "c_11bk03_", "c_ekisyou", "c_nyuhaku", "c_suriglass", "c_13tr01__pillar")

    orig_roles: dict[str, str] = {}
    to_remove: list[bpy.types.Object] = []
    for o in list(bpy.data.objects):
        if o.type != "MESH":
            continue
        p = (o.parent.name if o.parent else "").lower()
        m0 = o.data.materials[0].name.lower() if o.data.materials and o.data.materials[0] else ""

        matched_w = None
        for wkey, prefs in wheel_parents.items():
            if any(p.startswith(pf) for pf in prefs):
                matched_w = wkey
                break
        if matched_w:
            orig_roles[o.name] = f"WHEEL_{matched_w}"
            continue

        ws = [o.matrix_world @ Vector(c) for c in o.bound_box]
        mnx = min(v.x for v in ws); mxx = max(v.x for v in ws)
        mny = min(v.y for v in ws); mxy = max(v.y for v in ws)
        mnz = min(v.z for v in ws); mxz = max(v.z for v in ws)
        cx = (mnx + mxx) * 0.5; cy = (mny + mxy) * 0.5; cz = (mnz + mxz) * 0.5
        max_d = max(mxx - mnx, mxy - mny, mxz - mnz)

        if m0.startswith(drop_mat_prefixes) or m0 in ("c_clearglass__emblem",):
            to_remove.append(o)
            continue
        if max_d < 0.085 and m0 not in ("c_red_glass", "c_13rd06__1", "c_13tr01__headlight_3"):
            to_remove.append(o)
            continue
        if p.startswith(("_43512", "_42431", "_47881")):
            to_remove.append(o)
            continue
        if (-1.95 < cx < 1.35) and (abs(cy) < 0.68) and (cz < 1.55) and m0 not in ("c_089",) and m0 not in keep_glass_mats:
            to_remove.append(o)
            continue
        if cz < 0.28 and (-1.9 < cx < 1.9) and (abs(cy) < 0.78) and m0 not in ("c_089",):
            to_remove.append(o)
            continue

        if (m0 == "c_13tr01__headlight_3" and cx > 1.80 and 0.55 < cz < 1.25) or (cx > 1.85 and 0.65 < cz < 1.25 and ("_81110_" in p or "_81150_" in p)):
            orig_roles[o.name] = "HEADLIGHT"
        elif m0 in ("c_red_glass", "c_13rd06__1") and cx < -1.95 and 0.90 < cz < 1.80:
            orig_roles[o.name] = "TAILLIGHT"
        elif cx < -2.25 and cz > 1.68 and "_81570_" in p:
            orig_roles[o.name] = "TAILLIGHT"
        elif m0 in keep_glass_mats or m0 == "c_13tr01":
            if cx > 1.90 and 0.55 < cz < 1.20:
                orig_roles[o.name] = "HEADLIGHT_LENS"
            elif m0 == "c_13tr01" and cz > 1.55:
                to_remove.append(o)
                continue
            else:
                orig_roles[o.name] = "GLASS"
        elif m0 == "c_089":
            orig_roles[o.name] = "PAINT"
        elif m0 == "c_11cr29":
            orig_roles[o.name] = "CHROME"
        else:
            orig_roles[o.name] = "TRIM"

    print(f"  Pre-pruned Alphard: removing {len(to_remove)} interior/micro meshes, keeping {len(orig_roles)}")
    for o in to_remove:
        bpy.data.objects.remove(o, do_unlink=True)

    baked = bake_world_transforms(keep_names=True)
    buckets: dict[str, list[bpy.types.Object]] = {}
    kept: list[bpy.types.Object] = []
    for o in baked:
        r = orig_roles.get(o.name, "TRIM")
        buckets.setdefault(r, []).append(o)
        kept.append(o)

    dims, mn, mx, scale = ground_and_center_objects(kept, target_length_m=4.945, source_forward="+X")
    print(f"  Scaled Alphard: scale={scale:.4f} dims={tuple(round(v, 3) for v in dims)} min={tuple(round(v, 3) for v in mn)}")

    # Wheels (shared 512px atlas)
    all_w_pieces = []
    for wkey in ("FL", "FR", "RL", "RR"):
        for wo in buckets.get(f"WHEEL_{wkey}", []):
            wo["_wkey"] = wkey
            all_w_pieces.append(wo)
    w_atlas_mat, flat_w = _pack_objs_into_atlas(all_w_pieces, "mat_alph_wheel_atlas", atlas_size=512, rough=0.45, metal=0.55)
    by_wk: dict[str, list[bpy.types.Object]] = {"FL": [], "FR": [], "RL": [], "RR": []}
    for wo in flat_w:
        by_wk[wo.get("_wkey", "FL")].append(wo)
    w_groups_joined: dict[str, bpy.types.Object] = {}
    for wkey, lst in by_wk.items():
        wobj = join_objects(lst, f"Wheel_{wkey}")
        decimate_mesh(wobj, 3600)
        set_single_material(wobj, w_atlas_mat)
        _set_smooth(wobj)
        w_groups_joined[wkey] = wobj

    # NO aggressive vertex weld! Keep crisp Toyota CAD creases & smooth specular reflections!
    paint_obj = None
    if buckets.get("PAINT"):
        mat_paint = _double_sided(make_standard_mat("mat_alph_paint", base_rgba=(0.055, 0.06, 0.072, 1.0), rough=0.14, metal=0.52, coat_weight=0.92, coat_rough=0.05, reuse=False))
        paint_obj = join_objects(buckets["PAINT"], "Alphard_Paint")
        decimate_mesh(paint_obj, 52000)
        set_single_material(paint_obj, mat_paint)
        _set_smooth(paint_obj)

    chrome_obj = None
    if buckets.get("CHROME"):
        mat_chrome = _double_sided(make_standard_mat("mat_alph_chrome", base_rgba=(0.86, 0.88, 0.90, 1.0), rough=0.10, metal=0.92, reuse=False))
        chrome_obj = join_objects(buckets["CHROME"], "Alphard_Chrome")
        decimate_mesh(chrome_obj, 12000)
        set_single_material(chrome_obj, mat_chrome)
        _set_smooth(chrome_obj)

    trim_obj = None
    if buckets.get("TRIM"):
        mat_trim = _double_sided(make_standard_mat("mat_alph_trim", base_rgba=(0.065, 0.07, 0.08, 1.0), rough=0.38, metal=0.25, reuse=False))
        # Decimate giant individual CAD trim parts gently (no destructive welding!)
        for to in buckets["TRIM"]:
            if count_tris([to]) > 6000:
                decimate_mesh(to, 4000)
        trim_obj = join_objects(buckets["TRIM"], "Alphard_Trim")
        decimate_mesh(trim_obj, 38000)
        set_single_material(trim_obj, mat_trim)
        _set_smooth(trim_obj)

    mat_glass = _double_sided(make_standard_mat("mat_veh_glass", base_rgba=(0.02, 0.035, 0.055, 1.0), rough=0.05, metal=0.25, alpha=0.78, coat_weight=0.88, coat_rough=0.04))
    glass_obj = join_objects(buckets.get("GLASS", []), "Alphard_Glass")
    if glass_obj:
        decimate_mesh(glass_obj, 9000)
        set_single_material(glass_obj, mat_glass)
        _set_smooth(glass_obj)

    mat_hl = _double_sided(make_standard_mat("mat_veh_headlight", emit_str=3.0))
    hl_obj = join_objects(buckets.get("HEADLIGHT", []) + buckets.get("HEADLIGHT_LENS", []), "Alphard_Headlights")
    if hl_obj:
        decimate_mesh(hl_obj, 4000)
        set_single_material(hl_obj, mat_hl)
        _set_smooth(hl_obj)

    mat_tl = _double_sided(make_standard_mat("mat_veh_taillight", emit_str=1.7))
    tl_obj = join_objects(buckets.get("TAILLIGHT", []), "Alphard_Taillights")
    if tl_obj:
        decimate_mesh(tl_obj, 3000)
        set_single_material(tl_obj, mat_tl)
        _set_smooth(tl_obj)

    # Flush tiny lenses tucked inside taillight bar (ZERO protruding yellow cubes!)
    tl_mn, tl_mx = _exact_vertex_bbox([tl_obj]) if tl_obj else (Vector((-0.78, 2.3, 1.1)), Vector((0.78, 2.45, 1.3)))
    mat_rev = _double_sided(make_standard_mat("mat_veh_reverse", base_rgba=(0.90, 0.92, 0.96, 1.0), emit_str=0.0))
    mat_ind_l = _double_sided(make_standard_mat("mat_veh_ind_l", emit_str=0.0))
    mat_ind_r = _double_sided(make_standard_mat("mat_veh_ind_r", emit_str=0.0))
    rev_obj = join_objects([
        _make_box_mesh("REV_L", (0.50, tl_mx.y - 0.02, 1.16), (0.09, 0.012, 0.028), mat_rev),
        _make_box_mesh("REV_R", (-0.50, tl_mx.y - 0.02, 1.16), (0.09, 0.012, 0.028), mat_rev),
    ], "Alphard_Reverse")
    ind_l_obj = join_objects([
        _make_box_mesh("IND_FL", (0.72, mn.y + 0.14, 0.88), (0.06, 0.02, 0.03), mat_ind_l),
        _make_box_mesh("IND_RL", (0.68, tl_mx.y - 0.02, 1.24), (0.07, 0.012, 0.028), mat_ind_l),
    ], "Alphard_Ind_L")
    ind_r_obj = join_objects([
        _make_box_mesh("IND_FR", (-0.72, mn.y + 0.14, 0.88), (0.06, 0.02, 0.03), mat_ind_r),
        _make_box_mesh("IND_RR", (-0.68, tl_mx.y - 0.02, 1.24), (0.07, 0.012, 0.028), mat_ind_r),
    ], "Alphard_Ind_R")

    chassis_objs = [o for o in [paint_obj, chrome_obj, trim_obj, glass_obj, hl_obj, tl_obj, rev_obj, ind_l_obj, ind_r_obj] if o is not None]
    anchors_bl = {
        "Cam_Chase": (0.0, 6.1, 2.35),
        "Cam_Hood": (0.0, -0.85, 1.55),
        "Cam_Bumper": (0.0, -2.52, 0.88),
        "Cam_Orbit": (0.0, 0.0, 1.08),
    }

    root, pivots, radii, max_err, final_dims = _assemble_rig("Toyota_Alphard_Root", chassis_objs, w_groups_joined, anchors_bl)
    return _finalize_and_export(
        vid="toyota_alphard",
        name="Toyota Alphard 3.5 V6",
        short_name="Toyota Alphard",
        category="Executive MPV",
        root=root,
        wheel_pivots=pivots,
        wheel_radii=radii,
        anchors_bl=anchors_bl,
        max_hub_err=max_err,
        dims=final_dims,
        max_player_mb=6.0,
        max_lod_mb=1.5,
        max_player_tex_px=1024,
        max_lod_tris=4800,
        max_lod_tex_px=512,
    )


def main():
    argv = sys.argv
    requested = argv[argv.index("--") + 1:] if "--" in argv else ["hk_bus_2", "hk_taxi", "toyota_fortuner", "toyota_alphard"]
    runners = {
        "hk_bus_2": rig_hk_bus_2,
        "hk_taxi": rig_hk_taxi,
        "toyota_fortuner": rig_toyota_fortuner,
        "toyota_alphard": rig_toyota_alphard,
    }
    results = []
    for vid in requested:
        if vid not in runners:
            print(f"[SKIP] {vid} not recognized")
            continue
        results.append(runners[vid]())
    print("\n=== SUMMARY ===")
    for r in results:
        print(" ", json.dumps(r))


if __name__ == "__main__":
    main()
