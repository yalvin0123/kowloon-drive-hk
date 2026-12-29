import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { RapierWorld } from '../physics/RapierWorld';
import type { JunctionData, RoadNetworkData, RoadSegmentData } from '../physics/SpatialRoadTracker';
import type { VehicleManifestEntry } from '../graphics/HeroVehicleLoader';

export type HkSignalPhase = 'green' | 'amber' | 'red' | 'red_amber';

export function hashChunkId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = ((h << 5) - h + id.charCodeAt(i)) | 0;
  }
  return Math.abs(h % 24);
}

/**
 * Shared HK 4-phase signal cycle matching ChunkStreamer.ts 1:1:
 *   0..11.0s  -> green
 *   11.0..13.5s -> amber
 *   13.5..22.0s -> red
 *   22.0..24.0s -> red_amber
 */
export function getHkSignalPhase(chunkId: string, simTime: number): HkSignalPhase {
  const ph = (simTime + hashChunkId(chunkId)) % 24.0;
  if (ph < 11.0) return 'green';
  if (ph < 13.5) return 'amber';
  if (ph < 22.0) return 'red';
  return 'red_amber';
}

export interface TrafficStats {
  activeAgents: number;
  targetAgents: number;
  loadedArchetypes: string[];
  drawCalls: number;
  stoppedAtRed: number;
  laneChangesCompleted: number;
  brakingCount: number;
  spawnViolations: number;
  archetypeCounts: Record<string, number>;
  sampleSpeedsKmh: number[];
}

interface ArchetypeConfig {
  id: string;
  lodUrl: string;
  weight: number;
  isBus: boolean;
  halfW: number;
  halfL: number;
  halfH: number;
  cruiseMinMs: number;
  cruiseMaxMs: number;
  maxDecel: number;
  maxAccel: number;
}

const DEFAULT_ARCHETYPES: ArchetypeConfig[] = [
  { id: 'hk_taxi',         lodUrl: './assets/vehicles/lod/hk_taxi_lod.glb',         weight: 0.28, isBus: false, halfW: 0.85, halfL: 2.30, halfH: 0.76, cruiseMinMs: 9.5, cruiseMaxMs: 14.5, maxDecel: 6.5, maxAccel: 2.8 },
  { id: 'tesla_model3',    lodUrl: './assets/vehicles/lod/tesla_model3_lod.glb',    weight: 0.20, isBus: false, halfW: 0.92, halfL: 2.36, halfH: 0.72, cruiseMinMs: 11.0, cruiseMaxMs: 16.5, maxDecel: 7.0, maxAccel: 3.6 },
  { id: 'toyota_alphard',  lodUrl: './assets/vehicles/lod/toyota_alphard_lod.glb',  weight: 0.16, isBus: false, halfW: 0.92, halfL: 2.47, halfH: 0.95, cruiseMinMs: 10.0, cruiseMaxMs: 14.5, maxDecel: 6.2, maxAccel: 2.7 },
  { id: 'toyota_fortuner', lodUrl: './assets/vehicles/lod/toyota_fortuner_lod.glb', weight: 0.14, isBus: false, halfW: 0.93, halfL: 2.40, halfH: 0.92, cruiseMinMs: 10.0, cruiseMaxMs: 14.0, maxDecel: 6.0, maxAccel: 2.5 },
  { id: 'hk_bus',          lodUrl: './assets/vehicles/lod/hk_bus_lod.glb',          weight: 0.12, isBus: true,  halfW: 1.28, halfL: 6.00, halfH: 2.20, cruiseMinMs: 7.2, cruiseMaxMs: 11.0, maxDecel: 4.5, maxAccel: 1.6 },
  { id: 'hk_bus_2',        lodUrl: './assets/vehicles/lod/hk_bus_2_lod.glb',        weight: 0.10, isBus: true,  halfW: 1.28, halfL: 6.00, halfH: 2.21, cruiseMinMs: 7.2, cruiseMaxMs: 11.0, maxDecel: 4.5, maxAccel: 1.6 },
];

interface InstancedPart {
  mesh: THREE.InstancedMesh;
  archIdx: number;
  kind: 'body' | 'head' | 'tail';
  material: THREE.MeshStandardMaterial | null;
}

interface Agent {
  archIdx: number;
  seg: RoadSegmentData;
  cumLen: number[];
  totalLen: number;
  s: number;
  dir: 1 | -1;
  laneIdx: number;         // 0 = leftmost slow lane (LHT)
  targetLaneIdx: number;
  laneOffsetM: number;     // smooth interpolated lateral offset from road centerline (positive = LEFT)
  laneChangeTimer: number; // >0 while actively changing lanes (~2.5s)
  speed: number;
  cruiseSpeed: number;
  braking: boolean;
  stoppedAtRed: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

const MAX_PER_ARCH = 20;
const MIN_GAP_M = 4.2;
const LANE_CHANGE_GAP_M = 18.0;
const LANE_CHANGE_DURATION_S = 2.5;
const NO_SPAWN_FWD_DIST_M = 200.0;
const SPAWN_AHEAD_MIN_M = 220.0;
const SPAWN_AHEAD_MAX_M = 450.0;
const DESPAWN_DIST_M = 520.0;

/**
 * Milestone 2 Instanced LHT AI Traffic System:
 * - Loads all 6 real Draco traffic LODs (<= 18 draw calls total, zero castShadow, zero transmission)
 * - Strict HK LHT lane logic (buses bias to slow left lane 0)
 * - IDM safe following distance behind both AI leaders AND player car
 * - Opportunistic lane changes (>= 18m gap) over ~2.5s on >= 2-lane roads
 * - Stops cleanly at signalized HK junctions synced via shared getHkSignalPhase()
 */
export class TrafficAI {
  public readonly group = new THREE.Group();
  private archetypes: ArchetypeConfig[] = [];
  private parts: InstancedPart[] = [];
  private agents: Agent[] = [];
  private driveableSegs: { seg: RoadSegmentData; cum: number[]; total: number; sigStops: number[] }[] = [];
  private segEntryById = new Map<number, { seg: RoadSegmentData; cum: number[]; total: number; sigStops: number[] }>();
  private targetCount = 36;
  private dummy = new THREE.Object3D();
  private kinBodies: RAPIER.RigidBody[] = [];
  private lastNightState: boolean | null = null;
  private laneChangesCompleted = 0;
  private spawnViolations = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMat = new THREE.Matrix4();
  private readonly tmpSphere = new THREE.Sphere();

  constructor(private net: RoadNetworkData, private rapier?: RapierWorld) {
    this.group.name = 'TrafficAI_System';
    this.dummy.rotation.order = 'YXZ';

    // Spatial index of signalized junctions for fast stop-line precomputation
    const sigJunctions: JunctionData[] = net.junctions.filter((j) => j.signalized);
    const jCell = 160;
    const jGrid = new Map<string, JunctionData[]>();
    for (const j of sigJunctions) {
      const k = `${Math.floor(j.x / jCell)}_${Math.floor(j.z / jCell)}`;
      let arr = jGrid.get(k);
      if (!arr) { arr = []; jGrid.set(k, arr); }
      arr.push(j);
    }

    for (const seg of net.segments) {
      if (seg.pts.length < 2 || seg.kind === 'service' || seg.kind === 'local') continue;
      const cum = [0];
      let acc = 0;
      for (let i = 1; i < seg.pts.length; i++) {
        const a = seg.pts[i - 1], b = seg.pts[i];
        acc += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        cum.push(acc);
      }
      if (acc < 45) continue;

      // Collect arc-lengths where this road approaches a signalized ground junction
      const sigStops: number[] = [];
      if (seg.layer <= 1 && !seg.tunnel && !seg.bridge) {
        const seen = new Set<number>();
        for (let i = 0; i < seg.pts.length; i++) {
          const p = seg.pts[i];
          const cx = Math.floor(p[0] / jCell);
          const cz = Math.floor(p[2] / jCell);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
              const list = jGrid.get(`${cx + dx}_${cz + dz}`);
              if (!list) continue;
              for (const j of list) {
                if (seen.has(j.id)) continue;
                if (Math.abs(j.y - p[1]) > 3.5) continue;
                if (Math.hypot(j.x - p[0], j.z - p[2]) <= j.radius + 14) {
                  seen.add(j.id);
                  sigStops.push(cum[i]);
                }
              }
            }
          }
        }
      }

      const segRec = { seg, cum, total: acc, sigStops };
      this.driveableSegs.push(segRec);
      this.segEntryById.set(seg.id, segRec);
    }
  }

  public async init(manifestVehicles?: VehicleManifestEntry[]): Promise<void> {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    loader.setDRACOLoader(draco);

    // Resolve LOD URLs from manifest if present, keeping safe defaults
    const cfgs = DEFAULT_ARCHETYPES.map((base) => {
      const man = manifestVehicles?.find((v) => v.id === base.id);
      if (man?.lodUrl) {
        return {
          ...base,
          lodUrl: man.lodUrl,
          halfW: (man.dimensionsM?.width ?? base.halfW * 2) * 0.5,
          halfL: (man.dimensionsM?.length ?? base.halfL * 2) * 0.5,
          halfH: (man.dimensionsM?.height ?? base.halfH * 2) * 0.5,
        };
      }
      return base;
    });

    const loadedList: ArchetypeConfig[] = [];

    for (const cfg of cfgs) {
      try {
        const gltf = await loader.loadAsync(cfg.lodUrl);
        gltf.scene.updateMatrixWorld(true);

        const archIdx = loadedList.length;
        const addedPrims: { geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial; kind: InstancedPart['kind'] }[] = [];

        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          const nm = (mesh.name || '').toLowerCase();
          const m = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
          if (!m) return;

          // Strip any stray transmission from LOD materials!
          if (m instanceof THREE.MeshPhysicalMaterial && m.transmission > 0) {
            m.transmission = 0;
            m.needsUpdate = true;
          }

          const g = mesh.geometry.clone();
          g.applyMatrix4(mesh.matrixWorld);
          // Rotate glTF +Z forward ONCE at load time -> -Z local forward matching world yaw math!
          g.rotateY(Math.PI);

          const mat = m.clone();
          const mn = (mat.name || '').toLowerCase();
          let kind: InstancedPart['kind'] = 'body';
          if (nm.includes('headlight') || mn.includes('headlight')) {
            kind = 'head';
            mat.emissive.setHex(0xfff4d6);
            mat.emissiveIntensity = 0.25;
          } else if (nm.includes('taillight') || mn.includes('taillight')) {
            kind = 'tail';
            mat.emissive.setHex(0xff1418);
            mat.emissiveIntensity = 0.3;
          } else {
            mat.roughness = Math.max(0.32, mat.roughness);
          }

          addedPrims.push({ geo: g, mat, kind });
        });

        // Normalize width (true HK bus <= 2.58m) & seat tires cleanly at local y = 0.000
        const combinedBox = new THREE.Box3();
        for (const p of addedPrims) {
          p.geo.computeBoundingBox();
          if (p.geo.boundingBox) combinedBox.union(p.geo.boundingBox);
        }
        if (!combinedBox.isEmpty()) {
          const sz = new THREE.Vector3();
          combinedBox.getSize(sz);
          let sx = 1.0;
          let sy = 1.0;
          if (cfg.isBus && sz.x > 2.65) {
            sx = 2.58 / sz.x;
            sy = Math.min(1.0, 4.45 / Math.max(0.1, sz.y));
          }
          const shiftY = -combinedBox.min.y * sy;
          for (const p of addedPrims) {
            if (sx !== 1.0 || sy !== 1.0) p.geo.scale(sx, sy, 1.0);
            if (Math.abs(shiftY) > 1e-4) p.geo.translate(0, shiftY, 0);
            p.geo.computeBoundingBox();
          }
          const finalBox = new THREE.Box3();
          for (const p of addedPrims) {
            if (p.geo.boundingBox) finalBox.union(p.geo.boundingBox);
          }
          const fsz = new THREE.Vector3();
          finalBox.getSize(fsz);
          cfg.halfW = fsz.x * 0.5;
          cfg.halfH = fsz.y * 0.5;
          cfg.halfL = fsz.z * 0.5;
        }

        // Cap strictly <= 3 prims per archetype (6 * 3 = 18 max draw calls!)
        for (const p of addedPrims.slice(0, 3)) {
          const im = new THREE.InstancedMesh(p.geo, p.mat, MAX_PER_ARCH);
          im.count = 0;
          im.frustumCulled = false;
          im.castShadow = false;
          im.receiveShadow = false;
          this.group.add(im);
          this.parts.push({ mesh: im, archIdx, kind: p.kind, material: p.mat });
        }

        loadedList.push(cfg);
      } catch {
        // Skip LOD cleanly if file hasn't landed yet
      }
    }

    this.archetypes = loadedList;

    // Fallback to simple clean box pools if zero LODs existed (guarantees app never crashes)
    if (this.archetypes.length === 0) {
      const boxCfg: ArchetypeConfig = { ...DEFAULT_ARCHETYPES[0], id: 'fallback_car' };
      const boxGeo = new THREE.BoxGeometry(1.75, 1.45, 4.4);
      boxGeo.translate(0, 0.725, 0);
      const boxMat = new THREE.MeshStandardMaterial({ color: 0xcc2222, roughness: 0.45 });
      const im = new THREE.InstancedMesh(boxGeo, boxMat, MAX_PER_ARCH);
      im.count = 0;
      im.frustumCulled = false;
      im.castShadow = false;
      this.group.add(im);
      this.parts.push({ mesh: im, archIdx: 0, kind: 'body', material: boxMat });
      this.archetypes = [boxCfg];
    }

    if (this.rapier) {
      for (let i = 0; i < 6; i++) {
        this.kinBodies.push(this.rapier.createKinematicBox(1.0, 0.9, 2.4));
      }
    }
    console.info(`[TrafficAI] Loaded ${this.archetypes.length} LOD archetypes (${this.parts.length} draw calls max)`);
  }

  public setDensity(count: number): void {
    this.targetCount = Math.max(0, Math.min(60, Math.round(count)));
  }

  private pickArchetypeIndex(): number {
    let totalW = 0;
    for (const a of this.archetypes) totalW += a.weight;
    let r = Math.random() * (totalW || 1);
    for (let i = 0; i < this.archetypes.length; i++) {
      r -= this.archetypes[i].weight;
      if (r <= 0) return i;
    }
    return 0;
  }

  private getLhtLaneCount(seg: RoadSegmentData): number {
    if (seg.oneWay) return Math.max(1, seg.lanes);
    return Math.max(1, Math.floor(seg.lanes / 2));
  }

  /** Computes lateral offset (meters LEFT of road centerline along forward `dir`) for `laneIdx` (0 = slow left lane). */
  private computeLaneOffset(seg: RoadSegmentData, laneIdx: number): number {
    const laneCount = this.getLhtLaneCount(seg);
    const clamped = Math.max(0, Math.min(laneCount - 1, laneIdx));
    const totalLanes = Math.max(1, seg.lanes);
    const laneW = seg.width / totalLanes;
    if (seg.oneWay) {
      // One-way: center of leftmost lane 0 is +((laneCount-1)/2)*laneW, rightmost is -((laneCount-1)/2)*laneW
      return ((laneCount - 1) * 0.5 - clamped) * laneW;
    }
    // Two-way LHT: leftmost lane 0 is farthest LEFT (+X left), inner lane closest to median is smaller +offset
    const innerEdge = (seg.hasMedian ? 0.55 : 0.15) + laneW * 0.5;
    return innerEdge + (laneCount - 1 - clamped) * laneW;
  }

  private samplePose(ag: Agent): void {
    const seg = ag.seg;
    const pts = seg.pts;
    const cum = ag.cumLen;
    const s = Math.max(0, Math.min(ag.totalLen, ag.s));

    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const segL = Math.max(1e-4, cum[i + 1] - cum[i]);
    const t = Math.max(0, Math.min(1, (s - cum[i]) / segL));
    const a = pts[i];
    const b = pts[i + 1];

    const px = a[0] + t * (b[0] - a[0]);
    const py = a[1] + t * (b[1] - a[1]);
    const pz = a[2] + t * (b[2] - a[2]);
    let dx = (b[0] - a[0]) * ag.dir;
    let dy = (b[1] - a[1]) * ag.dir;
    let dz = (b[2] - a[2]) * ag.dir;
    let horiz = Math.hypot(dx, dz);
    if (horiz < 0.25) {
      for (let step = 1; step < pts.length; step++) {
        for (const cand of [i + step, i - step]) {
          if (cand < 0 || cand >= pts.length - 1) continue;
          const cdx = (pts[cand + 1][0] - pts[cand][0]) * ag.dir;
          const cdz = (pts[cand + 1][2] - pts[cand][2]) * ag.dir;
          const ch = Math.hypot(cdx, cdz);
          if (ch >= 0.25) {
            dx = cdx; dy = (pts[cand + 1][1] - pts[cand][1]) * ag.dir; dz = cdz; horiz = ch;
            break;
          }
        }
        if (horiz >= 0.25) break;
      }
    }
    const normH = horiz || 1;
    const fx = dx / normH;
    const fz = dz / normH;

    // Three.js (+X East, -Z North): LEFT of forward (fx, fz) is (fz, -fx)
    const lx = fz;
    const lz = -fx;
    ag.x = px + lx * ag.laneOffsetM;
    ag.y = py;
    ag.z = pz + lz * ag.laneOffsetM;
    ag.yaw = Math.atan2(-fx, -fz);
    ag.pitch = Math.atan2(dy, normH);
  }

  private updateCameraFrustum(camera?: THREE.Camera): THREE.Frustum | null {
    if (!camera) return null;
    camera.updateMatrixWorld();
    this.projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMat);
    return this.frustum;
  }

  private canSpawnAgent(
    ag: Agent,
    px: number,
    py: number,
    pz: number,
    playerYaw: number,
    frustum: THREE.Frustum | null,
  ): boolean {
    const cfg = this.archetypes[ag.archIdx];
    const seg = ag.seg;
    // Keep vehicle strictly inside drivable carriageway width (zero barrier/podium spawn collision)
    const edgePad = cfg.isBus ? 0.35 : 0.20;
    if (cfg.isBus && (seg.kind === 'ramp' || ag.totalLen < 60.0)) return false;
    if (Math.abs(ag.laneOffsetM) + cfg.halfW > seg.width * 0.5 - edgePad) {
      return false;
    }

    const dx = ag.x - px;
    const dz = ag.z - pz;
    const dist = Math.hypot(dx, dz);
    if (dist < 55.0) return false;

    const pfx = -Math.sin(playerYaw);
    const pfz = -Math.cos(playerYaw);
    const fwdDot = (dx * pfx + dz * pfz) / Math.max(1e-4, dist);

    // HARD BAN: never spawn < 200m ahead of the player car
    if (dist < NO_SPAWN_FWD_DIST_M && fwdDot > 0) return false;

    // HARD BAN: never spawn inside active camera sightline frustum
    if (frustum) {
      this.tmpSphere.center.set(ag.x, ag.y + cfg.halfH, ag.z);
      this.tmpSphere.radius = cfg.halfL + 3.0;
      if (frustum.intersectsSphere(this.tmpSphere)) return false;
    }

    // Verify safe clearance from all existing AI cars on the same vertical level
    if (Math.abs(ag.y - py) < 4.0 && dist < 12.0) return false;
    for (const o of this.agents) {
      if (Math.abs(o.y - ag.y) > 4.0) continue;
      const oCfg = this.archetypes[o.archIdx];
      const minSep = Math.max(20.0, cfg.halfL + oCfg.halfL + 10.0);
      if (Math.hypot(o.x - ag.x, o.z - ag.z) < minSep) return false;
    }
    return true;
  }

  private trySpawnOne(
    px: number,
    py: number,
    pz: number,
    playerYaw: number,
    frustum: THREE.Frustum | null,
    randomAlongSeg: boolean,
  ): boolean {
    const pfx = -Math.sin(playerYaw);
    const pfz = -Math.cos(playerYaw);
    const aheadPool: typeof this.driveableSegs = [];
    const fallbackPool: typeof this.driveableSegs = [];
    for (const e of this.driveableSegs) {
      const m = e.seg.pts[Math.floor(e.seg.pts.length * 0.5)];
      const dx = m[0] - px;
      const dz = m[2] - pz;
      const d = Math.hypot(dx, dz);
      if (d > DESPAWN_DIST_M - 30) continue;
      const fwdDot = (dx * pfx + dz * pfz) / Math.max(1e-4, d);
      if (d >= SPAWN_AHEAD_MIN_M && d <= SPAWN_AHEAD_MAX_M && fwdDot > 0.15) {
        aheadPool.push(e);
      } else if (d >= 65 && d <= 360 && (fwdDot <= 0.0 || Math.abs(fwdDot) <= 0.35)) {
        fallbackPool.push(e);
      }
    }
    if (aheadPool.length === 0 && fallbackPool.length === 0) return false;

    const useAhead = aheadPool.length > 0 && (fallbackPool.length === 0 || Math.random() < 0.65);
    const pool = useAhead ? aheadPool : fallbackPool;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    const seg = pick.seg;
    const archIdx = this.pickArchetypeIndex();
    const cfg = this.archetypes[archIdx];
    const dir: 1 | -1 = seg.oneWay ? 1 : (Math.random() < 0.5 ? 1 : -1);
    const laneCount = this.getLhtLaneCount(seg);
    // Buses bias strictly to left slow lane 0
    const laneIdx = cfg.isBus ? 0 : Math.floor(Math.random() * laneCount);
    const marginS = cfg.halfL + 2.5;
    if (pick.total <= marginS * 2 + 4) return false;
    const s = randomAlongSeg
      ? marginS + Math.random() * (pick.total - marginS * 2)
      : (dir === 1 ? marginS : pick.total - marginS);
    const speedLimMs = (seg.speedLimit || 50) / 3.6;
    const baseCruise = cfg.cruiseMinMs + Math.random() * (cfg.cruiseMaxMs - cfg.cruiseMinMs);
    const cruise = Math.min(baseCruise, speedLimMs * (cfg.isBus ? 0.85 : 0.98));

    const ag: Agent = {
      archIdx,
      seg,
      cumLen: pick.cum,
      totalLen: pick.total,
      s,
      dir,
      laneIdx,
      targetLaneIdx: laneIdx,
      laneOffsetM: this.computeLaneOffset(seg, laneIdx),
      laneChangeTimer: 0,
      speed: cruise * 0.72,
      cruiseSpeed: cruise,
      braking: false,
      stoppedAtRed: false,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      pitch: 0,
    };
    this.samplePose(ag);
    if (!this.canSpawnAgent(ag, px, py, pz, playerYaw, frustum)) return false;

    // Double-check invariant for debug telemetry
    const checkD = Math.hypot(ag.x - px, ag.z - pz);
    const checkDot = ((ag.x - px) * pfx + (ag.z - pz) * pfz) / Math.max(1e-4, checkD);
    if (checkD < NO_SPAWN_FWD_DIST_M && checkDot > 0) this.spawnViolations++;

    this.agents.push(ag);
    return true;
  }

  public respawnAround(px: number, pz: number, playerYaw: number, camera?: THREE.Camera, py = 4.5): void {
    this.agents = [];
    this.laneChangesCompleted = 0;
    const frustum = this.updateCameraFrustum(camera);
    const tries = this.targetCount * 10;
    for (let k = 0; k < tries && this.agents.length < this.targetCount; k++) {
      this.trySpawnOne(px, py, pz, playerYaw, frustum, true);
    }
  }

  private getSegEntry(segId: number) {
    return this.segEntryById.get(segId);
  }

  private isLaneGapSafe(ag: Agent, candidateLane: number, minGap: number): boolean {
    for (const o of this.agents) {
      if (o === ag || o.seg.id !== ag.seg.id || o.dir !== ag.dir) continue;
      if (o.laneIdx !== candidateLane && o.targetLaneIdx !== candidateLane) continue;
      const ds = Math.abs(o.s - ag.s);
      if (ds < minGap) return false;
    }
    return true;
  }

  public update(
    dt: number,
    px: number,
    pz: number,
    simTime: number,
    isNight: boolean,
    playerInfo?: { x: number; y: number; z: number; yaw: number; speedMs: number },
    camera?: THREE.Camera,
  ): void {
    const py = playerInfo?.y ?? 4.5;
    const pYaw = playerInfo?.yaw ?? 0;
    const frustum = this.updateCameraFrustum(camera);
    if (this.agents.length === 0 && this.targetCount > 0) {
      this.respawnAround(px, pz, pYaw, camera, py);
    }

    // Trim or gently refill around player with strict 200m forward & camera-frustum no-spawn guard
    if (this.agents.length > this.targetCount) {
      this.agents.length = this.targetCount;
    }
    this.agents = this.agents.filter((a) => Math.hypot(a.x - px, a.z - pz) < DESPAWN_DIST_M);
    if (this.agents.length < this.targetCount && Math.random() < 0.25) {
      for (let t = 0; t < 4 && this.agents.length < this.targetCount; t++) {
        if (this.trySpawnOne(px, py, pz, pYaw, frustum, false)) break;
      }
    }

    const counts = new Array(this.archetypes.length).fill(0);
    const kinCandidates: { ag: Agent; d: number }[] = [];

    for (const ag of this.agents) {
      const cfg = this.archetypes[ag.archIdx];
      let leaderGap = Infinity;
      let leaderSpeed = ag.cruiseSpeed;

      // 1. Check closest AI leader ahead in same direction & lane (or overlapping lateral band)
      for (const o of this.agents) {
        if (o === ag || o.seg.id !== ag.seg.id || o.dir !== ag.dir) continue;
        if (Math.abs(o.laneOffsetM - ag.laneOffsetM) > 1.95) continue;
        const ds = (o.s - ag.s) * ag.dir;
        if (ds > 0 && ds < 42) {
          const oCfg = this.archetypes[o.archIdx];
          const gap = ds - (cfg.halfL + oCfg.halfL);
          if (gap < leaderGap) {
            leaderGap = gap;
            leaderSpeed = o.speed;
          }
        }
      }

      // 2. Check player vehicle ahead (so AI brakes smoothly behind the player!)
      if (playerInfo) {
        const fx = -Math.sin(ag.yaw);
        const fz = -Math.cos(ag.yaw);
        const rx = Math.cos(ag.yaw);
        const rz = -Math.sin(ag.yaw);
        const vx = playerInfo.x - ag.x;
        const vz = playerInfo.z - ag.z;
        const fwdD = vx * fx + vz * fz;
        const latD = Math.abs(vx * rx + vz * rz);
        if (fwdD > 0 && fwdD < 36 && latD < cfg.halfW + 1.4 && Math.abs(playerInfo.y - ag.y) < 3.5) {
          const gap = fwdD - (cfg.halfL + 2.4);
          if (gap < leaderGap) {
            leaderGap = gap;
            leaderSpeed = playerInfo.speedMs * 0.6;
          }
        }
      }

      // 3. Clean lane-change overtake logic (>= 18m gap into faster right-side lane over ~2.5s)
      const laneCount = this.getLhtLaneCount(ag.seg);
      if (ag.laneChangeTimer > 0) {
        ag.laneChangeTimer = Math.max(0, ag.laneChangeTimer - dt);
        const tgtOff = this.computeLaneOffset(ag.seg, ag.targetLaneIdx);
        ag.laneOffsetM += (tgtOff - ag.laneOffsetM) * Math.min(1, dt * 2.2);
        if (ag.laneChangeTimer <= 0) {
          ag.laneIdx = ag.targetLaneIdx;
          ag.laneOffsetM = tgtOff;
          this.laneChangesCompleted++;
        }
      } else if (!cfg.isBus && laneCount >= 2 && leaderGap < 18 && leaderSpeed < ag.cruiseSpeed * 0.78 && ag.speed > 2.5) {
        // Prefer overtaking to the RIGHT (laneIdx + 1 in HK LHT), or back LEFT if already in fast lane
        const candidates = ag.laneIdx + 1 < laneCount ? [ag.laneIdx + 1] : [ag.laneIdx - 1];
        for (const cand of candidates) {
          if (cand < 0 || cand >= laneCount) continue;
          if (this.isLaneGapSafe(ag, cand, LANE_CHANGE_GAP_M)) {
            ag.targetLaneIdx = cand;
            ag.laneChangeTimer = LANE_CHANGE_DURATION_S;
            break;
          }
        }
      }

      // 4. HK Traffic Light Stop Logic (shared getHkSignalPhase matching ChunkStreamer.ts 1:1!)
      let redStopGap = Infinity;
      const entry = this.getSegEntry(ag.seg.id);
      if (entry && entry.sigStops.length > 0) {
        const phase = getHkSignalPhase(ag.seg.chunk, simTime);
        if (phase === 'red' || phase === 'amber' || phase === 'red_amber') {
          for (const stopS of entry.sigStops) {
            const rawDist = (stopS - ag.s) * ag.dir - cfg.halfL - 5.5;
            if (rawDist > -1.5 && rawDist < 42 && rawDist < redStopGap) {
              redStopGap = Math.max(0, rawDist);
            }
          }
        }
      }

      // 5. Intelligent Driver Model (IDM) longitudinal speed control
      let targetSpeed = ag.cruiseSpeed;
      let wantBrake = false;
      ag.stoppedAtRed = false;

      if (redStopGap < 38) {
        // Smooth deceleration toward stop line on Red/Amber
        const stopSpd = redStopGap < 2.2 ? 0 : Math.sqrt(2 * 3.0 * Math.max(0, redStopGap - 1.5));
        if (stopSpd < targetSpeed) {
          targetSpeed = stopSpd;
          wantBrake = true;
          if (ag.speed < 0.6 && redStopGap < 6.0) ag.stoppedAtRed = true;
        }
      }

      if (leaderGap < 28) {
        const safeFollow = Math.max(0, (leaderGap - MIN_GAP_M) * 0.85);
        const followSpd = leaderGap < MIN_GAP_M ? 0 : Math.min(leaderSpeed + 1.0, safeFollow);
        if (followSpd < targetSpeed) {
          targetSpeed = followSpd;
          wantBrake = true;
        }
      }

      const delta = targetSpeed - ag.speed;
      if (delta >= 0) {
        ag.speed = Math.min(targetSpeed, ag.speed + cfg.maxAccel * dt);
        ag.braking = wantBrake && ag.speed < 0.5;
      } else {
        ag.speed = Math.max(targetSpeed, ag.speed - cfg.maxDecel * dt);
        ag.braking = true;
      }

      ag.s += ag.speed * ag.dir * dt;
      const wrapMin = cfg.halfL + 2.5;
      const wrapMax = Math.max(wrapMin, ag.totalLen - cfg.halfL - 2.5);
      if (ag.s > wrapMax) {
        ag.s = wrapMin;
        ag.dir = 1;
      } else if (ag.s < wrapMin) {
        ag.s = wrapMax;
        ag.dir = -1;
      }
      this.samplePose(ag);

      const dPlayer = Math.hypot(ag.x - px, ag.z - pz);
      if (dPlayer < 75) kinCandidates.push({ ag, d: dPlayer });

      const slot = counts[ag.archIdx];
      if (slot >= MAX_PER_ARCH) continue;
      counts[ag.archIdx] = slot + 1;

      this.dummy.position.set(ag.x, ag.y + 0.015, ag.z);
      this.dummy.rotation.set(ag.pitch, ag.yaw, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();

      for (const p of this.parts) {
        if (p.archIdx !== ag.archIdx) continue;
        p.mesh.setMatrixAt(slot, this.dummy.matrix);
      }
    }

    for (const p of this.parts) {
      p.mesh.count = counts[p.archIdx];
      p.mesh.instanceMatrix.needsUpdate = true;
    }

    // Update night emissives (brighter at night, crisp red brake glow)
    if (this.lastNightState !== isNight) {
      this.lastNightState = isNight;
      for (const p of this.parts) {
        if (!p.material) continue;
        if (p.kind === 'head') {
          p.material.emissive.setHex(0xfff4d6);
          p.material.emissiveIntensity = isNight ? 3.8 : 0.22;
        } else if (p.kind === 'tail') {
          p.material.emissive.setHex(0xff1418);
          p.material.emissiveIntensity = isNight ? 2.8 : 0.35;
        }
      }
    }

    // Sync nearest 6 AI cars into Rapier3D kinematic obstacle boxes
    if (this.rapier && this.kinBodies.length > 0) {
      kinCandidates.sort((a, b) => a.d - b.d);
      for (let i = 0; i < this.kinBodies.length; i++) {
        const rb = this.kinBodies[i];
        if (i < kinCandidates.length) {
          const { ag } = kinCandidates[i];
          const cfg = this.archetypes[ag.archIdx];
          this.rapier.setKinematicPose(rb, ag.x, ag.y + cfg.halfH, ag.z, ag.yaw);
        } else {
          this.rapier.setKinematicPose(rb, 0, -100, 0, 0);
        }
      }
    }
  }

  public getTrafficStats(): TrafficStats {
    const archetypeCounts: Record<string, number> = {};
    let stoppedAtRed = 0;
    let brakingCount = 0;
    const sampleSpeedsKmh: number[] = [];
    for (const a of this.archetypes) archetypeCounts[a.id] = 0;
    for (const ag of this.agents) {
      const id = this.archetypes[ag.archIdx]?.id ?? 'unknown';
      archetypeCounts[id] = (archetypeCounts[id] ?? 0) + 1;
      if (ag.stoppedAtRed) stoppedAtRed++;
      if (ag.braking) brakingCount++;
      if (sampleSpeedsKmh.length < 8) sampleSpeedsKmh.push(+(ag.speed * 3.6).toFixed(1));
    }
    return {
      activeAgents: this.agents.length,
      targetAgents: this.targetCount,
      loadedArchetypes: this.archetypes.map((a) => a.id),
      drawCalls: this.parts.length,
      stoppedAtRed,
      laneChangesCompleted: this.laneChangesCompleted,
      brakingCount,
      spawnViolations: this.spawnViolations,
      archetypeCounts,
      sampleSpeedsKmh,
    };
  }
}
