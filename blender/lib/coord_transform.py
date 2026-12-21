"""Pure-Python HK80 (EPSG:2326) <-> WGS84 (EPSG:4326) <-> Blender <-> Three.js transforms.

Zero external dependencies (stdlib math only) so it runs in both system Python and Blender Python.

Reference datums:
  - HK80 Grid (EPSG:2326): Transverse Mercator on International 1924 (Hayford) ellipsoid
      a = 6378388.0 m, f = 1 / 297
      N0 = 819069.80 m, E0 = 836694.05 m
      phi0 = 22d18'43.68"N, lam0 = 114d10'42.80"E, m0 = 1.0
  - HK80 -> WGS84 datum shift: EPSG:1825 Coordinate Frame Rotation (7-param Helmert)
      dX = -162.619 m, dY = -276.959 m, dZ = -161.764 m
      rx = -0.067753", ry = 2.243648", rz = 1.158827", ds = -1.094246 ppm
  - Local metric origin (matches blender/lib/projection.py):
      ORIGIN_LAT = 22.315, ORIGIN_LON = 114.165
      METERS_PER_LON = 102983.5, METERS_PER_LAT = 110735.0
      Blender Z-up: (+X East, +Y North, +Z Elev)
      Three.js / glTF / Rapier3D Y-up: (+X East, +Y Elev, -Z North)
"""
from __future__ import annotations

import math

# Unified local origin (kept in sync with blender/lib/projection.py)
ORIGIN_LAT = 22.315
ORIGIN_LON = 114.165
METERS_PER_LON = 102983.5
METERS_PER_LAT = 110735.0

# International 1924 (Hayford) ellipsoid for HK80
_HK80_A = 6378388.0
_HK80_F = 1.0 / 297.0
_HK80_E2 = 2.0 * _HK80_F - _HK80_F * _HK80_F
_HK80_EP2 = _HK80_E2 / (1.0 - _HK80_E2)

# HK80 Grid Transverse Mercator projection parameters (LandsD / EPSG:2326)
_HK80_N0 = 819069.80
_HK80_E0 = 836694.05
_HK80_PHI0 = math.radians(22.0 + 18.0 / 60.0 + 43.68 / 3600.0)
_HK80_LAM0 = math.radians(114.0 + 10.0 / 60.0 + 42.80 / 3600.0)
_HK80_M0 = 1.0

# WGS84 ellipsoid
_WGS84_A = 6378137.0
_WGS84_F = 1.0 / 298.257223563
_WGS84_E2 = 2.0 * _WGS84_F - _WGS84_F * _WGS84_F

# EPSG:1825 Coordinate Frame Rotation 7-param Helmert (HK80 -> WGS84)
_ARCSEC_TO_RAD = math.pi / (180.0 * 3600.0)
_DX = -162.619
_DY = -276.959
_DZ = -161.764
_RX = -0.067753 * _ARCSEC_TO_RAD
_RY = 2.243648 * _ARCSEC_TO_RAD
_RZ = 1.158827 * _ARCSEC_TO_RAD
_DS = -1.094246e-6
_SCALE = 1.0 + _DS


def _meridional_arc(phi: float, a: float, e2: float) -> float:
    """Meridional arc length from equator to latitude phi (radians)."""
    e4 = e2 * e2
    e6 = e4 * e2
    a0 = 1.0 - e2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0
    a2 = (3.0 / 8.0) * (e2 + e4 / 4.0 + 15.0 * e6 / 128.0)
    a4 = (15.0 / 256.0) * (e4 + 3.0 * e6 / 4.0)
    a6 = (35.0 / 3072.0) * e6
    return a * (
        a0 * phi
        - a2 * math.sin(2.0 * phi)
        + a4 * math.sin(4.0 * phi)
        - a6 * math.sin(6.0 * phi)
    )


_HK80_M0_ARC = _meridional_arc(_HK80_PHI0, _HK80_A, _HK80_E2)


def _hk80_grid_to_geo(easting: float, northing: float) -> tuple[float, float]:
    """HK80 Grid (E, N) -> HK80 geodetic (phi, lam) in radians via TM inverse."""
    dn = northing - _HK80_N0
    de = easting - _HK80_E0

    # Footpoint latitude via Newton-Raphson on meridional arc
    m_target = _HK80_M0_ARC + dn / _HK80_M0
    e4 = _HK80_E2 * _HK80_E2
    e6 = e4 * _HK80_E2
    a0 = 1.0 - _HK80_E2 / 4.0 - 3.0 * e4 / 64.0 - 5.0 * e6 / 256.0
    a2 = (3.0 / 8.0) * (_HK80_E2 + e4 / 4.0 + 15.0 * e6 / 128.0)
    a4 = (15.0 / 256.0) * (e4 + 3.0 * e6 / 4.0)
    a6 = (35.0 / 3072.0) * e6

    phi_p = m_target / (_HK80_A * a0)
    for _ in range(10):
        f_val = _meridional_arc(phi_p, _HK80_A, _HK80_E2) - m_target
        df_val = _HK80_A * (
            a0
            - 2.0 * a2 * math.cos(2.0 * phi_p)
            + 4.0 * a4 * math.cos(4.0 * phi_p)
            - 6.0 * a6 * math.cos(6.0 * phi_p)
        )
        step = f_val / df_val
        phi_p -= step
        if abs(step) < 1e-13:
            break

    sin_p = math.sin(phi_p)
    cos_p = math.cos(phi_p)
    tan_p = sin_p / cos_p
    t2 = tan_p * tan_p
    t4 = t2 * t2
    sin2_p = sin_p * sin_p

    # Radii of curvature at footpoint latitude
    nu = _HK80_A / math.sqrt(1.0 - _HK80_E2 * sin2_p)
    rho = _HK80_A * (1.0 - _HK80_E2) / ((1.0 - _HK80_E2 * sin2_p) ** 1.5)
    psi = nu / rho
    psi2 = psi * psi
    psi3 = psi2 * psi
    psi4 = psi3 * psi

    x = de / (_HK80_M0 * nu)
    x2 = x * x
    x3 = x2 * x
    x4 = x3 * x
    x5 = x4 * x
    x6 = x5 * x
    x7 = x6 * x

    # Redfearn/Snyder inverse series (sub-millimeter accuracy)
    lat_term1 = tan_p * de * x / (2.0 * _HK80_M0 * rho)
    lat_term2 = (
        tan_p * de * x3 / (24.0 * _HK80_M0 * rho)
        * (-4.0 * psi2 + 9.0 * psi * (1.0 - t2) + 12.0 * t2)
    )
    lat_term3 = (
        tan_p * de * x5 / (720.0 * _HK80_M0 * rho)
        * (
            8.0 * psi4 * (11.0 - 24.0 * t2)
            - 12.0 * psi3 * (21.0 - 71.0 * t2)
            + 15.0 * psi2 * (15.0 - 98.0 * t2 + 15.0 * t4)
            + 180.0 * psi * (5.0 * t2 - 3.0 * t4)
            + 360.0 * t4
        )
    )
    lat_term4 = (
        tan_p * de * x7 / (40320.0 * _HK80_M0 * rho)
        * (1385.0 + 3633.0 * t2 + 4095.0 * t4 + 1575.0 * t4 * t2)
    )
    phi = phi_p - lat_term1 + lat_term2 - lat_term3 + lat_term4

    sec_p = 1.0 / cos_p
    lon_term1 = x * sec_p
    lon_term2 = (x3 * sec_p / 6.0) * (psi + 2.0 * t2)
    lon_term3 = (
        (x5 * sec_p / 120.0)
        * (
            -4.0 * psi3 * (1.0 - 6.0 * t2)
            + psi2 * (9.0 - 68.0 * t2)
            + 72.0 * psi * t2
            + 24.0 * t4
        )
    )
    lon_term4 = (
        (x7 * sec_p / 5040.0)
        * (61.0 + 662.0 * t2 + 1320.0 * t4 + 720.0 * t4 * t2)
    )
    lam = _HK80_LAM0 + lon_term1 - lon_term2 + lon_term3 - lon_term4
    return (phi, lam)


def _geo_to_hk80_grid(phi: float, lam: float) -> tuple[float, float]:
    """HK80 geodetic (phi, lam) in radians -> HK80 Grid (E, N) via TM forward."""
    sin_p = math.sin(phi)
    cos_p = math.cos(phi)
    tan_p = sin_p / cos_p
    t2 = tan_p * tan_p
    t4 = t2 * t2
    sin2_p = sin_p * sin_p

    nu = _HK80_A / math.sqrt(1.0 - _HK80_E2 * sin2_p)
    rho = _HK80_A * (1.0 - _HK80_E2) / ((1.0 - _HK80_E2 * sin2_p) ** 1.5)
    psi = nu / rho
    psi2 = psi * psi
    psi3 = psi2 * psi
    psi4 = psi3 * psi

    dl = lam - _HK80_LAM0
    w = dl * cos_p
    w2 = w * w
    w4 = w2 * w2
    w6 = w4 * w2

    m_arc = _meridional_arc(phi, _HK80_A, _HK80_E2)
    northing = _HK80_N0 + _HK80_M0 * (
        (m_arc - _HK80_M0_ARC)
        + nu * sin_p * dl * w / 2.0
        + nu * sin_p * dl * w2 * w / 24.0 * (4.0 * psi2 + psi - t2)
        + nu * sin_p * dl * w4 * w / 720.0 * (
            8.0 * psi4 * (11.0 - 24.0 * t2)
            - 28.0 * psi3 * (1.0 - 6.0 * t2)
            + psi2 * (1.0 - 32.0 * t2)
            - psi * 2.0 * t2
            + t4
        )
        + nu * sin_p * dl * w6 * w / 40320.0 * (
            1385.0 - 3111.0 * t2 + 543.0 * t4 - t4 * t2
        )
    )

    easting = _HK80_E0 + _HK80_M0 * nu * w * (
        1.0
        + (w2 / 6.0) * (psi - t2)
        + (w4 / 120.0) * (
            4.0 * psi3 * (1.0 - 6.0 * t2)
            + psi2 * (1.0 + 8.0 * t2)
            - psi * 2.0 * t2
            + t4
        )
        + (w6 / 5040.0) * (61.0 - 479.0 * t2 + 179.0 * t4 - t4 * t2)
    )
    return (easting, northing)


def _geo_to_ecef(phi: float, lam: float, h: float, a: float, e2: float) -> tuple[float, float, float]:
    """Geodetic (phi, lam rad, h m) -> geocentric Cartesian ECEF (X, Y, Z) m."""
    sin_p = math.sin(phi)
    cos_p = math.cos(phi)
    nu = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
    x = (nu + h) * cos_p * math.cos(lam)
    y = (nu + h) * cos_p * math.sin(lam)
    z = (nu * (1.0 - e2) + h) * sin_p
    return (x, y, z)


def _ecef_to_geo(x: float, y: float, z: float, a: float, e2: float) -> tuple[float, float, float]:
    """Geocentric Cartesian ECEF (X, Y, Z) m -> geodetic (phi, lam rad, h m)."""
    p = math.hypot(x, y)
    lam = math.atan2(y, x)
    # Bowring initial estimate followed by exact iteration
    phi = math.atan2(z, p * (1.0 - e2))
    for _ in range(12):
        sin_p = math.sin(phi)
        nu = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
        phi_next = math.atan2(z + e2 * nu * sin_p, p)
        if abs(phi_next - phi) < 1e-13:
            phi = phi_next
            break
        phi = phi_next
    sin_p = math.sin(phi)
    cos_p = math.cos(phi)
    nu = a / math.sqrt(1.0 - e2 * sin_p * sin_p)
    if abs(cos_p) > 1e-6:
        h = p / cos_p - nu
    else:
        h = z / sin_p - nu * (1.0 - e2)
    return (phi, lam, h)


def _solve_3x3(m: list[list[float]], b: list[float]) -> tuple[float, float, float]:
    """Exact 3x3 linear solve using Cramer's rule."""
    def det3(a0, a1, a2):
        return (
            a0[0] * (a1[1] * a2[2] - a1[2] * a2[1])
            - a0[1] * (a1[0] * a2[2] - a1[2] * a2[0])
            + a0[2] * (a1[0] * a2[1] - a1[1] * a2[0])
        )

    c0 = [m[0][0], m[1][0], m[2][0]]
    c1 = [m[0][1], m[1][1], m[2][1]]
    c2 = [m[0][2], m[1][2], m[2][2]]
    d = det3(c0, c1, c2)
    return (
        det3(b, c1, c2) / d,
        det3(c0, b, c2) / d,
        det3(c0, c1, b) / d,
    )


def _helmert_hk80_to_wgs84(xh: float, yh: float, zh: float) -> tuple[float, float, float]:
    """EPSG:1825 Coordinate Frame Rotation: HK80 ECEF -> WGS84 ECEF."""
    xw = _DX + _SCALE * (xh + _RZ * yh - _RY * zh)
    yw = _DY + _SCALE * (-_RZ * xh + yh + _RX * zh)
    zw = _DZ + _SCALE * (_RY * xh - _RX * yh + zh)
    return (xw, yw, zw)


def _helmert_wgs84_to_hk80(xw: float, yw: float, zw: float) -> tuple[float, float, float]:
    """Exact algebraic inverse of EPSG:1825 Coordinate Frame Rotation."""
    m = [
        [1.0, _RZ, -_RY],
        [-_RZ, 1.0, _RX],
        [_RY, -_RX, 1.0],
    ]
    b = [
        (xw - _DX) / _SCALE,
        (yw - _DY) / _SCALE,
        (zw - _DZ) / _SCALE,
    ]
    return _solve_3x3(m, b)


def hk80_to_wgs84(easting: float, northing: float, elev_hkpd: float = 0.0) -> tuple[float, float]:
    """Convert HK80 Grid (Easting, Northing, optional HKPD elevation) -> WGS84 (lat, lon) degrees."""
    phi_h, lam_h = _hk80_grid_to_geo(easting, northing)
    xh, yh, zh = _geo_to_ecef(phi_h, lam_h, elev_hkpd, _HK80_A, _HK80_E2)
    xw, yw, zw = _helmert_hk80_to_wgs84(xh, yh, zh)
    phi_w, lam_w, _h_w = _ecef_to_geo(xw, yw, zw, _WGS84_A, _WGS84_E2)
    return (math.degrees(phi_w), math.degrees(lam_w))


def wgs84_to_hk80(lat: float, lon: float, elev_wgs: float = 0.0) -> tuple[float, float]:
    """Convert WGS84 (lat, lon) degrees -> HK80 Grid (Easting, Northing) meters."""
    phi_w = math.radians(lat)
    lam_w = math.radians(lon)
    xw, yw, zw = _geo_to_ecef(phi_w, lam_w, elev_wgs, _WGS84_A, _WGS84_E2)
    xh, yh, zh = _helmert_wgs84_to_hk80(xw, yw, zw)
    phi_h, lam_h, _h_h = _ecef_to_geo(xh, yh, zh, _HK80_A, _HK80_E2)
    return _geo_to_hk80_grid(phi_h, lam_h)


def wgs84_to_blender(lat: float, lon: float, elev_m: float = 0.0) -> tuple[float, float, float]:
    """Convert WGS84 (lat, lon, elev_m) -> Blender Z-up local metric (x East, y North, z Elev)."""
    x = (lon - ORIGIN_LON) * METERS_PER_LON
    y = (lat - ORIGIN_LAT) * METERS_PER_LAT
    return (x, y, elev_m)


def blender_to_wgs84(x: float, y: float) -> tuple[float, float]:
    """Convert Blender Z-up local metric (x, y) -> WGS84 (lat, lon) degrees."""
    lat = ORIGIN_LAT + y / METERS_PER_LAT
    lon = ORIGIN_LON + x / METERS_PER_LON
    return (lat, lon)


def hk80_to_blender(
    easting: float,
    northing: float,
    elev_hkpd: float = 0.0,
    hkpd_offset: float = 0.35,
) -> tuple[float, float, float]:
    """Convert HK80 Grid (E, N, HKPD elevation) -> Blender Z-up local metric (x, y, z)."""
    lat, lon = hk80_to_wgs84(easting, northing, elev_hkpd=elev_hkpd)
    return wgs84_to_blender(lat, lon, elev_m=elev_hkpd + hkpd_offset)


def blender_to_three(x: float, y: float, z: float) -> tuple[float, float, float]:
    """Blender Z-up (+X East, +Y North, +Z Elev) -> Three.js/glTF Y-up (+X East, +Y Elev, -Z North)."""
    return (x, z, -y)


def three_to_blender(x: float, y: float, z: float) -> tuple[float, float, float]:
    """Three.js/glTF Y-up (+X East, +Y Elev, -Z North) -> Blender Z-up (+X East, +Y North, +Z Elev)."""
    return (x, -z, y)


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def _self_test() -> None:
    # 1. Round-trip HK80 -> WGS84 -> HK80 across Kowloon & Mei Foo
    samples = [
        ("ICC", 834550.44, 818265.50),
        ("Mei Foo", 832410.0, 822050.0),
        ("Origin approx", 835045.0, 819555.0),
        ("TST Star Ferry", 835460.0, 817260.0),
    ]
    max_rt_err = 0.0
    for name, e0, n0 in samples:
        lat, lon = hk80_to_wgs84(e0, n0)
        e1, n1 = wgs84_to_hk80(lat, lon)
        err = math.hypot(e1 - e0, n1 - n0)
        max_rt_err = max(max_rt_err, err)
        print(f"  [RT] {name}: ({e0:.2f}, {n0:.2f}) -> ({lat:.6f}, {lon:.6f}) -> ({e1:.2f}, {n1:.2f}) err={err:.6f} m")
    assert max_rt_err < 0.01, f"Round-trip error {max_rt_err:.6f} m >= 0.01 m"

    # 2. LandsD ICC vs OSM ICC alignment check
    icc_lat, icc_lon = hk80_to_wgs84(834550.44, 818265.50)
    osm_icc_lat, osm_icc_lon = 22.303379, 114.160226
    icc_dist = _haversine_m(icc_lat, icc_lon, osm_icc_lat, osm_icc_lon)
    print(f"  [ICC] LandsD->WGS84=({icc_lat:.6f}, {icc_lon:.6f}) vs OSM=({osm_icc_lat:.6f}, {osm_icc_lon:.6f}) dist={icc_dist:.2f} m")
    assert icc_dist < 5.0, f"ICC mismatch {icc_dist:.2f} m >= 5.0 m"

    # 3. Blender <-> Three.js & HK80 -> Blender smoke check
    icc_lat_h, icc_lon_h = hk80_to_wgs84(834550.44, 818265.50, elev_hkpd=28.65)
    bx, by, bz = hk80_to_blender(834550.44, 818265.50, elev_hkpd=28.65, hkpd_offset=0.35)
    assert abs(bz - 29.0) < 1e-6, f"Expected bz=29.0, got {bz}"
    tx, ty, tz = blender_to_three(bx, by, bz)
    assert three_to_blender(tx, ty, tz) == (bx, by, bz)
    lat_rt, lon_rt = blender_to_wgs84(bx, by)
    assert abs(lat_rt - icc_lat_h) < 1e-9 and abs(lon_rt - icc_lon_h) < 1e-9
    print(f"  [BLENDER] ICC=({bx:.2f}, {by:.2f}, {bz:.2f}) THREE=({tx:.2f}, {ty:.2f}, {tz:.2f})")
    print("[COORD_TRANSFORM] ALL TESTS PASSED")


if __name__ == "__main__":
    _self_test()
