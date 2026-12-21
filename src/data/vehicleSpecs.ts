export type DrivetrainType = 'AWD' | 'RWD' | 'FWD' | 'EV_AWD';

export interface VehicleAudioProfile {
  engineType: 'v6_tt' | 'ev_whine' | 'lpg_i4' | 'diesel_i6' | 'diesel_v6' | 'v6_na';
  baseFreqHz: number;
  freqSpanHz: number;
  subRatio: number;
  harmRatio: number;
  harmGain: number;
  filterBaseHz: number;
  filterSpanHz: number;
  turboGain: number;
  windGain: number;
}

export interface VehicleSpec {
  id: string;
  name: string;
  shortName: string;
  labelZh: string;
  category: string;
  ready: boolean;
  milestone: 1 | 2;
  glbUrl: string;
  lodUrl?: string;
  forwardAxis: '+Z';
  drivetrain: DrivetrainType;
  /** Torque distribution [FL, FR, RL, RR] summing to 1.0 */
  torqueSplit: [number, number, number, number];
  /** Curb mass (kg) */
  massKg: number;
  /** Peak power (hp) for HUD/manifest display */
  powerHp: number;
  /** Peak torque (Nm) */
  maxTorqueNm: number;
  /** Optional top-speed electronic governor (km/h), e.g., ~82 km/h for HK buses */
  maxSpeedKmh?: number;
  /** Optional gentle EV regenerative braking force (N) when lifting throttle */
  regenBrakeForceN?: number;
  /** Wheel outer radius (m) */
  wheelRadius: number;
  /** Slight visual grounding offset (m) so tires sit flush on asphalt */
  groundLift: number;
  /** Suspension rest travel (m) */
  suspRest: number;
  /** Spring stiffness (N/m) */
  springK: number;
  /** Compression damping (Ns/m) */
  damperBump: number;
  /** Rebound damping (Ns/m) */
  damperRebound: number;
  /** Anti-roll bar stiffness (N/m) */
  arbK: number;
  /** Chassis box half-extents [hx, hy, hz] (m) */
  chassisHalfExtents: [number, number, number];
  /** Chassis collider local Y offset (m) */
  chassisCenterY: number;
  /** Forward gear ratios */
  gears: number[];
  /** Auto upshift speeds (km/h), length = gears.length - 1 */
  upshiftKmh: number[];
  /** Auto downshift speeds (km/h), length = gears.length - 1 */
  downshiftKmh: number[];
  reverseRatio: number;
  finalDrive: number;
  idleRpm: number;
  redlineRpm: number;
  upshiftRpm: number;
  brakeForceN: number;
  /** Aerodynamic drag factor (0.5 * rho * Cd * A) */
  dragCoeff: number;
  /** Aerodynamic downforce factor */
  downforceCoeff: number;
  /** Max front steer angle at standstill (rad) */
  steerMaxRad: number;
  /** Base tire grip coefficient mu */
  tireMu: number;
  isElectric: boolean;
  hasTurbo: boolean;
  maxBoostBar: number;
  hasPatrolBar: boolean;
  audio: VehicleAudioProfile;
}

export const VEHICLE_SPECS: VehicleSpec[] = [
  {
    id: 'gtr_patrol',
    name: '2013 Nissan GT-R R35 Patrol',
    shortName: 'GT-R R35 Patrol',
    labelZh: '日產 GT-R R35 警車',
    category: 'Sports Patrol',
    ready: true,
    milestone: 1,
    glbUrl: './assets/vehicles/hero_gtr_patrol.glb',
    forwardAxis: '+Z',
    drivetrain: 'AWD',
    torqueSplit: [0.15, 0.15, 0.35, 0.35],
    massKg: 1750,
    powerHp: 545,
    maxTorqueNm: 628,
    maxSpeedKmh: 315,
    wheelRadius: 0.355,
    groundLift: 0.05,
    suspRest: 0.34,
    springK: 42000,
    damperBump: 3600,
    damperRebound: 4800,
    arbK: 12500,
    chassisHalfExtents: [0.92, 0.42, 2.22],
    chassisCenterY: 0.52,
    gears: [4.056, 2.301, 1.595, 1.248, 1.001, 0.796],
    upshiftKmh: [52, 90, 130, 146, 205],
    downshiftKmh: [32, 60, 94, 118, 162],
    reverseRatio: 3.55,
    finalDrive: 3.70,
    idleRpm: 850,
    redlineRpm: 7000,
    upshiftRpm: 6000,
    brakeForceN: 22000,
    dragCoeff: 0.42,
    downforceCoeff: 0.65,
    steerMaxRad: 0.52,
    tireMu: 1.24,
    isElectric: false,
    hasTurbo: true,
    maxBoostBar: 1.4,
    hasPatrolBar: true,
    audio: {
      engineType: 'v6_tt',
      baseFreqHz: 38,
      freqSpanHz: 190,
      subRatio: 0.5,
      harmRatio: 1.5,
      harmGain: 0.16,
      filterBaseHz: 290,
      filterSpanHz: 1450,
      turboGain: 0.068,
      windGain: 0.055,
    },
  },
  {
    id: 'tesla_model3',
    name: 'Tesla Model 3 Long Range',
    shortName: 'Tesla Model 3',
    labelZh: 'Tesla Model 3 電動車',
    category: 'Electric Sedan',
    ready: true,
    milestone: 2,
    glbUrl: './assets/vehicles/tesla_model3.glb',
    lodUrl: './assets/vehicles/lod/tesla_model3_lod.glb',
    forwardAxis: '+Z',
    drivetrain: 'EV_AWD',
    torqueSplit: [0.18, 0.18, 0.32, 0.32],
    massKg: 1844,
    powerHp: 449,
    maxTorqueNm: 510,
    maxSpeedKmh: 233,
    regenBrakeForceN: 2400,
    wheelRadius: 0.34,
    groundLift: 0.04,
    suspRest: 0.32,
    springK: 39000,
    damperBump: 3500,
    damperRebound: 4600,
    arbK: 12000,
    chassisHalfExtents: [0.91, 0.44, 2.34],
    chassisCenterY: 0.50,
    gears: [1.0],
    upshiftKmh: [],
    downshiftKmh: [],
    reverseRatio: 1.0,
    finalDrive: 9.0,
    idleRpm: 0,
    redlineRpm: 16000,
    upshiftRpm: 16000,
    brakeForceN: 21000,
    dragCoeff: 0.30,
    downforceCoeff: 0.25,
    steerMaxRad: 0.54,
    tireMu: 1.14,
    isElectric: true,
    hasTurbo: false,
    maxBoostBar: 0.0,
    hasPatrolBar: false,
    audio: {
      engineType: 'ev_whine',
      baseFreqHz: 115,
      freqSpanHz: 540,
      subRatio: 0.5,
      harmRatio: 2.0,
      harmGain: 0.075,
      filterBaseHz: 620,
      filterSpanHz: 1900,
      turboGain: 0.0,
      windGain: 0.068,
    },
  },
  {
    id: 'hk_taxi',
    name: 'HK Urban Red Taxi (Comfort)',
    shortName: 'HK Red Taxi',
    labelZh: '市區的士',
    category: 'HK Taxi',
    ready: true,
    milestone: 2,
    glbUrl: './assets/vehicles/hk_taxi.glb',
    lodUrl: './assets/vehicles/lod/hk_taxi_lod.glb',
    forwardAxis: '+Z',
    drivetrain: 'RWD',
    torqueSplit: [0.0, 0.0, 0.5, 0.5],
    massKg: 1410,
    powerHp: 114,
    maxTorqueNm: 189,
    maxSpeedKmh: 138,
    wheelRadius: 0.315,
    groundLift: 0.04,
    suspRest: 0.35,
    springK: 27500,
    damperBump: 3200,
    damperRebound: 4300,
    arbK: 6800,
    chassisHalfExtents: [0.84, 0.48, 2.28],
    chassisCenterY: 0.64,
    gears: [2.804, 1.531, 1.000, 0.705],
    upshiftKmh: [38, 68, 102],
    downshiftKmh: [24, 48, 76],
    reverseRatio: 2.39,
    finalDrive: 4.10,
    idleRpm: 750,
    redlineRpm: 5400,
    upshiftRpm: 4600,
    brakeForceN: 15000,
    dragCoeff: 0.50,
    downforceCoeff: 0.04,
    steerMaxRad: 0.58,
    tireMu: 0.96,
    isElectric: false,
    hasTurbo: false,
    maxBoostBar: 0.0,
    hasPatrolBar: false,
    audio: {
      engineType: 'lpg_i4',
      baseFreqHz: 32,
      freqSpanHz: 135,
      subRatio: 0.5,
      harmRatio: 2.0,
      harmGain: 0.12,
      filterBaseHz: 220,
      filterSpanHz: 980,
      turboGain: 0.0,
      windGain: 0.048,
    },
  },
  {
    id: 'hk_bus',
    name: 'HK Double-Decker (Enviro500)',
    shortName: 'HK Bus (E500)',
    labelZh: '九巴雙層巴士',
    category: 'Double-Decker Bus',
    ready: true,
    milestone: 2,
    glbUrl: './assets/vehicles/hk_bus.glb',
    lodUrl: './assets/vehicles/lod/hk_bus_lod.glb',
    forwardAxis: '+Z',
    drivetrain: 'RWD',
    torqueSplit: [0.0, 0.0, 0.5, 0.5],
    massKg: 15800,
    powerHp: 340,
    maxTorqueNm: 1600,
    maxSpeedKmh: 82,
    wheelRadius: 0.51,
    groundLift: 0.05,
    suspRest: 0.44,
    springK: 175000,
    damperBump: 28000,
    damperRebound: 36000,
    arbK: 48000,
    chassisHalfExtents: [1.26, 1.95, 5.95],
    chassisCenterY: 2.35,
    gears: [3.36, 1.91, 1.42, 1.00, 0.72, 0.62],
    upshiftKmh: [18, 32, 46, 62, 74],
    downshiftKmh: [10, 22, 34, 48, 58],
    reverseRatio: 4.10,
    finalDrive: 5.13,
    idleRpm: 600,
    redlineRpm: 2400,
    upshiftRpm: 1950,
    brakeForceN: 98000,
    dragCoeff: 3.10,
    downforceCoeff: 0.1,
    steerMaxRad: 0.55,
    tireMu: 0.88,
    isElectric: false,
    hasTurbo: true,
    maxBoostBar: 1.8,
    hasPatrolBar: false,
    audio: {
      engineType: 'diesel_i6',
      baseFreqHz: 24,
      freqSpanHz: 78,
      subRatio: 0.5,
      harmRatio: 1.5,
      harmGain: 0.18,
      filterBaseHz: 160,
      filterSpanHz: 540,
      turboGain: 0.05,
      windGain: 0.04,
    },
  },
  {
    id: 'hk_bus_2',
    name: 'HK Double-Decker 2 (Volvo B8L)',
    shortName: 'HK Bus 2 (B8L)',
    labelZh: '雙層巴士 (B8L)',
    category: 'Double-Decker Bus',
    ready: true,
    milestone: 2,
    glbUrl: './assets/vehicles/hk_bus_2.glb',
    lodUrl: './assets/vehicles/lod/hk_bus_2_lod.glb',
    forwardAxis: '+Z',
    drivetrain: 'RWD',
    torqueSplit: [0.0, 0.0, 0.5, 0.5],
    massKg: 15500,
    powerHp: 350,
    maxTorqueNm: 1400,
    maxSpeedKmh: 82,
    wheelRadius: 0.51,
    groundLift: 0.05,
    suspRest: 0.44,
    springK: 170000,
    damperBump: 27000,
    damperRebound: 35000,
    arbK: 46000,
    chassisHalfExtents: [1.26, 1.95, 5.95],
    chassisCenterY: 2.35,
    gears: [3.36, 1.91, 1.42, 1.00, 0.72, 0.62],
    upshiftKmh: [18, 33, 47, 63, 74],
    downshiftKmh: [10, 22, 34, 48, 58],
    reverseRatio: 4.10,
    finalDrive: 4.88,
    idleRpm: 600,
    redlineRpm: 2500,
    upshiftRpm: 2000,
    brakeForceN: 98000,
    dragCoeff: 3.05,
    downforceCoeff: 0.1,
    steerMaxRad: 0.55,
    tireMu: 0.89,
    isElectric: false,
    hasTurbo: true,
    maxBoostBar: 1.7,
    hasPatrolBar: false,
    audio: {
      engineType: 'diesel_i6',
      baseFreqHz: 26,
      freqSpanHz: 84,
      subRatio: 0.5,
      harmRatio: 1.5,
      harmGain: 0.17,
      filterBaseHz: 170,
      filterSpanHz: 560,
      turboGain: 0.048,
      windGain: 0.04,
    },
  },
  {
    id: 'toyota_fortuner',
    name: 'Toyota Fortuner 2.8 GD-6',
    shortName: 'Toyota Fortuner',
    labelZh: '豐田 Fortuner SUV',
    category: 'SUV / 4x4',
    ready: true,
    milestone: 2,
    glbUrl: './assets/vehicles/toyota_fortuner.glb',
    lodUrl: './assets/vehicles/lod/toyota_fortuner_lod.glb',
    forwardAxis: '+Z',
    drivetrain: 'AWD',
    torqueSplit: [0.20, 0.20, 0.30, 0.30],
    massKg: 2135,
    powerHp: 201,
    maxTorqueNm: 500,
    maxSpeedKmh: 185,
    wheelRadius: 0.385,
    groundLift: 0.05,
    suspRest: 0.42,
    springK: 34000,
    damperBump: 3400,
    damperRebound: 4500,
    arbK: 7600,
    chassisHalfExtents: [0.92, 0.62, 2.38],
    chassisCenterY: 0.86,
    gears: [3.600, 2.090, 1.488, 1.000, 0.687, 0.580],
    upshiftKmh: [32, 58, 86, 118, 150],
    downshiftKmh: [18, 38, 60, 88, 118],
    reverseRatio: 3.732,
    finalDrive: 3.909,
    idleRpm: 720,
    redlineRpm: 4400,
    upshiftRpm: 3800,
    brakeForceN: 21000,
    dragCoeff: 0.72,
    downforceCoeff: 0.08,
    steerMaxRad: 0.54,
    tireMu: 1.02,
    isElectric: false,
    hasTurbo: true,
    maxBoostBar: 1.3,
    hasPatrolBar: false,
    audio: {
      engineType: 'diesel_v6',
      baseFreqHz: 29,
      freqSpanHz: 112,
      subRatio: 0.5,
      harmRatio: 1.5,
      harmGain: 0.16,
      filterBaseHz: 200,
      filterSpanHz: 760,
      turboGain: 0.042,
      windGain: 0.052,
    },
  },
  {
    id: 'toyota_alphard',
    name: 'Toyota Alphard 3.5 V6',
    shortName: 'Toyota Alphard',
    labelZh: '豐田 Alphard 七人車',
    category: 'Executive MPV',
    ready: true,
    milestone: 2,
    glbUrl: './assets/vehicles/toyota_alphard.glb',
    lodUrl: './assets/vehicles/lod/toyota_alphard_lod.glb',
    forwardAxis: '+Z',
    drivetrain: 'AWD',
    torqueSplit: [0.30, 0.30, 0.20, 0.20],
    massKg: 2140,
    powerHp: 296,
    maxTorqueNm: 361,
    maxSpeedKmh: 195,
    wheelRadius: 0.355,
    groundLift: 0.04,
    suspRest: 0.38,
    springK: 30500,
    damperBump: 2800,
    damperRebound: 3900,
    arbK: 6800,
    chassisHalfExtents: [0.92, 0.66, 2.46],
    chassisCenterY: 0.88,
    gears: [5.518, 3.184, 2.050, 1.492, 1.235, 1.000, 0.801, 0.673],
    upshiftKmh: [28, 48, 72, 92, 114, 138, 168],
    downshiftKmh: [16, 32, 50, 68, 86, 108, 132],
    reverseRatio: 4.221,
    finalDrive: 3.003,
    idleRpm: 680,
    redlineRpm: 6600,
    upshiftRpm: 5600,
    brakeForceN: 20500,
    dragCoeff: 0.68,
    downforceCoeff: 0.08,
    steerMaxRad: 0.55,
    tireMu: 1.04,
    isElectric: false,
    hasTurbo: false,
    maxBoostBar: 0.0,
    hasPatrolBar: false,
    audio: {
      engineType: 'v6_na',
      baseFreqHz: 34,
      freqSpanHz: 158,
      subRatio: 0.5,
      harmRatio: 2.0,
      harmGain: 0.11,
      filterBaseHz: 240,
      filterSpanHz: 1120,
      turboGain: 0.0,
      windGain: 0.052,
    },
  },
];

export const VEHICLE_SPECS_BY_ID: Record<string, VehicleSpec> = Object.fromEntries(
  VEHICLE_SPECS.map((s) => [s.id, s]),
);

export const DEFAULT_VEHICLE_SPEC: VehicleSpec = VEHICLE_SPECS[0];
