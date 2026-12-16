import type * as THREE from 'three';

export type CarType = 'gtr' | 'x3';
export type CameraMode = 'outside' | 'interior';
export type LightPreset = 'day' | 'sunset' | 'night';
export type DistrictSpot =
  | 'nathan'
  | 'harbour'
  | 'canton'
  | 'yaumatei'
  | 'mongkok'
  | 'princeedward'
  | 'ssp'
  | 'csw'
  | 'lck'
  | 'meifoo'
  | 'westkowloon'
  | 'highway';
export type SignalPhase = 'green' | 'amber' | 'red' | 'red_amber';
export type PedestrianSignalState = 'red_stand' | 'green_walk' | 'green_flash';
export type FilterArrowState = 'off' | 'left' | 'right';
export type SpeedLimitKmh = 50 | 70 | 80;
export type CurbRestriction = 'double_yellow' | 'single_yellow' | 'none';
export type RoadKind = 'highway' | 'major' | 'minor' | 'flyover' | 'roundabout';
export type FacadeStyleName =
  | 'glass'
  | 'goldglass'
  | 'tonglau'
  | 'peninsula'
  | 'podium'
  | 'clockbrick'
  | 'highrise'
  | 'industrial'
  | 'brick'
  | 'school';

export interface PaintOption {
  name: string;
  hex: number;
  css: string;
}

export interface CarSpec {
  name: string;
  mass: number;
  maxTorque: number;
  redline: number;
  idleRpm: number;
  gears: number[];
  finalDrive: number;
  wheelRadius: number;
  dragCoeff: number;
  brakeForce: number;
  steerMax: number;
  rollFactor: number;
  pitchFactor: number;
  camDist: number;
  camHeight: number;
  paints: PaintOption[];
}

export interface RoadDef {
  id: string;
  nameZh: string;
  nameEn: string;
  district: string;
  width: number;
  major: boolean;
  kind: RoadKind;
  /** Statutory Hong Kong Transport Department speed limit in km/h (50, 70, or 80) */
  speedLimit: SpeedLimitKmh;
  /** Raised concrete central median border & Hong Kong greenery planter between opposing directions */
  hasMedian?: boolean;
  /** Dedicated kerbside Hong Kong LHT BUS LANE / 巴士線 markings (e.g. Nathan Rd, KMB Depot approaches) */
  hasBusLane?: boolean;
  /** HK curb stopping restriction: 24-hour double yellow, restricted-hour single yellow, or expressway none */
  curbRestriction?: CurbRestriction;
  /** Hong Kong Strategic Route shield number (Route 1, 3, 5, 7, 8) */
  routeNumber?: '1' | '3' | '5' | '7' | '8';
  /** True for grade-separated flyovers / elevated viaducts supported on concrete pillars */
  elevated?: boolean;
  /** Optional per-point deck elevation in meters (matches pts length) for flyover ramps & viaducts */
  elevations?: number[];
  /** True for strictly one-way roads (e.g. clockwise roundabouts and slip ramps) */
  oneWay?: boolean;
  /** True for circular clockwise Hong Kong roundabouts */
  isRoundabout?: boolean;
  pts: [number, number][];
}

export interface RoundaboutDef {
  id: string;
  nameZh: string;
  nameEn: string;
  district: string;
  x: number;
  z: number;
  /** Centerline radius of circulating carriageway */
  radius: number;
  /** Total circulating roadway width */
  width: number;
  /** Radius of central planted island */
  islandRadius: number;
  speedLimit: SpeedLimitKmh;
  /** Always true in Hong Kong LHT */
  clockwise: true;
}

export interface GantrySignDef {
  lat: number;
  lon: number;
  yaw: number;
  spanW: number;
  /** Elevation of road deck below the gantry (0 for ground, >0 for elevated flyovers) */
  baseY?: number;
  line1Zh: string;
  line1En: string;
  line2Zh: string;
  line2En: string;
  /** HK TD regulation: 'blue' = Kowloon urban district routes; 'green' = strategic expressways */
  signType: 'blue' | 'green';
  routeNumber?: '1' | '3' | '5' | '7' | '8';
  speedLimit: SpeedLimitKmh;
  prohibition?: 'no_right' | 'no_left' | 'no_uturn';
}

export interface RoadsideSignDef {
  lat: number;
  lon: number;
  yaw: number;
  baseY?: number;
  kind: 'speed_50' | 'speed_70' | 'speed_80' | 'no_right' | 'no_left' | 'no_uturn';
}

export interface ChevronSplitterDef {
  lat: number;
  lon: number;
  yaw: number;
  baseY?: number;
  /** 'yellow_black' for curved flyover splitters or 'red_white' for high-speed gore points */
  style: 'yellow_black' | 'red_white';
}

export interface SlowMarkingDef {
  lat: number;
  lon: number;
  yaw: number;
  baseY?: number;
  color: 'white' | 'yellow';
}

export interface BelishaCrossingDef {
  lat: number;
  lon: number;
  yaw: number;
  roadWidth: number;
}

export interface TransitPropDef {
  kind: 'kmb_stop' | 'minibus_green' | 'minibus_red' | 'taxi_stand' | 'mtr_exit';
  lat: number;
  lon: number;
  yaw: number;
  labelZh: string;
  labelEn: string;
  exitCode?: string;
}

export interface FootbridgeDef {
  lat: number;
  lon: number;
  yaw: number;
  span: number;
  width: number;
  label: string;
  cableStayed?: boolean;
  hasLift?: boolean;
  baseY?: number;
}

export interface SchoolCampusDef {
  id: string;
  nameZh: string;
  nameEn: string;
  lat: number;
  lon: number;
  yaw: number;
  /** Total campus footprint width (m) */
  width: number;
  /** Total campus footprint depth (m) */
  depth: number;
  /** Main classroom block height (m) */
  height: number;
  courtTheme: 'blue_red' | 'green_red';
  accentHex: number;
  hasCurvedHall?: boolean;
  hasRooftopCourt?: boolean;
}

export interface RoadStencilDef {
  kind: 'speed_50' | 'speed_70' | 'speed_80' | 'chevron_white' | 'chevron_yellow';
  lat: number;
  lon: number;
  yaw: number;
  baseY?: number;
  width?: number;
  length?: number;
}

export interface SpeedCameraDef {
  id: string;
  lat: number;
  lon: number;
  yaw: number;
  baseY: number;
  speedLimit: SpeedLimitKmh;
  roadName: string;
  lastTriggeredAt: number;
}

export interface IntersectionRoadRef {
  roadId: string;
  dx: number;
  dz: number;
  width: number;
  major: boolean;
  speedLimit: SpeedLimitKmh;
}

/** A verified real outgoing carriageway leg departing from an intersection center */
export interface IntersectionLeg {
  /** Outward unit direction vector away from intersection center */
  dx: number;
  dz: number;
  width: number;
  hasMedian: boolean;
  hasBusLane: boolean;
  major: boolean;
  roadId: string;
  axis: 'A' | 'B';
  /** Safe setback distance from intersection center to clear crossing carriageways (accounting for skew) */
  clearDist: number;
}

export interface IntersectionDef {
  id: number;
  x: number;
  z: number;
  w: number;
  name: string;
  /** Primary signal axis A unit vector */
  ax: number;
  az: number;
  /** Secondary (crossing) signal axis B unit vector */
  bx: number;
  bz: number;
  /** Width of road along axis A and axis B */
  wA: number;
  wB: number;
  signalized: boolean;
  /** Multi-lane Kowloon junctions include protected left/right green filter arrows */
  hasFilterArrow: boolean;
  roads: IntersectionRoadRef[];
  /** Verified outgoing ground road legs (prevents phantom crosswalks/signals/refuges on T-junctions & skews) */
  legs: IntersectionLeg[];
}

export interface ColliderBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface OBBCollider {
  x: number;
  z: number;
  hw: number;
  hd: number;
  cos: number;
  sin: number;
  /** Optional height ceiling so ground-level obstacles do not collide with elevated flyover cars */
  maxY?: number;
}

export interface CircleCollider {
  x: number;
  z: number;
  r: number;
  /** Optional height ceiling so ground pillars/poles do not collide with elevated flyover cars */
  maxY?: number;
}

export type BuildingArchetype =
  | 'podium_tower'
  | 'stepped_tower'
  | 'tonglau_arcade'
  | 'industrial_block'
  | 'cruciform';

export interface BuildingFootprint {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  yaw: number;
  style: FacadeStyleName;
  tint: number;
  hasPodium?: boolean;
  archetype?: BuildingArchetype;
  isLandmark?: boolean;
  district?: string;
}

export interface TrafficSignalLensSlot {
  axis: 'A' | 'B';
  redIdx: number;
  amberIdx: number;
  greenIdx: number;
  haloIdx: number;
  filterIdx: number; // -1 if no filter arrow on this approach
  pedRedIdx: number;
  pedGreenIdx: number;
}

export interface TrafficLightController {
  id: number;
  name: string;
  x: number;
  z: number;
  hw: number;
  hd: number;
  /** Unit vector for signal group A */
  ax: number;
  az: number;
  /** Unit vector for signal group B */
  bx: number;
  bz: number;
  phaseOffset: number;
  hasFilterArrow: boolean;
  aState: SignalPhase;
  bState: SignalPhase;
  aFilter: FilterArrowState;
  bFilter: FilterArrowState;
  aPed: PedestrianSignalState;
  bPed: PedestrianSignalState;
  lensSlots: TrafficSignalLensSlot[];
  lastViolatedAt: number;
}

export type AIVehicleType = 'taxi' | 'bus' | 'sedan' | 'minibus_green' | 'minibus_red';

export interface AICarAgent {
  type: AIVehicleType;
  mesh: THREE.Group;
  brakeLights: THREE.MeshStandardMaterial[];
  roadId: string;
  pts: [number, number][];
  elevations?: number[];
  cum: number[];
  totalLen: number;
  s: number;
  lane: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  maxSpeed: number;
  speedLimit: SpeedLimitKmh;
  isOneWay: boolean;
  isRoundabout: boolean;
  braking: boolean;
}

export interface SimState {
  carType: CarType;
  paintIdx: number;
  camMode: CameraMode;
  lightPreset: LightPreset;
  x: number;
  y: number;
  z: number;
  yaw: number;
  camYaw: number;
  vx: number;
  vz: number;
  yawRate: number;
  steerAngle: number;
  wheelSpin: number;
  rpm: number;
  gear: number;
  autoGear: boolean;
  shiftCooldown: number;
  standstillTime: number;
  pitch: number;
  roll: number;
  longAccel: number;
  latAccel: number;
  slipRatio: number;
  boostBar: number;
  absActive: boolean;
  braking: boolean;
  reversing: boolean;
  headlights: boolean;
  signalLeft: boolean;
  signalRight: boolean;
  speedLimit: SpeedLimitKmh;
  overspeeding: boolean;
  onFlyover: boolean;
  finesHKD: number;
  violationCount: number;
  orbitYaw: number;
  orbitPitch: number;
  isDragging: boolean;
  lookBack: boolean;
  audioEnabled: boolean;
  simTime: number;
  flashAlpha: number;
}

export interface InputState {
  keys: Record<string, boolean>;
  touch: { left: boolean; right: boolean; gas: boolean; brake: boolean };
}
