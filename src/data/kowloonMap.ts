import { pointInPolygon } from '../physics/CollisionWorld';
import type {
  BelishaCrossingDef,
  CarSpec,
  CarType,
  ChevronSplitterDef,
  DistrictSpot,
  FootbridgeDef,
  GantrySignDef,
  IntersectionDef,
  IntersectionLeg,
  IntersectionRoadRef,
  RoadDef,
  RoadsideSignDef,
  RoadStencilDef,
  RoundaboutDef,
  SchoolCampusDef,
  SignalPhase,
  SlowMarkingDef,
  SpeedCameraDef,
  SpeedLimitKmh,
  TrafficLightController,
  TransitPropDef,
} from '../types';

export const CAR_SPECS: Record<CarType, CarSpec> = {
  gtr: {
    name: 'NISSAN GT-R R35',
    mass: 1750,
    maxTorque: 390,
    redline: 7200,
    idleRpm: 900,
    gears: [3.25, 2.28, 1.66, 1.26, 0.98, 0.78],
    finalDrive: 3.35,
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
    maxTorque: 438,
    redline: 6600,
    idleRpm: 750,
    gears: [3.95, 2.75, 2.02, 1.56, 1.24, 1.00, 0.82, 0.68],
    finalDrive: 3.20,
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

/**
 * Generates a clockwise Hong Kong LHT roundabout loop in XZ (+X East, -Z North).
 * Traveling in increasing point index circulates CLOCKWISE (central island stays on driver's right).
 */
function buildClockwiseRoundaboutPts(
  cx: number,
  cz: number,
  radius: number,
  segments = 24,
): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    pts.push([cx + Math.sin(theta) * radius, cz - Math.cos(theta) * radius]);
  }
  return pts;
}

/**
 * Computes a world XZ point on a roundabout ring at compass bearingDeg (0=N, 90=E, 180=S, 270=W).
 */
function rbtRingPt(cx: number, cz: number, radius: number, bearingDeg: number): [number, number] {
  const rad = (bearingDeg * Math.PI) / 180;
  return [cx + Math.sin(rad) * radius, cz - Math.cos(rad) * radius];
}

// Real Kowloon Peninsula + Kwai Chung / Tsing Kwai Hwy approach coastline polygon (approx 6.8 km × 6.2 km)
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
  [22.3460, 114.1900], // NE Kowloon Tong / Lion Rock foothills
  [22.3480, 114.1240], // NW Kwai Chung / Lai King / Tsing Kwai Hwy corridor
  [22.3345, 114.1240], // Kwai Chung Container Terminal apron west
  [22.3338, 114.1325], // Mei Foo west waterfront
  [22.3325, 114.1390], // Cheung Sha Wan / Lai Chi Kok waterfront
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

// Authentic Hong Kong parks, sports grounds, hills, and landmark plazas across all 10 Drive corridors
export const KOWLOON_ZONES: ZoneDef[] = [
  { id: 'kowloon_park', name: 'Kowloon Park · 九龍公園', kind: 'park', noRoad: true, poly: rectLL(22.2990, 22.3030, 114.1701, 114.1716) },
  { id: 'king_george_v', name: 'King George V Memorial Park', kind: 'park', noRoad: true, poly: rectLL(22.3062, 22.3075, 114.1683, 114.1698) },
  { id: 'wkcd_park', name: 'West Kowloon Art Park', kind: 'park', noRoad: false, poly: rectLL(22.2990, 22.3022, 114.1544, 114.1602) },
  // Mei Foo / Lai Chi Kok Park (Stage III & Sports Ground — matching 3D aerial view!)
  { id: 'lck_park_west', name: 'Lai Chi Kok Park · 荔枝角公園', kind: 'park', noRoad: true, poly: rectLL(22.3348, 22.3385, 114.1334, 114.1359) },
  { id: 'lck_park_sports', name: 'Lai Chi Kok Park Sports Ground · 荔枝角公園運動場', kind: 'stadium', noRoad: true, poly: rectLL(22.3405, 22.3420, 114.1368, 114.1394) },
  // Cheung Sha Wan Sports Ground & Playgrounds (exact from CSW read me!)
  { id: 'ssp_sports_ground', name: 'Sham Shui Po Sports Ground · 深水埗運動場', kind: 'stadium', noRoad: true, poly: rectLL(22.3358, 22.3375, 114.1512, 114.1536) },
  { id: 'csw_playground', name: 'Cheung Sha Wan Playground · 長沙灣遊樂場', kind: 'park', noRoad: true, poly: rectLL(22.3341, 22.3350, 114.1551, 114.1563) },
  { id: 'hing_wah_playground', name: 'Hing Wah Street Playground · 興華街遊樂場', kind: 'park', noRoad: true, poly: rectLL(22.3368, 22.3376, 114.1546, 114.1556) },
  { id: 'hing_wah_w_playground', name: 'Hing Wah St West Playground · 興華街西遊樂場', kind: 'park', noRoad: true, poly: rectLL(22.3320, 22.3333, 114.1489, 114.1506) },
  // Sham Shui Po Maple Street Playground
  { id: 'maple_st_playground', name: 'Maple Street Playground · 楓樹街遊樂場', kind: 'park', noRoad: true, poly: rectLL(22.3272, 22.3284, 114.1631, 114.1646) },
  // Prince Edward: Mong Kok Stadium, Fa Hui Park & Yuen Po Street Bird Garden
  { id: 'mk_stadium', name: 'Mong Kok Stadium · 旺角大球場', kind: 'stadium', noRoad: true, poly: rectLL(22.3254, 22.3268, 114.1715, 114.1737) },
  { id: 'fa_hui_park', name: 'Fa Hui Park · 花墟公園', kind: 'park', noRoad: true, poly: rectLL(22.3270, 22.3283, 114.1704, 114.1732) },
  { id: 'bird_garden_zone', name: 'Yuen Po St Bird Garden · 園圃街雀鳥公園', kind: 'park', noRoad: true, poly: rectLL(22.3252, 22.3263, 114.1738, 114.1753) },
  // Mong Kok: Hamilton Street Rest Garden
  { id: 'hamilton_garden', name: 'Hamilton St Rest Garden · 咸美頓街休憩花園', kind: 'park', noRoad: true, poly: rectLL(22.3144, 22.3151, 114.1691, 114.1699) },
  // Yau Ma Tei: Tin Hau Temple, Public Square Rest Garden, Kowloon Methodist Church, Ambulance Depot
  { id: 'tin_hau_zone', name: 'Yaumatei Tin Hau Temple & Rest Garden · 油麻地天后廟', kind: 'landmark', noRoad: true, poly: rectLL(22.3097, 22.3110, 114.1698, 114.1712) },
  { id: 'methodist_zone', name: 'Kowloon Methodist Church & College · 九龍循道衛理堂', kind: 'landmark', noRoad: true, poly: rectLL(22.3071, 22.3084, 114.1720, 114.1736) },
  { id: 'ymt_ambulance_zone', name: 'Yaumatei Ambulance Depot · 油麻地救護車站', kind: 'landmark', noRoad: true, poly: rectLL(22.3131, 22.3139, 114.1708, 114.1718) },
  // Hills & Parks
  { id: 'garden_hill', name: 'Garden Hill · 嘉頓山', kind: 'hill', noRoad: true, poly: rectLL(22.3320, 22.3365, 114.1632, 114.1666) },
  { id: 'kings_park', name: "King's Park · 京士柏", kind: 'hill', noRoad: true, poly: rectLL(22.3088, 22.3140, 114.1722, 114.1765) },
  { id: 'signal_hill', name: 'Signal Hill Garden · 訊號山花園', kind: 'park', noRoad: true, poly: rectLL(22.2958, 22.2970, 114.1734, 114.1748) },
  { id: 'centenary_garden', name: 'Urban Council Centenary Garden · 百週年紀念花園', kind: 'park', noRoad: true, poly: rectLL(22.2988, 22.3005, 114.1770, 114.1788) },
  { id: 'nam_cheong_park', name: 'Nam Cheong Park · 南昌公園', kind: 'park', noRoad: true, poly: rectLL(22.3250, 22.3282, 114.1542, 114.1566) },
  { id: 'ssp_park', name: 'Sham Shui Po Park · 深水埗公園', kind: 'park', noRoad: true, poly: rectLL(22.3316, 22.3332, 114.1542, 114.1558) },
  // Flagship Landmark Plazas
  { id: 'tst_plaza', name: 'TST Waterfront Cultural Plaza', kind: 'landmark', noRoad: true, poly: rectLL(22.2927, 22.2943, 114.1684, 114.1730) },
  { id: 'heritage_1881_zone', name: '1881 Heritage', kind: 'landmark', noRoad: true, poly: rectLL(22.2949, 22.2957, 114.1691, 114.1701) },
  { id: 'coliseum_zone', name: 'Hong Kong Coliseum', kind: 'landmark', noRoad: true, poly: rectLL(22.3007, 22.3025, 114.1810, 114.1832) },
  { id: 'polyu_zone', name: 'HK PolyU · 香港理工大學', kind: 'landmark', noRoad: true, poly: rectLL(22.3037, 22.3048, 114.1788, 114.1803) },
  { id: 'csw_estate_zone', name: 'Cheung Sha Wan Estate · 長沙灣邨', kind: 'landmark', noRoad: true, poly: rectLL(22.3328, 22.3343, 114.1558, 114.1578) },
  { id: 'hk_ind_zone', name: 'HK Industrial Centre · 香港工業中心', kind: 'landmark', noRoad: true, poly: rectLL(22.3378, 22.3390, 114.1468, 114.1484) },
  { id: 'peninsula_zone', name: 'The Peninsula HK · 半島酒店', kind: 'landmark', noRoad: true, poly: rectLL(22.2951, 22.2959, 114.1706, 114.1716) },
  { id: 'csw_govt_zone', name: 'CSW Govt Offices · 長沙灣政府合署', kind: 'landmark', noRoad: true, poly: rectLL(22.3311, 22.3319, 114.1599, 114.1609) },
  { id: 'hoi_lai_zone', name: 'Hoi Lai Estate · 海麗邨', kind: 'landmark', noRoad: true, poly: rectLL(22.3326, 22.3340, 114.1456, 114.1476) },
  { id: 'royal_plaza_zone', name: 'Royal Plaza Hotel · 帝京酒店', kind: 'landmark', noRoad: true, poly: rectLL(22.3235, 22.3247, 114.1722, 114.1736) },
  // Authentic Hong Kong School Campus Zones (matched to Drive upscaled aerial references)
  { id: 'school_keifook', name: 'SKH Kei Fook Primary School · 聖公會基福小學', kind: 'landmark', noRoad: true, poly: rectLL(22.3354, 22.3362, 114.1536, 114.1546) },
  { id: 'school_csw_catholic', name: 'CSW Catholic Secondary · 長沙灣天主教英文中學', kind: 'landmark', noRoad: true, poly: rectLL(22.3329, 22.3337, 114.1578, 114.1588) },
  { id: 'school_hingwah_n', name: 'Cheung Sha Wan School Complex · 長沙灣校舍群', kind: 'landmark', noRoad: true, poly: rectLL(22.3388, 22.3396, 114.1537, 114.1547) },
  { id: 'school_namcheong', name: 'Nam Cheong Millennium School · 英華書院/南昌校舍', kind: 'landmark', noRoad: true, poly: rectLL(22.3260, 22.3269, 114.1497, 114.1508) },
  { id: 'school_kingspark', name: 'Wah Yan / Kings Park Campus · 九龍華仁/京士柏校舍', kind: 'landmark', noRoad: true, poly: rectLL(22.3077, 22.3086, 114.1743, 114.1754) },
  { id: 'school_meifoo', name: 'Mei Foo Secondary Campus · 美孚/荔枝角中學', kind: 'landmark', noRoad: true, poly: rectLL(22.3392, 22.3399, 114.1404, 114.1414) },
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

// =============================================================================
// AUTHENTIC HONG KONG ROUNDABOUTS (STRICT CLOCKWISE LHT CIRCULATION)
// =============================================================================
const [meifooRbtX, meifooRbtZ] = ll(22.3367, 114.1414);

export const KOWLOON_ROUNDABOUTS: RoundaboutDef[] = [
  {
    id: 'meifoo_roundabout',
    nameZh: '美孚迴旋處 (荔枝角大橋迴旋處)',
    nameEn: 'Mei Foo Roundabout',
    district: 'Mei Foo · 美孚',
    x: meifooRbtX,
    z: meifooRbtZ,
    radius: 25.0,
    width: 11.5,
    islandRadius: 18.8,
    speedLimit: 50,
    clockwise: true,
  },
];

// Exact roundabout throat connection bearings so all 4 Mei Foo approaches connect seamlessly with ZERO gaps
export const MEIFOO_RBT_ENTRIES: { bearingDeg: number; width: number }[] = [
  { bearingDeg: 62, width: 24 },  // Cheung Sha Wan Rd (ENE)
  { bearingDeg: 102, width: 22 }, // Lai Chi Kok Rd (ESE)
  { bearingDeg: 212, width: 15 }, // Broadway (SSW)
  { bearingDeg: 334, width: 16 }, // Mei Lai Rd (NNW)
];

// =============================================================================
// REAL MAJOR ARTERIAL, TRUNK, FLYOVER & EXPRESSWAY ROADS ACROSS KOWLOON
// Statutory HK Speed Limits: 50 km/h urban | 70 km/h trunk/flyover | 80 km/h expressway
// Central raised concrete borders + HK tropical greenery medians on dual carriageways
// =============================================================================
const MAJOR_ROADS_RAW: RoadDef[] = [
  // --- Urban 50 km/h Kowloon Avenues ---
  {
    id: 'nathan', nameZh: '彌敦道', nameEn: 'Nathan Rd', district: 'Golden Mile · 尖沙咀 / 油麻地 / 旺角 / 太子',
    width: 26, major: true, kind: 'major', speedLimit: 50, hasMedian: true, hasBusLane: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2953, 114.1722], [22.2985, 114.1721], [22.3035, 114.1717], [22.3050, 114.1716],
      [22.3095, 114.1710], [22.3110, 114.1708], [22.3128, 114.1706], [22.3155, 114.1701],
      [22.3174, 114.1698], [22.3193, 114.1694], [22.3220, 114.1688], [22.3245, 114.1683],
      [22.3268, 114.1673],
    ]),
  },
  {
    id: 'shanghai', nameZh: '上海街', nameEn: 'Shanghai St', district: 'Jordan / YMT / MK · 上海街',
    width: 16, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3049, 114.1703], [22.3088, 114.1698], [22.3110, 114.1695], [22.3129, 114.1692],
      [22.3192, 114.1681], [22.3243, 114.1670],
    ]),
  },
  {
    id: 'salisbury', nameZh: '梳士巴利道', nameEn: 'Salisbury Rd', district: 'Victoria Harbour · 維港',
    width: 24, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2945, 114.1688], [22.2946, 114.1703], [22.2953, 114.1722], [22.2957, 114.1745],
      [22.2963, 114.1766], [22.2975, 114.1790], [22.2995, 114.1810], [22.3025, 114.1835],
    ]),
  },
  {
    id: 'hung_hom_bypass', nameZh: '紅磡繞道天橋', nameEn: 'Hung Hom Bypass', district: 'TST East · 尖東 / 紅磡繞道',
    width: 17, major: true, kind: 'flyover', speedLimit: 70, elevated: true, curbRestriction: 'none',
    pts: polyLL([
      [22.2968, 114.1778], [22.2978, 114.1798], [22.2998, 114.1818], [22.3024, 114.1836], [22.3050, 114.1852],
    ]),
    elevations: [0.055, 6.8, 7.2, 6.8, 0.055],
  },
  {
    id: 'middle_rd', nameZh: '中間道', nameEn: 'Middle Rd', district: 'Tsim Sha Tsui · 尖沙咀',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2956, 114.1701], [22.2959, 114.1722], [22.2964, 114.1745], [22.2968, 114.1766],
    ]),
  },
  {
    id: 'science_museum_rd', nameZh: '科學館道', nameEn: 'Science Museum Rd', district: 'TST East · 尖東',
    width: 16, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2975, 114.1790], [22.2992, 114.1792], [22.3010, 114.1790], [22.3032, 114.1786],
    ]),
  },
  {
    id: 'granville_rd', nameZh: '加連威老道', nameEn: 'Granville Rd', district: 'TST East · 尖東',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.2998, 114.1720], [22.3002, 114.1745], [22.3008, 114.1764], [22.3010, 114.1790],
    ]),
  },
  {
    id: 'canton', nameZh: '廣東道', nameEn: 'Canton Rd', district: 'Harbour City · 廣東道',
    width: 22, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2945, 114.1688], [22.2968, 114.1688], [22.2988, 114.1688], [22.3037, 114.1693],
      [22.3048, 114.1696], [22.3090, 114.1693], [22.3130, 114.1688], [22.3175, 114.1678],
      [22.3215, 114.1665], [22.3245, 114.1655],
    ]),
  },
  {
    id: 'chatham', nameZh: '漆咸道南 / 紅隧入口', nameEn: 'Chatham Rd S', district: 'TST East / Hung Hom · 尖東 / 紅磡',
    width: 23, major: true, kind: 'major', speedLimit: 70, hasMedian: true, routeNumber: '1', curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2963, 114.1766], [22.2990, 114.1765], [22.3015, 114.1763], [22.3035, 114.1768],
      [22.3050, 114.1782], [22.3070, 114.1800], [22.3110, 114.1840], [22.3150, 114.1885],
    ]),
  },
  {
    id: 'hong_chong', nameZh: '康莊道 (紅磡海底隧道入口)', nameEn: 'Hong Chong Rd (CHT)', district: 'Hung Hom · 紅磡海底隧道',
    width: 24, major: true, kind: 'highway', speedLimit: 70, hasMedian: true, routeNumber: '1', curbRestriction: 'none',
    pts: polyLL([
      [22.2995, 114.1810], [22.3022, 114.1805], [22.3050, 114.1802], [22.3070, 114.1800],
    ]),
  },
  {
    id: 'princess_margaret', nameZh: '公主道', nameEn: 'Princess Margaret Rd', district: 'Ho Man Tin · 公主道',
    width: 23, major: true, kind: 'major', speedLimit: 70, hasMedian: true, routeNumber: '1', curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3070, 114.1800], [22.3115, 114.1790], [22.3160, 114.1782],
      [22.3207, 114.1775], [22.3250, 114.1770], [22.3290, 114.1766],
    ]),
  },
  {
    id: 'kowloon_park_dr', nameZh: '九龍公園徑', nameEn: 'Kowloon Park Dr', district: 'Tsim Sha Tsui · 尖沙咀',
    width: 18, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2946, 114.1702], [22.2975, 114.1700], [22.3005, 114.1698], [22.3037, 114.1695],
    ]),
  },
  {
    id: 'peking_mody', nameZh: '北京道 / 麼地道', nameEn: 'Peking & Mody Rd', district: 'Tsim Sha Tsui · 尖沙咀',
    width: 18, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2958, 114.1688], [22.2962, 114.1722], [22.2970, 114.1745], [22.2975, 114.1766], [22.2986, 114.1795],
    ]),
  },
  {
    id: 'haiphong', nameZh: '海防道', nameEn: 'Haiphong Rd', district: 'Kowloon Park · 尖沙咀',
    width: 18, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.2988, 114.1688], [22.2985, 114.1721], [22.2990, 114.1765],
    ]),
  },
  {
    id: 'austin', nameZh: '柯士甸道', nameEn: 'Austin Rd', district: 'West Kowloon / Jordan · 柯士甸',
    width: 21, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3026, 114.1585], [22.3040, 114.1615], [22.3040, 114.1650],
      [22.3037, 114.1695], [22.3035, 114.1717], [22.3033, 114.1745], [22.3035, 114.1768],
    ]),
  },
  {
    id: 'jordan', nameZh: '佐敦道', nameEn: 'Jordan Rd', district: 'Jordan · 佐敦',
    width: 22, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3052, 114.1628], [22.3050, 114.1655], [22.3049, 114.1678],
      [22.3048, 114.1696], [22.3050, 114.1716],
    ]),
  },
  {
    id: 'gascoigne', nameZh: '加士居道', nameEn: 'Gascoigne Rd', district: 'Jordan / Yau Ma Tei · 加士居道',
    width: 21, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3050, 114.1716], [22.3065, 114.1745], [22.3075, 114.1775], [22.3070, 114.1800],
    ]),
  },
  {
    id: 'gascoigne_flyover', nameZh: '加士居道天橋', nameEn: 'Gascoigne Rd Flyover', district: 'Route 5 · 加士居道天橋',
    width: 17, major: true, kind: 'flyover', speedLimit: 70, routeNumber: '5', elevated: true, curbRestriction: 'none',
    pts: polyLL([
      [22.3049, 114.1682], [22.3053, 114.1704], [22.3064, 114.1736],
      [22.3074, 114.1770], [22.3072, 114.1795], [22.3088, 114.1820],
    ]),
    elevations: [0.055, 7.6, 8.2, 8.2, 7.8, 0.055],
  },
  // Yau Ma Tei Civic & Heritage Connectors (Public Square St & Kansu St)
  {
    id: 'kansu', nameZh: '甘肅街', nameEn: 'Kansu St', district: 'Yau Ma Tei · 油麻地',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3091, 114.1674], [22.3092, 114.1693], [22.3095, 114.1710], [22.3096, 114.1726],
    ]),
  },
  {
    id: 'public_square', nameZh: '眾坊街', nameEn: 'Public Square St', district: 'Yau Ma Tei · 眾坊街 / 天后廟',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3108, 114.1668], [22.3109, 114.1695], [22.3110, 114.1708], [22.3112, 114.1725],
    ]),
  },
  {
    id: 'waterloo', nameZh: '窩打老道', nameEn: 'Waterloo Rd', district: 'Yau Ma Tei · 油麻地',
    width: 22, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3130, 114.1658], [22.3128, 114.1706], [22.3150, 114.1730],
      [22.3190, 114.1760], [22.3240, 114.1790], [22.3295, 114.1815],
    ]),
  },
  // Mong Kok & Prince Edward Commercial Cross-Grid (Pitt, Soy, Shantung, Tung Choi, Sai Yee, Nullah)
  {
    id: 'pitt_st', nameZh: '碧街 / 咸美頓街', nameEn: 'Pitt St', district: 'Yau Ma Tei / Mong Kok · 旺角南',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3152, 114.1675], [22.3155, 114.1701], [22.3158, 114.1726],
    ]),
  },
  {
    id: 'soy_st', nameZh: '豉油街', nameEn: 'Soy St', district: 'Mong Kok · 旺角',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3171, 114.1672], [22.3174, 114.1698], [22.3177, 114.1728],
    ]),
  },
  {
    id: 'tung_choi', nameZh: '通菜街 / 洗衣街', nameEn: 'Tung Choi St', district: 'Mong Kok · 旺角',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3158, 114.1715], [22.3176, 114.1712], [22.3196, 114.1709], [22.3222, 114.1704], [22.3246, 114.1699],
    ]),
  },
  {
    id: 'argyle', nameZh: '亞皆老街', nameEn: 'Argyle St', district: 'Mong Kok · 旺角',
    width: 23, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3192, 114.1585], [22.3192, 114.1650], [22.3193, 114.1694],
      [22.3200, 114.1725], [22.3207, 114.1760], [22.3215, 114.1820],
    ]),
  },
  {
    id: 'nullah_rd', nameZh: '水渠道 / 弼街', nameEn: 'Nullah Rd', district: 'Prince Edward · 太子',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3218, 114.1660], [22.3220, 114.1688], [22.3224, 114.1718],
    ]),
  },
  {
    id: 'prince_edward_w', nameZh: '太子道西', nameEn: 'Prince Edward Rd W', district: 'Prince Edward · 太子',
    width: 22, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3240, 114.1650], [22.3245, 114.1683], [22.3248, 114.1720],
      [22.3250, 114.1760], [22.3255, 114.1830],
    ]),
  },
  {
    id: 'boundary', nameZh: '界限街', nameEn: 'Boundary St', district: 'Prince Edward · 界限街',
    width: 21, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3252, 114.1570], [22.3258, 114.1615], [22.3264, 114.1648],
      [22.3268, 114.1673], [22.3275, 114.1725], [22.3285, 114.1810],
    ]),
  },
  // Sham Shui Po Local Collectors (Poplar St, Maple St & Fuk Wah St from Sham Shui Po read me)
  {
    id: 'poplar', nameZh: '白楊街', nameEn: 'Poplar St', district: 'Sham Shui Po · 深水埗',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3264, 114.1648], [22.3278, 114.1660], [22.3295, 114.1660],
    ]),
  },
  {
    id: 'maple', nameZh: '楓樹街', nameEn: 'Maple St', district: 'Sham Shui Po · 深水埗',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3258, 114.1615], [22.3274, 114.1628], [22.3292, 114.1644],
    ]),
  },
  {
    id: 'fuk_wah', nameZh: '福華街', nameEn: 'Fuk Wah St', district: 'Sham Shui Po · 深水埗',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3284, 114.1654], [22.3302, 114.1636], [22.3320, 114.1614], [22.3338, 114.1592],
    ]),
  },

  // ===========================================================================
  // CHEUNG SHA WAN · LAI CHI KOK · MEI FOO · HIGHWAY CORRIDOR (Drive Read Mes!)
  // ===========================================================================
  {
    id: 'cheung_sha_wan', nameZh: '長沙灣道', nameEn: 'Cheung Sha Wan Rd', district: 'Cheung Sha Wan / LCK · 長沙灣 / 荔枝角',
    width: 24, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: [
      ...polyLL([
        [22.3268, 114.1673], // Boundary St / Nathan Rd
        [22.3290, 114.1648], // Nam Cheong St
        [22.3310, 114.1620], // Sham Shui Po MTR
        [22.3324, 114.1604], // Yen Chow St / CSW Govt Offices
        [22.3348, 114.1574], // Tonkin St / CSW MTR
        [22.3358, 114.1558], // Fat Tseung St / Un Chau Estate
        [22.3369, 114.1542], // Hing Wah St / CSW Sports Centre
        [22.3381, 114.1526], // Sweeping curve past Sham Shui Po Sports Ground
        [22.3383, 114.1506], // Billion Plaza 2 / Tai Nan West St
        [22.3375, 114.1481], // Lai Chi Kok MTR / HK Industrial Centre
        [22.3372, 114.1457], // Grandion Plaza / Cheung Shun St
        [22.3371, 114.1436], // Passing cleanly under Route 8 Viaduct
        [22.3370, 114.1421], // Approaching Mei Foo Roundabout
      ]),
      // Seamless direct connection onto Mei Foo Roundabout circulating ring (zero sidewalk gap!)
      rbtRingPt(meifooRbtX, meifooRbtZ, 25.0, 62),
    ],
  },
  {
    id: 'lai_chi_kok', nameZh: '荔枝角道', nameEn: 'Lai Chi Kok Rd', district: 'Cheung Sha Wan / LCK · 荔枝角道',
    width: 22, major: true, kind: 'major', speedLimit: 50, hasMedian: true, hasBusLane: true, curbRestriction: 'double_yellow',
    pts: [
      ...polyLL([
        [22.3215, 114.1678], [22.3240, 114.1650], [22.3270, 114.1625], [22.3300, 114.1598],
        [22.3324, 114.1570], // CSW Estate / Yee Kok Court
        [22.3342, 114.1544], // CSW Playground
        [22.3352, 114.1510], // South of SSP Sports Ground / Hing Wah St
        [22.3358, 114.1476], // Liberté / Lai Chi Kok
        [22.3363, 114.1449], // Passing cleanly under Route 8 Viaduct
        [22.3365, 114.1426], // KMB Depot & KMB HQ / Mei Foo Footbridge
      ]),
      // Seamless direct connection onto Mei Foo Roundabout circulating ring
      rbtRingPt(meifooRbtX, meifooRbtZ, 25.0, 102),
    ],
  },
  // Sham Mong Road (深旺道 — Primary West Kowloon Reclamation Waterfront Arterial from LCK & CSW read mes!)
  {
    id: 'sham_mong', nameZh: '深旺道', nameEn: 'Sham Mong Rd', district: 'Cheung Sha Wan / LCK Waterfront · 深旺道',
    width: 22, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3195, 114.1578], // Olympic / Tai Kok Tsui south tie-in
      [22.3252, 114.1542], // Nam Cheong MTR / Nam Cheong Park
      [22.3292, 114.1516], // Sham Shui Po waterfront
      [22.3324, 114.1488], // Hing Wah St West / Aqua Marine / Hoi Lai Estate
      [22.3344, 114.1456], // CLP Substation / IVE Waterfront Annex
      [22.3344, 114.1425], // Po Lun St / KMB Bus Depot & One West Kowloon
    ]),
  },
  // Butterfly Valley Road (蝴蝶谷道 — Mei Foo / LCK to Ching Cheung Rd Route 7 connector)
  {
    id: 'butterfly_valley', nameZh: '蝴蝶谷道', nameEn: 'Butterfly Valley Rd', district: 'Lai Chi Kok · 蝴蝶谷道',
    width: 18, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3363, 114.1449], // Lai Chi Kok Rd
      [22.3371, 114.1445], // Cheung Sha Wan Rd
      [22.3394, 114.1448], // Castle Peak Rd
      [22.3402, 114.1447], // Ching Cheung Rd (Route 7)
    ]),
  },
  // King Lam Street (瓊林街 — Lai Chi Kok Industrial Spine from LCK read me!)
  {
    id: 'king_lam', nameZh: '瓊林街', nameEn: 'King Lam St', district: 'Lai Chi Kok Industrial · 瓊林街',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3386, 114.1462], // Cheung Shun St
      [22.3389, 114.1483], // HK Industrial Centre / 83 King Lam St
      [22.3392, 114.1508], // Tai Nan West St
    ]),
  },
  // Mei Foo Roundabout (Clockwise LHT circulation directly underneath Kwai Chung Rd Flyover!)
  {
    id: 'meifoo_roundabout', nameZh: '美孚迴旋處', nameEn: 'Mei Foo Roundabout', district: 'Mei Foo · 美孚',
    width: 11.5, major: true, kind: 'roundabout', speedLimit: 50, curbRestriction: 'double_yellow',
    oneWay: true, isRoundabout: true,
    pts: buildClockwiseRoundaboutPts(meifooRbtX, meifooRbtZ, 25.0, 24),
  },
  // Kwai Chung Road Flyover / Lai Chi Kok Bridge (Route 5 — 70 km/h Elevated Viaduct flying over Mei Foo Bus Terminus!)
  {
    id: 'kwai_chung_flyover', nameZh: '葵涌道天橋 (荔枝角大橋)', nameEn: 'Kwai Chung Rd Flyover', district: 'Route 5 · 美孚 / 葵涌道天橋',
    width: 20, major: true, kind: 'flyover', speedLimit: 70, routeNumber: '5', elevated: true, curbRestriction: 'none',
    pts: polyLL([
      [22.3358, 114.1462], // East approach ramp from Lai Chi Kok Rd / West Kowloon Corridor
      [22.3364, 114.1438], // Climbing past KMB Depot & Route 8
      [22.3366, 114.1424], // Full deck height over KMB HQ / Po Lun St
      [22.3367, 114.1414], // Directly OVER Mei Foo Roundabout
      [22.3370, 114.1402], // Directly OVER Mei Foo Bus Terminus
      [22.3372, 114.1384], // Between Mei Foo Sun Chuen Stages 1-4 (south) and Stages 5-8 (north)
      [22.3375, 114.1362], // Past Lai Chi Kok Park
      [22.3382, 114.1332], // Lai Chi Kok Bridge west span toward Lai King / Kwai Chung
      [22.3404, 114.1292], // Connecting toward Kwai Chung / Princess Margaret Hospital
      [22.3435, 114.1262], // Tsuen Wan Rd / Route 5 northwest approach
    ]),
    elevations: [0.055, 5.8, 7.8, 7.8, 7.8, 7.8, 7.8, 8.2, 8.4, 8.4],
  },
  // Tsing Kwai Highway (Route 3 — 80 km/h Elevated Expressway continuing from West Kowloon Hwy to Lai King / Container Terminals!)
  {
    id: 'tsing_kwai_hwy', nameZh: '青葵公路 (3號幹線)', nameEn: 'Tsing Kwai Hwy (Route 3)', district: 'Route 3 · 青葵公路 / 葵涌',
    width: 26, major: true, kind: 'flyover', speedLimit: 80, hasMedian: true, routeNumber: '3', elevated: true, curbRestriction: 'none',
    pts: polyLL([
      [22.3341, 114.1365], // Seamless direct join with West Kowloon Highway west end!
      [22.3346, 114.1342], // Climbing onto viaduct beside Lai Chi Kok Park
      [22.3358, 114.1318], // Passing Princess Margaret Hospital / Mei Foo west
      [22.3376, 114.1294], // Lai King Hill & Container Terminal 1-4 approach
      [22.3405, 114.1274], // Sweeping curved viaduct toward Kwai Fong Interchange
      [22.3442, 114.1258], // Continuing toward Cheung Tsing Bridge / Tsing Yi
    ]),
    elevations: [0.055, 6.2, 10.5, 12.0, 12.5, 12.5],
  },
  // Broadway (百老匯街 — Authentic Mei Foo Sun Chuen South Avenue connecting seamlessly to Mei Foo Roundabout)
  {
    id: 'broadway', nameZh: '百老匯街', nameEn: 'Broadway', district: 'Mei Foo Sun Chuen · 美孚新邨',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: [
      rbtRingPt(meifooRbtX, meifooRbtZ, 25.0, 212),
      ...polyLL([
        [22.3362, 114.1404], // Mei Foo Bus Terminus south edge
        [22.3362, 114.1386], // Mei Foo Sun Chuen Stages 1-4 / Glee Path (吉利徑)
        [22.3366, 114.1368], // Mei Foo Sun Chuen Stage 5 / Mei Foo MTR Exit A
        [22.3379, 114.1362], // Curving north along Lai Chi Kok Park
        [22.3391, 114.1369], // Connecting to Lai Wan Rd
      ]),
    ],
  },
  // Mei Lai Road (美荔道 — NE diagonal along Mei Foo Sun Chuen connecting seamlessly to Mei Foo Roundabout)
  {
    id: 'mei_lai', nameZh: '美荔道', nameEn: 'Mei Lai Rd', district: 'Mei Foo · 美孚',
    width: 16, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: [
      rbtRingPt(meifooRbtX, meifooRbtZ, 25.0, 334),
      ...polyLL([
        [22.3376, 114.1408], // Mei Foo Govt Complex / Lai Chi Kok Ambulance Depot
        [22.3383, 114.1401], // Evangel Seminary / Nassau St junction
        [22.3391, 114.1394], // North Mei Foo Sun Chuen Stages 7-8
        [22.3401, 114.1398], // Linking toward Ching Cheung Rd
      ]),
    ],
  },
  // Nassau Street / Mount Sterling Mall (蘭秀道 / 萬事達廣場 — Authentic north Mei Foo Sun Chuen street from 1985 map!)
  {
    id: 'nassau', nameZh: '蘭秀道 / 萬事達廣場', nameEn: 'Nassau St', district: 'Mei Foo Sun Chuen · 美孚新邨',
    width: 14, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3383, 114.1401], // Junction with Mei Lai Rd
      [22.3385, 114.1386], // Mount Sterling Mall (萬事達廣場)
      [22.3387, 114.1373], // Junction with Lai Wan Rd
    ]),
  },
  // Lai Wan Road (荔灣道 — West Mei Foo MTR & Lai Chi Kok Park Sports Ground)
  {
    id: 'lai_wan', nameZh: '荔灣道', nameEn: 'Lai Wan Rd', district: 'Mei Foo · 荔灣道',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3376, 114.1408], // Junction with Mei Lai Rd
      [22.3379, 114.1392], // Mei Foo Bus Terminus north / MTR Exit B
      [22.3384, 114.1376], // Mei Foo MTR Interchange
      [22.3391, 114.1369], // Junction with Broadway
    ]),
  },
  // Po Lun Street (寶輪街 — Between KMB HQ and KMB Lai Chi Kok Bus Depot with BUS LANE)
  {
    id: 'po_lun', nameZh: '寶輪街', nameEn: 'Po Lun St', district: 'Lai Chi Kok / Mei Foo · 寶輪街',
    width: 15, major: true, kind: 'major', speedLimit: 50, hasBusLane: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3344, 114.1425], // South waterfront / Sham Mong Rd / KMB Depot entrance
      [22.3356, 114.1424], // Between KMB HQ & KMB Depot
      [22.3365, 114.1423], // Junction with Lai Chi Kok Rd (Yellow Box)
    ]),
  },
  // Route 8 / Tsing Sha Highway Viaduct (80 km/h Elevated North-South Expressway over Lai Chi Kok)
  {
    id: 'route8_tsing_sha', nameZh: '青沙公路 (8號幹線)', nameEn: 'Tsing Sha Hwy (Route 8)', district: 'Route 8 · 青沙公路',
    width: 22, major: true, kind: 'flyover', speedLimit: 80, routeNumber: '8', elevated: true, curbRestriction: 'none',
    pts: polyLL([
      [22.3318, 114.1468], // South merge with West Kowloon Highway
      [22.3338, 114.1453], // Climbing north beside PCCW Engineering Centre & Hoi Lai Estate
      [22.3362, 114.1449], // Directly OVER Lai Chi Kok Rd (clear span — zero piers in road!)
      [22.3378, 114.1448], // Directly OVER Cheung Sha Wan Rd (clear span — zero piers in road!)
      [22.3404, 114.1447], // Butterfly Valley / Ching Cheung Rd interchange
      [22.3442, 114.1445], // Heading north toward Eagle's Nest Tunnel / Sha Tin
    ]),
    elevations: [0.055, 6.8, 9.2, 9.2, 9.2, 9.2],
  },
  // Ching Cheung Road (Route 7 — 70 km/h Northern Kowloon Trunk Road)
  {
    id: 'ching_cheung', nameZh: '呈祥道', nameEn: 'Ching Cheung Rd', district: 'Route 7 · 呈祥道',
    width: 22, major: true, kind: 'highway', speedLimit: 70, hasMedian: true, routeNumber: '7', curbRestriction: 'none',
    pts: polyLL([
      [22.3416, 114.1635], [22.3414, 114.1560], [22.3410, 114.1495],
      [22.3402, 114.1447], [22.3401, 114.1398], [22.3388, 114.1350],
    ]),
  },
  {
    id: 'castle_peak', nameZh: '青山道', nameEn: 'Castle Peak Rd', district: 'Cheung Sha Wan · 青山道',
    width: 20, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3320, 114.1650], [22.3342, 114.1610], [22.3366, 114.1575], [22.3388, 114.1530],
      [22.3396, 114.1476], [22.3394, 114.1448],
    ]),
  },
  // Un Chau Street (Parallel north of Cheung Sha Wan Rd past Un Chau Estate & Manor Centre)
  {
    id: 'un_chau', nameZh: '元州街', nameEn: 'Un Chau St', district: 'Cheung Sha Wan · 元州街',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3315, 114.1635], [22.3338, 114.1604], [22.3358, 114.1579],
      [22.3374, 114.1558], [22.3386, 114.1538], [22.3390, 114.1520],
    ]),
  },
  // Cheung Sha Wan & Lai Chi Kok Authentic Cross Streets
  {
    id: 'tonkin', nameZh: '東京街', nameEn: 'Tonkin St', district: 'Cheung Sha Wan · 東京街',
    width: 19, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3315, 114.1536], [22.3334, 114.1557], [22.3348, 114.1574],
      [22.3364, 114.1592], [22.3385, 114.1612],
    ]),
  },
  {
    id: 'fat_tseung', nameZh: '發祥街', nameEn: 'Fat Tseung St', district: 'Cheung Sha Wan · 發祥街',
    width: 16, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3336, 114.1532], [22.3348, 114.1546], [22.3358, 114.1558],
      [22.3374, 114.1576], [22.3388, 114.1590],
    ]),
  },
  // Hing Wah St <-> Hing Wah St West unbroken spine from Castle Peak Rd down to Sham Mong Rd / Hoi Lai Estate!
  {
    id: 'hing_wah', nameZh: '興華街 / 興華街西', nameEn: 'Hing Wah St', district: 'Cheung Sha Wan · 興華街',
    width: 18, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3316, 114.1478], // Hing Wah St West waterfront / Yuen Fat Godown
      [22.3324, 114.1488], // Sham Mong Rd junction (Hoi Lai Estate / Aqua Marine / SSP Sports Centre)
      [22.3342, 114.1514], // Lai Chi Kok Rd / West Kowloon Corridor underpass
      [22.3356, 114.1529], // Past SSP Sports Ground
      [22.3369, 114.1542], // Cheung Sha Wan Rd
      [22.3384, 114.1558], // Un Chau St / Castle Peak Rd
      [22.3400, 114.1574],
    ]),
  },
  {
    id: 'tai_nan_west', nameZh: '大南西街', nameEn: 'Tai Nan West St', district: 'Lai Chi Kok · 大南西街',
    width: 16, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3356, 114.1496], [22.3372, 114.1502], [22.3383, 114.1506], [22.3397, 114.1510],
    ]),
  },
  {
    id: 'cheung_shun', nameZh: '長順街', nameEn: 'Cheung Shun St', district: 'Lai Chi Kok · 長順街',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3362, 114.1460], [22.3372, 114.1465], [22.3386, 114.1472], [22.3396, 114.1476],
    ]),
  },
  {
    id: 'cheung_lai', nameZh: '長荔街', nameEn: 'Cheung Lai St', district: 'Lai Chi Kok · 長荔街',
    width: 15, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'single_yellow',
    pts: polyLL([
      [22.3358, 114.1476], [22.3375, 114.1481], [22.3394, 114.1486],
    ]),
  },
  {
    id: 'tai_po', nameZh: '大埔道', nameEn: 'Tai Po Rd', district: 'Shek Kip Mei · 大埔道',
    width: 20, major: true, kind: 'major', speedLimit: 70, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3268, 114.1673], [22.3295, 114.1660], [22.3320, 114.1650],
      [22.3355, 114.1645], [22.3416, 114.1635],
    ]),
  },
  {
    id: 'ferry_st', nameZh: '渡船街', nameEn: 'Ferry St', district: 'Yau Ma Tei · 渡船街',
    width: 21, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3045, 114.1680], [22.3080, 114.1675], [22.3130, 114.1658],
      [22.3165, 114.1648], [22.3192, 114.1638],
    ]),
  },
  {
    id: 'wk_corridor', nameZh: '西九龍走廊', nameEn: 'West Kowloon Corridor', district: 'Route 5 · 西九龍走廊',
    width: 21, major: true, kind: 'flyover', speedLimit: 80, routeNumber: '5', elevated: true, curbRestriction: 'none',
    pts: polyLL([
      [22.3130, 114.1658], [22.3160, 114.1638], [22.3205, 114.1605], [22.3265, 114.1560],
      [22.3305, 114.1526], [22.3340, 114.1490], [22.3358, 114.1462],
    ]),
    elevations: [0.055, 7.2, 7.6, 7.6, 7.6, 7.2, 0.055],
  },
  {
    id: 'wk_highway', nameZh: '西九龍公路', nameEn: 'West Kowloon Hwy', district: 'Route 3 · 西九龍公路',
    width: 28, major: true, kind: 'highway', speedLimit: 80, hasMedian: true, routeNumber: '3', curbRestriction: 'none',
    pts: polyLL([
      [22.3018, 114.1588], [22.3042, 114.1585], [22.3085, 114.1578], [22.3150, 114.1565],
      [22.3220, 114.1540], [22.3280, 114.1505], [22.3318, 114.1468], [22.3336, 114.1425],
      [22.3341, 114.1365],
    ]),
  },
  {
    id: 'lin_cheung', nameZh: '連翔道', nameEn: 'Lin Cheung Rd', district: 'West Kowloon · 連翔道',
    width: 22, major: true, kind: 'major', speedLimit: 70, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3012, 114.1635], [22.3052, 114.1628], [22.3100, 114.1618],
      [22.3175, 114.1598], [22.3252, 114.1570],
    ]),
  },
  {
    id: 'museum_dr', nameZh: '博物館道', nameEn: 'Museum Dr', district: 'West Kowloon Cultural Dist · 西九文化區',
    width: 17, major: true, kind: 'major', speedLimit: 50, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3026, 114.1585], [22.3008, 114.1585], [22.3002, 114.1565],
      [22.3018, 114.1552], [22.3036, 114.1585],
    ]),
  },
  {
    id: 'yen_chow', nameZh: '欽州街', nameEn: 'Yen Chow St', district: 'Sham Shui Po · 深水埗',
    width: 20, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3276, 114.1536], [22.3296, 114.1575], [22.3324, 114.1604], [22.3345, 114.1638],
    ]),
  },
  {
    id: 'nam_cheong', nameZh: '南昌街', nameEn: 'Nam Cheong St', district: 'Sham Shui Po · 南昌街',
    width: 21, major: true, kind: 'major', speedLimit: 50, hasMedian: true, curbRestriction: 'double_yellow',
    pts: polyLL([
      [22.3248, 114.1595], [22.3270, 114.1625], [22.3290, 114.1648], [22.3322, 114.1680],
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
  axisAngleRad: number;
  spacingPar: number;
  spacingCross: number;
  parNames: [string, string][];
  crossNames: [string, string][];
  width: number;
}

function generateProceduralMinorRoads(majorRoads: RoadDef[]): RoadDef[] {
  const majorSegs: { ax: number; az: number; bx: number; bz: number; ux: number; uz: number; hw: number }[] = [];
  for (const r of majorRoads) {
    if (r.elevated) continue;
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
    ll(22.3375, 114.1481)[1] - ll(22.3268, 114.1673)[1],
    ll(22.3375, 114.1481)[0] - ll(22.3268, 114.1673)[0],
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
        ['新填地街', 'Reclamation St'], ['砵蘭街', 'Portland St'],
        ['西洋菜南街', 'Sai Yeung Choi St S'], ['通菜街', 'Tung Choi St'],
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
      poly: rectLL(22.3266, 22.3358, 114.1566, 114.1664),
      origin: ll(22.3310, 114.1612),
      axisAngleRad: cswAngle,
      spacingPar: 95,
      spacingCross: 120,
      width: 12.5,
      parNames: [
        ['福華街', 'Fuk Wa St'], ['福榮街', 'Fuk Wing St'], ['汝州街', 'Yu Chau St'],
        ['基隆街', 'Ki Lung St'], ['大南街', 'Tai Nan St'], ['鴨寮街', 'Apliu St'],
      ],
      crossNames: [
        ['桂林街', 'Kweilin St'], ['北河街', 'Pei Ho St'], ['黃竹街', 'Wong Chuk St'],
        ['九江街', 'Kiu Kiang St'], ['營盤街', 'Camp St'],
      ],
    },
    {
      id: 'csw_lck',
      district: 'Cheung Sha Wan / LCK · 長沙灣 / 荔枝角',
      poly: rectLL(22.3385, 22.3410, 114.1456, 114.1560),
      origin: ll(22.3396, 114.1500),
      axisAngleRad: cswAngle,
      spacingPar: 115,
      spacingCross: 145,
      width: 12.5,
      parNames: [
        ['永康街', 'Wing Hong St'], ['保安道', 'Po On Rd'], ['順寧道', 'Shun Ning Rd'],
      ],
      crossNames: [
        ['長裕街', 'Cheung Yue St'], ['永明街', 'Wing Ming St'], ['甘泉街', 'Kom Tsun St'],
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
  ];

  const out: RoadDef[] = [];

  for (const spec of specs) {
    const ux = Math.cos(spec.axisAngleRad);
    const uz = Math.sin(spec.axisAngleRad);
    const vx = -uz;
    const vz = ux;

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
            speedLimit: 50,
            curbRestriction: li % 2 === 0 ? 'single_yellow' : 'double_yellow',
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
  ay: number;
  by: number;
  ux: number;
  uz: number;
  len: number;
  hw: number;
  road: RoadDef;
}

export const ROAD_SEGMENTS: RoadSegment[] = [];
export const ELEVATED_SEGMENTS: RoadSegment[] = [];

for (const r of REAL_ROADS) {
  for (let i = 0; i < r.pts.length - 1; i++) {
    const ax = r.pts[i][0];
    const az = r.pts[i][1];
    const bx = r.pts[i + 1][0];
    const bz = r.pts[i + 1][1];
    const ay = r.elevations ? (r.elevations[i] ?? 0.055) : 0.055;
    const by = r.elevations ? (r.elevations[i + 1] ?? 0.055) : 0.055;
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const seg: RoadSegment = {
      ax,
      az,
      bx,
      bz,
      ay,
      by,
      ux: (bx - ax) / len,
      uz: (bz - az) / len,
      len,
      hw: r.width * 0.5,
      road: r,
    };
    ROAD_SEGMENTS.push(seg);
    if (r.elevated) {
      ELEVATED_SEGMENTS.push(seg);
    }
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
  // Keep Mei Foo Roundabout central island clear of procedural buildings
  for (let i = 0; i < KOWLOON_ROUNDABOUTS.length; i++) {
    const rb = KOWLOON_ROUNDABOUTS[i];
    const d = Math.hypot(x - rb.x, z - rb.z) - (rb.radius + rb.width * 0.5);
    if (d < minClear) minClear = d;
  }
  return minClear;
}

/**
 * Exact 2D distance from line segment (ax, az)-(bx, bz) to axis-aligned box [-hw, hw] x [-hd, hd].
 */
function segToAABBDist(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  hw: number,
  hd: number,
): number {
  // Liang-Barsky slab intersection test
  const dx = bx - ax;
  const dz = bz - az;
  let tMin = 0;
  let tMax = 1;

  if (Math.abs(dx) < 1e-8) {
    if (ax < -hw || ax > hw) tMin = 2;
  } else {
    let t1 = (-hw - ax) / dx;
    let t2 = (hw - ax) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
  }

  if (tMin <= tMax) {
    if (Math.abs(dz) < 1e-8) {
      if (az < -hd || az > hd) tMin = 2;
    } else {
      let t1 = (-hd - az) / dz;
      let t2 = (hd - az) / dz;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
    }
  }

  if (tMin <= tMax) return 0;

  const ptBoxDist = (px: number, pz: number) =>
    Math.hypot(Math.max(0, Math.abs(px) - hw), Math.max(0, Math.abs(pz) - hd));

  let best = Math.min(ptBoxDist(ax, az), ptBoxDist(bx, bz));
  const d1 = pointToSegDist(-hw, -hd, ax, az, bx, bz);
  const d2 = pointToSegDist(hw, -hd, ax, az, bx, bz);
  const d3 = pointToSegDist(hw, hd, ax, az, bx, bz);
  const d4 = pointToSegDist(-hw, hd, ax, az, bx, bz);
  if (d1 < best) best = d1;
  if (d2 < best) best = d2;
  if (d3 < best) best = d3;
  if (d4 < best) best = d4;
  return best;
}

/**
 * Exact minimum clearance (meters) from an oriented rectangular building footprint (x, z, w, d, yaw)
 * to ALL roads (ground avenues, minor streets, roundabouts, and optionally elevated flyovers).
 * Negative values indicate direct geometric overlap with a road carriageway or flyover deck.
 */
export function obbClearanceFromRoads(
  x: number,
  z: number,
  w: number,
  d: number,
  yaw: number,
  includeElevated = true,
): { minClear: number; minElevatedClear: number; blockingRoadId: string | null } {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const ex = Math.abs(cos) * hw + Math.abs(sin) * hd;
  const ez = Math.abs(sin) * hw + Math.abs(cos) * hd;
  const pad = 26;

  const minCx = Math.floor((x - ex - pad) / SEG_CELL);
  const maxCx = Math.floor((x + ex + pad) / SEG_CELL);
  const minCz = Math.floor((z - ez - pad) / SEG_CELL);
  const maxCz = Math.floor((z + ez + pad) / SEG_CELL);

  let minClear = 9999;
  let minElevatedClear = 9999;
  let blockingRoadId: string | null = null;

  for (let cx = minCx; cx <= maxCx; cx++) {
    for (let cz = minCz; cz <= maxCz; cz++) {
      const list = segGrid.get(segKey(cx, cz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const seg = ROAD_SEGMENTS[list[i]];
        if (!includeElevated && seg.road.elevated) continue;
        // Transform segment endpoints into OBB local space
        const dax = seg.ax - x;
        const daz = seg.az - z;
        const dbx = seg.bx - x;
        const dbz = seg.bz - z;
        const lax = dax * cos - daz * sin;
        const laz = dax * sin + daz * cos;
        const lbx = dbx * cos - dbz * sin;
        const lbz = dbx * sin + dbz * cos;

        const clear = segToAABBDist(lax, laz, lbx, lbz, hw, hd) - seg.hw;
        if (seg.road.elevated && clear < minElevatedClear) {
          minElevatedClear = clear;
        }
        if (clear < minClear) {
          minClear = clear;
          blockingRoadId = seg.road.id;
        }
      }
    }
  }

  // Also test exact OBB distance to every roundabout outer boundary
  for (let i = 0; i < KOWLOON_ROUNDABOUTS.length; i++) {
    const rb = KOWLOON_ROUNDABOUTS[i];
    const drx = rb.x - x;
    const drz = rb.z - z;
    const lrx = drx * cos - drz * sin;
    const lrz = drx * sin + drz * cos;
    const distToBox = Math.hypot(Math.max(0, Math.abs(lrx) - hw), Math.max(0, Math.abs(lrz) - hd));
    const clear = distToBox - (rb.radius + rb.width * 0.5);
    if (clear < minClear) {
      minClear = clear;
      blockingRoadId = rb.id;
    }
  }

  return { minClear, minElevatedClear, blockingRoadId };
}

/**
 * Checks whether a ground-level circular footprint (x, z, radius) intrudes into ANY ground road
 * drivable carriageway (excluding a road's central median strip when allowMedian is true)
 * or roundabout circulating lane.
 */
export function isPointOnGroundCarriageway(
  x: number,
  z: number,
  radius: number,
  allowMedian = false,
  excludeRoadId?: string,
): boolean {
  for (let i = 0; i < KOWLOON_ROUNDABOUTS.length; i++) {
    const rb = KOWLOON_ROUNDABOUTS[i];
    const dr = Math.hypot(x - rb.x, z - rb.z);
    if (dr > rb.islandRadius - radius - 0.5 && dr < rb.radius + rb.width * 0.5 + radius + 0.5) {
      return true;
    }
  }

  const cx = Math.floor(x / SEG_CELL);
  const cz = Math.floor(z / SEG_CELL);
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = segGrid.get(segKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const seg = ROAD_SEGMENTS[list[i]];
        if (seg.road.elevated || seg.road.isRoundabout) continue;
        if (excludeRoadId && seg.road.id === excludeRoadId) continue;
        const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz);
        if (d < seg.hw + radius) {
          // If inside a wide dual carriageway's central concrete median strip (strictly within ±0.85m of centerline)
          if (allowMedian && seg.road.hasMedian && d + radius <= 0.92) {
            continue;
          }
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Finds the closest ground road segment (excluding elevated flyovers) to (x, z) along with
 * projection point and perpendicular distance.
 */
export function nearestGroundRoadSegment(
  x: number,
  z: number,
  excludeRoadId?: string,
): { seg: RoadSegment | null; dist: number; projX: number; projZ: number; t: number } {
  const cx = Math.floor(x / SEG_CELL);
  const cz = Math.floor(z / SEG_CELL);
  let bestSeg: RoadSegment | null = null;
  let bestDist = Infinity;
  let bestPx = x;
  let bestPz = z;
  let bestT = 0.5;

  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = segGrid.get(segKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const seg = ROAD_SEGMENTS[list[i]];
        if (seg.road.elevated || seg.road.isRoundabout) continue;
        if (excludeRoadId && seg.road.id === excludeRoadId) continue;
        const dx = seg.bx - seg.ax;
        const dz = seg.bz - seg.az;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - seg.ax) * dx + (z - seg.az) * dz) / l2));
        const px = seg.ax + dx * t;
        const pz = seg.az + dz * t;
        const dist = Math.hypot(x - px, z - pz);
        if (dist < bestDist) {
          bestDist = dist;
          bestSeg = seg;
          bestPx = px;
          bestPz = pz;
          bestT = t;
        }
      }
    }
  }

  return { seg: bestSeg, dist: bestDist, projX: bestPx, projZ: bestPz, t: bestT };
}

/**
 * Snaps a ground-level roadside prop (signpost, speed camera, bus shelter, minibus stand)
 * cleanly onto the sidewalk outside the nearest road curb so it NEVER stands inside traffic lanes.
 */
export function snapPropToSidewalk(
  x: number,
  z: number,
  setback = 1.6,
  baseY = 0.055,
): [number, number] {
  if (baseY > 2.2) {
    // Elevated flyover roadside sign: snap to outer parapet edge of nearest elevated segment
    let bestSeg: RoadSegment | null = null;
    let bestD = Infinity;
    let px = x;
    let pz = z;
    for (let i = 0; i < ELEVATED_SEGMENTS.length; i++) {
      const s = ELEVATED_SEGMENTS[i];
      const dx = s.bx - s.ax;
      const dz = s.bz - s.az;
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0.05, Math.min(0.95, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
      const sx = s.ax + dx * t;
      const sz = s.az + dz * t;
      const d = Math.hypot(x - sx, z - sz);
      if (d < bestD) {
        bestD = d;
        bestSeg = s;
        px = sx;
        pz = sz;
      }
    }
    if (bestSeg && bestD < bestSeg.hw + 4) {
      const rx = -bestSeg.uz;
      const rz = bestSeg.ux;
      const side = (x - px) * rx + (z - pz) * rz >= 0 ? 1 : -1;
      return [px + rx * side * (bestSeg.hw - 0.15), pz + rz * side * (bestSeg.hw - 0.15)];
    }
    return [x, z];
  }

  let curX = x;
  let curZ = z;
  for (let iter = 0; iter < 5; iter++) {
    const near = nearestGroundRoadSegment(curX, curZ);
    if (!near.seg || near.dist >= near.seg.hw + setback) break;
    const rx = -near.seg.uz;
    const rz = near.seg.ux;
    const dot = (curX - near.projX) * rx + (curZ - near.projZ) * rz;
    const side = dot >= 0 ? 1 : -1;
    curX = near.projX + rx * side * (near.seg.hw + setback);
    curZ = near.projZ + rz * side * (near.seg.hw + setback);
  }

  // Fallback spiral search if squeezed at a tight multi-road corner or roundabout throat
  if (isPointOnGroundCarriageway(curX, curZ, Math.max(0.6, setback * 0.45), false)) {
    const radii = [4, 7, 10, 14, 18, 24, 30];
    for (let ri = 0; ri < radii.length; ri++) {
      const rad = radii[ri];
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const tx = x + Math.cos(ang) * rad;
        const tz = z + Math.sin(ang) * rad;
        if (!isPointOnGroundCarriageway(tx, tz, Math.max(0.7, setback * 0.45), false)) {
          return [tx, tz];
        }
      }
    }
  }
  return [curX, curZ];
}

/**
 * Samples grade-separated road surface elevation and flyover barrier constraints for the player car.
 * Uses hysteresis against currentY so ground vehicles drive cleanly underneath flyovers
 * while vehicles climbing a flyover ramp stay smoothly on the elevated viaduct deck.
 */
export function sampleRoadSurface(
  x: number,
  z: number,
  currentY: number,
): {
  y: number;
  onFlyover: boolean;
  flyoverSeg: RoadSegment | null;
  lateralSigned: number;
  projX: number;
  projZ: number;
} {
  let bestSeg: RoadSegment | null = null;
  let bestY = 0.055;
  let bestDist = Infinity;
  let bestLat = 0;
  let bestPx = x;
  let bestPz = z;

  for (let i = 0; i < ELEVATED_SEGMENTS.length; i++) {
    const s = ELEVATED_SEGMENTS[i];
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const l2 = dx * dx + dz * dz || 1;
    const rawT = ((x - s.ax) * dx + (z - s.az) * dz) / l2;
    if (rawT < -0.02 || rawT > 1.02) continue;
    const t = Math.max(0, Math.min(1, rawT));
    const px = s.ax + dx * t;
    const pz = s.az + dz * t;
    const dist = Math.hypot(x - px, z - pz);
    // Right perpendicular of (ux, uz) is (-uz, ux)
    const rx = -s.uz;
    const rz = s.ux;
    const lat = (x - px) * rx + (z - pz) * rz;

    const maxLat = currentY > 2.2 ? s.hw + 3.0 : s.hw - 0.5;
    if (Math.abs(lat) > maxLat) continue;

    const deckY = s.ay + (s.by - s.ay) * t;
    const heightDiff = Math.abs(deckY - currentY);

    // Stay locked to elevated deck if within vertical capture band (hysteresis prevents snapping through decks!)
    if (heightDiff < 2.2 && dist < bestDist) {
      bestDist = dist;
      bestSeg = s;
      bestY = deckY;
      bestLat = lat;
      bestPx = px;
      bestPz = pz;
    }
  }

  if (bestSeg) {
    return {
      y: bestY,
      onFlyover: bestY > 1.8,
      flyoverSeg: bestSeg,
      lateralSigned: bestLat,
      projX: bestPx,
      projZ: bestPz,
    };
  }

  return {
    y: 0.055,
    onFlyover: false,
    flyoverSeg: null,
    lateralSigned: 0,
    projX: x,
    projZ: z,
  };
}

export function getNearestRoad(x: number, z: number, currentY = 0.055): RoadDef {
  // Check elevated flyovers first when player is on the upper deck
  if (currentY > 2.2) {
    let bestElev: RoadDef | null = null;
    let bestED = Infinity;
    for (let i = 0; i < ELEVATED_SEGMENTS.length; i++) {
      const seg = ELEVATED_SEGMENTS[i];
      const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz);
      if (d < seg.hw + 4 && d < bestED) {
        bestED = d;
        bestElev = seg.road;
      }
    }
    if (bestElev) return bestElev;
  }

  const cx = Math.floor(x / SEG_CELL);
  const cz = Math.floor(z / SEG_CELL);
  let best = MAJOR_ROADS_RAW[0];
  let minScore = 9999;
  for (let ox = -2; ox <= 2; ox++) {
    for (let oz = -2; oz <= 2; oz++) {
      const list = segGrid.get(segKey(cx + ox, cz + oz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const seg = ROAD_SEGMENTS[list[i]];
        // Ignore high flyovers when player is at ground level
        if (currentY < 2.2 && seg.road.elevated && Math.max(seg.ay, seg.by) > 3.5) continue;
        const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz);
        // When inside a road's carriageway, prioritize major arterials over narrow crossing minor lanes
        const inside = d <= seg.hw + 1.0;
        const score = d - (inside ? (seg.road.major ? 12.0 : 4.0) : 0);
        if (score < minScore) {
          minScore = score;
          best = seg.road;
        }
      }
    }
  }
  if (minScore < 9999) return best;
  for (let i = 0; i < ROAD_SEGMENTS.length; i++) {
    const seg = ROAD_SEGMENTS[i];
    if (currentY < 2.2 && seg.road.elevated && Math.max(seg.ay, seg.by) > 3.5) continue;
    const d = pointToSegDist(x, z, seg.ax, seg.az, seg.bx, seg.bz);
    if (d < minScore) {
      minScore = d;
      best = seg.road;
    }
  }
  return best;
}

/**
 * Returns the nearest point on any road centerline plus its unit forward tangent & elevation
 * (for full-map click-to-teleport and Reset key).
 */
export function snapToNearestRoad(x: number, z: number): {
  x: number;
  y: number;
  z: number;
  yaw: number;
  road: RoadDef;
} {
  let bestD = Infinity;
  let bestX = x;
  let bestY = 0.055;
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
    const py = s.ay + (s.by - s.ay) * t;
    // Slight preference for ground roads over overhead flyovers when clicking near an interchange
    const d = Math.hypot(x - px, z - pz) + (s.road.elevated && py > 3.5 ? 6.0 : 0);
    if (d < bestD) {
      bestD = d;
      bestX = px;
      bestY = py;
      bestZ = pz;
      bestUx = s.ux;
      bestUz = s.uz;
      bestRoad = s.road;
    }
  }

  // Offset into HK Left-Hand Traffic (LHT) left lane: left perp of (ux, uz) is (uz, -ux)
  const laneOff = bestRoad.oneWay ? 0 : bestRoad.width * 0.24;
  return {
    x: bestX + bestUz * laneOff,
    y: bestY,
    z: bestZ - bestUx * laneOff,
    yaw: Math.atan2(-bestUx, -bestUz),
    road: bestRoad,
  };
}

// Auto-computed clustered ground-level intersections (excludes grade-separated flyovers & roundabouts!)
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
  const ext = 3.0;

  for (let i = 0; i < ROAD_SEGMENTS.length; i++) {
    const s1 = ROAD_SEGMENTS[i];
    if (s1.road.isRoundabout) continue;
    for (let j = i + 1; j < ROAD_SEGMENTS.length; j++) {
      const s2 = ROAD_SEGMENTS[j];
      if (s2.road.isRoundabout) continue;
      if (s1.road.id === s2.road.id) continue;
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

      const ct = Math.max(0, Math.min(1, t));
      const cu = Math.max(0, Math.min(1, u));

      // Skip grade-separated flyover crossings (vertical separation > 2.4 m)!
      const y1 = s1.ay + (s1.by - s1.ay) * ct;
      const y2 = s2.ay + (s2.by - s2.ay) * cu;
      if (Math.abs(y1 - y2) > 2.4 || y1 > 2.4 || y2 > 2.4) continue;

      const ix = s1.ax + d1x * ct;
      const iz = s1.az + d1z * ct;

      // Skip intersections falling inside a roundabout footprint
      let inRbt = false;
      for (const rb of KOWLOON_ROUNDABOUTS) {
        if (Math.hypot(ix - rb.x, iz - rb.z) < rb.radius + rb.width + 6) {
          inRbt = true;
          break;
        }
      }
      if (inRbt) continue;

      hits.push({
        x: ix,
        z: iz,
        r1: {
          roadId: s1.road.id,
          dx: s1.ux,
          dz: s1.uz,
          width: s1.road.width,
          major: s1.road.major,
          speedLimit: s1.road.speedLimit,
        },
        r2: {
          roadId: s2.road.id,
          dx: s2.ux,
          dz: s2.uz,
          width: s2.road.width,
          major: s2.road.major,
          speedLimit: s2.road.speedLimit,
        },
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

  const roadById = new Map<string, RoadDef>();
  for (const r of REAL_ROADS) roadById.set(r.id, r);

  const segsByRoad = new Map<string, RoadSegment[]>();
  for (const s of ROAD_SEGMENTS) {
    if (s.road.elevated || s.road.isRoundabout) continue;
    let arr = segsByRoad.get(s.road.id);
    if (!arr) {
      arr = [];
      segsByRoad.set(s.road.id, arr);
    }
    arr.push(s);
  }

  const out: IntersectionDef[] = [];
  for (const c of clusters) {
    const roadList = Array.from(c.roads.values());
    if (roadList.length < 2) continue;
    roadList.sort((a, b) => (b.major ? 100 : 0) + b.width - ((a.major ? 100 : 0) + a.width));
    const refA = roadList[0];
    let refB = roadList[1];
    let minDot = Infinity;
    for (let k = 1; k < roadList.length; k++) {
      const dot = Math.abs(refA.dx * roadList[k].dx + refA.dz * roadList[k].dz);
      if (dot < minDot) {
        minDot = dot;
        refB = roadList[k];
      }
    }

    const ix = c.sx / c.n;
    const iz = c.sz / c.n;
    const majorCount = roadList.filter((r) => r.major).length;
    const isExpressway = roadList.some(
      (r) =>
        r.roadId === 'wk_highway' ||
        r.roadId === 'tsing_kwai_hwy' ||
        r.roadId === 'route8_tsing_sha' ||
        r.roadId === 'ching_cheung' ||
        r.roadId === 'kwai_chung_flyover',
    );
    const signalized = majorCount >= 2 && !isExpressway;
    // Multi-lane Kowloon junctions (>= 19m arterial width) get protected green filter arrows
    const hasFilterArrow = signalized && Math.max(refA.width, refB.width) >= 19;

    // Compute exact verified outgoing ground road legs so T-junctions & skewed junctions
    // NEVER spawn phantom traffic lights, crosswalks, refuge islands, or arrows!
    const rawLegs: IntersectionLeg[] = [];
    for (const rRef of roadList) {
      const roadDef = roadById.get(rRef.roadId);
      const rSegs = segsByRoad.get(rRef.roadId);
      if (!roadDef || !rSegs) continue;

      for (const sign of [-1, 1]) {
        const dx = rRef.dx * sign;
        const dz = rRef.dz * sign;
        // Probe 19 m outward along this leg direction; verify the road segment genuinely continues
        const probeX = ix + dx * 19.0;
        const probeZ = iz + dz * 19.0;
        let exists = false;
        for (let si = 0; si < rSegs.length; si++) {
          const sg = rSegs[si];
          if (pointToSegDist(probeX, probeZ, sg.ax, sg.az, sg.bx, sg.bz) <= sg.hw + 3.2) {
            exists = true;
            break;
          }
        }
        if (!exists) continue;

        // Deduplicate near-collinear legs (< 26 deg) keeping wider/major road
        const dupIdx = rawLegs.findIndex((lg) => lg.dx * dx + lg.dz * dz > 0.89);
        if (dupIdx >= 0) {
          if ((rRef.major ? 100 : 0) + rRef.width > (rawLegs[dupIdx].major ? 100 : 0) + rawLegs[dupIdx].width) {
            rawLegs[dupIdx] = {
              dx,
              dz,
              width: rRef.width,
              hasMedian: Boolean(roadDef.hasMedian),
              hasBusLane: Boolean(roadDef.hasBusLane),
              major: rRef.major,
              roadId: rRef.roadId,
              axis: Math.abs(dx * refA.dx + dz * refA.dz) >= Math.abs(dx * refB.dx + dz * refB.dz) ? 'A' : 'B',
              clearDist: 0,
            };
          }
          continue;
        }

        const axis: 'A' | 'B' =
          Math.abs(dx * refA.dx + dz * refA.dz) >= Math.abs(dx * refB.dx + dz * refB.dz) ? 'A' : 'B';
        rawLegs.push({
          dx,
          dz,
          width: rRef.width,
          hasMedian: Boolean(roadDef.hasMedian),
          hasBusLane: Boolean(roadDef.hasBusLane),
          major: rRef.major,
          roadId: rRef.roadId,
          axis,
          clearDist: 0,
        });
      }
    }

    // Compute exact skew-safe setback clearDist for each verified leg so crosswalks, stop lines,
    // signal poles, and refuge islands NEVER intrude into any crossing carriageway!
    for (let li = 0; li < rawLegs.length; li++) {
      const leg = rawLegs[li];
      let clearDist = (leg.axis === 'A' ? refB.width : refA.width) * 0.5 + 3.2;
      for (let oi = 0; oi < rawLegs.length; oi++) {
        if (li === oi) continue;
        const other = rawLegs[oi];
        const dot = leg.dx * other.dx + leg.dz * other.dz;
        const absDot = Math.abs(dot);
        if (absDot > 0.86) continue; // opposite or parallel leg
        const sinAng = Math.max(0.45, Math.sqrt(Math.max(0, 1 - dot * dot)));
        const skewNeed = (other.width * 0.5) / sinAng + (leg.width * 0.5) * (absDot / sinAng) + 3.0;
        if (skewNeed > clearDist) clearDist = skewNeed;
      }
      leg.clearDist = Math.min(clearDist, Math.max(refA.width, refB.width) * 0.85 + 8.5);
    }

    const nameArr = Array.from(c.names).slice(0, 2);
    out.push({
      id: out.length,
      x: ix,
      z: iz,
      w: Math.max(refA.width, refB.width) + 2,
      name: nameArr.join(' × '),
      ax: refA.dx,
      az: refA.dz,
      bx: refB.dx,
      bz: refB.dz,
      wA: refA.width,
      wB: refB.width,
      signalized,
      hasFilterArrow,
      roads: roadList,
      legs: rawLegs,
    });
  }

  return out;
}

export const REAL_INTERSECTIONS: IntersectionDef[] = computeIntersections();

/**
 * Returns the nearest road segment (ground or elevated) matching targetY within ±3.0m,
 * along with its projected point, elevation, and unit direction vector.
 */
export function nearestRoadSegmentAtElevation(
  x: number,
  z: number,
  targetY = 0.055,
): { seg: RoadSegment | null; dist: number; projX: number; projY: number; projZ: number } {
  const wantElevated = targetY > 2.2;
  const list = wantElevated ? ELEVATED_SEGMENTS : ROAD_SEGMENTS;
  let bestD = Infinity;
  let bestSeg: RoadSegment | null = null;
  let bestPx = x;
  let bestPy = targetY;
  let bestPz = z;

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!wantElevated && (s.road.elevated || s.road.isRoundabout)) continue;
    const dx = s.bx - s.ax;
    const dz = s.bz - s.az;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
    const px = s.ax + dx * t;
    const pz = s.az + dz * t;
    const py = s.ay + (s.by - s.ay) * t;
    if (wantElevated && Math.abs(py - targetY) > 4.2) continue;
    const d = Math.hypot(x - px, z - pz);
    if (d < bestD) {
      bestD = d;
      bestSeg = s;
      bestPx = px;
      bestPy = py;
      bestPz = pz;
    }
  }
  return { seg: bestSeg, dist: bestD, projX: bestPx, projY: bestPy, projZ: bestPz };
}

/**
 * Returns the active signal phase for a vehicle moving in unit direction (fx, fz) through a traffic light.
 */
export function phaseForHeading(tl: TrafficLightController, fx: number, fz: number): SignalPhase {
  const dotA = Math.abs(fx * tl.ax + fz * tl.az);
  const dotB = Math.abs(fx * tl.bx + fz * tl.bz);
  return dotA >= dotB ? tl.aState : tl.bState;
}

export function filterArrowForHeading(tl: TrafficLightController, fx: number, fz: number) {
  const dotA = Math.abs(fx * tl.ax + fz * tl.az);
  const dotB = Math.abs(fx * tl.bx + fz * tl.bz);
  return dotA >= dotB ? tl.aFilter : tl.bFilter;
}

// Compute exact spawn spots aligned with HK LHT left lane on real Kowloon roads
function spotOnRoad(
  roadId: string,
  lat: number,
  lon: number,
  reverse: boolean,
  label: string,
): { x: number; y: number; z: number; yaw: number; label: string; speedLimit: SpeedLimitKmh } {
  const road = MAJOR_ROADS_RAW.find((r) => r.id === roadId) ?? MAJOR_ROADS_RAW[0];
  const [tx, tz] = ll(lat, lon);
  let bestD = Infinity;
  let px = tx;
  let py = 0.055;
  let pz = tz;
  let fx = 0;
  let fz = -1;

  for (let i = 0; i < road.pts.length - 1; i++) {
    const [ax, az] = road.pts[i];
    const [bx, bz] = road.pts[i + 1];
    const ay = road.elevations ? (road.elevations[i] ?? 0.055) : 0.055;
    const by = road.elevations ? (road.elevations[i + 1] ?? 0.055) : 0.055;
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz) || 1;
    const t = Math.max(0.05, Math.min(0.95, ((tx - ax) * dx + (tz - az) * dz) / (len * len)));
    const cx = ax + dx * t;
    const cz = az + dz * t;
    const cy = ay + (by - ay) * t;
    const d = Math.hypot(tx - cx, tz - cz);
    if (d < bestD) {
      bestD = d;
      px = cx;
      py = cy;
      pz = cz;
      fx = (dx / len) * (reverse ? -1 : 1);
      fz = (dz / len) * (reverse ? -1 : 1);
    }
  }

  // LHT left perpendicular of (fx, fz) is (fz, -fx); stay strictly outside central median
  const laneOff = road.oneWay ? 0 : Math.max(road.hasMedian ? 3.8 : 2.6, road.width * 0.27);
  return {
    x: px + fz * laneOff,
    y: py,
    z: pz - fx * laneOff,
    yaw: Math.atan2(-fx, -fz),
    label,
    speedLimit: road.speedLimit,
  };
}

export const KOWLOON_SPOTS: Record<
  DistrictSpot,
  { x: number; y: number; z: number; yaw: number; label: string; speedLimit: SpeedLimitKmh }
> = {
  nathan: spotOnRoad('nathan', 22.2974, 114.1721, false, '彌敦道 Nathan Rd · Tsim Sha Tsui'),
  harbour: spotOnRoad('salisbury', 22.2949, 114.1708, false, '梳士巴利道 Salisbury Rd · Victoria Harbour'),
  canton: spotOnRoad('canton', 22.2972, 114.1688, false, '廣東道 Canton Rd · Harbour City'),
  yaumatei: spotOnRoad('nathan', 22.3105, 114.1709, false, '彌敦道 / 眾坊街 · Yau Ma Tei'),
  mongkok: spotOnRoad('nathan', 22.3172, 114.1698, false, '彌敦道 / 亞皆老街 · Mong Kok'),
  princeedward: spotOnRoad('nathan', 22.3238, 114.1685, false, '彌敦道 / 太子道西 · Prince Edward'),
  ssp: spotOnRoad('cheung_sha_wan', 22.3302, 114.1631, false, '長沙灣道 Cheung Sha Wan Rd · Sham Shui Po'),
  csw: spotOnRoad('cheung_sha_wan', 22.3354, 114.1564, false, '長沙灣道 / 東京街 · Cheung Sha Wan'),
  lck: spotOnRoad('cheung_sha_wan', 22.3376, 114.1486, false, '長沙灣道 / 荔枝角站 · Lai Chi Kok'),
  meifoo: spotOnRoad('lai_chi_kok', 22.3365, 114.14262, false, '美孚迴旋處 / 葵涌道天橋 · Mei Foo'),
  westkowloon: spotOnRoad('wk_highway', 22.3048, 114.1584, false, '西九龍公路 West Kowloon Hwy · ICC & M+'),
  highway: spotOnRoad('tsing_kwai_hwy', 22.3364, 114.1310, false, '青葵公路 Route 3 · Tsing Kwai Highway'),
};

// =============================================================================
// HONG KONG TRANSPORT DEPARTMENT BILINGUAL SIGNAGE, CHEVRONS, MARKINGS & PROPS
// Strict HK TD color rule:
//   BLUE = Kowloon urban district routes (旺角, 尖沙咀, 觀塘, 紅磡, 西九龍, 長沙灣, 美孚)
//   GREEN = Strategic Expressways & Tunnels (Route 1, 3, 5, 7, 8, Cross-Harbour Tunnel)
// =============================================================================
export const KOWLOON_GANTRY_SIGNS: GantrySignDef[] = [
  // Blue urban district gantries (auto-snapped perpendicular to host road in WorldBuilder!)
  {
    lat: 22.2974, lon: 114.1721, yaw: 0.06, spanW: 28,
    line1Zh: '旺角 / 油麻地', line1En: 'Mong Kok / YMT',
    line2Zh: '尖沙咀 / 紅磡', line2En: 'Tsim Sha Tsui / Hung Hom',
    signType: 'blue', speedLimit: 50,
  },
  {
    lat: 22.3102, lon: 114.1709, yaw: 0.12, spanW: 28,
    line1Zh: '旺角 / 太子', line1En: 'Mong Kok / Prince Edward',
    line2Zh: '油麻地 / 佐敦', line2En: 'Yau Ma Tei / Jordan',
    signType: 'blue', speedLimit: 50,
  },
  {
    lat: 22.3168, lon: 114.1699, yaw: 0.13, spanW: 28,
    line1Zh: '深水埗 / 長沙灣', line1En: 'Sham Shui Po / CSW',
    line2Zh: '旺角 / 觀塘', line2En: 'Mong Kok / Kwun Tong',
    signType: 'blue', speedLimit: 50, prohibition: 'no_right',
  },
  {
    lat: 22.3232, lon: 114.1686, yaw: 0.16, spanW: 28,
    line1Zh: '長沙灣 / 大埔道', line1En: 'Cheung Sha Wan / Tai Po Rd',
    line2Zh: '太子道西 / 九龍城', line2En: 'Prince Edward Rd W / Kln City',
    signType: 'blue', speedLimit: 50,
  },
  {
    lat: 22.2950, lon: 114.1712, yaw: -1.42, spanW: 26,
    line1Zh: '紅磡 / 觀塘', line1En: 'Hung Hom / Kwun Tong',
    line2Zh: '尖沙咀 / 西九龍', line2En: 'Tsim Sha Tsui / West Kln',
    signType: 'blue', speedLimit: 50,
  },
  {
    lat: 22.3342, lon: 114.1582, yaw: 0.72, spanW: 26,
    line1Zh: '長沙灣 / 美孚', line1En: 'Cheung Sha Wan / Mei Foo',
    line2Zh: '荔枝角 / 東京街', line2En: 'Lai Chi Kok / Tonkin St',
    signType: 'blue', speedLimit: 50,
  },
  {
    lat: 22.3378, lon: 114.1494, yaw: 1.38, spanW: 26,
    line1Zh: '美孚 / 荔枝角', line1En: 'Mei Foo / Lai Chi Kok',
    line2Zh: '荃灣 / 青山道', line2En: 'Tsuen Wan / Castle Peak Rd',
    signType: 'blue', speedLimit: 50, prohibition: 'no_uturn',
  },
  {
    lat: 22.3365, lon: 114.1434, yaw: 1.48, spanW: 24,
    line1Zh: '美孚新邨 / 百老匯街', line1En: 'Mei Foo Sun Chuen / Broadway',
    line2Zh: '美荔道 / 荔枝角公園', line2En: 'Mei Lai Rd / LCK Park',
    signType: 'blue', speedLimit: 50,
  },
  // Green strategic expressway & tunnel gantries (with yellow Route Shield badges!)
  {
    lat: 22.3075, lon: 114.1580, yaw: 0.16, spanW: 30,
    line1Zh: '機場 / 青衣 / 葵涌', line1En: 'Airport / Tsing Yi / Kwai Chung',
    line2Zh: '西九龍 / 旺角', line2En: 'West Kowloon / Mong Kok',
    signType: 'green', routeNumber: '3', speedLimit: 80,
  },
  {
    lat: 22.3368, lon: 114.1304, yaw: 0.85, spanW: 28, baseY: 11.2,
    line1Zh: '青衣 / 機場 / 屯門', line1En: 'Tsing Yi / Airport / Tuen Mun',
    line2Zh: '葵涌貨櫃碼頭', line2En: 'Kwai Chung Container Terminals',
    signType: 'green', routeNumber: '3', speedLimit: 80,
  },
  {
    lat: 22.3369, lon: 114.1404, yaw: 1.48, spanW: 22, baseY: 7.8,
    line1Zh: '葵涌 / 荃灣', line1En: 'Kwai Chung / Tsuen Wan',
    line2Zh: '美孚 / 荔枝角', line2En: 'Mei Foo / Lai Chi Kok',
    signType: 'green', routeNumber: '5', speedLimit: 70,
  },
  {
    lat: 22.3354, lon: 114.1450, yaw: 0.06, spanW: 24, baseY: 9.2,
    line1Zh: '沙田 / 青沙公路', line1En: 'Sha Tin / Tsing Sha Hwy',
    line2Zh: '長沙灣 / 西九龍', line2En: 'Cheung Sha Wan / West Kln',
    signType: 'green', routeNumber: '8', speedLimit: 80,
  },
  {
    lat: 22.3282, lon: 114.1546, yaw: 0.68, spanW: 23, baseY: 7.6,
    line1Zh: '西九龍走廊 / 美孚', line1En: 'West Kln Corridor / Mei Foo',
    line2Zh: '荔枝角 / 荃灣', line2En: 'Lai Chi Kok / Tsuen Wan',
    signType: 'green', routeNumber: '5', speedLimit: 80,
  },
  {
    lat: 22.3046, lon: 114.1802, yaw: 0.05, spanW: 26,
    line1Zh: '紅磡海底隧道 (香港)', line1En: 'Cross-Harbour Tunnel (HK)',
    line2Zh: '公主道 / 觀塘', line2En: 'Princess Margaret Rd / Kwun Tong',
    signType: 'green', routeNumber: '1', speedLimit: 70,
  },
  {
    lat: 22.3155, lon: 114.1783, yaw: 0.14, spanW: 25,
    line1Zh: '紅磡海底隧道', line1En: 'Cross-Harbour Tunnel',
    line2Zh: '旺角 / 尖沙咀', line2En: 'Mong Kok / Tsim Sha Tsui',
    signType: 'green', routeNumber: '1', speedLimit: 70,
  },
];

// Circular red-bordered speed limit (50 / 70 / 80) & turn prohibition signs at zone boundaries
export const KOWLOON_ROADSIDE_SIGNS: RoadsideSignDef[] = [
  { lat: 22.2966, lon: 114.1720, yaw: 0.05, kind: 'speed_50' },
  { lat: 22.3084, lon: 114.1712, yaw: 0.10, kind: 'speed_50' },
  { lat: 22.3185, lon: 114.1695, yaw: 0.12, kind: 'no_right' },
  { lat: 22.3256, lon: 114.1679, yaw: 0.16, kind: 'speed_50' },
  { lat: 22.3335, lon: 114.1589, yaw: 0.72, kind: 'speed_50' },
  { lat: 22.3365, lon: 114.1548, yaw: 0.75, kind: 'no_uturn' },
  { lat: 22.3379, lon: 114.1518, yaw: 1.42, kind: 'speed_50' },
  { lat: 22.3375, lon: 114.1476, yaw: 1.48, kind: 'no_right' },
  { lat: 22.3366, lon: 114.1422, yaw: 1.50, kind: 'speed_50' },
  { lat: 22.3363, lon: 114.1436, yaw: 1.45, baseY: 5.8, kind: 'speed_70' },
  { lat: 22.3372, lon: 114.1386, yaw: 1.48, baseY: 7.8, kind: 'speed_70' },
  { lat: 22.3342, lon: 114.1452, yaw: 0.05, baseY: 6.8, kind: 'speed_80' },
  { lat: 22.3170, lon: 114.1631, yaw: 0.65, baseY: 7.6, kind: 'speed_80' },
  { lat: 22.3095, lon: 114.1794, yaw: 0.14, kind: 'speed_70' },
  { lat: 22.3055, lon: 114.1709, yaw: -1.15, baseY: 7.6, kind: 'speed_70' },
  { lat: 22.3060, lon: 114.1582, yaw: 0.15, kind: 'speed_80' },
  { lat: 22.3372, lon: 114.1419, yaw: -0.60, kind: 'no_left' },
];

// Yellow/black & red/white chevron boards at flyover splitters & Mei Foo/LCK gore points
export const KOWLOON_CHEVRON_SPLITTERS: ChevronSplitterDef[] = [
  { lat: 22.3373, lon: 114.1380, yaw: 1.52, baseY: 7.8, style: 'yellow_black' },
  { lat: 22.3360, lon: 114.1454, yaw: 1.38, baseY: 0.055, style: 'red_white' },
  { lat: 22.3367, lon: 114.14156, yaw: 1.55, baseY: 0.20, style: 'yellow_black' },
  { lat: 22.3385, lon: 114.1520, yaw: 1.12, baseY: 0.055, style: 'yellow_black' },
  { lat: 22.3324, lon: 114.1462, yaw: 0.35, baseY: 0.055, style: 'red_white' },
  { lat: 22.3051, lon: 114.1695, yaw: -1.20, baseY: 0.055, style: 'yellow_black' },
  { lat: 22.3145, lon: 114.1648, yaw: 0.62, baseY: 0.055, style: 'red_white' },
];

// White & Yellow "SLOW / 慢駛" road markings before sharp bends, roundabouts, and crossings
export const KOWLOON_SLOW_MARKINGS: SlowMarkingDef[] = [
  { lat: 22.3366, lon: 114.1421, yaw: 1.52, color: 'yellow' },
  { lat: 22.3372, lon: 114.1411, yaw: -2.40, color: 'white' },
  { lat: 22.3362, lon: 114.1404, yaw: -1.48, color: 'white' },
  { lat: 22.3368, lon: 114.1411, yaw: 1.48, baseY: 7.8, color: 'white' },
  { lat: 22.3372, lon: 114.1388, yaw: 1.48, baseY: 7.8, color: 'yellow' },
  { lat: 22.3374, lon: 114.1534, yaw: 0.85, color: 'yellow' },
  { lat: 22.3382, lon: 114.1516, yaw: 1.45, color: 'yellow' },
  { lat: 22.3344, lon: 114.1579, yaw: 0.72, color: 'white' },
  { lat: 22.3376, lon: 114.1489, yaw: 1.38, color: 'white' },
  { lat: 22.2980, lon: 114.1721, yaw: 0.04, color: 'white' },
  { lat: 22.3186, lon: 114.1695, yaw: 0.14, color: 'yellow' },
];

// Dedicated HK Zebra Crossings with Flashing Amber Belisha Beacons & White Zig-Zag Approach Lines
export const KOWLOON_BELISHA_CROSSINGS: BelishaCrossingDef[] = [
  { lat: 22.3362, lon: 114.1392, yaw: 1.54, roadWidth: 15 }, // Mei Foo Broadway
  { lat: 22.3380, lon: 114.1404, yaw: 0.82, roadWidth: 16 }, // Mei Foo Mei Lai Rd
  { lat: 22.3383, lon: 114.1378, yaw: 1.15, roadWidth: 15 }, // Mei Foo Lai Wan Rd (MTR)
  { lat: 22.3355, lon: 114.1424, yaw: 0.05, roadWidth: 15 }, // Po Lun St outside KMB HQ
  { lat: 22.3362, lon: 114.1572, yaw: 0.78, roadWidth: 15 }, // Cheung Sha Wan Un Chau St
  { lat: 22.3378, lon: 114.1470, yaw: 1.42, roadWidth: 15 }, // Lai Chi Kok Cheung Shun St
  { lat: 22.3109, lon: 114.1698, yaw: -1.45, roadWidth: 15 }, // Yau Ma Tei Public Square St (Tin Hau Temple)
  { lat: 22.3112, lon: 114.1695, yaw: 0.14, roadWidth: 16 }, // Yau Ma Tei Shanghai St
  { lat: 22.2974, lon: 114.1700, yaw: 0.06, roadWidth: 18 }, // TST Kowloon Park Dr
];

// Kowloon Transit Props: KMB Bus Stops, Green/Red Minibus Stands, Urban Taxi Stands, MTR Exit Canopies
// (Spaced strictly clear of intersections & footbridges so zero overlaps occur!)
export const KOWLOON_TRANSIT_PROPS: TransitPropDef[] = [
  // MTR Station Entrance Canopies & Totems (Exit A/B/C)
  { kind: 'mtr_exit', lat: 22.3374, lon: 114.1376, yaw: 1.48, labelZh: '美孚站', labelEn: 'Mei Foo', exitCode: 'A' },
  { kind: 'mtr_exit', lat: 22.3382, lon: 114.1380, yaw: -1.65, labelZh: '美孚站', labelEn: 'Mei Foo', exitCode: 'B' },
  { kind: 'mtr_exit', lat: 22.3374, lon: 114.1484, yaw: 1.42, labelZh: '荔枝角站', labelEn: 'Lai Chi Kok', exitCode: 'B' },
  { kind: 'mtr_exit', lat: 22.3379, lon: 114.1477, yaw: -1.72, labelZh: '荔枝角站', labelEn: 'Lai Chi Kok', exitCode: 'C' },
  { kind: 'mtr_exit', lat: 22.3352, lon: 114.1573, yaw: 0.72, labelZh: '長沙灣站', labelEn: 'Cheung Sha Wan', exitCode: 'A' },
  { kind: 'mtr_exit', lat: 22.3346, lon: 114.1570, yaw: -2.42, labelZh: '長沙灣站', labelEn: 'Cheung Sha Wan', exitCode: 'C' },
  { kind: 'mtr_exit', lat: 22.3309, lon: 114.1623, yaw: 0.72, labelZh: '深水埗站', labelEn: 'Sham Shui Po', exitCode: 'C' },
  { kind: 'mtr_exit', lat: 22.3242, lon: 114.1686, yaw: 0.16, labelZh: '太子站', labelEn: 'Prince Edward', exitCode: 'B' },
  { kind: 'mtr_exit', lat: 22.3191, lon: 114.1697, yaw: 0.14, labelZh: '旺角站', labelEn: 'Mong Kok', exitCode: 'E' },
  { kind: 'mtr_exit', lat: 22.3127, lon: 114.1709, yaw: 0.12, labelZh: '油麻地站', labelEn: 'Yau Ma Tei', exitCode: 'A' },
  { kind: 'mtr_exit', lat: 22.3053, lon: 114.1719, yaw: 0.10, labelZh: '佐敦站', labelEn: 'Jordan', exitCode: 'B' },
  { kind: 'mtr_exit', lat: 22.2974, lon: 114.1724, yaw: 0.05, labelZh: '尖沙咀站', labelEn: 'Tsim Sha Tsui', exitCode: 'A' },

  // Red KMB Double-Decker Bus Stops (九巴巴士站 — cleanly offset from footbridges!)
  { kind: 'kmb_stop', lat: 22.3367, lon: 114.1401, yaw: 1.50, labelZh: '美孚巴士總站', labelEn: 'KMB 6 / 6C / 40' },
  { kind: 'kmb_stop', lat: 22.3363, lon: 114.1431, yaw: 1.50, labelZh: '美孚橋底', labelEn: 'KMB 30X / 42A' },
  { kind: 'kmb_stop', lat: 22.3374, lon: 114.1466, yaw: 1.48, labelZh: '荔枝角長沙灣道', labelEn: 'KMB 33A / 37' },
  { kind: 'kmb_stop', lat: 22.3378, lon: 114.1520, yaw: 1.25, labelZh: '深水埗運動場', labelEn: 'KMB 6D / 86' },
  { kind: 'kmb_stop', lat: 22.3360, lon: 114.1558, yaw: 0.72, labelZh: '長沙灣元州邨', labelEn: 'KMB 2A / 6F' },
  { kind: 'kmb_stop', lat: 22.3338, lon: 114.1586, yaw: 0.72, labelZh: '長沙灣遊樂場', labelEn: 'KMB 102 / 171' },
  { kind: 'kmb_stop', lat: 22.3236, lon: 114.1683, yaw: 0.16, labelZh: '太子聯合廣場', labelEn: 'KMB 1 / 1A / 6' },
  { kind: 'kmb_stop', lat: 22.3180, lon: 114.1694, yaw: 0.14, labelZh: '旺角銀行中心', labelEn: 'KMB 1 / 1A / 9' },
  { kind: 'kmb_stop', lat: 22.3116, lon: 114.1705, yaw: 0.12, labelZh: '油麻地文明里', labelEn: 'KMB 2 / 6 / 9' },
  { kind: 'kmb_stop', lat: 22.2980, lon: 114.1719, yaw: 0.04, labelZh: '尖沙咀清真寺', labelEn: 'KMB 1 / 2 / 6' },

  // Green & Red Minibus Stands (專線/紅色小巴站)
  { kind: 'minibus_green', lat: 22.3372, lon: 114.1407, yaw: 0.90, labelZh: '專線小巴 90A', labelEn: 'Green Minibus' },
  { kind: 'minibus_green', lat: 22.3350, lon: 114.1568, yaw: 0.74, labelZh: '專線小巴 44A', labelEn: 'Green Minibus' },
  { kind: 'minibus_red', lat: 22.3376, lon: 114.1490, yaw: 1.40, labelZh: '紅色小巴 旺角/荃灣', labelEn: 'Red Minibus' },
  { kind: 'minibus_red', lat: 22.3196, lon: 114.1682, yaw: 0.14, labelZh: '旺角先達小巴站', labelEn: 'Red Minibus' },

  // Red Urban Taxi Stands (市區的士站)
  { kind: 'taxi_stand', lat: 22.3365, lon: 114.1394, yaw: 1.48, labelZh: '美孚的士站', labelEn: 'Urban Taxi' },
  { kind: 'taxi_stand', lat: 22.3371, lon: 114.1480, yaw: 1.42, labelZh: '荔枝角的士站', labelEn: 'Urban Taxi' },
  { kind: 'taxi_stand', lat: 22.3345, lon: 114.1577, yaw: 0.72, labelZh: '長沙灣的士站', labelEn: 'Urban Taxi' },
  { kind: 'taxi_stand', lat: 22.2956, lon: 114.1715, yaw: -1.45, labelZh: '半島酒店的士站', labelEn: 'Urban Taxi' },
];

// Authentic Hong Kong Covered Pedestrian Footbridges (matching Drive upscaled aerial references!)
export const KOWLOON_FOOTBRIDGES: FootbridgeDef[] = [
  { lat: 22.3365, lon: 114.1422, yaw: 0.04, span: 30, width: 3.6, label: '美孚行人天橋 Mei Foo Footbridge', hasLift: true },
  { lat: 22.3371, lon: 114.1404, yaw: 0.12, span: 32, width: 3.4, label: '美孚港鐵天橋 Mei Foo Walkway', hasLift: true },
  { lat: 22.3353, lon: 114.1566, yaw: -0.78, span: 30, width: 3.6, label: '長沙灣道元州邨天橋 Un Chau Footbridge', hasLift: true },
  { lat: 22.3364, lon: 114.1550, yaw: -0.78, span: 30, width: 3.5, label: '基福小學行人天橋 SKH Kei Fook Footbridge', hasLift: true },
  { lat: 22.3346, lon: 114.1576, yaw: -0.78, span: 30, width: 3.6, label: '東京街行人天橋 Tonkin St Footbridge', hasLift: true },
  { lat: 22.3335, lon: 114.1590, yaw: -0.78, span: 30, width: 3.5, label: '麗閣邨行人天橋 Lai Kok Footbridge', hasLift: false },
  { lat: 22.3266, lon: 114.1513, yaw: 0.42, span: 34, width: 3.8, label: '南昌公園行人天橋 Nam Cheong Park Footbridge', hasLift: true },
  { lat: 22.3178, lon: 114.1555, yaw: 0.28, span: 36, width: 4.0, label: '奧運站斜拉行人天橋 Olympic Station Cable-Stayed Footbridge', cableStayed: true, hasLift: true },
  { lat: 22.3204, lon: 114.1692, yaw: 0.14, span: 30, width: 4.0, label: '旺角道行人天橋 Mong Kok Footbridge', hasLift: true },
  // TST East Salisbury Rd Covered Footbridges (linking Empire/Houston/Mirror Tower to Waterfront Park — TST Screenshots 6 & 7!)
  { lat: 22.2966, lon: 114.1774, yaw: 0.25, span: 30, width: 3.8, label: '尖東海濱行人天橋 TST East Waterfront Footbridge', hasLift: true },
  { lat: 22.2984, lon: 114.1799, yaw: 0.45, span: 30, width: 3.8, label: '新文華中心行人天橋 New Mandarin Plaza Footbridge', hasLift: true },
];

// Authentic Hong Kong School Campuses (U/L-shaped concrete blocks, curved assembly halls & colorful outdoor courts)
export const KOWLOON_SCHOOLS: SchoolCampusDef[] = [
  {
    id: 'school_keifook',
    nameZh: '聖公會基福小學',
    nameEn: 'SKH KEI FOOK PRIMARY SCHOOL',
    lat: 22.3358,
    lon: 114.1541,
    yaw: 0.72,
    width: 54,
    depth: 44,
    height: 21,
    courtTheme: 'green_red',
    accentHex: 0x2b8ea6,
    hasCurvedHall: true,
    hasRooftopCourt: true,
  },
  {
    id: 'school_csw_catholic',
    nameZh: '長沙灣天主教英文中學',
    nameEn: 'CSW CATHOLIC SECONDARY SCHOOL',
    lat: 22.3333,
    lon: 114.1583,
    yaw: 0.72,
    width: 56,
    depth: 46,
    height: 23,
    courtTheme: 'blue_red',
    accentHex: 0x3b82a8,
    hasCurvedHall: false,
    hasRooftopCourt: true,
  },
  {
    id: 'school_hingwah_n',
    nameZh: '佛教大雄中學 / 聖母玫瑰書院',
    nameEn: 'BUDDHIST TAI HUNG COLLEGE',
    lat: 22.3392,
    lon: 114.1542,
    yaw: 0.72,
    width: 54,
    depth: 44,
    height: 22,
    courtTheme: 'green_red',
    accentHex: 0x329276,
    hasCurvedHall: true,
    hasRooftopCourt: false,
  },
  {
    id: 'school_namcheong',
    nameZh: '英華書院 (南昌校舍)',
    nameEn: 'YING WA COLLEGE · NAM CHEONG',
    lat: 22.32645,
    lon: 114.15025,
    yaw: 0.48,
    width: 58,
    depth: 46,
    height: 24,
    courtTheme: 'blue_red',
    accentHex: 0x2a88b8,
    hasCurvedHall: true,
    hasRooftopCourt: true,
  },
  {
    id: 'school_kingspark',
    nameZh: '九龍華仁書院 / 循道中學',
    nameEn: 'WAH YAN COLLEGE KOWLOON',
    lat: 22.30815,
    lon: 114.17485,
    yaw: 0.14,
    width: 58,
    depth: 46,
    height: 21,
    courtTheme: 'blue_red',
    accentHex: 0xc26342,
    hasCurvedHall: false,
    hasRooftopCourt: false,
  },
  {
    id: 'school_meifoo',
    nameZh: '保良局唐乃勤初中書院',
    nameEn: 'PLK TONG NAI KAN COLLEGE · MEI FOO',
    lat: 22.33955,
    lon: 114.1409,
    yaw: 0.25,
    width: 52,
    depth: 42,
    height: 22,
    courtTheme: 'green_red',
    accentHex: 0x2f85a0,
    hasCurvedHall: true,
    hasRooftopCourt: false,
  },
];

// Painted Hong Kong Tarmac Speed Limit Numerals (50/70/80) & Diagonal Chevron Gore / Deck Markings
export const KOWLOON_ROAD_STENCILS: RoadStencilDef[] = [
  { kind: 'speed_50', lat: 22.2970, lon: 114.1721, yaw: 0.04, width: 3.2, length: 5.2 },
  { kind: 'speed_50', lat: 22.2951, lon: 114.1715, yaw: -1.45, width: 3.2, length: 5.2 },
  { kind: 'speed_50', lat: 22.3100, lon: 114.1709, yaw: 0.12, width: 3.2, length: 5.2 },
  { kind: 'speed_50', lat: 22.3160, lon: 114.1700, yaw: 0.13, width: 3.2, length: 5.2 },
  { kind: 'speed_50', lat: 22.3338, lon: 114.1586, yaw: 0.72, width: 3.2, length: 5.2 },
  { kind: 'speed_50', lat: 22.3376, lon: 114.1489, yaw: 1.38, width: 3.2, length: 5.2 },
  { kind: 'speed_50', lat: 22.3365, lon: 114.1429, yaw: 1.48, width: 3.2, length: 5.2 },
  { kind: 'speed_70', lat: 22.3370, lon: 114.1400, yaw: 1.48, baseY: 7.8, width: 3.4, length: 5.8 },
  { kind: 'speed_70', lat: 22.3373, lon: 114.1376, yaw: 1.48, baseY: 7.8, width: 3.4, length: 5.8 },
  { kind: 'speed_70', lat: 22.3125, lon: 114.1788, yaw: 0.14, width: 3.4, length: 5.6 },
  { kind: 'speed_80', lat: 22.3095, lon: 114.1576, yaw: 0.16, width: 3.6, length: 6.2 },
  { kind: 'speed_80', lat: 22.3195, lon: 114.1549, yaw: 0.34, width: 3.6, length: 6.2 },
  { kind: 'speed_80', lat: 22.3372, lon: 114.1448, yaw: 0.04, baseY: 9.2, width: 3.6, length: 6.2 },
  { kind: 'speed_80', lat: 22.3250, lon: 114.1572, yaw: 0.68, baseY: 7.6, width: 3.5, length: 6.0 },
  { kind: 'speed_80', lat: 22.3362, lon: 114.1312, yaw: 0.85, baseY: 11.0, width: 3.6, length: 6.2 },
  { kind: 'chevron_white', lat: 22.3359, lon: 114.1457, yaw: 1.38, baseY: 0.06, width: 4.2, length: 18 },
  { kind: 'chevron_white', lat: 22.3324, lon: 114.1462, yaw: 0.36, baseY: 0.06, width: 4.4, length: 20 },
  { kind: 'chevron_white', lat: 22.3145, lon: 114.1648, yaw: 0.62, baseY: 0.06, width: 4.0, length: 16 },
  { kind: 'chevron_yellow', lat: 22.3368, lon: 114.14485, yaw: 0.04, baseY: 9.2, width: 3.2, length: 26 },
];

// Hong Kong Transport Department Speed Enforcement Cameras
export const KOWLOON_SPEED_CAMERAS: SpeedCameraDef[] = [
  { id: 'sc_csw', lat: 22.3363, lon: 114.1550, yaw: 0.72, baseY: 0.055, speedLimit: 50, roadName: 'Cheung Sha Wan Rd', lastTriggeredAt: -99 },
  { id: 'sc_lck', lat: 22.3377, lon: 114.1496, yaw: 1.40, baseY: 0.055, speedLimit: 50, roadName: 'Cheung Sha Wan Rd (LCK)', lastTriggeredAt: -99 },
  { id: 'sc_kcf', lat: 22.3371, lon: 114.1392, yaw: 1.48, baseY: 7.8, speedLimit: 70, roadName: 'Kwai Chung Rd Flyover', lastTriggeredAt: -99 },
  { id: 'sc_r8', lat: 22.3388, lon: 114.1448, yaw: 0.02, baseY: 9.2, speedLimit: 80, roadName: 'Tsing Sha Hwy (Route 8)', lastTriggeredAt: -99 },
  { id: 'sc_wkc', lat: 22.3245, lon: 114.1575, yaw: 0.65, baseY: 7.6, speedLimit: 80, roadName: 'West Kowloon Corridor', lastTriggeredAt: -99 },
  { id: 'sc_pmr', lat: 22.3145, lon: 114.1785, yaw: 0.12, baseY: 0.055, speedLimit: 70, roadName: 'Princess Margaret Rd', lastTriggeredAt: -99 },
  { id: 'sc_nathan', lat: 22.3092, lon: 114.1711, yaw: 0.10, baseY: 0.055, speedLimit: 50, roadName: 'Nathan Rd', lastTriggeredAt: -99 },
];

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
      [22.3245, 114.1683], [22.3307, 114.1622], [22.3352, 114.1568], [22.3375, 114.1481],
      [22.3380, 114.1376], [22.3480, 114.1260],
    ]),
  },
  {
    id: 'tml',
    name: 'Tuen Ma Line',
    color: '#d97706',
    pts: polyLL([
      [22.3029, 114.1817], [22.2953, 114.1747], [22.3045, 114.1665],
      [22.3266, 114.1537], [22.3380, 114.1376],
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
      [22.3044, 114.1614], [22.3178, 114.1602], [22.3266, 114.1537], [22.3356, 114.1408],
      [22.3450, 114.1265],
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
  mkStation(22.3352, 114.1568, 'Cheung Sha Wan', '長沙灣', '#e63946'),
  mkStation(22.3368, 114.1760, 'Kowloon Tong', '九龍塘', '#38bdf8'),
  mkStation(22.3375, 114.1481, 'Lai Chi Kok', '荔枝角', '#e63946'),
  mkStation(22.3380, 114.1376, 'Mei Foo', '美孚', '#e63946'),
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
  mkDistrict(22.3358, 114.1548, 'CHEUNG SHA WAN', '長沙灣'),
  mkDistrict(22.3374, 114.1474, 'LAI CHI KOK', '荔枝角'),
  mkDistrict(22.3372, 114.1384, 'MEI FOO', '美孚'),
  mkDistrict(22.3395, 114.1292, 'TSING KWAI HWY', '青葵公路'),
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
  mkLandmark('starferry', 'Star Ferry Pier', 22.2934, 114.1684, 20),
  mkLandmark('clocktower', 'TST Clock Tower', 22.2935, 114.1694, 15),
  mkLandmark('cultural', 'HK Cultural Centre', 22.2937, 114.1705, 34),
  mkLandmark('spacemuseum', 'HK Space Museum', 22.2942, 114.1719, 25),
  mkLandmark('heritage1881', '1881 Heritage', 22.2953, 114.1696, 26),
  mkLandmark('peninsula', 'The Peninsula HK', 22.2955, 114.1711, 34),
  mkLandmark('k11musea', 'K11 MUSEA', 22.2948, 114.1745, 34),
  mkLandmark('victoriadockside', 'Victoria Dockside', 22.2952, 114.1753, 28),
  mkLandmark('signalhill', 'Signal Hill Tower', 22.2964, 114.1741, 22),
  mkLandmark('centenarygarden', 'Centenary Garden', 22.2996, 114.1779, 34),
  mkLandmark('sciencemuseum', 'HK Science Museum', 22.3010, 114.1775, 28),
  mkLandmark('harbourcity', 'Harbour City & Ocean Terminal', 22.2970, 114.1678, 38),
  mkLandmark('chinahkcity', 'China Hong Kong City', 22.2995, 114.1680, 34),
  mkLandmark('mosque', 'Kowloon Mosque', 22.2992, 114.1714, 24),
  mkLandmark('icc', 'ICC (484m)', 22.3025, 114.1608, 44),
  mkLandmark('mplus', 'M+ Museum', 22.3003, 114.1600, 42),
  mkLandmark('palacemuseum', 'HK Palace Museum', 22.3014, 114.1570, 32),
  // Yau Ma Tei / Jordan Hero Landmarks
  mkLandmark('tinhautemple', 'Yaumatei Tin Hau Temple', 22.3103, 114.1705, 32),
  mkLandmark('methodistchurch', 'Kowloon Methodist Church', 22.3077, 114.1728, 30),
  mkLandmark('ymtambulance', 'Yaumatei Ambulance Depot', 22.3135, 114.1713, 24),
  // Mong Kok & Prince Edward Hero Landmarks
  mkLandmark('langham', 'Langham Place', 22.3182, 114.1688, 32),
  mkLandmark('hsbcmk', 'HSBC Building Mong Kok', 22.3198, 114.1700, 26),
  mkLandmark('alliedplaza', 'Allied Plaza & Golden Plaza', 22.3238, 114.1691, 26),
  mkLandmark('royalplaza', 'Royal Plaza Hotel', 22.3241, 114.1729, 34),
  mkLandmark('mkstadium', 'Mong Kok Stadium', 22.3261, 114.1726, 62),
  mkLandmark('birdgarden', 'Yuen Po St Bird Garden', 22.3257, 114.1745, 34),
  mkLandmark('fahuipark', 'Fa Hui Park', 22.3276, 114.1718, 40),
  mkLandmark('coliseum', 'Hong Kong Coliseum', 22.3020, 114.1816, 40),
  mkLandmark('polyu', 'HK PolyU', 22.3042, 114.1795, 52),
  // Mei Foo · Lai Chi Kok · Cheung Sha Wan 3D Aerial Reference Landmarks
  mkLandmark('meifoo_roundabout', 'Mei Foo Roundabout', 22.3367, 114.1414, 42),
  mkLandmark('meifoo_terminus', 'Mei Foo Bus Terminus', 22.3368, 114.1400, 30),
  mkLandmark('meifoo_sunchuen_s', 'Mei Foo Sun Chuen South', 22.3355, 114.1386, 95),
  mkLandmark('meifoo_sunchuen_n', 'Mei Foo Sun Chuen North', 22.3388, 114.1388, 86),
  mkLandmark('manhattan_hill', 'Manhattan Hill', 22.3350, 114.1411, 28),
  mkLandmark('meifoo_govt', 'Mei Foo Govt Complex', 22.3375, 114.1419, 26),
  mkLandmark('kmb_hq', 'KMB Headquarters', 22.3356, 114.1418, 28),
  mkLandmark('kmb_depot', 'KMB Lai Chi Kok Depot', 22.3352, 114.1432, 38),
  mkLandmark('pccw_lck', 'PCCW Lai Chi Kok Centre', 22.3349, 114.1441, 26),
  mkLandmark('one_west_kln', 'One West Kowloon', 22.3342, 114.1438, 28),
  mkLandmark('lck_reception', 'Lai Chi Kok Reception Centre', 22.3377, 114.1436, 30),
  mkLandmark('hk_ind_centre', 'HK Industrial Centre', 22.3383, 114.1476, 30),
  mkLandmark('cheung_kong_factory', 'Cheung Kong Factory Bldg', 22.3367, 114.1486, 26),
  mkLandmark('hoi_lai', 'Hoi Lai Estate', 22.3333, 114.1466, 42),
  mkLandmark('liberte', 'Liberté / Aqua Marine Towers', 22.3333, 114.1480, 44),
  mkLandmark('grandion_plaza', 'Grandion Plaza', 22.3367, 114.1456, 24),
  mkLandmark('billion_plaza2', 'Billion Plaza 2', 22.3372, 114.1505, 24),
  mkLandmark('ssp_sports', 'Sham Shui Po Sports Ground', 22.3367, 114.1524, 68),
  mkLandmark('csw_sports_centre', 'CSW Sports Centre', 22.3382, 114.1538, 24),
  mkLandmark('un_chau_estate', 'Un Chau Estate', 22.3368, 114.1566, 48),
  mkLandmark('csw_estate', 'Cheung Sha Wan Estate', 22.3335, 114.1568, 40),
  mkLandmark('csw_gov_offices', 'CSW Govt Offices', 22.3315, 114.1604, 28),
  // Authentic Kowloon School Campuses
  mkLandmark('school_keifook', 'SKH Kei Fook Primary', 22.3358, 114.1541, 36),
  mkLandmark('school_csw_catholic', 'CSW Catholic Secondary', 22.3333, 114.1583, 36),
  mkLandmark('school_hingwah_n', 'Buddhist Tai Hung College', 22.3392, 114.1542, 36),
  mkLandmark('school_namcheong', 'Ying Wa College Nam Cheong', 22.32645, 114.15025, 38),
  mkLandmark('school_kingspark', 'Wah Yan College Kowloon', 22.30815, 114.17485, 38),
  mkLandmark('school_meifoo', 'PLK Tong Nai Kan College', 22.33955, 114.1409, 34),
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
  mkHeightZone(22.3090, 114.1700, 500, 22, 68, 'tonglau'),     // Jordan / Yau Ma Tei tong lau & composite
  mkHeightZone(22.3190, 114.1690, 450, 34, 118, 'highrise'),   // Mong Kok
  mkHeightZone(22.3245, 114.1690, 380, 28, 96, 'highrise'),    // Prince Edward
  mkHeightZone(22.3200, 114.1620, 400, 46, 142, 'highrise'),   // Tai Kok Tsui
  mkHeightZone(22.3305, 114.1620, 520, 18, 60, 'tonglau'),     // Sham Shui Po dense tong lau
  mkHeightZone(22.3360, 114.1560, 460, 24, 82, 'tonglau'),     // Cheung Sha Wan mixed tong lau / estates
  mkHeightZone(22.3375, 114.1480, 440, 45, 120, 'glass'),      // Lai Chi Kok industrial / commercial towers
  mkHeightZone(22.3374, 114.1384, 380, 56, 70, 'highrise'),    // Mei Foo Sun Chuen uniform 20-storey skyline
  mkHeightZone(22.3250, 114.1550, 420, 110, 205, 'glass'),     // Nam Cheong / Olympic
  mkHeightZone(22.3042, 114.1795, 180, 26, 54, 'brick'),       // PolyU red brick campus
];
