"""Driving-Game LOD Exclusion & Engineering Clearances (Non-Negotiable Rules).

Enforces the strict Real Street Photo / Master Prompt LOD exclusion policy:
  - DO NOT model AC units, drainage/water pipes, window grilles, laundry racks,
    rooftop water tanks/vents, small shopfront clutter, high-poly facade recesses,
    or sign mounting hardware (bolts, brackets, back-clips, electrical conduits).
  - DO spend geometry budget on accurate road curves, multi-level viaduct/ramp
    elevations, LHT markings, yellow boxes, kerbs, crash barriers, overhead gantries,
    official HK TD Chapter 8 road signs, traffic signals, and landmark silhouettes.
"""

BANNED_MICRO_PROPS = frozenset({
    "ac_unit",
    "air_conditioner",
    "drainage_pipe",
    "water_pipe",
    "window_grille",
    "laundry_rack",
    "laundry_pole",
    "rooftop_tank",
    "rooftop_vent",
    "shopfront_clutter",
    "sign_bolt",
    "sign_bracket",
    "sign_clip",
    "electrical_conduit",
    "junction_box",
    "facade_recess",
})

# Texture & geometric budgets
MAX_FACADE_TEX_PX = 2048
MAX_SIGN_TEX_PX = 1024
MAX_DRAW_CALLS_PER_FRAME = 150

# Statutory Hong Kong road / viaduct / sign clearance rules (meters)
MIN_VIADUCT_CLEARANCE_M = 5.1
MIN_GANTRY_CLEARANCE_M = 5.5
MIN_SIGN_POLE_HEIGHT_M = 2.2
MIN_BUILDING_ROAD_SETBACK_M = 2.0
MIN_POLE_SEPARATION_M = 0.8
MIN_SHELTER_CORNER_SETBACK_M = 15.0
MIN_SHELTER_KERB_SETBACK_M = 0.6
MIN_PROP_OVERLAP_SEP_M = 1.5
MAX_LANE_ARROW_ANGLE_ERR_DEG = 3.0
MIN_FACING_DOT = 0.95
MIN_STENCIL_UP_DOT = 0.98

# Allowed statutory Hong Kong speed limits (km/h)
VALID_HK_SPEED_LIMITS = (50, 70, 80, 100)

# Maximum vertical grade for smooth ramp splines
MAX_RAMP_GRADE = 0.075
