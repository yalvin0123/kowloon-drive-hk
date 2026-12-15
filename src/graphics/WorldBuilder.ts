import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { generateCityLayout } from '../data/cityLayout';
import {
  isPointOnGroundCarriageway,
  KOWLOON_BELISHA_CROSSINGS,
  KOWLOON_CHEVRON_SPLITTERS,
  KOWLOON_FOOTBRIDGES,
  KOWLOON_GANTRY_SIGNS,
  KOWLOON_LAND_POLY,
  KOWLOON_ROADSIDE_SIGNS,
  KOWLOON_ROUNDABOUTS,
  KOWLOON_SLOW_MARKINGS,
  KOWLOON_SPEED_CAMERAS,
  KOWLOON_TRANSIT_PROPS,
  ll,
  MEIFOO_RBT_ENTRIES,
  nearestGroundRoadSegment,
  obbClearanceFromRoads,
  PARK_ZONES,
  pointToSegDist,
  REAL_INTERSECTIONS,
  REAL_ROADS,
  ROAD_SEGMENTS,
  snapPropToSidewalk,
} from '../data/kowloonMap';
import { CollisionWorld } from '../physics/CollisionWorld';
import type {
  BuildingFootprint,
  FacadeStyleName,
  FilterArrowState,
  LightPreset,
  PedestrianSignalState,
  RoadDef,
  SignalPhase,
  TrafficLightController,
  TrafficSignalLensSlot,
} from '../types';
import { buildDetailedInfrastructure } from './InfrastructureBuilder';
import {
  createAsphaltTextures,
  createChevronBoardTexture,
  createExpresswayAsphaltTextures,
  createFacadeTextureSet,
  createFilterArrowTexture,
  createGlowHaloTexture,
  createGraniteKerbTextures,
  createGrassTexture,
  createHelipadTexture,
  createHKSignboardTexture,
  createJunctionAsphaltTextures,
  createLeafTexture,
  createLookLeftRightTexture,
  createMedianConcreteTextures,
  createMedianHedgeTexture,
  createMicroAsphaltDetailTexture,
  createMinorRoadTextures,
  createNeonSignTexture,
  createPedestrianFigureTexture,
  createRoadStopLineTexture,
  createRoofTexture,
  createRoundaboutAsphaltTextures,
  createSidewalkTextures,
  createSlowMarkingTexture,
  createSpeedLimitTexture,
  createTactilePavingTexture,
  createTransitSignTexture,
  createTurnProhibitionTexture,
  createWaterNormalTexture,
  createYellowBoxTextures,
  createYellowSignalCrossingTexture,
  createZebraCrossingTexture,
  createZigZagLinesTexture,
  type PBRTextureSet,
} from './Textures';

export interface KowloonWorld {
  collisionWorld: CollisionWorld;
  buildings: BuildingFootprint[];
  trafficLights: TrafficLightController[];
  waterMesh: THREE.Mesh;
  updateWorld: (simTime: number, playerX: number, playerZ: number) => void;
  setLightingMode: (preset: LightPreset) => void;
}

const SIGNAL_CYCLE = 28.0;

function signalStateAt(
  t: number,
  hasFilter: boolean,
): { phase: SignalPhase; filter: FilterArrowState; ped: PedestrianSignalState } {
  const m = ((t % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  let phase: SignalPhase;
  let filter: FilterArrowState = 'off';
  let ped: PedestrianSignalState = 'red_stand';

  if (m < 10.5) {
    phase = 'green';
    if (hasFilter && m < 5.2) {
      filter = 'left';
    }
  } else if (m < 12.8) {
    phase = 'amber';
  } else if (m < 26.2) {
    phase = 'red';
    // Synchronized HK pedestrian green man -> flashing green man clearance while cross-traffic is stopped
    if (m >= 13.5 && m < 21.8) {
      ped = 'green_walk';
    } else if (m >= 21.8 && m < 25.4) {
      ped = 'green_flash';
    }
  } else {
    phase = 'red_amber'; // Authentic Hong Kong Red+Amber pre-green transitional phase
  }
  return { phase, filter, ped };
}

interface RawBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
}

function makeRawBuffers(): RawBuffers {
  return { pos: [], norm: [], uv: [], col: [] };
}

function buffersToGeometry(b: RawBuffers, withColor = true): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
  if (withColor && b.col.length > 0) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  }
  geo.computeBoundingSphere();
  return geo;
}

function pushQuad(
  buf: RawBuffers,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  n: [number, number, number],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  cBot: [number, number, number],
  cTop: [number, number, number],
): void {
  // Triangle 1: p0, p1, p2; Triangle 2: p0, p2, p3 (CCW outward)
  buf.pos.push(
    p0[0], p0[1], p0[2],
    p1[0], p1[1], p1[2],
    p2[0], p2[1], p2[2],
    p0[0], p0[1], p0[2],
    p2[0], p2[1], p2[2],
    p3[0], p3[1], p3[2],
  );
  for (let i = 0; i < 6; i++) buf.norm.push(n[0], n[1], n[2]);
  buf.uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
  buf.col.push(
    cBot[0], cBot[1], cBot[2],
    cBot[0], cBot[1], cBot[2],
    cTop[0], cTop[1], cTop[2],
    cBot[0], cBot[1], cBot[2],
    cTop[0], cTop[1], cTop[2],
    cTop[0], cTop[1], cTop[2],
  );
}

/**
 * Appends an oriented architectural box (walls with ground-contact AO band + separate roof)
 * directly into merged chunk vertex arrays for ultra-fast draw calls.
 */
function appendBuildingBox(
  wallBuf: RawBuffers,
  roofBuf: RawBuffers,
  x: number,
  z: number,
  w: number,
  d: number,
  y0: number,
  y1: number,
  yaw: number,
  tintHex: number,
  uTileW: number,
  vTileH: number,
  applyGroundAO: boolean,
): void {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const tr = ((tintHex >> 16) & 255) / 255;
  const tg = ((tintHex >> 8) & 255) / 255;
  const tb = (tintHex & 255) / 255;

  const toW = (lx: number, y: number, lz: number): [number, number, number] => [
    x + lx * cos + lz * sin,
    y,
    z - lx * sin + lz * cos,
  ];
  const nToW = (nlx: number, nlz: number): [number, number, number] => [
    nlx * cos + nlz * sin,
    0,
    -nlx * sin + nlz * cos,
  ];

  // Split lower 10m band when touching ground so contact AO hugs street level crisply
  const h = y1 - y0;
  const splitY = applyGroundAO && y0 < 1.0 && h > 13.0 ? y0 + 10.0 : -1;
  const bands: [number, number, number, number][] =
    splitY > 0
      ? [
          [y0, splitY, 0.58, 0.96],
          [splitY, y1, 0.96, 1.0],
        ]
      : [[y0, y1, applyGroundAO && y0 < 1.0 ? 0.62 : 0.94, 1.0]];

  const repW = Math.max(1, Math.round(w / uTileW));
  const repD = Math.max(1, Math.round(d / uTileW));

  const nFront = nToW(0, 1);
  const nBack = nToW(0, -1);
  const nRight = nToW(1, 0);
  const nLeft = nToW(-1, 0);

  for (const [by0, by1, ao0, ao1] of bands) {
    const v0 = (by0 - y0) / vTileH;
    const v1 = (by1 - y0) / vTileH;
    const c0: [number, number, number] = [tr * ao0, tg * ao0, tb * ao0];
    const c1: [number, number, number] = [tr * ao1, tg * ao1, tb * ao1];

    // +Z Front
    pushQuad(wallBuf, toW(-hw, by0, hd), toW(hw, by0, hd), toW(hw, by1, hd), toW(-hw, by1, hd), nFront, 0, v0, repW, v1, c0, c1);
    // -Z Back
    pushQuad(wallBuf, toW(hw, by0, -hd), toW(-hw, by0, -hd), toW(-hw, by1, -hd), toW(hw, by1, -hd), nBack, 0, v0, repW, v1, c0, c1);
    // +X Right
    pushQuad(wallBuf, toW(hw, by0, hd), toW(hw, by0, -hd), toW(hw, by1, -hd), toW(hw, by1, hd), nRight, 0, v0, repD, v1, c0, c1);
    // -X Left
    pushQuad(wallBuf, toW(-hw, by0, -hd), toW(-hw, by0, hd), toW(-hw, by1, hd), toW(-hw, by1, -hd), nLeft, 0, v0, repD, v1, c0, c1);
  }

  // Roof cap (+Y)
  const cRoof: [number, number, number] = [tr * 0.92, tg * 0.92, tb * 0.92];
  pushQuad(
    roofBuf,
    toW(-hw, y1, hd),
    toW(hw, y1, hd),
    toW(hw, y1, -hd),
    toW(-hw, y1, -hd),
    [0, 1, 0],
    0,
    0,
    Math.max(1, w / 16),
    Math.max(1, d / 16),
    cRoof,
    cRoof,
  );
}

/**
 * Builds a flat polygonal mesh in the XZ plane from world (x, z) vertices with uniform meter UV tiling.
 */
function buildXZPolygonGeometry(poly: [number, number][], uvScale = 16): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < poly.length; i++) {
    const [wx, wz] = poly[i];
    if (i === 0) shape.moveTo(wx, -wz);
    else shape.lineTo(wx, -wz);
  }
  shape.closePath();

  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, pos.getX(i) / uvScale, pos.getZ(i) / uvScale);
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/**
 * Appends a continuous mitered road ribbon along a polyline into a merged geometry buffer.
 * Supports per-vertex elevations for grade-separated Hong Kong flyovers & ramps,
 * plus reinforced concrete box-girder undersides and Jersey parapet barriers.
 */
function appendRoadRibbon(
  buf: RawBuffers,
  curbBuf: RawBuffers | null,
  viaductBuf: RawBuffers | null,
  road: RoadDef,
  y: number,
  tileLen: number,
): void {
  const pts = road.pts;
  if (pts.length < 2) return;
  const hw = road.width * 0.5;
  const n = pts.length;
  const isClosed =
    road.isRoundabout === true &&
    Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 1.0;

  const segNx: number[] = [];
  const segNz: number[] = [];
  const cumDist: number[] = [0];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dz = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dz) || 1;
    // Right perpendicular of (dx/len, dz/len) is (-dz/len, dx/len)
    segNx.push(-dz / len);
    segNz.push(dx / len);
    cumDist.push(cumDist[i] + len);
  }

  const leftPts: [number, number][] = [];
  const rightPts: [number, number][] = [];
  const elevs: number[] = [];

  for (let i = 0; i < n; i++) {
    elevs.push(road.elevations ? (road.elevations[i] ?? y) : y);
    let ox: number;
    let oz: number;
    if (isClosed && (i === 0 || i === n - 1)) {
      let mx = segNx[n - 2] + segNx[0];
      let mz = segNz[n - 2] + segNz[0];
      const ml = Math.hypot(mx, mz) || 1;
      mx /= ml;
      mz /= ml;
      const denom = Math.max(0.65, mx * segNx[0] + mz * segNz[0]);
      const scale = Math.min(hw * 1.4, hw / denom);
      ox = mx * scale;
      oz = mz * scale;
    } else if (i === 0) {
      ox = segNx[0] * hw;
      oz = segNz[0] * hw;
    } else if (i === n - 1) {
      ox = segNx[n - 2] * hw;
      oz = segNz[n - 2] * hw;
    } else {
      let mx = segNx[i - 1] + segNx[i];
      let mz = segNz[i - 1] + segNz[i];
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-4) {
        ox = segNx[i] * hw;
        oz = segNz[i] * hw;
      } else {
        mx /= ml;
        mz /= ml;
        const denom = Math.max(0.58, mx * segNx[i] + mz * segNz[i]);
        const scale = Math.min(hw * 1.65, hw / denom);
        ox = mx * scale;
        oz = mz * scale;
      }
    }
    leftPts.push([pts[i][0] - ox, pts[i][1] - oz]);
    rightPts.push([pts[i][0] + ox, pts[i][1] + oz]);
  }

  const white: [number, number, number] = [1, 1, 1];
  const concTop: [number, number, number] = [0.78, 0.77, 0.75];
  const concSide: [number, number, number] = [0.64, 0.64, 0.62];
  const concDark: [number, number, number] = [0.46, 0.47, 0.49];

  for (let i = 0; i < n - 1; i++) {
    const segLen = cumDist[i + 1] - cumDist[i];
    const subSteps = Math.max(1, Math.ceil(segLen / 28));
    const y0 = elevs[i];
    const y1 = elevs[i + 1];
    const l0x = leftPts[i][0], l0z = leftPts[i][1];
    const r0x = rightPts[i][0], r0z = rightPts[i][1];
    const l1x = leftPts[i + 1][0], l1z = leftPts[i + 1][1];
    const r1x = rightPts[i + 1][0], r1z = rightPts[i + 1][1];

    for (let s = 0; s < subSteps; s++) {
      const t0 = s / subSteps;
      const t1 = (s + 1) / subSteps;
      const sv0 = (cumDist[i] + segLen * t0) / tileLen;
      const sv1 = (cumDist[i] + segLen * t1) / tileLen;
      const sy0 = y0 + (y1 - y0) * t0;
      const sy1 = y0 + (y1 - y0) * t1;

      pushQuad(
        buf,
        [l0x + (l1x - l0x) * t0, sy0, l0z + (l1z - l0z) * t0],
        [r0x + (r1x - r0x) * t0, sy0, r0z + (r1z - r0z) * t0],
        [r0x + (r1x - r0x) * t1, sy1, r0z + (r1z - r0z) * t1],
        [l0x + (l1x - l0x) * t1, sy1, l0z + (l1z - l0z) * t1],
        [0, 1, 0],
        0,
        sv0,
        1,
        sv1,
        white,
        white,
      );
    }

    // Concrete box-girder underside & Jersey parapet barriers for elevated HK flyovers
    if (viaductBuf && road.elevated && (y0 > 0.4 || y1 > 0.4)) {
      const deckThick = 1.25;
      const wallH = 1.05;
      const b0 = Math.max(0.02, y0 - deckThick);
      const b1 = Math.max(0.02, y1 - deckThick);
      const t0 = y0 + wallH;
      const t1 = y1 + wallH;

      const l0x = leftPts[i][0], l0z = leftPts[i][1];
      const l1x = leftPts[i + 1][0], l1z = leftPts[i + 1][1];
      const r0x = rightPts[i][0], r0z = rightPts[i][1];
      const r1x = rightPts[i + 1][0], r1z = rightPts[i + 1][1];
      const nx = segNx[i];
      const nz = segNz[i];

      // Deck underside (facing -Y)
      pushQuad(
        viaductBuf,
        [rightPts[i][0], b0, rightPts[i][1]],
        [leftPts[i][0], b0, leftPts[i][1]],
        [leftPts[i + 1][0], b1, leftPts[i + 1][1]],
        [rightPts[i + 1][0], b1, rightPts[i + 1][1]],
        [0, -1, 0],
        0, 0, 1, 1,
        concDark, concDark,
      );

      // Left outer parapet + deck fascia wall (outward normal -nx, -nz)
      pushQuad(
        viaductBuf,
        [l1x, b1, l1z],
        [l0x, b0, l0z],
        [l0x, t0, l0z],
        [l1x, t1, l1z],
        [-nx, 0, -nz],
        0, 0, 1, 1,
        concSide, concTop,
      );
      // Left inner parapet face (facing traffic +nx, +nz)
      pushQuad(
        viaductBuf,
        [l0x, y0, l0z],
        [l1x, y1, l1z],
        [l1x, t1, l1z],
        [l0x, t0, l0z],
        [nx, 0, nz],
        0, 0, 1, 1,
        concSide, concTop,
      );

      // Right outer parapet + deck fascia wall (outward normal +nx, +nz)
      pushQuad(
        viaductBuf,
        [r0x, b0, r0z],
        [r1x, b1, r1z],
        [r1x, t1, r1z],
        [r0x, t0, r0z],
        [nx, 0, nz],
        0, 0, 1, 1,
        concSide, concTop,
      );
      // Right inner parapet face (facing traffic -nx, -nz)
      pushQuad(
        viaductBuf,
        [r1x, y1, r1z],
        [r0x, y0, r0z],
        [r0x, t0, r0z],
        [r1x, t1, r1z],
        [-nx, 0, -nz],
        0, 0, 1, 1,
        concSide, concTop,
      );

      // Continuous Precast Concrete New Jersey Central Median Barrier along elevated flyover centerline
      if (y0 > 1.8 && y1 > 1.8) {
        const c0x = pts[i][0], c0z = pts[i][1];
        const c1x = pts[i + 1][0], c1z = pts[i + 1][1];
        const bW = 0.38;
        const topW = 0.17;
        const mH = 0.90;
        const mt0 = y0 + mH;
        const mt1 = y1 + mH;

        // Left sloped concrete face (facing left carriageway -nx, -nz)
        pushQuad(
          viaductBuf,
          [c1x - nx * bW, y1, c1z - nz * bW],
          [c0x - nx * bW, y0, c0z - nz * bW],
          [c0x - nx * topW, mt0, c0z - nz * topW],
          [c1x - nx * topW, mt1, c1z - nz * topW],
          [-nx, 0.22, -nz],
          0, 0, 1, 1,
          concSide, concTop,
        );
        // Right sloped concrete face (facing right carriageway +nx, +nz)
        pushQuad(
          viaductBuf,
          [c0x + nx * bW, y0, c0z + nz * bW],
          [c1x + nx * bW, y1, c1z + nz * bW],
          [c1x + nx * topW, mt1, c1z + nz * topW],
          [c0x + nx * topW, mt0, c0z + nz * topW],
          [nx, 0.22, nz],
          0, 0, 1, 1,
          concSide, concTop,
        );
        // Top concrete cap of Jersey barrier
        pushQuad(
          viaductBuf,
          [c0x - nx * topW, mt0, c0z - nz * topW],
          [c0x + nx * topW, mt0, c0z + nz * topW],
          [c1x + nx * topW, mt1, c1z + nz * topW],
          [c1x - nx * topW, mt1, c1z - nz * topW],
          [0, 1, 0],
          0, 0, 1, 1,
          concTop, concTop,
        );
      }
    }

    // 3D Raised Hong Kong Cut-Granite Kerbs (vertical riser wall + chamfered top cap along ALL ground roads!)
    if (curbBuf && !road.elevated && !road.isRoundabout) {
      const segLen = cumDist[i + 1] - cumDist[i];
      const minLen = road.major ? 22 : 18;
      if (segLen > minLen) {
        const trimDist = Math.min(road.major ? 10.0 : 6.2, segLen * 0.24);
        const trim = trimDist / segLen;
        const kerbLen = segLen - trimDist * 2;
        const uKerb = Math.max(1, kerbLen / 4.0);
        const [ax, az] = pts[i];
        const [bx, bz] = pts[i + 1];
        const nx = segNx[i];
        const nz = segNz[i];
        const pAx = ax + (bx - ax) * trim;
        const pAz = az + (bz - az) * trim;
        const pBx = ax + (bx - ax) * (1 - trim);
        const pBz = az + (bz - az) * (1 - trim);

        for (const side of [-1, 1]) {
          const inOff = (hw + 0.02) * side;
          const outOff = (hw + (road.major ? 0.44 : 0.34)) * side;
          const cyBot = y - 0.02;
          const cyTop = y + (road.major ? 0.16 : 0.14);
          const aInTop: [number, number, number] = [pAx + nx * inOff, cyTop, pAz + nz * inOff];
          const bInTop: [number, number, number] = [pBx + nx * inOff, cyTop, pBz + nz * inOff];
          const aInBot: [number, number, number] = [pAx + nx * inOff, cyBot, pAz + nz * inOff];
          const bInBot: [number, number, number] = [pBx + nx * inOff, cyBot, pBz + nz * inOff];
          const aOutTop: [number, number, number] = [pAx + nx * outOff, cyTop, pAz + nz * outOff];
          const bOutTop: [number, number, number] = [pBx + nx * outOff, cyTop, pBz + nz * outOff];
          if (side > 0) {
            pushQuad(curbBuf, aInTop, aOutTop, bOutTop, bInTop, [0, 1, 0], 0, 0, uKerb, 0.35, white, white);
            pushQuad(curbBuf, bInBot, aInBot, aInTop, bInTop, [-nx, 0, -nz], 0, 1, uKerb, 0, concSide, concTop);
          } else {
            pushQuad(curbBuf, aOutTop, aInTop, bInTop, bOutTop, [0, 1, 0], 0, 0, uKerb, 0.35, white, white);
            pushQuad(curbBuf, aInBot, bInBot, bInTop, aInTop, [nx, 0, nz], 0, 1, uKerb, 0, concSide, concTop);
          }
        }
      }
    }
  }
}

/**
 * Builds a displaced subtropical Hong Kong mountain terrain mesh with height-shaded vertex colors.
 */
function buildMountainRangeMesh(
  centerX: number,
  centerZ: number,
  sizeX: number,
  sizeZ: number,
  segsX: number,
  segsZ: number,
  peaks: [number, number, number, number][],
  baseY: number,
  waterfrontZCutoff?: { zMin: number; zMax: number; flatY: number },
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(sizeX, sizeZ, segsX, segsZ);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + centerX;
    const wz = pos.getZ(i) + centerZ;
    let h = 0;
    for (let k = 0; k < peaks.length; k++) {
      const [px, pz, ph, pr] = peaks[k];
      const r = Math.hypot(wx - px, wz - pz);
      if (r < pr) {
        const contrib = ph * Math.pow(Math.max(0, 1 - r / pr), 1.68);
        // Smooth union of overlapping peaks
        h = Math.max(h, contrib) + Math.min(h, contrib) * 0.22;
      }
    }
    // Subtle natural ridgeline undulation
    if (h > 4) {
      h += (Math.sin(wx * 0.0045) * Math.cos(wz * 0.0048) * 14 + Math.sin((wx + wz) * 0.011) * 6) * Math.min(1, h / 80);
    }

    let finalY = baseY + h;
    if (waterfrontZCutoff && wz >= waterfrontZCutoff.zMin && wz <= waterfrontZCutoff.zMax && h < 22) {
      finalY = Math.max(waterfrontZCutoff.flatY, finalY);
    }
    pos.setY(i, finalY);

    // Subtropical Hong Kong hillside foliage palette (emerald valleys -> olive slopes -> granite peaks)
    const t = Math.max(0, Math.min(1, h / 460));
    let cr: number, cg: number, cb: number;
    if (finalY < 3.5) {
      // Coastal rock / urban apron
      cr = 0.42; cg = 0.44; cb = 0.42;
    } else if (t < 0.65) {
      const f = t / 0.65;
      cr = 0.16 + f * 0.12;
      cg = 0.30 + f * 0.11;
      cb = 0.19 + f * 0.06;
    } else {
      const f = (t - 0.65) / 0.35;
      cr = 0.28 + f * 0.20;
      cg = 0.41 + f * 0.09;
      cb = 0.25 + f * 0.18;
    }
    colors[i * 3] = cr;
    colors[i * 3 + 1] = cg;
    colors[i * 3 + 2] = cb;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.02,
    envMapIntensity: 0.55,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(centerX, 0, centerZ);
  return mesh;
}

export function buildKowloonWorld(scene: THREE.Scene, isSoftwareGPU: boolean): KowloonWorld {
  const collisionWorld = new CollisionWorld();
  collisionWorld.setLandPolygon(KOWLOON_LAND_POLY, 3.2);

  const city = generateCityLayout(isSoftwareGPU);
  const buildings: BuildingFootprint[] = [...city.buildings];
  const trafficLights: TrafficLightController[] = [];

  const facadeEmissiveMats: THREE.MeshStandardMaterial[] = [];
  const neonMats: THREE.MeshStandardMaterial[] = [];
  const gantrySignMats: THREE.MeshStandardMaterial[] = [];
  let activePreset: LightPreset = 'day';

  // Shared PBR texture sets (authentic HK Transport Department surfaces & markings — ZERO bus lanes!)
  const asphalt = createAsphaltTextures();
  const expresswayAsphalt = createExpresswayAsphaltTextures();
  const roundaboutAsphalt = createRoundaboutAsphaltTextures();
  const minorAsphaltDouble = createMinorRoadTextures(false);
  const minorAsphaltSingle = createMinorRoadTextures(true);
  const junctionAsphalt = createJunctionAsphaltTextures();
  const microAsphaltTex = createMicroAsphaltDetailTexture();
  const medianConcrete = createMedianConcreteTextures();
  const medianHedgeTex = createMedianHedgeTexture();
  const yellowBoxTex = createYellowBoxTextures();
  const yellowSignalCrossTex = createYellowSignalCrossingTexture();
  const lookLeftTex = createLookLeftRightTexture('left');
  const lookRightTex = createLookLeftRightTexture('right');
  const zebraTex = createZebraCrossingTexture();
  const zigZagTex = createZigZagLinesTexture();
  const tactileTex = createTactilePavingTexture();
  const slowWhiteTex = createSlowMarkingTexture('white');
  const slowYellowTex = createSlowMarkingTexture('yellow');
  const filterArrowTex = createFilterArrowTexture('left');
  const pedRedTex = createPedestrianFigureTexture(false);
  const pedGreenTex = createPedestrianFigureTexture(true);
  const sidewalk = createSidewalkTextures();
  const graniteKerb = createGraniteKerbTextures();
  const stopLineTex = createRoadStopLineTexture();
  const roofTex = createRoofTexture();
  const grassTex = createGrassTexture();
  const leafTex = createLeafTexture();
  const glowHaloTex = createGlowHaloTexture();
  const waterNormalTex = createWaterNormalTexture();
  const belishaBeaconMats: THREE.MeshStandardMaterial[] = [];
  const footbridgeLightMats: THREE.MeshStandardMaterial[] = [];

  const facadeSets: Record<FacadeStyleName, PBRTextureSet> = {
    glass: createFacadeTextureSet('glass'),
    goldglass: createFacadeTextureSet('goldglass'),
    tonglau: createFacadeTextureSet('tonglau'),
    peninsula: createFacadeTextureSet('peninsula'),
    podium: createFacadeTextureSet('podium'),
    clockbrick: createFacadeTextureSet('clockbrick'),
    highrise: createFacadeTextureSet('highrise'),
    industrial: createFacadeTextureSet('industrial'),
    brick: createFacadeTextureSet('brick'),
    school: createFacadeTextureSet('school'),
  };

  // Shared chunked building materials (PBR albedo + Sobel normalMap + roughness/metalness + PMREM sky reflections!)
  const chunkFacadeMats = {} as Record<FacadeStyleName, THREE.MeshStandardMaterial>;
  for (const style of Object.keys(facadeSets) as FacadeStyleName[]) {
    const base = facadeSets[style];
    const isCurtain = style === 'glass' || style === 'goldglass';
    const mat = new THREE.MeshStandardMaterial({
      map: base.map,
      normalMap: base.normalMap,
      normalScale: new THREE.Vector2(isCurtain ? 0.45 : 0.72, isCurtain ? 0.45 : 0.72),
      roughnessMap: base.roughnessMap,
      metalnessMap: base.metalnessMap,
      emissive: new THREE.Color(style === 'goldglass' ? 0xffd58a : 0xffe4b5),
      emissiveMap: base.emissiveMap,
      emissiveIntensity: 0.0, // Strict daylight rule: zero emissive windows in daylight
      metalness: isCurtain ? 0.72 : 0.46,
      roughness: isCurtain ? 0.34 : 0.78,
      envMapIntensity: isCurtain ? 2.15 : 1.45,
      vertexColors: true,
    });
    chunkFacadeMats[style] = mat;
    facadeEmissiveMats.push(mat);
  }

  // Helper for landmark materials without vertexColors (custom UV repeats)
  const landmarkMatCache = new Map<string, THREE.MeshStandardMaterial>();
  function getLandmarkFacadeMat(style: FacadeStyleName, repX: number, repY: number): THREE.MeshStandardMaterial {
    const key = `${style}_${repX}_${repY}`;
    const existing = landmarkMatCache.get(key);
    if (existing) return existing;
    const base = facadeSets[style];
    const cloneRep = (t?: THREE.CanvasTexture) => {
      if (!t) return undefined;
      const c = t.clone();
      c.repeat.set(repX, repY);
      c.needsUpdate = true;
      return c;
    };
    const isCurtain = style === 'glass' || style === 'goldglass';
    const mat = new THREE.MeshStandardMaterial({
      map: cloneRep(base.map),
      normalMap: cloneRep(base.normalMap),
      normalScale: new THREE.Vector2(isCurtain ? 0.45 : 0.72, isCurtain ? 0.45 : 0.72),
      roughnessMap: cloneRep(base.roughnessMap),
      metalnessMap: cloneRep(base.metalnessMap),
      emissive: new THREE.Color(style === 'goldglass' ? 0xffd58a : 0xffe4b5),
      emissiveMap: cloneRep(base.emissiveMap),
      emissiveIntensity: 0.0,
      metalness: isCurtain ? 0.72 : 0.46,
      roughness: isCurtain ? 0.34 : 0.78,
      envMapIntensity: isCurtain ? 2.15 : 1.45,
    });
    facadeEmissiveMats.push(mat);
    landmarkMatCache.set(key, mat);
    return mat;
  }

  // =========================================================================
  // 1. REAL KOWLOON PENINSULA LAND POLYGON, SEAWALL & ANIMATED VICTORIA HARBOUR
  // =========================================================================
  const groundMat = new THREE.MeshStandardMaterial({
    map: sidewalk.map,
    normalMap: sidewalk.normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughness: 0.88,
    metalness: 0.03,
    envMapIntensity: 0.72,
  });
  const landGeo = buildXZPolygonGeometry(KOWLOON_LAND_POLY, 3.8);
  const landMesh = new THREE.Mesh(landGeo, groundMat);
  landMesh.position.y = -0.02;
  landMesh.receiveShadow = true;
  scene.add(landMesh);

  // Continuous Concrete Seawall Skirt around entire Kowloon coastline
  {
    const wallBuf = makeRawBuffers();
    const white: [number, number, number] = [0.92, 0.91, 0.88];
    const dark: [number, number, number] = [0.52, 0.54, 0.56];
    for (let i = 0; i < KOWLOON_LAND_POLY.length; i++) {
      const [ax, az] = KOWLOON_LAND_POLY[i];
      const [bx, bz] = KOWLOON_LAND_POLY[(i + 1) % KOWLOON_LAND_POLY.length];
      const len = Math.hypot(bx - ax, bz - az) || 1;
      const nx = (bz - az) / len;
      const nz = -(bx - ax) / len;
      pushQuad(
        wallBuf,
        [ax, -2.2, az],
        [bx, -2.2, bz],
        [bx, 0.18, bz],
        [ax, 0.18, az],
        [nx, 0, nz],
        0,
        0,
        len / 8,
        1,
        dark,
        white,
      );
    }
    const seawallMat = new THREE.MeshStandardMaterial({
      color: 0x9b9890,
      roughness: 0.88,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    const seawallMesh = new THREE.Mesh(buffersToGeometry(wallBuf, true), seawallMat);
    seawallMesh.receiveShadow = true;
    scene.add(seawallMesh);
  }

  // Vast Reflective Victoria Harbour & West Harbour Water Plane with Animated Ripple Normals
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x0a3954,
    normalMap: waterNormalTex,
    normalScale: new THREE.Vector2(0.52, 0.52),
    roughness: 0.10,
    metalness: 0.42,
    envMapIntensity: 2.35,
  });
  const waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000, 1, 1), waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(-500, -1.45, -800);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // Flush Kowloon Parks & Sports Grounds
  const parkMat = new THREE.MeshStandardMaterial({
    map: grassTex,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.55,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  for (const zone of PARK_ZONES) {
    const pGeo = buildXZPolygonGeometry(zone.poly, 24);
    const pMesh = new THREE.Mesh(pGeo, parkMat);
    pMesh.position.y = 0.016;
    pMesh.receiveShadow = true;
    scene.add(pMesh);
  }

  // =========================================================================
  // 2. CONTINUOUS MULTI-SURFACE HK ROAD NETWORK, CENTRAL GREENERY MEDIANS,
  //    OBSTRUCTION-FREE FLYOVERS, ROUNDABOUTS & MARKINGS (ZERO BUS LANES!)
  // =========================================================================
  const majorRoadBuf = makeRawBuffers();
  const expressRoadBuf = makeRawBuffers();
  const roundaboutRoadBuf = makeRawBuffers();
  const minorDoubleBuf = makeRawBuffers();
  const minorSingleBuf = makeRawBuffers();
  const curbBuf = makeRawBuffers();
  const viaductBuf = makeRawBuffers();

  for (const road of REAL_ROADS) {
    if (road.isRoundabout) {
      appendRoadRibbon(roundaboutRoadBuf, null, null, road, 0.056, 15);
    } else if (road.kind === 'flyover' || road.kind === 'highway') {
      appendRoadRibbon(expressRoadBuf, null, road.elevated ? viaductBuf : null, road, 0.056, 20);
    } else if (road.major) {
      appendRoadRibbon(majorRoadBuf, curbBuf, null, road, 0.052, 16);
    } else if (road.curbRestriction === 'single_yellow') {
      appendRoadRibbon(minorSingleBuf, curbBuf, null, road, 0.044, 14);
    } else {
      appendRoadRibbon(minorDoubleBuf, curbBuf, null, road, 0.044, 14);
    }
  }

  /**
   * Injects ultra-fine, 1:1 unstretched world-space micro-asphalt aggregate (~4mm mineral grains,
   * >55,000 tiny stones/m²) into any road MeshStandardMaterial with smooth distance fade (zero moiré!).
   */
  const applyMicroAsphaltDetail = (mat: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uMicroAsphalt = { value: microAsphaltTex };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vRoadWorldPos;')
        .replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvRoadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform sampler2D uMicroAsphalt;\nvarying vec3 vRoadWorldPos;',
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float roadCamDist = distance(cameraPosition, vRoadWorldPos);
          float microFade = 1.0 - smoothstep(10.0, 56.0, roadCamDist);
          if (microFade > 0.01) {
            vec2 microSample = texture2D(uMicroAsphalt, vRoadWorldPos.xz * 0.92).rg;
            float baseLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            // Full crisp mineral grain on tarmac; lighter subtle aggregate peeking through painted yellow/white lines
            float paintMask = mix(1.0, 0.30, smoothstep(0.32, 0.58, baseLuma));
            float grainFactor = 1.0 + (microSample.r - 0.5) * 0.52 * microFade * paintMask;
            diffuseColor.rgb *= grainFactor;
            // Subtle sunlit quartz micro-sparkle flecks
            diffuseColor.rgb += vec3(microSample.g * 0.028 * microFade * paintMask);
          }`,
        );
    };
    mat.customProgramCacheKey = () => 'hk-micro-asphalt-v2';
    return mat;
  };

  const makeRoadMat = (tex: PBRTextureSet, polyOff: number) =>
    applyMicroAsphaltDetail(
      new THREE.MeshStandardMaterial({
        map: tex.map,
        normalMap: tex.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: tex.roughnessMap,
        roughness: 0.92,
        metalness: 0.03,
        envMapIntensity: 0.82,
        polygonOffset: true,
        polygonOffsetFactor: polyOff,
        polygonOffsetUnits: polyOff,
      }),
    );

  const addRoadLayer = (buf: RawBuffers, tex: PBRTextureSet, polyOff: number) => {
    if (buf.pos.length === 0) return;
    const m = new THREE.Mesh(buffersToGeometry(buf, false), makeRoadMat(tex, polyOff));
    m.receiveShadow = true;
    scene.add(m);
  };

  addRoadLayer(majorRoadBuf, asphalt, -2);
  addRoadLayer(expressRoadBuf, expresswayAsphalt, -2);
  addRoadLayer(roundaboutRoadBuf, roundaboutAsphalt, -3);
  addRoadLayer(minorDoubleBuf, minorAsphaltDouble, -1);
  addRoadLayer(minorSingleBuf, minorAsphaltSingle, -1);

  if (curbBuf.pos.length > 0) {
    const curbMat = new THREE.MeshStandardMaterial({
      map: graniteKerb.map,
      normalMap: graniteKerb.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.84,
      metalness: 0.04,
      vertexColors: true,
    });
    const curbMesh = new THREE.Mesh(buffersToGeometry(curbBuf, true), curbMat);
    curbMesh.receiveShadow = true;
    scene.add(curbMesh);
  }

  // Elevated Concrete Flyover Viaduct Box-Girders, Parapets & Concrete Support Pillars
  const concretePierMat = new THREE.MeshStandardMaterial({
    map: medianConcrete.map,
    normalMap: medianConcrete.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    color: 0xd0cec8,
    roughness: 0.86,
    metalness: 0.04,
  });
  if (viaductBuf.pos.length > 0) {
    const viaductMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.04,
    });
    const viaductMesh = new THREE.Mesh(buffersToGeometry(viaductBuf, true), viaductMat);
    viaductMesh.castShadow = !isSoftwareGPU;
    viaductMesh.receiveShadow = true;
    scene.add(viaductMesh);
  }

  // =========================================================================
  // 2A. CENTRAL ROAD RAISED CONCRETE BORDERS & LUSH HK TROPICAL GREENERY MEDIANS
  //     (Cleanly gapped at all intersections, zebra crossings, T-junctions & roundabouts)
  // =========================================================================
  const belishaWorldPts = KOWLOON_BELISHA_CROSSINGS.map((b) => ll(b.lat, b.lon));
  {
    const medianConcBuf = makeRawBuffers();
    const medianSoilBuf = makeRawBuffers();
    const medianHedgeBuf = makeRawBuffers();
    const shrubMounds: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; colorHex: number }[] = [];
    const bollardPts: { x: number; z: number; yaw: number }[] = [];

    const whiteColM: [number, number, number] = [1, 1, 1];
    const soilDark: [number, number, number] = [0.22, 0.17, 0.13];
    const hedgeBot: [number, number, number] = [0.76, 0.84, 0.74];
    const hedgeTop: [number, number, number] = [1.0, 1.0, 1.0];

    const isMedianPointClear = (px: number, pz: number, ownRoadId: string): boolean => {
      // Clear of all roundabouts
      for (let k = 0; k < KOWLOON_ROUNDABOUTS.length; k++) {
        const rb = KOWLOON_ROUNDABOUTS[k];
        if (Math.hypot(px - rb.x, pz - rb.z) < rb.radius + rb.width * 0.5 + 14.5) return false;
      }
      // Clear of all intersections (yellow boxes, zebra crossings & turning swept paths)
      for (let k = 0; k < REAL_INTERSECTIONS.length; k++) {
        const it = REAL_INTERSECTIONS[k];
        const pad = Math.max(it.wA, it.wB) * 0.5 + 11.5;
        if (Math.hypot(px - it.x, pz - it.z) < pad) return false;
      }
      // Clear of dedicated Belisha crossings & zig-zag approach zones
      for (let k = 0; k < belishaWorldPts.length; k++) {
        if (Math.hypot(px - belishaWorldPts[k][0], pz - belishaWorldPts[k][1]) < 16.5) return false;
      }
      // Clear of ANY other crossing/joining ground road (handles minor streets & T-junctions cleanly!)
      for (let k = 0; k < ROAD_SEGMENTS.length; k++) {
        const s = ROAD_SEGMENTS[k];
        if (s.road.id === ownRoadId || s.road.elevated || s.road.isRoundabout) continue;
        if (pointToSegDist(px, pz, s.ax, s.az, s.bx, s.bz) < s.hw + 5.2) return false;
      }
      return true;
    };

    const shrubPalette = [0x3d8231, 0x2f6c27, 0x4b9438, 0x35762b, 0x569f40, 0x2a6124];
    const blossomPalette = [0xd8462c, 0xe46232, 0xc93232, 0xeb7838];
    let shrubSeed = 1091;
    const mRnd = () => {
      shrubSeed = (shrubSeed * 16807) % 2147483647;
      return (shrubSeed - 1) / 2147483646;
    };

    const emitMedianRun = (
      x0: number,
      z0: number,
      x1: number,
      z1: number,
      ux: number,
      uz: number,
      rx: number,
      rz: number,
      isHighway: boolean,
    ) => {
      const runLen = Math.hypot(x1 - x0, z1 - z0);
      if (runLen < 10.0) return;

      const medHW = isHighway ? 0.92 : 0.78;
      const curbH = 0.52;
      const yBase = 0.05;
      const yTop = yBase + curbH;
      const uRep = Math.max(1, runLen / 4.0);

      const pt = (bx: number, bz: number, sideOff: number, y: number): [number, number, number] => [
        bx + rx * sideOff,
        y,
        bz + rz * sideOff,
      ];

      // Concrete raised planter walls (Left, Right, Start end-cap, End end-cap)
      pushQuad(medianConcBuf, pt(x1, z1, -medHW, yBase), pt(x0, z0, -medHW, yBase), pt(x0, z0, -medHW, yTop), pt(x1, z1, -medHW, yTop), [-rx, 0, -rz], 0, 0, uRep, 1, whiteColM, whiteColM);
      pushQuad(medianConcBuf, pt(x0, z0, medHW, yBase), pt(x1, z1, medHW, yBase), pt(x1, z1, medHW, yTop), pt(x0, z0, medHW, yTop), [rx, 0, rz], 0, 0, uRep, 1, whiteColM, whiteColM);
      pushQuad(medianConcBuf, pt(x0, z0, -medHW, yBase), pt(x0, z0, medHW, yBase), pt(x0, z0, medHW, yTop), pt(x0, z0, -medHW, yTop), [-ux, 0, -uz], 0, 0, 0.5, 1, whiteColM, whiteColM);
      pushQuad(medianConcBuf, pt(x1, z1, medHW, yBase), pt(x1, z1, -medHW, yBase), pt(x1, z1, -medHW, yTop), pt(x1, z1, medHW, yTop), [ux, 0, uz], 0, 0, 0.5, 1, whiteColM, whiteColM);

      // Concrete lip coping along both top edges + rich soil bed in center
      const soilHW = medHW - 0.14;
      pushQuad(medianConcBuf, pt(x0, z0, -medHW, yTop), pt(x0, z0, -soilHW, yTop), pt(x1, z1, -soilHW, yTop), pt(x1, z1, -medHW, yTop), [0, 1, 0], 0, 0, uRep, 0.2, whiteColM, whiteColM);
      pushQuad(medianConcBuf, pt(x0, z0, soilHW, yTop), pt(x0, z0, medHW, yTop), pt(x1, z1, medHW, yTop), pt(x1, z1, soilHW, yTop), [0, 1, 0], 0, 0, uRep, 0.2, whiteColM, whiteColM);
      pushQuad(medianSoilBuf, pt(x0, z0, -soilHW, yTop - 0.02), pt(x0, z0, soilHW, yTop - 0.02), pt(x1, z1, soilHW, yTop - 0.02), pt(x1, z1, -soilHW, yTop - 0.02), [0, 1, 0], 0, 0, uRep, 1, soilDark, soilDark);

      // Continuous tapered lush Hong Kong tropical hedge core inside the concrete planter
      const hBotW = medHW - 0.12;
      const hTopW = medHW - 0.28;
      const hY0 = yTop - 0.04;
      const hY1 = yTop + (isHighway ? 0.78 : 0.66);
      const hRep = Math.max(1, runLen / 3.2);
      const hx0 = x0 + ux * 0.55;
      const hz0 = z0 + uz * 0.55;
      const hx1 = x1 - ux * 0.55;
      const hz1 = z1 - uz * 0.55;

      pushQuad(medianHedgeBuf, pt(hx1, hz1, -hBotW, hY0), pt(hx0, hz0, -hBotW, hY0), pt(hx0, hz0, -hTopW, hY1), pt(hx1, hz1, -hTopW, hY1), [-rx, 0.28, -rz], 0, 0, hRep, 1, hedgeBot, hedgeTop);
      pushQuad(medianHedgeBuf, pt(hx0, hz0, hBotW, hY0), pt(hx1, hz1, hBotW, hY0), pt(hx1, hz1, hTopW, hY1), pt(hx0, hz0, hTopW, hY1), [rx, 0.28, rz], 0, 0, hRep, 1, hedgeBot, hedgeTop);
      pushQuad(medianHedgeBuf, pt(hx0, hz0, -hTopW, hY1), pt(hx0, hz0, hTopW, hY1), pt(hx1, hz1, hTopW, hY1), pt(hx1, hz1, -hTopW, hY1), [0, 1, 0], 0, 0, hRep, 0.6, hedgeTop, hedgeTop);
      pushQuad(medianHedgeBuf, pt(hx0, hz0, -hBotW, hY0), pt(hx0, hz0, hBotW, hY0), pt(hx0, hz0, hTopW, hY1), pt(hx0, hz0, -hTopW, hY1), [-ux, 0.2, -uz], 0, 0, 0.5, 1, hedgeBot, hedgeTop);
      pushQuad(medianHedgeBuf, pt(hx1, hz1, hBotW, hY0), pt(hx1, hz1, -hBotW, hY0), pt(hx1, hz1, -hTopW, hY1), pt(hx1, hz1, hTopW, hY1), [ux, 0.2, uz], 0, 0, 0.5, 1, hedgeBot, hedgeTop);

      // Organic overlapping 3D tropical shrub mounds + occasional red/orange HK floral accents
      const shrubStep = isSoftwareGPU ? 5.6 : 3.6;
      for (let d = 1.4; d < runLen - 1.4; d += shrubStep) {
        const sx = x0 + ux * d + rx * (mRnd() - 0.5) * 0.26;
        const sz = z0 + uz * d + rz * (mRnd() - 0.5) * 0.26;
        const rScale = (isHighway ? 0.92 : 0.78) + mRnd() * 0.36;
        const hScale = 0.62 + mRnd() * 0.48;
        const isBlossom = mRnd() < 0.14;
        shrubMounds.push({
          x: sx,
          y: yTop + 0.38 + (isBlossom ? 0.28 : 0),
          z: sz,
          sx: isBlossom ? rScale * 0.55 : rScale * 1.15,
          sy: isBlossom ? hScale * 0.42 : hScale,
          sz: isBlossom ? rScale * 0.55 : rScale * 1.25,
          yaw: mRnd() * Math.PI * 2,
          colorHex: isBlossom
            ? blossomPalette[Math.floor(mRnd() * blossomPalette.length)]
            : shrubPalette[Math.floor(mRnd() * shrubPalette.length)],
        });
      }

      // Authentic HK reflective keep-left bollards at both median planter noses
      const segYaw = Math.atan2(-uz, ux);
      bollardPts.push({ x: x0 + ux * 0.28, z: z0 + uz * 0.28, yaw: segYaw });
      bollardPts.push({ x: x1 - ux * 0.28, z: z1 - uz * 0.28, yaw: segYaw + Math.PI });

      // Ground-only OBB collider (maxY = 1.8m) so elevated flyover cars sail cleanly overhead!
      const midX = (x0 + x1) * 0.5;
      const midZ = (z0 + z1) * 0.5;
      collisionWorld.addBox(midX, midZ, runLen * 0.5, medHW + 0.04, segYaw, 1.8);
    };

    for (const road of REAL_ROADS) {
      if (!road.hasMedian || road.elevated || road.isRoundabout) continue;
      const isHwy = road.kind === 'highway';
      for (let i = 0; i < road.pts.length - 1; i++) {
        const [ax, az] = road.pts[i];
        const [bx, bz] = road.pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 16) continue;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        const rx = -uz;
        const rz = ux;

        const step = 3.5;
        let runStart: number | null = null;
        let lastGood = 0;

        for (let s = 2.0; s <= len - 2.0; s += step) {
          const px = ax + ux * s;
          const pz = az + uz * s;
          if (isMedianPointClear(px, pz, road.id)) {
            if (runStart === null) runStart = s;
            lastGood = s;
          } else if (runStart !== null) {
            emitMedianRun(
              ax + ux * runStart,
              az + uz * runStart,
              ax + ux * lastGood,
              az + uz * lastGood,
              ux,
              uz,
              rx,
              rz,
              isHwy,
            );
            runStart = null;
          }
        }
        if (runStart !== null) {
          emitMedianRun(
            ax + ux * runStart,
            az + uz * runStart,
            ax + ux * lastGood,
            az + uz * lastGood,
            ux,
            uz,
            rx,
            rz,
            isHwy,
          );
        }
      }
    }

    if (medianConcBuf.pos.length > 0) {
      const mConcMesh = new THREE.Mesh(buffersToGeometry(medianConcBuf, false), concretePierMat);
      mConcMesh.castShadow = false;
      mConcMesh.receiveShadow = true;
      scene.add(mConcMesh);
    }
    if (medianSoilBuf.pos.length > 0) {
      const mSoilMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0.0 });
      const mSoilMesh = new THREE.Mesh(buffersToGeometry(medianSoilBuf, true), mSoilMat);
      mSoilMesh.receiveShadow = true;
      scene.add(mSoilMesh);
    }
    if (medianHedgeBuf.pos.length > 0) {
      const mHedgeMat = new THREE.MeshStandardMaterial({
        map: medianHedgeTex,
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.0,
        envMapIntensity: 0.65,
      });
      const mHedgeMesh = new THREE.Mesh(buffersToGeometry(medianHedgeBuf, true), mHedgeMat);
      mHedgeMesh.castShadow = false;
      mHedgeMesh.receiveShadow = true;
      scene.add(mHedgeMesh);
    }
    if (shrubMounds.length > 0) {
      const shrubGeo = new THREE.IcosahedronGeometry(0.76, 1);
      const shrubMat = new THREE.MeshStandardMaterial({
        map: medianHedgeTex,
        roughness: 0.86,
        metalness: 0.0,
        envMapIntensity: 0.65,
      });
      const shrubInst = new THREE.InstancedMesh(shrubGeo, shrubMat, shrubMounds.length);
      shrubInst.castShadow = false; // Saves ~1.1M shadow-map triangles/frame while receiving building/tree shadows cleanly
      shrubInst.receiveShadow = true;
      const sDummy = new THREE.Object3D();
      const sCol = new THREE.Color();
      for (let i = 0; i < shrubMounds.length; i++) {
        const sh = shrubMounds[i];
        sDummy.position.set(sh.x, sh.y, sh.z);
        sDummy.rotation.set(0, sh.yaw, 0);
        sDummy.scale.set(sh.sx, sh.sy, sh.sz);
        sDummy.updateMatrix();
        shrubInst.setMatrixAt(i, sDummy.matrix);
        sCol.setHex(sh.colorHex);
        shrubInst.setColorAt(i, sCol);
      }
      shrubInst.instanceMatrix.needsUpdate = true;
      if (shrubInst.instanceColor) shrubInst.instanceColor.needsUpdate = true;
      scene.add(shrubInst);
    }
    if (bollardPts.length > 0) {
      const bolGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.86, 8);
      bolGeo.translate(0, 0.43, 0);
      const bolMat = new THREE.MeshStandardMaterial({ color: 0xf4c618, roughness: 0.35, metalness: 0.1 });
      const bolInst = new THREE.InstancedMesh(bolGeo, bolMat, bollardPts.length);
      const bDummy = new THREE.Object3D();
      for (let i = 0; i < bollardPts.length; i++) {
        const bp = bollardPts[i];
        bDummy.position.set(bp.x, 0.50, bp.z);
        bDummy.rotation.set(0, bp.yaw, 0);
        bDummy.scale.set(1, 1, 1);
        bDummy.updateMatrix();
        bolInst.setMatrixAt(i, bDummy.matrix);
      }
      bolInst.instanceMatrix.needsUpdate = true;
      scene.add(bolInst);
    }
  }

  // =========================================================================
  // 2B. OBSTRUCTION-FREE HONG KONG FLYOVER SUPPORT PIERS
  //     - Parallel over median dual carriageways -> Single central hammerhead T-column inside median!
  //     - Crossing ground avenues -> Clear-span or shifted outside sidewalks (ZERO columns in lanes!)
  // =========================================================================
  {
    interface PierColumn {
      x: number;
      z: number;
      h: number;
      r: number;
      yaw: number;
    }
    interface PierCap {
      x: number;
      z: number;
      h: number;
      yaw: number;
      span: number;
    }
    const pierColumns: PierColumn[] = [];
    const pierCaps: PierCap[] = [];
    const [termX, termZ] = ll(22.3368, 114.1400);

    const nearJunctionOrCrossing = (x: number, z: number, extraPad = 10.0): boolean => {
      for (let k = 0; k < REAL_INTERSECTIONS.length; k++) {
        const it = REAL_INTERSECTIONS[k];
        if (Math.hypot(x - it.x, z - it.z) < Math.max(it.wA, it.wB) * 0.5 + extraPad) return true;
      }
      for (let k = 0; k < belishaWorldPts.length; k++) {
        if (Math.hypot(x - belishaWorldPts[k][0], z - belishaWorldPts[k][1]) < 15.0) return true;
      }
      return false;
    };

    const nearBusTerminus = (x: number, z: number): boolean =>
      Math.hypot(x - termX, z - termZ) < 19.0;

    for (const road of REAL_ROADS) {
      if (!road.elevated || !road.elevations) continue;
      for (let i = 0; i < road.pts.length - 1; i++) {
        const [ax, az] = road.pts[i];
        const [bx, bz] = road.pts[i + 1];
        const ay = road.elevations[i] ?? 0.055;
        const by = road.elevations[i + 1] ?? 0.055;
        const len = Math.hypot(bx - ax, bz - az) || 1;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        const rx = -uz;
        const rz = ux;
        const yaw = Math.atan2(-ux, -uz);
        const step = 30;

        for (let baseS = 14; baseS < len - 10; baseS += step) {
          // Try nominal station first, then slight longitudinal shifts so piers step cleanly off crossing roads
          const shifts = [0, 8, -8, 14, -14];
          for (const ds of shifts) {
            const s = baseS + ds;
            if (s < 10 || s > len - 10) continue;
            const t = s / len;
            const py = ay + (by - ay) * t;
            if (py < 3.6) continue;
            const px = ax + ux * s;
            const pz = az + uz * s;
            const colH = py - 1.15;

            if (nearBusTerminus(px, pz)) continue;

            // Check if flyover runs nearly parallel directly over a ground dual carriageway with a central median
            const near = nearestGroundRoadSegment(px, pz);
            if (
              near.seg &&
              near.seg.road.hasMedian &&
              near.dist < 3.4 &&
              Math.abs(ux * near.seg.ux + uz * near.seg.uz) > 0.84
            ) {
              // Snap a SINGLE central hammerhead concrete T-column strictly inside the ground median border!
              const mx = near.projX;
              const mz = near.projZ;
              if (
                !nearJunctionOrCrossing(mx, mz, 10.5) &&
                !isPointOnGroundCarriageway(mx, mz, 0.72, true)
              ) {
                pierColumns.push({ x: mx, z: mz, h: colH, r: 0.64, yaw });
                pierCaps.push({ x: px, z: pz, h: colH, yaw, span: road.width * 0.78 });
                break;
              }
              continue;
            }

            // Otherwise try standard twin columns strictly OUTSIDE all ground road carriageways & roundabouts
            const halfSep = road.width * 0.34;
            const lx = px - rx * halfSep;
            const lz = pz - rz * halfSep;
            const rrx = px + rx * halfSep;
            const rrz = pz + rz * halfSep;

            if (
              !isPointOnGroundCarriageway(lx, lz, 1.55, false) &&
              !isPointOnGroundCarriageway(rrx, rrz, 1.55, false) &&
              !nearBusTerminus(lx, lz) &&
              !nearBusTerminus(rrx, rrz)
            ) {
              pierColumns.push({ x: lx, z: lz, h: colH, r: 0.96, yaw });
              pierColumns.push({ x: rrx, z: rrz, h: colH, r: 0.96, yaw });
              pierCaps.push({ x: px, z: pz, h: colH, yaw, span: road.width * 0.80 });
              break;
            }

            // Fallback: single central hammerhead column (e.g., inside Mei Foo Roundabout's planted island!)
            if (!isPointOnGroundCarriageway(px, pz, 1.55, false)) {
              pierColumns.push({ x: px, z: pz, h: colH, r: 1.02, yaw });
              pierCaps.push({ x: px, z: pz, h: colH, yaw, span: road.width * 0.78 });
              break;
            }
          }
        }
      }
    }

    if (pierColumns.length > 0) {
      const colGeo = new THREE.CylinderGeometry(0.95, 1.08, 1, 10);
      const capGeo = new THREE.BoxGeometry(1, 0.95, 2.2);
      const colInst = new THREE.InstancedMesh(colGeo, concretePierMat, pierColumns.length);
      const capInst = new THREE.InstancedMesh(capGeo, concretePierMat, Math.max(1, pierCaps.length));
      colInst.castShadow = !isSoftwareGPU;
      colInst.receiveShadow = true;
      capInst.castShadow = !isSoftwareGPU;
      capInst.receiveShadow = true;

      const tmpObj = new THREE.Object3D();
      for (let i = 0; i < pierColumns.length; i++) {
        const c = pierColumns[i];
        tmpObj.position.set(c.x, c.h * 0.5, c.z);
        tmpObj.rotation.set(0, c.yaw, 0);
        tmpObj.scale.set(c.r, c.h, c.r);
        tmpObj.updateMatrix();
        colInst.setMatrixAt(i, tmpObj.matrix);
        collisionWorld.addCircle(c.x, c.z, c.r + 0.08, Math.min(4.8, c.h - 1.0));
      }
      for (let i = 0; i < pierCaps.length; i++) {
        const cap = pierCaps[i];
        tmpObj.position.set(cap.x, cap.h - 0.3, cap.z);
        tmpObj.rotation.set(0, cap.yaw, 0);
        tmpObj.scale.set(cap.span, 1, 1);
        tmpObj.updateMatrix();
        capInst.setMatrixAt(i, tmpObj.matrix);
      }
      colInst.instanceMatrix.needsUpdate = true;
      capInst.instanceMatrix.needsUpdate = true;
      scene.add(colInst, capInst);
    }
  }

  // Raised Curbed Landscaped Central Islands for Hong Kong Roundabouts (Mei Foo Roundabout!)
  for (const rb of KOWLOON_ROUNDABOUTS) {
    const islandCurb = new THREE.Mesh(
      new THREE.CylinderGeometry(rb.islandRadius, rb.islandRadius + 0.4, 0.36, 32),
      new THREE.MeshStandardMaterial({ color: 0xbcb8b0, roughness: 0.85 }),
    );
    islandCurb.position.set(rb.x, 0.18, rb.z);
    islandCurb.receiveShadow = true;
    scene.add(islandCurb);

    const islandTurf = new THREE.Mesh(
      new THREE.CylinderGeometry(rb.islandRadius - 0.5, rb.islandRadius - 0.5, 0.38, 32),
      parkMat,
    );
    islandTurf.position.set(rb.x, 0.21, rb.z);
    islandTurf.receiveShadow = true;
    scene.add(islandTurf);

    // Ground-only island collider (maxY = 4.6) so Kwai Chung Rd Flyover cars sail cleanly above!
    collisionWorld.addCircle(rb.x, rb.z, rb.islandRadius - 0.2, 4.6);
  }

  // Plain Junction Asphalt Patches, Yellow Hatched Boxes, HK Yellow Signal Crossings, Zebra Crossings, Zig-Zags & Yellow Tactile Paving
  const juncPatchBuf = makeRawBuffers();
  const yellowBoxBuf = makeRawBuffers();
  const yellowSignalCrossBuf = makeRawBuffers();
  const stopLineBuf = makeRawBuffers();
  const lookLeftBuf = makeRawBuffers();
  const lookRightBuf = makeRawBuffers();
  const zebraBuf = makeRawBuffers();
  const zigZagBuf = makeRawBuffers();
  const tactileBuf = makeRawBuffers();
  const whiteCol: [number, number, number] = [1, 1, 1];

  const appendRotatedPatch = (
    buf: RawBuffers,
    cx: number,
    cz: number,
    w: number,
    d: number,
    y: number,
    ux: number,
    uz: number,
  ) => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const rx = -uz;
    const rz = ux;
    const pt = (sR: number, sU: number): [number, number, number] => [
      cx + rx * sR + ux * sU,
      y,
      cz + rz * sR + uz * sU,
    ];
    pushQuad(buf, pt(-hw, -hd), pt(hw, -hd), pt(hw, hd), pt(-hw, hd), [0, 1, 0], 0, 0, 1, 1, whiteCol, whiteCol);
  };

  // Seamless dark asphalt entry flare aprons connecting all 4 Mei Foo approaches directly into Mei Foo Roundabout
  for (const rb of KOWLOON_ROUNDABOUTS) {
    for (const entry of MEIFOO_RBT_ENTRIES) {
      const rad = (entry.bearingDeg * Math.PI) / 180;
      const ux = Math.sin(rad);
      const uz = -Math.cos(rad);
      const cx = rb.x + ux * (rb.radius + rb.width * 0.36);
      const cz = rb.z + uz * (rb.radius + rb.width * 0.36);
      appendRotatedPatch(juncPatchBuf, cx, cz, entry.width + 2.4, 15.0, 0.064, ux, uz);
    }
  }

  for (const it of REAL_INTERSECTIONS) {
    const patchW = it.wA + 5;
    const patchD = it.wB + 5;
    appendRotatedPatch(juncPatchBuf, it.x, it.z, patchW, patchD, 0.068, it.ax, it.az);

    if (it.signalized) {
      appendRotatedPatch(yellowBoxBuf, it.x, it.z, it.wA * 0.88, it.wB * 0.88, 0.082, it.ax, it.az);

      // Authentic Hong Kong Yellow-Striped Signalized Pedestrian Crossings + White Stop Lines + LOOK RIGHT/LEFT + Yellow Tactile Ramps
      const emitCrossingAndTactile = (ux: number, uz: number, roadW: number, distFromCenter: number) => {
        const rx = -uz;
        const rz = ux;
        for (const dir of [-1, 1]) {
          const cx = it.x + ux * distFromCenter * dir;
          const cz = it.z + uz * distFromCenter * dir;
          appendRotatedPatch(yellowSignalCrossBuf, cx, cz, roadW * 0.88, 3.8, 0.090, ux, uz);

          // Crisp HK solid white stop line set back 2.8m ahead of the yellow crossing on the LHT approaching half!
          const fx = -ux * dir;
          const fz = -uz * dir;
          const leftX = fz;
          const leftZ = -fx;
          const stopDist = distFromCenter + 2.85;
          const slX = it.x + ux * stopDist * dir + leftX * (roadW * 0.24);
          const slZ = it.z + uz * stopDist * dir + leftZ * (roadW * 0.24);
          appendRotatedPatch(stopLineBuf, slX, slZ, roadW * 0.44, 0.85, 0.091, fx, fz);

          // Yellow blister tactile paving on both sidewalk curb ramps + LOOK RIGHT / LOOK LEFT markings on kerbside asphalt
          for (const side of [-1, 1]) {
            const tx = cx + rx * side * (roadW * 0.5 + 0.9);
            const tz = cz + rz * side * (roadW * 0.5 + 0.9);
            appendRotatedPatch(tactileBuf, tx, tz, 1.35, 3.8, 0.095, ux, uz);
            // Painted HK "望右 LOOK RIGHT" / "望左 LOOK LEFT" warning just inside the crossing kerb
            const lx = cx + rx * side * (roadW * 0.5 - 1.15);
            const lz = cz + rz * side * (roadW * 0.5 - 1.15);
            const lookBuf = side * dir > 0 ? lookRightBuf : lookLeftBuf;
            appendRotatedPatch(lookBuf, lx, lz, 2.2, 1.15, 0.093, -rx * side, -rz * side);
          }
        }
      };

      emitCrossingAndTactile(it.ax, it.az, it.wA, it.wB * 0.5 + 3.2);
      emitCrossingAndTactile(it.bx, it.bz, it.wB, it.wA * 0.5 + 3.2);
    }
  }

  // Dedicated Hong Kong Belisha Beacon Zebra Crossings + White Zig-Zag Approach Lines + Tactile Ramps
  {
    const stripeBlack = new THREE.MeshStandardMaterial({ color: 0x16181e, roughness: 0.45 });
    const stripeWhite = new THREE.MeshStandardMaterial({ color: 0xf4f6f9, roughness: 0.35 });

    for (const bc of KOWLOON_BELISHA_CROSSINGS) {
      const [bx, bz] = ll(bc.lat, bc.lon);
      // Forward vector from yaw: (-sin(yaw), -cos(yaw))
      const ux = -Math.sin(bc.yaw);
      const uz = -Math.cos(bc.yaw);
      const rx = -uz;
      const rz = ux;

      // Crisp zebra crossing stripes
      appendRotatedPatch(zebraBuf, bx, bz, bc.roadWidth * 0.9, 4.0, 0.092, ux, uz);
      // Authentic HK white zig-zag no-overtaking approach zones on both sides of the zebra
      appendRotatedPatch(zigZagBuf, bx - ux * 7.8, bz - uz * 7.8, bc.roadWidth * 0.9, 11.2, 0.088, ux, uz);
      appendRotatedPatch(zigZagBuf, bx + ux * 7.8, bz + uz * 7.8, bc.roadWidth * 0.9, 11.2, 0.088, -ux, -uz);

      // Yellow tactile paving & Flashing Amber Belisha Beacons on both curbs
      const globeMat = new THREE.MeshStandardMaterial({
        color: 0xffaa12,
        emissive: new THREE.Color(0xff9d00),
        emissiveIntensity: 1.6,
        roughness: 0.18,
      });
      belishaBeaconMats.push(globeMat);

      for (const side of [-1, 1]) {
        const px = bx + rx * side * (bc.roadWidth * 0.5 + 0.85);
        const pz = bz + rz * side * (bc.roadWidth * 0.5 + 0.85);
        appendRotatedPatch(tactileBuf, px, pz, 1.4, 4.0, 0.096, ux, uz);

        // Classic HK Black & White striped Belisha pole + amber globe
        const poleGrp = new THREE.Group();
        poleGrp.position.set(px + ux * (side * 2.2), 0, pz + uz * (side * 2.2));
        for (let b = 0; b < 7; b++) {
          const band = new THREE.Mesh(
            new THREE.CylinderGeometry(0.065, 0.065, 0.36, 8),
            b % 2 === 0 ? stripeBlack : stripeWhite,
          );
          band.position.y = 0.18 + b * 0.36;
          poleGrp.add(band);
        }
        const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 10), globeMat);
        globe.position.y = 2.74;
        poleGrp.add(globe);
        scene.add(poleGrp);
        collisionWorld.addCircle(px + ux * (side * 2.2), pz + uz * (side * 2.2), 0.16, 3.2);
      }
    }
  }

  const juncMat = applyMicroAsphaltDetail(
    new THREE.MeshStandardMaterial({
      map: junctionAsphalt.map,
      normalMap: junctionAsphalt.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: junctionAsphalt.roughnessMap,
      roughness: 0.92,
      metalness: 0.03,
      envMapIntensity: 0.82,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
  );
  const juncMesh = new THREE.Mesh(buffersToGeometry(juncPatchBuf, false), juncMat);
  juncMesh.receiveShadow = true;
  scene.add(juncMesh);

  if (yellowBoxBuf.pos.length > 0) {
    const ybMat = new THREE.MeshStandardMaterial({
      map: yellowBoxTex.map,
      roughness: 0.62,
      metalness: 0.03,
      transparent: true,
      depthWrite: false,
      opacity: 0.96,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const ybMesh = new THREE.Mesh(buffersToGeometry(yellowBoxBuf, false), ybMat);
    ybMesh.receiveShadow = true;
    scene.add(ybMesh);
  }

  if (stopLineBuf.pos.length > 0) {
    const slMat = new THREE.MeshStandardMaterial({
      map: stopLineTex,
      roughness: 0.56,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    const slMesh = new THREE.Mesh(buffersToGeometry(stopLineBuf, false), slMat);
    slMesh.receiveShadow = true;
    scene.add(slMesh);
  }

  if (yellowSignalCrossBuf.pos.length > 0) {
    const yscMat = new THREE.MeshStandardMaterial({
      map: yellowSignalCrossTex,
      roughness: 0.58,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    const yscMesh = new THREE.Mesh(buffersToGeometry(yellowSignalCrossBuf, false), yscMat);
    yscMesh.receiveShadow = true;
    scene.add(yscMesh);
  }

  if (lookLeftBuf.pos.length > 0) {
    const llMat = new THREE.MeshStandardMaterial({
      map: lookLeftTex,
      roughness: 0.55,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    });
    scene.add(new THREE.Mesh(buffersToGeometry(lookLeftBuf, false), llMat));
  }

  if (lookRightBuf.pos.length > 0) {
    const lrMat = new THREE.MeshStandardMaterial({
      map: lookRightTex,
      roughness: 0.55,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    });
    scene.add(new THREE.Mesh(buffersToGeometry(lookRightBuf, false), lrMat));
  }

  if (zebraBuf.pos.length > 0) {
    const zebraMat = new THREE.MeshStandardMaterial({
      map: zebraTex,
      roughness: 0.62,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    const zebraMesh = new THREE.Mesh(buffersToGeometry(zebraBuf, false), zebraMat);
    zebraMesh.receiveShadow = true;
    scene.add(zebraMesh);
  }

  if (zigZagBuf.pos.length > 0) {
    const zzMat = new THREE.MeshStandardMaterial({
      map: zigZagTex,
      roughness: 0.58,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    const zzMesh = new THREE.Mesh(buffersToGeometry(zigZagBuf, false), zzMat);
    zzMesh.receiveShadow = true;
    scene.add(zzMesh);
  }

  if (tactileBuf.pos.length > 0) {
    const tacMat = new THREE.MeshStandardMaterial({
      map: tactileTex,
      roughness: 0.68,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    });
    const tacMesh = new THREE.Mesh(buffersToGeometry(tactileBuf, false), tacMat);
    tacMesh.receiveShadow = true;
    scene.add(tacMesh);
  }

  // White & Yellow "SLOW / 慢駛" Road Surface Markings before sharp bends, Mei Foo Roundabout & crossings
  {
    const slowWhiteMat = new THREE.MeshStandardMaterial({
      map: slowWhiteTex,
      transparent: true,
      depthWrite: false,
      roughness: 0.55,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    });
    const slowYellowMat = new THREE.MeshStandardMaterial({
      map: slowYellowTex,
      transparent: true,
      depthWrite: false,
      roughness: 0.55,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
    });
    const slowGeo = new THREE.PlaneGeometry(3.4, 5.4);
    slowGeo.rotateX(-Math.PI / 2);

    for (const sm of KOWLOON_SLOW_MARKINGS) {
      const [sx, sz] = ll(sm.lat, sm.lon);
      const mesh = new THREE.Mesh(slowGeo, sm.color === 'yellow' ? slowYellowMat : slowWhiteMat);
      mesh.position.set(sx, (sm.baseY ?? 0.055) + 0.045, sz);
      mesh.rotation.y = sm.yaw;
      scene.add(mesh);
    }
  }

  // Continuous Silver-Grey Metal Hong Kong Sidewalk Pedestrian Guardrails (7.7m panels, InstancedMesh!)
  if (city.guardrails.length > 0) {
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xb6bec8,
      metalness: 0.84,
      roughness: 0.28,
      envMapIntensity: 1.65,
    });
    const railParts: THREE.BufferGeometry[] = [];
    const topBar = new THREE.BoxGeometry(7.7, 0.065, 0.065).toNonIndexed();
    topBar.translate(0, 0.98, 0);
    const midBar = new THREE.BoxGeometry(7.7, 0.05, 0.05).toNonIndexed();
    midBar.translate(0, 0.58, 0);
    const botBar = new THREE.BoxGeometry(7.7, 0.05, 0.05).toNonIndexed();
    botBar.translate(0, 0.20, 0);
    railParts.push(topBar, midBar, botBar);
    for (let pi = 0; pi <= 6; pi++) {
      const px = -3.8 + (pi / 6) * 7.6;
      const post = new THREE.BoxGeometry(0.055, 1.0, 0.055).toNonIndexed();
      post.translate(px, 0.50, 0);
      railParts.push(post);
    }
    const railGeo = mergeGeometries(railParts, false);
    const railInst = new THREE.InstancedMesh(railGeo, railMat, city.guardrails.length);
    const rDummy = new THREE.Object3D();
    for (let i = 0; i < city.guardrails.length; i++) {
      const gr = city.guardrails[i];
      rDummy.position.set(gr.x, 0.14, gr.z);
      rDummy.rotation.set(0, gr.yaw, 0);
      rDummy.scale.set(1, 1, 1);
      rDummy.updateMatrix();
      railInst.setMatrixAt(i, rDummy.matrix);
    }
    railInst.instanceMatrix.needsUpdate = true;
    scene.add(railInst);
  }

  // =========================================================================
  // 3. AUTHENTIC HONG KONG TRAFFIC SIGNALS (3-ASPECT + RED/AMBER + GREEN FILTER ARROWS
  //    + SYNCHRONIZED PEDESTRIAN SIGNALS + YELLOW PUSH-BUTTON BOXES)
  // =========================================================================
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x626b75,
    metalness: 0.82,
    roughness: 0.30,
    envMapIntensity: 1.65,
  });
  const hkSignalPoleMat = new THREE.MeshStandardMaterial({
    color: 0x2a2f38, // Authentic HK dark grey/black signal poles
    metalness: 0.70,
    roughness: 0.36,
    envMapIntensity: 1.4,
  });
  const signalHousingMat = new THREE.MeshStandardMaterial({
    color: 0x12151a,
    roughness: 0.40,
    metalness: 0.58,
  });
  const yellowPushBoxMat = new THREE.MeshStandardMaterial({
    color: 0xf4c618, // Iconic HK yellow pedestrian push-button box
    roughness: 0.32,
    metalness: 0.12,
  });

  const sigSignalized = REAL_INTERSECTIONS.filter((it) => it.signalized);
  const totalApproaches = sigSignalized.length * 4;
  const totalFilterApproaches = sigSignalized.filter((it) => it.hasFilterArrow).length * 4;

  // Pole+arm instanced mesh, housing+pedestrian-head instanced mesh, & yellow push-button box instanced mesh
  const sigPoleParts: THREE.BufferGeometry[] = [];
  {
    const g1 = new THREE.CylinderGeometry(0.11, 0.14, 5.8, 8).toNonIndexed();
    g1.translate(0, 2.9, 0);
    const g2 = new THREE.BoxGeometry(3.8, 0.14, 0.14).toNonIndexed();
    g2.translate(1.85, 5.65, 0);
    sigPoleParts.push(g1, g2);
  }
  const sigPoleGeo = mergeGeometries(sigPoleParts, false);
  const sigPoleInst = new THREE.InstancedMesh(sigPoleGeo, hkSignalPoleMat, Math.max(1, totalApproaches));
  sigPoleInst.castShadow = false;
  sigPoleInst.receiveShadow = true;

  const sigBoxParts: THREE.BufferGeometry[] = [];
  {
    // Main vertical 3-aspect signal head overhanging carriageway at x=3.15, facing +Z
    const mainBox = new THREE.BoxGeometry(0.56, 1.38, 0.42).toNonIndexed();
    mainBox.translate(3.15, 5.18, 0.08);
    // Secondary post-mounted 3-aspect head at x=0.22
    const postBox = new THREE.BoxGeometry(0.46, 1.18, 0.36).toNonIndexed();
    postBox.translate(0.22, 3.45, 0.18);
    // Side-mounted green filter arrow pod beside overhead head
    const filterPod = new THREE.BoxGeometry(0.42, 0.44, 0.36).toNonIndexed();
    filterPod.translate(2.62, 4.80, 0.08);
    // Synchronized 2-aspect HK Pedestrian Signal box mounted at eye/walkway level facing across road (-X)
    const pedBox = new THREE.BoxGeometry(0.32, 0.72, 0.36).toNonIndexed();
    pedBox.translate(-0.24, 2.55, 0.0);
    sigBoxParts.push(mainBox, postBox, filterPod, pedBox);
  }
  const sigBoxGeo = mergeGeometries(sigBoxParts, false);
  const sigBoxInst = new THREE.InstancedMesh(sigBoxGeo, signalHousingMat, Math.max(1, totalApproaches));

  // HK Yellow Electronic Pedestrian Push-Button Box at waist height (y = 1.18m)
  const pushBtnGeo = new THREE.BoxGeometry(0.18, 0.34, 0.16);
  pushBtnGeo.translate(-0.18, 1.18, 0.06);
  const pushBtnInst = new THREE.InstancedMesh(pushBtnGeo, yellowPushBoxMat, Math.max(1, totalApproaches));

  // Instanced traffic signal lenses (6 lenses per approach: 3 overhead + 3 post-mounted -> R/A/G)
  const lensGeo = new THREE.CircleGeometry(0.145, 12);
  const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const totalLenses = Math.max(1, totalApproaches * 6);
  const lensInst = new THREE.InstancedMesh(lensGeo, lensMat, totalLenses);

  // Instanced Green Filter Arrow lenses on multi-lane Kowloon junctions
  const filterLensGeo = new THREE.PlaneGeometry(0.30, 0.30);
  const filterLensMat = new THREE.MeshBasicMaterial({
    map: filterArrowTex,
    color: 0xffffff,
    toneMapped: false,
  });
  const filterArrowInst = new THREE.InstancedMesh(
    filterLensGeo,
    filterLensMat,
    Math.max(1, totalFilterApproaches),
  );

  // Instanced Synchronized Pedestrian Standing Red Man / Walking Green Man lenses
  const pedLensGeo = new THREE.PlaneGeometry(0.24, 0.24);
  const pedRedMat = new THREE.MeshBasicMaterial({ map: pedRedTex, color: 0xffffff, toneMapped: false });
  const pedGreenMat = new THREE.MeshBasicMaterial({ map: pedGreenTex, color: 0xffffff, toneMapped: false });
  const pedRedInst = new THREE.InstancedMesh(pedLensGeo, pedRedMat, Math.max(1, totalApproaches));
  const pedGreenInst = new THREE.InstancedMesh(pedLensGeo, pedGreenMat, Math.max(1, totalApproaches));

  // Additive Points buffer for subtle localized daylight red traffic light halos
  const redHaloPositions = new Float32Array(Math.max(1, totalApproaches) * 3);
  const redHaloColors = new Float32Array(Math.max(1, totalApproaches) * 3);

  const dummy = new THREE.Object3D();
  const lensObj = new THREE.Object3D();
  const tempMat4 = new THREE.Matrix4();
  const tempVec = new THREE.Vector3();
  let appIdx = 0;
  let lensCursor = 0;
  let filterCursor = 0;

  for (let i = 0; i < sigSignalized.length; i++) {
    const it = sigSignalized[i];
    const slots: TrafficSignalLensSlot[] = [];

    const approaches: { dx: number; dz: number; wThis: number; wOther: number; axis: 'A' | 'B' }[] = [
      { dx: it.ax, dz: it.az, wThis: it.wA, wOther: it.wB, axis: 'A' },
      { dx: -it.ax, dz: -it.az, wThis: it.wA, wOther: it.wB, axis: 'A' },
      { dx: it.bx, dz: it.bz, wThis: it.wB, wOther: it.wA, axis: 'B' },
      { dx: -it.bx, dz: -it.bz, wThis: it.wB, wOther: it.wA, axis: 'B' },
    ];

    for (const ap of approaches) {
      // Near-left corner for LHT approaching traffic moving in (dx, dz)
      const lx = ap.dz;
      const lz = -ap.dx;
      const px = it.x - ap.dx * (ap.wOther * 0.5 + 1.8) + lx * (ap.wThis * 0.5 + 1.4);
      const pz = it.z - ap.dz * (ap.wOther * 0.5 + 1.8) + lz * (ap.wThis * 0.5 + 1.4);
      // yaw = atan2(-dx, -dz): local +X overhangs toward road, local +Z faces oncoming traffic!
      const yaw = Math.atan2(-ap.dx, -ap.dz);

      dummy.position.set(px, 0, pz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();

      sigPoleInst.setMatrixAt(appIdx, dummy.matrix);
      sigBoxInst.setMatrixAt(appIdx, dummy.matrix);
      pushBtnInst.setMatrixAt(appIdx, dummy.matrix);
      collisionWorld.addCircle(px, pz, 0.24, 5.8);

      const redIdx = lensCursor;
      const amberIdx = lensCursor + 1;
      const greenIdx = lensCursor + 2;

      // Overhead lenses (3) + Post-mounted lenses (3)
      const localOffsets: [number, number, number][] = [
        [3.15, 5.56, 0.30], // overhead red
        [3.15, 5.18, 0.30], // overhead amber
        [3.15, 4.80, 0.30], // overhead green
        [0.22, 3.78, 0.37], // post red
        [0.22, 3.45, 0.37], // post amber
        [0.22, 3.12, 0.37], // post green
      ];

      for (let li = 0; li < 6; li++) {
        lensObj.position.set(localOffsets[li][0], localOffsets[li][1], localOffsets[li][2]);
        lensObj.rotation.set(0, 0, 0);
        lensObj.scale.setScalar(li < 3 ? 1.0 : 0.84);
        lensObj.updateMatrix();
        tempMat4.multiplyMatrices(dummy.matrix, lensObj.matrix);
        lensInst.setMatrixAt(lensCursor + li, tempMat4);
      }

      // Optional Green Filter Arrow pod on multi-lane Kowloon junctions
      let filterIdx = -1;
      if (it.hasFilterArrow) {
        filterIdx = filterCursor++;
        lensObj.position.set(2.62, 4.80, 0.27);
        lensObj.rotation.set(0, 0, 0);
        lensObj.scale.setScalar(1.0);
        lensObj.updateMatrix();
        tempMat4.multiplyMatrices(dummy.matrix, lensObj.matrix);
        filterArrowInst.setMatrixAt(filterIdx, tempMat4);
      }

      // Synchronized Pedestrian Standing Red Man (upper) & Walking Green Man (lower) facing sidewalk
      lensObj.position.set(-0.24, 2.71, 0.19);
      lensObj.rotation.set(0, 0, 0);
      lensObj.scale.setScalar(1.0);
      lensObj.updateMatrix();
      tempMat4.multiplyMatrices(dummy.matrix, lensObj.matrix);
      pedRedInst.setMatrixAt(appIdx, tempMat4);

      lensObj.position.set(-0.24, 2.39, 0.19);
      lensObj.updateMatrix();
      tempMat4.multiplyMatrices(dummy.matrix, lensObj.matrix);
      pedGreenInst.setMatrixAt(appIdx, tempMat4);

      // Red halo point right in front of overhead red lens
      tempVec.set(3.15, 5.56, 0.42).applyMatrix4(dummy.matrix);
      redHaloPositions[appIdx * 3] = tempVec.x;
      redHaloPositions[appIdx * 3 + 1] = tempVec.y;
      redHaloPositions[appIdx * 3 + 2] = tempVec.z;

      slots.push({
        axis: ap.axis,
        redIdx,
        amberIdx,
        greenIdx,
        haloIdx: appIdx,
        filterIdx,
        pedRedIdx: appIdx,
        pedGreenIdx: appIdx,
      });
      lensCursor += 6;
      appIdx++;
    }

    trafficLights.push({
      id: it.id,
      name: it.name,
      x: it.x,
      z: it.z,
      hw: it.wA * 0.5 + 3,
      hd: it.wB * 0.5 + 3,
      ax: it.ax,
      az: it.az,
      bx: it.bx,
      bz: it.bz,
      phaseOffset: (i * 5.7) % SIGNAL_CYCLE,
      hasFilterArrow: it.hasFilterArrow,
      aState: 'green',
      bState: 'red',
      aFilter: 'off',
      bFilter: 'off',
      aPed: 'red_stand',
      bPed: 'green_walk',
      lensSlots: slots,
      lastViolatedAt: -99,
    });
  }

  sigPoleInst.instanceMatrix.needsUpdate = true;
  sigBoxInst.instanceMatrix.needsUpdate = true;
  pushBtnInst.instanceMatrix.needsUpdate = true;
  lensInst.instanceMatrix.needsUpdate = true;
  filterArrowInst.instanceMatrix.needsUpdate = true;
  pedRedInst.instanceMatrix.needsUpdate = true;
  pedGreenInst.instanceMatrix.needsUpdate = true;
  scene.add(sigPoleInst, sigBoxInst, pushBtnInst, lensInst, filterArrowInst, pedRedInst, pedGreenInst);

  const redHaloGeo = new THREE.BufferGeometry();
  redHaloGeo.setAttribute('position', new THREE.BufferAttribute(redHaloPositions, 3));
  const redHaloColorAttr = new THREE.BufferAttribute(redHaloColors, 3);
  redHaloGeo.setAttribute('color', redHaloColorAttr);
  const redHaloPointsMat = new THREE.PointsMaterial({
    map: glowHaloTex,
    size: 2.35,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.46,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const redHaloPoints = new THREE.Points(redHaloGeo, redHaloPointsMat);
  scene.add(redHaloPoints);

  // Shared 1-light junction PointLight (hidden in Daylight so daytime shaders evaluate 0 point lights!)
  const junctionPointLights: THREE.PointLight[] = [
    new THREE.PointLight(0xff2622, 0, 20, 2.0),
  ];
  for (const jl of junctionPointLights) {
    jl.visible = false;
    scene.add(jl);
  }

  // =========================================================================
  // 4. INSTANCED STREETLAMPS + POINTS WARM HALOS + LOCALIZED LIGHT POOL
  // =========================================================================
  const lampHeadMat = new THREE.MeshStandardMaterial({
    color: 0xfff2d2,
    emissive: new THREE.Color(0xffd284),
    emissiveIntensity: 1.15, // ~30% subtle localized daylight glow
    roughness: 0.16,
    metalness: 0.2,
  });

  const lampPoleParts: THREE.BufferGeometry[] = [];
  {
    // Authentic HK galvanized tapered steel streetlamp mast + plinth collar + upswept swan-neck luminaire bracket
    const plinth = new THREE.CylinderGeometry(0.16, 0.19, 0.85, 8).toNonIndexed();
    plinth.translate(0, 0.425, 0);
    const p1 = new THREE.CylinderGeometry(0.085, 0.145, 7.2, 8).toNonIndexed();
    p1.translate(0, 4.0, 0);
    const armUp = new THREE.CylinderGeometry(0.052, 0.068, 2.25, 6).toNonIndexed();
    armUp.rotateZ(-Math.PI * 0.42); // Gently upswept Hong Kong luminaire bracket
    armUp.translate(1.06, 7.78, 0);
    const housing = new THREE.BoxGeometry(0.84, 0.14, 0.34).toNonIndexed();
    housing.translate(2.12, 8.04, 0);
    lampPoleParts.push(plinth, p1, armUp, housing);
  }
  const lampPoleGeo = mergeGeometries(lampPoleParts, false);
  const lampHeadGeo = new THREE.BoxGeometry(0.68, 0.08, 0.26);
  lampHeadGeo.translate(2.12, 7.95, 0);

  const lampCount = Math.max(1, city.lamps.length);
  const lampPoleInst = new THREE.InstancedMesh(lampPoleGeo, poleMat, lampCount);
  const lampHeadInst = new THREE.InstancedMesh(lampHeadGeo, lampHeadMat, lampCount);
  const lampHaloPos = new Float32Array(lampCount * 3);

  for (let i = 0; i < city.lamps.length; i++) {
    const l = city.lamps[i];
    dummy.position.set(l.x, 0, l.z);
    dummy.rotation.set(0, l.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    lampPoleInst.setMatrixAt(i, dummy.matrix);
    lampHeadInst.setMatrixAt(i, dummy.matrix);
    lampHaloPos[i * 3] = l.headX;
    lampHaloPos[i * 3 + 1] = l.headY + 0.22;
    lampHaloPos[i * 3 + 2] = l.headZ;
    collisionWorld.addCircle(l.x, l.z, 0.22);
  }
  lampPoleInst.instanceMatrix.needsUpdate = true;
  lampHeadInst.instanceMatrix.needsUpdate = true;
  scene.add(lampPoleInst, lampHeadInst);

  const lampHaloGeo = new THREE.BufferGeometry();
  lampHaloGeo.setAttribute('position', new THREE.BufferAttribute(lampHaloPos, 3));
  const lampHaloPointsMat = new THREE.PointsMaterial({
    map: glowHaloTex,
    color: 0xffd07a,
    size: 2.5,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lampHaloPoints = new THREE.Points(lampHaloGeo, lampHaloPointsMat);
  scene.add(lampHaloPoints);

  // 2 localized streetlamp PointLights (active at Sunset/Night; hidden in Daylight -> 0 point-light shader cost!)
  const lampPointLights: THREE.PointLight[] = [];
  const lampPoolSize = isSoftwareGPU ? 1 : 2;
  for (let i = 0; i < lampPoolSize; i++) {
    const pl = new THREE.PointLight(0xffcf7e, 0, 18, 2.0);
    pl.visible = false;
    scene.add(pl);
    lampPointLights.push(pl);
  }

  // =========================================================================
  // 5. MERGED & CHUNKED KOWLOON BUILDINGS WITH PODIUM RAIN CANOPIES, ARCHITECTURAL
  //    SETBACKS, CRUCIFORM TOWERS, PARAPETS & ROOFTOP EQUIPMENT (420m CHUNKS!)
  // =========================================================================
  const CHUNK_SIZE = 420;
  const chunkWalls = new Map<string, { style: FacadeStyleName; cx: number; cz: number; buf: RawBuffers }>();
  const chunkRoofs = new Map<string, { cx: number; cz: number; buf: RawBuffers }>();
  const chunkTrims = new Map<string, { cx: number; cz: number; buf: RawBuffers }>();
  const chunkCullList: { mesh: THREE.Mesh; wx: number; wz: number; isWall: boolean }[] = [];
  const clutterPlacements: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }[] = [];
  const waterTankPlacements: { x: number; y: number; z: number; s: number }[] = [];
  const hvacPlacements: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }[] = [];

  for (let i = 0; i < city.buildings.length; i++) {
    const b = city.buildings[i];
    collisionWorld.addBox(b.x, b.z, b.w * 0.5, b.d * 0.5, b.yaw);

    const cx = Math.floor(b.x / CHUNK_SIZE);
    const cz = Math.floor(b.z / CHUNK_SIZE);
    const roofKey = `${cx}_${cz}`;
    let roofEntry = chunkRoofs.get(roofKey);
    if (!roofEntry) {
      roofEntry = { cx, cz, buf: makeRawBuffers() };
      chunkRoofs.set(roofKey, roofEntry);
    }
    let trimEntry = chunkTrims.get(roofKey);
    if (!trimEntry) {
      trimEntry = { cx, cz, buf: makeRawBuffers() };
      chunkTrims.set(roofKey, trimEntry);
    }

    const getWallBuf = (style: FacadeStyleName): RawBuffers => {
      const k = `${cx}_${cz}_${style}`;
      let entry = chunkWalls.get(k);
      if (!entry) {
        entry = { style, cx, cz, buf: makeRawBuffers() };
        chunkWalls.set(k, entry);
      }
      return entry.buf;
    };

    const arch = b.archetype ?? (b.hasPodium ? 'podium_tower' : 'tonglau_arcade');
    const cosB = Math.cos(b.yaw);
    const sinB = Math.sin(b.yaw);
    const canopyTint = arch === 'tonglau_arcade' ? 0xd2ccc0 : arch === 'industrial_block' ? 0xbec2c6 : 0xc8cdd4;
    let topW = b.w;
    let topD = b.d;

    if (arch === 'tonglau_arcade') {
      // Classic Kowloon Tong Lau: ground-floor bilingual shopfronts + cantilevered sidewalk rain canopy
      // + weathered pastel composite upper residential block + concrete roof parapet lip (IMG_4860!)
      const podH = 4.6;
      appendBuildingBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w, b.d, 0, podH, b.yaw, 0xffffff, 18, 5.2, true);
      // Cantilevered Hong Kong sidewalk rain canopy awning at y = 4.15..4.60m (strictly inside sidewalk setback)
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.15, b.d + 1.15, 4.18, 4.62, b.yaw, canopyTint, 12, 4, false);
      // Upper Tong Lau block slightly overhangs shopfront recessed arcade (騎樓 character)
      appendBuildingBox(getWallBuf('tonglau'), roofEntry.buf, b.x, b.z, b.w + 0.25, b.d + 0.25, podH, b.h, b.yaw, b.tint, 14, 18, false);
      // Concrete roof parapet rim
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 0.45, b.d + 0.45, b.h - 0.1, b.h + 0.85, b.yaw, b.tint, 14, 4, false);
      topW = b.w;
      topD = b.d;
    } else if (arch === 'industrial_block') {
      // Lai Chi Kok / Cheung Sha Wan Flatted Factory Block (IMG_4853 & IMG_4856):
      // Heavy commercial/loading podium + wide horizontal ribbon-window block + setback roof mechanical room
      const podH = 6.2;
      appendBuildingBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.4, b.d + 0.4, 0, podH, b.yaw, 0xf2f0eb, 20, 6.8, true);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.25, b.d + 1.25, 4.45, 4.92, b.yaw, canopyTint, 12, 4, false);
      const mainH = b.h * 0.90;
      appendBuildingBox(getWallBuf('industrial'), roofEntry.buf, b.x, b.z, b.w * 0.96, b.d * 0.96, podH, mainH, b.yaw, b.tint, 18, 22, false);
      // Stepped concrete mechanical crown tier
      appendBuildingBox(getWallBuf('industrial'), roofEntry.buf, b.x, b.z, b.w * 0.72, b.d * 0.70, mainH, b.h, b.yaw, 0xd8d6d0, 18, 22, false);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.98, b.d * 0.98, mainH - 0.1, mainH + 0.9, b.yaw, 0xcac8c2, 14, 4, false);
      topW = b.w * 0.72;
      topD = b.d * 0.70;
    } else if (arch === 'cruciform') {
      // Iconic HK Cruciform / Harmony Residential Tower (Mei Foo / Un Chau Estate — IMG_4857 & 204530!)
      const podH = 7.4;
      appendBuildingBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.5, b.d + 0.5, 0, podH, b.yaw, 0xffffff, 20, 7.6, true);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.3, b.d + 1.3, 4.5, 4.95, b.yaw, canopyTint, 12, 4, false);
      // Intersecting '+' cruciform wings rising cleanly above the commercial podium
      appendBuildingBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.94, b.d * 0.52, podH, b.h, b.yaw, b.tint, 14, 22, false);
      appendBuildingBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.52, b.d * 0.94, podH, b.h, b.yaw, b.tint, 14, 22, false);
      topW = b.w * 0.52;
      topD = b.d * 0.52;
    } else if (arch === 'stepped_tower' && b.hasPodium) {
      // Multi-tier Kowloon Commercial / Residential High-Rise with podium, rain canopy, recessed shaft & upper crown setback
      const podH = 8.2;
      const midH = b.h * 0.84;
      appendBuildingBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.5, b.d + 0.5, 0, podH, b.yaw, 0xffffff, 20, 8.2, true);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.3, b.d + 1.3, 4.4, 4.88, b.yaw, canopyTint, 12, 4, false);
      // Podium cornice coping band
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 0.75, b.d + 0.75, podH - 0.15, podH + 0.55, b.yaw, 0xd4d2cc, 12, 4, false);
      // Recessed main shaft
      appendBuildingBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.88, b.d * 0.88, podH, midH, b.yaw, b.tint, 15, 22, false);
      // Upper architectural setback crown tier
      appendBuildingBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.72, b.d * 0.72, midH, b.h, b.yaw, b.tint, 15, 22, false);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.74, b.d * 0.74, b.h - 0.1, b.h + 0.85, b.yaw, 0xc8ccd0, 14, 4, false);
      topW = b.w * 0.72;
      topD = b.d * 0.72;
    } else if (b.hasPodium) {
      const podH = 7.0;
      appendBuildingBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.4, b.d + 0.4, 0, podH, b.yaw, 0xffffff, 18, 7.2, true);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.15, b.d + 1.15, 4.35, 4.80, b.yaw, canopyTint, 12, 4, false);
      appendBuildingBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.90, b.d * 0.90, podH, b.h, b.yaw, b.tint, 15, 22, false);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.92, b.d * 0.92, b.h - 0.1, b.h + 0.75, b.yaw, 0xd0cec8, 14, 4, false);
      topW = b.w * 0.90;
      topD = b.d * 0.90;
    } else {
      appendBuildingBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w, b.d, 0, b.h, b.yaw, b.tint, 15, 22, true);
      appendBuildingBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 0.25, b.d + 0.25, b.h - 0.1, b.h + 0.75, b.yaw, 0xd0cec8, 14, 4, false);
    }

    // Authentic Hong Kong Rooftop Equipment Ensembles (staircase penthouses, stainless water tanks, HVAC chillers)
    if (!isSoftwareGPU) {
      if (i % 2 === 0) {
        const pw = Math.max(3.6, topW * 0.34);
        const pd = Math.max(3.6, topD * 0.32);
        const ph = 2.6 + (i % 4) * 1.05;
        const ox = topW * 0.14 * (i % 4 === 0 ? 1 : -1);
        const oz = topD * 0.12 * (i % 6 < 3 ? 1 : -1);
        clutterPlacements.push({
          x: b.x + ox * cosB + oz * sinB,
          y: b.h + ph * 0.5,
          z: b.z - ox * sinB + oz * cosB,
          sx: pw,
          sy: ph,
          sz: pd,
          yaw: b.yaw,
        });
      }
      if (i % 3 === 0 && topW > 11) {
        const tx = -topW * 0.22;
        const tz = topD * 0.18;
        waterTankPlacements.push({
          x: b.x + tx * cosB + tz * sinB,
          y: b.h + 1.1,
          z: b.z - tx * sinB + tz * cosB,
          s: 0.85 + (i % 3) * 0.28,
        });
      }
      if (i % 3 === 1 && topW > 13 && topD > 11) {
        const hx = topW * 0.18;
        const hz = -topD * 0.18;
        hvacPlacements.push({
          x: b.x + hx * cosB + hz * sinB,
          y: b.h + 0.95,
          z: b.z - hx * sinB + hz * cosB,
          sx: Math.min(6.4, topW * 0.28),
          sy: 1.85,
          sz: Math.min(3.8, topD * 0.22),
          yaw: b.yaw,
        });
      }
    }
  }

  for (const entry of chunkWalls.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), chunkFacadeMats[entry.style]);
    mesh.castShadow = false; // Enabled dynamically only within ±340m of player car!
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkCullList.push({
      mesh,
      wx: (entry.cx + 0.5) * CHUNK_SIZE,
      wz: (entry.cz + 0.5) * CHUNK_SIZE,
      isWall: true,
    });
  }

  // Merged Concrete Podium Canopies & Rooftop Parapet Coping Trims (1 draw call per chunk!)
  const trimConcreteMat = new THREE.MeshStandardMaterial({
    map: medianConcrete.map,
    normalMap: medianConcrete.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.82,
    metalness: 0.08,
    vertexColors: true,
  });
  for (const entry of chunkTrims.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), trimConcreteMat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkCullList.push({
      mesh,
      wx: (entry.cx + 0.5) * CHUNK_SIZE,
      wz: (entry.cz + 0.5) * CHUNK_SIZE,
      isWall: false,
    });
  }

  const roofMat = new THREE.MeshStandardMaterial({
    map: roofTex.map,
    normalMap: roofTex.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.88,
    metalness: 0.08,
    vertexColors: true,
  });
  for (const entry of chunkRoofs.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), roofMat);
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkCullList.push({
      mesh,
      wx: (entry.cx + 0.5) * CHUNK_SIZE,
      wz: (entry.cz + 0.5) * CHUNK_SIZE,
      isWall: false,
    });
  }

  if (clutterPlacements.length > 0) {
    const clutterMat = new THREE.MeshStandardMaterial({ color: 0xa4a6a8, roughness: 0.78, metalness: 0.12 });
    const clutterGeo = new THREE.BoxGeometry(1, 1, 1);
    const clutterInst = new THREE.InstancedMesh(clutterGeo, clutterMat, clutterPlacements.length);
    for (let i = 0; i < clutterPlacements.length; i++) {
      const c = clutterPlacements[i];
      dummy.position.set(c.x, c.y, c.z);
      dummy.rotation.set(0, c.yaw, 0);
      dummy.scale.set(c.sx, c.sy, c.sz);
      dummy.updateMatrix();
      clutterInst.setMatrixAt(i, dummy.matrix);
    }
    clutterInst.instanceMatrix.needsUpdate = true;
    scene.add(clutterInst);
  }

  if (waterTankPlacements.length > 0) {
    const tankMat = new THREE.MeshStandardMaterial({ color: 0xcbd2da, roughness: 0.32, metalness: 0.76, envMapIntensity: 1.5 });
    const tankGeo = new THREE.CylinderGeometry(1.15, 1.15, 2.2, 10);
    const tankInst = new THREE.InstancedMesh(tankGeo, tankMat, waterTankPlacements.length);
    for (let i = 0; i < waterTankPlacements.length; i++) {
      const t = waterTankPlacements[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(t.s);
      dummy.updateMatrix();
      tankInst.setMatrixAt(i, dummy.matrix);
    }
    tankInst.instanceMatrix.needsUpdate = true;
    scene.add(tankInst);
  }

  if (hvacPlacements.length > 0) {
    const hvacMat = new THREE.MeshStandardMaterial({ color: 0x626a74, roughness: 0.56, metalness: 0.45 });
    const hvacGeo = new THREE.BoxGeometry(1, 1, 1);
    const hvacInst = new THREE.InstancedMesh(hvacGeo, hvacMat, hvacPlacements.length);
    for (let i = 0; i < hvacPlacements.length; i++) {
      const h = hvacPlacements[i];
      dummy.position.set(h.x, h.y, h.z);
      dummy.rotation.set(0, h.yaw, 0);
      dummy.scale.set(h.sx, h.sy, h.sz);
      dummy.updateMatrix();
      hvacInst.setMatrixAt(i, dummy.matrix);
    }
    hvacInst.instanceMatrix.needsUpdate = true;
    scene.add(hvacInst);
  }

  // =========================================================================
  // 6. INSTANCED HONG KONG BANYAN TREES (OPTIMIZED SHADOW PASS!)
  // =========================================================================
  if (city.trees.length > 0) {
    const barkMat = new THREE.MeshStandardMaterial({ color: 0x4f4338, roughness: 0.94 });
    const leafMat = new THREE.MeshStandardMaterial({
      map: leafTex,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.72,
      metalness: 0.0,
      envMapIntensity: 0.75,
    });

    const trunkParts: THREE.BufferGeometry[] = [];
    {
      const mainT = new THREE.CylinderGeometry(0.24, 0.38, 4.2, 7).toNonIndexed();
      mainT.translate(0, 2.1, 0);
      trunkParts.push(mainT);
      for (const [bx, bz, tiltX, tiltZ] of [
        [0.45, 0.25, 0.22, -0.35],
        [-0.45, -0.22, -0.20, 0.35],
      ]) {
        const limb = new THREE.CylinderGeometry(0.11, 0.18, 2.3, 6).toNonIndexed();
        limb.rotateX(tiltX);
        limb.rotateZ(tiltZ);
        limb.translate(bx, 4.1, bz);
        trunkParts.push(limb);
      }
    }
    const trunkGeo = mergeGeometries(trunkParts, false);

    const cardParts: THREE.BufferGeometry[] = [];
    const cardSpecs: [number, number, number, number, number][] = [
      [0, 5.5, 0, 0.18, 0],
      [0, 5.5, 0, -0.18, Math.PI * 0.5],
      [0.4, 5.9, 0.35, 0.28, Math.PI * 0.25],
      [-0.4, 5.9, -0.35, -0.25, -Math.PI * 0.25],
      [0.1, 6.5, -0.2, Math.PI * 0.42, 0.3],
    ];
    for (const [cx, cy, cz, rx, ry] of cardSpecs) {
      const p = new THREE.PlaneGeometry(5.6, 4.5).toNonIndexed();
      p.rotateX(rx);
      p.rotateY(ry);
      p.translate(cx, cy, cz);
      cardParts.push(p);
    }
    const canopyGeo = mergeGeometries(cardParts, false);

    const trunkInst = new THREE.InstancedMesh(trunkGeo, barkMat, city.trees.length);
    trunkInst.castShadow = !isSoftwareGPU;
    trunkInst.receiveShadow = true;

    // Disable alpha-tested customDepthMaterial shadow pass on 10,000+ double-sided leaf cards (massive GPU win!)
    const canopyInst = new THREE.InstancedMesh(canopyGeo, leafMat, city.trees.length);
    canopyInst.castShadow = false;
    canopyInst.receiveShadow = true;

    for (let i = 0; i < city.trees.length; i++) {
      const t = city.trees[i];
      dummy.position.set(t.x, 0, t.z);
      dummy.rotation.set(0, t.yaw, 0);
      dummy.scale.setScalar(t.scale);
      dummy.updateMatrix();
      trunkInst.setMatrixAt(i, dummy.matrix);
      canopyInst.setMatrixAt(i, dummy.matrix);
      collisionWorld.addCircle(t.x, t.z, 0.38 * t.scale);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    scene.add(trunkInst, canopyInst);
  }

  // =========================================================================
  // 7. ICONIC REAL HONG KONG KOWLOON LANDMARKS (REAL LAT/LON POSITIONS)
  // =========================================================================
  const registerLandmarkFootprint = (
    x: number,
    z: number,
    w: number,
    d: number,
    h: number,
    yaw: number,
    style: FacadeStyleName,
  ) => {
    collisionWorld.addBox(x, z, w * 0.5, d * 0.5, yaw);
    buildings.push({ x, z, w, d, h, yaw, style, tint: 0xffffff, isLandmark: true });
  };

  // 7A. TST Clock Tower (1915 Red Brick Landmark)
  {
    const [x, z] = ll(22.2935, 114.1694);
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(10.5, 42, 10.5), getLandmarkFacadeMat('clockbrick', 1, 2));
    tower.position.y = 21;
    tower.castShadow = true;
    tower.receiveShadow = true;
    g.add(tower);
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4, 5.2, 11, 8),
      new THREE.MeshStandardMaterial({ color: 0x3b6052, metalness: 0.6, roughness: 0.35 }),
    );
    cap.position.y = 47.5;
    g.add(cap);
    scene.add(g);
    registerLandmarkFootprint(x, z, 11, 11, 44, 0, 'clockbrick');
  }

  // 7B. Hong Kong Cultural Centre (Iconic Sweeping Sloped Roof)
  {
    const [x, z] = ll(22.2937, 114.1705);
    const mat = new THREE.MeshStandardMaterial({ color: 0xcabfb0, roughness: 0.78, metalness: 0.06 });
    const shape = new THREE.Shape();
    shape.moveTo(-26, 0);
    shape.lineTo(26, 0);
    shape.lineTo(22, 22);
    shape.quadraticCurveTo(0, 11, -22, 24);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 24, bevelEnabled: false });
    geo.translate(0, 0, -12);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, 0, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    registerLandmarkFootprint(x, z, 52, 24, 24, 0, 'peninsula');
  }

  // 7C. Hong Kong Space Museum (Iconic White Geodesic Egg Dome)
  {
    const [x, z] = ll(22.2942, 114.1719);
    const domeMat = new THREE.MeshPhysicalMaterial({
      color: 0xeae5db,
      roughness: 0.38,
      metalness: 0.1,
      clearcoat: 0.45,
      envMapIntensity: 1.5,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(15.5, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.56), domeMat);
    dome.scale.set(1.22, 0.88, 1.0);
    dome.position.set(x, 2.5, z);
    dome.castShadow = true;
    dome.receiveShadow = true;
    scene.add(dome);
    const base = new THREE.Mesh(new THREE.BoxGeometry(36, 4.2, 26), new THREE.MeshStandardMaterial({ color: 0xc8c2b6, roughness: 0.8 }));
    base.position.set(x, 2.1, z);
    scene.add(base);
    registerLandmarkFootprint(x, z, 36, 26, 16, 0, 'peninsula');
  }

  // 7D. The Peninsula Hong Kong (1928 Colonial Facade + Turquoise Canopy + Forecourt Fountain + Twin Helipads — IMG_4842/4843!)
  {
    const [x, z] = ll(22.2955, 114.1711);
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const penMat = getLandmarkFacadeMat('peninsula', 3, 2);
    const main = new THREE.Mesh(new THREE.BoxGeometry(46, 24, 20), penMat);
    main.position.y = 12;
    main.castShadow = true;
    main.receiveShadow = true;
    g.add(main);
    // Iconic Peninsula turquoise-green forecourt canopy & fountain (IMG_4842!)
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x2b8c7c, roughness: 0.42, metalness: 0.25 });
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(28, 1.1, 6.2), canopyMat);
    canopy.position.set(0, 5.4, 12.6);
    g.add(canopy);
    const fountainBase = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.5, 0.65, 18), new THREE.MeshStandardMaterial({ color: 0xe5e0d4, roughness: 0.65 }));
    fountainBase.position.set(0, 0.32, 13.8);
    g.add(fountainBase);
    const fountainWater = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.7, 0.72, 18), new THREE.MeshStandardMaterial({ color: 0x32a8c8, roughness: 0.12, metalness: 0.25 }));
    fountainWater.position.set(0, 0.34, 13.8);
    g.add(fountainWater);

    const rearTower = new THREE.Mesh(new THREE.BoxGeometry(30, 92, 14), getLandmarkFacadeMat('peninsula', 2, 5));
    rearTower.position.set(0, 46, -6);
    rearTower.castShadow = true;
    g.add(rearTower);

    // Iconic Twin Green Circular Rooftop Helipads ("H") on The Peninsula Tower (IMG_4843!)
    const heliMat = new THREE.MeshStandardMaterial({ map: createHelipadTexture(), transparent: true, roughness: 0.6 });
    for (const hx of [-7.2, 7.2]) {
      const pad = new THREE.Mesh(new THREE.PlaneGeometry(11.5, 11.5), heliMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(hx, 92.25, -6);
      g.add(pad);
    }
    scene.add(g);
    registerLandmarkFootprint(x, z, 46, 22, 92, 0, 'peninsula');
  }

  // 7E. K11 MUSEA & Victoria Dockside (Rosewood 255m Tower)
  {
    const [kx, kz] = ll(22.2948, 114.1745);
    const musea = new THREE.Mesh(new THREE.BoxGeometry(54, 34, 38), getLandmarkFacadeMat('goldglass', 3, 2));
    musea.position.set(kx, 17, kz);
    musea.castShadow = true;
    musea.receiveShadow = true;
    scene.add(musea);
    registerLandmarkFootprint(kx, kz, 54, 38, 34, 0, 'goldglass');

    const [vx, vz] = ll(22.2952, 114.1753);
    const dockside = new THREE.Mesh(new THREE.BoxGeometry(36, 255, 34), getLandmarkFacadeMat('glass', 3, 12));
    dockside.position.set(vx, 127.5, vz);
    dockside.castShadow = true;
    scene.add(dockside);
    registerLandmarkFootprint(vx, vz, 36, 34, 255, 0, 'glass');
  }

  // 7F. Harbour City & China Hong Kong City (Golden Twin Towers)
  {
    const [hx, hz] = ll(22.2970, 114.1678);
    const hc = new THREE.Mesh(new THREE.BoxGeometry(32, 30, 120), getLandmarkFacadeMat('podium', 6, 2));
    hc.position.set(hx, 15, hz);
    hc.castShadow = true;
    hc.receiveShadow = true;
    scene.add(hc);
    registerLandmarkFootprint(hx, hz, 32, 120, 30, 0, 'podium');

    const [cx, cz] = ll(22.2995, 114.1680);
    const goldMat = getLandmarkFacadeMat('goldglass', 2, 5);
    for (const dz of [-18, 18]) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(24, 78, 22), goldMat);
      t.position.set(cx, 39, cz + dz);
      t.castShadow = true;
      scene.add(t);
    }
    registerLandmarkFootprint(cx, cz, 26, 60, 78, 0, 'goldglass');
  }

  // 7G. Kowloon Mosque (White Marble Dome + 4 Minarets)
  {
    const [mx, mz] = ll(22.2992, 114.1714);
    const marbleMat = new THREE.MeshPhysicalMaterial({
      color: 0xf4f1ea,
      roughness: 0.34,
      clearcoat: 0.35,
      envMapIntensity: 1.4,
    });
    const g = new THREE.Group();
    g.position.set(mx, 0, mz);
    const body = new THREE.Mesh(new THREE.BoxGeometry(26, 13, 24), marbleMat);
    body.position.y = 6.5;
    body.castShadow = true;
    g.add(body);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(7.2, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), marbleMat);
    dome.position.y = 13;
    g.add(dome);
    for (const [sx, sz] of [[-12, -11], [12, -11], [-12, 11], [12, 11]]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.15, 22, 10), marbleMat);
      m.position.set(sx, 11, sz);
      g.add(m);
    }
    scene.add(g);
    registerLandmarkFootprint(mx, mz, 28, 26, 22, 0, 'peninsula');
  }

  // 7H. ICC (International Commerce Centre, 484m — Hong Kong's Tallest Skyscraper!)
  {
    const [ix, iz] = ll(22.3025, 114.1608);
    const g = new THREE.Group();
    g.position.set(ix, 0, iz);
    const iccMat = getLandmarkFacadeMat('glass', 4, 22);
    // Iconic tapered main monolith (flared skirt at base -> tapered crown at 484m)
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(26, 36, 464, 4), iccMat);
    shaft.rotation.y = Math.PI * 0.25;
    shaft.position.y = 232;
    shaft.castShadow = true;
    g.add(shaft);
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(36, 46, 34, 4), iccMat);
    skirt.rotation.y = Math.PI * 0.25;
    skirt.position.y = 17;
    g.add(skirt);
    const crown = new THREE.Mesh(new THREE.BoxGeometry(36, 22, 36), getLandmarkFacadeMat('glass', 3, 2));
    crown.position.y = 473;
    g.add(crown);
    scene.add(g);
    registerLandmarkFootprint(ix, iz, 66, 66, 484, 0, 'glass');
  }

  // 7I. M+ Museum (Iconic Inverted-T Waterfront Monolith)
  {
    const [mx, mz] = ll(22.3003, 114.1600);
    const g = new THREE.Group();
    g.position.set(mx, 0, mz);
    const podiumMat = new THREE.MeshStandardMaterial({ color: 0xc2c5c8, roughness: 0.72, metalness: 0.12 });
    const ledSlabMat = getLandmarkFacadeMat('glass', 5, 4);
    const horiz = new THREE.Mesh(new THREE.BoxGeometry(118, 16, 46), podiumMat);
    horiz.position.y = 8;
    horiz.castShadow = true;
    horiz.receiveShadow = true;
    g.add(horiz);
    const vert = new THREE.Mesh(new THREE.BoxGeometry(72, 68, 14), ledSlabMat);
    vert.position.y = 44;
    vert.castShadow = true;
    g.add(vert);
    scene.add(g);
    registerLandmarkFootprint(mx, mz, 118, 46, 78, 0, 'glass');
  }

  // 7J. Hong Kong Palace Museum (Golden Cantilevered Trapezoidal Pavilion)
  {
    const [px, pz] = ll(22.3014, 114.1570);
    const goldStoneMat = new THREE.MeshPhysicalMaterial({
      color: 0xc9b489,
      metalness: 0.42,
      roughness: 0.36,
      clearcoat: 0.4,
      envMapIntensity: 1.5,
    });
    const pm = new THREE.Mesh(new THREE.CylinderGeometry(32, 24, 30, 4), goldStoneMat);
    pm.rotation.y = Math.PI * 0.25;
    pm.position.set(px, 15, pz);
    pm.castShadow = true;
    pm.receiveShadow = true;
    scene.add(pm);
    registerLandmarkFootprint(px, pz, 46, 46, 30, 0, 'goldglass');
  }

  // 7K. Langham Place (255m Mong Kok Landmark Tower)
  {
    const [lx, lz] = ll(22.3182, 114.1688);
    const lp = new THREE.Mesh(new THREE.BoxGeometry(34, 255, 34), getLandmarkFacadeMat('glass', 3, 12));
    lp.position.set(lx, 127.5, lz);
    lp.castShadow = true;
    scene.add(lp);
    const crown = new THREE.Mesh(new THREE.ConeGeometry(24, 28, 4), getLandmarkFacadeMat('goldglass', 2, 2));
    crown.rotation.y = Math.PI * 0.25;
    crown.position.set(lx, 268, lz);
    scene.add(crown);
    registerLandmarkFootprint(lx, lz, 36, 36, 255, 0, 'glass');
  }

  // 7L. Mong Kok Stadium is built in ultra-high detail inside InfrastructureBuilder.ts!

  // 7M. Hong Kong Coliseum (Iconic Hung Hom Inverted Pyramid Arena)
  {
    const [cx, cz] = ll(22.3020, 114.1816);
    const colMat = new THREE.MeshPhysicalMaterial({
      color: 0xd0d4dc,
      roughness: 0.42,
      metalness: 0.25,
      clearcoat: 0.35,
      envMapIntensity: 1.4,
    });
    const arena = new THREE.Mesh(new THREE.CylinderGeometry(42, 26, 30, 4), colMat);
    arena.rotation.y = Math.PI * 0.25;
    arena.position.set(cx, 15, cz);
    arena.castShadow = true;
    arena.receiveShadow = true;
    scene.add(arena);
    registerLandmarkFootprint(cx, cz, 56, 56, 30, 0, 'highrise');
  }

  // 7N. Hong Kong Polytechnic University (PolyU Red-Brick Stepped Blocks)
  {
    const [px, pz] = ll(22.3042, 114.1795);
    const brickMat = getLandmarkFacadeMat('brick', 3, 2);
    const offsets: [number, number, number, number, number][] = [
      [-28, -20, 32, 24, 34],
      [24, -18, 34, 24, 42],
      [0, 22, 46, 22, 30],
    ];
    for (const [ox, oz, w, d, h] of offsets) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), brickMat);
      b.position.set(px + ox, h * 0.5, pz + oz);
      b.castShadow = true;
      b.receiveShadow = true;
      scene.add(b);
      registerLandmarkFootprint(px + ox, pz + oz, w, d, h, 0, 'brick');
    }
  }

  // Helper guaranteeing NO landmark ever overlaps a ground road, roundabout, or elevated flyover
  const isLandmarkClear = (x: number, z: number, w: number, d: number, yaw: number): boolean => {
    const clr = obbClearanceFromRoads(x, z, w, d, yaw, true);
    return clr.minClear >= 1.5 && clr.minElevatedClear >= 3.0;
  };

  // 7O. Mei Foo Sun Chuen (美孚新邨 — Iconic Cruciform 20-Storey Residential Tower Clusters matching 1985 Map!)
  {
    const mfWallMat = getLandmarkFacadeMat('highrise', 2, 4);
    const mfGreenRoofMat = new THREE.MeshStandardMaterial({ color: 0x4f7a4c, roughness: 0.85 });
    const mfGreyRoofMat = new THREE.MeshStandardMaterial({ color: 0x7a8088, roughness: 0.88 });
    const mfPodiumMat = getLandmarkFacadeMat('podium', 2, 1);

    const buildCruciformTower = (lat: number, lon: number, h: number, yaw: number, greenRoof: boolean) => {
      const [tx, tz] = ll(lat, lon);
      if (!isLandmarkClear(tx, tz, 24, 24, yaw)) return;
      const grp = new THREE.Group();
      grp.position.set(tx, 0, tz);
      grp.rotation.y = yaw;

      // Ground-level commercial podium
      const pod = new THREE.Mesh(new THREE.BoxGeometry(24, 6.2, 24), mfPodiumMat);
      pod.position.y = 3.1;
      pod.castShadow = !isSoftwareGPU;
      pod.receiveShadow = true;
      grp.add(pod);

      // Authentic Mei Foo '+' Cruciform Tower Wings
      const armA = new THREE.Mesh(new THREE.BoxGeometry(24, h - 6.2, 10.5), mfWallMat);
      armA.position.y = 6.2 + (h - 6.2) * 0.5;
      armA.castShadow = !isSoftwareGPU;
      armA.receiveShadow = true;
      grp.add(armA);

      const armB = new THREE.Mesh(new THREE.BoxGeometry(10.5, h - 6.2, 24), mfWallMat);
      armB.position.y = 6.2 + (h - 6.2) * 0.5;
      armB.castShadow = !isSoftwareGPU;
      armB.receiveShadow = true;
      grp.add(armB);

      // Iconic green/grey cruciform rooftop cap
      const rMat = greenRoof ? mfGreenRoofMat : mfGreyRoofMat;
      const capA = new THREE.Mesh(new THREE.BoxGeometry(23.6, 0.7, 10.1), rMat);
      capA.position.y = h + 0.35;
      const capB = new THREE.Mesh(new THREE.BoxGeometry(10.1, 0.7, 23.6), rMat);
      capB.position.y = h + 0.35;
      grp.add(capA, capB);

      scene.add(grp);
      registerLandmarkFootprint(tx, tz, 24, 24, h, yaw, 'highrise');
    };

    const mfTowers: [number, number, number, number, boolean][] = [
      // South of Broadway (Stages 1 to 4, matching 1985 Mei Foo Sun Chuen layout)
      [22.3357, 114.1407, 60, 0.08, false],
      [22.3356, 114.1398, 62, 0.08, true],
      [22.3356, 114.1389, 60, 0.10, false],
      [22.3355, 114.1380, 64, 0.12, true],
      [22.3352, 114.1393, 60, 0.10, false],
      [22.3352, 114.1383, 62, 0.12, true],
      [22.3354, 114.1370, 58, 0.16, true],
      [22.3360, 114.1365, 60, 0.15, false],
      // Between Broadway & Kwai Chung Rd Flyover (Glee Path block)
      [22.3366, 114.1388, 60, 0.08, false],
      [22.3367, 114.1378, 62, 0.10, true],
      // North of Lai Wan Rd / Nassau St / Mount Sterling Mall (Stages 5 to 8)
      [22.3380, 114.1400, 62, 0.10, false],
      [22.3388, 114.1391, 60, 0.12, true],
      [22.3393, 114.1386, 64, 0.14, false],
      [22.3389, 114.1381, 60, 0.10, true],
      [22.3378, 114.1375, 62, 0.12, false],
      [22.3391, 114.1378, 58, 0.14, true],
    ];
    for (const [lat, lon, h, yaw, gr] of mfTowers) {
      buildCruciformTower(lat, lon, h, yaw, gr);
    }
  }

  // 7P. Mei Foo Bus Terminus (美孚巴士總站 underneath Kwai Chung Rd Flyover!)
  {
    const [bx, bz] = ll(22.3368, 114.1400);
    const termGrp = new THREE.Group();
    termGrp.position.set(bx, 0, bz);
    termGrp.rotation.y = 0.08;

    const kmbRedMat = new THREE.MeshPhysicalMaterial({ color: 0xc82026, roughness: 0.25, clearcoat: 0.75 });
    const kmbGoldMat = new THREE.MeshPhysicalMaterial({ color: 0xd0a860, roughness: 0.25, clearcoat: 0.75 });
    const busGlass = new THREE.MeshPhysicalMaterial({ color: 0x162430, roughness: 0.1, metalness: 0.45 });
    const bayRoofMat = new THREE.MeshStandardMaterial({ color: 0xd6dbe2, roughness: 0.45, metalness: 0.4 });

    // Concrete bus bay slab + boarding island shelters
    const apron = new THREE.Mesh(new THREE.BoxGeometry(34, 0.16, 22), new THREE.MeshStandardMaterial({ color: 0x353942, roughness: 0.85 }));
    apron.position.y = 0.08;
    termGrp.add(apron);

    for (const rz of [-6.5, 0, 6.5]) {
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(24, 0.18, 1.8), bayRoofMat);
      canopy.position.set(0, 2.85, rz);
      termGrp.add(canopy);
      for (const px of [-9, 0, 9]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.8, 6), poleMat);
        post.position.set(px, 1.4, rz);
        termGrp.add(post);
      }
    }

    // Parked KMB double-decker buses lined up in the Mei Foo Bus Terminus bays
    const parkedSpecs: [number, number, boolean][] = [
      [-6, -3.4, true],
      [6, -3.4, false],
      [-5, 3.4, false],
      [7, 3.4, true],
    ];
    for (const [px, pz, isRed] of parkedSpecs) {
      const b = new THREE.Group();
      b.position.set(px, 0.18, pz);
      const body = new THREE.Mesh(new THREE.BoxGeometry(10.4, 3.6, 2.5), isRed ? kmbRedMat : kmbGoldMat);
      body.position.y = 2.05;
      body.castShadow = !isSoftwareGPU;
      b.add(body);
      const win = new THREE.Mesh(new THREE.BoxGeometry(9.6, 1.7, 2.55), busGlass);
      win.position.y = 2.6;
      b.add(win);
      termGrp.add(b);
    }
    scene.add(termGrp);
  }

  // 7Q. KMB Headquarters (九巴總部), KMB Lai Chi Kok Bus Depot (九巴車廠) & PCCW Centre
  {
    // KMB Headquarters (distinctive modern office block at Po Lun St × Lai Chi Kok Rd)
    const [hqX, hqZ] = ll(22.3356, 114.1418);
    if (isLandmarkClear(hqX, hqZ, 34, 26, 0)) {
      const kmbHq = new THREE.Mesh(new THREE.BoxGeometry(34, 48, 26), getLandmarkFacadeMat('highrise', 3, 3));
      kmbHq.position.set(hqX, 24, hqZ);
      kmbHq.castShadow = !isSoftwareGPU;
      kmbHq.receiveShadow = true;
      scene.add(kmbHq);
      const kmbStrip = new THREE.Mesh(
        new THREE.BoxGeometry(34.6, 2.4, 26.6),
        new THREE.MeshStandardMaterial({ color: 0xc81d25, roughness: 0.35 }),
      );
      kmbStrip.position.set(hqX, 46.5, hqZ);
      scene.add(kmbStrip);
      registerLandmarkFootprint(hqX, hqZ, 34, 26, 48, 0, 'highrise');
    }

    // KMB Lai Chi Kok Bus Depot (wide multi-deck white/grey concrete bus depot)
    const [dpX, dpZ] = ll(22.3352, 114.1432);
    if (isLandmarkClear(dpX, dpZ, 54, 38, 0)) {
      const depot = new THREE.Mesh(new THREE.BoxGeometry(54, 22, 38), new THREE.MeshStandardMaterial({ color: 0xd8dce2, roughness: 0.78 }));
      depot.position.set(dpX, 11, dpZ);
      depot.castShadow = !isSoftwareGPU;
      depot.receiveShadow = true;
      scene.add(depot);
      const depotRedBand = new THREE.Mesh(
        new THREE.BoxGeometry(54.4, 1.8, 38.4),
        new THREE.MeshStandardMaterial({ color: 0xc81d25, roughness: 0.4 }),
      );
      depotRedBand.position.set(dpX, 20.5, dpZ);
      scene.add(depotRedBand);
      registerLandmarkFootprint(dpX, dpZ, 54, 38, 22, 0, 'highrise');
    }

    // PCCW Lai Chi Kok Engineering Centre (cleanly west of Route 8 viaduct!)
    const [pcX, pcZ] = ll(22.3349, 114.1441);
    if (isLandmarkClear(pcX, pcZ, 30, 28, 0)) {
      const pccw = new THREE.Mesh(new THREE.BoxGeometry(30, 36, 28), getLandmarkFacadeMat('highrise', 2, 2));
      pccw.position.set(pcX, 18, pcZ);
      pccw.castShadow = !isSoftwareGPU;
      scene.add(pccw);
      registerLandmarkFootprint(pcX, pcZ, 30, 28, 36, 0, 'highrise');
    }

    // Mei Foo Government Complex & Lai Chi Kok Ambulance Depot (north of Mei Foo Roundabout)
    const [mgX, mgZ] = ll(22.3375, 114.1419);
    if (isLandmarkClear(mgX, mgZ, 30, 22, 0.35)) {
      const mfGovt = new THREE.Mesh(new THREE.BoxGeometry(30, 26, 22), getLandmarkFacadeMat('peninsula', 2, 2));
      mfGovt.position.set(mgX, 13, mgZ);
      mfGovt.rotation.y = 0.35;
      mfGovt.castShadow = !isSoftwareGPU;
      scene.add(mfGovt);
      registerLandmarkFootprint(mgX, mgZ, 30, 22, 26, 0.35, 'peninsula');
    }

    // Lai Chi Kok Reception Centre
    const [rcX, rcZ] = ll(22.3377, 114.1436);
    if (isLandmarkClear(rcX, rcZ, 38, 26, 0)) {
      const rcBldg = new THREE.Mesh(new THREE.BoxGeometry(38, 22, 26), getLandmarkFacadeMat('highrise', 2, 2));
      rcBldg.position.set(rcX, 11, rcZ);
      scene.add(rcBldg);
      registerLandmarkFootprint(rcX, rcZ, 38, 26, 22, 0, 'highrise');
    }
  }

  // 7R. Lai Chi Kok Commercial & Industrial Skyline (100% clear of West Kowloon Corridor & Route 8!)
  {
    const lckTowers: [number, number, number, number, number, number, FacadeStyleName][] = [
      [22.3383, 114.1476, 44, 30, 54, 0.14, 'industrial'], // Hong Kong Industrial Centre (IMG_4853!)
      [22.3367, 114.1486, 32, 26, 48, 0.14, 'industrial'], // Cheung Kong Factory Building
      [22.3367, 114.1456, 26, 26, 96, 0.08, 'glass'],      // Grandion Plaza (興迅廣場)
      [22.3372, 114.1505, 28, 26, 108, 0.22, 'goldglass'], // Billion Plaza 2 (億京廣場2期)
      // Liberté Towers (昇悅居 — positioned cleanly south of West Kowloon Corridor flyover!)
      [22.3333, 114.1473, 24, 24, 146, 0.10, 'glass'],     // Liberté Tower 1
      [22.3333, 114.1480, 24, 24, 148, 0.10, 'glass'],     // Liberté Tower 2
      [22.3333, 114.1487, 24, 24, 144, 0.10, 'glass'],     // Liberté Tower 3
    ];
    for (const [lat, lon, w, d, h, yaw, style] of lckTowers) {
      const [x, z] = ll(lat, lon);
      if (!isLandmarkClear(x, z, w, d, yaw)) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), getLandmarkFacadeMat(style, 2, Math.max(2, Math.round(h / 20))));
      m.position.set(x, h * 0.5, z);
      m.rotation.y = yaw;
      m.castShadow = !isSoftwareGPU;
      m.receiveShadow = true;
      scene.add(m);
      registerLandmarkFootprint(x, z, w, d, h, yaw, style);
    }
  }

  // 7S. High-Detail Schools, Sports Grounds (Sham Shui Po 400m Track, Mong Kok Stadium, LCK Park, Hing Wah & CSW Playgrounds,
  //     Kowloon Park Pool), Lush Parks & Terracotta Footpaths, Refuge Islands, Road Stencils & Acoustic Barriers
  const infraHandles = buildDetailedInfrastructure({
    scene,
    isSoftwareGPU,
    collisionWorld,
    buildings,
    trees: city.trees,
    poleMat,
    concretePierMat,
    tactileTex,
    getLandmarkFacadeMat,
    registerLandmarkFootprint,
  });

  // 7T. Cheung Sha Wan Estates & Civic Landmarks (Un Chau Estate, CSW Estate, CSW Sports Centre & Govt Offices)
  {
    const cswBlocks: [number, number, number, number, number, number, FacadeStyleName][] = [
      // Un Chau Estate Harmony/Cruciform Public Housing Towers (between Cheung Sha Wan Rd, Un Chau St & Hing Wah St)
      [22.3368, 114.1558, 26, 26, 88, 0.68, 'highrise'],
      [22.3376, 114.1566, 26, 26, 92, 0.68, 'highrise'],
      [22.3360, 114.1571, 26, 26, 86, 0.68, 'highrise'],
      // Cheung Sha Wan Estate (south of Cheung Sha Wan Rd)
      [22.3337, 114.1565, 28, 24, 94, 0.68, 'highrise'],
      [22.3333, 114.1571, 28, 24, 90, 0.68, 'highrise'],
      // Cheung Sha Wan Sports Centre (between Cheung Sha Wan Rd & Un Chau St)
      [22.3376, 114.1546, 26, 22, 18, 0.68, 'podium'],
      // Cheung Sha Wan Government Offices (長沙灣政府合署)
      [22.3315, 114.1604, 34, 26, 62, 0.68, 'glass'],
    ];
    for (const [lat, lon, w, d, h, yaw, style] of cswBlocks) {
      const [x, z] = ll(lat, lon);
      if (!isLandmarkClear(x, z, w, d, yaw)) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), getLandmarkFacadeMat(style, 2, Math.max(2, Math.round(h / 20))));
      m.position.set(x, h * 0.5, z);
      m.rotation.y = yaw;
      m.castShadow = !isSoftwareGPU;
      m.receiveShadow = true;
      scene.add(m);
      registerLandmarkFootprint(x, z, w, d, h, yaw, style);
    }
  }

  // =========================================================================
  // 8. AUTHENTIC HONG KONG BILINGUAL SIGNAGE, CHEVRONS, SPEED CAMERAS,
  //    KOWLOON TRANSIT PROPS (NO TRAMS!), FOOTBRIDGES & TONG LAU SIGNBOARDS
  // =========================================================================
  const speedLimitTexCache: Record<string, THREE.CanvasTexture> = {
    '50': createSpeedLimitTexture('50'),
    '70': createSpeedLimitTexture('70'),
    '80': createSpeedLimitTexture('80'),
  };
  const turnProhibTexCache: Record<'no_right' | 'no_left' | 'no_uturn', THREE.CanvasTexture> = {
    no_right: createTurnProhibitionTexture('no_right'),
    no_left: createTurnProhibitionTexture('no_left'),
    no_uturn: createTurnProhibitionTexture('no_uturn'),
  };

  // Helper: authentic non-mirrored double-sided HK circular regulatory sign (front + rear FrontSide discs on aluminum rim)
  // Prevents "50" / "70" / "80" or turn arrows from ever reading backwards ("05") from the reverse direction!
  const signBackMat = new THREE.MeshStandardMaterial({ color: 0x8c929c, roughness: 0.45, metalness: 0.55 });
  const buildDoubleSidedCircularSign = (tex: THREE.CanvasTexture, diameter: number): THREE.Group => {
    const sg = new THREE.Group();
    const r = diameter * 0.5;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.96, r * 0.96, 0.048, 24), signBackMat);
    disc.rotation.x = Math.PI / 2;
    sg.add(disc);

    const faceMat = new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      alphaTest: 0.45,
      roughness: 0.34,
      metalness: 0.08,
      side: THREE.FrontSide,
    });
    const frontFace = new THREE.Mesh(new THREE.PlaneGeometry(diameter, diameter), faceMat);
    frontFace.position.z = 0.032;
    sg.add(frontFace);

    const rearFace = new THREE.Mesh(new THREE.PlaneGeometry(diameter, diameter), faceMat);
    rearFace.position.z = -0.032;
    rearFace.rotation.y = Math.PI;
    sg.add(rearFace);
    return sg;
  };

  // 8A. Overhead Bilingual Gantries (BLUE = Kowloon district routes | GREEN = Strategic Expressways + Route Shields)
  for (const gs of KOWLOON_GANTRY_SIGNS) {
    const [gx, gz] = ll(gs.lat, gs.lon);
    const baseY = gs.baseY ?? 0;
    const cosY = Math.cos(gs.yaw);
    const sinY = Math.sin(gs.yaw);

    // Ensure ground gantry support legs ALWAYS stand cleanly outside the road curbs
    let spanW = gs.spanW;
    if (baseY < 1.0) {
      for (let expand = 0; expand < 4; expand++) {
        const half = spanW * 0.5;
        const lx = gx - cosY * half;
        const lz = gz + sinY * half;
        const rx = gx + cosY * half;
        const rz = gz - sinY * half;
        if (
          !isPointOnGroundCarriageway(lx, lz, 0.5, false) &&
          !isPointOnGroundCarriageway(rx, rz, 0.5, false)
        ) {
          break;
        }
        spanW += 3.0;
      }
    }

    const g = new THREE.Group();
    g.position.set(gx, baseY, gz);
    g.rotation.y = gs.yaw;

    // Gantry geometry dimensions (strictly non-overlapping: boardTop = 8.40m < beamBottom = 8.74m, clearance = 5.30m)
    const hw = spanW * 0.5;
    const colH = 9.15;
    const beamY = 8.95;
    const beamH = 0.42;
    const boardW = Math.min(spanW - 3.6, 12.2);
    const boardH = 3.10;
    const boardY = 6.85; // bottom = 5.30m (> HK TD 5.1m headroom), top = 8.40m (clean 0.34m below beam!)

    for (const sx of [-hw, hw]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, colH, 10), poleMat);
      col.position.set(sx, colH * 0.5, 0);
      g.add(col);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(spanW + 0.6, beamH, 0.42), poleMat);
    beam.position.y = beamY;
    g.add(beam);

    // Vertical galvanized steel drop-hangers connecting overhead beam down to top edge of signboard
    const hangerH = beamY - (boardY + boardH * 0.5);
    for (const hx of [-boardW * 0.34, boardW * 0.34]) {
      const hanger = new THREE.Mesh(new THREE.BoxGeometry(0.18, hangerH, 0.22), poleMat);
      hanger.position.set(hx, boardY + boardH * 0.5 + hangerH * 0.5, 0);
      g.add(hanger);
    }

    const signTex = createHKSignboardTexture(
      gs.line1Zh,
      gs.line1En,
      gs.line2Zh,
      gs.line2En,
      gs.signType === 'blue',
      gs.routeNumber,
    );
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: signTex,
      emissiveIntensity: 0.0, // Strict daylight rule
      roughness: 0.34,
      metalness: 0.14,
      side: THREE.FrontSide,
    });
    gantrySignMats.push(signMat);

    // Metallic housing box + crisp Front & Rear FrontSide sign face plates (both read cleanly left-to-right!)
    const boardHousing = new THREE.Mesh(new THREE.BoxGeometry(boardW, boardH, 0.18), signBackMat);
    boardHousing.position.set(0, boardY, 0);
    g.add(boardHousing);

    const frontBoard = new THREE.Mesh(new THREE.PlaneGeometry(boardW - 0.06, boardH - 0.06), signMat);
    frontBoard.position.set(0, boardY, 0.102);
    g.add(frontBoard);

    const rearBoard = new THREE.Mesh(new THREE.PlaneGeometry(boardW - 0.06, boardH - 0.06), signMat);
    rearBoard.position.set(0, boardY, -0.102);
    rearBoard.rotation.y = Math.PI;
    g.add(rearBoard);

    // Circular red-bordered speed limit sign (50 / 70 / 80) mounted via bracket on left gantry leg (non-mirrored both sides!)
    const spBracket = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.09, 0.09), poleMat);
    spBracket.position.set(-hw + 0.58, 4.65, 0);
    g.add(spBracket);
    const speedSign = buildDoubleSidedCircularSign(speedLimitTexCache[String(gs.speedLimit)], 1.35);
    speedSign.position.set(-hw + 1.18, 4.65, 0);
    g.add(speedSign);

    if (gs.prohibition) {
      const prBracket = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.09, 0.09), poleMat);
      prBracket.position.set(hw - 0.58, 4.65, 0);
      g.add(prBracket);
      const prSign = buildDoubleSidedCircularSign(turnProhibTexCache[gs.prohibition], 1.25);
      prSign.position.set(hw - 1.18, 4.65, 0);
      g.add(prSign);
    }

    scene.add(g);
  }

  // 8B. Roadside Circular Red-Bordered Speed Limit (50 / 70 / 80) & Turn Prohibition Signs (snapped to curb, non-mirrored!)
  for (const rs of KOWLOON_ROADSIDE_SIGNS) {
    const [rawX, rawZ] = ll(rs.lat, rs.lon);
    const baseY = rs.baseY ?? 0.055;
    const [rx, rz] = snapPropToSidewalk(rawX, rawZ, 1.5, baseY);
    const g = new THREE.Group();
    g.position.set(rx, baseY, rz);
    g.rotation.y = rs.yaw;

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.42, 6), poleMat);
    post.position.y = 1.21;
    g.add(post);

    const tex =
      rs.kind === 'speed_50'
        ? speedLimitTexCache['50']
        : rs.kind === 'speed_70'
          ? speedLimitTexCache['70']
          : rs.kind === 'speed_80'
            ? speedLimitTexCache['80']
            : turnProhibTexCache[rs.kind];
    const plate = buildDoubleSidedCircularSign(tex, 1.05);
    plate.position.set(0, 2.85, 0);
    g.add(plate);
    scene.add(g);
  }

  // 8C. Red/White & Yellow/Black Chevron Splitter Boards at Flyover Gores & Sharp Bends (cleanly clear of lanes!)
  {
    const chevYellowMat = new THREE.MeshStandardMaterial({
      map: createChevronBoardTexture('yellow_black'),
      roughness: 0.34,
      side: THREE.DoubleSide,
    });
    const chevRedMat = new THREE.MeshStandardMaterial({
      map: createChevronBoardTexture('red_white'),
      roughness: 0.34,
      side: THREE.DoubleSide,
    });
    for (const ch of KOWLOON_CHEVRON_SPLITTERS) {
      const [rawX, rawZ] = ll(ch.lat, ch.lon);
      const baseY = ch.baseY ?? 0.055;
      // Preserve Mei Foo Roundabout central island chevron; snap other ground chevrons neatly outside carriageways
      const inRbtIsland = KOWLOON_ROUNDABOUTS.some(
        (rb) => Math.hypot(rawX - rb.x, rawZ - rb.z) < rb.islandRadius - 1.2,
      );
      const [cx, cz] = inRbtIsland ? [rawX, rawZ] : snapPropToSidewalk(rawX, rawZ, 1.8, baseY);
      const g = new THREE.Group();
      g.position.set(cx, baseY, cz);
      g.rotation.y = ch.yaw;
      for (const sx of [-1.2, 1.2]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.25, 6), poleMat);
        leg.position.set(sx, 0.625, 0);
        g.add(leg);
      }
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 1.05, 0.12),
        ch.style === 'yellow_black' ? chevYellowMat : chevRedMat,
      );
      board.position.set(0, 1.68, 0);
      g.add(board);
      scene.add(g);
    }
  }

  // 8D. Hong Kong Orange/Grey Speed Enforcement Camera Housings (snapped to sidewalk/parapet!)
  {
    const camOrangeMat = new THREE.MeshStandardMaterial({ color: 0xea6a14, roughness: 0.35, metalness: 0.2 });
    const camLensMat = new THREE.MeshStandardMaterial({ color: 0x0d1016, roughness: 0.12, metalness: 0.85 });
    for (const sc of KOWLOON_SPEED_CAMERAS) {
      const [rawX, rawZ] = ll(sc.lat, sc.lon);
      const [sx, sz] = snapPropToSidewalk(rawX, rawZ, 1.8, sc.baseY);
      const g = new THREE.Group();
      g.position.set(sx, sc.baseY, sz);
      g.rotation.y = sc.yaw;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 3.0, 8), poleMat);
      post.position.y = 1.5;
      g.add(post);
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.72, 0.42), camOrangeMat);
      box.position.y = 3.35;
      g.add(box);
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.06, 12), camLensMat);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(0, 3.45, 0.22);
      g.add(lens);
      scene.add(g);
    }
  }

  // 8E. Kowloon Transit Props (KMB Bus Stops, Green/Red Minibus Stands, Urban Taxi Stands, MTR Exit A/B/C Canopies — ZERO TRAMS!)
  {
    const glassPanelMat = new THREE.MeshPhysicalMaterial({
      color: 0x9ec5e6,
      transparent: true,
      opacity: 0.42,
      roughness: 0.08,
      metalness: 0.18,
    });
    const mtrCanopyMat = new THREE.MeshStandardMaterial({ color: 0x222a38, roughness: 0.4, metalness: 0.65 });
    const kmbRoofMat = new THREE.MeshStandardMaterial({ color: 0xc81d25, roughness: 0.35, metalness: 0.3 });

    for (const tp of KOWLOON_TRANSIT_PROPS) {
      const [rawX, rawZ] = ll(tp.lat, tp.lon);
      const setback = tp.kind === 'mtr_exit' ? 3.8 : tp.kind === 'kmb_stop' ? 2.4 : 1.7;
      const [tx, tz] = snapPropToSidewalk(rawX, rawZ, setback, 0.055);
      const g = new THREE.Group();
      g.position.set(tx, 0.12, tz);
      g.rotation.y = tp.yaw;

      const signTex = createTransitSignTexture(tp.kind, tp.labelZh, tp.labelEn, tp.exitCode ?? 'A');
      const signMat = new THREE.MeshStandardMaterial({
        map: signTex,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: signTex,
        emissiveIntensity: 0.0,
        roughness: 0.30,
      });
      gantrySignMats.push(signMat);

      if (tp.kind === 'mtr_exit') {
        // Authentic HK MTR Entrance Canopy + Crimson Station Totem + Exit A/B/C Fascia
        const roof = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.45, 4.2), mtrCanopyMat);
        roof.position.set(0, 3.6, 0);
        roof.castShadow = !isSoftwareGPU;
        g.add(roof);
        for (const [px, pz] of [[-3.1, -1.8], [3.1, -1.8], [-3.1, 1.8], [3.1, 1.8]]) {
          const col = new THREE.Mesh(new THREE.BoxGeometry(0.24, 3.5, 0.24), poleMat);
          col.position.set(px, 1.75, pz);
          g.add(col);
        }
        const fascia = new THREE.Mesh(new THREE.BoxGeometry(6.4, 1.35, 0.14), signMat);
        fascia.position.set(0, 3.35, 2.12);
        g.add(fascia);
        // Side glass windscreens + staircase wall
        const sideGlass = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.2, 0.08), glassPanelMat);
        sideGlass.position.set(0, 1.1, -1.85);
        g.add(sideGlass);
        collisionWorld.addBox(tx, tz, 3.4, 2.1, tp.yaw, 4.2);
      } else if (tp.kind === 'kmb_stop') {
        // KMB Bus Shelter (Red/Silver canopy + glass back + clean front-mounted route board)
        const roof = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.16, 1.8), kmbRoofMat);
        roof.position.set(0, 2.72, 0);
        g.add(roof);
        const backGlass = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.2, 0.08), glassPanelMat);
        backGlass.position.set(0, 1.35, -0.78);
        g.add(backGlass);
        for (const px of [-2.6, 0, 2.6]) {
          const col = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.7, 6), poleMat);
          col.position.set(px, 1.35, -0.78);
          g.add(col);
        }
        const board = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.96, 0.10), signMat);
        board.position.set(0, 2.18, -0.60);
        g.add(board);
      } else {
        // Minibus Stand / Urban Taxi Stand Pole terminating cleanly underneath the bilingual header board
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.34, 6), poleMat);
        pole.position.y = 1.17;
        g.add(pole);
        const board = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.80, 0.12), signMat);
        board.position.set(0, 2.72, 0);
        g.add(board);
      }
      scene.add(g);
    }
  }

  // 8F. High-Detail Covered Hong Kong Pedestrian Footbridges (IMG_4845 Olympic Cable-Stayed, IMG_4846 Nam Cheong, 204319 CSW, 204459 Mei Foo!)
  {
    const fbDeckMat = new THREE.MeshStandardMaterial({ color: 0xc6cad0, roughness: 0.76 });
    const fbRoofMat = new THREE.MeshStandardMaterial({ color: 0x6f8498, roughness: 0.48, metalness: 0.35 });
    const fbWhiteMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f5, roughness: 0.42, metalness: 0.22 });
    const fbGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x8cc2e0,
      transparent: true,
      opacity: 0.42,
      roughness: 0.10,
      metalness: 0.16,
    });
    const fbLightMat = new THREE.MeshStandardMaterial({
      color: 0xf4f9ff,
      emissive: new THREE.Color(0xdcf0ff),
      emissiveIntensity: 0.08,
      roughness: 0.2,
    });
    footbridgeLightMats.push(fbLightMat);

    for (const fb of KOWLOON_FOOTBRIDGES) {
      const [rawX, rawZ] = ll(fb.lat, fb.lon);
      // Snap cleanly onto the road centerline & align local +X strictly PERPENDICULAR across the road!
      const near = nearestGroundRoadSegment(rawX, rawZ);
      const fx = near.seg ? near.projX : rawX;
      const fz = near.seg ? near.projZ : rawZ;
      const bridgeYaw = near.seg ? Math.atan2(-near.seg.ux, -near.seg.uz) : fb.yaw;
      const cosY = Math.cos(bridgeYaw);
      const sinY = Math.sin(bridgeYaw);

      // Start wider than the road carriageway and expand automatically if either pier would touch any asphalt lane
      let span = near.seg ? Math.max(fb.span, near.seg.road.width + 6.5) : fb.span;
      for (let expand = 0; expand < 10; expand++) {
        const half = span * 0.48;
        const lx = fx - cosY * half;
        const lz = fz + sinY * half;
        const rx = fx + cosY * half;
        const rz = fz - sinY * half;
        if (
          !isPointOnGroundCarriageway(lx, lz, 1.3, false) &&
          !isPointOnGroundCarriageway(rx, rz, 1.3, false)
        ) {
          break;
        }
        span += 3.5;
      }

      const g = new THREE.Group();
      g.position.set(fx, fb.baseY ?? 0, fz);
      g.rotation.y = bridgeYaw;

      // Reinforced concrete box-girder bridge deck + subtle white fascia side beams
      const deck = new THREE.Mesh(new THREE.BoxGeometry(span, 0.72, fb.width), fbDeckMat);
      deck.position.y = 5.78;
      deck.castShadow = !isSoftwareGPU;
      deck.receiveShadow = true;
      g.add(deck);

      // Arched corrugated blue-grey & white roof canopy with steel portal ribs
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(span + 0.6, 0.20, fb.width + 0.8), fbRoofMat);
      canopy.position.y = 8.58;
      g.add(canopy);
      const ridge = new THREE.Mesh(new THREE.BoxGeometry(span + 0.6, 0.22, fb.width * 0.42), fbWhiteMat);
      ridge.position.y = 8.76;
      g.add(ridge);

      // Warm interior ceiling strip light along footbridge soffit (glows at sunset/night!)
      const strip = new THREE.Mesh(new THREE.BoxGeometry(span - 2.0, 0.08, 0.36), fbLightMat);
      strip.position.y = 8.42;
      g.add(strip);

      // Tinted glass side enclosures + stainless steel horizontal handrails + portal ribs
      for (const rz of [-fb.width * 0.48, fb.width * 0.48]) {
        const lowerRail = new THREE.Mesh(new THREE.BoxGeometry(span, 0.42, 0.14), fbWhiteMat);
        lowerRail.position.set(0, 6.32, rz);
        g.add(lowerRail);
        const glassWall = new THREE.Mesh(new THREE.BoxGeometry(span - 0.6, 1.05, 0.06), fbGlassMat);
        glassWall.position.set(0, 7.05, rz);
        g.add(glassWall);
        const topHandrail = new THREE.Mesh(new THREE.BoxGeometry(span, 0.07, 0.09), poleMat);
        topHandrail.position.set(0, 7.60, rz);
        g.add(topHandrail);
      }

      const ribCount = Math.max(5, Math.round(span / 4.8));
      for (let ri = 0; ri < ribCount; ri++) {
        const rxLocal = -span * 0.47 + (ri / (ribCount - 1)) * span * 0.94;
        for (const rz of [-fb.width * 0.48, fb.width * 0.48]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.55, 0.12), poleMat);
          post.position.set(rxLocal, 7.30, rz);
          g.add(post);
        }
      }

      // Twin concrete support piers + optional glass-shaft accessible elevator (lift) towers & covered stair ramps on sidewalks
      for (const side of [-1, 1]) {
        const sxLocal = side * span * 0.48;
        const col = new THREE.Mesh(new THREE.BoxGeometry(1.15, 5.72, fb.width * 0.72), concretePierMat);
        col.position.set(sxLocal, 2.86, 0);
        g.add(col);

        const worldEndX = fx + cosY * (side * (span * 0.5 + 2.2));
        const worldEndZ = fz - sinY * (side * (span * 0.5 + 2.2));
        if (fb.hasLift && !isPointOnGroundCarriageway(worldEndX, worldEndZ, 1.8, false)) {
          // Accessible HK glass-and-steel footbridge elevator shaft (seen in IMG_4845 & 204319!)
          const liftX = side * (span * 0.5 + 1.55);
          const liftFrame = new THREE.Mesh(new THREE.BoxGeometry(2.4, 8.8, 2.4), fbGlassMat);
          liftFrame.position.set(liftX, 4.4, 0);
          g.add(liftFrame);
          const liftCap = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.65, 2.7), fbRoofMat);
          liftCap.position.set(liftX, 8.95, 0);
          g.add(liftCap);
          for (const [cx, cz] of [[-1.15, -1.15], [1.15, -1.15], [-1.15, 1.15], [1.15, 1.15]]) {
            const lPost = new THREE.Mesh(new THREE.BoxGeometry(0.14, 8.8, 0.14), poleMat);
            lPost.position.set(liftX + cx, 4.4, cz);
            g.add(lPost);
          }
        }

        // Covered side staircase ramp descending parallel to sidewalk (only if sidewalk is clear!)
        const stairX = fx + cosY * sxLocal + sinY * 4.8;
        const stairZ = fz - sinY * sxLocal + cosY * 4.8;
        if (!isPointOnGroundCarriageway(stairX, stairZ, 2.2, false)) {
          const ramp = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.45, 9.8), fbDeckMat);
          ramp.position.set(sxLocal, 2.95, 4.9);
          ramp.rotation.x = 0.58;
          g.add(ramp);
          const rampRoof = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.16, 10.2), fbRoofMat);
          rampRoof.position.set(sxLocal, 5.45, 4.9);
          rampRoof.rotation.x = 0.58;
          g.add(rampRoof);
        }
      }

      // Signature Cable-Stayed A-Frame Pylon & Steel Suspension Cables (Olympic Station Footbridge — IMG_4845!)
      if (fb.cableStayed) {
        const pylonH = 19.5;
        for (const pz of [-fb.width * 0.58, fb.width * 0.58]) {
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.34, pylonH, 8), fbWhiteMat);
          leg.position.set(0, pylonH * 0.5, pz * 0.72);
          leg.rotation.x = pz > 0 ? 0.14 : -0.14;
          g.add(leg);
        }
        const crossTie = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.55, fb.width * 0.9), fbWhiteMat);
        crossTie.position.set(0, pylonH - 2.2, 0);
        g.add(crossTie);
        // Diagonal steel stay cables fanning from pylon top to deck edges
        for (const cx of [-span * 0.38, -span * 0.24, -span * 0.12, span * 0.12, span * 0.24, span * 0.38]) {
          for (const cz of [-fb.width * 0.46, fb.width * 0.46]) {
            const dy = pylonH - 1.2 - 6.1;
            const cLen = Math.hypot(cx, dy);
            const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, cLen, 5), poleMat);
            cable.position.set(cx * 0.5, 6.1 + dy * 0.5, cz);
            cable.rotation.z = Math.atan2(cx, dy);
            g.add(cable);
          }
        }
      }

      scene.add(g);
    }
  }

  // 8G. Iconic Kowloon Overhanging Tong Lau Shopfront & Neon Signboards (OFF in daylight, glowing at Sunset/Night)
  const neonSpecs: [number, number, number, string, string, string, string, string][] = [
    [22.2957, 114.1729, 28.0, '中國建設銀行', 'CHINA CONSTRUCTION BANK', '#38bdf8', '#0c2340', '#ffffff'],
    [22.2976, 114.1721, 14.5, '周大福珠寶', 'CHOW TAI FOOK', '#ff3b5c', '#2a0814', '#ffe17d'],
    [22.2998, 114.1719, 13.0, '重慶大廈', 'CHUNGKING MANSIONS', '#22d3ee', '#071b2e', '#ffffff'],
    [22.3068, 114.1714, 15.0, '澳洲牛奶公司', 'JORDAN · NATHAN RD', '#facc15', '#1d1205', '#fef08a'],
    [22.3182, 114.1696, 15.5, '旺角中心', 'MONG KOK PLAZA', '#ff4d94', '#26071c', '#ffffff'],
    [22.3198, 114.1693, 14.0, '朗豪坊', 'LANGHAM PLACE', '#38bdf8', '#081a2c', '#e0f2fe'],
    [22.3306, 114.1625, 13.5, '黃金電腦商場', 'GOLDEN COMPUTER', '#fb923c', '#261105', '#ffedd5'],
    // Cheung Sha Wan / Sham Shui Po / Lai Chi Kok / Mei Foo Shopfront Signboards
    [22.3340, 114.1586, 10.5, '龍門茶樓', 'LUNG MUN DIM SUM', '#ef4444', '#24080a', '#fde047'],
    [22.3353, 114.1566, 11.2, '長沙灣大押', 'CSW PAWN SHOP', '#f59e0b', '#1e1206', '#ffffff'],
    [22.3364, 114.1552, 10.0, '保濟堂藥行', 'PO CHAI HERBAL', '#22c55e', '#062013', '#fef08a'],
    [22.3375, 114.1486, 12.0, '荔枝角冰室', 'LAI CHI KOK CAFE', '#38bdf8', '#081829', '#ffffff'],
    [22.3373, 114.1465, 11.0, '永康電器行', 'WING HONG ELECTRIC', '#fb923c', '#241208', '#fef08a'],
    [22.3366, 114.1430, 10.5, '荔枝角海鮮坊', 'LCK SEAFOOD REST.', '#ef4444', '#26090c', '#fde047'],
    [22.3366, 114.1388, 10.5, '美孚百老匯', 'MEI FOO BROADWAY', '#fb7185', '#270914', '#fef9c3'],
  ];
  for (let i = 0; i < neonSpecs.length; i++) {
    const [lat, lon, hY, zh, en, border, bg, txt] = neonSpecs[i];
    const [nx, nz] = ll(lat, lon);
    const side = i % 2 === 0 ? 1 : -1;
    const tex = createNeonSignTexture(zh, en, border, bg, txt);
    const mat = new THREE.MeshStandardMaterial({
      map: tex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: tex,
      emissiveIntensity: 0.0, // Strict daylight rule
      roughness: 0.25,
      metalness: 0.2,
    });
    neonMats.push(mat);
    const sg = new THREE.Group();
    sg.position.set(nx + side * 13.4, hY, nz);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.7, 0.35), mat);
    sg.add(sign);
    // Steel wall-mount truss struts anchoring the signboard back toward building wall
    for (const by of [-0.95, 0.95]) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.10, 0.10), poleMat);
      strut.position.set(side * 4.7, by, 0);
      sg.add(strut);
    }
    scene.add(sg);
  }

  // =========================================================================
  // 9. DISTANT 360° HONG KONG ISLAND SKYLINE + VICTORIA PEAK + LION ROCK + TSING YI
  // =========================================================================
  {
    // 9A. Hong Kong Island Mountain Range (Mt Davis -> Victoria Peak -> Jardine's Lookout -> Mt Parker)
    const hkPeaks: [number, number, number, number][] = [
      [-5000, 2300, 269, 950],  // Mt Davis
      [-3700, 2600, 494, 980],  // High West
      [-2780, 2490, 552, 1150], // Victoria Peak
      [-2300, 2700, 479, 900],  // Mt Gough
      [-500, 3100, 439, 1000],  // Mt Cameron
      [300, 3300, 430, 900],    // Mt Nicholson
      [2780, 3150, 433, 1050],  // Jardine's Lookout
      [3800, 3300, 436, 950],   // Mt Butler
      [5150, 3370, 532, 1150],  // Mt Parker
    ];
    const hkTerrain = buildMountainRangeMesh(
      100,
      2950,
      12600,
      3200,
      isSoftwareGPU ? 48 : 84,
      isSoftwareGPU ? 22 : 36,
      hkPeaks,
      -4.0,
      { zMin: 1380, zMax: 2150, flatY: 1.5 },
    );
    scene.add(hkTerrain);

    // 9B. Iconic Hong Kong Island Waterfront Skyline (Real world coordinates south of Victoria Harbour)
    const hkSky = new THREE.Group();
    const glassHi = getLandmarkFacadeMat('glass', 3, 14);
    const goldHi = getLandmarkFacadeMat('goldglass', 3, 12);
    const spireMat = new THREE.MeshStandardMaterial({ color: 0xdce6f2, metalness: 0.94, roughness: 0.16 });

    // Two IFC (412 m)
    const ifc2 = new THREE.Mesh(new THREE.BoxGeometry(58, 412, 58), glassHi);
    ifc2.position.set(-1349, 206, 1494);
    hkSky.add(ifc2);

    // Bank of China Tower (367 m — stepped I.M. Pei triangular prism silhouette + twin spires)
    for (const [ox, oz, bh] of [
      [14, 14, 315],
      [-14, 14, 245],
      [14, -14, 180],
      [-14, -14, 120],
    ]) {
      const prism = new THREE.Mesh(new THREE.BoxGeometry(28, bh, 28), glassHi);
      prism.position.set(-1102 + ox, bh * 0.5, 2125 + oz);
      hkSky.add(prism);
    }
    for (const sx of [-1112, -1092]) {
      const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 1.0, 70, 6), spireMat);
      sp.position.set(sx, 342, 2136);
      hkSky.add(sp);
    }

    // Central Plaza (374 m — gold triangular tower + spire)
    const cp = new THREE.Mesh(new THREE.CylinderGeometry(28, 34, 310, 6), goldHi);
    cp.position.set(144, 155, 2026);
    hkSky.add(cp);
    const cpSpire = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 2.5, 68, 6), spireMat);
    cpSpire.position.set(144, 340, 2026);
    hkSky.add(cpSpire);

    // The Center (346 m)
    const theCenter = new THREE.Mesh(new THREE.BoxGeometry(46, 346, 46), glassHi);
    theCenter.position.set(-1803, 173, 1539);
    hkSky.add(theCenter);

    // Hong Kong Convention & Exhibition Centre (HKCEC soaring curved wing roof on Wan Chai shore)
    const hkcec = new THREE.Mesh(
      new THREE.CylinderGeometry(52, 62, 160, 12, 1, false, 0, Math.PI),
      new THREE.MeshPhysicalMaterial({ color: 0xdce4ee, roughness: 0.28, metalness: 0.45, clearcoat: 0.6 }),
    );
    hkcec.rotation.z = Math.PI / 2;
    hkcec.position.set(124, 16, 1683);
    hkSky.add(hkcec);

    // Supporting Sheung Wan, Central, Admiralty, Wan Chai & Causeway Bay waterfront towers (merged!)
    const hkWallBuf = makeRawBuffers();
    const hkRoofBuf = makeRawBuffers();
    for (let i = 0; i < 48; i++) {
      const tx = -3200 + i * 155 + ((i * 37) % 45);
      const tz = 1540 + ((i * 89) % 520);
      if (Math.hypot(tx + 1349, tz - 1494) < 90) continue;
      if (Math.hypot(tx + 1102, tz - 2125) < 90) continue;
      if (Math.hypot(tx - 144, tz - 2026) < 90) continue;
      if (Math.hypot(tx - 124, tz - 1683) < 120) continue;
      const w = 36 + (i % 4) * 10;
      const d = 32 + (i % 3) * 10;
      const h = 110 + ((i * 73) % 155);
      appendBuildingBox(hkWallBuf, hkRoofBuf, tx, tz, w, d, 0, h, 0, 0xd8e6f4, 24, 34, false);
    }
    hkSky.add(new THREE.Mesh(buffersToGeometry(hkWallBuf, true), chunkFacadeMats.glass));
    hkSky.add(new THREE.Mesh(buffersToGeometry(hkRoofBuf, true), roofMat));
    scene.add(hkSky);

    // 9C. North Kowloon Mountains (Lion Rock 495m, Beacon Hill 457m, Kowloon Peak 602m)
    const northPeaks: [number, number, number, number][] = [
      [-1120, -5410, 457, 1300], // Beacon Hill
      [1540, -5930, 495, 1450],  // Lion Rock
      [3250, -5650, 460, 1250],  // Tate's Cairn west
      [4935, -5810, 602, 1650],  // Kowloon Peak (Fei Ngo Shan)
      [-3400, -5600, 380, 1200], // Kam Shan / Eagle's Nest
    ];
    const northTerrain = buildMountainRangeMesh(
      1100,
      -6100,
      12800,
      3600,
      isSoftwareGPU ? 42 : 70,
      isSoftwareGPU ? 18 : 28,
      northPeaks,
      -2.0,
    );
    scene.add(northTerrain);

    // 9D. Tsing Yi Island Peak to the West-Northwest
    const tsingYiTerrain = buildMountainRangeMesh(
      -7425,
      -5700,
      3800,
      3600,
      28,
      28,
      [
        [-7425, -5700, 334, 1500],
        [-6650, -4900, 220, 1100],
      ],
      -3.0,
    );
    scene.add(tsingYiTerrain);
  }

  // =========================================================================
  // 10. TRAFFIC SIGNAL & DYNAMIC LIGHTING UPDATE LOOP
  // =========================================================================
  const colRedOnDay = new THREE.Color(1.45, 0.14, 0.10);
  const colRedOnNight = new THREE.Color(3.4, 0.22, 0.16);
  const colAmberOnDay = new THREE.Color(0.95, 0.58, 0.08);
  const colAmberOnNight = new THREE.Color(2.9, 1.55, 0.18);
  const colGreenOnDay = new THREE.Color(0.14, 0.85, 0.42);
  const colGreenOnNight = new THREE.Color(0.28, 2.7, 1.15);
  const colOff = new THREE.Color(0.06, 0.06, 0.07);

  let lastSignalUpdateSim = -999;
  let lastLampUpdateSim = -999;
  let lastChunkCullX = 1e9;
  let lastChunkCullZ = 1e9;

  function updateWorld(simTime: number, playerX: number, playerZ: number): void {
    // 1. Animate Victoria Harbour surface ripples smoothly every frame
    waterNormalTex.offset.set(simTime * 0.018, simTime * 0.011);

    const isDay = activePreset === 'day';

    // 1B. Dynamic Building Chunk Visibility (<1650m) & Shadow (<280m) Culling (updates every ~24m moved!)
    // Eliminates ~75% of scene draw calls & ~90% of distant shadow-pass draw calls with ZERO visual change!
    const cdx = playerX - lastChunkCullX;
    const cdz = playerZ - lastChunkCullZ;
    if (cdx * cdx + cdz * cdz > 24 * 24) {
      lastChunkCullX = playerX;
      lastChunkCullZ = playerZ;
      const visD2 = 1650 * 1650;
      const shadD2 = 340 * 340;
      for (let i = 0; i < chunkCullList.length; i++) {
        const c = chunkCullList[i];
        const dx = c.wx - playerX;
        const dz = c.wz - playerZ;
        const d2 = dx * dx + dz * dz;
        c.mesh.visible = d2 <= visD2;
        if (c.isWall) {
          c.mesh.castShadow = !isSoftwareGPU && d2 <= shadD2;
        }
      }
    }

    // 2. Update Belisha beacons & signalized intersections at ~10 Hz (eliminates 60Hz GPU buffer upload stalls!)
    if (Math.abs(simTime - lastSignalUpdateSim) >= 0.095) {
      lastSignalUpdateSim = simTime;
      const belishaOn = Math.floor(simTime * 2.7) % 2 === 0;
      const belishaIntensity = belishaOn ? (isDay ? 1.55 : 3.2) : 0.08;
      for (let b = 0; b < belishaBeaconMats.length; b++) {
        belishaBeaconMats[b].emissiveIntensity = belishaIntensity;
      }

      let closestA = -1;
      let dA = Infinity;
      const rCol = isDay ? colRedOnDay : colRedOnNight;
      const aCol = isDay ? colAmberOnDay : colAmberOnNight;
      const gCol = isDay ? colGreenOnDay : colGreenOnNight;
      const pedFlashBlink = Math.floor(simTime * 4.0) % 2 === 0;

      for (let i = 0; i < trafficLights.length; i++) {
        const tl = trafficLights[i];
        const stA = signalStateAt(simTime + tl.phaseOffset, tl.hasFilterArrow);
        const stB = signalStateAt(simTime + tl.phaseOffset + SIGNAL_CYCLE * 0.5, tl.hasFilterArrow);
        tl.aState = stA.phase;
        tl.bState = stB.phase;
        tl.aFilter = stA.filter;
        tl.bFilter = stB.filter;
        tl.aPed = stA.ped;
        tl.bPed = stB.ped;

        for (let s = 0; s < tl.lensSlots.length; s++) {
          const slot = tl.lensSlots[s];
          const st = slot.axis === 'A' ? stA : stB;
          const ph = st.phase;
          const rOn = ph === 'red' || ph === 'red_amber';
          const aOn = ph === 'amber' || ph === 'red_amber';
          const gOn = ph === 'green';

          lensInst.setColorAt(slot.redIdx, rOn ? rCol : colOff);
          lensInst.setColorAt(slot.amberIdx, aOn ? aCol : colOff);
          lensInst.setColorAt(slot.greenIdx, gOn ? gCol : colOff);
          lensInst.setColorAt(slot.redIdx + 3, rOn ? rCol : colOff);
          lensInst.setColorAt(slot.amberIdx + 3, aOn ? aCol : colOff);
          lensInst.setColorAt(slot.greenIdx + 3, gOn ? gCol : colOff);

          if (slot.filterIdx >= 0) {
            filterArrowInst.setColorAt(slot.filterIdx, st.filter !== 'off' ? gCol : colOff);
          }

          const pedRedOn = st.ped === 'red_stand';
          const pedGreenOn = st.ped === 'green_walk' || (st.ped === 'green_flash' && pedFlashBlink);
          pedRedInst.setColorAt(slot.pedRedIdx, pedRedOn ? rCol : colOff);
          pedGreenInst.setColorAt(slot.pedGreenIdx, pedGreenOn ? gCol : colOff);

          const h3 = slot.haloIdx * 3;
          if (rOn) {
            redHaloColors[h3] = 1.0;
            redHaloColors[h3 + 1] = 0.16;
            redHaloColors[h3 + 2] = 0.12;
          } else {
            redHaloColors[h3] = 0.0;
            redHaloColors[h3 + 1] = 0.0;
            redHaloColors[h3 + 2] = 0.0;
          }
        }

        const d2 = (tl.x - playerX) ** 2 + (tl.z - playerZ) ** 2;
        if (d2 < dA) {
          dA = d2;
          closestA = i;
        }
      }

      if (lensInst.instanceColor) lensInst.instanceColor.needsUpdate = true;
      if (filterArrowInst.instanceColor) filterArrowInst.instanceColor.needsUpdate = true;
      if (pedRedInst.instanceColor) pedRedInst.instanceColor.needsUpdate = true;
      if (pedGreenInst.instanceColor) pedGreenInst.instanceColor.needsUpdate = true;
      redHaloColorAttr.needsUpdate = true;

      // Dynamic junction PointLight active at Sunset/Night only (Daylight uses zero-cost emissive + halo sprites!)
      for (let k = 0; k < junctionPointLights.length; k++) {
        const jl = junctionPointLights[k];
        if (isDay || closestA < 0 || dA > 120 * 120) {
          jl.intensity = 0;
          jl.visible = false;
          continue;
        }
        const tl = trafficLights[closestA];
        jl.visible = true;
        jl.position.set(tl.x, 5.8, tl.z);
        const col =
          tl.aState === 'red'
            ? 0xff2b2b
            : tl.aState === 'amber' || tl.aState === 'red_amber'
              ? 0xffa818
              : 0x1aff84;
        jl.color.setHex(col);
        jl.intensity = 12.0;
      }
    }

    // 3. Snap localized streetlamp PointLights at Sunset/Night only (hidden in Daylight -> 0 shader cost!)
    if (city.lamps.length > 0 && lampPointLights.length > 0 && Math.abs(simTime - lastLampUpdateSim) >= 0.14) {
      lastLampUpdateSim = simTime;
      if (isDay) {
        for (let k = 0; k < lampPointLights.length; k++) {
          lampPointLights[k].intensity = 0;
          lampPointLights[k].visible = false;
        }
      } else {
        const bestIdx: number[] = [];
        const bestD2: number[] = [];
        const maxD2 = 55 * 55;

        for (let i = 0; i < city.lamps.length; i++) {
          const l = city.lamps[i];
          const dx = l.headX - playerX;
          const dz = l.headZ - playerZ;
          const d2 = dx * dx + dz * dz;
          if (d2 > maxD2) continue;

          let pos = bestD2.length;
          while (pos > 0 && d2 < bestD2[pos - 1]) pos--;
          if (pos < lampPoolSize) {
            bestD2.splice(pos, 0, d2);
            bestIdx.splice(pos, 0, i);
            if (bestD2.length > lampPoolSize) {
              bestD2.pop();
              bestIdx.pop();
            }
          }
        }

        const lampIntensity = activePreset === 'sunset' ? 8.5 : 15.0;
        for (let k = 0; k < lampPointLights.length; k++) {
          const pl = lampPointLights[k];
          if (k < bestIdx.length) {
            const l = city.lamps[bestIdx[k]];
            pl.visible = true;
            pl.position.set(l.headX, l.headY - 0.3, l.headZ);
            pl.intensity = lampIntensity;
          } else {
            pl.intensity = 0;
            pl.visible = false;
          }
        }
      }
    }
  }

  function setLightingMode(preset: LightPreset): void {
    activePreset = preset;
    lastSignalUpdateSim = -999;
    lastLampUpdateSim = -999;
    infraHandles.setLightingMode(preset);
    if (preset === 'day') {
      // Strict photorealistic daylight: ONLY streetlights & red traffic lights emit subtle localized glow (~30% of sun)
      for (const m of facadeEmissiveMats) m.emissiveIntensity = 0.0;
      for (const m of neonMats) m.emissiveIntensity = 0.0;
      for (const m of gantrySignMats) m.emissiveIntensity = 0.0;
      for (const m of footbridgeLightMats) m.emissiveIntensity = 0.08;
      lampHeadMat.emissiveIntensity = 1.15;
      lampHaloPointsMat.opacity = 0.34;
      redHaloPointsMat.opacity = 0.46;
    } else if (preset === 'sunset') {
      for (const m of facadeEmissiveMats) m.emissiveIntensity = 0.85;
      for (const m of neonMats) m.emissiveIntensity = 1.5;
      for (const m of gantrySignMats) m.emissiveIntensity = 0.25;
      for (const m of footbridgeLightMats) m.emissiveIntensity = 1.35;
      lampHeadMat.emissiveIntensity = 2.0;
      lampHaloPointsMat.opacity = 0.58;
      redHaloPointsMat.opacity = 0.68;
    } else {
      for (const m of facadeEmissiveMats) m.emissiveIntensity = 1.75;
      for (const m of neonMats) m.emissiveIntensity = 2.6;
      for (const m of gantrySignMats) m.emissiveIntensity = 0.55;
      for (const m of footbridgeLightMats) m.emissiveIntensity = 2.4;
      lampHeadMat.emissiveIntensity = 3.1;
      lampHaloPointsMat.opacity = 0.82;
      redHaloPointsMat.opacity = 0.86;
    }
  }

  // Initialize first frame colors
  updateWorld(0, 0, 0);

  return {
    collisionWorld,
    buildings,
    trafficLights,
    waterMesh,
    updateWorld,
    setLightingMode,
  };
}
