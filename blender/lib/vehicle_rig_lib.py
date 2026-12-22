"""Reusable Blender 5.3.1 vehicle rigging, optimization, LOD, and export library.

Locked Milestone 2 Vehicle Rigging Contract:
  - Coordinate convention:
      Blender Z-up: +X LEFT, -X RIGHT, -Y FORWARD, +Y REAR, +Z UP
      glTF / Three.js Y-up (export_yup=True): +X LEFT, -X RIGHT, +Z FORWARD, -Z REAR, +Y UP
  - Grounded flush at Z = 0.0 in Blender (Y = 0.0 in glTF), centered at X = 0, Y ~ 0.
  - ZERO KHR_materials_transmission in ANY exported player or traffic LOD .glb!
  - Blender 5.3.1 Python 3.13.13 rule: NO PIL/Pillow; use numpy, and ALWAYS set
    img.colorspace_settings.name BEFORE img.pixels.foreach_set(...).
"""
from __future__ import annotations

import json
import math
import os
import struct
import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector

from .config import PUBLIC_ASSETS
from .projection import blender_to_three

PUBLIC_VEHICLES = os.path.join(PUBLIC_ASSETS, "vehicles")
PUBLIC_VEHICLES_LOD = os.path.join(PUBLIC_VEHICLES, "lod")
os.makedirs(PUBLIC_VEHICLES_LOD, exist_ok=True)


# ---------------------------------------------------------------------------
# Material helpers & KHR_materials_transmission elimination
# ---------------------------------------------------------------------------

def strip_transmission(mat: bpy.types.Material | None) -> bool:
    """Forces Transmission Weight = 0.0 and unlinks sockets on a material.

    Also replaces any Glass BSDF / Refraction BSDF wired into Material Output
    with a non-transmissive reflective Principled BSDF so Blender's glTF
    exporter NEVER emits KHR_materials_transmission.

    Returns True if any change was made.
    """
    if mat is None or not getattr(mat, "use_nodes", False) or not mat.node_tree:
        return False

    nt = mat.node_tree
    changed = False

    for node in list(nt.nodes):
        if node.type == "BSDF_PRINCIPLED":
            for sock_name in ("Transmission Weight", "Transmission"):
                sock = node.inputs.get(sock_name)
                if sock is None:
                    continue
                if sock.is_linked:
                    for lnk in list(sock.links):
                        nt.links.remove(lnk)
                    changed = True
                if abs(float(sock.default_value)) > 0.0:
                    sock.default_value = 0.0
                    changed = True
        elif node.type in ("BSDF_GLASS", "BSDF_REFRACTION"):
            # Convert glass/refraction node into an alpha-blended Principled BSDF
            col_rgba = (0.08, 0.11, 0.15, 1.0)
            rough = 0.06
            col_inp = node.inputs.get("Color")
            rough_inp = node.inputs.get("Roughness")
            if col_inp is not None and not col_inp.is_linked:
                col_rgba = tuple(col_inp.default_value)
            if rough_inp is not None and not rough_inp.is_linked:
                rough = float(rough_inp.default_value)

            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            bsdf.location = node.location
            bsdf.inputs["Base Color"].default_value = col_rgba
            bsdf.inputs["Roughness"].default_value = min(0.25, rough)
            bsdf.inputs["Metallic"].default_value = 0.12
            bsdf.inputs["Alpha"].default_value = 0.45
            if "Transmission Weight" in bsdf.inputs:
                bsdf.inputs["Transmission Weight"].default_value = 0.0
            if "Coat Weight" in bsdf.inputs:
                bsdf.inputs["Coat Weight"].default_value = 0.65
                bsdf.inputs["Coat Roughness"].default_value = 0.05

            for out_lnk in list(node.outputs[0].links):
                to_sock = out_lnk.to_socket
                nt.links.remove(out_lnk)
                nt.links.new(bsdf.outputs["BSDF"], to_sock)
            nt.nodes.remove(node)
            changed = True

    return changed


def strip_transmission_all() -> int:
    """Strips transmission from every material in bpy.data.materials."""
    count = 0
    for mat in bpy.data.materials:
        if strip_transmission(mat):
            count += 1
    return count


_STANDARD_MAT_PRESETS: dict[str, dict] = {
    "mat_veh_headlight": {
        "base_rgba": (0.95, 0.96, 1.0, 1.0),
        "emit_rgb": (1.0, 0.97, 0.88),
        "emit_str": 2.4,
        "rough": 0.10,
        "metal": 0.05,
        "alpha": 1.0,
    },
    "mat_veh_taillight": {
        "base_rgba": (0.78, 0.04, 0.04, 1.0),
        "emit_rgb": (1.0, 0.05, 0.04),
        "emit_str": 0.9,
        "rough": 0.12,
        "metal": 0.05,
        "alpha": 1.0,
    },
    "mat_veh_reverse": {
        "base_rgba": (0.92, 0.94, 0.98, 1.0),
        "emit_rgb": (1.0, 0.98, 0.95),
        "emit_str": 0.0,
        "rough": 0.14,
        "metal": 0.08,
        "alpha": 1.0,
    },
    "mat_veh_ind_l": {
        "base_rgba": (0.88, 0.42, 0.04, 1.0),
        "emit_rgb": (1.0, 0.52, 0.04),
        "emit_str": 0.0,
        "rough": 0.14,
        "metal": 0.05,
        "alpha": 1.0,
    },
    "mat_veh_ind_r": {
        "base_rgba": (0.88, 0.42, 0.04, 1.0),
        "emit_rgb": (1.0, 0.52, 0.04),
        "emit_str": 0.0,
        "rough": 0.14,
        "metal": 0.05,
        "alpha": 1.0,
    },
    "mat_veh_glass": {
        "base_rgba": (0.05, 0.08, 0.11, 1.0),
        "emit_rgb": None,
        "emit_str": 0.0,
        "rough": 0.06,
        "metal": 0.18,
        "alpha": 0.45,
        "coat_weight": 0.85,
        "coat_rough": 0.04,
    },
    "mat_veh_roofsign": {
        "base_rgba": (0.98, 0.90, 0.65, 1.0),
        "emit_rgb": (1.0, 0.86, 0.42),
        "emit_str": 1.8,
        "rough": 0.18,
        "metal": 0.0,
        "alpha": 1.0,
    },
}


def make_standard_mat(
    name: str,
    base_rgba: tuple[float, float, float, float] | None = None,
    emit_rgb: tuple[float, float, float] | None = None,
    emit_str: float | None = None,
    rough: float | None = None,
    metal: float | None = None,
    alpha: float | None = None,
    image: bpy.types.Image | None = None,
    emit_image: bpy.types.Image | None = None,
    coat_weight: float | None = None,
    coat_rough: float | None = None,
    reuse: bool = True,
) -> bpy.types.Material:
    """Creates or updates a standardized non-transmissive vehicle material.

    Recognized preset names:
      mat_veh_headlight, mat_veh_taillight, mat_veh_reverse,
      mat_veh_ind_l, mat_veh_ind_r, mat_veh_glass, mat_veh_roofsign
    """
    preset = _STANDARD_MAT_PRESETS.get(name, {})
    if reuse and name in bpy.data.materials:
        mat = bpy.data.materials[name]
    else:
        mat = bpy.data.materials.new(name)

    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (300, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (0, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    _rgba = base_rgba if base_rgba is not None else preset.get("base_rgba", (0.5, 0.5, 0.5, 1.0))
    _emit = emit_rgb if emit_rgb is not None else preset.get("emit_rgb")
    _estr = emit_str if emit_str is not None else preset.get("emit_str", 0.0)
    _rough = rough if rough is not None else preset.get("rough", 0.35)
    _metal = metal if metal is not None else preset.get("metal", 0.0)
    _alpha = alpha if alpha is not None else preset.get("alpha", 1.0)
    _coat_w = coat_weight if coat_weight is not None else preset.get("coat_weight")
    _coat_r = coat_rough if coat_rough is not None else preset.get("coat_rough")

    if image is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.location = (-320, 120)
        tex.image = image
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = (
            _rgba[0], _rgba[1], _rgba[2], _rgba[3] if len(_rgba) >= 4 else 1.0
        )

    bsdf.inputs["Roughness"].default_value = float(_rough)
    bsdf.inputs["Metallic"].default_value = float(_metal)
    bsdf.inputs["Alpha"].default_value = float(_alpha)
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = 0.0
    if _coat_w is not None and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = float(_coat_w)
    if _coat_r is not None and "Coat Roughness" in bsdf.inputs:
        bsdf.inputs["Coat Roughness"].default_value = float(_coat_r)

    if emit_image is not None:
        etex = nt.nodes.new("ShaderNodeTexImage")
        etex.location = (-320, -160)
        etex.image = emit_image
        nt.links.new(etex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = float(_estr)
    elif _emit is not None:
        bsdf.inputs["Emission Color"].default_value = (_emit[0], _emit[1], _emit[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = float(_estr)

    if hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND" if _alpha < 0.99 else "OPAQUE"

    strip_transmission(mat)
    return mat


def get_base_color_image(mat: bpy.types.Material | None) -> bpy.types.Image | None:
    """Returns the primary Base Color image texture linked to a Principled BSDF."""
    if not mat or not getattr(mat, "use_nodes", False) or not mat.node_tree:
        return None
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return None
    inp = bsdf.inputs.get("Base Color")
    if not inp or not inp.is_linked:
        return None
    visited = set()
    stack = [inp.links[0].from_node]
    while stack:
        node = stack.pop()
        if node in visited:
            continue
        visited.add(node)
        if node.type == "TEX_IMAGE" and node.image and node.image.size[0] > 0:
            return node.image
        for ni in node.inputs:
            if ni.is_linked:
                stack.append(ni.links[0].from_node)
    return None


def get_base_color_rgba(mat: bpy.types.Material | None, fallback=(0.5, 0.5, 0.5, 1.0)) -> tuple[float, float, float, float]:
    """Returns flat Base Color RGBA from a material's Principled BSDF."""
    if not mat or not getattr(mat, "use_nodes", False) or not mat.node_tree:
        return fallback
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if not bsdf:
        return fallback
    inp = bsdf.inputs.get("Base Color")
    if not inp:
        return fallback
    val = inp.default_value
    return (float(val[0]), float(val[1]), float(val[2]), float(val[3]))


# ---------------------------------------------------------------------------
# Pure-NumPy image resizing & atlas helpers (NO PIL/Pillow)
# ---------------------------------------------------------------------------

def _bilinear_resize_np(src: np.ndarray, out_h: int, out_w: int) -> np.ndarray:
    """Box-prefiltered bilinear resize for (H, W, 4) float32 arrays."""
    in_h, in_w, ch = src.shape
    if in_h == out_h and in_w == out_w:
        return src.copy()

    # Step down by exact 2x box averages first when heavily downsampling to prevent aliasing
    cur = src
    cur_h, cur_w = in_h, in_w
    while cur_h >= out_h * 2 and cur_w >= out_w * 2:
        eh = (cur_h // 2) * 2
        ew = (cur_w // 2) * 2
        cur = cur[:eh, :ew].reshape(eh // 2, 2, ew // 2, 2, ch).mean(axis=(1, 3))
        cur_h, cur_w = cur.shape[0], cur.shape[1]

    if cur_h == out_h and cur_w == out_w:
        return np.ascontiguousarray(cur, dtype=np.float32)

    ys = np.linspace(0.0, cur_h - 1, out_h, dtype=np.float32)
    xs = np.linspace(0.0, cur_w - 1, out_w, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, cur_h - 1)
    x1 = np.minimum(x0 + 1, cur_w - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]

    top = cur[y0][:, x0] * (1.0 - wx) + cur[y0][:, x1] * wx
    bot = cur[y1][:, x0] * (1.0 - wx) + cur[y1][:, x1] * wx
    out = top * (1.0 - wy) + bot * wy
    return np.ascontiguousarray(np.clip(out, 0.0, 1.0), dtype=np.float32)


def sample_image_rgba(img: bpy.types.Image, out_w: int, out_h: int) -> np.ndarray:
    """Resamples a Blender image to (out_h, out_w, 4) float32 RGBA in [0, 1]."""
    iw, ih = int(img.size[0]), int(img.size[1])
    if iw <= 0 or ih <= 0:
        return np.ones((out_h, out_w, 4), dtype=np.float32)
    buf = np.empty(iw * ih * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    src = buf.reshape((ih, iw, 4))
    return _bilinear_resize_np(src, out_h, out_w)


def _image_has_meaningful_alpha(img: bpy.types.Image, rgba: np.ndarray) -> bool:
    if rgba.shape[2] < 4:
        return False
    return bool(np.min(rgba[:, :, 3]) < 0.985)


def resize_all_images_numpy(
    max_px: int = 1024,
    images: list[bpy.types.Image] | None = None,
    pack: bool = True,
) -> dict[str, tuple[tuple[int, int], tuple[int, int]]]:
    """Bilinearly downsamples Blender images to max dimension <= max_px using numpy.

    Respects Blender 5.3.1 rule: sets img.colorspace_settings.name BEFORE
    img.pixels.foreach_set(...). Returns {img.name: ((old_w, old_h), (new_w, new_h))}.
    """
    targets = list(images) if images is not None else list(bpy.data.images)
    report: dict[str, tuple[tuple[int, int], tuple[int, int]]] = {}

    for img in targets:
        if img is None or img.type in ("RENDER_RESULT", "COMPOSITING"):
            continue
        iw, ih = int(img.size[0]), int(img.size[1])
        if iw <= 0 or ih <= 0:
            continue
        if max(iw, ih) <= max_px:
            if pack and not img.packed_file and img.filepath:
                try:
                    img.pack()
                except Exception:
                    pass
            continue

        ratio = float(max_px) / float(max(iw, ih))
        new_w = max(1, int(round(iw * ratio)))
        new_h = max(1, int(round(ih * ratio)))

        orig_cs = img.colorspace_settings.name
        orig_alpha_mode = img.alpha_mode

        buf = np.empty(iw * ih * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        src = buf.reshape((ih, iw, 4))
        dst = _bilinear_resize_np(src, new_h, new_w)

        img.unpack(method="REMOVE") if img.packed_file else None
        img.scale(new_w, new_h)
        # Re-read buffer if Blender's packed scale left a stale size; fallback to fresh image
        if len(img.pixels) != new_w * new_h * 4:
            new_img = bpy.data.images.new(img.name + "_resized", width=new_w, height=new_h, alpha=True)
            new_img.colorspace_settings.name = orig_cs
            new_img.alpha_mode = orig_alpha_mode
            new_img.pixels.foreach_set(dst.ravel())
            new_img.update()
            if pack:
                try:
                    new_img.pack()
                except Exception:
                    pass
            # Repoint every image texture node referencing old image
            for mat in bpy.data.materials:
                if getattr(mat, "use_nodes", False) and mat.node_tree:
                    for n in mat.node_tree.nodes:
                        if n.type == "TEX_IMAGE" and n.image == img:
                            n.image = new_img
            report[img.name] = ((iw, ih), (new_w, new_h))
            continue
        # CRITICAL Blender 5.3.1 rule: set colorspace BEFORE pixels.foreach_set!
        img.colorspace_settings.name = orig_cs
        img.alpha_mode = orig_alpha_mode
        img.pixels.foreach_set(dst.ravel())
        img.update()
        if pack:
            try:
                img.pack()
            except Exception:
                pass
        report[img.name] = ((iw, ih), (new_w, new_h))

    return report


def build_grid_atlas(
    name: str,
    size: int,
    grid_n: int,
    tiles: list[tuple[str, bpy.types.Image | None, tuple[float, float, float, float]]],
    rough: float = 0.42,
    metal: float = 0.25,
    pad_px: int = 2,
) -> tuple[bpy.types.Material, dict[str, tuple[float, float, float, float]]]:
    """Packs tiles into a grid_n x grid_n sRGB atlas image + Principled BSDF material.

    Each tile tuple is (key, optional_blender_image, fallback_rgba).
    Returns (material, {key: (u0, v0, u1, v1)}).
    """
    tile_px = max(4, size // grid_n)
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
        if img is not None and img.size[0] > 0 and img.size[1] > 0:
            patch = sample_image_rgba(img, tile_px, tile_px)
        else:
            patch = np.empty((tile_px, tile_px, 4), dtype=np.float32)
            patch[:, :] = np.array(
                (rgba[0], rgba[1], rgba[2], rgba[3] if len(rgba) >= 4 else 1.0),
                dtype=np.float32,
            )
        canvas[y0:y0 + tile_px, x0:x0 + tile_px] = patch
        pad = float(pad_px) / float(size)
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

    mat = make_standard_mat(
        name,
        base_rgba=(1.0, 1.0, 1.0, 1.0),
        rough=rough,
        metal=metal,
        alpha=1.0,
        image=atlas_img,
        reuse=False,
    )
    nt = mat.node_tree
    for n in nt.nodes:
        if n.type == "TEX_IMAGE":
            n.extension = "CLIP"
    return mat, uv_rects


def remap_obj_uv_to_rect(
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
        lis = poly.loop_indices
        if not lis:
            continue
        if wrap_per_face:
            inv_n = 1.0 / len(lis)
            avg_u = sum(uvl.data[li].uv.x for li in lis) * inv_n
            avg_v = sum(uvl.data[li].uv.y for li in lis) * inv_n
            su = math.floor(avg_u)
            sv = math.floor(avg_v)
        else:
            su = 0.0
            sv = 0.0
        for li in lis:
            u = max(0.0, min(1.0, uvl.data[li].uv.x - su))
            v = max(0.0, min(1.0, uvl.data[li].uv.y - sv))
            uvl.data[li].uv = (u0 + u * du, v0 + v * dv)


# ---------------------------------------------------------------------------
# Geometry, transform, grounding, splitting, joining helpers
# ---------------------------------------------------------------------------

def world_bbox(objs: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    """Computes combined world-space AABB (min, max) over mesh objects."""
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    found = False
    for o in objs:
        if o is None or o.type != "MESH" or not o.data or len(o.data.vertices) == 0:
            continue
        wm = o.matrix_world
        for c in o.bound_box:
            wc = wm @ Vector(c)
            mn.x = min(mn.x, wc.x)
            mn.y = min(mn.y, wc.y)
            mn.z = min(mn.z, wc.z)
            mx.x = max(mx.x, wc.x)
            mx.y = max(mx.y, wc.y)
            mx.z = max(mx.z, wc.z)
        found = True
    if not found:
        return Vector((0.0, 0.0, 0.0)), Vector((0.0, 0.0, 0.0))
    return mn, mx


def bake_world_transforms(
    collection: bpy.types.Collection | None = None,
    keep_names: bool = True,
) -> list[bpy.types.Object]:
    """Bakes world matrices into mesh vertices and removes parent empties.

    Handles Sketchfab GLBs with nested 0.01/100 scale hierarchies cleanly.
    """
    col = collection or bpy.context.scene.collection
    bpy.context.view_layer.update()
    meshes = [o for o in list(bpy.data.objects) if o.type == "MESH"]
    baked: list[bpy.types.Object] = []

    for o in meshes:
        if len(o.data.vertices) == 0:
            continue
        orig_name = o.name
        world_m = o.matrix_world.copy()
        me = o.data.copy()
        me.transform(world_m)
        # Ensure consistent winding if mirrored transform (negative determinant)
        if world_m.determinant() < 0.0:
            bm = bmesh.new()
            bm.from_mesh(me)
            bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
            bm.to_mesh(me)
            bm.free()
        me.update()
        no = bpy.data.objects.new(orig_name + "_baked", me)
        no["_orig_name"] = orig_name
        col.objects.link(no)
        baked.append(no)

    baked_set = set(baked)
    for o in list(bpy.data.objects):
        if o not in baked_set:
            bpy.data.objects.remove(o, do_unlink=True)

    if keep_names:
        for o in baked:
            o.name = o.pop("_orig_name")
    else:
        for o in baked:
            if "_orig_name" in o:
                del o["_orig_name"]

    bpy.context.view_layer.update()
    return baked


def ground_and_center_objects(
    objs: list[bpy.types.Object],
    target_length_m: float,
    source_forward: str = "-Y",
    ground_z: float = 0.0,
) -> tuple[Vector, Vector, Vector, float]:
    """Orients objs to Blender -Y forward (+Z glTF), scales to target_length_m,
    centers X/Y at 0, and grounds lowest point flush at Z = ground_z.

    source_forward: direction the raw nose currently faces in Blender Z-up
      ('-Y', '+Y', '+X', '-X').
    Returns (dims, mn, mx, scale_factor).
    """
    meshes = [o for o in objs if o is not None and o.type == "MESH" and len(o.data.vertices) > 0]
    if not meshes:
        raise ValueError("ground_and_center_objects received no non-empty meshes")

    rot_map = {
        "-Y": 0.0,
        "+Y": math.pi,
        "+X": -math.pi * 0.5,
        "-X": math.pi * 0.5,
    }
    if source_forward not in rot_map:
        raise ValueError(f"Unsupported source_forward={source_forward!r}; use -Y/+Y/+X/-X")
    yaw = rot_map[source_forward]
    if abs(yaw) > 1e-6:
        mat_rot = Matrix.Rotation(yaw, 4, "Z")
        for o in meshes:
            o.data.transform(mat_rot)
            o.data.update()
    bpy.context.view_layer.update()

    mn, mx = world_bbox(meshes)
    cur_len = max(1e-5, mx.y - mn.y)
    scale_factor = float(target_length_m) / cur_len
    center_xy = Vector(((mn.x + mx.x) * 0.5, (mn.y + mx.y) * 0.5, 0.0))
    mat_norm = Matrix.Scale(scale_factor, 4) @ Matrix.Translation(-center_xy)
    for o in meshes:
        o.data.transform(mat_norm)
        o.data.update()
    bpy.context.view_layer.update()

    mn2, mx2 = world_bbox(meshes)
    mat_lift = Matrix.Translation((0.0, 0.0, ground_z - mn2.z))
    for o in meshes:
        o.data.transform(mat_lift)
        o.data.update()
    bpy.context.view_layer.update()

    mn3, mx3 = world_bbox(meshes)
    dims = mx3 - mn3
    return dims, mn3, mx3, scale_factor


def set_origin_to_world_point(obj: bpy.types.Object, pt: Vector | tuple[float, float, float]) -> None:
    """Moves obj's local origin to world-space point pt without moving its geometry."""
    piv = Vector((float(pt[0]), float(pt[1]), float(pt[2])))
    # Bake current object transform first if non-identity
    wm = obj.matrix_world.copy()
    if (wm - Matrix.Identity(4)).to_translation().length > 1e-7 or wm.to_3x3() != Matrix.Identity(3):
        obj.data.transform(wm)
        obj.matrix_world = Matrix.Identity(4)
    for v in obj.data.vertices:
        v.co -= piv
    obj.data.update()
    obj.location = piv


def set_single_material(obj: bpy.types.Object, mat: bpy.types.Material) -> None:
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    for p in obj.data.polygons:
        p.material_index = 0


def split_mesh_by_predicate(
    obj: bpy.types.Object,
    groups: dict[str, callable],
    collection: bpy.types.Collection | None = None,
) -> dict[str, bpy.types.Object]:
    """Splits a world-baked mesh object into separate objects by face-center predicate."""
    col = collection or bpy.context.scene.collection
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
        col.objects.link(new_obj)
        created[gname] = new_obj

    bm_src.free()
    return created


def split_mesh_by_material(
    obj: bpy.types.Object,
    collection: bpy.types.Collection | None = None,
) -> list[bpy.types.Object]:
    """Splits a multi-material mesh into single-material objects preserving names/UVs."""
    col = collection or bpy.context.scene.collection
    mats = list(obj.data.materials)
    if len(mats) <= 1:
        return [obj]

    used_indices = sorted({p.material_index for p in obj.data.polygons if p.material_index < len(mats)})
    if len(used_indices) <= 1:
        return [obj]

    wm = obj.matrix_world.copy()
    bm_src = bmesh.new()
    bm_src.from_mesh(obj.data)
    bm_src.transform(wm)
    bm_src.faces.ensure_lookup_table()

    out: list[bpy.types.Object] = []
    for mi in used_indices:
        bm = bm_src.copy()
        bm.faces.ensure_lookup_table()
        del_faces = [f for f in bm.faces if f.material_index != mi]
        if del_faces:
            bmesh.ops.delete(bm, geom=del_faces, context="FACES")
        loose = [v for v in bm.verts if not v.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="VERTS")
        if len(bm.faces) == 0:
            bm.free()
            continue
        for f in bm.faces:
            f.material_index = 0
        m = mats[mi]
        mname = m.name if m else f"mat{mi}"
        me = bpy.data.meshes.new(f"{obj.name}__{mname}")
        bm.to_mesh(me)
        bm.free()
        if m:
            me.materials.append(m)
        no = bpy.data.objects.new(f"{obj.name}__{mname}", me)
        col.objects.link(no)
        out.append(no)

    bm_src.free()
    return out


def join_objects(objs: list[bpy.types.Object], name: str) -> bpy.types.Object | None:
    """Joins mesh objects cleanly with unified UVMap layer name."""
    valid = [o for o in objs if o is not None and o.name in bpy.data.objects and o.type == "MESH"]
    if not valid:
        return None
    if len(valid) == 1:
        valid[0].name = name
        return valid[0]
    bpy.ops.object.select_all(action="DESELECT")
    for o in valid:
        if not o.data.uv_layers:
            o.data.uv_layers.new(name="UVMap")
        else:
            o.data.uv_layers[0].name = "UVMap"
            o.data.uv_layers.active_index = 0
        o.select_set(True)
    bpy.context.view_layer.objects.active = valid[0]
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = name
    return joined


def count_tris(objs: list[bpy.types.Object]) -> int:
    total = 0
    for o in objs:
        if o is None or o.type != "MESH" or not o.data:
            continue
        for p in o.data.polygons:
            total += max(1, len(p.vertices) - 2)
    return total


def count_primitives(objs: list[bpy.types.Object]) -> int:
    total = 0
    for o in objs:
        if o is None or o.type != "MESH" or not o.data:
            continue
        used = {p.material_index for p in o.data.polygons}
        total += max(1, len(used)) if len(o.data.polygons) > 0 else 0
    return total


def decimate_mesh(obj: bpy.types.Object, target_tris: int) -> int:
    """Applies a COLLAPSE decimate modifier to reduce obj to <= target_tris."""
    cur_tris = count_tris([obj])
    if cur_tris <= target_tris or cur_tris <= 0:
        return cur_tris
    ratio = max(0.02, min(0.99, float(target_tris) / float(cur_tris)))
    mod = obj.modifiers.new(name="DecimateLOD", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = ratio
    mod.use_collapse_triangulate = True
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return count_tris([obj])


def purge_orphans() -> None:
    for block in (bpy.data.materials, bpy.data.images, bpy.data.meshes):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


# ---------------------------------------------------------------------------
# Traffic LOD builder (<= 3 primitives: LOD_Body, LOD_Headlights, LOD_Taillights)
# ---------------------------------------------------------------------------

def _classify_lod_role(mat_name: str, obj_name: str) -> str:
    mn = (mat_name or "").lower()
    on = (obj_name or "").lower()
    if "mat_veh_headlight" in mn or "headlight" in on or mn == "light":
        return "headlight"
    if "mat_veh_taillight" in mn or "taillight" in on or "red_glass" in mn or "brake" in mn:
        return "taillight"
    return "body"


def _exact_vertex_bbox(objs: list[bpy.types.Object]) -> tuple[Vector, Vector]:
    """Computes exact world-space AABB from vertices (immune to stale bound_box)."""
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    found = False
    for o in objs:
        if o is None or o.type != "MESH" or not o.data or len(o.data.vertices) == 0:
            continue
        wm = o.matrix_world
        for v in o.data.vertices:
            wc = wm @ v.co
            mn.x = min(mn.x, wc.x)
            mn.y = min(mn.y, wc.y)
            mn.z = min(mn.z, wc.z)
            mx.x = max(mx.x, wc.x)
            mx.y = max(mx.y, wc.y)
            mx.z = max(mx.z, wc.z)
            found = True
    if not found:
        return Vector((0.0, 0.0, 0.0)), Vector((0.0, 0.0, 0.0))
    return mn, mx


def _ensure_single_uvmap(obj: bpy.types.Object) -> None:
    """Keeps strictly ONE UV layer named 'UVMap' so joins/atlas remaps never collide."""
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name="UVMap")
        return
    keep_idx = max(0, min(len(me.uv_layers) - 1, me.uv_layers.active_index))
    keep_name = me.uv_layers[keep_idx].name
    for uvl in list(me.uv_layers):
        if uvl.name != keep_name:
            me.uv_layers.remove(uvl)
    me.uv_layers[0].name = "UVMap"
    me.uv_layers.active_index = 0


def _weld_vertices_for_lod(obj: bpy.types.Object, dist: float = 0.002) -> None:
    """Welds split seam vertices so COLLAPSE decimation keeps panels watertight."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=dist)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def _classify_body_subrole(mat_name: str, obj_name: str) -> str:
    s = f"{mat_name} {obj_name}".lower()
    if "wheel" in s or "tire" in s or "tyre" in s or "rim" in s:
        return "wheel"
    if "glass" in s or "window" in s:
        return "glass"
    if "paint" in s or "livery" in s or "body" in s or "red" in s or "silver" in s:
        return "paint"
    return "trim"


def build_traffic_lod(
    root_objs: list[bpy.types.Object],
    lod_glb_path: str,
    max_tris: int = 8500,
    max_tex_px: int = 512,
    draco_level: int = 6,
    image_format: str = "JPEG",
    ground_z: float = 0.0,
) -> dict:
    """Builds a standalone <= 3-primitive traffic LOD .glb without mutating root_objs.

    Exports:
      - LOD_Body (single-material atlas of all non-emitter materials, per-part welded & decimated)
      - LOD_Headlights (single mat_veh_headlight material)
      - LOD_Taillights (single mat_veh_taillight material)
    Guaranteed: +Z glTF forward, grounded Y=0, single UVMap per mesh, ZERO KHR_materials_transmission.
    """
    os.makedirs(os.path.dirname(os.path.abspath(lod_glb_path)), exist_ok=True)
    bpy.context.view_layer.update()

    # Collect all mesh objects (accepting empties/roots with children too)
    seen: set[int] = set()
    src_meshes: list[bpy.types.Object] = []

    def _walk(o: bpy.types.Object):
        if o is None or o.as_pointer() in seen:
            return
        seen.add(o.as_pointer())
        if o.type == "MESH" and o.data and len(o.data.polygons) > 0:
            src_meshes.append(o)
        for ch in o.children:
            _walk(ch)

    for ro in root_objs:
        _walk(ro)

    if not src_meshes:
        raise ValueError(f"build_traffic_lod: no mesh objects found for {lod_glb_path}")

    # Create isolated temp collection so original scene stays untouched
    tmp_col = bpy.data.collections.new("__LOD_TEMP__")
    bpy.context.scene.collection.children.link(tmp_col)

    temp_mats: list[bpy.types.Material] = []
    temp_imgs: list[bpy.types.Image] = []

    try:
        body_parts: list[bpy.types.Object] = []
        head_parts: list[bpy.types.Object] = []
        tail_parts: list[bpy.types.Object] = []

        # Duplicate + bake world transform + split multi-material meshes into single-mat chunks
        for so in src_meshes:
            me_copy = so.data.copy()
            wm = so.matrix_world.copy()
            me_copy.transform(wm)
            if wm.determinant() < 0.0:
                bm = bmesh.new()
                bm.from_mesh(me_copy)
                bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
                bm.to_mesh(me_copy)
                bm.free()
            dup = bpy.data.objects.new(f"__lod_{so.name}", me_copy)
            dup.matrix_world = Matrix.Identity(4)
            tmp_col.objects.link(dup)

            if len(dup.data.materials) > 1:
                pieces = split_mesh_by_material(dup, tmp_col)
                bpy.data.objects.remove(dup, do_unlink=True)
            else:
                pieces = [dup]

            for pc in pieces:
                _ensure_single_uvmap(pc)
                mat = pc.data.materials[0] if pc.data.materials else None
                mname = mat.name if mat else ""
                role = _classify_lod_role(mname, so.name)
                if role == "headlight":
                    head_parts.append(pc)
                elif role == "taillight":
                    tail_parts.append(pc)
                else:
                    body_parts.append(pc)

        # Build single-material atlas for LOD_Body so it exports as EXACTLY 1 primitive
        unique_mats: list[bpy.types.Material | None] = []
        seen_mat_names: set[str] = set()
        for bp in body_parts:
            m = bp.data.materials[0] if bp.data.materials else None
            key = m.name if m else "__default__"
            if key not in seen_mat_names:
                seen_mat_names.add(key)
                unique_mats.append(m)

        # Cap atlas tiles at 16 (4x4); prioritize textured and largest-face-count materials
        mat_tri_weight: dict[str, int] = {}
        for bp in body_parts:
            m = bp.data.materials[0] if bp.data.materials else None
            key = m.name if m else "__default__"
            mat_tri_weight[key] = mat_tri_weight.get(key, 0) + count_tris([bp])

        unique_mats.sort(
            key=lambda m: (
                1 if get_base_color_image(m) is not None else 0,
                mat_tri_weight.get(m.name if m else "__default__", 0),
            ),
            reverse=True,
        )

        # Reserve modest tri budgets for headlights/taillights and allocate body budget by role
        light_tris = count_tris(head_parts) + count_tris(tail_parts)
        head_budget = min(count_tris(head_parts), max(200, int(max_tris * 0.08))) if head_parts else 0
        tail_budget = min(count_tris(tail_parts), max(200, int(max_tris * 0.08))) if tail_parts else 0
        body_budget = max(800, max_tris - (head_budget + tail_budget if light_tris > 0 else 0))

        # Per-part welding + decimation BEFORE atlas UV remapping and BEFORE joining
        role_shares = {"paint": 0.42, "trim": 0.24, "wheel": 0.24, "glass": 0.10}
        by_subrole: dict[str, list[tuple[bpy.types.Object, int, bool]]] = {
            "paint": [], "trim": [], "wheel": [], "glass": []
        }
        for bp in body_parts:
            m = bp.data.materials[0] if bp.data.materials else None
            mname = m.name if m else ""
            subrole = _classify_body_subrole(mname, bp.name)
            has_img = (get_base_color_image(m) is not None) and ("glass" not in mname.lower()) and ("window" not in mname.lower())
            # Weld split seam verts gently (tighter for textured parts to protect UV seams)
            _weld_vertices_for_lod(bp, dist=0.001 if has_img else 0.0025)
            tris = count_tris([bp])
            by_subrole[subrole].append((bp, tris, has_img))

        # Redistribute unused budget from absent roles to present roles
        active_shares = {r: role_shares[r] for r, lst in by_subrole.items() if lst}
        share_sum = sum(active_shares.values()) or 1.0
        for r, lst in by_subrole.items():
            if not lst:
                continue
            role_budget = max(120, int(body_budget * (active_shares[r] / share_sum)))
            total_r_tris = sum(t for _, t, _ in lst) or 1
            for bp, tris, _has_img in lst:
                part_target = max(min(tris, 80), int(round(role_budget * (tris / total_r_tris))))
                if tris > part_target:
                    orig_mn, orig_mx = _exact_vertex_bbox([bp])
                    pre_me = bp.data.copy()
                    ratio = max(0.20, min(0.99, float(part_target) / float(tris)))
                    tol = 0.03

                    def _bbox_ok(mnv: Vector, mxv: Vector) -> bool:
                        return all(
                            mnv[i] >= orig_mn[i] - tol and mxv[i] <= orig_mx[i] + tol
                            for i in range(3)
                        )

                    def _apply_dec(target_ratio: float) -> None:
                        mod = bp.modifiers.new(name="DecimateLOD", type="DECIMATE")
                        mod.decimate_type = "COLLAPSE"
                        mod.ratio = min(0.99, target_ratio)
                        mod.use_collapse_triangulate = True
                        bpy.ops.object.select_all(action="DESELECT")
                        bp.select_set(True)
                        bpy.context.view_layer.objects.active = bp
                        bpy.ops.object.modifier_apply(modifier=mod.name)

                    _apply_dec(ratio)
                    post_mn, post_mx = _exact_vertex_bbox([bp])
                    if not _bbox_ok(post_mn, post_mx):
                        old_me = bp.data
                        bp.data = pre_me.copy()
                        if old_me.users == 0:
                            bpy.data.meshes.remove(old_me)
                        _apply_dec(max(0.30, ratio * 1.8))
                        post_mn, post_mx = _exact_vertex_bbox([bp])
                        if not _bbox_ok(post_mn, post_mx):
                            bm = bmesh.new()
                            bm.from_mesh(bp.data)
                            wm = bp.matrix_world
                            bad_verts = [
                                v for v in bm.verts
                                if any(
                                    (wm @ v.co)[i] < orig_mn[i] - tol or (wm @ v.co)[i] > orig_mx[i] + tol
                                    for i in range(3)
                                )
                            ]
                            if bad_verts:
                                bad_faces = list({f for v in bad_verts for f in v.link_faces})
                                if bad_faces:
                                    bmesh.ops.delete(bm, geom=bad_faces, context="FACES")
                                bmesh.ops.delete(bm, geom=bad_verts, context="VERTS")
                            bm.to_mesh(bp.data)
                            bm.free()
                            bp.data.update()
                    if pre_me.users == 0:
                        bpy.data.meshes.remove(pre_me)
                # Ensure smooth shading for clean car silhouettes and valid mesh topology
                bp.data.validate(verbose=False)
                for p in bp.data.polygons:
                    p.use_smooth = True

        # Fast-path: if LOD_Body has 1 textured material and no others, just clone + cap tex
        atlas_size = min(512, max(128, int(max_tex_px)))
        if len(unique_mats) == 1:
            m0 = unique_mats[0]
            src_img = get_base_color_image(m0)
            if src_img is not None:
                patch = sample_image_rgba(src_img, atlas_size, atlas_size)
                lod_img = bpy.data.images.new("__lod_body_img__", width=atlas_size, height=atlas_size, alpha=False)
                lod_img.colorspace_settings.name = "sRGB"
                lod_img.pixels.foreach_set(patch.ravel())
                lod_img.pack()
                temp_imgs.append(lod_img)
                lod_body_mat = make_standard_mat("__mat_lod_body__", rough=0.38, metal=0.28, image=lod_img, reuse=False)
            else:
                rgba = get_base_color_rgba(m0, (0.45, 0.45, 0.48, 1.0))
                lod_body_mat = make_standard_mat("__mat_lod_body__", base_rgba=rgba, rough=0.38, metal=0.28, reuse=False)
            lod_body_mat.use_backface_culling = False
            temp_mats.append(lod_body_mat)
            for bp in body_parts:
                _ensure_single_uvmap(bp)
                set_single_material(bp, lod_body_mat)
        else:
            max_tiles = 16
            grid_n = 1 if len(unique_mats) <= 1 else (2 if len(unique_mats) <= 4 else (3 if len(unique_mats) <= 9 else 4))
            tiles = []
            mat_to_key: dict[str, str] = {}
            mat_is_solid: dict[str, bool] = {}

            for i, m in enumerate(unique_mats[:max_tiles]):
                key = m.name if m else "__default__"
                img = get_base_color_image(m)
                rgba = get_base_color_rgba(m, (0.25, 0.25, 0.28, 1.0))
                # Darken glass tiles so windows look crisp in the opaque LOD atlas
                if "glass" in key.lower() or "window" in key.lower():
                    rgba = (0.06, 0.09, 0.13, 1.0)
                    img = None
                tiles.append((key, img, rgba))
                mat_to_key[key] = key
                mat_is_solid[key] = img is None

            lod_body_mat, rects = build_grid_atlas(
                "__mat_lod_body__",
                size=atlas_size,
                grid_n=grid_n,
                tiles=tiles,
                rough=0.38,
                metal=0.28,
            )
            lod_body_mat.use_backface_culling = False
            temp_mats.append(lod_body_mat)
            for n in lod_body_mat.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image:
                    temp_imgs.append(n.image)

            fallback_key = tiles[0][0]
            for bp in body_parts:
                _ensure_single_uvmap(bp)
                m = bp.data.materials[0] if bp.data.materials else None
                key = m.name if m else "__default__"
                tkey = mat_to_key.get(key, fallback_key)
                # Remap single UVMap AFTER decimation so no triangle ever bleeds across tiles!
                remap_obj_uv_to_rect(bp, rects[tkey], solid_center=mat_is_solid.get(tkey, True), wrap_per_face=True)
                set_single_material(bp, lod_body_mat)

        # Build LOD_Body, LOD_Headlights, LOD_Taillights (max 3 primitives total!)
        exported_objs: list[bpy.types.Object] = []

        lod_body = join_objects(body_parts, "LOD_Body")
        if lod_body:
            _ensure_single_uvmap(lod_body)
            set_single_material(lod_body, lod_body_mat)
            exported_objs.append(lod_body)

        if head_parts:
            lod_head_mat = make_standard_mat(
                "__mat_lod_headlight__",
                base_rgba=(0.95, 0.96, 1.0, 1.0),
                emit_rgb=(1.0, 0.97, 0.88),
                emit_str=2.6,
                rough=0.10,
                metal=0.05,
                alpha=1.0,
                reuse=False,
            )
            lod_head_mat.use_backface_culling = False
            temp_mats.append(lod_head_mat)
            for hp in head_parts:
                _ensure_single_uvmap(hp)
                _weld_vertices_for_lod(hp, dist=0.001)
            lod_head = join_objects(head_parts, "LOD_Headlights")
            if lod_head:
                if head_budget > 0 and count_tris([lod_head]) > head_budget:
                    decimate_mesh(lod_head, head_budget)
                _ensure_single_uvmap(lod_head)
                set_single_material(lod_head, lod_head_mat)
                exported_objs.append(lod_head)

        if tail_parts:
            lod_tail_mat = make_standard_mat(
                "__mat_lod_taillight__",
                base_rgba=(0.82, 0.04, 0.04, 1.0),
                emit_rgb=(1.0, 0.05, 0.04),
                emit_str=1.6,
                rough=0.12,
                metal=0.05,
                alpha=1.0,
                reuse=False,
            )
            lod_tail_mat.use_backface_culling = False
            temp_mats.append(lod_tail_mat)
            for tp in tail_parts:
                _ensure_single_uvmap(tp)
                _weld_vertices_for_lod(tp, dist=0.001)
            lod_tail = join_objects(tail_parts, "LOD_Taillights")
            if lod_tail:
                if tail_budget > 0 and count_tris([lod_tail]) > tail_budget:
                    decimate_mesh(lod_tail, tail_budget)
                _ensure_single_uvmap(lod_tail)
                set_single_material(lod_tail, lod_tail_mat)
                exported_objs.append(lod_tail)

        # Ground LOD flush at Z = ground_z using exact vertex min.z
        bpy.context.view_layer.update()
        mn, _mx = _exact_vertex_bbox(exported_objs)
        if abs(mn.z - ground_z) > 1e-4:
            lift = Matrix.Translation((0.0, 0.0, ground_z - mn.z))
            for eo in exported_objs:
                eo.data.transform(lift)
                eo.data.update()

        # Final safety: strip transmission on all LOD materials
        for m in temp_mats:
            strip_transmission(m)

        tri_count = count_tris(exported_objs)
        prim_count = count_primitives(exported_objs)
        assert prim_count <= 3, f"LOD exceeded 3 primitives: {prim_count}"

        # Rename internal LOD materials cleanly right before export & validate meshes
        for eo in exported_objs:
            eo.data.validate(verbose=False)
            eo.data.update()
            if eo.name == "LOD_Headlights" and eo.data.materials:
                eo.data.materials[0].name = "mat_veh_headlight"
            elif eo.name == "LOD_Taillights" and eo.data.materials:
                eo.data.materials[0].name = "mat_veh_taillight"

        bpy.ops.object.select_all(action="DESELECT")
        for eo in exported_objs:
            eo.select_set(True)
        bpy.context.view_layer.objects.active = exported_objs[0]

        size_mb = export_vehicle_glb(
            lod_glb_path,
            draco_level=draco_level,
            image_format=image_format,
            use_selection=True,
        )

        return {
            "path": lod_glb_path,
            "sizeMB": round(size_mb, 3),
            "primCount": prim_count,
            "triCount": tri_count,
        }
    finally:
        # Remove every temporary object, collection, material, and image
        for o in list(tmp_col.objects):
            me = o.data if o.type == "MESH" else None
            bpy.data.objects.remove(o, do_unlink=True)
            if me and me.users == 0:
                bpy.data.meshes.remove(me)
        bpy.data.collections.remove(tmp_col)
        for m in temp_mats:
            if m and m.name in bpy.data.materials and m.users == 0:
                bpy.data.materials.remove(m)
        for im in temp_imgs:
            if im and im.name in bpy.data.images and im.users == 0:
                bpy.data.images.remove(im)


# ---------------------------------------------------------------------------
# GLB export & binary JSON inspection (transmission check!)
# ---------------------------------------------------------------------------

def read_glb_json(glb_path: str) -> dict:
    """Reads the JSON chunk from a binary glTF (.glb) file."""
    with open(glb_path, "rb") as f:
        header = f.read(12)
        if len(header) < 12:
            raise ValueError(f"Truncated GLB header: {glb_path}")
        magic, _version, _length = struct.unpack("<4sII", header)
        if magic != b"glTF":
            raise ValueError(f"Not a valid GLB file: {glb_path}")
        chunk_header = f.read(8)
        chunk_len, chunk_type = struct.unpack("<II", chunk_header)
        if chunk_type != 0x4E4F534A:  # 'JSON'
            raise ValueError(f"First GLB chunk is not JSON: {glb_path}")
        data = f.read(chunk_len)
    return json.loads(data.decode("utf-8"))


def assert_glb_no_transmission(glb_path: str) -> None:
    """Asserts that KHR_materials_transmission is completely absent from the GLB."""
    doc = read_glb_json(glb_path)
    used_exts = doc.get("extensionsUsed", [])
    req_exts = doc.get("extensionsRequired", [])
    if "KHR_materials_transmission" in used_exts or "KHR_materials_transmission" in req_exts:
        raise AssertionError(f"KHR_materials_transmission found in extensions of {glb_path}!")
    for mat in doc.get("materials", []):
        if "KHR_materials_transmission" in mat.get("extensions", {}):
            raise AssertionError(
                f"KHR_materials_transmission found on material '{mat.get('name')}' in {glb_path}!"
            )


def export_vehicle_glb(
    filepath: str,
    draco_level: int = 6,
    image_format: str = "JPEG",
    use_selection: bool = True,
    pos_quant: int = 20,
    norm_quant: int = 12,
    uv_quant: int = 14,
) -> float:
    """Strips transmission everywhere, exports Draco Y-up GLB, verifies zero transmission.

    Returns exported file size in MB.
    """
    os.makedirs(os.path.dirname(os.path.abspath(filepath)), exist_ok=True)
    strip_transmission_all()

    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        use_selection=use_selection,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_unused_textures=False,
        export_image_format=image_format,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=draco_level,
        export_draco_position_quantization=pos_quant,
        export_draco_normal_quantization=norm_quant,
        export_draco_texcoord_quantization=uv_quant,
    )

    assert_glb_no_transmission(filepath)
    return os.path.getsize(filepath) / (1024 * 1024)


# ---------------------------------------------------------------------------
# Metadata JSON writer (matches vehicles_manifest.json entry schema)
# ---------------------------------------------------------------------------

def _r4(vec) -> list[float]:
    return [round(float(v), 4) for v in vec]


def write_vehicle_meta(
    vehicle_id: str,
    name: str,
    short_name: str,
    category: str,
    milestone: int,
    glb_url: str,
    size_mb: float,
    prim_count: int,
    dims_blender: Vector | tuple[float, float, float],
    wheel_pivots_bl: dict[str, Vector],
    wheel_radii: dict[str, float],
    anchors_bl: dict[str, tuple[float, float, float]],
    lod_url: str | None = None,
    lod_size_mb: float | None = None,
    lod_prim_count: int | None = None,
    tri_count: int | None = None,
    lod_tri_count: int | None = None,
    max_wheel_hub_error_m: float | None = None,
    out_path: str | None = None,
    extra: dict | None = None,
) -> str:
    """Writes public/assets/vehicles/meta_<id>.json matching vehicles_manifest.json schema."""
    fl = Vector(wheel_pivots_bl["FL"])
    fr = Vector(wheel_pivots_bl["FR"])
    rl = Vector(wheel_pivots_bl["RL"])
    rr = Vector(wheel_pivots_bl["RR"])

    wheelbase = round(abs(rl.y - fl.y), 4)
    front_track = round(abs(fl.x - fr.x), 4)
    rear_track = round(abs(rl.x - rr.x), 4)
    avg_track = round((front_track + rear_track) * 0.5, 4)
    avg_radius = round(sum(float(v) for v in wheel_radii.values()) / max(1, len(wheel_radii)), 4)

    wheel_hubs_gltf = {
        k: _r4(blender_to_three(p[0], p[1], p[2]))
        for k, p in wheel_pivots_bl.items()
    }
    anchors_gltf = {
        k.replace("Cam_", "").lower(): _r4(blender_to_three(v[0], v[1], v[2]))
        for k, v in anchors_bl.items()
    }

    entry: dict = {
        "id": vehicle_id,
        "name": name,
        "shortName": short_name,
        "category": category,
        "ready": True,
        "milestone": int(milestone),
        "forwardAxis": "+Z",
        "glbUrl": glb_url,
        "sizeMB": round(float(size_mb), 3),
        "primitiveCount": int(prim_count),
        "dimensionsM": {
            "width": round(float(dims_blender[0]), 4),
            "length": round(float(dims_blender[1]), 4),
            "height": round(float(dims_blender[2]), 4),
        },
        "wheelbaseM": wheelbase,
        "trackWidthM": avg_track,
        "frontTrackWidthM": front_track,
        "rearTrackWidthM": rear_track,
        "wheelRadiusM": avg_radius,
        "wheelRadiiM": {k: round(float(v), 4) for k, v in wheel_radii.items()},
        "wheelHubsGltf": wheel_hubs_gltf,
        "cameraAnchorsGltf": anchors_gltf,
    }
    if lod_url is not None:
        entry["lodUrl"] = lod_url
    if lod_size_mb is not None:
        entry["lodSizeMB"] = round(float(lod_size_mb), 3)
    if lod_prim_count is not None:
        entry["lodPrimitiveCount"] = int(lod_prim_count)
    if tri_count is not None:
        entry["triCount"] = int(tri_count)
    if lod_tri_count is not None:
        entry["lodTriCount"] = int(lod_tri_count)
    if max_wheel_hub_error_m is not None:
        entry["maxWheelHubErrorM"] = round(float(max_wheel_hub_error_m), 5)
    if extra:
        entry.update(extra)

    if out_path is None:
        out_path = os.path.join(PUBLIC_VEHICLES, f"meta_{vehicle_id}.json")
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(entry, f, indent=2)
    return out_path
