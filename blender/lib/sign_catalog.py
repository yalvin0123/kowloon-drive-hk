"""Official Hong Kong Transport Department Chapter 8 Road Sign Catalog (43 verified .PNGs).

Strictly maps ONLY the 43 active PNGs in assets/source/Road Sign/.
Never references Road Sign (Old Draft)/.
Packs all 43 PNGs into a single 2048x2048 RGBA texture atlas for ultra-low draw calls.
"""
import json
import os
from .config import ROAD_SIGN_DIR, PUBLIC_GLOBAL

# (filename, category, width_m, height_m)
# Canonical real-world metric display sizes matching exact source PNG aspect ratios (zero stretch/squash).
SIGN_CATALOG: list[tuple[str, str, float, float]] = [
    # --- A. Regulatory / Orders Signs (20) ---
    ("TD01_Give_Way_Junctions.png", "regulatory", 0.75, 0.75),
    ("TD02_Stop_All_Intersections.png", "regulatory", 0.75, 0.75),
    ("TD03_Ahead_Only_OneWay.png", "regulatory", 0.65, 0.65),
    ("TD04_Keep_Left_Islands.png", "regulatory", 0.65, 0.65),
    ("TD05_Turn_Left_Ahead.png", "regulatory", 0.65, 0.65),
    ("TD07_No_Stopping_All_Hours.png", "regulatory", 0.60, 0.60),
    ("TD09_No_Entry_All_Vehicles.png", "regulatory", 0.75, 0.75),
    ("TD10_One_Way_Traffic.png", "regulatory", 0.62, 0.80),
    ("TD26_No_Stopping_7am_12midnight_Restricted_Zone.png", "regulatory", 0.60, 0.91),
    ("TD26_No_Stopping_7am_7pm_Restricted_Zone.png", "regulatory", 0.60, 0.91),
    ("TD40_No_Right_Turn.png", "regulatory", 0.65, 0.65),
    ("TD41_No_UTurn.png", "regulatory", 0.65, 0.65),
    ("TD52_Speed_Limit_50_Urban.png", "speed", 0.75, 0.75),
    ("TD52_Speed_Limit_70_Arterial.png", "speed", 0.85, 0.85),
    ("TD52_Speed_Limit_80_Expressway.png", "speed", 0.95, 0.95),
    ("TD52_Speed_Limit_100_Highway.png", "speed", 1.05, 1.05),
    ("TD63_Bus_Lane_Franchised_Only.png", "regulatory", 0.91, 1.05),
    ("TD70_Tunnel_Area_Start_WHC.png", "tunnel", 1.30, 1.30),
    ("TD80_Expressway_Start.png", "expressway", 1.15, 1.15),
    ("TD81_Expressway_End.png", "expressway", 1.15, 1.15),

    # --- B. Warning & Enforcement Signs (7) ---
    ("Warning_Merge_Left_Highway.png", "warning", 0.85, 0.85),
    ("Warning_Pedestrian_Crossing_Ahead.png", "warning", 0.75, 0.75),
    ("Warning_Roundabout_Ahead.png", "warning", 0.75, 0.75),
    ("Warning_Sharp_Bend_Right.png", "warning", 0.85, 0.85),
    ("Warning_Speed_Camera_Enforcement_HKGov.png", "enforcement", 1.15, 0.80),
    ("Warning_Traffic_Signals_Ahead.png", "warning", 0.75, 0.75),
    ("Warning_Two_Way_Traffic_Ahead.png", "warning", 0.75, 0.75),

    # --- C. Route Shields & Exit Tabs (6) ---
    ("Route_Shield_3_West_Kowloon_Hwy_WHC.png", "route", 0.95, 0.95),
    ("Route_Shield_4_Connaught_Rd_Flyover.png", "route", 0.95, 0.95),
    ("Route_Shield_5_Kwai_Chung_Rd_Mei_Foo.png", "route", 0.95, 0.95),
    ("Route_Shield_8_Tsing_Sha_Hwy.png", "route", 0.95, 0.95),
    ("Location_Exit_9_Mei_Foo_Yellow.png", "exit", 1.50, 1.00),
    ("Location_Exit_9A_Lai_Chi_Kok_Yellow.png", "exit", 1.50, 1.00),

    # --- D. Bilingual Overhead Directional Gantries (10 combined regional boards) ---
    # 1200x480 boards use 2.50:1; 960x480 boards use 2.00:1.
    ("Location_Gantry_Lai_Chi_Kok_Cheung_Sha_Wan.png", "gantry", 9.5, 3.8),
    ("Location_Gantry_Mei_Foo_Route5_Kwai_Chung.png", "gantry", 8.8, 4.4),
    ("Location_Gantry_Mong_Kok_Yau_Ma_Tei_Nathan_Rd.png", "gantry", 9.5, 3.8),
    ("Location_Gantry_Sai_Ying_Pun_WHC_Connaught_Rd_W.png", "gantry", 8.8, 4.4),
    ("Location_Gantry_Sham_Shui_Po_Prince_Edward.png", "gantry", 9.5, 3.8),
    ("Location_Gantry_Sheung_Wan_Central_Shun_Tak_Route4.png", "gantry", 10.0, 4.0),
    ("Location_Gantry_TST_Salisbury_Canton_Rd.png", "gantry", 9.5, 3.8),
    ("Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png", "gantry", 11.0, 4.4),
    ("Location_Gantry_West_Kowloon_Olympic_WHC_Route3.png", "gantry", 9.0, 4.5),
    ("Location_Gantry_Yau_Ma_Tei_Waterloo_Ferry_St.png", "gantry", 9.5, 3.8),
]

SIGN_BY_NAME = {
    name: {"filename": name, "category": cat, "w": w, "h": h}
    for name, cat, w, h in SIGN_CATALOG
}

# Mapping each chunk ID to its primary regional overhead gantry PNG
CHUNK_GANTRY_MAP = {
    "mei_foo": "Location_Gantry_Mei_Foo_Route5_Kwai_Chung.png",
    "lai_chi_kok": "Location_Gantry_Lai_Chi_Kok_Cheung_Sha_Wan.png",
    "cheung_sha_wan": "Location_Gantry_Lai_Chi_Kok_Cheung_Sha_Wan.png",
    "sham_shui_po": "Location_Gantry_Sham_Shui_Po_Prince_Edward.png",
    "prince_edward": "Location_Gantry_Sham_Shui_Po_Prince_Edward.png",
    "mong_kok": "Location_Gantry_Mong_Kok_Yau_Ma_Tei_Nathan_Rd.png",
    "yau_ma_tei": "Location_Gantry_Yau_Ma_Tei_Waterloo_Ferry_St.png",
    "tst": "Location_Gantry_TST_Salisbury_Canton_Rd.png",
    "west_kowloon": "Location_Gantry_West_Kowloon_Olympic_WHC_Route3.png",
    "sai_ying_pun": "Location_Gantry_Sai_Ying_Pun_WHC_Connaught_Rd_W.png",
    "sheung_wan": "Location_Gantry_Sheung_Wan_Central_Shun_Tak_Route4.png",
    "highway_kowloon_whc": "Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png",
    "highway_tsing_yi": "Location_Gantry_West_Kowloon_Hwy_Route3_Route8.png",
}

ATLAS_PNG = os.path.join(PUBLIC_GLOBAL, "hk_signs_atlas.png")
ATLAS_JSON = os.path.join(PUBLIC_GLOBAL, "hk_signs_atlas.json")


def _fit_rgba_bilinear(src, dst_w: int, dst_h: int):
    """Resizes HxWx4 float32 image with simple area/bilinear sampling via numpy."""
    import numpy as np
    sh, sw, _ = src.shape
    ys = (np.linspace(0, sh - 1, dst_h)).astype(np.float32)
    xs = (np.linspace(0, sw - 1, dst_w)).astype(np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, sh - 1)
    x1 = np.minimum(x0 + 1, sw - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = src[y0][:, x0] * (1.0 - wx) + src[y0][:, x1] * wx
    bot = src[y1][:, x0] * (1.0 - wx) + src[y1][:, x1] * wx
    return top * (1.0 - wy) + bot * wy


def _atlas_is_current(meta: dict) -> bool:
    """Checks cached atlas metadata matches current SIGN_CATALOG sizes and aspect ratios."""
    signs = meta.get("signs", {})
    if meta.get("count") != len(SIGN_CATALOG) or len(signs) != len(SIGN_CATALOG):
        return False
    for fname, _cat, mw, mh in SIGN_CATALOG:
        entry = signs.get(fname)
        if not entry:
            return False
        if abs(entry.get("w", 0.0) - mw) > 0.005 or abs(entry.get("h", 0.0) - mh) > 0.005:
            return False
        px = entry.get("px", [0, 0, 1, 1])
        if px[3] > 0:
            pa = px[2] / px[3]
            ma = mw / max(0.01, mh)
            if max(pa / ma, ma / pa) > 1.08:
                return False
    return True


def build_sign_atlas(atlas_size: int = 2048, force: bool = False) -> tuple[str, dict]:
    """Packs all 43 official HK TD PNGs into a single 2048x2048 RGBA atlas (shelf packer)."""
    if not force and os.path.exists(ATLAS_PNG) and os.path.exists(ATLAS_JSON):
        with open(ATLAS_JSON, "r", encoding="utf-8") as f:
            cached = json.load(f)
        if _atlas_is_current(cached):
            return ATLAS_PNG, cached
        print("[SIGNS] Cached atlas metadata out of date — rebuilding hk_signs_atlas.png", flush=True)

    import numpy as np
    import bpy

    # Verify all 43 files exist strictly in ROAD_SIGN_DIR
    missing = [n for n, _, _, _ in SIGN_CATALOG if not os.path.exists(os.path.join(ROAD_SIGN_DIR, n))]
    if missing:
        raise FileNotFoundError(f"Missing official HK TD sign PNGs: {missing}")

    atlas = np.zeros((atlas_size, atlas_size, 4), dtype=np.float32)
    pad = 8
    cur_x = pad
    cur_y = pad
    row_h = 0
    uv_map = {}

    # Pack larger gantries first for crisp resolution and tight shelf packing
    ordered = sorted(SIGN_CATALOG, key=lambda s: (0 if s[1] == "gantry" else 1, -s[2] / max(0.01, s[3])))

    for fname, cat, mw, mh in ordered:
        path = os.path.join(ROAD_SIGN_DIR, fname)
        img = bpy.data.images.load(path, check_existing=False)
        sw, sh = img.size[0], img.size[1]
        buf = np.empty(sw * sh * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        bpy.data.images.remove(img)
        # Keep Blender bottom-to-top orientation for atlas storage
        arr = buf.reshape((sh, sw, 4))

        # Target pixel cell size preserving EXACT aspect ratio (zero distortion inside atlas!)
        aspect = sw / max(1.0, float(sh))
        if cat == "gantry":
            th = 252
            tw = min(636, max(128, int(round(th * aspect))))
            if tw == 636:
                th = max(64, int(round(tw / aspect)))
        elif cat in ("exit", "tunnel", "expressway"):
            max_side = 256
            if aspect >= 1.0:
                tw = max_side
                th = max(64, int(round(tw / aspect)))
            else:
                th = max_side
                tw = max(64, int(round(th * aspect)))
        else:
            max_side = 200
            if aspect >= 1.0:
                tw = max_side
                th = max(32, int(round(tw / aspect)))
            else:
                th = max_side
                tw = max(32, int(round(th * aspect)))

        if cur_x + tw + pad > atlas_size:
            cur_x = pad
            cur_y += row_h + pad
            row_h = 0
        if cur_y + th + pad > atlas_size:
            raise RuntimeError(f"Sign atlas overflow packing {fname} at y={cur_y}, th={th}")

        resized = _fit_rgba_bilinear(arr, tw, th)
        atlas[cur_y:cur_y + th, cur_x:cur_x + tw] = resized

        # Blender UV space: (0,0) bottom-left, (1,1) top-right
        u0 = cur_x / atlas_size
        v0 = cur_y / atlas_size
        u1 = (cur_x + tw) / atlas_size
        v1 = (cur_y + th) / atlas_size
        uv_map[fname] = {
            "category": cat,
            "w": mw,
            "h": mh,
            "uv": [round(u0, 6), round(v0, 6), round(u1, 6), round(v1, 6)],
            "px": [cur_x, cur_y, tw, th],
        }
        cur_x += tw + pad
        row_h = max(row_h, th)

    out_img = bpy.data.images.new(name="hk_signs_atlas", width=atlas_size, height=atlas_size, alpha=True, float_buffer=False)
    # CRITICAL in Blender 5.3.1: set colorspace BEFORE foreach_set (setting it after wipes pixels to black!)
    out_img.colorspace_settings.name = "sRGB"
    data = np.ascontiguousarray(np.clip(atlas, 0.0, 1.0), dtype=np.float32)
    out_img.pixels.foreach_set(data.ravel())
    out_img.update()
    out_img.filepath_raw = ATLAS_PNG
    out_img.file_format = "PNG"
    out_img.save()
    bpy.data.images.remove(out_img)

    meta = {"atlasSize": atlas_size, "count": len(uv_map), "signs": uv_map}
    with open(ATLAS_JSON, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)
    print(f"[SIGNS] Packed {len(uv_map)} official HK TD PNGs into {ATLAS_PNG} (used height={cur_y + row_h}/{atlas_size})", flush=True)
    return ATLAS_PNG, meta
