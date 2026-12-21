"""Unified WGS84 <-> Blender 1:1 metric projection & glTF Y-up Draco export helpers.

Coordinate convention:
  Origin: 22.315°N, 114.165°E (centered on Kowloon)
  Blender (Z-up): +X East, +Y North, +Z Elevation MSL
  glTF / Three.js / Rapier3D (Y-up, exported with export_yup=True):
      +X East, +Y Elevation MSL, -Z North (yaw=0 faces North -Z)
"""
import math
import bpy

ORIGIN_LAT = 22.315
ORIGIN_LON = 114.165
METERS_PER_LON = 102983.5
METERS_PER_LAT = 110735.0

def wgs84_to_blender(lat: float, lon: float, elev_m: float = 0.0) -> tuple[float, float, float]:
    """Converts WGS84 (lat, lon, elevation MSL) to Blender local metric (x, y, z)."""
    x = (lon - ORIGIN_LON) * METERS_PER_LON
    y = (lat - ORIGIN_LAT) * METERS_PER_LAT
    return (x, y, elev_m)

def blender_to_three(x: float, y: float, z: float) -> tuple[float, float, float]:
    """Maps Blender Z-up coordinates to glTF / Three.js Y-up coordinates."""
    return (x, z, -y)

def blender_to_wgs84(x: float, y: float) -> tuple[float, float]:
    lat = ORIGIN_LAT + y / METERS_PER_LAT
    lon = ORIGIN_LON + x / METERS_PER_LON
    return (lat, lon)

def setup_metric_scene(clear_objects: bool = True) -> bpy.types.Scene:
    """Initializes a clean 1:1 metric Blender scene."""
    if clear_objects:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.unit_settings.length_unit = "METERS"
    return scene

def export_glb(
    filepath: str,
    use_selection: bool = True,
    draco: bool = True,
    apply_modifiers: bool = True,
    export_materials: str = "EXPORT",
    draco_level: int = 6,
    pos_quant: int = 20,
    norm_quant: int = 12,
    uv_quant: int = 14,
    image_format: str = "AUTO",
) -> None:
    """Exports selected/all objects to glTF 2.0 binary (.glb), Y-up, Draco compressed."""
    kwargs = dict(
        filepath=filepath,
        export_format="GLB",
        use_selection=use_selection,
        export_yup=True,
        export_apply=apply_modifiers,
        export_texcoords=True,
        export_normals=True,
        export_materials=export_materials,
        export_unused_textures=False,
        export_image_format=image_format,
        export_draco_mesh_compression_enable=draco,
        export_draco_mesh_compression_level=draco_level,
        export_draco_position_quantization=pos_quant,
        export_draco_normal_quantization=norm_quant,
        export_draco_texcoord_quantization=uv_quant,
    )
    bpy.ops.export_scene.gltf(**kwargs)
