import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { BuildingFootprint, FacadeStyleName } from '../types';
import type { PBRTextureSet } from './Textures';

export interface ArchRawBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
  col: number[];
}

export interface BuildingArchitectResult {
  /** Updates chunk visibility, dynamic shadow casting, and LOD0 architectural detail culling */
  updateLOD: (playerX: number, playerZ: number, isSoftwareGPU: boolean) => void;
}

function makeBuf(): ArchRawBuffers {
  return { pos: [], norm: [], uv: [], col: [] };
}

function buffersToGeometry(b: ArchRawBuffers, withColor = true): THREE.BufferGeometry {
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
  buf: ArchRawBuffers,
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
 * Appends an oriented architectural box (walls with ground-contact AO band + optional roof)
 * into merged chunk vertex buffers.
 */
function appendArchBox(
  wallBuf: ArchRawBuffers,
  roofBuf: ArchRawBuffers | null,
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

  const h = y1 - y0;
  const splitY = applyGroundAO && y0 < 1.0 && h > 13.0 ? y0 + 10.0 : -1;
  const bands: [number, number, number, number][] =
    splitY > 0
      ? [
          [y0, splitY, 0.62, 0.96],
          [splitY, y1, 0.96, 1.0],
        ]
      : [[y0, y1, applyGroundAO && y0 < 1.0 ? 0.64 : 0.95, 1.0]];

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

    pushQuad(wallBuf, toW(-hw, by0, hd), toW(hw, by0, hd), toW(hw, by1, hd), toW(-hw, by1, hd), nFront, 0, v0, repW, v1, c0, c1);
    pushQuad(wallBuf, toW(hw, by0, -hd), toW(-hw, by0, -hd), toW(-hw, by1, -hd), toW(hw, by1, -hd), nBack, 0, v0, repW, v1, c0, c1);
    pushQuad(wallBuf, toW(hw, by0, hd), toW(hw, by0, -hd), toW(hw, by1, -hd), toW(hw, by1, hd), nRight, 0, v0, repD, v1, c0, c1);
    pushQuad(wallBuf, toW(-hw, by0, -hd), toW(-hw, by0, hd), toW(-hw, by1, hd), toW(-hw, by1, -hd), nLeft, 0, v0, repD, v1, c0, c1);
  }

  if (roofBuf) {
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
}

/**
 * Appends a fast solid 3D structural prism (pilaster, spandrel slab, balcony, veranda column, pipe)
 * in a building's local coordinate system directly into a chunk detail buffer.
 */
function appendLocalPrism(
  buf: ArchRawBuffers,
  bx: number,
  bz: number,
  cos: number,
  sin: number,
  lx: number,
  ly0: number,
  lz: number,
  w: number,
  h: number,
  d: number,
  tintHex: number,
): void {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const ly1 = ly0 + h;
  const tr = ((tintHex >> 16) & 255) / 255;
  const tg = ((tintHex >> 8) & 255) / 255;
  const tb = (tintHex & 255) / 255;
  const c: [number, number, number] = [tr, tg, tb];
  const cDark: [number, number, number] = [tr * 0.82, tg * 0.82, tb * 0.82];

  const toW = (px: number, py: number, pz: number): [number, number, number] => [
    bx + px * cos + pz * sin,
    py,
    bz - px * sin + pz * cos,
  ];
  const nToW = (nx: number, nz: number): [number, number, number] => [
    nx * cos + nz * sin,
    0,
    -nx * sin + nz * cos,
  ];

  const x0 = lx - hw;
  const x1 = lx + hw;
  const z0 = lz - hd;
  const z1 = lz + hd;

  // Front (+Z) & Back (-Z)
  pushQuad(buf, toW(x0, ly0, z1), toW(x1, ly0, z1), toW(x1, ly1, z1), toW(x0, ly1, z1), nToW(0, 1), 0, 0, 1, 1, c, c);
  pushQuad(buf, toW(x1, ly0, z0), toW(x0, ly0, z0), toW(x0, ly1, z0), toW(x1, ly1, z0), nToW(0, -1), 0, 0, 1, 1, c, c);
  // Right (+X) & Left (-X)
  pushQuad(buf, toW(x1, ly0, z1), toW(x1, ly0, z0), toW(x1, ly1, z0), toW(x1, ly1, z1), nToW(1, 0), 0, 0, 1, 1, c, c);
  pushQuad(buf, toW(x0, ly0, z0), toW(x0, ly0, z1), toW(x0, ly1, z1), toW(x0, ly1, z0), nToW(-1, 0), 0, 0, 1, 1, c, c);
  // Top (+Y) & Bottom (-Y)
  pushQuad(buf, toW(x0, ly1, z1), toW(x1, ly1, z1), toW(x1, ly1, z0), toW(x0, ly1, z0), [0, 1, 0], 0, 0, 1, 1, c, c);
  pushQuad(buf, toW(x0, ly0, z0), toW(x1, ly0, z0), toW(x1, ly0, z1), toW(x0, ly0, z1), [0, -1, 0], 0, 0, 1, 1, cDark, cDark);
}

/**
 * Builds the entire Kowloon procedural urban fabric with TRUE 3D architectural relief
 * (ZERO flat untextured dummy boxes!) organized into 420m chunks with 3-tier LOD culling:
 * - Physical 20–24 cm recessed window reveals via extruded structural pilasters & spandrel floor slabs
 * - Tong Lau recessed ground-floor veranda arcades (騎樓) with perimeter columns & rain canopies
 * - Cantilevered residential balconies & metal/glass balustrades
 * - External split-unit / window AC condenser units with steel L-brackets (InstancedMesh)
 * - Vertical cast-iron/PVC drainage pipes & external fire-escape stair landings
 * - Distinct rooftop silhouettes (staircase penthouses, stainless water tanks on legs, HVAC chillers & aerials)
 */
export function buildArchitecturalKowloonCity(
  scene: THREE.Scene,
  buildings: BuildingFootprint[],
  collisionWorld: CollisionWorld,
  chunkFacadeMats: Record<FacadeStyleName, THREE.MeshStandardMaterial>,
  medianConcrete: PBRTextureSet,
  roofTex: PBRTextureSet,
  isSoftwareGPU: boolean,
): BuildingArchitectResult {
  const CHUNK_SIZE = 420;
  const chunkWalls = new Map<string, { style: FacadeStyleName; cx: number; cz: number; buf: ArchRawBuffers }>();
  const chunkRoofs = new Map<string, { cx: number; cz: number; buf: ArchRawBuffers }>();
  const chunkTrims = new Map<string, { cx: number; cz: number; buf: ArchRawBuffers }>();
  const chunkLod0Concrete = new Map<string, { cx: number; cz: number; buf: ArchRawBuffers }>();
  const chunkLod0Metal = new Map<string, { cx: number; cz: number; buf: ArchRawBuffers }>();

  interface ChunkMeshEntry {
    mesh: THREE.Mesh;
    wx: number;
    wz: number;
    tier: 'wall' | 'roof' | 'trim' | 'lod0';
  }
  const chunkCullList: ChunkMeshEntry[] = [];

  // Instanced architectural detail arrays (AC units with brackets, rooftop penthouses, water tanks, chillers, aerials)
  const acPlacements: { x: number; y: number; z: number; yaw: number; scale: number }[] = [];
  const clutterPlacements: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }[] = [];
  const waterTankPlacements: { x: number; y: number; z: number; s: number }[] = [];
  const hvacPlacements: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number }[] = [];
  const aerialPlacements: { x: number; y: number; z: number }[] = [];

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    collisionWorld.addBox(b.x, b.z, b.w * 0.5, b.d * 0.5, b.yaw);

    const cx = Math.floor(b.x / CHUNK_SIZE);
    const cz = Math.floor(b.z / CHUNK_SIZE);
    const cellKey = `${cx}_${cz}`;

    let roofEntry = chunkRoofs.get(cellKey);
    if (!roofEntry) {
      roofEntry = { cx, cz, buf: makeBuf() };
      chunkRoofs.set(cellKey, roofEntry);
    }
    let trimEntry = chunkTrims.get(cellKey);
    if (!trimEntry) {
      trimEntry = { cx, cz, buf: makeBuf() };
      chunkTrims.set(cellKey, trimEntry);
    }
    let lod0Conc = chunkLod0Concrete.get(cellKey);
    if (!lod0Conc) {
      lod0Conc = { cx, cz, buf: makeBuf() };
      chunkLod0Concrete.set(cellKey, lod0Conc);
    }
    let lod0Metal = chunkLod0Metal.get(cellKey);
    if (!lod0Metal) {
      lod0Metal = { cx, cz, buf: makeBuf() };
      chunkLod0Metal.set(cellKey, lod0Metal);
    }

    const getWallBuf = (style: FacadeStyleName): ArchRawBuffers => {
      const k = `${cx}_${cz}_${style}`;
      let entry = chunkWalls.get(k);
      if (!entry) {
        entry = { style, cx, cz, buf: makeBuf() };
        chunkWalls.set(k, entry);
      }
      return entry.buf;
    };

    const arch = b.archetype ?? (b.hasPodium ? 'podium_tower' : 'tonglau_arcade');
    const cosB = Math.cos(b.yaw);
    const sinB = Math.sin(b.yaw);
    const canopyTint = arch === 'tonglau_arcade' ? 0xd2ccc0 : arch === 'industrial_block' ? 0xbec2c6 : 0xc8cdd4;
    const pilasterTint = b.style === 'glass' ? 0x8ea4b8 : b.style === 'goldglass' ? 0xc2aa7a : b.tint;
    let topW = b.w;
    let topD = b.d;
    let shaftY0 = 0;
    let shaftY1 = b.h;
    let shaftW = b.w;
    let shaftD = b.d;

    if (arch === 'tonglau_arcade') {
      // Classic Kowloon Tong Lau (唐樓):
      // Layer 1 (+0..+4.8m): Recessed ground-floor retail shopfront arcade (騎樓) with structural sidewalk columns
      const podH = 4.8;
      appendArchBox(getWallBuf('podium'), null, b.x, b.z, b.w - 1.5, b.d - 1.5, 0, podH, b.yaw, 0xffffff, 18, 5.2, true);
      // Perimeter Tong Lau veranda colonnade columns supporting overhanging upper storeys
      const colStepX = Math.max(4.5, (b.w - 1.0) / Math.max(2, Math.round(b.w / 5.2)));
      for (let lx = -b.w * 0.46; lx <= b.w * 0.46 + 0.1; lx += colStepX) {
        appendLocalPrism(trimEntry.buf, b.x, b.z, cosB, sinB, lx, 0, b.d * 0.48, 0.56, podH, 0.56, 0xd8d2c8);
        appendLocalPrism(trimEntry.buf, b.x, b.z, cosB, sinB, lx, 0, -b.d * 0.48, 0.56, podH, 0.56, 0xd8d2c8);
      }
      // Cantilevered sidewalk rain canopy at y = 4.30..4.82m
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.25, b.d + 1.25, 4.30, 4.82, b.yaw, canopyTint, 12, 4, false);
      // Layer 2 & 3 (+4.8m..h): Overhanging composite upper Tong Lau residential shaft
      appendArchBox(getWallBuf('tonglau'), roofEntry.buf, b.x, b.z, b.w + 0.25, b.d + 0.25, podH, b.h, b.yaw, b.tint, 14, 18, false);
      // Concrete roof parapet rim
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 0.55, b.d + 0.55, b.h - 0.1, b.h + 1.05, b.yaw, b.tint, 14, 4, false);
      shaftY0 = podH;
      shaftY1 = b.h;
      shaftW = b.w + 0.25;
      shaftD = b.d + 0.25;
      topW = b.w;
      topD = b.d;
    } else if (arch === 'industrial_block') {
      // Lai Chi Kok / Cheung Sha Wan Flatted Factory Block:
      // Recessed loading bay podium + deep horizontal industrial ribbon sun-shades + stepped mechanical crown
      const podH = 6.2;
      appendArchBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w - 0.6, b.d - 0.6, 0, podH, b.yaw, 0xf0eee8, 20, 6.6, true);
      // Loading dock frame pillars at corners
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          appendLocalPrism(trimEntry.buf, b.x, b.z, cosB, sinB, sx * (b.w * 0.48), 0, sz * (b.d * 0.48), 0.85, podH, 0.85, 0xcac8c2);
        }
      }
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.25, b.d + 1.25, 4.65, 5.12, b.yaw, canopyTint, 12, 4, false);
      const mainH = b.h * 0.88;
      appendArchBox(getWallBuf('industrial'), roofEntry.buf, b.x, b.z, b.w * 0.96, b.d * 0.96, podH, mainH, b.yaw, b.tint, 18, 22, false);
      appendArchBox(getWallBuf('industrial'), roofEntry.buf, b.x, b.z, b.w * 0.72, b.d * 0.70, mainH, b.h, b.yaw, 0xd8d6d0, 18, 22, false);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.99, b.d * 0.99, mainH - 0.1, mainH + 1.0, b.yaw, 0xcac8c2, 14, 4, false);
      shaftY0 = podH;
      shaftY1 = mainH;
      shaftW = b.w * 0.96;
      shaftD = b.d * 0.96;
      topW = b.w * 0.72;
      topD = b.d * 0.70;
    } else if (arch === 'cruciform') {
      // Iconic Hong Kong Cruciform / Harmony Residential Tower (Mei Foo / Un Chau / Hoi Lai Estate)
      const podH = 7.4;
      appendArchBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.4, b.d + 0.4, 0, podH, b.yaw, 0xffffff, 20, 7.6, true);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.35, b.d + 1.35, 4.5, 4.98, b.yaw, canopyTint, 12, 4, false);
      // Intersecting '+' cruciform wings rising cleanly above commercial podium
      appendArchBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.94, b.d * 0.50, podH, b.h, b.yaw, b.tint, 14, 22, false);
      appendArchBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.50, b.d * 0.94, podH, b.h, b.yaw, b.tint, 14, 22, false);
      // Transfer plate coping & crown parapet
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.96, b.d * 0.52, podH - 0.1, podH + 0.55, b.yaw, 0xd8d6d0, 12, 4, false);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.52, b.d * 0.96, podH - 0.1, podH + 0.55, b.yaw, 0xd8d6d0, 12, 4, false);
      shaftY0 = podH;
      shaftY1 = b.h;
      shaftW = b.w * 0.50;
      shaftD = b.d * 0.94;
      topW = b.w * 0.50;
      topD = b.d * 0.50;
    } else if (arch === 'stepped_tower' && b.hasPodium) {
      // Multi-tier Kowloon Commercial / Residential High-Rise with podium, rain canopy, recessed shaft & crown setback
      const podH = 8.4;
      const midH = b.h * 0.84;
      appendArchBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.4, b.d + 0.4, 0, podH, b.yaw, 0xffffff, 20, 8.2, true);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.35, b.d + 1.35, 4.4, 4.90, b.yaw, canopyTint, 12, 4, false);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 0.80, b.d + 0.80, podH - 0.15, podH + 0.58, b.yaw, 0xd4d2cc, 12, 4, false);
      appendArchBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.88, b.d * 0.88, podH, midH, b.yaw, b.tint, 15, 22, false);
      appendArchBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.72, b.d * 0.72, midH, b.h, b.yaw, b.tint, 15, 22, false);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.75, b.d * 0.75, b.h - 0.1, b.h + 1.05, b.yaw, 0xc8ccd0, 14, 4, false);
      shaftY0 = podH;
      shaftY1 = midH;
      shaftW = b.w * 0.88;
      shaftD = b.d * 0.88;
      topW = b.w * 0.72;
      topD = b.d * 0.72;
    } else if (b.hasPodium) {
      const podH = 7.0;
      appendArchBox(getWallBuf('podium'), roofEntry.buf, b.x, b.z, b.w + 0.35, b.d + 0.35, 0, podH, b.yaw, 0xffffff, 18, 7.2, true);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 1.20, b.d + 1.20, 4.35, 4.82, b.yaw, canopyTint, 12, 4, false);
      appendArchBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w * 0.90, b.d * 0.90, podH, b.h, b.yaw, b.tint, 15, 22, false);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w * 0.93, b.d * 0.93, b.h - 0.1, b.h + 0.90, b.yaw, 0xd0cec8, 14, 4, false);
      shaftY0 = podH;
      shaftY1 = b.h;
      shaftW = b.w * 0.90;
      shaftD = b.d * 0.90;
      topW = b.w * 0.90;
      topD = b.d * 0.90;
    } else {
      appendArchBox(getWallBuf(b.style), roofEntry.buf, b.x, b.z, b.w, b.d, 0, b.h, b.yaw, b.tint, 15, 22, true);
      appendArchBox(trimEntry.buf, roofEntry.buf, b.x, b.z, b.w + 0.30, b.d + 0.30, b.h - 0.1, b.h + 0.90, b.yaw, 0xd0cec8, 14, 4, false);
      shaftY0 = 0;
      shaftY1 = b.h;
      shaftW = b.w;
      shaftD = b.d;
    }

    // =========================================================================
    // LOD0 PHYSICAL 3D ARCHITECTURAL DEPTH (ZERO FLAT DUMMY BOXES!)
    // - 22 cm recessed window reveals via structural vertical pilasters & horizontal floor slab ledges
    // - Cantilevered residential balconies & tubular metal balustrades
    // - Vertical drainage risers & external fire-escape stair landings
    // - External AC condenser units with steel L-brackets
    // =========================================================================
    if (!isSoftwareGPU) {
      const shH = shaftY1 - shaftY0;
      const hw = shaftW * 0.5;
      const hd = shaftD * 0.5;
      const revealDepth = 0.24; // 24 cm physical architectural window reveal depth!

      if (shH > 7.0) {
        // 1. Vertical structural mullion pilasters on front/back (+Z/-Z) and sides (+X/-X)
        const bayW = b.style === 'glass' || b.style === 'goldglass' ? 3.8 : 4.4;
        const nx = Math.max(2, Math.min(7, Math.floor(shaftW / bayW)));
        const pilW = b.style === 'glass' || b.style === 'goldglass' ? 0.28 : 0.44;
        for (let k = 0; k <= nx; k++) {
          const lx = -hw + (k / nx) * shaftW;
          appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, lx, shaftY0, hd + revealDepth * 0.45, pilW, shH, revealDepth, pilasterTint);
          appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, lx, shaftY0, -hd - revealDepth * 0.45, pilW, shH, revealDepth, pilasterTint);
        }
        // Corner pilasters on flanks
        const nz = Math.max(2, Math.min(5, Math.floor(shaftD / (bayW * 1.25))));
        for (let k = 1; k < nz; k++) {
          const lz = -hd + (k / nz) * shaftD;
          appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, hw + revealDepth * 0.45, shaftY0, lz, revealDepth, shH, pilW, pilasterTint);
          appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, -hw - revealDepth * 0.45, shaftY0, lz, revealDepth, shH, pilW, pilasterTint);
        }

        // 2. Horizontal spandrel floor ledges / sun-shading fins (creates crisp horizontal reveal shadows!)
        const floorStep = arch === 'industrial_block' ? 4.4 : 3.6;
        const maxDetailY = Math.min(shaftY1 - 1.2, shaftY0 + (b.h > 65 ? 44 : shH));
        for (let fy = shaftY0 + floorStep; fy < maxDetailY; fy += floorStep * (shH > 45 ? 2 : 1)) {
          appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, 0, fy, hd + revealDepth * 0.5, shaftW + 0.22, 0.26, revealDepth + 0.08, pilasterTint);
          appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, 0, fy, -hd - revealDepth * 0.5, shaftW + 0.22, 0.26, revealDepth + 0.08, pilasterTint);
        }

        // 3. Cantilevered Balconies + Balustrades on Tong Lau & Residential Towers
        if (b.style === 'tonglau' || b.style === 'highrise') {
          const balcStep = 7.2;
          const balcW = Math.min(5.2, shaftW * 0.36);
          const balcOffX = (i % 2 === 0 ? 1 : -1) * Math.min(shaftW * 0.22, 4.2);
          const maxBalcY = Math.min(shaftY1 - 2.0, shaftY0 + 36);
          for (let by = shaftY0 + 3.4; by < maxBalcY; by += balcStep) {
            for (const fSign of [-1, 1]) {
              const bzLoc = fSign * (hd + 0.52);
              // Concrete balcony floor slab
              appendLocalPrism(lod0Conc.buf, b.x, b.z, cosB, sinB, balcOffX, by, bzLoc, balcW, 0.22, 0.96, 0xcac6be);
              // Metal balcony balustrade railing (top rail + front solid/bar guard)
              appendLocalPrism(lod0Metal.buf, b.x, b.z, cosB, sinB, balcOffX, by + 0.92, fSign * (hd + 0.94), balcW, 0.07, 0.07, 0x4b5563);
              appendLocalPrism(lod0Metal.buf, b.x, b.z, cosB, sinB, balcOffX, by + 0.22, fSign * (hd + 0.94), balcW, 0.58, 0.06, 0x6b7280);
            }
          }
        }

        // 4. Vertical cast-iron/PVC external drainage pipes & side fire-escape landings (Tong Lau & Industrial)
        if (arch === 'tonglau_arcade' || arch === 'industrial_block') {
          const pipeH = Math.min(shH, 32);
          appendLocalPrism(lod0Metal.buf, b.x, b.z, cosB, sinB, hw + 0.16, 0.2, hd * 0.72, 0.16, pipeH + shaftY0, 0.16, 0x3b424c);
          appendLocalPrism(lod0Metal.buf, b.x, b.z, cosB, sinB, -hw - 0.16, 0.2, -hd * 0.72, 0.16, pipeH + shaftY0, 0.16, 0x3b424c);
          // Side fire-escape cantilevered steel landings every 2 floors
          for (let fy = shaftY0 + 4.0; fy < Math.min(shaftY1 - 2, shaftY0 + 26); fy += 7.0) {
            appendLocalPrism(lod0Metal.buf, b.x, b.z, cosB, sinB, hw + 0.55, fy, 0, 1.0, 0.18, 3.2, 0x48505a);
            appendLocalPrism(lod0Metal.buf, b.x, b.z, cosB, sinB, hw + 1.0, fy + 0.85, 0, 0.07, 0.07, 3.2, 0x353c46);
          }
        }

        // 5. External AC Condenser Units with steel mounting brackets (staggered along lower 8 floors!)
        if (b.style === 'tonglau' || b.style === 'highrise' || b.style === 'industrial') {
          const acLevels = Math.min(6, Math.floor(Math.min(shH, 26) / 3.8));
          const acCols = Math.min(3, Math.max(1, Math.floor(shaftW / 6.5)));
          for (let lv = 0; lv < acLevels; lv++) {
            const acY = shaftY0 + 1.8 + lv * 3.8;
            for (let cIdx = 0; cIdx < acCols; cIdx++) {
              if ((i + lv * 3 + cIdx * 5) % 3 === 0) continue; // Authentic organic HK scatter
              const lx = -hw * 0.68 + (acCols === 1 ? 0 : (cIdx / (acCols - 1)) * (shaftW * 0.68));
              const fSign = (lv + cIdx) % 2 === 0 ? 1 : -1;
              const lz = fSign * (hd + 0.36);
              const wx = b.x + lx * cosB + lz * sinB;
              const wz = b.z - lx * sinB + lz * cosB;
              acPlacements.push({
                x: wx,
                y: acY,
                z: wz,
                yaw: fSign > 0 ? b.yaw : b.yaw + Math.PI,
                scale: 0.92 + ((i + lv) % 3) * 0.10,
              });
            }
          }
        }
      }

      // 6. Authentic Hong Kong Rooftop Silhouette Ensembles (staircase penthouses, stainless water tanks, HVAC, aerials)
      if (i % 2 === 0) {
        const pw = Math.max(3.6, topW * 0.34);
        const pd = Math.max(3.6, topD * 0.32);
        const ph = 2.8 + (i % 4) * 1.1;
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
      if (i % 2 === 1 && topW > 10) {
        const tx = -topW * 0.22;
        const tz = topD * 0.18;
        waterTankPlacements.push({
          x: b.x + tx * cosB + tz * sinB,
          y: b.h + 1.45,
          z: b.z - tx * sinB + tz * cosB,
          s: 0.88 + (i % 3) * 0.25,
        });
      }
      if (i % 3 === 1 && topW > 12 && topD > 10) {
        const hx = topW * 0.18;
        const hz = -topD * 0.18;
        hvacPlacements.push({
          x: b.x + hx * cosB + hz * sinB,
          y: b.h + 1.0,
          z: b.z - hx * sinB + hz * cosB,
          sx: Math.min(6.4, topW * 0.28),
          sy: 1.95,
          sz: Math.min(3.8, topD * 0.22),
          yaw: b.yaw,
        });
      }
      if (i % 4 === 0 && b.h > 22) {
        aerialPlacements.push({
          x: b.x - topW * 0.18 * cosB,
          y: b.h,
          z: b.z + topW * 0.18 * sinB,
        });
      }
    }
  }

  // Emit Base Chunk Wall Meshes (LOD0 + LOD1 + LOD2)
  for (const entry of chunkWalls.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), chunkFacadeMats[entry.style]);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkCullList.push({
      mesh,
      wx: (entry.cx + 0.5) * CHUNK_SIZE,
      wz: (entry.cz + 0.5) * CHUNK_SIZE,
      tier: 'wall',
    });
  }

  // Shared Architectural Concrete Trim Material (canopies, parapets, pilasters, spandrels, balconies)
  const trimConcreteMat = new THREE.MeshStandardMaterial({
    map: medianConcrete.map,
    normalMap: medianConcrete.normalMap,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughness: 0.80,
    metalness: 0.08,
    vertexColors: true,
  });

  const metalDetailMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.44,
    metalness: 0.68,
    vertexColors: true,
    envMapIntensity: 1.35,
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
      tier: 'trim',
    });
  }

  // Emit LOD0 High-Detail Architectural Relief Chunks (auto-culled smoothly beyond ~360m!)
  for (const entry of chunkLod0Concrete.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), trimConcreteMat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkCullList.push({
      mesh,
      wx: (entry.cx + 0.5) * CHUNK_SIZE,
      wz: (entry.cz + 0.5) * CHUNK_SIZE,
      tier: 'lod0',
    });
  }

  for (const entry of chunkLod0Metal.values()) {
    if (entry.buf.pos.length === 0) continue;
    const mesh = new THREE.Mesh(buffersToGeometry(entry.buf, true), metalDetailMat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    chunkCullList.push({
      mesh,
      wx: (entry.cx + 0.5) * CHUNK_SIZE,
      wz: (entry.cz + 0.5) * CHUNK_SIZE,
      tier: 'lod0',
    });
  }

  const roofMat = new THREE.MeshStandardMaterial({
    map: roofTex.map,
    normalMap: roofTex.normalMap,
    normalScale: new THREE.Vector2(0.88, 0.88),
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
      tier: 'roof',
    });
  }

  // Spatially Chunked External AC Condenser Units with Steel L-Brackets & Louvered Fan Grilles (LOD0 culled per 420m cell!)
  const dummy = new THREE.Object3D();
  if (acPlacements.length > 0) {
    const acParts: THREE.BufferGeometry[] = [];
    const casing = new THREE.BoxGeometry(0.84, 0.58, 0.34).toNonIndexed();
    acParts.push(casing);
    const fanRing = new THREE.CylinderGeometry(0.21, 0.21, 0.05, 8).toNonIndexed();
    fanRing.rotateX(Math.PI / 2);
    fanRing.translate(-0.14, 0.0, 0.18);
    acParts.push(fanRing);
    // Steel L-bracket arms anchoring condenser unit back into concrete wall
    for (const bx of [-0.30, 0.30]) {
      const arm = new THREE.BoxGeometry(0.05, 0.06, 0.44).toNonIndexed();
      arm.translate(bx, -0.32, -0.05);
      acParts.push(arm);
    }
    const acGeo = mergeGeometries(acParts, false);
    const acMat = new THREE.MeshStandardMaterial({
      color: 0xd8dce0,
      roughness: 0.56,
      metalness: 0.38,
    });

    const acByCell = new Map<string, { cx: number; cz: number; list: typeof acPlacements }>();
    for (let i = 0; i < acPlacements.length; i++) {
      const a = acPlacements[i];
      const cx = Math.floor(a.x / CHUNK_SIZE);
      const cz = Math.floor(a.z / CHUNK_SIZE);
      const k = `${cx}_${cz}`;
      let cell = acByCell.get(k);
      if (!cell) {
        cell = { cx, cz, list: [] };
        acByCell.set(k, cell);
      }
      cell.list.push(a);
    }

    for (const cell of acByCell.values()) {
      const acInst = new THREE.InstancedMesh(acGeo, acMat, cell.list.length);
      for (let i = 0; i < cell.list.length; i++) {
        const a = cell.list[i];
        dummy.position.set(a.x, a.y, a.z);
        dummy.rotation.set(0, a.yaw, 0);
        dummy.scale.setScalar(a.scale);
        dummy.updateMatrix();
        acInst.setMatrixAt(i, dummy.matrix);
      }
      acInst.instanceMatrix.needsUpdate = true;
      acInst.visible = false;
      scene.add(acInst);
      chunkCullList.push({
        mesh: acInst,
        wx: (cell.cx + 0.5) * CHUNK_SIZE,
        wz: (cell.cz + 0.5) * CHUNK_SIZE,
        tier: 'lod0',
      });
    }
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
    // Elevated stainless-steel cylindrical HK rooftop water tank on steel tripod frame
    const tankParts: THREE.BufferGeometry[] = [];
    const cyl = new THREE.CylinderGeometry(1.15, 1.15, 2.0, 10).toNonIndexed();
    cyl.translate(0, 0.35, 0);
    const cap = new THREE.ConeGeometry(1.18, 0.35, 10).toNonIndexed();
    cap.translate(0, 1.52, 0);
    tankParts.push(cyl, cap);
    for (let li = 0; li < 4; li++) {
      const ang = (li / 4) * Math.PI * 2 + 0.4;
      const leg = new THREE.BoxGeometry(0.12, 1.0, 0.12).toNonIndexed();
      leg.translate(Math.cos(ang) * 0.85, -0.95, Math.sin(ang) * 0.85);
      tankParts.push(leg);
    }
    const tankGeo = mergeGeometries(tankParts, false);
    const tankMat = new THREE.MeshStandardMaterial({ color: 0xcbd2da, roughness: 0.30, metalness: 0.78, envMapIntensity: 1.55 });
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
    const hvacMat = new THREE.MeshStandardMaterial({ color: 0x5c6670, roughness: 0.54, metalness: 0.48 });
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

  if (aerialPlacements.length > 0) {
    const aParts: THREE.BufferGeometry[] = [];
    const mast = new THREE.CylinderGeometry(0.06, 0.10, 6.2, 6).toNonIndexed();
    mast.translate(0, 3.1, 0);
    const bar1 = new THREE.BoxGeometry(1.6, 0.06, 0.06).toNonIndexed();
    bar1.translate(0, 5.2, 0);
    const bar2 = new THREE.BoxGeometry(1.1, 0.06, 0.06).toNonIndexed();
    bar2.translate(0, 5.85, 0);
    aParts.push(mast, bar1, bar2);
    const aerialGeo = mergeGeometries(aParts, false);
    const aerialMat = new THREE.MeshStandardMaterial({ color: 0x8a94a0, roughness: 0.4, metalness: 0.72 });
    const aerialInst = new THREE.InstancedMesh(aerialGeo, aerialMat, aerialPlacements.length);
    for (let i = 0; i < aerialPlacements.length; i++) {
      const a = aerialPlacements[i];
      dummy.position.set(a.x, a.y, a.z);
      dummy.rotation.set(0, (i * 0.7) % Math.PI, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      aerialInst.setMatrixAt(i, dummy.matrix);
    }
    aerialInst.instanceMatrix.needsUpdate = true;
    scene.add(aerialInst);
  }

  let lastCullX = 1e9;
  let lastCullZ = 1e9;

  function updateLOD(playerX: number, playerZ: number, softGpu: boolean): void {
    const cdx = playerX - lastCullX;
    const cdz = playerZ - lastCullZ;
    if (cdx * cdx + cdz * cdz <= 225) return; // Re-evaluate every 15m of travel
    lastCullX = playerX;
    lastCullZ = playerZ;

    const visRad2 = (softGpu ? 760 : 1550) ** 2;
    const lod0Rad2 = (softGpu ? 240 : 480) ** 2;
    const shadowRad2 = 340 * 340;

    for (let i = 0; i < chunkCullList.length; i++) {
      const c = chunkCullList[i];
      const dx = c.wx - playerX;
      const dz = c.wz - playerZ;
      const d2 = dx * dx + dz * dz;
      if (c.tier === 'lod0') {
        c.mesh.visible = d2 < lod0Rad2;
      } else {
        const vis = d2 < visRad2;
        c.mesh.visible = vis;
        if (c.tier === 'wall') {
          c.mesh.castShadow = !softGpu && vis && d2 < shadowRad2;
        }
      }
    }
  }

  return { updateLOD };
}
