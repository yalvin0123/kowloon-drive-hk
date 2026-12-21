"""Build sculpted low-poly Hong Kong LHT traffic archetype kit (public/assets/global/traffic_kit.glb).

Archetypes (all forward = +Y in Blender -> -Z in glTF/Three.js, wheels resting flush at Z=0):
  Traffic_Taxi      (HK Red urban taxi + silver roof + illuminated TAXI roof sign)
  Traffic_Bus       (KMB Red/Gold double-decker + dual window decks + amber route boards + 3 axles)
  Traffic_MinibusG  (HK Green/Cream 19-seat minibus + wrap windows + amber route box)
  Traffic_MinibusR  (HK Red/Cream 19-seat minibus + wrap windows + amber route box)
  Traffic_Sedan     (Modern neutral-silver urban sedan — supports per-instance color variety)

Every archetype features:
  - 12-sided cylindrical tires + bright metallic alloy rims (ZERO square Lego wheels!)
  - Sloped hoods, raked windshields, rear glass, curved/chamfered roofs, front & rear bumpers
  - Separate emissive material slots: _head, _tail, _brake (plus _body, _upper, _dark, _alloy, _trim)
"""
import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPT_DIR)

from lib.config import PUBLIC_GLOBAL
from lib.projection import setup_metric_scene, export_glb


def _mat(name, rgb, rough=0.28, metal=0.25, emit=None, emit_str=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit is not None and emit_str > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emit_str
    return m


def _box(bm, cx, cy, z0, z1, w, l, mat_idx=0):
    hw, hl = w * 0.5, l * 0.5
    pts = [
        (cx - hw, cy - hl, z0), (cx + hw, cy - hl, z0), (cx + hw, cy + hl, z0), (cx - hw, cy + hl, z0),
        (cx - hw, cy - hl, z1), (cx + hw, cy - hl, z1), (cx + hw, cy + hl, z1), (cx - hw, cy + hl, z1),
    ]
    vs = [bm.verts.new(Vector(p)) for p in pts]
    for fidx in ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        f = bm.faces.new([vs[i] for i in fidx])
        f.material_index = mat_idx


def _extrude_side_profile(bm, profile_yz: list[tuple[float, float]], half_w: float, mat_idx=0, side_taper_top=0.0, top_z_thresh=99.0):
    """Extrudes a closed convex CCW 2D profile in (y, z) symmetrically along X in [-half_w, +half_w]."""
    n = len(profile_yz)
    vl = []
    vr = []
    for y, z in profile_yz:
        hw = half_w - (side_taper_top if z >= top_z_thresh else 0.0)
        vl.append(bm.verts.new(Vector((-hw, y, z))))
        vr.append(bm.verts.new(Vector((+hw, y, z))))
    # Left & right side caps
    fl = bm.faces.new(list(reversed(vl)))
    fl.material_index = mat_idx
    fr = bm.faces.new(vr)
    fr.material_index = mat_idx
    # Perimeter connecting quads
    for i in range(n):
        ni = (i + 1) % n
        f = bm.faces.new([vl[i], vl[ni], vr[ni], vr[i]])
        f.material_index = mat_idx


def _add_wheel(bm, cx: float, cy: float, radius: float, width: float, segs: int = 12, tire_mat=2, rim_mat=6):
    """12-sided cylindrical tire resting flush at Z=0, axis along X, with recessed metallic alloy rim."""
    cz = radius
    x_in = cx - width * 0.5
    x_out = cx + width * 0.5
    sgn = 1.0 if cx >= 0.0 else -1.0
    x_face = x_out if sgn > 0 else x_in
    x_rim = x_face + sgn * 0.012
    rim_r = radius * 0.58

    ring_in = []
    ring_out = []
    ring_rim_in = []
    ring_rim_out = []
    for i in range(segs):
        a = (i / segs) * math.tau
        dy = math.cos(a)
        dz = math.sin(a)
        ring_in.append(bm.verts.new(Vector((x_in, cy + dy * radius, cz + dz * radius))))
        ring_out.append(bm.verts.new(Vector((x_out, cy + dy * radius, cz + dz * radius))))
        ring_rim_in.append(bm.verts.new(Vector((x_face, cy + dy * rim_r, cz + dz * rim_r))))
        ring_rim_out.append(bm.verts.new(Vector((x_rim, cy + dy * rim_r, cz + dz * rim_r))))

    # Tread quads
    for i in range(segs):
        ni = (i + 1) % segs
        f = bm.faces.new([ring_in[i], ring_out[i], ring_out[ni], ring_in[ni]])
        f.material_index = tire_mat

    # Inner cap
    f_in = bm.faces.new(list(reversed(ring_in)))
    f_in.material_index = tire_mat

    # Outer tire sidewall ring
    outer_ring = ring_out if sgn > 0 else ring_in
    for i in range(segs):
        ni = (i + 1) % segs
        verts = (
            [outer_ring[i], outer_ring[ni], ring_rim_in[ni], ring_rim_in[i]]
            if sgn > 0
            else [outer_ring[ni], outer_ring[i], ring_rim_in[i], ring_rim_in[ni]]
        )
        f = bm.faces.new(verts)
        f.material_index = tire_mat

    # Alloy wheel rim cap + bevel collar
    for i in range(segs):
        ni = (i + 1) % segs
        verts = (
            [ring_rim_in[i], ring_rim_in[ni], ring_rim_out[ni], ring_rim_out[i]]
            if sgn > 0
            else [ring_rim_in[ni], ring_rim_in[i], ring_rim_out[i], ring_rim_out[ni]]
        )
        f = bm.faces.new(verts)
        f.material_index = rim_mat
    f_rim = bm.faces.new(ring_rim_out if sgn > 0 else list(reversed(ring_rim_out)))
    f_rim.material_index = rim_mat


def _finalize_car(name, bm, body_rgb, roof_rgb, col, body_metal=0.35, body_rough=0.22):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()

    # Smooth cylindrical wheel treads & subtle curved roof shading while keeping crisp creases
    for p in me.polygons:
        p.use_smooth = False

    # Material slots:
    # 0=body, 1=upper/roof, 2=dark glass/tire, 3=headlight/amber, 4=taillight, 5=brake, 6=alloy, 7=trim/bumper
    me.materials.append(_mat(f"{name}_body",  body_rgb, body_rough, body_metal))
    me.materials.append(_mat(f"{name}_upper", roof_rgb, 0.26, 0.22))
    me.materials.append(_mat(f"{name}_dark",  (0.04, 0.05, 0.08), 0.10, 0.58))
    me.materials.append(_mat(f"{name}_head",  (1.00, 0.94, 0.78), 0.12, 0.0, (1.00, 0.90, 0.62), 2.8))
    me.materials.append(_mat(f"{name}_tail",  (0.92, 0.06, 0.06), 0.14, 0.0, (1.00, 0.08, 0.06), 2.2))
    me.materials.append(_mat(f"{name}_brake", (1.00, 0.12, 0.08), 0.12, 0.0, (1.00, 0.08, 0.04), 3.6))
    me.materials.append(_mat(f"{name}_alloy", (0.78, 0.80, 0.84), 0.22, 0.90))
    me.materials.append(_mat(f"{name}_trim",  (0.09, 0.10, 0.12), 0.64, 0.18))

    obj = bpy.data.objects.new(name, me)
    col.objects.link(obj)
    return obj


def _build_sedan_or_taxi(name, body_rgb, roof_rgb, w, l, col, h=1.52, is_taxi=False, body_metal=0.45):
    bm = bmesh.new()
    hw = w * 0.5
    hl = l * 0.5
    belt_z = h * 0.60
    roof_z = h

    # Sculpted lower body side profile (sloped hood & trunk)
    lower_prof = [
        (-hl + 0.08, 0.26),
        ( hl - 0.08, 0.26),
        ( hl,        0.48),
        ( hl - 0.06, h * 0.52),
        ( hl - 0.96, belt_z),       # cowl / base of windshield
        (-hl + 0.84, belt_z + 0.02),# base of rear glass
        (-hl + 0.05, h * 0.56),     # trunk lip
        (-hl,        0.52),
    ]
    _extrude_side_profile(bm, lower_prof, hw, mat_idx=0, side_taper_top=0.04, top_z_thresh=h * 0.53)

    # Dark tinted wraparound greenhouse glass band (protrudes proud on front, back & sides — NEVER buried inside opaque silver shell!)
    glass_prof = [
        (-hl + 0.86, belt_z - 0.01),
        ( hl - 0.98, belt_z - 0.02),
        ( hl - 1.50, roof_z - 0.10),
        (-hl + 1.32, roof_z - 0.10),
    ]
    _extrude_side_profile(bm, glass_prof, hw - 0.105, mat_idx=2, side_taper_top=0.085, top_z_thresh=roof_z - 0.18)

    # Roof cap & subtle A/B/C pillar framing sitting cleanly ABOVE the dark glass
    roof_prof = [
        (-hl + 1.28, roof_z - 0.11),
        ( hl - 1.48, roof_z - 0.11),
        ( hl - 1.66, roof_z),
        (-hl + 1.46, roof_z),
    ]
    _extrude_side_profile(bm, roof_prof, hw - 0.18, mat_idx=1, side_taper_top=0.04, top_z_thresh=roof_z - 0.04)
    # Dark B-pillars bisecting side windows cleanly
    _box(bm, 0.0, -0.05, belt_z, roof_z - 0.08, (hw - 0.095) * 2.0, 0.10, 7)

    # Front & rear dark bumpers + grille + dark wheel-well backing plates
    _box(bm, 0.0,  hl + 0.02, 0.22, 0.48, w * 0.96, 0.16, 7)
    _box(bm, 0.0, -hl - 0.02, 0.24, 0.50, w * 0.96, 0.16, 7)
    _box(bm, 0.0,  hl - 0.01, 0.50, 0.72, w * 0.50, 0.07, 7)
    # Alloy front grille surround & rear license plate accent
    _box(bm, 0.0,  hl + 0.02, 0.54, 0.68, w * 0.36, 0.03, 6)
    _box(bm, 0.0, -hl - 0.03, 0.52, 0.63, 0.46, 0.03, 1)

    # Iconic HK illuminated TAXI roof sign
    if is_taxi:
        _box(bm, 0.0, 0.08, roof_z - 0.01, roof_z + 0.05, 0.62, 0.26, 7)
        _box(bm, 0.0, 0.08, roof_z + 0.05, roof_z + 0.22, 0.56, 0.20, 3)

    # 12-sided cylindrical tires + alloy rims (flush at Z=0) + dark recessed wheel arches
    wr = 0.32
    ww = 0.22
    for sx in (-1.0, 1.0):
        for wy in (-hl + 0.90, hl - 0.88):
            _box(bm, sx * (hw - 0.09), wy, 0.24, wr * 2.0 + 0.07, 0.18, wr * 2.25, 7)
            _add_wheel(bm, sx * (hw - 0.02), wy, wr, ww, segs=12, tire_mat=2, rim_mat=6)

    # Headlights (+Y), Taillights (-Y), and dedicated Brake light bar
    for sx in (-w * 0.34, w * 0.34):
        _box(bm, sx,  hl - 0.01, 0.56, 0.74, 0.36, 0.09, 3)
        _box(bm, sx, -hl + 0.01, 0.60, 0.78, 0.38, 0.09, 4)
        _box(bm, sx, -hl + 0.00, 0.63, 0.71, 0.18, 0.10, 5)
    # High-mount center brake bar
    _box(bm, 0.0, -hl + 1.12, roof_z - 0.17, roof_z - 0.12, 0.44, 0.09, 5)

    return _finalize_car(name, bm, body_rgb, roof_rgb, col, body_metal=body_metal)


def _build_kmb_bus(name, col):
    bm = bmesh.new()
    w, l = 2.54, 11.9
    hw, hl = w * 0.5, l * 0.5

    # Lower deck (KMB iconic crimson red skirt + lower body)
    lower_prof = [
        (-hl,        0.34),
        ( hl,        0.34),
        ( hl,        1.98),
        ( hl - 0.14, 2.08),
        (-hl,        2.08),
    ]
    _extrude_side_profile(bm, lower_prof, hw, mat_idx=0)

    # Upper deck (KMB champagne gold)
    upper_prof = [
        (-hl,        2.08),
        ( hl - 0.10, 2.08),
        ( hl - 0.18, 4.10),
        ( hl - 0.36, 4.28),
        (-hl + 0.14, 4.28),
        (-hl,        4.14),
    ]
    _extrude_side_profile(bm, upper_prof, hw - 0.02, mat_idx=1)

    # Dual dark recessed panoramic window decks (lower + upper) + rear window
    _box(bm, 0.0, -0.02, 1.24, 1.94, w + 0.032, l * 0.94, 2)
    _box(bm, 0.0, -0.06, 2.74, 3.68, w + 0.032, l * 0.94, 2)
    # Tall raked front lower & upper windshields
    _box(bm, 0.0, hl - 0.01, 1.02, 1.98, w * 0.92, 0.12, 2)
    _box(bm, 0.0, hl - 0.12, 2.74, 3.74, w * 0.90, 0.12, 2)
    # Rear dark engine louvre & upper rear window + HK license plates
    _box(bm, 0.0, -hl - 0.01, 2.86, 3.68, w * 0.86, 0.08, 2)
    _box(bm, 0.0, -hl - 0.01, 0.72, 1.18, w * 0.42, 0.08, 7)
    _box(bm, 0.0, -hl - 0.03, 0.56, 0.68, 0.52, 0.04, 1)
    _box(bm, 0.0,  hl + 0.03, 0.52, 0.64, 0.52, 0.04, 1)

    # Front & rear dark bumpers + side air intake grille + roof AC pods (smooth low-poly bumps)
    _box(bm, 0.0,  hl + 0.02, 0.30, 0.62, w * 0.98, 0.14, 7)
    _box(bm, 0.0, -hl - 0.02, 0.32, 0.66, w * 0.98, 0.14, 7)
    _box(bm, 0.0,  0.0,       4.26, 4.44, w * 0.70, 5.2, 1)

    # Glowing amber front & side route display boards
    _box(bm, 0.0, hl - 0.10, 2.18, 2.54, w * 0.62, 0.08, 3)
    _box(bm, -hw - 0.02, hl - 2.6, 2.18, 2.48, 0.05, 1.25, 3)
    _box(bm,  hw + 0.02, hl - 2.6, 2.18, 2.48, 0.05, 1.25, 3)
    _box(bm, 0.0, -hl - 0.01, 2.22, 2.52, 0.78, 0.06, 3)

    # 3 axles (6 cylindrical 12-sided wheels with alloy rims, authentic HK 12m double-decker!)
    wr = 0.50
    ww = 0.28
    for sx in (-1.0, 1.0):
        for wy in (-hl + 2.15, -hl + 3.55, hl - 2.35):
            _add_wheel(bm, sx * (hw - 0.04), wy, wr, ww, segs=12, tire_mat=2, rim_mat=6)

    # Headlights, taillights & brake lights
    for sx in (-w * 0.36, w * 0.36):
        _box(bm, sx,  hl + 0.01, 0.68, 0.90, 0.36, 0.08, 3)
        _box(bm, sx, -hl - 0.01, 0.72, 1.06, 0.34, 0.08, 4)
        _box(bm, sx, -hl - 0.01, 0.98, 1.18, 0.34, 0.09, 5)
    # High-level rear brake lights
    for sx in (-w * 0.34, w * 0.34):
        _box(bm, sx, -hl - 0.01, 3.82, 3.98, 0.28, 0.08, 5)

    return _finalize_car(name, bm, (0.76, 0.07, 0.07), (0.82, 0.64, 0.26), col, body_metal=0.25, body_rough=0.26)


def _build_minibus(name, body_rgb, col):
    bm = bmesh.new()
    w, l = 2.12, 6.85
    hw, hl = w * 0.5, l * 0.5

    # Cream/beige upper shell + green/red signature HK lower body
    lower_prof = [
        (-hl,        0.30),
        ( hl,        0.30),
        ( hl,        1.04),
        ( hl - 0.16, 1.28),
        (-hl,        1.28),
    ]
    _extrude_side_profile(bm, lower_prof, hw, mat_idx=0)

    upper_prof = [
        (-hl,        1.28),
        ( hl - 0.16, 1.28),
        ( hl - 0.56, 2.38),
        ( hl - 0.80, 2.58),
        (-hl + 0.18, 2.58),
        (-hl,        2.42),
    ]
    _extrude_side_profile(bm, upper_prof, hw - 0.03, mat_idx=1, side_taper_top=0.06, top_z_thresh=2.30)

    # Signature contrasting green/red stripe band along roof rail
    _box(bm, 0.0, -0.14, 2.18, 2.32, w + 0.01, l * 0.90, 0)

    # Wraparound dark tinted passenger windows + raked front & rear windshields
    _box(bm, 0.0, -0.22, 1.38, 2.14, w + 0.028, l * 0.84, 2)
    _box(bm, 0.0, -hl - 0.01, 1.40, 2.10, w * 0.84, 0.08, 2)
    win_front = [
        (hl - 0.60, 1.32),
        (hl - 0.14, 1.32),
        (hl - 0.52, 2.16),
        (hl - 0.72, 2.16),
    ]
    _extrude_side_profile(bm, win_front, hw - 0.05, mat_idx=2)
    # HK license plates front & rear
    _box(bm, 0.0, -hl - 0.03, 0.54, 0.66, 0.48, 0.04, 1)
    _box(bm, 0.0,  hl + 0.03, 0.52, 0.64, 0.48, 0.04, 1)

    # Amber front route/destination panel
    _box(bm, 0.0, hl - 0.56, 2.20, 2.44, w * 0.64, 0.10, 3)

    # Front & rear dark bumpers
    _box(bm, 0.0,  hl + 0.02, 0.26, 0.50, w * 0.96, 0.14, 7)
    _box(bm, 0.0, -hl - 0.02, 0.28, 0.52, w * 0.96, 0.14, 7)

    # 4 cylindrical 12-sided wheels with alloy rims
    wr = 0.36
    ww = 0.23
    for sx in (-1.0, 1.0):
        for wy in (-hl + 1.55, hl - 1.48):
            _add_wheel(bm, sx * (hw - 0.03), wy, wr, ww, segs=12, tire_mat=2, rim_mat=6)

    # Headlights, taillights & brake bar
    for sx in (-w * 0.34, w * 0.34):
        _box(bm, sx,  hl - 0.01, 0.62, 0.82, 0.32, 0.08, 3)
        _box(bm, sx, -hl + 0.01, 0.66, 0.92, 0.28, 0.08, 4)
        _box(bm, sx, -hl + 0.01, 0.90, 1.04, 0.28, 0.09, 5)
    _box(bm, 0.0, -hl - 0.01, 2.34, 2.42, 0.56, 0.08, 5)

    return _finalize_car(name, bm, body_rgb, (0.93, 0.89, 0.74), col, body_metal=0.22, body_rough=0.26)


def main():
    setup_metric_scene(clear_objects=True)
    col = bpy.context.scene.collection
    objs = [
        # Realistic full HK Crown Comfort Red Taxi: w=1.82m, l=4.72m, h=1.52m (B056-B058)
        _build_sedan_or_taxi("Traffic_Taxi",  (0.84, 0.05, 0.05), (0.88, 0.89, 0.91), 1.82, 4.72, col, h=1.52, is_taxi=True, body_metal=0.32),
        _build_kmb_bus("Traffic_Bus", col),
        _build_minibus("Traffic_MinibusG", (0.06, 0.48, 0.24), col),
        _build_minibus("Traffic_MinibusR", (0.78, 0.10, 0.10), col),
        # Neutral light-metallic base so Three.js per-instance setColorAt gives rich HK fleet diversity!
        _build_sedan_or_taxi("Traffic_Sedan", (0.88, 0.90, 0.92), (0.82, 0.85, 0.88), 1.84, 4.62, col, h=1.48, is_taxi=False, body_metal=0.55),
    ]
    out_path = os.path.join(PUBLIC_GLOBAL, "traffic_kit.glb")
    bpy.ops.object.select_all(action="SELECT")
    export_glb(out_path, use_selection=True, draco=True)
    print(f"[TRAFFIC] EXPORTED {out_path} ({os.path.getsize(out_path)//1024} KB), objs={len(objs)}", flush=True)


if __name__ == "__main__":
    main()
