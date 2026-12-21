"""Download & parse Geofabrik hong-kong-latest.osm.pbf into compact JSON files.

Pure-Python protobuf + zlib parser (zero external pip dependencies beyond stdlib + requests).
Runs inside Blender 5.3.1's bundled Python 3.13.

Outputs:
  assets/osm/hk_corridor_osm.json   (drivable highway ways, tramways, coastlines, MTR stations)
  assets/osm/hk_buildings_osm.json  (building footprints with height/levels/name tags)
"""
import json
import math
import os
import struct
import zlib
import requests

PROJECT_ROOT = r"c:\Users\yalvi\Downloads\kowloon-drive-hk"
OSM_DIR = os.path.join(PROJECT_ROOT, "assets", "osm")
os.makedirs(OSM_DIR, exist_ok=True)

PBF_URL = "https://download.geofabrik.de/asia/china/hong-kong-latest.osm.pbf"
PBF_PATH = os.path.join(OSM_DIR, "hong-kong-latest.osm.pbf")
ROADS_OUT = os.path.join(OSM_DIR, "hk_corridor_osm.json")
BLDGS_OUT = os.path.join(OSM_DIR, "hk_buildings_osm.json")

# Master bounding box matching Whole_Map_HighDensity_Outline_4K.png
SOUTH, NORTH = 22.2780, 22.3720
WEST, EAST = 114.0470, 114.1990
# Slightly padded node capture box so ways crossing the boundary stay intact
NS, NN = 22.2700, 22.3800
NW, NE = 114.0400, 114.2050

DRIVABLE_HIGHWAYS = frozenset({
    "motorway", "motorway_link", "trunk", "trunk_link",
    "primary", "primary_link", "secondary", "secondary_link",
    "tertiary", "tertiary_link", "residential", "unclassified",
    "service", "living_street", "busway",
})

KEEP_ROAD_TAGS = (
    "highway", "railway", "name", "name:en", "name:zh", "name:zh-Hant",
    "ref", "oneway", "lanes", "layer", "bridge", "tunnel",
    "junction", "maxspeed", "bus:lanes", "surface", "service",
    "access", "motor_vehicle",
)


def download_pbf():
    if os.path.exists(PBF_PATH) and os.path.getsize(PBF_PATH) > 30_000_000:
        print(f"[PBF] Using cached {PBF_PATH} ({os.path.getsize(PBF_PATH) // 1_000_000} MB)", flush=True)
        return
    print(f"[PBF] Downloading {PBF_URL} ...", flush=True)
    with requests.get(PBF_URL, stream=True, timeout=180) as r:
        r.raise_for_status()
        total = int(r.headers.get("Content-Length", 0))
        done = 0
        tmp_path = PBF_PATH + ".part"
        with open(tmp_path, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if chunk:
                    f.write(chunk)
                    done += len(chunk)
                    if total and (done // (10 * 1024 * 1024)) != ((done - len(chunk)) // (10 * 1024 * 1024)):
                        print(f"[PBF]   {done * 100 // total}% ({done // 1_000_000}/{total // 1_000_000} MB)", flush=True)
        os.replace(tmp_path, PBF_PATH)
    print(f"[PBF] Downloaded {os.path.getsize(PBF_PATH)} bytes", flush=True)


# --- Minimal Fast Protobuf Wire Decoder ---

def _read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    res = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        res |= (b & 0x7F) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7


def _read_packed_varints(buf: bytes, start: int, end: int) -> list[int]:
    out = []
    pos = start
    while pos < end:
        res = 0
        shift = 0
        while True:
            b = buf[pos]
            pos += 1
            res |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
        out.append(res)
    return out


def _zigzag(v: int) -> int:
    return (v >> 1) ^ -(v & 1)


def _iter_fields(buf: bytes, start: int = 0, end: int | None = None):
    if end is None:
        end = len(buf)
    pos = start
    while pos < end:
        key, pos = _read_varint(buf, pos)
        field_no = key >> 3
        wire_type = key & 7
        if wire_type == 0:
            val, pos = _read_varint(buf, pos)
            yield field_no, 0, val, 0
        elif wire_type == 2:
            ln, pos = _read_varint(buf, pos)
            yield field_no, 2, pos, pos + ln
            pos += ln
        elif wire_type == 1:
            yield field_no, 1, pos, pos + 8
            pos += 8
        elif wire_type == 5:
            yield field_no, 5, pos, pos + 4
            pos += 4
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire_type}")


def _decode_blob(raw: bytes) -> bytes:
    for fn, wt, s, e in _iter_fields(raw):
        if fn == 1 and wt == 2:  # raw
            return raw[s:e]
        if fn == 3 and wt == 2:  # zlib_data
            return zlib.decompress(raw[s:e])
    raise ValueError("Unsupported Blob compression (neither raw nor zlib)")


def _decode_header_type(header_bytes: bytes) -> str:
    for fn, wt, s, e in _iter_fields(header_bytes):
        if fn == 1 and wt == 2:
            return header_bytes[s:e].decode("ascii", errors="ignore")
    return ""


def _decode_data_size(header_bytes: bytes) -> int:
    for fn, wt, s, e in _iter_fields(header_bytes):
        if fn == 3 and wt == 0:
            return s
    return 0


def _haversine_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp * 0.5) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl * 0.5) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def parse_pbf():
    nodes: dict[int, tuple[float, float]] = {}
    stations: list[dict] = []
    roads: list[dict] = []
    coastlines: list[list[list[float]]] = []
    buildings: list[dict] = []

    block_idx = 0
    way_seen = 0
    node_seen = 0

    with open(PBF_PATH, "rb") as f:
        while True:
            hdr_len_bytes = f.read(4)
            if not hdr_len_bytes:
                break
            hdr_len = struct.unpack(">I", hdr_len_bytes)[0]
            hdr_bytes = f.read(hdr_len)
            btype = _decode_header_type(hdr_bytes)
            datasize = _decode_data_size(hdr_bytes)
            blob_bytes = f.read(datasize)
            if btype != "OSMData":
                continue

            block_idx += 1
            data = _decode_blob(blob_bytes)

            strings: list[str] = []
            gran = 100
            lat_off = 0
            lon_off = 0
            groups: list[tuple[int, int]] = []

            for fn, wt, a, b in _iter_fields(data):
                if fn == 1 and wt == 2:
                    for sfn, swt, sa, sb in _iter_fields(data, a, b):
                        if sfn == 1 and swt == 2:
                            strings.append(data[sa:sb].decode("utf-8", errors="replace"))
                elif fn == 2 and wt == 2:
                    groups.append((a, b))
                elif fn == 17 and wt == 0:
                    gran = a
                elif fn == 19 and wt == 0:
                    lat_off = a
                elif fn == 20 and wt == 0:
                    lon_off = a

            for ga, gb in groups:
                for pfn, pwt, pa, pb in _iter_fields(data, ga, gb):
                    if pfn == 2 and pwt == 2:
                        # DenseNodes
                        d_ids = d_lats = d_lons = d_kv = None
                        for dfn, dwt, da, db in _iter_fields(data, pa, pb):
                            if dfn == 1 and dwt == 2:
                                d_ids = _read_packed_varints(data, da, db)
                            elif dfn == 8 and dwt == 2:
                                d_lats = _read_packed_varints(data, da, db)
                            elif dfn == 9 and dwt == 2:
                                d_lons = _read_packed_varints(data, da, db)
                            elif dfn == 10 and dwt == 2:
                                d_kv = _read_packed_varints(data, da, db)
                        if d_ids is None:
                            continue
                        nid = 0
                        alat = 0
                        alon = 0
                        kv_idx = 0
                        kv_len = len(d_kv) if d_kv else 0
                        n_count = len(d_ids)
                        node_seen += n_count
                        for i in range(n_count):
                            nid += _zigzag(d_ids[i])
                            alat += _zigzag(d_lats[i])
                            alon += _zigzag(d_lons[i])
                            lat = 1e-9 * (lat_off + gran * alat)
                            lon = 1e-9 * (lon_off + gran * alon)
                            in_pad = NS <= lat <= NN and NW <= lon <= NE
                            if in_pad:
                                nodes[nid] = (round(lat, 6), round(lon, 6))
                            if d_kv is not None and kv_idx < kv_len:
                                if d_kv[kv_idx] == 0:
                                    kv_idx += 1
                                else:
                                    is_station = False
                                    t_en = t_zh = t_name = ""
                                    while kv_idx < kv_len and d_kv[kv_idx] != 0:
                                        k = strings[d_kv[kv_idx]]
                                        v = strings[d_kv[kv_idx + 1]]
                                        kv_idx += 2
                                        if k == "railway" and v == "station":
                                            is_station = True
                                        elif k == "name:en":
                                            t_en = v
                                        elif k in ("name:zh-Hant", "name:zh"):
                                            t_zh = v
                                        elif k == "name":
                                            t_name = v
                                    kv_idx += 1
                                    if is_station and SOUTH <= lat <= NORTH and WEST <= lon <= EAST:
                                        stations.append({
                                            "id": nid,
                                            "lat": round(lat, 6),
                                            "lon": round(lon, 6),
                                            "name": t_en or t_name,
                                            "name_zh": t_zh,
                                        })

                    elif pfn == 3 and pwt == 2:
                        # Way
                        way_seen += 1
                        wid = 0
                        keys = vals = refs = None
                        for wfn, wwt, wa, wb in _iter_fields(data, pa, pb):
                            if wfn == 1 and wwt == 0:
                                wid = wa
                            elif wfn == 2 and wwt == 2:
                                keys = _read_packed_varints(data, wa, wb)
                            elif wfn == 3 and wwt == 2:
                                vals = _read_packed_varints(data, wa, wb)
                            elif wfn == 8 and wwt == 2:
                                refs = _read_packed_varints(data, wa, wb)
                        if not keys or not vals or not refs:
                            continue
                        tags = {}
                        for k_i, v_i in zip(keys, vals):
                            tags[strings[k_i]] = strings[v_i]

                        hw = tags.get("highway")
                        rw = tags.get("railway")
                        nat = tags.get("natural")
                        bldg = tags.get("building")

                        is_road = (hw in DRIVABLE_HIGHWAYS and tags.get("area") != "yes")
                        is_tram = (rw == "tram")
                        is_coast = (nat == "coastline")
                        is_bldg = (bldg is not None and bldg != "no")
                        if not (is_road or is_tram or is_coast or is_bldg):
                            continue

                        coords = []
                        acc = 0
                        in_master = False
                        for dr in refs:
                            acc += _zigzag(dr)
                            pt = nodes.get(acc)
                            if pt is not None:
                                coords.append([pt[0], pt[1]])
                                if SOUTH <= pt[0] <= NORTH and WEST <= pt[1] <= EAST:
                                    in_master = True
                        if not in_master or len(coords) < 2:
                            continue

                        if is_coast:
                            coastlines.append(coords)
                        elif is_road or is_tram:
                            ctags = {k: tags[k] for k in KEEP_ROAD_TAGS if k in tags}
                            roads.append({"id": wid, "tags": ctags, "geom": coords})
                        elif is_bldg and len(coords) >= 4:
                            pts = coords[:-1] if coords[0] == coords[-1] else coords
                            if len(pts) < 3:
                                continue
                            h = None
                            raw_h = tags.get("height", "")
                            if raw_h:
                                try:
                                    h = float(str(raw_h).lower().replace("m", "").strip().split()[0])
                                except Exception:
                                    h = None
                            lvl = None
                            raw_l = tags.get("building:levels", "")
                            if raw_l:
                                try:
                                    lvl = float(str(raw_l).strip().split(";")[0])
                                except Exception:
                                    lvl = None
                            buildings.append({
                                "id": wid,
                                "pts": pts,
                                "btype": bldg,
                                "h": round(h, 1) if h else None,
                                "lvl": round(lvl, 1) if lvl else None,
                                "name": tags.get("name:en") or tags.get("name", ""),
                                "name_zh": tags.get("name:zh-Hant") or tags.get("name:zh", ""),
                            })

            if block_idx % 20 == 0:
                print(f"[PBF] Block {block_idx}: nodes={len(nodes)} roads={len(roads)} bldgs={len(buildings)}", flush=True)

    # Compute real road stats
    total_len_m = 0.0
    seg_count = 0
    for w in roads:
        if w["tags"].get("highway"):
            g = w["geom"]
            seg_count += len(g) - 1
            for i in range(len(g) - 1):
                total_len_m += _haversine_m(g[i][0], g[i][1], g[i + 1][0], g[i + 1][1])

    stats = {
        "way_count": len(roads),
        "segment_count": seg_count,
        "total_km": round(total_len_m / 1000.0, 2),
        "station_count": len(stations),
        "coastline_count": len(coastlines),
        "building_count": len(buildings),
        "blocks_parsed": block_idx,
        "raw_nodes_seen": node_seen,
        "raw_ways_seen": way_seen,
    }
    print(f"[PBF] PARSE COMPLETE: {stats}", flush=True)

    with open(ROADS_OUT, "w", encoding="utf-8") as f:
        json.dump({
            "bounds": {"south": SOUTH, "north": NORTH, "west": WEST, "east": EAST},
            "stats": stats,
            "ways": roads,
            "stations": stations,
            "coastlines": coastlines,
        }, f, ensure_ascii=False)

    with open(BLDGS_OUT, "w", encoding="utf-8") as f:
        json.dump({"count": len(buildings), "buildings": buildings}, f, ensure_ascii=False)

    print(f"[PBF] SAVED {ROADS_OUT} ({os.path.getsize(ROADS_OUT)//1_000_000} MB)", flush=True)
    print(f"[PBF] SAVED {BLDGS_OUT} ({os.path.getsize(BLDGS_OUT)//1_000_000} MB)", flush=True)


if __name__ == "__main__":
    download_pbf()
    parse_pbf()
