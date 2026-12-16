import { pointInPolygon } from '../physics/CollisionWorld';
import type { BuildingArchetype, BuildingFootprint, FacadeStyleName } from '../types';
import {
  BUILDING_HEIGHT_ZONES,
  clearanceFromRoads,
  isPointInNoBuild,
  isPointOnGroundCarriageway,
  KOWLOON_BELISHA_CROSSINGS,
  KOWLOON_FOOTBRIDGES,
  KOWLOON_LANDMARKS,
  KOWLOON_ROUNDABOUTS,
  KOWLOON_TRANSIT_PROPS,
  ll,
  obbClearanceFromRoads,
  PARK_ZONES,
  pointInLand,
  REAL_INTERSECTIONS,
  REAL_ROADS,
  ROAD_SEGMENTS,
} from './kowloonMap';

export interface TreePlacement {
  x: number;
  z: number;
  scale: number;
  yaw: number;
}

export interface LampPlacement {
  x: number;
  z: number;
  /** Yaw so local +X arm overhangs toward the carriageway */
  yaw: number;
  /** World-space light emitter head position */
  headX: number;
  headY: number;
  headZ: number;
}

export interface GuardrailPlacement {
  x: number;
  z: number;
  yaw: number;
}

export interface CityLayout {
  buildings: BuildingFootprint[];
  trees: TreePlacement[];
  lamps: LampPlacement[];
  guardrails: GuardrailPlacement[];
}

interface PlacedOBB {
  x: number;
  z: number;
  hw: number;
  hd: number;
  cos: number;
  sin: number;
  rad: number;
}

// Fast deterministic PRNG (Mulberry32)
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function obbOverlap(a: PlacedOBB, b: PlacedOBB, gap = 1.6): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const rSum = a.rad + b.rad + gap;
  if (dx * dx + dz * dz > rSum * rSum) return false;

  const axes: [number, number][] = [
    [a.cos, -a.sin],
    [a.sin, a.cos],
    [b.cos, -b.sin],
    [b.sin, b.cos],
  ];
  const aUx = a.cos, aUz = -a.sin, aVx = a.sin, aVz = a.cos;
  const bUx = b.cos, bUz = -b.sin, bVx = b.sin, bVz = b.cos;

  for (let i = 0; i < 4; i++) {
    const lx = axes[i][0];
    const lz = axes[i][1];
    const dist = Math.abs(dx * lx + dz * lz);
    const rA = a.hw * Math.abs(aUx * lx + aUz * lz) + a.hd * Math.abs(aVx * lx + aVz * lz);
    const rB = b.hw * Math.abs(bUx * lx + bUz * lz) + b.hd * Math.abs(bVx * lx + bVz * lz);
    if (dist > rA + rB + gap) return false;
  }
  return true;
}

function sampleBuildingProfile(x: number, z: number, rnd: () => number): {
  h: number;
  style: FacadeStyleName;
  tint: number;
  hasPodium: boolean;
  archetype: BuildingArchetype;
} {
  let minH = 28;
  let maxH = 78;
  let dom: FacadeStyleName = 'highrise';
  let bestWeight = 0;

  for (let i = 0; i < BUILDING_HEIGHT_ZONES.length; i++) {
    const hz = BUILDING_HEIGHT_ZONES[i];
    const d = Math.hypot(x - hz.x, z - hz.z);
    if (d < hz.radius) {
      const w = 1 - d / hz.radius;
      if (w > bestWeight) {
        bestWeight = w;
        minH = hz.minH;
        maxH = hz.maxH;
        dom = hz.dominantStyle;
      }
    }
  }

  // Lai Chi Kok & Cheung Sha Wan industrial/commercial belt (IMG_4853, IMG_4856, 204435, 204451)
  const [lckX, lckZ] = ll(22.3378, 114.1482);
  const inIndustrialBelt = Math.hypot(x - lckX, z - lckZ) < 420;

  const h = minH + Math.pow(rnd(), 1.12) * (maxH - minH);
  const r = rnd();
  let style: FacadeStyleName = dom;

  if (inIndustrialBelt && dom !== 'highrise') {
    style = r < 0.42 ? 'industrial' : r < 0.72 ? 'glass' : r < 0.90 ? 'highrise' : 'tonglau';
  } else if (dom === 'brick') {
    style = r < 0.72 ? 'brick' : 'highrise';
  } else if (dom === 'glass') {
    style = r < 0.54 ? 'glass' : r < 0.76 ? 'goldglass' : r < 0.90 ? 'highrise' : 'tonglau';
  } else if (dom === 'tonglau') {
    style = r < 0.56 ? 'tonglau' : r < 0.72 ? 'industrial' : r < 0.90 ? 'highrise' : 'glass';
  } else {
    style = r < 0.54 ? 'highrise' : r < 0.76 ? 'tonglau' : r < 0.90 ? 'glass' : 'goldglass';
  }

  // Authentic Hong Kong Kowloon aerial-sampled architectural color palettes
  // (dusty rose, pale mint, cream, warm ochre, pale slate & terracotta from IMG_4860 & IMG_4853!)
  const tintsByStyle: Record<FacadeStyleName, number[]> = {
    glass: [0xdbe8f5, 0xe8f2fa, 0xc7dff0, 0xf2f6fa, 0xcfe0e8],
    goldglass: [0xf7ecd2, 0xfdf5e2, 0xecdcb6, 0xfff8ea],
    tonglau: [
      0xf2dfd5, // weathered cream
      0xebd0cc, // Sham Shui Po dusty rose (IMG_4860!)
      0xd7e3d8, // Kowloon pale mint green
      0xeadcc4, // warm HK ochre
      0xd8dee4, // weathered concrete blue-grey
      0xe5d3c3, // pale sandstone terracotta
      0xe0dbd2, // aged stucco grey
    ],
    highrise: [0xf4f2ec, 0xe8eaee, 0xf0e9dc, 0xe2e8ee, 0xf7f0e6],
    industrial: [0xe6e2dc, 0xd8dce0, 0xe4d4da, 0xdcdad2, 0xece6dc],
    brick: [0xf0d6cc, 0xe6c8be, 0xf5e0d8],
    peninsula: [0xf7f2e6],
    podium: [0xffffff],
    clockbrick: [0xffffff],
    school: [0xf5f7f9],
  };
  const palette = tintsByStyle[style];
  const tint = palette[Math.floor(rnd() * palette.length)];
  const hasPodium = h > 20 && style !== 'brick' && rnd() > 0.16;

  let archetype: BuildingArchetype = 'podium_tower';
  if (style === 'tonglau') {
    archetype = 'tonglau_arcade';
  } else if (style === 'industrial') {
    archetype = 'industrial_block';
  } else if (style === 'highrise' && h >= 52 && rnd() > 0.45) {
    archetype = 'cruciform';
  } else if (h >= 54) {
    archetype = 'stepped_tower';
  } else {
    archetype = 'podium_tower';
  }

  return { h, style, tint, hasPodium, archetype };
}

function nearLandmark(x: number, z: number, extraPad = 0): boolean {
  for (let i = 0; i < KOWLOON_LANDMARKS.length; i++) {
    const lm = KOWLOON_LANDMARKS[i];
    const r = lm.clearRadius + extraPad;
    const dx = x - lm.x;
    const dz = z - lm.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

function nearIntersection(x: number, z: number, minClear: number): boolean {
  for (let i = 0; i < REAL_INTERSECTIONS.length; i++) {
    const it = REAL_INTERSECTIONS[i];
    const r = it.w * 0.5 + minClear;
    const dx = x - it.x;
    const dz = z - it.z;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

/**
 * Generates deterministic, non-overlapping Kowloon urban density (buildings, street trees,
 * park groves, and streetlamps) aligned to real Hong Kong streets and height zones.
 */
export function generateCityLayout(isSoftwareGPU: boolean): CityLayout {
  const rnd = makeRng(20260852);
  const buildings: BuildingFootprint[] = [];
  const placed: PlacedOBB[] = [];
  const CELL = 64;
  const grid = new Map<number, number[]>();

  const gKey = (cx: number, cz: number) => ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);

  function tryPlaceBuilding(
    x: number,
    z: number,
    w: number,
    d: number,
    yaw: number,
    minRoadClear: number,
  ): boolean {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);

    // Check center + 4 footprint corners are on land and outside parks/no-build zones
    const checks: [number, number][] = [
      [0, 0],
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ];
    for (let i = 0; i < checks.length; i++) {
      const lx = checks[i][0];
      const lz = checks[i][1];
      const wx = x + lx * cos + lz * sin;
      const wz = z - lx * sin + lz * cos;
      if (!pointInLand(wx, wz)) return false;
      if (isPointInNoBuild(wx, wz)) return false;
    }

    // Mathematically exact 2D OBB-vs-road-segment clearance against ALL ground roads, roundabouts, and elevated flyovers
    const roadClear = obbClearanceFromRoads(x, z, w, d, yaw, true);
    if (roadClear.minClear < minRoadClear) return false;
    if (roadClear.minElevatedClear < 5.2) return false;

    if (nearLandmark(x, z, Math.max(hw, hd) * 0.65)) return false;

    const cand: PlacedOBB = { x, z, hw, hd, cos, sin, rad: Math.hypot(hw, hd) };
    const ex = Math.abs(cos) * hw + Math.abs(sin) * hd + 3;
    const ez = Math.abs(sin) * hw + Math.abs(cos) * hd + 3;
    const minCx = Math.floor((x - ex) / CELL);
    const maxCx = Math.floor((x + ex) / CELL);
    const minCz = Math.floor((z - ez) / CELL);
    const maxCz = Math.floor((z + ez) / CELL);

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const list = grid.get(gKey(cx, cz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          if (obbOverlap(cand, placed[list[k]], 1.8)) return false;
        }
      }
    }

    const idx = placed.length;
    placed.push(cand);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const k = gKey(cx, cz);
        let arr = grid.get(k);
        if (!arr) {
          arr = [];
          grid.set(k, arr);
        }
        arr.push(idx);
      }
    }

    const prof = sampleBuildingProfile(x, z, rnd);
    buildings.push({
      x,
      z,
      w,
      d,
      h: prof.h,
      yaw,
      style: prof.style,
      tint: prof.tint,
      hasPodium: prof.hasPodium,
      archetype: prof.archetype,
    });
    return true;
  }

  // Pass 1: Continuous dense Kowloon streetwall frontage along all ground major & minor roads
  const majorStep = isSoftwareGPU ? 34 : 26;
  const minorStep = isSoftwareGPU ? 42 : 31;

  for (let si = 0; si < ROAD_SEGMENTS.length; si++) {
    const seg = ROAD_SEGMENTS[si];
    if (seg.road.kind === 'highway' || seg.road.kind === 'flyover' || seg.road.kind === 'roundabout' || seg.road.elevated) {
      continue;
    }
    const isMajor = seg.road.major;
    const step = isMajor ? majorStep : minorStep;
    const setback = isMajor ? 5.6 : 4.4;
    const yaw = Math.atan2(-seg.uz, seg.ux);
    // Perpendicular unit vector to segment (pointing right of segment direction)
    const px = -seg.uz;
    const pz = seg.ux;

    for (let dist = 12; dist < seg.len - 12; dist += step) {
      const bx = seg.ax + seg.ux * dist;
      const bz = seg.az + seg.uz * dist;

      for (const side of [-1, 1]) {
        const w = isMajor ? 19 + rnd() * 14 : 15 + rnd() * 11;
        const d = isMajor ? 16 + rnd() * 12 : 14 + rnd() * 10;
        const offset = seg.hw + setback + d * 0.5;
        const cx = bx + px * side * offset;
        const cz = bz + pz * side * offset;
        tryPlaceBuilding(cx, cz, w, d, yaw, isMajor ? 3.8 : 2.9);
      }
    }
  }

  // Pass 2: Interior Kowloon city block skyline fill (populates deep urban canyon behind streets)
  const fillSpacing = isSoftwareGPU ? 115 : 86;
  for (let gx = -3700; gx <= 1780; gx += fillSpacing) {
    for (let gz = -5000; gz <= 550; gz += fillSpacing) {
      const jx = gx + (rnd() - 0.5) * fillSpacing * 0.45;
      const jz = gz + (rnd() - 0.5) * fillSpacing * 0.45;
      if (!pointInLand(jx, jz) || isPointInNoBuild(jx, jz)) continue;
      if (clearanceFromRoads(jx, jz) < 16) continue;
      const w = 24 + rnd() * 20;
      const d = 20 + rnd() * 18;
      // Slight Kowloon grid alignment (Nathan north-northwest or SSP/CSW slant)
      const yaw = jz < -3000 ? 0.58 : 0.12;
      tryPlaceBuilding(jx, jz, w, d, yaw, 5.0);
    }
  }

  // Pass 3: Street Trees, Streetlamps & Continuous Hong Kong Silver-Grey Sidewalk Metal Guardrails
  const trees: TreePlacement[] = [];
  const lamps: LampPlacement[] = [];
  const guardrails: GuardrailPlacement[] = [];
  const treeStep = isSoftwareGPU ? 52 : 30;
  const lampMajorStep = isSoftwareGPU ? 60 : 40;
  const lampMinorStep = isSoftwareGPU ? 82 : 56;
  const guardrailStep = isSoftwareGPU ? 10.5 : 8.1;

  const belishaPts = KOWLOON_BELISHA_CROSSINGS.map((b) => ll(b.lat, b.lon));
  const transitPts = KOWLOON_TRANSIT_PROPS.map((tp) => {
    const [tx, tz] = ll(tp.lat, tp.lon);
    return { x: tx, z: tz, pad: tp.kind === 'kmb_stop' ? 11.5 : tp.kind === 'mtr_exit' ? 9.5 : 5.5 };
  });
  const footbridgePts = KOWLOON_FOOTBRIDGES.map((fb) => ll(fb.lat, fb.lon));

  function nearBelisha(x: number, z: number, pad = 11): boolean {
    for (let i = 0; i < belishaPts.length; i++) {
      const dx = x - belishaPts[i][0];
      const dz = z - belishaPts[i][1];
      if (dx * dx + dz * dz < pad * pad) return true;
    }
    return false;
  }

  function nearTransitOrFootbridge(x: number, z: number, extra = 0): boolean {
    for (let i = 0; i < transitPts.length; i++) {
      const tp = transitPts[i];
      const r = tp.pad + extra;
      const dx = x - tp.x;
      const dz = z - tp.z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    for (let i = 0; i < footbridgePts.length; i++) {
      const r = 13.5 + extra;
      const dx = x - footbridgePts[i][0];
      const dz = z - footbridgePts[i][1];
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  function nearRoundabout(x: number, z: number, pad = 12): boolean {
    for (let i = 0; i < KOWLOON_ROUNDABOUTS.length; i++) {
      const rb = KOWLOON_ROUNDABOUTS[i];
      if (Math.hypot(x - rb.x, z - rb.z) < rb.radius + rb.width * 0.5 + pad) return true;
    }
    return false;
  }

  for (const road of REAL_ROADS) {
    if (road.elevated || road.kind === 'flyover' || road.kind === 'roundabout') continue;

    for (let i = 0; i < road.pts.length - 1; i++) {
      const [ax, az] = road.pts[i];
      const [bx, bz] = road.pts[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 28) continue;
      const ux = dx / len;
      const uz = dz / len;
      // Right-of-segment perpendicular: (-uz, ux)
      const rx = -uz;
      const rz = ux;
      const hw = road.width * 0.5;
      const segYaw = Math.atan2(-uz, ux);

      // Trees along major urban avenues (strictly clear of transit shelters, footbridges & intersections!)
      if (road.major && road.kind !== 'highway') {
        for (let s = 18; s < len - 18; s += treeStep) {
          for (const side of [-1, 1]) {
            const tx = ax + ux * s + rx * side * (hw + 2.8);
            const tz = az + uz * s + rz * side * (hw + 2.8);
            if (!pointInLand(tx, tz)) continue;
            if (isPointOnGroundCarriageway(tx, tz, 1.8, false)) continue;
            if (clearanceFromRoads(tx, tz) < 2.1) continue;
            if (nearIntersection(tx, tz, 14)) continue;
            if (nearRoundabout(tx, tz, 13)) continue;
            if (nearLandmark(tx, tz, 4.5)) continue;
            if (nearTransitOrFootbridge(tx, tz, 1.5)) continue;
            trees.push({
              x: tx,
              z: tz,
              scale: 0.88 + rnd() * 0.34,
              yaw: rnd() * Math.PI * 2,
            });
          }
        }

        // Authentic continuous Hong Kong silver-grey metal pedestrian guardrails along sidewalks
        // Strictly gapped at ALL intersections, cross-streets, Belisha crossings, bus stops & footbridges!
        const panelHalf = 3.85;
        for (let s = 16; s < len - 16; s += guardrailStep) {
          for (const side of [-1, 1]) {
            const gx = ax + ux * s + rx * side * (hw + 0.65);
            const gz = az + uz * s + rz * side * (hw + 0.65);
            const gx0 = gx - ux * panelHalf;
            const gz0 = gz - uz * panelHalf;
            const gx1 = gx + ux * panelHalf;
            const gz1 = gz + uz * panelHalf;
            if (!pointInLand(gx, gz)) continue;
            // Verify entire 7.7m railing bar stays strictly outside ALL ground carriageways!
            if (
              isPointOnGroundCarriageway(gx, gz, 0.45, false) ||
              isPointOnGroundCarriageway(gx0, gz0, 0.45, false) ||
              isPointOnGroundCarriageway(gx1, gz1, 0.45, false)
            ) {
              continue;
            }
            if (
              clearanceFromRoads(gx, gz) < 0.48 ||
              clearanceFromRoads(gx0, gz0) < 0.48 ||
              clearanceFromRoads(gx1, gz1) < 0.48
            ) {
              continue;
            }
            if (
              nearIntersection(gx, gz, 15.5) ||
              nearIntersection(gx0, gz0, 13.5) ||
              nearIntersection(gx1, gz1, 13.5)
            ) {
              continue;
            }
            if (nearRoundabout(gx, gz, 13)) continue;
            if (nearBelisha(gx, gz, 14)) continue;
            if (nearTransitOrFootbridge(gx, gz, 0.5)) continue;
            guardrails.push({ x: gx, z: gz, yaw: segYaw });
          }
        }
      }

      // Streetlamps: major roads on both sides, minor roads on one side
      const lStep = road.major ? lampMajorStep : lampMinorStep;
      const sides = road.major ? [-1, 1] : [1];
      for (let s = 18; s < len - 18; s += lStep) {
        for (const side of sides) {
          const lx = ax + ux * s + rx * side * (hw + 1.25);
          const lz = az + uz * s + rz * side * (hw + 1.25);
          if (!pointInLand(lx, lz)) continue;
          if (isPointOnGroundCarriageway(lx, lz, 0.75, false)) continue;
          if (clearanceFromRoads(lx, lz) < 0.85) continue;
          if (nearIntersection(lx, lz, 11)) continue;
          if (nearTransitOrFootbridge(lx, lz, -2.5)) continue;

          // Arm points inward toward road center: direction = (-rx * side, -rz * side)
          const armDirX = -rx * side;
          const armDirZ = -rz * side;
          const yaw = Math.atan2(-armDirZ, armDirX);
          const armReach = 2.05;
          lamps.push({
            x: lx,
            z: lz,
            yaw,
            headX: lx + armDirX * armReach,
            headY: 7.55,
            headZ: lz + armDirZ * armReach,
          });
        }
      }
    }
  }

  // Lush central island trees inside Mei Foo Roundabout (underneath Kwai Chung Rd Flyover!)
  for (const rb of KOWLOON_ROUNDABOUTS) {
    const ringCount = isSoftwareGPU ? 6 : 10;
    for (let k = 0; k < ringCount; k++) {
      const a = (k / ringCount) * Math.PI * 2;
      const rad = rb.islandRadius * (0.45 + (k % 2) * 0.25);
      trees.push({
        x: rb.x + Math.cos(a) * rad,
        z: rb.z + Math.sin(a) * rad,
        scale: 0.78 + rnd() * 0.22,
        yaw: rnd() * Math.PI * 2,
      });
    }
  }

  // Park tree groves across all Kowloon parks & hills (keeping court/pool/pavilion clearings open!)
  const parkDensity = isSoftwareGPU ? 28 : 19;
  const parkClearCenters: [number, number, number][] = [
    [...ll(22.3010, 114.1708), 34], // Kowloon Park swimming pool & tennis court clearing
    [...ll(22.3266, 114.1554), 24], // Nam Cheong Park central playground & lawn clearing
    [...ll(22.3366, 114.1347), 24], // Lai Chi Kok Park Lingnan pond & pavilion clearing
    [...ll(22.3114, 114.1743), 24], // King's Park central pavilion & pitch clearing
  ];
  for (const zone of PARK_ZONES) {
    if (zone.kind === 'stadium' || zone.id === 'hing_wah_playground' || zone.id === 'csw_playground') continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [px, pz] of zone.poly) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    for (let x = minX + 10; x < maxX - 10; x += parkDensity) {
      for (let z = minZ + 10; z < maxZ - 10; z += parkDensity) {
        const tx = x + (rnd() - 0.5) * parkDensity * 0.65;
        const tz = z + (rnd() - 0.5) * parkDensity * 0.65;
        if (!pointInPolygon(tx, tz, zone.poly)) continue;
        if (!pointInLand(tx, tz)) continue;
        if (clearanceFromRoads(tx, tz) < 4.0) continue;
        if (nearLandmark(tx, tz, 5)) continue;
        let inClearing = false;
        for (let ci = 0; ci < parkClearCenters.length; ci++) {
          const [cx, cz, cr] = parkClearCenters[ci];
          if ((tx - cx) * (tx - cx) + (tz - cz) * (tz - cz) < cr * cr) {
            inClearing = true;
            break;
          }
        }
        if (inClearing) continue;
        trees.push({
          x: tx,
          z: tz,
          scale: 1.0 + rnd() * 0.55,
          yaw: rnd() * Math.PI * 2,
        });
      }
    }
  }

  return { buildings, trees, lamps, guardrails };
}
