export interface RoadSegmentData {
  id: number;
  chunk: string;
  nameEn: string;
  nameZh: string;
  kind: string;
  route: string;
  layer: number;
  bridge: boolean;
  tunnel: boolean;
  oneWay: boolean;
  roundabout: boolean;
  lanes: number;
  width: number;
  hasMedian: boolean;
  busLane: boolean;
  speedLimit: 50 | 70 | 80 | 100;
  pts: [number, number, number][];
}

export interface JunctionLegData {
  segId: number;
  dx: number;
  dz: number;
  width: number;
  major: boolean;
}

export interface JunctionData {
  id: number;
  chunk: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  signalized: boolean;
  legs: JunctionLegData[];
}

export interface SpeedCameraData {
  id: string;
  chunk: string;
  x: number;
  y: number;
  z: number;
  speedLimit: 50 | 70 | 80 | 100;
  nameEn: string;
  nameZh: string;
}

export interface DistrictMeta {
  id: string;
  nameEn: string;
  nameZh: string;
  south: number;
  north: number;
  west: number;
  east: number;
}

export interface RoadNetworkData {
  origin: { lat: number; lon: number };
  bounds: { south: number; north: number; west: number; east: number };
  districts: Record<string, DistrictMeta>;
  segments: RoadSegmentData[];
  junctions: JunctionData[];
  speedCameras: SpeedCameraData[];
  mtrStations: { name: string; nameZh: string; x: number; z: number }[];
}

export interface RoadQueryResult {
  segment: RoadSegmentData | null;
  roadNameEn: string;
  roadNameZh: string;
  districtId: string;
  districtNameEn: string;
  districtNameZh: string;
  speedLimit: 50 | 70 | 80 | 100;
  layer: number;
  route: string;
  tunnel: boolean;
  wrongWay: boolean;
  cameraAlertDist: number | null;
  cameraAlertLimit: number | null;
  cameraTriggered: SpeedCameraData | null;
}

const CELL = 120;
function cellKey(cx: number, cz: number): string {
  return `${cx}_${cz}`;
}

export class SpatialRoadTracker {
  private grid = new Map<string, RoadSegmentData[]>();
  private lastCamTrigger = new Map<string, number>();
  private wrongWayTimer = 0;
  private lastQueryTime = 0;

  constructor(public readonly net: RoadNetworkData) {
    for (const seg of net.segments) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of seg.pts) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
      }
      const c0x = Math.floor(minX / CELL);
      const c1x = Math.floor(maxX / CELL);
      const c0z = Math.floor(minZ / CELL);
      const c1z = Math.floor(maxZ / CELL);
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cz = c0z; cz <= c1z; cz++) {
          const k = cellKey(cx, cz);
          let arr = this.grid.get(k);
          if (!arr) { arr = []; this.grid.set(k, arr); }
          arr.push(seg);
        }
      }
    }
  }

  public resetWrongWay(): void {
    this.wrongWayTimer = 0;
  }

  /**
   * 3D vertical-aware road lookup: avoids falsely matching L1 ground streets when driving on L2/L3 viaducts.
   */
  public query(x: number, y: number, z: number, headingYaw: number, speedKmh: number, simTime: number): RoadQueryResult {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    let bestSeg: RoadSegmentData | null = null;
    let bestScore = Infinity;
    let bestTx = 0;
    let bestTz = -1;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.grid.get(cellKey(cx + dx, cz + dz));
        if (!list) continue;
        for (const seg of list) {
          for (let i = 0; i < seg.pts.length - 1; i++) {
            const a = seg.pts[i];
            const b = seg.pts[i + 1];
            const vx = b[0] - a[0];
            const vz = b[2] - a[2];
            const l2 = vx * vx + vz * vz;
            const t = l2 < 1e-4 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[2]) * vz) / l2));
            const px = a[0] + t * vx;
            const py = a[1] + t * (b[1] - a[1]);
            const pz = a[2] + t * vz;
            const dy = Math.abs(y - py);
            // B114: Strict dy <= 4.2m vertical gating so ground cars never snap to L2/L3 overhead viaducts!
            if (dy > 4.2) continue;
            const dXZ = Math.hypot(x - px, z - pz);
            // Weighted vertical+horizontal score strongly favors matching exact road deck elevation
            const score = dXZ + dy * 5.0;
            if (score < bestScore) {
              bestScore = score;
              bestSeg = seg;
              const ln = Math.hypot(vx, vz) || 1;
              bestTx = vx / ln;
              bestTz = vz / ln;
            }
          }
        }
      }
    }

    const districtId = bestSeg?.chunk ?? 'west_kowloon';
    const dMeta = this.net.districts[districtId];
    let speedLimit: 50 | 70 | 80 | 100 = bestSeg?.speedLimit ?? 50;
    // Enforce statutory HK elevated expressway/viaduct minimums when OSM omits maxspeed
    if (bestSeg) {
      if (bestSeg.route === '3' && bestSeg.layer >= 3 && speedLimit < 80) speedLimit = 80;
      else if (bestSeg.route === '8' && bestSeg.layer >= 3 && speedLimit < 80) speedLimit = 80;
      else if ((bestSeg.route === '4' || bestSeg.route === '5' || bestSeg.route === '7') && bestSeg.layer >= 2 && speedLimit < 70) speedLimit = 70;
    }

    // B194: Reliably trigger WRONG WAY on one-way roads/bridges when facing backwards (dot < -0.70, speedKmh > 6)
    const dtQ = Math.max(0, Math.min(0.25, simTime - this.lastQueryTime));
    this.lastQueryTime = simTime;
    let wrongDirNow = false;
    if (bestSeg && bestSeg.oneWay && speedKmh > 6) {
      const fx = -Math.sin(headingYaw);
      const fz = -Math.cos(headingYaw);
      if (fx * bestTx + fz * bestTz < -0.70) {
        wrongDirNow = true;
      }
    }
    if (wrongDirNow) {
      this.wrongWayTimer += dtQ;
    } else {
      this.wrongWayTimer = Math.max(0, this.wrongWayTimer - dtQ * 3.0);
    }
    const wrongWay = this.wrongWayTimer > 0.35;

    // B096/B128/B164/B205: Reliable Speed Camera enforcement (d < 36m, |dy| < 18m)
    let camDist: number | null = null;
    let camLimit: number | null = null;
    let triggered: SpeedCameraData | null = null;
    for (const cam of this.net.speedCameras) {
      const d = Math.hypot(x - cam.x, z - cam.z);
      if (d < 260 && Math.abs(y - cam.y) < 18) {
        if (camDist === null || d < camDist) {
          camDist = d;
          camLimit = cam.speedLimit;
        }
        if (d < 36 && speedKmh > cam.speedLimit + 3) {
          const last = this.lastCamTrigger.get(cam.id) ?? -999;
          if (simTime - last > 6.0) {
            this.lastCamTrigger.set(cam.id, simTime);
            triggered = cam;
          }
        }
      }
    }

    return {
      segment: bestSeg,
      roadNameEn: bestSeg?.nameEn ?? 'Kowloon Corridor',
      roadNameZh: bestSeg?.nameZh ?? '九龍幹道',
      districtId,
      districtNameEn: dMeta?.nameEn ?? 'Hong Kong',
      districtNameZh: dMeta?.nameZh ?? '香港',
      speedLimit,
      layer: bestSeg?.layer ?? 1,
      route: bestSeg?.route ?? '',
      tunnel: Boolean(bestSeg?.tunnel),
      wrongWay,
      cameraAlertDist: camDist,
      cameraAlertLimit: camLimit,
      cameraTriggered: triggered,
    };
  }

  /**
   * B097: Smart arterial/deck-aware road snapper.
   * Strongly prefers expressway/trunk/arterial/secondary over local/service within 40m,
   * matches preferredY within 6m when supplied, and honors preferredYawDeg to pick the right carriageway.
   */
  public snapToNearestRoad(
    x: number,
    z: number,
    preferredY?: number,
    preferredYawDeg?: number,
  ): { x: number; y: number; z: number; yaw: number } | null {
    const MAJOR_KINDS = new Set(['expressway', 'trunk', 'arterial', 'secondary']);
    const prefYawRad = preferredYawDeg !== undefined ? (preferredYawDeg * Math.PI) / 180 : null;
    const prefFx = prefYawRad !== null ? -Math.sin(prefYawRad) : 0;
    const prefFz = prefYawRad !== null ? -Math.cos(prefYawRad) : 0;

    let best: { x: number; y: number; z: number; yaw: number; score: number } | null = null;
    let fallback: { x: number; y: number; z: number; yaw: number; d: number } | null = null;

    for (const seg of this.net.segments) {
      if (seg.kind === 'service') continue;
      const isMajor = MAJOR_KINDS.has(seg.kind);

      for (let i = 0; i < seg.pts.length - 1; i++) {
        const a = seg.pts[i];
        const b = seg.pts[i + 1];
        const vx = b[0] - a[0];
        const vz = b[2] - a[2];
        const l2 = vx * vx + vz * vz;
        if (l2 < 1) continue;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[2]) * vz) / l2));
        const px = a[0] + t * vx;
        const py = a[1] + t * (b[1] - a[1]);
        const pz = a[2] + t * vz;
        const d = Math.hypot(x - px, z - pz);

        const ln = Math.hypot(vx, vz) || 1;
        const tx = vx / ln;
        const tz = vz / ln;
        const dot = prefYawRad !== null ? prefFx * tx + prefFz * tz : 1;
        // On two-way roads, honor preferredYawDeg by picking the matching LHT carriageway
        const flipTwoWay = !seg.oneWay && prefYawRad !== null && dot < -0.25;
        const useTx = flipTwoWay ? -tx : tx;
        const useTz = flipTwoWay ? -tz : tz;
        const segYaw = Math.atan2(-useTx, -useTz);

        const computeLhtPos = () => {
          // In Three.js (+X East, -Z North), LEFT of forward (useTx, useTz) is (useTz, -useTx)
          const lx = useTz;
          const lz = -useTx;
          const laneW = seg.width / Math.max(1, seg.lanes);
          let leftOff = 0;
          if (seg.oneWay) {
            leftOff = seg.lanes % 2 === 0 ? laneW * 0.5 : 0;
          } else {
            leftOff = laneW * 0.5 + (seg.hasMedian ? 0.55 : 0.15);
          }
          return { x: px + lx * leftOff, y: py, z: pz + lz * leftOff, yaw: segYaw };
        };

        if (!fallback || d < fallback.d) {
          const p = computeLhtPos();
          fallback = { ...p, d };
        }

        // Strongly penalize local/tertiary roads when a major road is within 40m
        let score = d;
        if (!isMajor) score += 28;
        else if (seg.kind === 'expressway' || seg.kind === 'trunk') score -= 4;

        // Elevation matching when preferredY supplied (e.g. L0 tunnels y<=4.5, Route 4 y=12.5, Tsing Ma y=62)
        if (preferredY !== undefined) {
          const dy = Math.abs(py - preferredY);
          if (dy <= 6.0) score += dy * 3.0;
          else score += 90 + dy * 4.0;
          if (preferredY < 3.6 && seg.tunnel) score -= 3;
        }

        // Heading alignment bonus/penalty when preferredYawDeg supplied (never flip oneWay!)
        if (prefYawRad !== null) {
          if (seg.oneWay) {
            if (dot < -0.25) score += 65;
            else if (dot < 0.25) score += 35;
            else score -= dot * 8;
          } else {
            const alignedDot = Math.abs(dot);
            if (alignedDot < 0.25) score += 22;
            else score -= alignedDot * 8;
          }
        }

        if (d <= 120 && (!best || score < best.score)) {
          const p = computeLhtPos();
          best = { ...p, score };
        }
      }
    }

    if (best) return { x: best.x, y: best.y, z: best.z, yaw: best.yaw };
    return fallback ? { x: fallback.x, y: fallback.y, z: fallback.z, yaw: fallback.yaw } : null;
  }
}
