"""Pure Blender 5.3.1 + numpy PBR Texture Atlas Packer for LandsD Individualised buildings.

NO Pillow dependency: loads source .jpg textures via bpy.data.images.load,
bilinearly downsamples via numpy, packs into 1-2 shared 2048x2048 sRGB atlases
per chunk (preserving <= 6 draw calls/materials per chunk), and synthesizes a
subtle window-luminescence night emissive map.

CRITICAL Blender 5.3.1 quirk:
  Always set img.colorspace_settings.name BEFORE img.pixels.foreach_set(...)!
"""
from __future__ import annotations

import math
import os
from dataclasses import dataclass
from typing import Sequence

import bpy
import numpy as np

try:
    from .config import GEN_TEX_DIR
except ImportError:
    from lib.config import GEN_TEX_DIR


ATLAS_SIZE = 2048
UV_INSET = 0.01  # clamp local UVs to [0.01, 0.99] inside each atlas slot


@dataclass(frozen=True)
class AtlasSlot:
    atlas_index: int
    u0: float
    v0: float
    u1: float
    v1: float
    tile_px: int


@dataclass
class AtlasPackResult:
    slots: dict[str, AtlasSlot]
    materials: list[bpy.types.Material]
    albedo_paths: list[str]
    emissive_paths: list[str]
    tile_counts: list[int]


def _bilinear_resize(arr: np.ndarray, out_h: int, out_w: int) -> np.ndarray:
    """Fast vectorized bilinear resize for HxWxC float32 numpy array."""
    in_h, in_w, c = arr.shape
    if in_h == out_h and in_w == out_w:
        return arr
    if in_h == 0 or in_w == 0:
        return np.full((out_h, out_w, c), 0.5, dtype=np.float32)

    # Box pre-filter when downsampling strongly to avoid aliasing/moire
    work = arr
    while work.shape[0] >= out_h * 2 and work.shape[1] >= out_w * 2:
        h2 = (work.shape[0] // 2) * 2
        w2 = (work.shape[1] // 2) * 2
        work = 0.25 * (
            work[0:h2:2, 0:w2:2]
            + work[1:h2:2, 0:w2:2]
            + work[0:h2:2, 1:w2:2]
            + work[1:h2:2, 1:w2:2]
        )

    sh, sw, _ = work.shape
    ys = (np.arange(out_h, dtype=np.float32) + 0.5) * (sh / out_h) - 0.5
    xs = (np.arange(out_w, dtype=np.float32) + 0.5) * (sw / out_w) - 0.5
    ys = np.clip(ys, 0.0, max(0, sh - 1))
    xs = np.clip(xs, 0.0, max(0, sw - 1))

    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, sh - 1)
    x1 = np.minimum(x0 + 1, sw - 1)

    wy = (ys - y0).astype(np.float32)[:, None, None]
    wx = (xs - x0).astype(np.float32)[None, :, None]

    top = work[y0][:, x0] * (1.0 - wx) + work[y0][:, x1] * wx
    bot = work[y1][:, x0] * (1.0 - wx) + work[y1][:, x1] * wx
    return (top * (1.0 - wy) + bot * wy).astype(np.float32, copy=False)


def _load_image_rgb_bottom_up(path: str, tile_px: int) -> np.ndarray:
    """Loads an image via bpy.data.images, returns bottom-up float32 (tile_px, tile_px, 4)."""
    img = bpy.data.images.load(path, check_existing=False)
    try:
        img.colorspace_settings.name = "sRGB"
        w, h = img.size[0], img.size[1]
        if w <= 0 or h <= 0:
            out = np.ones((tile_px, tile_px, 4), dtype=np.float32)
            out[..., :3] = 0.62
            return out
        buf = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        rgba = buf.reshape((h, w, 4))
        rgba = _bilinear_resize(rgba, tile_px, tile_px)
        rgba[..., 3] = 1.0
        return np.clip(rgba, 0.0, 1.0)
    finally:
        bpy.data.images.remove(img)


def _synthesize_window_emissive(tile_rgba: np.ndarray, seed: int) -> np.ndarray:
    """Creates a subtle window-luminescence night emissive tile from a photographic facade tile.

    Keeps bright concrete/wall areas dark and illuminates dark glass-like window pockets
    using a deterministic room-grid modulation so HK Individualised blocks glow warmly at night.
    """
    h, w, _ = tile_rgba.shape
    rgb = tile_rgba[..., :3]
    lum = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]

    # Approximate local contrast: windows tend to be darker than surrounding facade frames
    # Fast separable blur via rolls/avg
    mean_lum = float(np.mean(lum))
    dark_mask = np.clip((mean_lum * 0.92 - lum) / max(0.10, mean_lum * 0.60), 0.0, 1.0)
    # Suppress near-black unlit voids/shadows and very saturated non-window signage/foliage
    cmax = np.max(rgb, axis=2)
    cmin = np.min(rgb, axis=2)
    sat = (cmax - cmin) / np.maximum(cmax, 1e-4)
    win_prob = dark_mask * np.clip(1.0 - sat * 1.4, 0.0, 1.0) * np.clip(lum / 0.04, 0.0, 1.0)
    # Slight vertical window-like modulation & per-room random gate (sparse, calm cinematic glow)
    rng = np.random.default_rng(seed & 0xFFFFFFFF)
    grid_y = max(4, h // 12)
    grid_x = max(4, w // 12)
    room_lit = (rng.random((grid_y, grid_x), dtype=np.float32) < 0.22).astype(np.float32)
    room_warm = rng.random((grid_y, grid_x), dtype=np.float32)
    ry = np.minimum((np.arange(h) * grid_y) // h, grid_y - 1)
    rx = np.minimum((np.arange(w) * grid_x) // w, grid_x - 1)
    lit = room_lit[ry][:, rx]
    warm = room_warm[ry][:, rx]

    # Smooth out high-frequency static pixel noise
    win_prob_smooth = 0.25 * (
        win_prob + np.roll(win_prob, 1, 0) + np.roll(win_prob, 1, 1) + np.roll(np.roll(win_prob, 1, 0), 1, 1)
    )
    intensity = np.clip(win_prob_smooth * lit * 0.58, 0.0, 0.45)
    # Mix warm tungsten (1.0, 0.80, 0.50) and soft neutral-cool fluorescent (0.78, 0.88, 0.98)
    em = np.zeros((h, w, 4), dtype=np.float32)
    em[..., 0] = intensity * (warm * 1.00 + (1.0 - warm) * 0.78)
    em[..., 1] = intensity * (warm * 0.80 + (1.0 - warm) * 0.88)
    em[..., 2] = intensity * (warm * 0.50 + (1.0 - warm) * 0.98)
    em[..., 3] = 1.0
    # Keep tiny inset border pitch black to prevent emissive bleed across atlas tiles
    if h >= 8 and w >= 8:
        em[:1, :, :3] = 0.0
        em[-1:, :, :3] = 0.0
        em[:, :1, :3] = 0.0
        em[:, -1:, :3] = 0.0
    return em


def _save_bottom_up_png(name: str, rgba_bottom_up: np.ndarray, colorspace: str = "sRGB") -> str:
    path = os.path.join(GEN_TEX_DIR, f"{name}.png")
    h, w, _ = rgba_bottom_up.shape
    old = bpy.data.images.get(name)
    if old is not None:
        bpy.data.images.remove(old)
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=False, float_buffer=False)
    # CRITICAL Blender 5.3.1 quirk: set colorspace BEFORE foreach_set!
    img.colorspace_settings.name = colorspace
    data = np.ascontiguousarray(np.clip(rgba_bottom_up, 0.0, 1.0), dtype=np.float32)
    img.pixels.foreach_set(data.ravel())
    img.update()
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    return path


def _make_atlas_material(name: str, albedo_path: str, emissive_path: str) -> bpy.types.Material:
    mat = bpy.data.materials.get(name)
    if mat is not None:
        bpy.data.materials.remove(mat)
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    mat.use_backface_culling = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 0.85
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # Albedo
    alb_img = bpy.data.images.load(albedo_path, check_existing=False)
    alb_img.colorspace_settings.name = "sRGB"
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = alb_img
    tex.extension = "EXTEND"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    # Subtle night window luminescence emissive map
    em_img = bpy.data.images.load(emissive_path, check_existing=False)
    em_img.colorspace_settings.name = "sRGB"
    etex = nt.nodes.new("ShaderNodeTexImage")
    etex.image = em_img
    etex.extension = "EXTEND"
    nt.links.new(etex.outputs["Color"], bsdf.inputs["Emission Color"])
    bsdf.inputs["Emission Strength"].default_value = 0.28

    return mat


def _choose_atlas_plan(n_textures: int, max_atlases: int = 2) -> list[tuple[int, int]]:
    """Returns list of (tile_px, capacity) for up to `max_atlases` 2048x2048 atlases.

    Prioritizes higher resolution tiles for the first (most prominent) textures while
    guaranteeing ALL textures fit within `max_atlases` draw calls.
    """
    if n_textures <= 0:
        return []
    # Single atlas cases
    if n_textures <= 64:
        return [(256, 64)]
    if n_textures <= 256:
        return [(128, 256)]
    if max_atlases <= 1:
        if n_textures <= 1024:
            return [(64, 1024)]
        return [(32, 4096)]

    # Two-atlas cases (always <= 2 materials!)
    if n_textures <= 128:
        return [(256, 64), (256, 64)]
    if n_textures <= 512:
        return [(128, 256), (128, 256)]
    if n_textures <= 1280:
        # Atlas 0: 256 hero/large textures at 128x128; Atlas 1: up to 1024 textures at 64x64
        return [(128, 256), (64, 1024)]
    if n_textures <= 2048:
        return [(64, 1024), (64, 1024)]
    if n_textures <= 5120:
        return [(64, 1024), (32, 4096)]
    return [(32, 4096), (32, 4096)]


def pack_chunk_atlases(
    chunk_id: str,
    ordered_tex_paths: Sequence[str],
    max_atlases: int = 2,
) -> AtlasPackResult:
    """Packs `ordered_tex_paths` (highest-importance first) into <= `max_atlases` 2048x2048 atlases."""
    os.makedirs(GEN_TEX_DIR, exist_ok=True)

    # Deduplicate preserving importance order
    seen: set[str] = set()
    unique_paths: list[str] = []
    for p in ordered_tex_paths:
        ap = os.path.normcase(os.path.abspath(p))
        if ap not in seen and os.path.isfile(p):
            seen.add(ap)
            unique_paths.append(p)

    plan = _choose_atlas_plan(len(unique_paths), max_atlases=max_atlases)
    slots: dict[str, AtlasSlot] = {}
    materials: list[bpy.types.Material] = []
    albedo_paths: list[str] = []
    emissive_paths: list[str] = []
    tile_counts: list[int] = []

    cursor = 0
    for a_idx, (tile_px, cap) in enumerate(plan):
        batch = unique_paths[cursor: cursor + cap]
        cursor += len(batch)
        if not batch:
            break

        grid_n = ATLAS_SIZE // tile_px
        alb_canvas = np.ones((ATLAS_SIZE, ATLAS_SIZE, 4), dtype=np.float32)
        alb_canvas[..., :3] = 0.55
        em_canvas = np.zeros((ATLAS_SIZE, ATLAS_SIZE, 4), dtype=np.float32)
        em_canvas[..., 3] = 1.0

        for s_idx, tex_path in enumerate(batch):
            gx = s_idx % grid_n
            gy = s_idx // grid_n
            x0 = gx * tile_px
            y0 = gy * tile_px
            x1 = x0 + tile_px
            y1 = y0 + tile_px

            tile = _load_image_rgb_bottom_up(tex_path, tile_px)
            alb_canvas[y0:y1, x0:x1] = tile
            em_canvas[y0:y1, x0:x1] = _synthesize_window_emissive(tile, seed=hash(os.path.basename(tex_path)))

            u0 = (x0 + tile_px * UV_INSET) / ATLAS_SIZE
            v0 = (y0 + tile_px * UV_INSET) / ATLAS_SIZE
            u1 = (x1 - tile_px * UV_INSET) / ATLAS_SIZE
            v1 = (y1 - tile_px * UV_INSET) / ATLAS_SIZE

            slots[os.path.normcase(os.path.abspath(tex_path))] = AtlasSlot(
                atlas_index=a_idx,
                u0=u0,
                v0=v0,
                u1=u1,
                v1=v1,
                tile_px=tile_px,
            )

        alb_name = f"landsd_atlas_{chunk_id}_{a_idx}_albedo"
        em_name = f"landsd_atlas_{chunk_id}_{a_idx}_emissive"
        alb_path = _save_bottom_up_png(alb_name, alb_canvas, colorspace="sRGB")
        em_path = _save_bottom_up_png(em_name, em_canvas, colorspace="sRGB")
        mat = _make_atlas_material(f"mat_landsd_atlas_{chunk_id}_{a_idx}", alb_path, em_path)

        albedo_paths.append(alb_path)
        emissive_paths.append(em_path)
        materials.append(mat)
        tile_counts.append(len(batch))
        print(
            f"[ATLAS] {chunk_id} atlas#{a_idx}: {len(batch)} tiles @ {tile_px}x{tile_px} in {ATLAS_SIZE}x{ATLAS_SIZE}",
            flush=True,
        )

    if cursor < len(unique_paths):
        print(
            f"[ATLAS] WARNING: {chunk_id} overflowed {cursor}/{len(unique_paths)} textures "
            f"(remaining mapped to closest fallback)",
            flush=True,
        )

    return AtlasPackResult(
        slots=slots,
        materials=materials,
        albedo_paths=albedo_paths,
        emissive_paths=emissive_paths,
        tile_counts=tile_counts,
    )


def remap_uv_to_slot(u: float, v: float, slot: AtlasSlot) -> tuple[float, float]:
    """Maps a source texture UV (handles tiling via wrap/clamp) safely into its atlas slot rect."""
    # Clamp slightly tiled UVs cleanly into [0, 1] rather than bleeding into neighbor tiles;
    # for UVs significantly outside [0,1] (repeating brick/window tiles), wrap smoothly.
    if u < -0.02 or u > 1.02:
        uc = u % 1.0
    else:
        uc = max(0.0, min(1.0, u))
    if v < -0.02 or v > 1.02:
        vc = v % 1.0
    else:
        vc = max(0.0, min(1.0, v))
    return (
        slot.u0 + uc * (slot.u1 - slot.u0),
        slot.v0 + vc * (slot.v1 - slot.v0),
    )
