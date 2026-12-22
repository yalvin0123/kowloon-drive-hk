"""Shared procedural/baked PBR material library for the HK Driving Simulator.

Uses numpy + bpy.data.images (no Pillow dependency inside Blender 5.3.1 bundled Python).
All generated textures are saved under assets/generated_textures/ and capped at <= 1024px.

Includes:
  - Sobel tangent-space *_normal.png (Non-Color) normal maps wired via ShaderNodeNormalMap
  - Window-only facade_*_emissive.png (sRGB) wired to Emission Color (Emission Strength = 1.0)
  - Clean repeating HK facade atlases with NO repeating ground-floor dark plinth band
  - Subtle tiled variation on steel, granite, tunnel wall, roof, park grass, and hillside green
  - Zero red-oxide bus lane materials/textures (HK bus lanes use normal dark asphalt)
"""
import os
import numpy as np
import bpy
try:
    from .config import GEN_TEX_DIR
except ImportError:
    import sys
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from lib.config import GEN_TEX_DIR


def _save_rgba_png(name: str, rgba: np.ndarray, colorspace: str = "sRGB") -> str:
    """Saves a HxWx4 float32 [0..1] numpy array (top-to-bottom) as PNG via bpy.data.images."""
    path = os.path.join(GEN_TEX_DIR, f"{name}.png")
    h, w, _ = rgba.shape
    img = bpy.data.images.get(name)
    if img is not None:
        bpy.data.images.remove(img)
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=True, float_buffer=False)
    # CRITICAL in Blender 5.3.1: set colorspace BEFORE foreach_set (setting it after wipes pixels to black!)
    img.colorspace_settings.name = colorspace
    # Blender expects bottom-to-top flattened contiguous RGBA float32
    flipped = np.ascontiguousarray(np.flipud(np.clip(rgba, 0.0, 1.0)), dtype=np.float32)
    img.pixels.foreach_set(flipped.ravel())
    img.update()
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    return path


def _load_image_cached(path: str, colorspace: str = "sRGB") -> bpy.types.Image:
    base = os.path.basename(path)
    img = bpy.data.images.get(base)
    if img is None:
        img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def _make_noise_2d(h: int, w: int, seed: int = 42, scale: float = 1.0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = rng.random((h, w), dtype=np.float32)
    for _ in range(max(1, int(scale))):
        n = 0.25 * (n + np.roll(n, 1, 0) + np.roll(n, 1, 1) + np.roll(np.roll(n, 1, 0), 1, 1))
    return n


def _height_to_normal_rgba(height: np.ndarray, strength: float = 2.0) -> np.ndarray:
    """Periodic Sobel filter turning a [0..1] heightfield (top-to-bottom) into tangent-space OpenGL normal RGBA."""
    h = height.astype(np.float32)
    # OpenGL tangent-space convention: +X right, +Y up (remember image is top-to-bottom so +Y is row - 1)
    tl = np.roll(np.roll(h, 1, 0), 1, 1)
    t  = np.roll(h, 1, 0)
    tr = np.roll(np.roll(h, 1, 0), -1, 1)
    l  = np.roll(h, 1, 1)
    r  = np.roll(h, -1, 1)
    bl = np.roll(np.roll(h, -1, 0), 1, 1)
    b  = np.roll(h, -1, 0)
    br = np.roll(np.roll(h, -1, 0), -1, 1)

    dx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl)
    dy = (tl + 2.0 * t + tr) - (bl + 2.0 * b + br)

    nx = -dx * strength
    ny = -dy * strength
    nz = np.ones_like(h, dtype=np.float32)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)

    out = np.ones((*h.shape, 4), dtype=np.float32)
    out[..., 0] = np.clip(nx * inv_len * 0.5 + 0.5, 0.0, 1.0)
    out[..., 1] = np.clip(ny * inv_len * 0.5 + 0.5, 0.0, 1.0)
    out[..., 2] = np.clip(nz * inv_len * 0.5 + 0.5, 0.5, 1.0)
    return out


def generate_shared_textures(force: bool = False) -> dict[str, str]:
    """Generates crisp tiled PBR albedo, roughness, Sobel normal & window-only emissive maps."""
    # Remove dead unused red-oxide bus lane texture (B054)
    dead_buslane = os.path.join(GEN_TEX_DIR, "asphalt_buslane_albedo.png")
    if os.path.exists(dead_buslane):
        try:
            os.remove(dead_buslane)
        except OSError:
            pass

    paths: dict[str, str] = {}

    def need(key: str) -> bool:
        p = os.path.join(GEN_TEX_DIR, f"{key}.png")
        paths[key] = p
        return force or not os.path.exists(p)

    # 1. Urban HK Asphalt (rich dark charcoal aggregate + tire-wear tracks + fine micro-grit normal)
    n_au = need("asphalt_urban_albedo")
    n_ar = need("asphalt_urban_rough")
    n_an = need("asphalt_urban_normal")
    if n_au or n_ar or n_an:
        s = 512
        fine = _make_noise_2d(s, s, 101, 1)
        grain = _make_noise_2d(s, s, 113, 1)
        rng_m = np.random.default_rng(111)
        micro = rng_m.random((s, s), dtype=np.float32)
        coarse = _make_noise_2d(s, s, 202, 5)
        x = np.linspace(0, 1, s, dtype=np.float32)[None, :]
        tracks = np.exp(-((x - 0.28) / 0.09) ** 2) + np.exp(-((x - 0.72) / 0.09) ** 2)
        base = 0.130 + 0.048 * fine + 0.026 * micro + 0.030 * coarse - 0.024 * tracks
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 0.99
        rgba[..., 1] = base * 0.99
        rgba[..., 2] = base * 1.02
        _save_rgba_png("asphalt_urban_albedo", rgba, "sRGB")

        r = np.clip(0.90 - 0.10 * tracks + 0.07 * (fine - 0.5), 0.78, 0.98)
        r_rgba = np.ones((s, s, 4), dtype=np.float32)
        r_rgba[..., 0] = r_rgba[..., 1] = r_rgba[..., 2] = r
        _save_rgba_png("asphalt_urban_rough", r_rgba, "Non-Color")

        # Fine high-frequency micro-aggregate grit (NO coarse lumpy cobblestone noise!)
        h_asph = 0.55 * micro + 0.30 * fine + 0.15 * grain
        _save_rgba_png("asphalt_urban_normal", _height_to_normal_rgba(h_asph, strength=0.60), "Non-Color")

    # 2. Expressway Asphalt (weathered medium-dark HK highway tarmac + subtle expansion joints)
    n_ea = need("asphalt_expr_albedo")
    n_en = need("asphalt_expr_normal")
    if n_ea or n_en:
        s = 512
        fine = _make_noise_2d(s, s, 303, 1)
        rng_em = np.random.default_rng(313)
        micro = rng_em.random((s, s), dtype=np.float32)
        coarse = _make_noise_2d(s, s, 404, 4)
        x = np.linspace(0, 1, s, dtype=np.float32)[None, :]
        yy = np.arange(s)[:, None]
        tracks = np.exp(-((x - 0.26) / 0.085) ** 2) + np.exp(-((x - 0.74) / 0.085) ** 2)
        joint = (yy % 256) < 2
        base = 0.165 + 0.042 * fine + 0.022 * micro + 0.032 * coarse - 0.020 * tracks
        base = np.where(joint, base * 0.78, base)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 0.98
        rgba[..., 1] = base * 1.00
        rgba[..., 2] = base * 1.03
        _save_rgba_png("asphalt_expr_albedo", rgba, "sRGB")

        h_expr = 0.55 * micro + 0.35 * fine - np.where(joint, 0.14, 0.0).astype(np.float32)
        _save_rgba_png("asphalt_expr_normal", _height_to_normal_rgba(h_expr, strength=0.58), "Non-Color")

    # 2b. Hong Kong Concrete Footpath Tile Grid + crisp recessed grout normals
    n_sa = need("sidewalk_hk_albedo")
    n_sn = need("sidewalk_hk_normal")
    if n_sa or n_sn:
        s = 512
        fine = _make_noise_2d(s, s, 808, 2)
        coarse = _make_noise_2d(s, s, 818, 5)
        base = 0.58 + 0.08 * (fine - 0.5) + 0.05 * (coarse - 0.5)
        yy = np.arange(s)[:, None]
        xx = np.arange(s)[None, :]
        joint = ((yy % 64) < 3) | ((xx % 64) < 3)
        base = np.where(joint, base * 0.72, base)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 1.00
        rgba[..., 1] = base * 0.99
        rgba[..., 2] = base * 0.94
        _save_rgba_png("sidewalk_hk_albedo", rgba, "sRGB")

        h_sw = np.where(joint, 0.35, 0.74 + 0.06 * fine + 0.04 * coarse).astype(np.float32)
        _save_rgba_png("sidewalk_hk_normal", _height_to_normal_rgba(h_sw, strength=0.65), "Non-Color")

    # 2c. Subtropical HK Median Hedge Foliage
    if need("median_hedge_albedo"):
        s = 256
        fine = _make_noise_2d(s, s, 909, 1)
        coarse = _make_noise_2d(s, s, 919, 3)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = np.clip(0.09 + 0.08 * fine + 0.05 * coarse, 0.0, 1.0)
        rgba[..., 1] = np.clip(0.24 + 0.14 * fine + 0.09 * coarse, 0.0, 1.0)
        rgba[..., 2] = np.clip(0.07 + 0.05 * fine, 0.0, 1.0)
        _save_rgba_png("median_hedge_albedo", rgba, "sRGB")

    # 2d. Clean Architectural Concrete Paving Grid for HK Urban Ground Lots (distinct from road asphalt!)
    n_ua = need("urban_ground_hk_albedo")
    n_un = need("urban_ground_hk_normal")
    if n_ua or n_un:
        s = 512
        fine = _make_noise_2d(s, s, 955, 1)
        coarse = _make_noise_2d(s, s, 965, 6)
        yy = np.arange(s)[:, None]
        xx = np.arange(s)[None, :]
        # Alternating subtle concrete slab tone grid (128x128 slabs)
        slab_id = ((yy // 128) * 7 + (xx // 128) * 13) % 5
        slab_tint = (slab_id.astype(np.float32) - 2.0) * 0.014
        joint = ((yy % 128) < 2) | ((xx % 128) < 2)
        sub_joint = ((yy % 64) < 1) | ((xx % 64) < 1)
        base = 0.48 + slab_tint + 0.045 * (coarse - 0.5) + 0.025 * (fine - 0.5)
        base = np.where(sub_joint, base * 0.92, base)
        base = np.where(joint, base * 0.80, base)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = np.clip(base * 1.00, 0.0, 1.0)
        rgba[..., 1] = np.clip(base * 0.99, 0.0, 1.0)
        rgba[..., 2] = np.clip(base * 0.94, 0.0, 1.0)
        _save_rgba_png("urban_ground_hk_albedo", rgba, "sRGB")

        h_ug = np.where(joint, 0.35, 0.72 + 0.06 * fine + 0.04 * coarse).astype(np.float32)
        h_ug = np.where(sub_joint & ~joint, 0.56, h_ug)
        _save_rgba_png("urban_ground_hk_normal", _height_to_normal_rgba(h_ug, strength=0.45), "Non-Color")

    # 3. Fair-Faced Smooth Cast Viaduct Concrete (subtle formwork seams + gentle relief)
    n_ca = need("concrete_viaduct_albedo")
    n_cn = need("concrete_viaduct_normal")
    if n_ca or n_cn:
        s = 512
        fine = _make_noise_2d(s, s, 606, 2)
        coarse = _make_noise_2d(s, s, 707, 6)
        base = 0.58 + 0.07 * (coarse - 0.5) + 0.035 * (fine - 0.5)
        yy = np.arange(s)[:, None]
        xx = np.arange(s)[None, :]
        seam = ((yy % 128) < 2) | ((xx % 256) < 2)
        streak = _make_noise_2d(1, s, 717, 2)
        base = base * (0.96 + 0.06 * streak)
        base = np.where(seam, base * 0.87, base)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 0.99
        rgba[..., 1] = base * 0.98
        rgba[..., 2] = base * 0.94
        _save_rgba_png("concrete_viaduct_albedo", rgba, "sRGB")

        h_conc = np.where(seam, 0.40, 0.72 + 0.08 * fine + 0.06 * coarse).astype(np.float32)
        _save_rgba_png("concrete_viaduct_normal", _height_to_normal_rgba(h_conc, strength=0.42), "Non-Color")

    # 4. Subtle Tiled Secondary Textures (B055: steel, granite, gantry, tunnel wall, roof, parks, hills)
    n_bsa = need("barrier_steel_albedo")
    n_bsn = need("barrier_steel_normal")
    if n_bsa or n_bsn:
        s = 256
        fine = _make_noise_2d(s, s, 1201, 1)
        coarse = _make_noise_2d(s, s, 1202, 4)
        base = 0.44 + 0.08 * (coarse - 0.5) + 0.05 * (fine - 0.5)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 0.97
        rgba[..., 1] = base * 1.00
        rgba[..., 2] = base * 1.04
        _save_rgba_png("barrier_steel_albedo", rgba, "sRGB")
        _save_rgba_png("barrier_steel_normal", _height_to_normal_rgba(0.6 * fine + 0.4 * coarse, 0.35), "Non-Color")

    n_kga = need("kerb_granite_albedo")
    n_kgn = need("kerb_granite_normal")
    if n_kga or n_kgn:
        s = 256
        fine = _make_noise_2d(s, s, 1301, 1)
        coarse = _make_noise_2d(s, s, 1302, 3)
        xx = np.arange(s)[None, :]
        joint = (xx % 128) < 3
        base = 0.56 + 0.10 * (fine - 0.5) + 0.06 * (coarse - 0.5)
        base = np.where(joint, base * 0.72, base)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 1.01
        rgba[..., 1] = base * 0.99
        rgba[..., 2] = base * 0.95
        _save_rgba_png("kerb_granite_albedo", rgba, "sRGB")
        h_kg = np.where(joint, 0.42, 0.72 + 0.08 * fine + 0.05 * coarse).astype(np.float32)
        _save_rgba_png("kerb_granite_normal", _height_to_normal_rgba(h_kg, 0.45), "Non-Color")

    n_gsa = need("gantry_steel_albedo")
    if n_gsa:
        s = 256
        fine = _make_noise_2d(s, s, 1401, 1)
        coarse = _make_noise_2d(s, s, 1402, 4)
        base = 0.42 + 0.07 * (coarse - 0.5) + 0.04 * (fine - 0.5)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 0.96
        rgba[..., 1] = base * 1.00
        rgba[..., 2] = base * 1.04
        _save_rgba_png("gantry_steel_albedo", rgba, "sRGB")

    n_twa = need("tunnel_wall_albedo")
    n_twn = need("tunnel_wall_normal")
    if n_twa or n_twn:
        s = 256
        fine = _make_noise_2d(s, s, 1501, 2)
        yy = np.arange(s)[:, None]
        xx = np.arange(s)[None, :]
        tile_seam = ((yy % 32) < 2) | ((xx % 64) < 2)
        # Cream-grey tiled HK tunnel wall cladding (WHC / Cheung Tsing feel)
        base = 0.68 + 0.05 * (fine - 0.5)
        base = np.where(tile_seam, base * 0.80, base)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 1.00
        rgba[..., 1] = base * 0.99
        rgba[..., 2] = base * 0.94
        _save_rgba_png("tunnel_wall_albedo", rgba, "sRGB")
        h_tw = np.where(tile_seam, 0.45, 0.78 + 0.04 * fine).astype(np.float32)
        _save_rgba_png("tunnel_wall_normal", _height_to_normal_rgba(h_tw, 0.42), "Non-Color")

    n_rca = need("roof_concrete_albedo")
    n_rcn = need("roof_concrete_normal")
    if n_rca or n_rcn:
        s = 256
        fine = _make_noise_2d(s, s, 1601, 2)
        coarse = _make_noise_2d(s, s, 1602, 5)
        base = 0.44 + 0.10 * (coarse - 0.5) + 0.05 * (fine - 0.5)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = base * 1.00
        rgba[..., 1] = base * 0.99
        rgba[..., 2] = base * 0.96
        _save_rgba_png("roof_concrete_albedo", rgba, "sRGB")
        _save_rgba_png("roof_concrete_normal", _height_to_normal_rgba(0.55 * fine + 0.45 * coarse, 0.55), "Non-Color")

    # Natural lush subtropical HK park grass (B028: muted olive-emerald, NOT neon mint!)
    n_pga = need("park_grass_albedo")
    n_pgn = need("park_grass_normal")
    if n_pga or n_pgn:
        s = 256
        fine = _make_noise_2d(s, s, 1701, 1)
        coarse = _make_noise_2d(s, s, 1702, 5)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        rgba[..., 0] = np.clip(0.16 + 0.06 * coarse + 0.04 * (fine - 0.5), 0.0, 1.0)
        rgba[..., 1] = np.clip(0.28 + 0.09 * coarse + 0.05 * (fine - 0.5), 0.0, 1.0)
        rgba[..., 2] = np.clip(0.12 + 0.04 * coarse + 0.03 * (fine - 0.5), 0.0, 1.0)
        _save_rgba_png("park_grass_albedo", rgba, "sRGB")
        _save_rgba_png("park_grass_normal", _height_to_normal_rgba(0.7 * fine + 0.3 * coarse, 0.65), "Non-Color")

    # Rich multi-tone subtropical HK coastal hillside texture (Victoria Peak / Lion Rock / Tsing Yi)
    n_hga = need("hillside_green_albedo")
    n_hgn = need("hillside_green_normal")
    if n_hga or n_hgn:
        s = 512
        fine = _make_noise_2d(s, s, 1801, 2)
        mid = _make_noise_2d(s, s, 1807, 4)
        coarse = _make_noise_2d(s, s, 1802, 8)
        rock = np.clip((coarse - 0.66) * 3.0, 0.0, 1.0)
        sun_ridge = np.clip((mid - 0.48) * 1.8, 0.0, 1.0)
        rgba = np.ones((s, s, 4), dtype=np.float32)
        r_g = 0.11 + 0.06 * coarse + 0.05 * sun_ridge + 0.04 * (fine - 0.5)
        g_g = 0.21 + 0.10 * coarse + 0.09 * sun_ridge + 0.05 * (fine - 0.5)
        b_g = 0.09 + 0.03 * coarse + 0.02 * sun_ridge + 0.03 * (fine - 0.5)
        # Subtle coastal granite outcrop mottling
        rgba[..., 0] = np.clip(r_g * (1.0 - 0.36 * rock) + 0.33 * (0.36 * rock), 0.0, 1.0)
        rgba[..., 1] = np.clip(g_g * (1.0 - 0.36 * rock) + 0.31 * (0.36 * rock), 0.0, 1.0)
        rgba[..., 2] = np.clip(b_g * (1.0 - 0.36 * rock) + 0.26 * (0.36 * rock), 0.0, 1.0)
        _save_rgba_png("hillside_green_albedo", rgba, "sRGB")
        _save_rgba_png("hillside_green_normal", _height_to_normal_rgba(0.45 * fine + 0.35 * mid + 0.20 * coarse, 0.85), "Non-Color")

    # 5. Six HK Architectural Facade Atlases (1024x1024):
    #    - Albedo (NO repeating ground-floor plinth stripe! — B053)
    #    - Roughness (Non-Color)
    #    - Tangent-space Sobel Normal (recessed windows + raised mullions/spandrels! — B051)
    #    - Window-only Night Emissive (pitch-black walls/frames, varied warm/cool lit rooms! — B052)
    facade_specs = [
        # (name, wall_rgb, win_rgb_a, win_rgb_b, cols, rows, win_w, win_h, seed, band_every, glass_rough, lit_prob, cool_ratio)
        ("facade_glass",      (0.20, 0.26, 0.33), (0.30, 0.52, 0.68), (0.16, 0.29, 0.42), 16, 20, 0.82, 0.70, 11, 5, 0.14, 0.42, 0.62),
        ("facade_goldglass",  (0.30, 0.26, 0.19), (0.68, 0.55, 0.32), (0.40, 0.32, 0.20), 14, 18, 0.80, 0.72, 22, 6, 0.17, 0.40, 0.35),
        ("facade_tonglau",    (0.69, 0.64, 0.57), (0.15, 0.18, 0.22), (0.28, 0.26, 0.20), 8,  10, 0.56, 0.58, 33, 0, 0.68, 0.36, 0.25),
        ("facade_housing",    (0.73, 0.70, 0.64), (0.18, 0.24, 0.29), (0.32, 0.36, 0.38), 12, 16, 0.58, 0.50, 44, 4, 0.62, 0.44, 0.38),
        ("facade_industrial", (0.66, 0.68, 0.69), (0.20, 0.24, 0.28), (0.26, 0.31, 0.34), 10, 12, 0.74, 0.52, 55, 3, 0.58, 0.26, 0.68),
        ("facade_heritage",   (0.60, 0.33, 0.27), (0.16, 0.17, 0.20), (0.30, 0.24, 0.18), 8,  8,  0.46, 0.64, 66, 4, 0.64, 0.34, 0.12),
    ]
    for (
        name, wall_rgb, wa, wb, cols, rows, ww, wh, seed, band_every, glass_rough, lit_prob, cool_ratio
    ) in facade_specs:
        n_fa = need(f"{name}_albedo")
        n_fr = need(f"{name}_rough")
        n_fn = need(f"{name}_normal")
        n_fe = need(f"{name}_emissive")
        if not (n_fa or n_fr or n_fn or n_fe):
            continue

        s = 1024
        rng = np.random.default_rng(seed)
        noise = _make_noise_2d(s, s, seed + 100, 3)
        alb = np.ones((s, s, 4), dtype=np.float32)
        rough = np.ones((s, s, 4), dtype=np.float32)
        height = np.full((s, s), 0.76, dtype=np.float32)
        height += 0.06 * (noise - 0.5)

        # Pitch-black emissive canvas — ONLY lit window glass panes glow!
        emit = np.zeros((s, s, 4), dtype=np.float32)
        emit[..., 3] = 1.0

        for c in range(3):
            alb[..., c] = wall_rgb[c] + 0.075 * (noise - 0.5)
        rough[..., :3] = 0.78 if glass_rough > 0.4 else 0.34

        cw = s // cols
        rh = s // rows
        pad_x = max(3, int(cw * (1.0 - ww) * 0.5))
        pad_y = max(3, int(rh * (1.0 - wh) * 0.5))

        for r in range(rows):
            y0 = r * rh + pad_y
            y1 = (r + 1) * rh - pad_y
            # Subtle horizontal floor spandrel relief (NO dark repeating plinth band!)
            sy0 = r * rh
            sy1 = min(s, sy0 + max(4, rh // 10))
            height[sy0:sy1, :] = 0.84
            if band_every > 0 and (r % band_every == 0):
                for c in range(3):
                    alb[sy0:sy1, :, c] = wall_rgb[c] * 0.89
                height[sy0:sy1, :] = 0.90

            # Office floors sometimes light clusters across a row
            office_floor_on = ("glass" in name) and (rng.random() < 0.28)
            for col in range(cols):
                x0 = col * cw + pad_x
                x1 = (col + 1) * cw - pad_x
                mix = rng.random()
                wcol = [wa[c] * mix + wb[c] * (1.0 - mix) for c in range(3)]

                for c in range(3):
                    alb[y0:y1, x0:x1, c] = wcol[c]
                # Crisp dark window frame border
                alb[y0:y0+2, x0:x1, :3] *= 0.55
                alb[y1-2:y1, x0:x1, :3] *= 0.55
                alb[y0:y1, x0:x0+2, :3] *= 0.55
                alb[y0:y1, x1-2:x1, :3] *= 0.55
                rough[y0:y1, x0:x1, :3] = glass_rough

                # Recess window pane into wall for crisp angled sun specular & normal depth
                height[y0:y1, x0:x1] = 0.22
                height[y0:y0+3, x0:x1] = 0.92  # upper lintel edge
                height[y1-3:y1, x0:x1] = 0.96  # projecting sill lip
                height[y0:y1, x0:x0+2] = 0.62
                height[y0:y1, x1-2:x1] = 0.62

                # Window-only night emission (keep inset 3px inside frame so concrete/mullions stay pitch black!)
                is_lit = (rng.random() < (0.72 if office_floor_on else lit_prob))
                if is_lit:
                    # Organic brightness diversity (some dim cozy lamps, some crisp bright offices)
                    lum = float(0.38 + 0.62 * (rng.random() ** 0.7))
                    if rng.random() < cool_ratio:
                        # Cool HK office / residential fluorescent (5000K-6500K)
                        tint = rng.random()
                        if tint < 0.22:
                            ecol = (0.68, 0.88, 1.00)  # cool blue-white / TV tint
                        else:
                            ecol = (0.86, 0.93, 1.00)  # crisp neutral fluorescent
                    else:
                        # Warm tungsten / amber HK apartment glow (2700K-3400K)
                        tint = rng.random()
                        if tint < 0.25:
                            ecol = (1.00, 0.72, 0.36)  # deep warm amber
                        else:
                            ecol = (1.00, 0.85, 0.58)  # warm tungsten

                    ey0, ey1 = min(y1, y0 + 3), max(y0, y1 - 3)
                    ex0, ex1 = min(x1, x0 + 3), max(x0, x1 - 3)
                    if ey1 > ey0 and ex1 > ex0:
                        # Subtle vertical room gradient (brighter ceiling fixture toward top)
                        grad = np.linspace(1.08, 0.72, ey1 - ey0, dtype=np.float32)[:, None]
                        # Optional subtle vertical blind / split mullion shadow in center
                        mx = (ex1 - ex0) // 2
                        for c in range(3):
                            emit[ey0:ey1, ex0:ex1, c] = np.clip(ecol[c] * lum * grad, 0.0, 1.0)
                        if (ex1 - ex0) >= 18:
                            emit[ey0:ey1, ex0 + mx:ex0 + mx + 1, :3] *= 0.20

        # Subtle vertical structural mullions (raised in heightfield, never glowing)
        for col in range(cols):
            mx = col * cw
            alb[:, mx:min(s, mx + 2), :3] *= 0.87
            height[:, mx:min(s, mx + 2)] = 0.88

        _save_rgba_png(f"{name}_albedo", alb, "sRGB")
        _save_rgba_png(f"{name}_rough", rough, "Non-Color")
        _save_rgba_png(f"{name}_normal", _height_to_normal_rgba(height, strength=0.45 if "glass" in name else 1.8), "Non-Color")
        _save_rgba_png(f"{name}_emissive", emit, "sRGB")

    return paths


def _make_pbr_material(
    name: str,
    base_color=(0.5, 0.5, 0.5, 1.0),
    roughness: float = 0.7,
    metallic: float = 0.0,
    albedo_path: str | None = None,
    rough_path: str | None = None,
    normal_path: str | None = None,
    normal_strength: float = 0.72,
    emissive_path: str | None = None,
    emission_color=None,
    emission_strength: float = 0.0,
    double_sided: bool = False,
) -> bpy.types.Material:
    mat = bpy.data.materials.get(name)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if albedo_path and os.path.exists(albedo_path):
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = _load_image_cached(albedo_path, "sRGB")
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_path and os.path.exists(rough_path):
        rtex = nt.nodes.new("ShaderNodeTexImage")
        rtex.image = _load_image_cached(rough_path, "Non-Color")
        nt.links.new(rtex.outputs["Color"], bsdf.inputs["Roughness"])

    if normal_path and os.path.exists(normal_path):
        ntex = nt.nodes.new("ShaderNodeTexImage")
        ntex.image = _load_image_cached(normal_path, "Non-Color")
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if emissive_path and os.path.exists(emissive_path):
        etex = nt.nodes.new("ShaderNodeTexImage")
        etex.image = _load_image_cached(emissive_path, "sRGB")
        nt.links.new(etex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emission_strength if emission_strength > 0.0 else 1.0
    elif emission_color is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission_color[:3], 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    return mat


def get_shared_materials() -> dict[str, bpy.types.Material]:
    """Creates/returns the complete shared PBR material library for world chunks."""
    tex = generate_shared_textures(force=False)
    mats = {
        "asphalt_urban": _make_pbr_material(
            "mat_asphalt_urban",
            roughness=0.90,
            albedo_path=tex["asphalt_urban_albedo"],
            rough_path=tex["asphalt_urban_rough"],
            normal_path=tex["asphalt_urban_normal"],
            normal_strength=0.42,
        ),
        "asphalt_expressway": _make_pbr_material(
            "mat_asphalt_expressway",
            roughness=0.88,
            albedo_path=tex["asphalt_expr_albedo"],
            rough_path=tex["asphalt_urban_rough"],
            normal_path=tex["asphalt_expr_normal"],
            normal_strength=0.40,
        ),
        "sidewalk_hk": _make_pbr_material(
            "mat_sidewalk_hk",
            roughness=0.86,
            albedo_path=tex["sidewalk_hk_albedo"],
            normal_path=tex["sidewalk_hk_normal"],
            normal_strength=0.45,
        ),
        "urban_ground_hk": _make_pbr_material(
            "mat_urban_ground_hk",
            roughness=0.92,
            albedo_path=tex["urban_ground_hk_albedo"],
            normal_path=tex["urban_ground_hk_normal"],
            normal_strength=0.40,
        ),
        "median_hedge": _make_pbr_material(
            "mat_median_hedge",
            roughness=0.92,
            albedo_path=tex["median_hedge_albedo"],
        ),
        "crosswalk_stripe": _make_pbr_material(
            "mat_crosswalk_stripe", base_color=(0.898, 0.722, 0.133, 1.0), roughness=0.58
        ),
        "marking_white": _make_pbr_material(
            "mat_marking_white", base_color=(0.94, 0.94, 0.92, 1.0), roughness=0.55
        ),
        "marking_yellow": _make_pbr_material(
            "mat_marking_yellow", base_color=(0.898, 0.722, 0.133, 1.0), roughness=0.52
        ),
        "concrete_viaduct": _make_pbr_material(
            "mat_concrete_viaduct",
            roughness=0.82,
            albedo_path=tex["concrete_viaduct_albedo"],
            normal_path=tex["concrete_viaduct_normal"],
            normal_strength=0.42,
        ),
        "barrier_steel": _make_pbr_material(
            "mat_barrier_steel",
            roughness=0.42,
            metallic=0.78,
            albedo_path=tex["barrier_steel_albedo"],
            normal_path=tex["barrier_steel_normal"],
            normal_strength=0.35,
        ),
        "kerb_granite": _make_pbr_material(
            "mat_kerb_granite",
            roughness=0.84,
            albedo_path=tex["kerb_granite_albedo"],
            normal_path=tex["kerb_granite_normal"],
            normal_strength=0.42,
        ),
        "tunnel_wall": _make_pbr_material(
            "mat_tunnel_wall",
            roughness=0.64,
            albedo_path=tex["tunnel_wall_albedo"],
            normal_path=tex["tunnel_wall_normal"],
            normal_strength=0.40,
            double_sided=True,
        ),
        "tunnel_dado": _make_pbr_material(
            "mat_tunnel_dado",
            base_color=(0.88, 0.87, 0.82, 1.0),
            roughness=0.42,
            emission_color=(0.88, 0.85, 0.74),
            emission_strength=0.25,
            double_sided=True,
        ),
        "tunnel_light": _make_pbr_material(
            "mat_tunnel_light",
            base_color=(1.0, 0.95, 0.80, 1.0),
            roughness=0.2,
            emission_color=(1.0, 0.92, 0.72),
            emission_strength=4.0,
        ),
        "tram_track": _make_pbr_material(
            "mat_tram_track",
            base_color=(0.30, 0.32, 0.35, 1.0),
            roughness=0.28,
            metallic=0.90,
            double_sided=True,
        ),
        "roof_concrete": _make_pbr_material(
            "mat_roof_concrete",
            roughness=0.90,
            albedo_path=tex["roof_concrete_albedo"],
            normal_path=tex["roof_concrete_normal"],
            normal_strength=0.40,
        ),
        "park_grass": _make_pbr_material(
            "mat_park_grass",
            roughness=0.92,
            albedo_path=tex["park_grass_albedo"],
            normal_path=tex["park_grass_normal"],
            normal_strength=0.40,
        ),
        "water_harbour": _make_pbr_material(
            "mat_water_harbour", base_color=(0.04, 0.20, 0.28, 1.0), roughness=0.14, metallic=0.05
        ),
        "hillside_green": _make_pbr_material(
            "mat_hillside_green",
            roughness=0.94,
            albedo_path=tex["hillside_green_albedo"],
            normal_path=tex["hillside_green_normal"],
            normal_strength=0.48,
        ),
        "landmark_white": _make_pbr_material(
            "mat_landmark_white", base_color=(0.88, 0.87, 0.84, 1.0), roughness=0.52
        ),
        "landmark_brick": _make_pbr_material(
            "mat_landmark_brick", base_color=(0.56, 0.21, 0.15, 1.0), roughness=0.78
        ),
        "landmark_green_roof": _make_pbr_material(
            "mat_landmark_green_roof", base_color=(0.12, 0.44, 0.28, 1.0), roughness=0.34, metallic=0.25
        ),
        "landmark_bridge_cable": _make_pbr_material(
            "mat_landmark_bridge_cable",
            base_color=(0.74, 0.77, 0.81, 1.0),
            roughness=0.32,
            metallic=0.78,
            double_sided=True,
        ),
        "bridge_beacon_red": _make_pbr_material(
            "mat_bridge_beacon_red",
            base_color=(1.0, 0.10, 0.08, 1.0),
            roughness=0.2,
            emission_color=(1.0, 0.08, 0.06),
            emission_strength=5.5,
        ),
        "streetlamp_pole": _make_pbr_material(
            "mat_streetlamp_pole",
            roughness=0.40,
            metallic=0.80,
            albedo_path=tex["gantry_steel_albedo"],
        ),
        "streetlamp_glow": _make_pbr_material(
            "mat_streetlamp_glow",
            base_color=(1.0, 0.90, 0.68, 1.0),
            roughness=0.18,
            emission_color=(1.0, 0.84, 0.56),
            emission_strength=2.5,
        ),
        "gantry_steel": _make_pbr_material(
            "mat_gantry_steel",
            roughness=0.40,
            metallic=0.78,
            albedo_path=tex["gantry_steel_albedo"],
        ),
        "signal_body": _make_pbr_material(
            "mat_signal_body", base_color=(0.10, 0.11, 0.12, 1.0), roughness=0.55, metallic=0.3
        ),
    }

    for style in ("glass", "goldglass", "tonglau", "housing", "industrial", "heritage"):
        mats[f"facade_{style}"] = _make_pbr_material(
            f"mat_facade_{style}",
            roughness=0.5,
            metallic=0.35 if "glass" in style else 0.05,
            albedo_path=tex[f"facade_{style}_albedo"],
            rough_path=tex[f"facade_{style}_rough"],
            normal_path=tex[f"facade_{style}_normal"],
            normal_strength=0.08 if "glass" in style else 0.48,
            emissive_path=tex[f"facade_{style}_emissive"],
            emission_strength=1.0,
        )

    return mats


def make_sign_atlas_material(atlas_png_path: str) -> bpy.types.Material:
    name = "mat_hk_signs_atlas"
    mat = bpy.data.materials.get(name)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    mat.use_backface_culling = False
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.35
    bsdf.inputs["Specular IOR Level"].default_value = 0.5
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = _load_image_cached(atlas_png_path, "sRGB")
    tex.extension = "CLIP"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    alpha_cut = nt.nodes.new("ShaderNodeMath")
    alpha_cut.operation = "GREATER_THAN"
    alpha_cut.inputs[1].default_value = 0.5
    nt.links.new(tex.outputs["Alpha"], alpha_cut.inputs[0])
    nt.links.new(alpha_cut.outputs["Value"], bsdf.inputs["Alpha"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    if hasattr(mat, "blend_method"):
        mat.blend_method = "CLIP"
    if hasattr(mat, "alpha_threshold"):
        mat.alpha_threshold = 0.5
    return mat


if __name__ == "__main__":
    # Allow direct CLI regeneration: blender --background --python blender/lib/materials.py
    import sys
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    out = generate_shared_textures(force=True)
    print(f"[MATERIALS] Generated {len(out)} textures in {GEN_TEX_DIR}", flush=True)
