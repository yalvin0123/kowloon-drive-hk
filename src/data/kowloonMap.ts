import { pointInPolygon } from '../physics/CollisionWorld';
import type {
  CarSpec,
  CarType,
  DistrictSpot,
  IntersectionDef,
  IntersectionRoadRef,
  RoadDef,
  SignalPhase,
  TrafficLightController,
} from '../types';

export const CAR_SPECS: Record<CarType, CarSpec> = {
  gtr: {
    name: 'NISSAN GT-R R35',
    mass: 1750,
    maxTorque: 650,
    redline: 7200,
    idleRpm: 900,
    gears: [3.70, 2.38, 1.72, 1.32, 1.04, 0.82],
    finalDrive: 3.70,
    wheelRadius: 0.35,
    dragCoeff: 0.28,
    brakeForce: 19500,
    steerMax: 0.56,
    rollFactor: 0.008,
    pitchFactor: 0.0045,
    camDist: 5.4,
    camHeight: 1.82,
    paints: [
      { name: 'Pearl White', hex: 0xf0f3f7, css: '#edf0f5' },
      { name: 'Bayside Blue', hex: 0x0e47bd, css: '#154ec4' },
      { name: 'Gunmetal Grey', hex: 0x363e4a, css: '#3c434f' },
    ],
  },
  x3: {
    name: 'BMW X3 M40i',
    mass: 1920,
    maxTorque: 520,
    redline: 6600,
    idleRpm: 750,
    gears: [4.65, 3.12, 2.18, 1.66, 1.30, 1.02, 0.84, 0.68],
    finalDrive: 3.38,
    wheelRadius: 0.40,
    dragCoeff: 0.36,
    brakeForce: 17200,
    steerMax: 0.62,
    rollFactor: 0.022,
    pitchFactor: 0.011,
    camDist: 6.0,
    camHeight: 2.32,
    paints: [
      { name: 'Alpine White', hex: 0xf1f3f5, css: '#eef0f2' },
      { name: 'Phytonic Blue', hex: 0x1a3f6e, css: '#1e4275' },
      { name: 'Brooklyn Grey', hex: 0x76808d, css: '#7a8491' },
    ],
  },
};

// Geographic projection: Origin = Nathan Rd x Haiphong Rd (22.2985°N, 114.1721°E)
// +X = East, -Z = North (1 deg lon ≈ 102,995 m at 22.3°N; 1 deg lat ≈ 110,700 m)
export const ORIGIN_LAT = 22.2985;
export const ORIGIN_LON = 114.1721;
export const METERS_PER_LON = 102995;
export const METERS_PER_LAT = 110700;

export function ll(lat: number, lon: number): [number, number] {
  return [(lon - ORIGIN_LON) * METERS_PER_LON, -(lat - ORIGIN_LAT) * METERS_PER_LAT];
}

export function polyLL(coords: [number, number][]): [number, number][] {
  return coords.map(([lat, lon]) => ll(lat, lon));
}

// Real Kowloon Peninsula coastline & land polygon (approx 5.6 km × 5.8 km)
export const KOWLOON_LAND_POLY: [number, number][] = polyLL([
  [22.2925, 114.1682], // Star Ferry Pier south
  [22.2926, 114.1700], // Cultural Centre waterfront
  [22.2930, 114.1720], // Space Museum waterfront
  [22.2940, 114.1745], // Avenue of Stars / K11 MUSEA
  [22.2950, 114.1768], // TST East promenade
  [22.2965, 114.1795], // TST East / Hung Hom Bypass
  [22.2990, 114.1825], // Hung Hom Ferry Pier
  [22.3020, 114.1855], // Whampoa south
  [22.3050, 114.1880], // Whampoa east
  [22.3070, 114.1900], // Hung Hom Bay north
  [22.3450, 114.1900], // NE Kowloon Tong / Lion Rock foothills
  [22.3450, 114.1330], // NW Mei Foo / Lai King
  [22.3340, 114.1330], // Mei Foo west waterfront
  [22.3325, 114.1390], // Cheung Sha Wan waterfront
  [22.3305, 114.1445], // Nam Cheong west coast
  [22.3265, 114.1475], // West Kowloon reclamation
  [22.3195, 114.1505], // Olympic waterfront
  [22.3115, 114.1525], // West Kowloon Hwy sea wall
  [22.3045, 114.1540], // WKCD NW sea wall
  [22.2998, 114.1540], // WKCD west tip (Palace Museum)
  [22.2986, 114.1575], // WKCD Art Park south promenade
  [22.2988, 114.1620], // M+ Museum waterfront
  [22.2985, 114.1658], // China Ferry Terminal
  [22.2975, 114.1670], // Harbour City north
  [22.2938, 114.1668], // Ocean Terminal
  [22.2930, 114.1672], // Star Ferry west
]);

export function pointInLand(x: number, z: number): boolean {
  return pointInPolygon(x, z, KOWLOON_LAND_POLY);
}

export interface ZoneDef {
  id: string;
  name: string;
  poly: [number, number][];
  kind: 'park' | 'hill' | 'landmark' | 'stadium';
  noRoad?: boolean;
}

function rectLL(latMin: number, latMax: number, lonMin: number, lonMax: number): [number, number][] {
  return [
    ll(latMin, lonMin),
    ll(latMin, lonMax),
    ll(latMax, lonMax),
    ll(latMax, lonMin),
  ];
}

// Authentic Hong Kong parks, hills, and landmark plazas (all flush at ground level so cars never sink!)
export const KOWLOON_ZONES: ZoneDef[] = [
  { id: 'kowloon_park', name: 'Kowloon Park · 九龍公園', kind: 'park', noRoad: true, poly: rectLL(22.2990, 22.3030, 114.1701, 114.1716) },
  { id: 'king_george_v', name: 'King George V Memorial Park', kind: 'park', noRoad: true, poly: rectLL(22.3062, 22.3075, 114.1683, 114.1698) },
  { id: 'wkcd_park', name: 'West Kowloon Art Park', kind: 'park', noRoad: false, poly: rectLL(22.2990, 22.3022, 114.1544, 114.1602) },
  { id: 'lck_park', name: 'Lai Chi Kok Park · 荔枝角公園', kind: 'park', noRoad: true, poly: rectLL(22.3374, 22.3408, 114.1408, 114.1446) },
  { id: 'mk_stadium', name: 'Mong Kok Stadium · 旺角大球場', kind: 'stadium', noRoad: true, poly: rectLL(22.3246, 22.3261, 114.1706, 114.1736) },
  { id: 'garden_hill', name: 'Garden Hill · 嘉頓山', kind: 'hill', noRoad: true, poly: rectLL(22.3320, 22.3365, 114.1632, 114.1666) },
  { id: 'kings_park', name: "King's Park · 京士柏", kind: 'hill', noRoad: true, poly: rectLL(22.3088, 22.3140, 114.1722, 114.1765) },
  { id: 'signal_hill', name: 'Signal Hill Garden', kind: 'park', noRoad: true, poly: rectLL(22.2958, 22.2970, 114.1734, 114.1748) },
  { id: 'nam_cheong_park', name: 'Nam Cheong Park · 南昌公園', kind: 'park', noRoad: true, poly: rectLL(22.3250, 22.3282, 114.1542, 114.1566) },
  { id: 'ssp_park', name: 'Sham Shui Po Park', kind: 'park', noRoad: true, poly: rectLL(22.3318, 22.3338, 114.1538, 114.1558) },
  { id: 'tst_plaza', name: 'TST Waterfront Cultural Plaza', kind: 'landmark', noRoad: true, poly: rectLL(22.2927, 22.2943, 114.1684, 114.1730) },
  { id: 'coliseum_zone', name: 'Hong Kong Coliseum', kind: 'landmark', noRoad: true, poly: rectLL(22.3007, 22.3025, 114.1810, 114.1832) },
  { id: 'tin_hau_zone', name: 'Yau Ma Tei Tin Hau Temple', kind: 'landmark', noRoad: true, poly: rectLL(22.3100, 22.3111, 114.1695, 114.1707) },
];

export const PARK_ZONES = KOWLOON_ZONES.filter((z) => z.kind === 'park' || z.kind === 'hill' || z.kind === 'stadium');

export function isPointInNoBuild(x: number, z: number): boolean {
  for (let i = 0; i < KOWLOON_ZONES.length; i++) {
    if (pointInPolygon(x, z, KOWLOON_ZONES[i].poly)) return true;
  }
  return false;
}

export function isPointInNoRoad(x: number, z: number): boolean {
  for (let i = 0; i < KOWLOON_ZONES.length; i++) {
    if (KOWLOON_ZONES[i].noRoad && pointInPolygon(x, z, KOWLOON_ZONES[i].poly)) return true;
  }
  return false;
}

// Real Major Arterial & Highway Roads across Kowloon (lat/lon accurate)
const MAJOR_ROADS_RAW: RoadDef[] = [
  {
    id: 'nathan', nameZh: '彌敦道', nameEn: 'Nathan Rd', district: 'Golden Mile · 尖沙咀 / 旺角',
    width: 26, major: true, kind: 'major',
    pts: polyLL([
      [22.2953, 114.1722], [22.2985, 114.1721], [22.3035, 114.1717], [22.3050, 114.1716],
      [22.3128, 114.1706], [22.3193, 114.1694], [22.3245, 114.1683], [22.3268, 114.1673],
    ]),
  },
  {
    id: 'salisbury', nameZh: '梳士巴利道', nameEn: 'Salisbury Rd', district: 'Victoria Harbour · 維港',
    width: 24, major: true, kind: 'major',
    pts: polyLL([
      [22.2945, 114.1688], [22.2946, 114.1703], [22.2953, 114.1722], [22.2957, 114.1745],
      [22.2963, 114.1766], [22.2975, 114.1790], [22.2995, 114.1810], [22.3025, 114.1835],
    ]),
  },
  {
    id: 'canton', nameZh: '廣東道', nameEn: 'Canton Rd', district: 'Harbour City · 廣東道',
    width: 22, major: true, kind: 'major',
    pts: polyLL([
      [22.2945, 114.1688], [22.2968, 114.1688], [22.2988, 114.1688], [22.3037, 114.1693],
      [22.3048, 114.1696], [22.3090, 114.1693], [22.3130, 114.1688], [22.3175, 114.1678],
      [22.3215, 114.1665], [22.3245, 114.1655],
    ]),
  },
  {
    id: 'chatham', nameZh: '漆咸道南', nameEn: 'Chatham Rd S', district: 'TST East / Hung Hom · 尖東',
    width: 22, major: true, kind: 'major',
    pts: polyLL([
      [22.2963, 114.1766], [22.2990, 114.1765], [22.3015, 114.1763], [22.3035, 114.1768],
      [22.3050, 114.1782], [22.3070, 114.1800], [22.3110, 114.1840],
    ]),
  },
  {
    id: 'kowloon_park_dr', nameZh: '九龍公園徑', nameEn: 'Kowloon Park Dr', district: 'Tsim Sha Tsui · 尖沙咀',
    width: 18, major: true, kind: 'major',
    pts: polyLL([
      [22.2946, 114.1702], [22.2975, 114.1700], [22.3005, 114.1698], [22.3037, 114.1695],
    ]),
  },
  {
    id: 'peking_mody', nameZh: '北京道 / 麼地道', nameEn: 'Peking & Mody Rd', district: 'Tsim Sha Tsui · 尖沙咀',
    width: 18, major: true, kind: 'major',
    pts: polyLL([
      [22.2958, 114.1688], [22.2962, 114.1722], [22.2970, 114.1745], [22.2975, 114.1766], [22.2986, 114.1795],
    ]),
  },
  {
    id: 'haiphong', nameZh: '海防道', nameEn: 'Haiphong Rd', district: 'Kowloon Park · 尖沙咀',
    width: 18, major: true, kind: 'major',
    pts: polyLL([
      [22.2988, 114.1688], [22.2985, 114.1721], [22.2990, 114.1765],
    ]),
  },
  {
    id: 'austin', nameZh: '柯士甸道', nameEn: 'Austin Rd', district: 'West Kowloon / Jordan · 柯士甸',
    width: 21, major: true, kind: 'major',
    pts: polyLL([
      [22.3026, 114.1585], [22.3040, 114.1615], [22.3040, 114.1650],
      [22.3037, 114.1695], [22.3035, 114.1717], [22.3033, 114.1745], [22.3035, 114.1768],
    ]),
  },
  {
    id: 'jordan', nameZh: '佐敦道', nameEn: 'Jordan Rd', district: 'Jordan · 佐敦',
    width: 22, major: true, kind: 'major',
    pts: polyLL([
      [22.3052, 114.1628], [22.3050, 114.1655], [22.3049, 114.1678],
      [22.3048, 114.1696], [22.3050, 114.1716],
    ]),
  },
  {
    id: 'gascoigne', nameZh: '加士居道', nameEn: 'Gascoigne Rd', district: 'Jordan / Yau Ma Tei · 加士居道',
    width: 21, major: true, kind: 'major',
    pts: polyLL([
      [22.3050, 114.1716], [22.3065, 114.1745], [22.3075, 114.1775], [22.3070, 114.1800],
    ]),
  },
  {
    id: 'waterloo', nameZh: '窩打老道', nameEn: 'Waterloo Rd', district: 'Yau Ma Tei · 油麻地',
    width: 22, major: true, kind: 'major',
    pts: polyLL([
      [22.3130, 114.1658], [22.3128, 114.1706], [22.3150, 114.1730],
      [22.3190, 114.1760], [22.3240, 114.1790], [22.3295, 114.1815],
    ]),
  },
  {
    id: 'argyle', nameZh: '亞皆老街', nameEn: 'Argyle St', district: 'Mong Kok · 旺角',
    width: 23, major: true, kind: 'major',
    pts: polyLL([
      [22.3192, 114.1585], [22.3192, 114.1650], [22.3193, 114.1694],
      [22.3200, 114.1725], [22.3207, 114.1760], [22.3215, 114.1820],
    ]),
  },
  {
    id: 'prince_edward_w', nameZh: '太子道西', nameEn: 'Prince Edward Rd W', district: 'Prince Edward · 太子',
    width: 22, major: true, kind: 'major',
    pts: polyLL([
      [22.3240, 114.1650], [22.3245, 114.1683], [22.3248, 114.1720],
      [22.3250, 114.1760], [22.3255, 114.1830],
    ]),
  },
  {
    id: 'boundary', nameZh: '界限街', nameEn: 'Boundary St', district: 'Prince Edward · 界限街',
    width: 21, major: true, kind: 'major',
    pts: polyLL([
      [22.3252, 114.1570], [22.3258, 114.1615], [22.3264, 114.1648],
      [22.3268, 114.1673], [22.3275, 114.1725], [22.3285, 114.1810],
    ]),
  },
  {
    id: 'cheung_sha_wan', nameZh: '長沙灣道', nameEn: 'Cheung Sha Wan Rd', district: 'Sham Shui Po / CSW · 深水埗 / 長沙灣',
    width: 24, major: true, kind: 'major',
    pts: polyLL([
      [22.3268, 114.1673], [22.3290, 114.1648], [22.3310, 114.1620], [22.3335, 114.1590],
      [22.3357, 114.1560], [22.3368, 114.1520], [22.3375, 114.1480], [22.3382, 114.1420],
      [22.3386, 114.1365],
    ]),
  },
  {
    id: 'lai_chi_kok', nameZh: '荔枝角道', nameEn: 'Lai Chi Kok Rd', district: 'Sham Shui Po / LCK · 荔枝角',
    width: 21, major: true, kind: 'major',
    pts: polyLL([
      [22.3215, 114.1678], [22.3240, 114.1650], [22.3270, 114.1625], [22.3300, 114.1598],
      [22.3325, 114.1570], [22.3345, 114.1545], [22.3355, 114.1505], [22.3365, 114.1450],
      [22.3375, 114.1380],
    ]),
  },
  {
    id: 'castle_peak', nameZh: '青山道', nameEn: 'Castle Peak Rd', district: 'Cheung Sha Wan · 青山道',
    width: 20, major: true, kind: 'major',
    pts: polyLL([
      [22.3320, 114.1650], [22.3340, 114.1610], [22.3365, 114.1575], [22.3385, 114.1530],
      [22.3395, 114.1470], [22.3400, 114.1400], [22.3386, 114.1365],
    ]),
  },
  {
    id: 'tai_po', nameZh: '大埔道', nameEn: 'Tai Po Rd', district: 'Shek Kip Mei · 大埔道',
    width: 20, major: true, kind: 'major',
    pts: polyLL([
      [22.3268, 114.1673], [22.3295, 114.1660], [22.3320, 114.1650],
      [22.3355, 114.1645], [22.3405, 114.1635],
    ]),
  },
  {
    id: 'ferry_st', nameZh: '渡船街', nameEn: 'Ferry St', district: 'Yau Ma Tei · 渡船街',
    width: 21, major: true, kind: 'major',
    pts: polyLL([
      [22.3045, 114.1680], [22.3080, 114.1675], [22.3130, 114.1658],
      [22.3165, 114.1648], [22.3192, 114.1638],
    ]),
  },
  {
    id: 'wk_corridor', nameZh: '西九龍走廊', nameEn: 'West Kowloon Corridor', district: 'Tai Kok Tsui / SSP · 西九龍走廊',
    width: 22, major: true, kind: 'highway',
    pts: polyLL([
      [22.3130, 114.1658], [22.3180, 114.1625], [22.3225, 114.1590], [22.3265, 114.1560],
      [22.3300, 114.1530], [22.3340, 114.1490], [22.3375, 114.1440],
    ]),
  },
  {
    id: 'wk_highway', nameZh: '西九龍公路', nameEn: 'West Kowloon Hwy', district: 'West Kowloon · 西九龍公路',
    width: 28, major: true, kind: 'highway',
    pts: polyLL([
      [22.3018, 114.1588], [22.3042, 114.1585], [22.3085, 114.1578], [22.3150, 114.1565],
      [22.3220, 114.1540], [22.3280, 114.1505], [22.3335, 114.1460], [22.3365, 114.1390],
    ]),
  },
  {
    id: 'lin_cheung', nameZh: '連翔道', nameEn: 'Lin Cheung Rd', district: 'West Kowloon · 連翔道',
    width: 22, major: true, kind: 'major',
    pts: polyLL([
      [22.3012, 114.1635], [22.3052, 114.1628], [22.3100, 114.1618],
      [22.3175, 114.1598], [22.3252, 114.1570],
    ]),
  },
  {
    id: 'museum_dr', nameZh: '博物館道', nameEn: 'Museum Dr', district: 'West Kowloon Cultural Dist · 西九文化區',
    width: 17, major: true, kind: 'major',
    pts: polyLL([
      [22.3026, 114.1585], [22.3008, 114.1585], [22.3002, 114.1565],
      [22.3018, 114.1552], [22.3036, 114.1585],
    ]),
  },
  {
    id: 'yen_chow', nameZh: '欽州街', nameEn: 'Yen Chow St', district: 'Sham Shui Po · 深水埗',
    width: 20, major: true, kind: 'major',
    pts: polyLL([
      [22.3276, 114.1536], [22.3296, 114.1575], [22.3315, 114.1612], [22.3340, 114.1638],
    ]),
  },
  {
    id: 'nam_cheong', nameZh: '南昌街', nameEn: 'Nam Cheong St', district: 'Sham Shui Po · 南昌街',
    width: 21, major: true, kind: 'major',
    pts: polyLL([
      [22.3248, 114.1595], [22.3270, 114.1625], [22.3290, 114.1648], [22.3322, 114.1680],
    ]),
  },
  {
    id: 'tonkin', nameZh: '東京街', nameEn: 'Tonkin St', district: 'Cheung Sha Wan · 長沙灣',
    width: 19, major: true, kind: 'major',
    pts: polyLL([
      [22.3315, 114.1515], [22.3342, 114.1544], [22.3357, 114.1560], [22.3385, 114.1588],
    ]),
  },
];

export function pointToSegDist(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

// Helper for procedural minor street grid generation inside district polygons
interface DistrictGridSpec {
  id: string;
  district: string;
  poly: [number, number][];
  origin: [number, number];
  axisAngleRad: number; // angle of "parallel" streets in XZ plane (cos, sin)
  spacingPar: number;
  spacingCross: number;
  parNames: [string, string][];
  crossNames: [string, string][];
  width: number;
}

function generateProceduralMinorRoads(majorRoads: RoadDef[]): RoadDef[] {
  // Collect major segments for proximity filtering
  const majorSegs: { ax: number; az: number; bx: number; bz: number; ux: number; uz: number; hw: number }[] = [];
  for (const r of majorRoads) {
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, az] = r.pts[i];
      const [bx, bz] = r.pts[i + 1];
      const len = Math.hypot(bx - ax, bz - az) || 1;
      majorSegs.push({ ax, az, bx, bz, ux: (bx - ax) / len, uz: (bz - az) / len, hw: r.width * 0.5 });
    }
  }

  function tooCloseToParallelMajor(x: number, z: number, ux: number, uz: number): boolean {
    for (let i = 0; i < majorSegs.length; i++) {
      const s = majorSegs[i];
      const dot = Math.abs(ux * s.ux + uz * s.uz);
      if (dot > 0.78) {
        const d = pointToSegDist(x, z, s.ax, s.az, s.bx, s.bz);
        if (d < 28 + s.hw * 0.4) return true;
      }
    }
    return false;
  }

  function nearestMajorDist(x: number, z: number): number {
    let best = 9999;
    for (let i = 0; i < majorSegs.length; i++) {
      const s = majorSegs[i];
      const d = pointToSegDist(x, z, s.ax, s.az, s.bx, s.bz);
      if (d < best) best = d;
    }
    return best;
  }

  const nathanAngle = Math.atan2(
    ll(22.3268, 114.1673)[1] - ll(22.2953, 114.1722)[1],
    ll(22.3268, 114.1673)[0] - ll(22.2953, 114.1722)[0],
  );
  const cswAngle = Math.atan2(
    ll(22.3375, 114.1480)[1] - ll(22.3268, 114.1673)[1],
    ll(22.3375, 114.1480)[0] - ll(22.3268, 114.1673)[0],
  );

  const specs: DistrictGridSpec[] = [
    {
      id: 'tst',
      district: 'Tsim Sha Tsui · 尖沙咀',
      poly: rectLL(22.2956, 22.3032, 114.1691, 114.1762),
      origin: ll(22.2985, 114.1721),
      axisAngleRad: nathanAngle,
      spacingPar: 95,
      spacingCross: 105,
      width: 12,
      parNames: [
        ['漢口道', 'Hankow Rd'], ['樂道', 'Lock Rd'], ['亞士厘道', 'Ashley Rd'],
        ['赫德道', 'Hart Ave'], ['加拿分道', 'Carnarvon Rd'], ['河內道', 'Hanoi Rd'],
        ['寶勒巷', 'Prat Ave'],
      ],
      crossNames: [
        ['中間道', 'Middle Rd'], ['金馬倫道', 'Cameron Rd'], ['加連威老道', 'Granville Rd'],
        ['金巴利道', 'Kimberley Rd'], ['諾士佛臺', 'Knutsford Terr'],
      ],
    },
    {
      id: 'mk_ymt',
      district: 'Mong Kok / Yau Ma Tei · 旺角 / 油麻地',
      poly: rectLL(22.3054, 22.3242, 114.1662, 114.1748),
      origin: ll(22.3150, 114.1700),
      axisAngleRad: nathanAngle,
      spacingPar: 110,
      spacingCross: 145,
      width: 13,
      parNames: [
        ['新填地街', 'Reclamation St'], ['上海街', 'Shanghai St'], ['砵蘭街', 'Portland St'],
        ['西洋菜街', 'Sai Yeung Choi St'], ['通菜街', 'Tung Choi St'],
        ['花園街', 'Fa Yuen St'], ['洗衣街', 'Sai Yee St'],
      ],
      crossNames: [
        ['西貢街', 'Saigon St'], ['甘肅街', 'Kansu St'], ['眾坊街', 'Public Square St'],
        ['碧街', 'Pitt St'], ['咸美頓街', 'Hamilton St'], ['登打士街', 'Dundas St'],
        ['豉油街', 'Soy St'], ['山東街', 'Shantung St'], ['奶路臣街', 'Nelson St'],
        ['旺角道', 'Mong Kok Rd'], ['弼街', 'Bute St'],
      ],
    },
    {
      id: 'ssp',
      district: 'Sham Shui Po · 深水埗',
      poly: rectLL(22.3266, 22.3360, 114.1558, 114.1664),
      origin: ll(22.3310, 114.1612),
      axisAngleRad: cswAngle,
      spacingPar: 95,
      spacingCross: 120,
      width: 12.5,
      parNames: [
        ['福華街', 'Fuk Wa St'], ['福榮街', 'Fuk Wing St'], ['汝州街', 'Yu Chau St'],
        ['基隆街', 'Ki Lung St'], ['大南街', 'Tai Nan St'], ['鴨寮街', 'Apliu St'],
        ['元州街', 'Un Chau St'],
      ],
      crossNames: [
        ['桂林街', 'Kweilin St'], ['北河街', 'Pei Ho St'], ['黃竹街', 'Wong Chuk St'],
        ['九江街', 'Kiu Kiang St'], ['順寧道', 'Shun Ning Rd'],
      ],
    },
    {
      id: 'csw_lck',
      district: 'Cheung Sha Wan / LCK · 長沙灣 / 荔枝角',
      poly: rectLL(22.3338, 22.3396, 114.1445, 114.1555),
      origin: ll(22.3368, 114.1500),
      axisAngleRad: cswAngle,
      spacingPar: 115,
      spacingCross: 145,
      width: 13,
      parNames: [
        ['長順街', 'Cheung Shun St'], ['永康街', 'Wing Hong St'], ['長義街', 'Cheung Yee St'],
        ['保安道', 'Po On Rd'],
      ],
      crossNames: [
        ['大南西街', 'Tai Nan West St'], ['發祥街', 'Fat Tseung St'], ['長荔街', 'Cheung Lai St'],
      ],
    },
    {
      id: 'tkt',
      district: 'Tai Kok Tsui · 大角咀',
      poly: rectLL(22.3168, 22.3248, 114.1575, 114.1645),
      origin: ll(22.3208, 114.1610),
      axisAngleRad: nathanAngle,
      spacingPar: 115,
      spacingCross: 125,
      width: 12.5,
      parNames: [
        ['大角咀道', 'Tai Kok Tsui Rd'], ['櫸樹街', 'Beech St'], ['洋松街', 'Larch St'],
        ['橡樹街', 'Oak St'],
      ],
      crossNames: [
        ['埃華街', 'Ivy St'], ['松樹街', 'Pine St'], ['榆樹街', 'Elm St'],
        ['杉樹街', 'Fir St'], ['櫻桃街', 'Cherry St'], ['晏架街', 'Anchor St'],
      ],
    },
    {
      id: 'hunghom',
      district: 'Hung Hom · 紅磡',
      poly: rectLL(22.2995, 22.3095, 114.1782, 114.1872),
      origin: ll(22.3045, 114.1825),
      axisAngleRad: -Math.PI * 0.5,
      spacingPar: 135,
      spacingCross: 135,
      width: 13,
      parNames: [
        ['科學館道', 'Science Museum Rd'], ['紅磡道', 'Hung Hom Rd'], ['寶其利街', 'Bulkeley St'],
      ],
      crossNames: [
        ['暢運道', 'Cheong Wan Rd'], ['蕪湖街', 'Wuhu St'], ['黃埔街', 'Whampoa St'],
        ['德民街', 'Tak Man St'],
      ],
    },
    {
      id: 'meifoo',
      district: 'Mei Foo · 美孚',
      poly: rectLL(22.3348, 22.3396, 114.1342, 114.1404),
      origin: ll(22.3372, 114.1375),
      axisAngleRad: cswAngle,
      spacingPar: 115,
      spacingCross: 130,
      width: 12.5,
      parNames: [['百老匯街', 'Broadway'], ['美荔道', 'Mei Lai Rd']],
      crossNames: [['萬事達廣場', 'Mount Sterling Mall'], ['蘭秀道', 'Nassau St']],
    },
  ];

  const out: RoadDef[] = [];

  for (const spec of specs) {
    const ux = Math.cos(spec.axisAngleRad);
    const uz = Math.sin(spec.axisAngleRad);
    const vx = -uz;
    const vz = ux;

    // Bounding projections of district polygon in (u, v) frame
    let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const [px, pz] of spec.poly) {
      const dx = px - spec.origin[0];
      const dz = pz - spec.origin[1];
      const u = dx * ux + dz * uz;
      const v = dx * vx + dz * vz;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }

    const emitFamily = (
      dirX: number,
      dirZ: number,
      perpX: number,
      perpZ: number,
      sMin: number,
      sMax: number,
      pMin: number,
      pMax: number,
      spacing: number,
      names: [string, string][],
      tag: string,
    ) => {
      let nameIdx = 0;
      const count = Math.max(1, Math.floor((pMax - pMin) / spacing));
      const startP = pMin + ((pMax - pMin) - (count - 1) * spacing) * 0.5;

      for (let li = 0; li < count; li++) {
        const pCoord = startP + li * spacing;
        const step = 8;
        let runStart: number | null = null;
        let lastValid = sMin;

        const flushRun = (aS: number, bS: number) => {
          if (bS - aS < 50) return;
          // Extend ends by up to 42 m to snap cleanly onto a bounding major road
          let extA = aS;
          for (let e = 4; e <= 42; e += 4) {
            const sx = spec.origin[0] + perpX * pCoord + dirX * (aS - e);
            const sz = spec.origin[1] + perpZ * pCoord + dirZ * (aS - e);
            if (!pointInLand(sx, sz) || isPointInNoRoad(sx, sz)) break;
            extA = aS - e;
            if (nearestMajorDist(sx, sz) < 12) break;
          }
          let extB = bS;
          for (let e = 4; e <= 42; e += 4) {
            const sx = spec.origin[0] + perpX * pCoord + dirX * (bS + e);
            const sz = spec.origin[1] + perpZ * pCoord + dirZ * (bS + e);
            if (!pointInLand(sx, sz) || isPointInNoRoad(sx, sz)) break;
            extB = bS + e;
            if (nearestMajorDist(sx, sz) < 12) break;
          }

          const ax = spec.origin[0] + perpX * pCoord + dirX * extA;
          const az = spec.origin[1] + perpZ * pCoord + dirZ * extA;
          const bx = spec.origin[0] + perpX * pCoord + dirX * extB;
          const bz = spec.origin[1] + perpZ * pCoord + dirZ * extB;
          const [nameZh, nameEn] = names[nameIdx % names.length];
          nameIdx++;
          out.push({
            id: `minor_${spec.id}_${tag}_${li}_${out.length}`,
            nameZh,
            nameEn,
            district: spec.district,
            width: spec.width,
            major: false,
            kind: 'minor',
            pts: [
              [ax, az],
              [bx, bz],
            ],
          });
        };

        for (let s = sMin; s <= sMax; s += step) {
          const x = spec.origin[0] + perpX * pCoord + dirX * s;
          const z = spec.origin[1] + perpZ * pCoord + dirZ * s;
          const valid =
            pointInPolygon(x, z, spec.poly) &&
            pointInLand(x, z) &&
            !isPointInNoRoad(x, z) &&
            !tooCloseToParallelMajor(x, z, dirX, dirZ);

          if (valid) {
            if (runStart === null) runStart = s;
            lastValid = s;
          } else if (runStart !== null) {
            flushRun(runStart, lastValid);
            runStart = null;
          }
        }
        if (runStart !== null) flushRun(runStart, lastValid);
      }
    };

    emitFamily(ux, uz, vx, vz, uMin, uMax, vMin, vMax, spec.spacingPar, spec.parNames, 'par');
    emitFamily(vx, vz, ux, uz, vMin, vMax, uMin, uMax, spec.spacingCross, spec.crossNames, 'crs');
  }

  return out;
}

export const MINOR_ROADS: RoadDef[] = generateProceduralMinorRoads(MAJOR_ROADS_RAW);
export const MAJOR_ROADS: RoadDef[] = MAJOR_ROADS_RAW;
export const REAL_ROADS: RoadDef[] = [...MAJOR_ROADS_RAW, ...MINOR_ROADS];

export interface RoadSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ux: number;
  uz: number;
  len: number;
  hw: number;
  road: RoadDef;
}

export const ROAD_SEGMENTS: RoadSegment[] = [];
for (const r of REAL_ROADS) {
  for (let i = 0; i < r.pts.length - 1; i++) {
    const ax = r.pts[i][0];
    const az = r.pts[i][1];
    const bx = r.pts[i + 1][0];
    const bz = r.pts[i + 1][1];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    ROAD_SEGMENTS.push({
      ax,
      az,
      bx,
      bz,
      ux: (bx - ax) / len,
      uz: (bz - az) / len,
      len,
      hw: r.width * 0.5,
      road: r,
    });
  }
}

// Fast spatial grid for O(1) road clearance & nearest-road queries across the 5.7 km city
const SEG_CELL = 128;
const segGrid = new Map<number, number[]>();
function segKey(cx: number, cz: number): number {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}
for (let i = 0; i < ROAD_SEGMENTS.length; i++) {
  const s = ROAD_SEGMENTS[i];
  const pad = s.hw + 2;
  const minCx = Math.floor((Math.min(s.ax, s.bx) - pad) / SEG_CELL);
  const maxCx = Math.floor((Math.max(s.ax, s.bx) + pad) / SEG_CELL);
  const minCz = Math.floor((Math.min(s.az, s.bz) - pad) / SEG_CELL);
  const maxCz = Math.floor((Math.max(s.az, s.bz) + pad) / SEG_CELL);
  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const k = segKey(cx, cz);
      let arr = segGrid.get(k);
      if (!arr) {
        arr = [];
        segGrid.set(k, arr);
      }
      arr.push(i);
    }
  }
}

export function clearanceFromRoads(x: number, z: number): number {
  const cx = Math.floor(x / SEG_CELL);
  const cz = Math.floor(z / SEG_CELL);
  let minClear = 9999;
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = segGrid.get(segKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const seg = ROAD_SEGMENTS[list[i]];
        const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz) - seg.hw;
        if (d < minClear) minClear = d;
      }
    }
  }
  return minClear;
}

export function getNearestRoad(x: number, z: number): RoadDef {
  const cx = Math.floor(x / SEG_CELL);
  const cz = Math.floor(z / SEG_CELL);
  let best = MAJOR_ROADS_RAW[0];
  let minD = 9999;
  for (let ox = -2; ox <= 2; ox++) {
    for (let oz = -2; oz <= 2; oz++) {
      const list = segGrid.get(segKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const seg = ROAD_SEGMENTS[list[i]];
        const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz);
        if (d < minD) {
          minD = d;
          best = seg.road;
        }
      }
    }
  }
  if (minD < 9999) return best;
  // Fallback if far from roads (e.g., open park/hill)
  for (let i = 0; i < ROAD_SEGMENTS.length; i++) {
    const seg = ROAD_SEGMENTS[i];
    const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz);
    if (d < minD) {
      minD = d;
      best = seg.road;
    }
  }
  return best;
}

/**
 * Returns the nearest point on any road centerline plus its unit forward tangent (for full-map click-to-teleport).
 */
export function snapToNearestRoad(x: number, z: number): {
  x: number;
  z: number;
  yaw: number;
  road: RoadDef;
} {
  let bestD = Infinity;
  let bestX = x;
  let bestZ = z;
  let bestUx = 0;
  let bestUz = -1;
  let bestRoad = MAJOR_ROADS_RAW[0];

  for (let i = 0; i < ROAD_SEGMENTS.length; i++) {
    const s = ROAD_SEGMENTS[i];
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0.05, Math.min(0.95, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
    const px = s.ax + dx * t;
    const pz = s.az + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < bestD) {
      bestD = d;
      bestX = px;
      bestZ = pz;
      bestUx = s.ux;
      bestUz = s.uz;
      bestRoad = s.road;
    }
  }

  // Offset into HK Left-Hand Traffic (LHT) left lane: left perp of (ux, uz) is (uz, -ux)
  const laneOff = bestRoad.width * 0.24;
  return {
    x: bestX + bestUz * laneOff,
    z: bestZ - bestUx * laneOff,
    yaw: Math.atan2(-bestUx, -bestUz),
    road: bestRoad,
  };
}

// Auto-computed clustered intersections across all major & crossing roads
function computeIntersections(): IntersectionDef[] {
  interface RawHit {
    x: number;
    z: number;
    r1: IntersectionRoadRef;
    r2: IntersectionRoadRef;
    name1: string;
    name2: string;
  }

  const hits: RawHit[] = [];
  const ext = 3.0; // small extension catches T-junction endpoints cleanly

  for (let i = 0; i < ROAD_SEGMENTS.length; i++) {
    const s1 = ROAD_SEGMENTS[i];
    for (let j = i + 1; j < ROAD_SEGMENTS.length; j++) {
      const s2 = ROAD_SEGMENTS[j];
      if (s1.road.id === s2.road.id) continue;
      // Only compute intersections involving at least one major road (keeps signal & patch count lean)
      if (!s1.road.major && !s2.road.major) continue;

      // Bounding box early reject
      if (
        Math.max(s1.ax, s1.bx) + ext < Math.min(s2.ax, s2.bx) - ext ||
        Math.max(s2.ax, s2.bx) + ext < Math.min(s1.ax, s1.bx) - ext ||
        Math.max(s1.az, s1.bz) + ext < Math.min(s2.az, s2.bz) - ext ||
        Math.max(s2.az, s2.bz) + ext < Math.min(s1.az, s1.bz) - ext
      ) {
        continue;
      }

      const d1x = s1.bx - s1.ax;
      const d1z = s1.bz - s1.az;
      const d2x = s2.bx - s2.ax;
      const d2z = s2.bz - s2.az;
      const denom = d1x * d2z - d1z * d2x;
      if (Math.abs(denom) < 1e-4) continue;

      // Skip near-parallel merges (< 22 degrees)
      if (Math.abs(s1.ux * s2.ux + s1.uz * s2.uz) > 0.92) continue;

      const t = ((s2.ax - s1.ax) * d2z - (s2.az - s1.az) * d2x) / denom;
      const u = ((s2.ax - s1.ax) * d1z - (s2.az - s1.az) * d1x) / denom;
      const pad1 = ext / s1.len;
      const pad2 = ext / s2.len;
      if (t < -pad1 || t > 1 + pad1 || u < -pad2 || u > 1 + pad2) continue;

      const ix = s1.ax + d1x * Math.max(0, Math.min(1, t));
      const iz = s1.az + d1z * Math.max(0, Math.min(1, t));
      hits.push({
        x: ix,
        z: iz,
        r1: { roadId: s1.road.id, dx: s1.ux, dz: s1.uz, width: s1.road.width, major: s1.road.major },
        r2: { roadId: s2.road.id, dx: s2.ux, dz: s2.uz, width: s2.road.width, major: s2.road.major },
        name1: s1.road.nameEn,
        name2: s2.road.nameEn,
      });
    }
  }

  // Cluster nearby hits within 18 m
  interface Cluster {
    sx: number;
    sz: number;
    n: number;
    roads: Map<string, IntersectionRoadRef>;
    names: Set<string>;
  }
  const clusters: Cluster[] = [];
  for (const h of hits) {
    let found: Cluster | null = null;
    for (const c of clusters) {
      const cx = c.sx / c.n;
      const cz = c.sz / c.n;
      if (Math.hypot(h.x - cx, h.z - cz) < 18) {
        found = c;
        break;
      }
    }
    if (!found) {
      found = { sx: 0, sz: 0, n: 0, roads: new Map(), names: new Set() };
      clusters.push(found);
    }
    found.sx += h.x;
    found.sz += h.z;
    found.n++;
    if (!found.roads.has(h.r1.roadId)) found.roads.set(h.r1.roadId, h.r1);
    if (!found.roads.has(h.r2.roadId)) found.roads.set(h.r2.roadId, h.r2);
    found.names.add(h.name1);
    found.names.add(h.name2);
  }

  const out: IntersectionDef[] = [];
  for (const c of clusters) {
    const roadList = Array.from(c.roads.values());
    if (roadList.length < 2) continue;
    // Sort widest/major roads first so axis A & B align with the main arterials
    roadList.sort((a, b) => (b.major ? 100 : 0) + b.width - ((a.major ? 100 : 0) + a.width));
    const refA = roadList[0];
    let refB = roadList[1];
    // Prefer a crossing road most orthogonal to refA
    let minDot = Infinity;
    for (let k = 1; k < roadList.length; k++) {
      const dot = Math.abs(refA.dx * roadList[k].dx + refA.dz * roadList[k].dz);
      if (dot < minDot) {
        minDot = dot;
        refB = roadList[k];
      }
    }

    const majorCount = roadList.filter((r) => r.major).length;
    const isHighway = roadList.some((r) => r.roadId === 'wk_highway');
    const signalized = majorCount >= 2 && !isHighway;

    const nameArr = Array.from(c.names).slice(0, 2);
    out.push({
      id: out.length,
      x: c.sx / c.n,
      z: c.sz / c.n,
      w: Math.max(refA.width, refB.width) + 2,
      name: nameArr.join(' × '),
      ax: refA.dx,
      az: refA.dz,
      bx: refB.dx,
      bz: refB.dz,
      wA: refA.width,
      wB: refB.width,
      signalized,
      roads: roadList,
    });
  }

  return out;
}

export const REAL_INTERSECTIONS: IntersectionDef[] = computeIntersections();

/**
 * Returns the active signal phase for a vehicle moving in unit direction (fx, fz) through a traffic light.
 */
export function phaseForHeading(tl: TrafficLightController, fx: number, fz: number): SignalPhase {
  const dotA = Math.abs(fx * tl.ax + fz * tl.az);
  const dotB = Math.abs(fx * tl.bx + fz * tl.bz);
  return dotA >= dotB ? tl.aState : tl.bState;
}

// Compute exact spawn spots aligned with LHT left lane on real Kowloon roads
function spotOnRoad(
  roadId: string,
  lat: number,
  lon: number,
  reverse: boolean,
  label: string,
): { x: number; z: number; yaw: number; label: string } {
  const road = MAJOR_ROADS_RAW.find((r) => r.id === roadId) ?? MAJOR_ROADS_RAW[0];
  const [tx, tz] = ll(lat, lon);
  let bestD = Infinity;
  let px = tx;
  let pz = tz;
  let fx = 0;
  let fz = -1;

  for (let i = 0; i < road.pts.length - 1; i++) {
    const [ax, az] = road.pts[i];
    const [bx, bz] = road.pts[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const t = Math.max(0.05, Math.min(0.95, ((tx - ax) * dx + (tz - az) * dz) / (len * len)));
    const cx = ax + dx * t;
    const cz = az + dz * t;
    const d = Math.hypot(tx - cx, tz - cz);
    if (d < bestD) {
      bestD = d;
      px = cx;
      pz = cz;
      fx = (dx / len) * (reverse ? -1 : 1);
      fz = (dz / len) * (reverse ? -1 : 1);
    }
  }

  // LHT left perpendicular of (fx, fz) is (fz, -fx)
  const laneOff = road.width * 0.25;
  return {
    x: px + fz * laneOff,
    z: pz - fx * laneOff,
    yaw: Math.atan2(-fx, -fz),
    label,
  };
}

export const KOWLOON_SPOTS: Record<DistrictSpot, { x: number; z: number; yaw: number; label: string }> = {
  nathan: spotOnRoad('nathan', 22.2974, 114.1721, false, '彌敦道 Nathan Rd · Tsim Sha Tsui'),
  harbour: spotOnRoad('salisbury', 22.2949, 114.1708, false, '梳士巴利道 Salisbury Rd · Victoria Harbour'),
  canton: spotOnRoad('canton', 22.2972, 114.1688, false, '廣東道 Canton Rd · Harbour City'),
  mongkok: spotOnRoad('nathan', 22.3172, 114.1698, false, '彌敦道 / 亞皆老街 · Mong Kok'),
  ssp: spotOnRoad('cheung_sha_wan', 22.3302, 114.1631, false, '長沙灣道 Cheung Sha Wan Rd · Sham Shui Po'),
  westkowloon: spotOnRoad('wk_highway', 22.3048, 114.1584, false, '西九龍公路 West Kowloon Hwy · ICC & M+'),
};

// Authentic Hong Kong MTR Lines & Stations (for Apple Maps dark-mode minimap & full map)
export interface MtrLineDef {
  id: string;
  name: string;
  color: string;
  pts: [number, number][];
}

export interface MtrStationDef {
  name: string;
  nameZh: string;
  x: number;
  z: number;
  color: string;
}

export const MTR_LINES: MtrLineDef[] = [
  {
    id: 'twl',
    name: 'Tsuen Wan Line',
    color: '#e63946',
    pts: polyLL([
      [22.2973, 114.1722], [22.3049, 114.1717], [22.3128, 114.1706], [22.3193, 114.1694],
      [22.3245, 114.1683], [22.3307, 114.1622], [22.3355, 114.1563], [22.3373, 114.1481],
      [22.3383, 114.1376],
    ]),
  },
  {
    id: 'tml',
    name: 'Tuen Ma Line',
    color: '#d97706',
    pts: polyLL([
      [22.3029, 114.1817], [22.2953, 114.1747], [22.3045, 114.1665],
      [22.3266, 114.1537], [22.3383, 114.1376],
    ]),
  },
  {
    id: 'ktl',
    name: 'Kwun Tong Line',
    color: '#22c55e',
    pts: polyLL([
      [22.3052, 114.1892], [22.3094, 114.1827], [22.3128, 114.1706], [22.3193, 114.1694],
      [22.3245, 114.1683], [22.3320, 114.1689], [22.3368, 114.1760],
    ]),
  },
  {
    id: 'erl',
    name: 'East Rail Line',
    color: '#38bdf8',
    pts: polyLL([
      [22.3029, 114.1817], [22.3221, 114.1724], [22.3368, 114.1760],
    ]),
  },
  {
    id: 'tcl',
    name: 'Tung Chung Line',
    color: '#f59e0b',
    pts: polyLL([
      [22.3044, 114.1614], [22.3178, 114.1602], [22.3266, 114.1537], [22.3360, 114.1410],
    ]),
  },
];

function mkStation(lat: number, lon: number, name: string, nameZh: string, color: string): MtrStationDef {
  const [x, z] = ll(lat, lon);
  return { x, z, name, nameZh, color };
}

export const MTR_STATIONS: MtrStationDef[] = [
  mkStation(22.2973, 114.1722, 'Tsim Sha Tsui', '尖沙咀', '#e63946'),
  mkStation(22.2953, 114.1747, 'East TST', '尖東', '#d97706'),
  mkStation(22.3049, 114.1717, 'Jordan', '佐敦', '#e63946'),
  mkStation(22.3045, 114.1665, 'Austin', '柯士甸', '#d97706'),
  mkStation(22.3044, 114.1614, 'Kowloon', '九龍', '#f59e0b'),
  mkStation(22.3045, 114.1650, 'HK West Kowloon', '香港西九龍', '#94a3b8'),
  mkStation(22.3029, 114.1817, 'Hung Hom', '紅磡', '#38bdf8'),
  mkStation(22.3094, 114.1827, 'Ho Man Tin', '何文田', '#22c55e'),
  mkStation(22.3128, 114.1706, 'Yau Ma Tei', '油麻地', '#e63946'),
  mkStation(22.3178, 114.1602, 'Olympic', '奧運', '#f59e0b'),
  mkStation(22.3193, 114.1694, 'Mong Kok', '旺角', '#e63946'),
  mkStation(22.3221, 114.1724, 'Mong Kok East', '旺角東', '#38bdf8'),
  mkStation(22.3245, 114.1683, 'Prince Edward', '太子', '#e63946'),
  mkStation(22.3266, 114.1537, 'Nam Cheong', '南昌', '#d97706'),
  mkStation(22.3307, 114.1622, 'Sham Shui Po', '深水埗', '#e63946'),
  mkStation(22.3320, 114.1689, 'Shek Kip Mei', '石峽尾', '#22c55e'),
  mkStation(22.3355, 114.1563, 'Cheung Sha Wan', '長沙灣', '#e63946'),
  mkStation(22.3368, 114.1760, 'Kowloon Tong', '九龍塘', '#38bdf8'),
  mkStation(22.3373, 114.1481, 'Lai Chi Kok', '荔枝角', '#e63946'),
  mkStation(22.3383, 114.1376, 'Mei Foo', '美孚', '#e63946'),
];

export interface DistrictLabelDef {
  name: string;
  nameZh: string;
  x: number;
  z: number;
}

function mkDistrict(lat: number, lon: number, name: string, nameZh: string): DistrictLabelDef {
  const [x, z] = ll(lat, lon);
  return { name, nameZh, x, z };
}

export const DISTRICT_LABELS: DistrictLabelDef[] = [
  mkDistrict(22.2978, 114.1732, 'TSIM SHA TSUI', '尖沙咀'),
  mkDistrict(22.3018, 114.1592, 'WEST KOWLOON', '西九龍'),
  mkDistrict(22.3065, 114.1710, 'JORDAN', '佐敦'),
  mkDistrict(22.3045, 114.1835, 'HUNG HOM', '紅磡'),
  mkDistrict(22.3125, 114.1705, 'YAU MA TEI', '油麻地'),
  mkDistrict(22.3198, 114.1695, 'MONG KOK', '旺角'),
  mkDistrict(22.3205, 114.1610, 'TAI KOK TSUI', '大角咀'),
  mkDistrict(22.3252, 114.1688, 'PRINCE EDWARD', '太子'),
  mkDistrict(22.3308, 114.1615, 'SHAM SHUI PO', '深水埗'),
  mkDistrict(22.3360, 114.1545, 'CHEUNG SHA WAN', '長沙灣'),
  mkDistrict(22.3372, 114.1475, 'LAI CHI KOK', '荔枝角'),
  mkDistrict(22.3380, 114.1372, 'MEI FOO', '美孚'),
  mkDistrict(22.2902, 114.1695, 'VICTORIA HARBOUR', '維多利亞港'),
];

export interface LandmarkPointDef {
  id: string;
  name: string;
  x: number;
  z: number;
  clearRadius: number;
}

function mkLandmark(id: string, name: string, lat: number, lon: number, clearRadius: number): LandmarkPointDef {
  const [x, z] = ll(lat, lon);
  return { id, name, x, z, clearRadius };
}

export const KOWLOON_LANDMARKS: LandmarkPointDef[] = [
  mkLandmark('clocktower', 'TST Clock Tower', 22.2935, 114.1694, 14),
  mkLandmark('cultural', 'HK Cultural Centre', 22.2937, 114.1705, 34),
  mkLandmark('spacemuseum', 'HK Space Museum', 22.2942, 114.1719, 24),
  mkLandmark('peninsula', 'The Peninsula HK', 22.2961, 114.1714, 38),
  mkLandmark('k11musea', 'K11 MUSEA', 22.2948, 114.1745, 34),
  mkLandmark('victoriadockside', 'Victoria Dockside', 22.2952, 114.1753, 28),
  mkLandmark('harbourcity', 'Harbour City', 22.2970, 114.1678, 36),
  mkLandmark('chinahkcity', 'China Hong Kong City', 22.2995, 114.1680, 34),
  mkLandmark('mosque', 'Kowloon Mosque', 22.2992, 114.1714, 24),
  mkLandmark('icc', 'ICC (484m)', 22.3033, 114.1600, 48),
  mkLandmark('mplus', 'M+ Museum', 22.3003, 114.1600, 42),
  mkLandmark('palacemuseum', 'HK Palace Museum', 22.3010, 114.1560, 36),
  mkLandmark('langham', 'Langham Place', 22.3180, 114.1678, 36),
  mkLandmark('mkstadium', 'Mong Kok Stadium', 22.3253, 114.1726, 60),
  mkLandmark('coliseum', 'Hong Kong Coliseum', 22.3015, 114.1820, 46),
  mkLandmark('polyu', 'HK PolyU', 22.3042, 114.1795, 52),
];

export interface HeightZoneDef {
  x: number;
  z: number;
  radius: number;
  minH: number;
  maxH: number;
  dominantStyle: 'glass' | 'highrise' | 'tonglau' | 'goldglass' | 'brick';
}

function mkHeightZone(
  lat: number,
  lon: number,
  radius: number,
  minH: number,
  maxH: number,
  dominantStyle: HeightZoneDef['dominantStyle'],
): HeightZoneDef {
  const [x, z] = ll(lat, lon);
  return { x, z, radius, minH, maxH, dominantStyle };
}

export const BUILDING_HEIGHT_ZONES: HeightZoneDef[] = [
  mkHeightZone(22.2975, 114.1725, 450, 42, 132, 'glass'),      // TST core
  mkHeightZone(22.3000, 114.1800, 500, 52, 140, 'glass'),      // TST East / Hung Hom
  mkHeightZone(22.3045, 114.1615, 450, 140, 260, 'glass'),     // West Kowloon / Union Square
  mkHeightZone(22.3090, 114.1700, 500, 24, 72, 'tonglau'),     // Jordan / Yau Ma Tei
  mkHeightZone(22.3190, 114.1690, 450, 36, 112, 'highrise'),   // Mong Kok
  mkHeightZone(22.3200, 114.1620, 400, 46, 142, 'highrise'),   // Tai Kok Tsui
  mkHeightZone(22.3305, 114.1620, 520, 20, 68, 'tonglau'),     // Sham Shui Po
  mkHeightZone(22.3360, 114.1500, 620, 32, 110, 'highrise'),   // Cheung Sha Wan / LCK
  mkHeightZone(22.3380, 114.1380, 380, 55, 72, 'highrise'),    // Mei Foo Sun Chuen
  mkHeightZone(22.3250, 114.1550, 420, 110, 205, 'glass'),     // Nam Cheong / Olympic
  mkHeightZone(22.3042, 114.1795, 180, 26, 54, 'brick'),       // PolyU red brick campus
];
