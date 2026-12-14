import type * as THREE from 'three';

export type CarType = 'gtr' | 'x3';
export type CameraMode = 'outside' | 'interior';
export type LightPreset = 'day' | 'sunset' | 'night';
export type DistrictSpot =
  | 'nathan'
  | 'harbour'
  | 'canton'
  | 'mongkok'
  | 'ssp'
  | 'westkowloon';
export type SignalPhase = 'green' | 'amber' | 'red' | 'red_amber';
export type RoadKind = 'highway' | 'major' | 'minor';
export type FacadeStyleName =
  | 'glass'
  | 'goldglass'
  | 'tonglau'
  | 'peninsula'
  | 'podium'
  | 'clockbrick'
  | 'highrise'
  | 'brick';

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
  pts: [number, number][];
}

export interface IntersectionRoadRef {
  roadId: string;
  dx: number;
  dz: number;
  width: number;
  major: boolean;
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
  roads: IntersectionRoadRef[];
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
}

export interface CircleCollider {
  x: number;
  z: number;
  r: number;
}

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
  isLandmark?: boolean;
}

export interface TrafficSignalLensSlot {
  axis: 'A' | 'B';
  redIdx: number;
  amberIdx: number;
  greenIdx: number;
  haloIdx: number;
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
  aState: SignalPhase;
  bState: SignalPhase;
  lensSlots: TrafficSignalLensSlot[];
  lastViolatedAt: number;
}

export interface AICarAgent {
  type: 'taxi' | 'bus' | 'sedan';
  mesh: THREE.Group;
  brakeLights: THREE.MeshStandardMaterial[];
  roadId: string;
  pts: [number, number][];
  cum: number[];
  totalLen: number;
  s: number;
  lane: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  maxSpeed: number;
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
