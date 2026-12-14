import type { CircleCollider, OBBCollider } from '../types';

const CELL_SIZE = 64;

function cellKey(cx: number, cz: number): number {
  // Pack signed 16-bit grid coords cleanly into a single integer key
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

/**
 * Spatial-hashed 2D collision world supporting oriented bounding boxes (buildings & landmarks),
 * circular obstacles (trees, lamp posts, signal poles), and an optional coastline seawall polygon.
 * Pure math module (no Three.js dependency) so physics can be verified headlessly in Node.
 */
export class CollisionWorld {
  public readonly boxes: OBBCollider[] = [];
  public readonly circles: CircleCollider[] = [];
  private boxGrid = new Map<number, number[]>();
  private circleGrid = new Map<number, number[]>();
  private landPolygon: [number, number][] | null = null;
  private landMargin = 3.0;

  // Reusable scratch buffers to avoid per-step GC allocations
  private seenBoxStamp: Int32Array = new Int32Array(0);
  private seenCircleStamp: Int32Array = new Int32Array(0);
  private queryStamp = 1;

  public setLandPolygon(poly: [number, number][], seawallMargin = 3.0): void {
    this.landPolygon = poly;
    this.landMargin = seawallMargin;
  }

  public addBox(x: number, z: number, hw: number, hd: number, yaw = 0, maxY = Infinity): void {
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const idx = this.boxes.length;
    this.boxes.push({ x, z, hw, hd, cos, sin, maxY });

    // World AABB of the rotated box for spatial hash insertion
    const ex = Math.abs(cos) * hw + Math.abs(sin) * hd;
    const ez = Math.abs(sin) * hw + Math.abs(cos) * hd;
    const minCx = Math.floor((x - ex) / CELL_SIZE);
    const maxCx = Math.floor((x + ex) / CELL_SIZE);
    const minCz = Math.floor((z - ez) / CELL_SIZE);
    const maxCz = Math.floor((z + ez) / CELL_SIZE);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const k = cellKey(cx, cz);
        let arr = this.boxGrid.get(k);
        if (!arr) {
          arr = [];
          this.boxGrid.set(k, arr);
        }
        arr.push(idx);
      }
    }
  }

  public addCircle(x: number, z: number, r: number, maxY = Infinity): void {
    const idx = this.circles.length;
    this.circles.push({ x, z, r, maxY });

    const minCx = Math.floor((x - r) / CELL_SIZE);
    const maxCx = Math.floor((x + r) / CELL_SIZE);
    const minCz = Math.floor((z - r) / CELL_SIZE);
    const maxCz = Math.floor((z + r) / CELL_SIZE);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const k = cellKey(cx, cz);
        let arr = this.circleGrid.get(k);
        if (!arr) {
          arr = [];
          this.circleGrid.set(k, arr);
        }
        arr.push(idx);
      }
    }
  }

  private ensureStamps(): void {
    if (this.seenBoxStamp.length < this.boxes.length) {
      this.seenBoxStamp = new Int32Array(Math.max(256, this.boxes.length * 2));
    }
    if (this.seenCircleStamp.length < this.circles.length) {
      this.seenCircleStamp = new Int32Array(Math.max(256, this.circles.length * 2));
    }
  }

  /**
   * Resolves a vehicle body (approximated as a 3-circle capsule along its forward axis)
   * against all nearby OBBs, circles, and the optional coastline seawall polygon.
   * Respects grade separation (maxY) for elevated flyovers.
   */
  public resolveVehicle(
    state: { x: number; y?: number; z: number; vx: number; vz: number; yaw: number; yawRate: number },
    halfLength = 1.25,
    bodyRadius = 1.04,
  ): boolean {
    this.ensureStamps();
    let hitAny = false;
    const carY = state.y ?? 0;

    const fx = -Math.sin(state.yaw);
    const fz = -Math.cos(state.yaw);
    const offsets = [halfLength, 0, -halfLength];

    // Two solver passes prevent corner wedging and ensure inside-box escape
    for (let iter = 0; iter < 2; iter++) {
      let iterHit = false;
      const queryRad = halfLength + bodyRadius + 1.0;
      const minCx = Math.floor((state.x - queryRad) / CELL_SIZE);
      const maxCx = Math.floor((state.x + queryRad) / CELL_SIZE);
      const minCz = Math.floor((state.z - queryRad) / CELL_SIZE);
      const maxCz = Math.floor((state.z + queryRad) / CELL_SIZE);

      // 1. Oriented Bounding Boxes (Buildings & Landmarks)
      const boxStamp = ++this.queryStamp;
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const list = this.boxGrid.get(cellKey(cx, cz));
          if (!list) continue;
          for (let li = 0; li < list.length; li++) {
            const bi = list[li];
            if (this.seenBoxStamp[bi] === boxStamp) continue;
            this.seenBoxStamp[bi] = boxStamp;
            const b = this.boxes[bi];
            if (b.maxY !== undefined && carY > b.maxY) continue;

            for (let oi = 0; oi < offsets.length; oi++) {
              const off = offsets[oi];
              const px = state.x + fx * off;
              const pz = state.z + fz * off;

              // Transform circle center into OBB local space
              const dx = px - b.x;
              const dz = pz - b.z;
              const lx = dx * b.cos - dz * b.sin;
              const lz = dx * b.sin + dz * b.cos;

              const clx = Math.max(-b.hw, Math.min(b.hw, lx));
              const clz = Math.max(-b.hd, Math.min(b.hd, lz));
              const dlx = lx - clx;
              const dlz = lz - clz;
              const d2 = dlx * dlx + dlz * dlz;

              if (d2 >= bodyRadius * bodyRadius) continue;

              let nlx: number;
              let nlz: number;
              let pen: number;

              if (d2 > 1e-8) {
                const d = Math.sqrt(d2);
                nlx = dlx / d;
                nlz = dlz / d;
                pen = bodyRadius - d;
              } else {
                // Inside-box case: push out through the nearest local face
                const penX = b.hw - Math.abs(lx);
                const penZ = b.hd - Math.abs(lz);
                if (penX < penZ) {
                  nlx = lx >= 0 ? 1 : -1;
                  nlz = 0;
                  pen = penX + bodyRadius;
                } else {
                  nlx = 0;
                  nlz = lz >= 0 ? 1 : -1;
                  pen = penZ + bodyRadius;
                }
              }

              // Transform local normal back to world space
              const nx = nlx * b.cos + nlz * b.sin;
              const nz = -nlx * b.sin + nlz * b.cos;

              state.x += nx * pen;
              state.z += nz * pen;
              const vn = state.vx * nx + state.vz * nz;
              if (vn < 0) {
                state.vx -= 1.22 * vn * nx;
                state.vz -= 1.22 * vn * nz;
              }
              state.vx *= 0.90;
              state.vz *= 0.90;
              state.yawRate *= 0.60;
              hitAny = true;
              iterHit = true;
            }
          }
        }
      }

      // 2. Circular obstacles (Trees, Streetlamps, Signal Poles, Flyover Piers)
      const circStamp = ++this.queryStamp;
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const list = this.circleGrid.get(cellKey(cx, cz));
          if (!list) continue;
          for (let li = 0; li < list.length; li++) {
            const ci = list[li];
            if (this.seenCircleStamp[ci] === circStamp) continue;
            this.seenCircleStamp[ci] = circStamp;
            const c = this.circles[ci];
            if (c.maxY !== undefined && carY > c.maxY) continue;
            const minDist = bodyRadius + c.r;
            const minDist2 = minDist * minDist;

            for (let oi = 0; oi < offsets.length; oi++) {
              const off = offsets[oi];
              const px = state.x + fx * off;
              const pz = state.z + fz * off;
              const dx = px - c.x;
              const dz = pz - c.z;
              const d2 = dx * dx + dz * dz;
              if (d2 >= minDist2) continue;

              const d = Math.sqrt(d2);
              const nx = d > 1e-6 ? dx / d : 1;
              const nz = d > 1e-6 ? dz / d : 0;
              const pen = minDist - d;

              state.x += nx * pen;
              state.z += nz * pen;
              const vn = state.vx * nx + state.vz * nz;
              if (vn < 0) {
                state.vx -= 1.18 * vn * nx;
                state.vz -= 1.18 * vn * nz;
              }
              state.vx *= 0.92;
              state.vz *= 0.92;
              state.yawRate *= 0.65;
              hitAny = true;
              iterHit = true;
            }
          }
        }
      }

      if (!iterHit) break;
    }

    // 3. Coastline / Seawall Land Polygon Containment
    if (this.landPolygon && !pointInPolygon(state.x, state.z, this.landPolygon)) {
      const nearest = nearestEdgePoint(state.x, state.z, this.landPolygon);
      // Push inside toward nearest edge + seawallMargin inward
      let dx = nearest.x - state.x;
      let dz = nearest.z - state.z;
      const dist = Math.hypot(dx, dz);
      let nx: number;
      let nz: number;
      if (dist > 1e-5) {
        nx = dx / dist;
        nz = dz / dist;
      } else {
        nx = nearest.inx;
        nz = nearest.inz;
      }
      state.x = nearest.x + nx * this.landMargin;
      state.z = nearest.z + nz * this.landMargin;
      const vn = state.vx * nx + state.vz * nz;
      if (vn < 0) {
        state.vx -= 1.25 * vn * nx;
        state.vz -= 1.25 * vn * nz;
      }
      state.vx *= 0.85;
      state.vz *= 0.85;
      state.yawRate *= 0.60;
      hitAny = true;
    }

    return hitAny;
  }
}

export function pointInPolygon(x: number, z: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const intersect =
      zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function nearestEdgePoint(
  px: number,
  pz: number,
  poly: readonly [number, number][],
): { x: number; z: number; inx: number; inz: number } {
  let bestD2 = Infinity;
  let bestX = poly[0][0];
  let bestZ = poly[0][1];
  let bestInX = 0;
  let bestInZ = -1;

  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const ex = bx - ax;
    const ez = bz - az;
    const len2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / len2));
    const cx = ax + ex * t;
    const cz = az + ez * t;
    const d2 = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestX = cx;
      bestZ = cz;
      const len = Math.sqrt(len2);
      // Candidate inward normal (will be verified by caller via point delta)
      bestInX = -ez / len;
      bestInZ = ex / len;
    }
  }

  return { x: bestX, z: bestZ, inx: bestInX, inz: bestInZ };
}
