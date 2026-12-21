"""Unified paths, chunk bounds, and district metadata for the HK Driving Simulator Blender pipeline."""
import os

BLENDER_BIN = os.environ.get(
    "BLENDER_BIN",
    r"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe",
)

PROJECT_ROOT = r"c:\Users\yalvi\Downloads\kowloon-drive-hk"
ASSETS_SOURCE = os.path.join(PROJECT_ROOT, "assets", "source")
ROAD_SIGN_DIR = os.path.join(ASSETS_SOURCE, "Road Sign")
HERO_GTR_SOURCE = os.path.join(
    ASSETS_SOURCE, "2013_nissan_gt-r_black_edition_ultimate_-_patrol.glb"
)
OSM_DIR = os.path.join(PROJECT_ROOT, "assets", "osm")
OSM_ROADS_JSON = os.path.join(OSM_DIR, "hk_corridor_osm.json")
OSM_BUILDINGS_JSON = os.path.join(OSM_DIR, "hk_buildings_osm.json")
LANDSD_DIR = os.path.join(PROJECT_ROOT, "assets", "landsd")
GEN_TEX_DIR = os.path.join(PROJECT_ROOT, "assets", "generated_textures")

PUBLIC_DIR = os.path.join(PROJECT_ROOT, "public")
PUBLIC_ASSETS = os.path.join(PUBLIC_DIR, "assets")
PUBLIC_CHUNKS = os.path.join(PUBLIC_ASSETS, "chunks")
PUBLIC_GLOBAL = os.path.join(PUBLIC_ASSETS, "global")
PUBLIC_SIGNS = os.path.join(PUBLIC_ASSETS, "signs")

for _d in (LANDSD_DIR, GEN_TEX_DIR, PUBLIC_CHUNKS, PUBLIC_GLOBAL, PUBLIC_SIGNS):
    os.makedirs(_d, exist_ok=True)

# Master WGS84 bounding box matching Whole_Map_HighDensity_Outline_4K.png
MASTER_BOUNDS = {
    "south": 22.2780,
    "north": 22.3720,
    "west": 114.0470,
    "east": 114.1990,
}

# Ordered 13 chunks: priority districts checked first, fallback to highway corridors.
# Each entry: (chunk_id, name_en, name_zh, south, north, west, east)
CHUNK_DEFS = [
    ("sheung_wan",      "Sheung Wan",      "上環",     22.2800, 22.2915, 114.1475, 114.1620),
    ("sai_ying_pun",    "Sai Ying Pun",    "西營盤",   22.2800, 22.2935, 114.1320, 114.1475),
    ("tst",             "Tsim Sha Tsui",   "尖沙咀",   22.2915, 22.3045, 114.1665, 114.1860),
    ("west_kowloon",    "West Kowloon",    "西九龍",   22.2960, 22.3235, 114.1500, 114.1665),
    ("yau_ma_tei",      "Yau Ma Tei",      "油麻地",   22.3045, 22.3155, 114.1665, 114.1830),
    ("mong_kok",        "Mong Kok",        "旺角",     22.3155, 22.3235, 114.1645, 114.1820),
    ("prince_edward",   "Prince Edward",   "太子",     22.3235, 22.3315, 114.1620, 114.1820),
    ("sham_shui_po",    "Sham Shui Po",    "深水埗",   22.3235, 22.3365, 114.1520, 114.1645),
    ("cheung_sha_wan",  "Cheung Sha Wan",  "長沙灣",   22.3290, 22.3420, 114.1430, 114.1555),
    ("lai_chi_kok",     "Lai Chi Kok",     "荔枝角",   22.3335, 22.3465, 114.1355, 114.1465),
    ("mei_foo",         "Mei Foo",         "美孚",     22.3310, 22.3455, 114.1260, 114.1400),
    ("highway_tsing_yi","Tsing Yi / Lantau Hwy", "青衣／大嶼山公路", 22.2780, 22.3720, 114.0470, 114.1260),
    ("highway_kowloon_whc", "Kowloon Hwy / WHC", "西九龍公路／西隧", 22.2780, 22.3720, 114.1260, 114.1990),
]

CHUNK_IDS = [c[0] for c in CHUNK_DEFS]
CHUNK_META = {
    c[0]: {
        "id": c[0],
        "nameEn": c[1],
        "nameZh": c[2],
        "south": c[3],
        "north": c[4],
        "west": c[5],
        "east": c[6],
    }
    for c in CHUNK_DEFS
}

def assign_chunk(lat: float, lon: float) -> str:
    """Assigns a WGS84 point deterministically to exactly one chunk."""
    for cid, _en, _zh, s, n, w, e in CHUNK_DEFS:
        if s <= lat <= n and w <= lon <= e:
            return cid
    if lon < 114.1260:
        return "highway_tsing_yi"
    return "highway_kowloon_whc"

def chunk_dir(chunk_id: str) -> str:
    d = os.path.join(PUBLIC_CHUNKS, chunk_id)
    os.makedirs(d, exist_ok=True)
    return d
