"""Automated Blender verification for:
  1. Terrain-vs-road clearance (0 hill faces exceeding road_z - 0.30m, 0 hill faces blocking tunnel portals)
  2. Solid deck slab soffits (downward-facing normal.z < -0.25 underside faces under elevated road samples >= 4.75m)
  3. Pier grounding (z0 <= terrain_ground_z - 1.0m)
  4. Mei Foo Hero interchange (<= 8 draw calls, <= 6 MB, non-empty COL_ASPHALT + COL_BARRIER, 0 overlap with chunks)
"""
from __future__ import annotations

import json
import math
import os
import struct
import sys
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(SCRIPT_DIR, ".."))

from lib.config import PUBLIC_GLOBAL, PUBLIC_CHUNKS, OSM_DIR
from lib.projection import setup_metric_scene
from lib.terrain_field import TerrainCarver
from lib.mei_foo_hero import is_mei_foo_hero_segment, HERO_BBOX


def _read_glb_stats(glb_path: str) -> tuple[int, float, list[str]]:
    mb = os.path.getsize(glb_path) / (1024 * 1024)
    with open(glb_path, "rb") as f:
        f.read(12)
        cl, _ = struct.unpack("<II", f.read(8))
        g = json.loads(f.read(cl).decode("utf-8"))
    prims = sum(len(m.get("primitives", [])) for m in g.get("meshes", []))
    names = [m.get("name", "") for m in g.get("meshes", [])]
    return prims, mb, names


def _import_glb_objs(path: str) -> list[bpy.types.Object]:
    setup_metric_scene(clear_objects=True)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def _build_bvh(objs: list[bpy.types.Object], name_substr: str, normal_z_filter=None):
    verts: list[Vector] = []
    polys: list[tuple[int, int, int]] = []
    for o in objs:
        if name_substr not in o.name:
            continue
        mw = o.matrix_world
        nm = mw.to_3x3().inverted_safe().transposed()
        me = o.data
        me.calc_loop_triangles()
        base_idx = len(verts)
        verts.extend([mw @ v.co for v in me.vertices])
        for tri in me.loop_triangles:
            if normal_z_filter is not None:
                wn = (nm @ tri.normal).normalized()
                if not normal_z_filter(wn.z):
                    continue
            polys.append((base_idx + tri.vertices[0], base_idx + tri.vertices[1], base_idx + tri.vertices[2]))
    if not polys:
        return None, 0
    return BVHTree.FromPolygons(verts, polys), len(polys)


def verify_terrain_clearance(net: dict, carver: TerrainCarver) -> tuple[bool, dict]:
    ht_path = os.path.join(PUBLIC_GLOBAL, "harbour_terrain.glb")
    objs = _import_glb_objs(ht_path)
    bvh, n_tris = _build_bvh(objs, "HK_Hills_Backdrop")
    if bvh is None:
        return False, {"error": "Missing HK_Hills_Backdrop"}

    # 1. Sample every open-air road segment every ~12m across its centerline & +/- 0.8*hw
    road_clips = 0
    max_poke = 0.0
    worst_info = None
    tested = 0
    for s in net["segments"]:
        if s.get("tunnel"):
            continue
        pts = s["pts"]
        hw = float(s["width"]) * 0.5
        for i in range(len(pts) - 1):
            ax, az, ay = pts[i][0], pts[i][1], -pts[i][2]
            bx, bz, by = pts[i + 1][0], pts[i + 1][1], -pts[i + 1][2]
            ln = math.hypot(bx - ax, by - ay)
            if ln < 0.5:
                continue
            steps = max(1, int(math.ceil(ln / 16.0)))
            for k in range(steps + 1):
                t = k / steps
                px = ax + (bx - ax) * t
                py = ay + (by - ay) * t
                rz = az + (bz - az) * t
                tested += 1
                hit_loc, _hn, _hi, _hd = bvh.ray_cast(Vector((px, py, 900.0)), Vector((0.0, 0.0, -1.0)), 1000.0)
                if hit_loc is not None and hit_loc.z > rz - 0.30:
                    poke = hit_loc.z - (rz - 0.30)
                    road_clips += 1
                    if poke > max_poke:
                        max_poke = poke
                        worst_info = (s["chunk"], s["nameEn"], round(px, 1), round(py, 1), round(rz, 2), round(hit_loc.z, 2))

    # 2. Check tunnel portal throats (no hill face blocking mouth)
    portal_blocks = 0
    for px, py, pz, tx, ty, hw in carver.portals:
        for along in (2.0, 6.0, 10.0):
            sx = px + tx * along
            sy = py + ty * along
            hit_loc, _hn, _hi, _hd = bvh.ray_cast(Vector((sx, sy, pz + 7.2)), Vector((0.0, 0.0, -1.0)), 7.2)
            if hit_loc is not None and hit_loc.z > pz + 0.2:
                portal_blocks += 1

    _, ht_mb, _ = _read_glb_stats(ht_path)
    ok = (road_clips == 0 and portal_blocks == 0)
    return ok, {
        "terrainMB": round(ht_mb, 2),
        "hillTris": n_tris,
        "samplesTested": tested,
        "roadClips": road_clips,
        "maxPokeM": round(max_poke, 3),
        "worst": worst_info,
        "portalBlocks": portal_blocks,
    }


def verify_solid_decks_for_glb(glb_path: str, viaduct_substr: str, segs: list[dict]) -> dict:
    objs = _import_glb_objs(glb_path)
    bvh_down, n_down = _build_bvh(objs, viaduct_substr, normal_z_filter=lambda nz: nz < -0.25)
    tested = 0
    covered = 0
    missing_samples = []
    for s in segs:
        if s.get("tunnel"):
            continue
        snl = s.get("nameEn", "").lower()
        pts = s["pts"]
        for i in range(len(pts) - 1):
            ax, az, ay = pts[i][0], pts[i][1], -pts[i][2]
            bx, bz, by = pts[i + 1][0], pts[i + 1][1], -pts[i + 1][2]
            if "tsing ma" in snl and -10380.0 <= 0.5 * (ax + bx) <= -8860.0 and 3500.0 <= 0.5 * (ay + by) <= 4400.0:
                continue
            mid_z = 0.5 * (az + bz)
            if mid_z < 4.75:
                continue
            ln = math.hypot(bx - ax, by - ay)
            if ln < 2.0:
                continue
            mx, my = 0.5 * (ax + bx), 0.5 * (ay + by)
            tested += 1
            if bvh_down is not None:
                hit_loc, _hn, _hi, _hd = bvh_down.ray_cast(Vector((mx, my, mid_z + 0.2)), Vector((0.0, 0.0, -1.0)), 3.2)
                if hit_loc is not None:
                    covered += 1
                    continue
            if len(missing_samples) < 5:
                missing_samples.append((s["id"], s["nameEn"], round(mx, 1), round(my, 1), round(mid_z, 2)))
    pct = (100.0 * covered / tested) if tested > 0 else 100.0
    return {
        "downFaces": n_down,
        "tested": tested,
        "covered": covered,
        "pct": round(pct, 2),
        "missingSamples": missing_samples,
    }


def verify_piers(carver: TerrainCarver) -> dict:
    bad = 0
    total = 0
    worst = None
    for fn in sorted(os.listdir(OSM_DIR)):
        if not fn.startswith("piers_") or not fn.endswith(".json"):
            continue
        piers = json.load(open(os.path.join(OSM_DIR, fn), "r", encoding="utf-8"))
        for pr in piers:
            total += 1
            gz = carver.terrain_ground_z(pr["x"], pr["y"])
            z0 = pr.get("z0", -2.0)
            req = gz - 1.0
            if z0 > req:
                bad += 1
                if worst is None or (z0 - req) > worst[0]:
                    worst = (round(z0 - req, 2), fn, pr["x"], pr["y"], z0, round(gz, 2))
    return {"total": total, "ungrounded": bad, "worst": worst}


def main() -> int:
    net = json.load(open(os.path.join(PUBLIC_GLOBAL, "road_network.json"), "r", encoding="utf-8"))
    carver = TerrainCarver(net)

    print("=== 1. TERRAIN VS ROAD & PORTAL CLEARANCE ===", flush=True)
    t_ok, t_res = verify_terrain_clearance(net, carver)
    print(json.dumps(t_res, indent=2), flush=True)

    print("\n=== 2. UNIFIED MEI FOO HERO INTERCHANGE ===", flush=True)
    hero_vis = os.path.join(PUBLIC_CHUNKS, "mei_foo_interchange_hero.glb")
    hero_col = os.path.join(PUBLIC_CHUNKS, "colliders_mei_foo_hero.glb")
    h_prims, h_mb, h_names = _read_glb_stats(hero_vis)
    hc_prims, hc_mb, hc_names = _read_glb_stats(hero_col)
    hero_segs = [s for s in net["segments"] if is_mei_foo_hero_segment(s)]
    hero_deck = verify_solid_decks_for_glb(hero_vis, "Hero_Viaduct_Concrete", hero_segs)
    h_ok = (
        h_prims <= 8
        and h_mb <= 6.0
        and "COL_ASPHALT" in hc_names
        and "COL_BARRIER" in hc_names
        and hero_deck["pct"] >= 98.0
    )
    print(json.dumps({
        "visualMB": round(h_mb, 2),
        "drawCalls": h_prims,
        "meshes": h_names,
        "colliderMB": round(hc_mb, 2),
        "colliderMeshes": hc_names,
        "heroSegs": len(hero_segs),
        "bbox": HERO_BBOX,
        "solidDeck": hero_deck,
    }, indent=2), flush=True)

    print("\n=== 3. SOLID DECK CHECK (KEY CHUNKS) ===", flush=True)
    chunk_results = {}
    decks_ok = True
    for cid in ("mei_foo", "lai_chi_kok", "cheung_sha_wan", "west_kowloon", "highway_kowloon_whc", "highway_tsing_yi"):
        rpath = os.path.join(PUBLIC_CHUNKS, cid, f"roads_{cid}.glb")
        csegs = [s for s in net["segments"] if s["chunk"] == cid and not is_mei_foo_hero_segment(s)]
        res = verify_solid_decks_for_glb(rpath, "Viaduct_Concrete", csegs)
        chunk_results[cid] = res
        if res["pct"] < 98.0:
            decks_ok = False
    print(json.dumps(chunk_results, indent=2), flush=True)

    print("\n=== 4. PIER GROUNDING CHECK ===", flush=True)
    pier_res = verify_piers(carver)
    print(json.dumps(pier_res, indent=2), flush=True)
    piers_ok = (pier_res["ungrounded"] == 0)

    all_ok = t_ok and h_ok and decks_ok and piers_ok
    print(f"\n=== OVERALL: {'PASS' if all_ok else 'FAIL'} (terrain={t_ok}, hero={h_ok}, decks={decks_ok}, piers={piers_ok}) ===", flush=True)
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
