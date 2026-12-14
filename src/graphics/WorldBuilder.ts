import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { generateCityLayout } from '../data/cityLayout';
import {
  KOWLOON_LAND_POLY,
  ll,
  PARK_ZONES,
  REAL_INTERSECTIONS,
  REAL_ROADS,
} from '../data/kowloonMap';
import { CollisionWorld } from '../physics/CollisionWorld';
import type {
  BuildingFootprint,
  FacadeStyleName,
  LightPreset,
  RoadDef,
  SignalPhase,
  TrafficLightController,
  TrafficSignalLensSlot,
} from '../types';
import {
  createAsphaltTextures,
  createFacadeTextureSet,
  createGlowHaloTexture,
  createGrassTexture,
  createHKSignboardTexture,
  createJunctionAsphaltTextures,
  createLeafTexture,
  createMinorRoadTextures,
  createNeonSignTexture,
  createRoofTexture,
  createSidewalkTextures,
  createSpeedLimitTexture,
  createWaterNormalTexture,
  createYellowBoxTextures,
  createZebraCrossingTexture,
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

const SIGNAL_CYCLE = 26.0;

function phaseAt(t: number): SignalPhase {
  const m = ((t % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  if (m < 10.0) return 'green';
  if (m < 12.2) return 'amber';
  if (m < 24.5) return 'red';
  return 'red_amber'; // Authentic Hong Kong Red+Amber pre-green warning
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
 */
function appendRoadRibbon(
  buf: RawBuffers,
  curbBuf: RawBuffers | null,
  road: RoadDef,
  y: number,
  tileLen: number,
): void {
  const pts = road.pts;
  if (pts.length < 2) return;
  const hw = road.width * 0.5;
  const n = pts.length;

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

  for (let i = 0; i < n; i++) {
    let ox: number;
    let oz: number;
    if (i === 0) {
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
  for (let i = 0; i < n - 1; i++) {
    const v0 = cumDist[i] / tileLen;
    const v1 = cumDist[i + 1] / tileLen;
    pushQuad(
      buf,
      [leftPts[i][0], y, leftPts[i][1]],
      [rightPts[i][0], y, rightPts[i][1]],
      [rightPts[i + 1][0], y, rightPts[i + 1][1]],
      [leftPts[i + 1][0], y, leftPts[i + 1][1]],
      [0, 1, 0],
      0,
      v0,
      1,
      v1,
      white,
      white,
    );

    // Subtle stone curbs along major roads (pulled slightly back from vertices to stay clear of junctions)
    if (curbBuf && road.major) {
      const segLen = cumDist[i + 1] - cumDist[i];
      if (segLen > 32) {
        const trim = 12 / segLen;
        const [ax, az] = pts[i];
        const [bx, bz] = pts[i + 1];
        const nx = segNx[i];
        const nz = segNz[i];
        const pAx = ax + (bx - ax) * trim;
        const pAz = az + (bz - az) * trim;
        const pBx = ax + (bx - ax) * (1 - trim);
        const pBz = az + (bz - az) * (1 - trim);

        for (const side of [-1, 1]) {
          const inOff = (hw + 0.04) * side;
          const outOff = (hw + 0.44) * side;
          const cy = y + 0.14;
          const aIn: [number, number, number] = [pAx + nx * inOff, cy, pAz + nz * inOff];
          const bIn: [number, number, number] = [pBx + nx * inOff, cy, pBz + nz * inOff];
          const aOut: [number, number, number] = [pAx + nx * outOff, cy, pAz + nz * outOff];
          const bOut: [number, number, number] = [pBx + nx * outOff, cy, pBz + nz * outOff];
          if (side > 0) {
            pushQuad(curbBuf, aIn, aOut, bOut, bIn, [0, 1, 0], 0, 0, 1, 1, white, white);
          } else {
            pushQuad(curbBuf, aOut, aIn, bIn, bOut, [0, 1, 0], 0, 0, 1, 1, white, white);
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

  const facadeEmissiveMats: THREE.MeshPhysicalMaterial[] = [];
  const neonMats: THREE.MeshStandardMaterial[] = [];
  const gantrySignMats: THREE.MeshStandardMaterial[] = [];
  let activePreset: LightPreset = 'day';

  // Shared PBR texture sets
  const asphalt = createAsphaltTextures();
  const minorAsphalt = createMinorRoadTextures();
  const junctionAsphalt = createJunctionAsphaltTextures();
  const yellowBoxTex = createYellowBoxTextures();
  const zebraTex = createZebraCrossingTexture();
  const sidewalk = createSidewalkTextures();
  const roofTex = createRoofTexture();
  const grassTex = createGrassTexture();
  const leafTex = createLeafTexture();
  const glowHaloTex = createGlowHaloTexture();
  const waterNormalTex = createWaterNormalTexture();

  const facadeSets: Record<FacadeStyleName, PBRTextureSet> = {
    glass: createFacadeTextureSet('glass'),
    goldglass: createFacadeTextureSet('goldglass'),
    tonglau: createFacadeTextureSet('tonglau'),
    peninsula: createFacadeTextureSet('peninsula'),
    podium: createFacadeTextureSet('podium'),
    clockbrick: createFacadeTextureSet('clockbrick'),
    highrise: createFacadeTextureSet('highrise'),
    brick: createFacadeTextureSet('brick'),
  };

  // Shared chunked building materials (vertexColors enabled for per-building tint + ground contact AO!)
  const chunkFacadeMats = {} as Record<FacadeStyleName, THREE.MeshPhysicalMaterial>;
  for (const style of Object.keys(facadeSets) as FacadeStyleName[]) {
    const base = facadeSets[style];
    const isCurtain = style === 'glass' || style === 'goldglass';
    const mat = new THREE.MeshPhysicalMaterial({
      map: base.map,
      roughnessMap: base.roughnessMap,
      metalnessMap: base.metalnessMap,
      emissive: new THREE.Color(style === 'goldglass' ? 0xffd58a : 0xffe4b5),
      emissiveMap: base.emissiveMap,
      emissiveIntensity: 0.0, // Strict daylight rule: zero emissive windows in daylight
      metalness: isCurtain ? 0.64 : 0.48,
      roughness: 0.88,
      clearcoat: isCurtain ? 0.88 : 0.38,
      clearcoatRoughness: 0.09,
      envMapIntensity: isCurtain ? 2.15 : 1.55,
      vertexColors: true,
    });
    chunkFacadeMats[style] = mat;
    facadeEmissiveMats.push(mat);
  }

  // Helper for landmark materials without vertexColors (custom UV repeats)
  const landmarkMatCache = new Map<string, THREE.MeshPhysicalMaterial>();
  function getLandmarkFacadeMat(style: FacadeStyleName, repX: number, repY: number): THREE.MeshPhysicalMaterial {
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
    const mat = new THREE.MeshPhysicalMaterial({
      map: cloneRep(base.map),
      roughnessMap: cloneRep(base.roughnessMap),
      metalnessMap: cloneRep(base.metalnessMap),
      emissive: new THREE.Color(style === 'goldglass' ? 0xffd58a : 0xffe4b5),
      emissiveMap: cloneRep(base.emissiveMap),
      emissiveIntensity: 0.0,
      metalness: isCurtain ? 0.64 : 0.48,
      roughness: 0.88,
      clearcoat: isCurtain ? 0.88 : 0.38,
      clearcoatRoughness: 0.09,
      envMapIntensity: isCurtain ? 2.15 : 1.55,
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
    normalScale: new THREE.Vector2(0.32, 0.32),
    roughness: 0.88,
    metalness: 0.03,
    envMapIntensity: 0.72,
  });
  const landGeo = buildXZPolygonGeometry(KOWLOON_LAND_POLY, 5.5);
  const landMesh = new THREE.Mesh(landGeo, groundMat);
  landMesh.position.y = 0.0;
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
      // Outward normal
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
  const waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a3954,
    normalMap: waterNormalTex,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.08,
    metalness: 0.25,
    clearcoat: 1.0,
    clearcoatRoughness: 0.07,
    envMapIntensity: 2.45,
  });
  const waterMesh = new THREE.Mesh(new THREE.PlaneGeometry(22000, 22000, 1, 1), waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(-500, -1.45, -800);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // Flush Kowloon Parks (Kowloon Park, WKCD Art Park, King George V, Lai Chi Kok Park, Nam Cheong Park, etc.)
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
    pMesh.position.y = 0.016; // Flush with urban slab so cars never sink
    pMesh.receiveShadow = true;
    scene.add(pMesh);
  }

  // =========================================================================
  // 2. CONTINUOUS MITERED ROAD NETWORK, CURBS, JUNCTIONS, YELLOW BOXES & ZEBRAS
  // =========================================================================
  const majorRoadBuf = makeRawBuffers();
  const minorRoadBuf = makeRawBuffers();
  const curbBuf = makeRawBuffers();

  for (const road of REAL_ROADS) {
    if (road.major) {
      appendRoadRibbon(majorRoadBuf, curbBuf, road, 0.052, 18);
    } else {
      appendRoadRibbon(minorRoadBuf, null, road, 0.044, 15);
    }
  }

  const majorRoadMat = new THREE.MeshPhysicalMaterial({
    map: asphalt.map,
    normalMap: asphalt.normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: asphalt.roughnessMap,
    roughness: 0.92,
    metalness: 0.06,
    clearcoat: 0.18,
    clearcoatRoughness: 0.34,
    envMapIntensity: 1.45,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const majorRoadMesh = new THREE.Mesh(buffersToGeometry(majorRoadBuf, false), majorRoadMat);
  majorRoadMesh.receiveShadow = true;
  scene.add(majorRoadMesh);

  const minorRoadMat = new THREE.MeshPhysicalMaterial({
    map: minorAsphalt.map,
    normalMap: minorAsphalt.normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: minorAsphalt.roughnessMap,
    roughness: 0.95,
    metalness: 0.06,
    clearcoat: 0.24,
    clearcoatRoughness: 0.30,
    envMapIntensity: 1.45,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const minorRoadMesh = new THREE.Mesh(buffersToGeometry(minorRoadBuf, false), minorRoadMat);
  minorRoadMesh.receiveShadow = true;
  scene.add(minorRoadMesh);

  if (curbBuf.pos.length > 0) {
    const curbMat = new THREE.MeshStandardMaterial({ color: 0xbcb8b0, roughness: 0.84 });
    const curbMesh = new THREE.Mesh(buffersToGeometry(curbBuf, false), curbMat);
    curbMesh.receiveShadow = true;
    scene.add(curbMesh);
  }

  // Plain Junction Asphalt Patches, Yellow Hatched Boxes & Zebra Crossings
  const juncPatchBuf = makeRawBuffers();
  const yellowBoxBuf = makeRawBuffers();
  const zebraBuf = makeRawBuffers();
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
    // Right perp of (ux, uz) is (-uz, ux)
    const rx = -uz;
    const rz = ux;
    const pt = (sR: number, sU: number): [number, number, number] => [
      cx + rx * sR + ux * sU,
      y,
      cz + rz * sR + uz * sU,
    ];
    pushQuad(buf, pt(-hw, -hd), pt(hw, -hd), pt(hw, hd), pt(-hw, hd), [0, 1, 0], 0, 0, 1, 1, whiteCol, whiteCol);
  };

  for (const it of REAL_INTERSECTIONS) {
    const patchW = it.wA + 5;
    const patchD = it.wB + 5;
    appendRotatedPatch(juncPatchBuf, it.x, it.z, patchW, patchD, 0.068, it.ax, it.az);

    if (it.signalized) {
      appendRotatedPatch(yellowBoxBuf, it.x, it.z, it.wA * 0.88, it.wB * 0.88, 0.082, it.ax, it.az);

      // Zebra crossings across all 4 approaches of signalized major junctions
      const zOffA = it.wB * 0.5 + 3.2;
      appendRotatedPatch(zebraBuf, it.x + it.ax * zOffA, it.z + it.az * zOffA, it.wA * 0.86, 3.6, 0.090, it.ax, it.az);
      appendRotatedPatch(zebraBuf, it.x - it.ax * zOffA, it.z - it.az * zOffA, it.wA * 0.86, 3.6, 0.090, it.ax, it.az);

      const zOffB = it.wA * 0.5 + 3.2;
      appendRotatedPatch(zebraBuf, it.x + it.bx * zOffB, it.z + it.bz * zOffB, it.wB * 0.86, 3.6, 0.090, it.bx, it.bz);
      appendRotatedPatch(zebraBuf, it.x - it.bx * zOffB, it.z - it.bz * zOffB, it.wB * 0.86, 3.6, 0.090, it.bx, it.bz);
    }
  }

  const juncMat = new THREE.MeshPhysicalMaterial({
    map: junctionAsphalt.map,
    normalMap: junctionAsphalt.normalMap,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: junctionAsphalt.roughnessMap,
    roughness: 0.92,
    metalness: 0.08,
    clearcoat: 0.34,
    clearcoatRoughness: 0.24,
    envMapIntensity: 1.85,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const juncMesh = new THREE.Mesh(buffersToGeometry(juncPatchBuf, false), juncMat);
  juncMesh.receiveShadow = true;
  scene.add(juncMesh);

  if (yellowBoxBuf.pos.length > 0) {
    const ybMat = new THREE.MeshPhysicalMaterial({
      map: yellowBoxTex.map,
      roughness: 0.45,
      metalness: 0.05,
      clearcoat: 0.25,
      transparent: true,
      opacity: 0.92,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    const ybMesh = new THREE.Mesh(buffersToGeometry(yellowBoxBuf, false), ybMat);
    ybMesh.receiveShadow = true;
    scene.add(ybMesh);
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

  // =========================================================================
  // 3. INSTANCED HONG KONG TRAFFIC SIGNALS + POINTS RED HALOS + 2-LIGHT POOL
  // =========================================================================
  const poleMat = new THREE.MeshPhysicalMaterial({
    color: 0x7b8590,
    metalness: 0.90,
    roughness: 0.22,
    clearcoat: 0.35,
    envMapIntensity: 2.1,
  });
  const signalHousingMat = new THREE.MeshStandardMaterial({
    color: 0x16191f,
    roughness: 0.42,
    metalness: 0.65,
  });

  // Build reusable HK cantilever signal post template (pole + mast arm + housing + backing)
  const sigSignalized = REAL_INTERSECTIONS.filter((it) => it.signalized);
  const totalApproaches = sigSignalized.length * 4;

  // Pole+arm instanced mesh & housing instanced mesh
  const sigPoleParts: THREE.BufferGeometry[] = [];
  {
    const g1 = new THREE.CylinderGeometry(0.11, 0.14, 5.8, 8).toNonIndexed();
    g1.translate(0, 2.9, 0);
    const g2 = new THREE.BoxGeometry(3.8, 0.14, 0.14).toNonIndexed();
    g2.translate(1.85, 5.65, 0);
    sigPoleParts.push(g1, g2);
  }
  const sigPoleGeo = mergeGeometries(sigPoleParts, false);
  const sigPoleInst = new THREE.InstancedMesh(sigPoleGeo, poleMat, Math.max(1, totalApproaches));
  sigPoleInst.castShadow = !isSoftwareGPU;
  sigPoleInst.receiveShadow = true;

  const sigBoxParts: THREE.BufferGeometry[] = [];
  {
    // Main vertical signal head overhanging carriageway at x=3.15, facing +Z
    const mainBox = new THREE.BoxGeometry(0.56, 1.38, 0.42).toNonIndexed();
    mainBox.translate(3.15, 5.18, 0.08);
    // Secondary post-mounted signal head at x=0.22
    const postBox = new THREE.BoxGeometry(0.46, 1.18, 0.36).toNonIndexed();
    postBox.translate(0.22, 3.45, 0.18);
    sigBoxParts.push(mainBox, postBox);
  }
  const sigBoxGeo = mergeGeometries(sigBoxParts, false);
  const sigBoxInst = new THREE.InstancedMesh(sigBoxGeo, signalHousingMat, Math.max(1, totalApproaches));

  // Instanced traffic signal lenses (6 lenses per approach: 3 overhead + 3 post-mounted -> R/A/G)
  const lensGeo = new THREE.CircleGeometry(0.145, 12);
  const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const totalLenses = Math.max(1, totalApproaches * 6);
  const lensInst = new THREE.InstancedMesh(lensGeo, lensMat, totalLenses);

  // Additive Points buffer for subtle localized daylight red traffic light halos
  const redHaloPositions = new Float32Array(Math.max(1, totalApproaches) * 3);
  const redHaloColors = new Float32Array(Math.max(1, totalApproaches) * 3);

  const dummy = new THREE.Object3D();
  const lensObj = new THREE.Object3D();
  const tempMat4 = new THREE.Matrix4();
  const tempVec = new THREE.Vector3();
  let appIdx = 0;
  let lensCursor = 0;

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
      collisionWorld.addCircle(px, pz, 0.24);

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

      // Red halo point right in front of overhead red lens
      tempVec.set(3.15, 5.56, 0.42).applyMatrix4(dummy.matrix);
      redHaloPositions[appIdx * 3] = tempVec.x;
      redHaloPositions[appIdx * 3 + 1] = tempVec.y;
      redHaloPositions[appIdx * 3 + 2] = tempVec.z;

      slots.push({ axis: ap.axis, redIdx, amberIdx, greenIdx, haloIdx: appIdx });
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
      aState: 'green',
      bState: 'red',
      lensSlots: slots,
      lastViolatedAt: -99,
    });
  }

  sigPoleInst.instanceMatrix.needsUpdate = true;
  sigBoxInst.instanceMatrix.needsUpdate = true;
  lensInst.instanceMatrix.needsUpdate = true;
  scene.add(sigPoleInst, sigBoxInst, lensInst);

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

  // Shared 2-light junction PointLight pool (replaces 16 static lights for crisp frame rate!)
  const junctionPointLights: THREE.PointLight[] = [
    new THREE.PointLight(0xff2622, 0, 20, 2.0),
    new THREE.PointLight(0xff2622, 0, 20, 2.0),
  ];
  for (const jl of junctionPointLights) scene.add(jl);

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
    const p1 = new THREE.CylinderGeometry(0.09, 0.14, 7.8, 7).toNonIndexed();
    p1.translate(0, 3.9, 0);
    const arm = new THREE.BoxGeometry(2.1, 0.11, 0.11).toNonIndexed();
    arm.translate(1.0, 7.72, 0);
    lampPoleParts.push(p1, arm);
  }
  const lampPoleGeo = mergeGeometries(lampPoleParts, false);
  const lampHeadGeo = new THREE.BoxGeometry(0.68, 0.12, 0.28);
  lampHeadGeo.translate(2.05, 7.62, 0);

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
    lampHaloPos[i * 3 + 1] = l.headY - 0.15;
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

  const lampPointLights: THREE.PointLight[] = [];
  const lampPoolSize = isSoftwareGPU ? 2 : 4;
  for (let i = 0; i < lampPoolSize; i++) {
    const pl = new THREE.PointLight(0xffcf7e, 3.6, 16, 2.0);
    scene.add(pl);
    lampPointLights.push(pl);
  }

  // =========================================================================
  // 5. MERGED & CHUNKED KOWLOON BUILDINGS (400m CHUNKS) + ROOFTOP CLUTTER
  // =========================================================================
  const CHUNK_SIZE = 420;
  const chunkWalls = new Map<string, { style: FacadeStyleName; buf: RawBuffers }>();
  const chunkRoofs = new Map<string, RawBuffers>();
  const clutterPlacements: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }[] = [];

  for (let i = 0; i < city.buildings.length; i++) {
    const b = city.buildings[i];
    // Register exact oriented bounding box in CollisionWorld
    collisionWorld.addBox(b.x, b.z, b.w * 0.5, b.d * 0.5, b.yaw);

    const cx = Math.floor(b.x / CHUNK_SIZE);
    const cz = Math.floor(b.z / CHUNK_SIZE);
    const roofKey = `${cx}_${cz}`;
    let roofBuf = chunkRoofs.get(roofKey);
    if (!roofBuf) {
      roofBuf = makeRawBuffers();
      chunkRoofs.set(roofKey, roofBuf);
    }

    const getWallBuf = (style: FacadeStyleName): RawBuffers => {
      const k = `${cx}_${cz}_${style}`;
      let entry = chunkWalls.get(k);
      if (!entry) {
        entry = { style, buf: makeRawBuffers() };
        chunkWalls.set(k, entry);
      }
      return entry.buf;
    };

    if (b.hasPodium) {
      const podH = 6.8;
      appendBuildingBox(getWallBuf('podium'), roofBuf, b.x, b.z, b.w + 0.6, b.d + 0.6, 0, podH, b.yaw, 0xffffff, 18, 7.2, true);
      appendBuildingBox(getWallBuf(b.style), roofBuf, b.x, b.z, b.w * 0.94, b.d * 0.94, podH, b.h, b.yaw, b.tint, 15, 22, false);
    } else {
      appendBuildingBox(getWallBuf(b.style), roofBuf, b.x, b.z, b.w, b.d, 0, b.h, b.yaw, b.tint, 15, 22, true);
    }

    // Add authentic HK rooftop penthouses / water tanks / HVAC units on ~45% of buildings
    if (!isSoftwareGPU && (i % 2 === 0)) {
      const pw = Math.max(4, b.w * 0.34);
      const pd = Math.max(4, b.d * 0.32);
      const ph = 2.6 + (i % 4) * 1.1;
      clutterPlacements.push({
        x: b.x,
        y: b.h + ph * 0.5,
        z: b.z,
        sx: pw,
        sy: ph,
        sz: pd,
        yaw: b.yaw,
      });
    }
  }

  for (const entry of chunkWalls.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), chunkFacadeMats[entry.style]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  const roofMat = new THREE.MeshStandardMaterial({
    map: roofTex.map,
    normalMap: roofTex.normalMap,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughness: 0.88,
    metalness: 0.08,
    vertexColors: true,
  });
  for (const buf of chunkRoofs.values()) {
    if (buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(buf, true), roofMat);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  if (clutterPlacements.length > 0) {
    const clutterMat = new THREE.MeshStandardMaterial({ color: 0x7c848e, roughness: 0.65, metalness: 0.35 });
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

  // =========================================================================
  // 6. INSTANCED HONG KONG BANYAN TREES WITH DAPPLED ALPHA LEAF SHADOWS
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
    const leafDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: leafTex,
      alphaTest: 0.42,
    });

    // Multi-branch trunk template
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

    // Crossed leafy canopy cards template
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
    trunkInst.castShadow = true;
    trunkInst.receiveShadow = true;

    const canopyInst = new THREE.InstancedMesh(canopyGeo, leafMat, city.trees.length);
    canopyInst.customDepthMaterial = leafDepthMat;
    canopyInst.castShadow = true;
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

  // 7D. The Peninsula Hong Kong (1928 Colonial Facade + Rear Tower)
  {
    const [x, z] = ll(22.2961, 114.1714);
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const penMat = getLandmarkFacadeMat('peninsula', 3, 2);
    const main = new THREE.Mesh(new THREE.BoxGeometry(56, 24, 22), penMat);
    main.position.y = 12;
    main.castShadow = true;
    main.receiveShadow = true;
    g.add(main);
    const rearTower = new THREE.Mesh(new THREE.BoxGeometry(34, 92, 18), getLandmarkFacadeMat('peninsula', 2, 5));
    rearTower.position.set(0, 46, -12);
    rearTower.castShadow = true;
    g.add(rearTower);
    scene.add(g);
    registerLandmarkFootprint(x, z, 56, 32, 92, 0, 'peninsula');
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
    const [ix, iz] = ll(22.3033, 114.1600);
    const g = new THREE.Group();
    g.position.set(ix, 0, iz);
    const iccMat = getLandmarkFacadeMat('glass', 4, 22);
    // Iconic tapered main monolith (flared skirt at base -> tapered crown at 484m)
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(28, 40, 464, 4), iccMat);
    shaft.rotation.y = Math.PI * 0.25;
    shaft.position.y = 232;
    shaft.castShadow = true;
    g.add(shaft);
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(40, 52, 34, 4), iccMat);
    skirt.rotation.y = Math.PI * 0.25;
    skirt.position.y = 17;
    g.add(skirt);
    const crown = new THREE.Mesh(new THREE.BoxGeometry(38, 22, 38), getLandmarkFacadeMat('glass', 3, 2));
    crown.position.y = 473;
    g.add(crown);
    scene.add(g);
    registerLandmarkFootprint(ix, iz, 74, 74, 484, 0, 'glass');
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
    const [px, pz] = ll(22.3010, 114.1560);
    const goldStoneMat = new THREE.MeshPhysicalMaterial({
      color: 0xc9b489,
      metalness: 0.42,
      roughness: 0.36,
      clearcoat: 0.4,
      envMapIntensity: 1.5,
    });
    const pm = new THREE.Mesh(new THREE.CylinderGeometry(36, 26, 30, 4), goldStoneMat);
    pm.rotation.y = Math.PI * 0.25;
    pm.position.set(px, 15, pz);
    pm.castShadow = true;
    pm.receiveShadow = true;
    scene.add(pm);
    registerLandmarkFootprint(px, pz, 52, 52, 30, 0, 'goldglass');
  }

  // 7K. Langham Place (255m Mong Kok Landmark Tower)
  {
    const [lx, lz] = ll(22.3180, 114.1678);
    const lp = new THREE.Mesh(new THREE.BoxGeometry(38, 255, 38), getLandmarkFacadeMat('glass', 3, 12));
    lp.position.set(lx, 127.5, lz);
    lp.castShadow = true;
    scene.add(lp);
    const crown = new THREE.Mesh(new THREE.ConeGeometry(26, 28, 4), getLandmarkFacadeMat('goldglass', 2, 2));
    crown.rotation.y = Math.PI * 0.25;
    crown.position.set(lx, 268, lz);
    scene.add(crown);
    registerLandmarkFootprint(lx, lz, 40, 40, 255, 0, 'glass');
  }

  // 7L. Mong Kok Stadium (Pitch + Grandstands + Floodlight Towers)
  {
    const [sx, sz] = ll(22.3253, 114.1726);
    const g = new THREE.Group();
    g.position.set(sx, 0, sz);
    const pitch = new THREE.Mesh(
      new THREE.PlaneGeometry(104, 68),
      new THREE.MeshStandardMaterial({ color: 0x2b7d3b, roughness: 0.9 }),
    );
    pitch.rotation.x = -Math.PI / 2;
    pitch.position.y = 0.04;
    g.add(pitch);
    const standMat = new THREE.MeshStandardMaterial({ color: 0xd5dae0, roughness: 0.72 });
    for (const dz of [-42, 42]) {
      const stand = new THREE.Mesh(new THREE.BoxGeometry(108, 16, 14), standMat);
      stand.position.set(0, 8, dz);
      stand.castShadow = true;
      g.add(stand);
    }
    scene.add(g);
    registerLandmarkFootprint(sx, sz - 42, 108, 14, 16, 0, 'highrise');
    registerLandmarkFootprint(sx, sz + 42, 108, 14, 16, 0, 'highrise');
  }

  // 7M. Hong Kong Coliseum (Iconic Hung Hom Inverted Pyramid Arena)
  {
    const [cx, cz] = ll(22.3015, 114.1820);
    const colMat = new THREE.MeshPhysicalMaterial({
      color: 0xd0d4dc,
      roughness: 0.42,
      metalness: 0.25,
      clearcoat: 0.35,
      envMapIntensity: 1.4,
    });
    const arena = new THREE.Mesh(new THREE.CylinderGeometry(48, 28, 30, 4), colMat);
    arena.rotation.y = Math.PI * 0.25;
    arena.position.set(cx, 15, cz);
    arena.castShadow = true;
    arena.receiveShadow = true;
    scene.add(arena);
    registerLandmarkFootprint(cx, cz, 66, 66, 30, 0, 'highrise');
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

  // =========================================================================
  // 8. AUTHENTIC HONG KONG OVERHEAD ROAD GANTRIES & OVERHANGING NEON SIGNS
  // =========================================================================
  const addHighwayGantry = (
    lat: number,
    lon: number,
    yaw: number,
    spanW: number,
    l1Zh: string,
    l1En: string,
    l2Zh: string,
    l2En: string,
    blue = false,
  ) => {
    const [gx, gz] = ll(lat, lon);
    const g = new THREE.Group();
    g.position.set(gx, 0, gz);
    g.rotation.y = yaw;
    const hw = spanW * 0.5;
    for (const sx of [-hw, hw]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 7.6, 8), poleMat);
      col.position.set(sx, 3.8, 0);
      g.add(col);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(spanW + 0.6, 0.42, 0.42), poleMat);
    beam.position.y = 7.45;
    g.add(beam);

    const signTex = createHKSignboardTexture(l1Zh, l1En, l2Zh, l2En, blue);
    const signMat = new THREE.MeshStandardMaterial({
      map: signTex,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: signTex,
      emissiveIntensity: 0.0, // Zero glow in daylight
      roughness: 0.34,
      metalness: 0.15,
    });
    gantrySignMats.push(signMat);

    const board = new THREE.Mesh(new THREE.BoxGeometry(Math.min(spanW - 4, 11.5), 3.2, 0.22), signMat);
    board.position.set(0, 6.7, 0);
    g.add(board);

    const speedTex = createSpeedLimitTexture(blue ? '80' : '50');
    const speedMat = new THREE.MeshStandardMaterial({ map: speedTex, transparent: true, roughness: 0.35 });
    const speedSign = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), speedMat);
    speedSign.position.set(-hw + 1.1, 4.6, 0.25);
    g.add(speedSign);
    scene.add(g);
  };

  addHighwayGantry(22.2977, 114.1721, 0.06, 28, '旺角 / 太子', 'Mong Kok / PE', '尖沙咀', 'Tsim Sha Tsui');
  addHighwayGantry(22.3168, 114.1699, 0.13, 28, '深水埗', 'Sham Shui Po', '亞皆老街', 'Argyle St');
  addHighwayGantry(22.3304, 114.1628, 0.72, 26, '美孚 / 葵涌', 'Mei Foo', '長沙灣', 'Cheung Sha Wan');
  addHighwayGantry(22.3075, 114.1580, 0.16, 30, '機場 / 青衣', 'Airport / Tsing Yi', '西九龍', 'West Kowloon', true);
  addHighwayGantry(22.2950, 114.1712, -1.42, 26, '紅磡 / 尖東', 'Hung Hom', '維多利亞港', 'Victoria Harbour');

  // Iconic Kowloon Neon Signs along Nathan Rd & Mong Kok (strictly OFF in daylight, glowing vividly at Sunset/Night)
  const neonSpecs: [number, number, number, string, string, string, string, string][] = [
    [22.2976, 114.1721, 14.5, '周大福珠寶', 'CHOW TAI FOOK', '#ff3b5c', '#2a0814', '#ffe17d'],
    [22.2998, 114.1719, 13.0, '重慶大廈', 'CHUNGKING MANSIONS', '#22d3ee', '#071b2e', '#ffffff'],
    [22.3068, 114.1714, 15.0, '澳洲牛奶公司', 'JORDAN · NATHAN RD', '#facc15', '#1d1205', '#fef08a'],
    [22.3182, 114.1696, 15.5, '旺角中心', 'MONG KOK PLAZA', '#ff4d94', '#26071c', '#ffffff'],
    [22.3198, 114.1693, 14.0, '朗豪坊', 'LANGHAM PLACE', '#38bdf8', '#081a2c', '#e0f2fe'],
    [22.3306, 114.1625, 13.5, '黃金電腦商場', 'GOLDEN COMPUTER', '#fb923c', '#261105', '#ffedd5'],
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
    const sign = new THREE.Mesh(new THREE.BoxGeometry(7.2, 2.7, 0.35), mat);
    sign.position.set(nx + side * 12.2, hY, nz);
    scene.add(sign);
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

  function updateWorld(simTime: number, playerX: number, playerZ: number): void {
    // 1. Animate Victoria Harbour surface ripples
    waterNormalTex.offset.set(simTime * 0.018, simTime * 0.011);

    // 2. Update signalized intersections, instanced lenses & Points red halos
    let closestA = -1;
    let closestB = -1;
    let dA = Infinity;
    let dB = Infinity;
    const isDay = activePreset === 'day';
    const rCol = isDay ? colRedOnDay : colRedOnNight;
    const aCol = isDay ? colAmberOnDay : colAmberOnNight;
    const gCol = isDay ? colGreenOnDay : colGreenOnNight;

    for (let i = 0; i < trafficLights.length; i++) {
      const tl = trafficLights[i];
      const phaseA = phaseAt(simTime + tl.phaseOffset);
      const phaseB = phaseAt(simTime + tl.phaseOffset + SIGNAL_CYCLE * 0.5);
      tl.aState = phaseA;
      tl.bState = phaseB;

      for (let s = 0; s < tl.lensSlots.length; s++) {
        const slot = tl.lensSlots[s];
        const ph = slot.axis === 'A' ? phaseA : phaseB;
        const rOn = ph === 'red' || ph === 'red_amber';
        const aOn = ph === 'amber' || ph === 'red_amber';
        const gOn = ph === 'green';

        // Overhead lenses + post-mounted lenses
        lensInst.setColorAt(slot.redIdx, rOn ? rCol : colOff);
        lensInst.setColorAt(slot.amberIdx, aOn ? aCol : colOff);
        lensInst.setColorAt(slot.greenIdx, gOn ? gCol : colOff);
        lensInst.setColorAt(slot.redIdx + 3, rOn ? rCol : colOff);
        lensInst.setColorAt(slot.amberIdx + 3, aOn ? aCol : colOff);
        lensInst.setColorAt(slot.greenIdx + 3, gOn ? gCol : colOff);

        // Red halo Points vertex color (black = invisible under AdditiveBlending)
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
        dB = dA;
        closestB = closestA;
        dA = d2;
        closestA = i;
      } else if (d2 < dB) {
        dB = d2;
        closestB = i;
      }
    }

    if (lensInst.instanceColor) lensInst.instanceColor.needsUpdate = true;
    redHaloColorAttr.needsUpdate = true;

    // Position the shared 2-light junction pool at the 2 closest intersections
    const closestIdxs = [closestA, closestB];
    for (let k = 0; k < junctionPointLights.length; k++) {
      const jl = junctionPointLights[k];
      const idx = closestIdxs[k];
      if (idx < 0 || (k === 0 ? dA : dB) > 120 * 120) {
        jl.intensity = 0;
        continue;
      }
      const tl = trafficLights[idx];
      jl.position.set(tl.x, 5.8, tl.z);
      const hasRed =
        tl.aState === 'red' ||
        tl.bState === 'red' ||
        tl.aState === 'red_amber' ||
        tl.bState === 'red_amber';
      if (isDay) {
        jl.color.setHex(0xff2622);
        jl.intensity = hasRed ? 3.8 : 0.0;
      } else {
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

    // 3. Snap localized streetlamp PointLight pool to nearest lamps around the player car
    if (city.lamps.length > 0 && lampPointLights.length > 0) {
      const bestIdx: number[] = [];
      const bestD2: number[] = [];
      const maxD2 = 55 * 55;

      for (let i = 0; i < city.lamps.length; i++) {
        const l = city.lamps[i];
        const dx = l.headX - playerX;
        const dz = l.headZ - playerZ;
        const d2 = dx * dx + dz * dz;
        if (d2 > maxD2) continue;

        // Insertion into small top-K (K <= 4)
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

      const lampIntensity = isDay ? 3.6 : activePreset === 'sunset' ? 8.5 : 15.0;
      for (let k = 0; k < lampPointLights.length; k++) {
        const pl = lampPointLights[k];
        if (k < bestIdx.length) {
          const l = city.lamps[bestIdx[k]];
          pl.position.set(l.headX, l.headY - 0.3, l.headZ);
          pl.intensity = lampIntensity;
        } else {
          pl.intensity = 0;
        }
      }
    }
  }

  function setLightingMode(preset: LightPreset): void {
    activePreset = preset;
    if (preset === 'day') {
      // Strict photorealistic daylight: ONLY streetlights & red traffic lights emit subtle localized glow (~30% of sun)
      for (const m of facadeEmissiveMats) m.emissiveIntensity = 0.0;
      for (const m of neonMats) m.emissiveIntensity = 0.0;
      for (const m of gantrySignMats) m.emissiveIntensity = 0.0;
      lampHeadMat.emissiveIntensity = 1.15;
      lampHaloPointsMat.opacity = 0.34;
      redHaloPointsMat.opacity = 0.46;
    } else if (preset === 'sunset') {
      for (const m of facadeEmissiveMats) m.emissiveIntensity = 0.85;
      for (const m of neonMats) m.emissiveIntensity = 1.5;
      for (const m of gantrySignMats) m.emissiveIntensity = 0.25;
      lampHeadMat.emissiveIntensity = 2.0;
      lampHaloPointsMat.opacity = 0.58;
      redHaloPointsMat.opacity = 0.68;
    } else {
      for (const m of facadeEmissiveMats) m.emissiveIntensity = 1.75;
      for (const m of neonMats) m.emissiveIntensity = 2.6;
      for (const m of gantrySignMats) m.emissiveIntensity = 0.55;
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
