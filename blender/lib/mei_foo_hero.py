"""Single source of truth for the unified Mei Foo Interchange Hero bounding box & segment predicate.

Shared by:
  - blender/build_mei_foo_hero.py     (builds mei_foo_interchange_hero.glb + colliders_mei_foo_hero.glb)
  - blender/build_chunk_roads.py      (excludes hero segments so ZERO duplicates/Z-fighting)
  - blender/build_chunk_colliders.py  (excludes hero segments so ZERO duplicate colliders)
  - blender/tests/verify_solid_decks_and_terrain.py
"""
from __future__ import annotations

# Blender XY meters (Three.js X = bx, Three.js Z = -by)
# Covers Mei Foo Route 5 (Kwai Chung Rd / Lai Chi Kok Bridge) Exits 9 & 9A,
# Kwai Chung Interchange, Butterfly Valley Interchange, Ching Cheung Rd R7 viaducts,
# and Tsing Kwai Hwy R3 overhead spans.
HERO_BBOX: tuple[float, float, float, float] = (-3850.0, -2220.0, 2250.0, 3260.0)
HERO_CHUNKS: set[str] = {
    "mei_foo",
    "lai_chi_kok",
    "cheung_sha_wan",
    "highway_kowloon_whc",
    "highway_tsing_yi",
}


def is_mei_foo_hero_segment(seg: dict) -> bool:
    """True iff seg belongs exclusively to the unified mei_foo_interchange_hero GLB."""
    if seg.get("tunnel"):
        return False
    if seg.get("chunk") not in HERO_CHUNKS:
        return False
    pts = seg.get("pts") or ()
    if len(pts) < 2:
        return False
    cx = sum(p[0] for p in pts) / len(pts)
    cy = sum(-p[2] for p in pts) / len(pts)
    min_x, max_x, min_y, max_y = HERO_BBOX
    if not (min_x <= cx <= max_x and min_y <= cy <= max_y):
        return False
    return bool(
        seg.get("layer", 1) >= 2
        or seg.get("bridge")
        or seg.get("kind") in ("expressway", "trunk", "ramp")
    )


def get_hero_segment_ids(net: dict) -> set[int]:
    return {s["id"] for s in net.get("segments", []) if is_mei_foo_hero_segment(s)}
