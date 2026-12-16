import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { TreePlacement } from '../data/cityLayout';
import {
  isPointOnGroundCarriageway,
  KOWLOON_FOOTBRIDGES,
  KOWLOON_LAND_POLY,
  KOWLOON_ROAD_STENCILS,
  KOWLOON_SCHOOLS,
  KOWLOON_TRANSIT_PROPS,
  ll,
  nearestGroundRoadSegment,
  nearestRoadSegmentAtElevation,
  obbClearanceFromRoads,
  PARK_ZONES,
  REAL_INTERSECTIONS,
  REAL_ROADS,
  snapPropToSidewalk,
} from '../data/kowloonMap';
import type { CollisionWorld } from '../physics/CollisionWorld';
import type { BuildingFootprint, FacadeStyleName, LightPreset, SchoolCampusDef } from '../types';
import {
  createAthleticsTrackAndPitchTexture,
  createBasketballCourtTexture,
  createBusStopRoadBoxTexture,
  createChainLinkFenceTexture,
  createHardCourtFootballTexture,
  createLaneArrowTexture,
  createPlaygroundMatTexture,
  createRoadChevronGoreTexture,
  createRoadDestinationStencilTexture,
  createRoadSpeedStencilTexture,
  createSchoolSignTexture,
  createStadiumPitchTexture,
  createStreetNamePlaqueTexture,
  createSwimmingPoolTexture,
  createTerracottaPathTextures,
} from './Textures';

export interface InfrastructureBuildContext {
  scene: THREE.Scene;
  isSoftwareGPU: boolean;
  collisionWorld: CollisionWorld;
  buildings: BuildingFootprint[];
  trees: TreePlacement[];
  poleMat: THREE.MeshStandardMaterial;
  concretePierMat: THREE.MeshStandardMaterial;
  tactileTex: THREE.CanvasTexture;
  getLandmarkFacadeMat: (style: FacadeStyleName, repX: number, repY: number) => THREE.MeshStandardMaterial;
  registerLandmarkFootprint: (
    x: number,
    z: number,
    w: number,
    d: number,
    h: number,
    yaw: number,
    style: FacadeStyleName,
  ) => void;
}

export interface InfrastructureHandles {
  setLightingMode: (preset: LightPreset) => void;
}

interface RawQuadBuf {
  pos: number[];
  norm: number[];
  uv: number[];
}

function makeBuf(): RawQuadBuf {
  return { pos: [], norm: [], uv: [] };
}

function pushTexturedQuad(
  buf: RawQuadBuf,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  n: [number, number, number],
  u0: number,
  v0: number,
  u1: number,
  v1: number,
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
}

function toGeo(buf: RawQuadBuf): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uv, 2));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Appends a flat ground-aligned strip (park footpath ribbon) along polyline pts.
 */
function appendPathRibbon(
  buf: RawQuadBuf,
  pts: [number, number][],
  width: number,
  y: number,
  tileLen = 4.0,
): void {
  if (pts.length < 2) return;
  const hw = width * 0.5;
  let dist = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.4) continue;
    const rx = -dz / len;
    const rz = dx / len;
    const v0 = dist / tileLen;
    dist += len;
    const v1 = dist / tileLen;
    pushTexturedQuad(
      buf,
      [ax - rx * hw, y, az - rz * hw],
      [ax + rx * hw, y, az + rz * hw],
      [bx + rx * hw, y, bz + rz * hw],
      [bx - rx * hw, y, bz - rz * hw],
      [0, 1, 0],
      0,
      v0,
      1,
      v1,
    );
  }
}

/**
 * Appends an oriented horizontal decal quad into a batched buffer.
 */
function appendDecalQuad(
  buf: RawQuadBuf,
  cx: number,
  cz: number,
  w: number,
  d: number,
  y: number,
  ux: number,
  uz: number,
): void {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const rx = -uz;
  const rz = ux;
  const pt = (sR: number, sU: number): [number, number, number] => [
    cx + rx * sR + ux * sU,
    y,
    cz + rz * sR + uz * sU,
  ];
  pushTexturedQuad(buf, pt(-hw, -hd), pt(hw, -hd), pt(hw, hd), pt(-hw, hd), [0, 1, 0], 0, 0, 1, 1);
}

/**
 * Builds all high-detail Hong Kong urban infrastructure inspired by the 19 upscaled Drive photos:
 * - 6 Authentic Hong Kong School Campuses with colorful outdoor courts & curved halls
 * - Upgraded Sports Grounds (Sham Shui Po 400m Track, Mong Kok Stadium, LCK Park, Hing Wah & CSW Playgrounds, Kowloon Park Pool)
 * - Lush Parks & Plazas (terracotta footpath networks, Chinese pavilions, ponds, LCSD playgrounds, TST promenade, Mei Foo plazas)
 * - Pedestrian Crossings & Road Details (central refuge islands, lane arrows, road speed stencils, chevron gores, bus stop boxes,
 *   expressway acoustic noise barriers, median highway lights, tree-pit grates, HK orange rubbish bins & street name plaques).
 */
export function buildDetailedInfrastructure(ctx: InfrastructureBuildContext): InfrastructureHandles {
  const {
    scene,
    isSoftwareGPU,
    collisionWorld,
    trees,
    poleMat,
    concretePierMat,
    tactileTex,
    getLandmarkFacadeMat,
    registerLandmarkFootprint,
  } = ctx;

  const floodlightMats: THREE.MeshStandardMaterial[] = [];
  const pathLampMats: THREE.MeshStandardMaterial[] = [];
  const highwayLampMats: THREE.MeshStandardMaterial[] = [];

  // Shared high-detail materials
  const chainLinkTex = createChainLinkFenceTexture();
  const chainLinkMat = new THREE.MeshStandardMaterial({
    map: chainLinkTex,
    transparent: true,
    alphaTest: 0.25,
    side: THREE.DoubleSide,
    roughness: 0.65,
    metalness: 0.35,
  });
  const fencePostMat = new THREE.MeshStandardMaterial({ color: 0x26543d, roughness: 0.5, metalness: 0.55 });
  const whiteMetalMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.32, metalness: 0.45 });
  const backboardMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28, metalness: 0.1 });
  const hoopOrangeMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.35, metalness: 0.4 });
  const netMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    roughness: 0.85,
  });
  const graniteMat = new THREE.MeshStandardMaterial({ color: 0xbdb9b0, roughness: 0.82, metalness: 0.05 });
  const terracottaPathTex = createTerracottaPathTextures();
  const terracottaPathMat = new THREE.MeshStandardMaterial({
    map: terracottaPathTex.map,
    normalMap: terracottaPathTex.normalMap,
    normalScale: new THREE.Vector2(0.5, 0.5),
    roughness: 0.86,
    metalness: 0.03,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const floodBulbMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: new THREE.Color(0xfff4d6),
    emissiveIntensity: 0.15,
    roughness: 0.15,
    metalness: 0.2,
  });
  floodlightMats.push(floodBulbMat);

  const pathLampBulbMat = new THREE.MeshStandardMaterial({
    color: 0xfff3d4,
    emissive: new THREE.Color(0xffc966),
    emissiveIntensity: 0.65,
    roughness: 0.2,
  });
  pathLampMats.push(pathLampBulbMat);

  const hwyLampBulbMat = new THREE.MeshStandardMaterial({
    color: 0xfff4dc,
    emissive: new THREE.Color(0xffd27a),
    emissiveIntensity: 0.9,
    roughness: 0.18,
  });
  highwayLampMats.push(hwyLampBulbMat);

  // Shared court textures
  const courtBlueRedMat = new THREE.MeshStandardMaterial({
    map: createBasketballCourtTexture('blue_red'),
    roughness: 0.82,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const courtGreenRedMat = new THREE.MeshStandardMaterial({
    map: createBasketballCourtTexture('green_red'),
    roughness: 0.82,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const courtRedDarkMat = new THREE.MeshStandardMaterial({
    map: createBasketballCourtTexture('red_dark'),
    roughness: 0.82,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const hardFootballBrightMat = new THREE.MeshStandardMaterial({
    map: createHardCourtFootballTexture(false),
    roughness: 0.84,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const hardFootballDarkMat = new THREE.MeshStandardMaterial({
    map: createHardCourtFootballTexture(true),
    roughness: 0.84,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const playgroundMatTex = createPlaygroundMatTexture();
  const playgroundMatMat = new THREE.MeshStandardMaterial({
    map: playgroundMatTex,
    roughness: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  // Reusable small 3D sports builders
  const buildFootballGoal = (goalW = 7.3, goalH = 2.44, depth = 2.1): THREE.Group => {
    const g = new THREE.Group();
    const hw = goalW * 0.5;
    for (const sx of [-hw, hw]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, goalH, 8), whiteMetalMat);
      post.position.set(sx, goalH * 0.5, 0);
      g.add(post);
      const backStay = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, Math.hypot(goalH, depth), 6), whiteMetalMat);
      backStay.position.set(sx, goalH * 0.5, -depth * 0.5);
      backStay.rotation.x = Math.atan2(depth, goalH);
      g.add(backStay);
    }
    const crossbar = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, goalW + 0.12, 8), whiteMetalMat);
    crossbar.rotation.z = Math.PI / 2;
    crossbar.position.set(0, goalH, 0);
    g.add(crossbar);
    // Semi-transparent rear & side goal nets
    const rearNet = new THREE.Mesh(new THREE.PlaneGeometry(goalW, goalH), netMat);
    rearNet.position.set(0, goalH * 0.5, -depth * 0.55);
    rearNet.rotation.x = 0.25;
    g.add(rearNet);
    const topNet = new THREE.Mesh(new THREE.PlaneGeometry(goalW, depth * 0.65), netMat);
    topNet.rotation.x = -Math.PI / 2;
    topNet.position.set(0, goalH - 0.02, -depth * 0.32);
    g.add(topNet);
    return g;
  };

  const buildBasketballHoop = (): THREE.Group => {
    const g = new THREE.Group();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.10, 3.6, 8), poleMat);
    pole.position.set(0, 1.8, -0.85);
    g.add(pole);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.9), poleMat);
    arm.position.set(0, 3.32, -0.45);
    g.add(arm);
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.08, 0.07), backboardMat);
    board.position.set(0, 3.42, 0);
    g.add(board);
    const sq = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.45, 0.085), hoopOrangeMat);
    sq.position.set(0, 3.22, 0.01);
    g.add(sq);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.025, 6, 14), hoopOrangeMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(0, 3.05, 0.28);
    g.add(rim);
    const net = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.13, 0.42, 10, 1, true), netMat);
    net.position.set(0, 2.84, 0.28);
    g.add(net);
    return g;
  };

  const buildFloodlightTower = (height: number, lampCount = 8): THREE.Group => {
    const g = new THREE.Group();
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.48, height, 8), poleMat);
    mast.position.y = height * 0.5;
    g.add(mast);
    const headFrame = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.2, 0.38), poleMat);
    headFrame.position.set(0, height + 0.6, 0.2);
    headFrame.rotation.x = 0.28;
    g.add(headFrame);
    const bulbPanel = new THREE.Mesh(new THREE.BoxGeometry(4.0, 1.8, 0.16), floodBulbMat);
    bulbPanel.position.set(0, height + 0.54, 0.44);
    bulbPanel.rotation.x = 0.28;
    g.add(bulbPanel);
    if (lampCount > 6) {
      const catwalk = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.14, 0.9), poleMat);
      catwalk.position.set(0, height - 0.55, 0.2);
      g.add(catwalk);
    }
    return g;
  };

  const buildChainLinkPerimeter = (
    parent: THREE.Group,
    w: number,
    d: number,
    h: number,
    yBase = 0.04,
    openFrontGap = false,
  ) => {
    const hw = w * 0.5;
    const hd = d * 0.5;
    const addSide = (len: number, x: number, z: number, ry: number) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(len, h), chainLinkMat);
      mesh.position.set(x, yBase + h * 0.5, z);
      mesh.rotation.y = ry;
      parent.add(mesh);
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, 0.06), fencePostMat);
      railTop.position.set(x, yBase + h, z);
      railTop.rotation.y = ry;
      parent.add(railTop);
    };
    addSide(w, 0, -hd, 0);
    if (!openFrontGap) {
      addSide(w, 0, hd, 0);
    } else {
      const sideSeg = (w - 5.0) * 0.5;
      addSide(sideSeg, -hw + sideSeg * 0.5, hd, 0);
      addSide(sideSeg, hw - sideSeg * 0.5, hd, 0);
    }
    addSide(d, -hw, 0, Math.PI / 2);
    addSide(d, hw, 0, Math.PI / 2);
    for (const [px, pz] of [[-hw, -hd], [hw, -hd], [-hw, hd], [hw, hd]]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, h + 0.1, 6), fencePostMat);
      p.position.set(px, yBase + h * 0.5, pz);
      parent.add(p);
    }
  };

  // =========================================================================
  // 1. AUTHENTIC HONG KONG SCHOOL CAMPUSES (IMG_4846, IMG_4848, 204311, 204319, 204334)
  // =========================================================================
  {
    const schoolWallMat = getLandmarkFacadeMat('school', 3, 2);
    const schoolWallShortMat = getLandmarkFacadeMat('school', 2, 2);
    const schoolRoofMat = new THREE.MeshStandardMaterial({ color: 0xcbd2d8, roughness: 0.84 });
    const concreteCourtyardMat = new THREE.MeshStandardMaterial({
      color: 0xd0cec8,
      roughness: 0.86,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const wallPicketMat = new THREE.MeshStandardMaterial({ color: 0xe5e7e3, roughness: 0.78 });

    const buildSchoolCampus = (sc: SchoolCampusDef) => {
      const [sx, sz] = ll(sc.lat, sc.lon);
      // Verify road clearance; shrink footprint slightly if tight so ZERO school walls touch roads!
      let scale = 1.0;
      for (let attempt = 0; attempt < 4; attempt++) {
        const clr = obbClearanceFromRoads(sx, sz, sc.width * scale, sc.depth * scale, sc.yaw, true);
        if (clr.minClear >= 1.8 && clr.minElevatedClear >= 3.2) break;
        scale *= 0.84;
      }
      const finalClr = obbClearanceFromRoads(sx, sz, sc.width * scale, sc.depth * scale, sc.yaw, true);
      if (finalClr.minClear < 0.8 || finalClr.minElevatedClear < 2.2) return;

      const W = sc.width * scale;
      const D = sc.depth * scale;
      const H = sc.height;

      const grp = new THREE.Group();
      grp.position.set(sx, 0, sz);
      grp.rotation.y = sc.yaw;

      const accentMat = new THREE.MeshStandardMaterial({ color: sc.accentHex, roughness: 0.45, metalness: 0.12 });

      // Campus paved courtyard plinth
      const apron = new THREE.Mesh(new THREE.PlaneGeometry(W, D), concreteCourtyardMat);
      apron.rotation.x = -Math.PI / 2;
      apron.position.y = 0.025;
      apron.receiveShadow = true;
      grp.add(apron);

      // Main 6-7 storey horizontal classroom block along rear (-Z)
      const mainD = D * 0.28;
      const mainW = W * 0.90;
      const mainZ = -D * 0.5 + mainD * 0.5 + 1.5;
      const mainBlock = new THREE.Mesh(new THREE.BoxGeometry(mainW, H, mainD), schoolWallMat);
      mainBlock.position.set(0, H * 0.5, mainZ);
      mainBlock.castShadow = !isSoftwareGPU;
      mainBlock.receiveShadow = true;
      grp.add(mainBlock);

      // Signature HK school turquoise/colored roof parapet trim & rooftop stair-core / water tank
      const trim = new THREE.Mesh(new THREE.BoxGeometry(mainW + 0.5, 1.1, mainD + 0.5), accentMat);
      trim.position.set(0, H + 0.55, mainZ);
      grp.add(trim);
      const stairCore = new THREE.Mesh(new THREE.BoxGeometry(mainW * 0.24, 3.2, mainD * 0.65), schoolRoofMat);
      stairCore.position.set(-mainW * 0.22, H + 1.6, mainZ);
      grp.add(stairCore);

      // East Classroom Wing (forming classic HK U-shaped / L-shaped courtyard campus!)
      const wingW = W * 0.24;
      const wingD = D * 0.58;
      const wingX = W * 0.5 - wingW * 0.5 - 1.5;
      const wingZ = mainZ + mainD * 0.5 + wingD * 0.5 - 0.5;
      const wingH = H * 0.86;
      const eastWing = new THREE.Mesh(new THREE.BoxGeometry(wingW, wingH, wingD), schoolWallShortMat);
      eastWing.position.set(wingX, wingH * 0.5, wingZ);
      eastWing.castShadow = !isSoftwareGPU;
      eastWing.receiveShadow = true;
      grp.add(eastWing);
      const wingTrim = new THREE.Mesh(new THREE.BoxGeometry(wingW + 0.4, 0.95, wingD + 0.4), accentMat);
      wingTrim.position.set(wingX, wingH + 0.45, wingZ);
      grp.add(wingTrim);

      // West School Assembly Hall / Gymnasium Wing (curved barrel-vault roof like SKH Kei Fook in 204319!)
      const hallW = W * 0.25;
      const hallD = D * 0.46;
      const hallX = -W * 0.5 + hallW * 0.5 + 1.5;
      const hallZ = mainZ + mainD * 0.5 + hallD * 0.5 - 0.5;
      const hallH = 11.5;
      const hallBody = new THREE.Mesh(new THREE.BoxGeometry(hallW, hallH, hallD), wallPicketMat);
      hallBody.position.set(hallX, hallH * 0.5, hallZ);
      hallBody.castShadow = !isSoftwareGPU;
      hallBody.receiveShadow = true;
      grp.add(hallBody);

      if (sc.hasCurvedHall) {
        // Curved corrugated steel barrel-vault hall roof (SKH Kei Fook Primary School!)
        const vault = new THREE.Mesh(
          new THREE.CylinderGeometry(hallW * 0.52, hallW * 0.52, hallD + 0.6, 12, 1, false, 0, Math.PI),
          accentMat,
        );
        vault.rotation.z = Math.PI / 2;
        vault.rotation.y = Math.PI / 2;
        vault.scale.set(1, 0.42, 1);
        vault.position.set(hallX, hallH, hallZ);
        grp.add(vault);
      } else {
        const hallCap = new THREE.Mesh(new THREE.BoxGeometry(hallW + 0.4, 0.85, hallD + 0.4), accentMat);
        hallCap.position.set(hallX, hallH + 0.4, hallZ);
        grp.add(hallCap);
      }

      // Optional iconic HK rooftop fenced green sports court (seen in Screenshot 204319!)
      if (sc.hasRooftopCourt) {
        const rcW = Math.min(mainW * 0.52, 22);
        const rcD = Math.min(mainD * 0.82, 11.5);
        const rCourt = new THREE.Mesh(new THREE.PlaneGeometry(rcW, rcD), courtGreenRedMat);
        rCourt.rotation.x = -Math.PI / 2;
        rCourt.position.set(mainW * 0.16, H + 1.14, mainZ);
        grp.add(rCourt);
      }

      // Signature Vibrant Hong Kong Outdoor School Basketball/Volleyball Courtyard!
      const courtW = Math.min(W * 0.42, 25);
      const courtD = Math.min(D * 0.46, 15.5);
      const courtX = -W * 0.02;
      const courtZ = D * 0.12;
      const courtMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(courtW, courtD),
        sc.courtTheme === 'blue_red' ? courtBlueRedMat : courtGreenRedMat,
      );
      courtMesh.rotation.x = -Math.PI / 2;
      courtMesh.position.set(courtX, 0.042, courtZ);
      courtMesh.receiveShadow = true;
      grp.add(courtMesh);

      // Twin 3D basketball hoops at opposite baselines of the school courtyard
      const hoopL = buildBasketballHoop();
      hoopL.position.set(courtX - courtW * 0.42, 0.04, courtZ);
      hoopL.rotation.y = Math.PI / 2;
      grp.add(hoopL);

      const hoopR = buildBasketballHoop();
      hoopR.position.set(courtX + courtW * 0.42, 0.04, courtZ);
      hoopR.rotation.y = -Math.PI / 2;
      grp.add(hoopR);

      // Perimeter low concrete plinth + green steel campus fence with open front gate
      const wallH = 1.15;
      const hw = W * 0.5;
      const hd = D * 0.5;
      const gateW = 7.2;
      const sideSeg = (W - gateW) * 0.5;
      for (const sxW of [-hw + sideSeg * 0.5, hw - sideSeg * 0.5]) {
        const fw = new THREE.Mesh(new THREE.BoxGeometry(sideSeg, wallH, 0.32), wallPicketMat);
        fw.position.set(sxW, wallH * 0.5, hd);
        grp.add(fw);
      }
      for (const sxS of [-hw, hw]) {
        const sw = new THREE.Mesh(new THREE.BoxGeometry(0.32, wallH, D), wallPicketMat);
        sw.position.set(sxS, wallH * 0.5, 0);
        grp.add(sw);
      }
      const backW = new THREE.Mesh(new THREE.BoxGeometry(W, wallH, 0.32), wallPicketMat);
      backW.position.set(0, wallH * 0.5, -hd);
      grp.add(backW);

      // School entrance gate piers + bilingual signboard + twin flagpoles
      for (const gx of [-gateW * 0.5, gateW * 0.5]) {
        const pier = new THREE.Mesh(new THREE.BoxGeometry(0.7, 2.8, 0.7), wallPicketMat);
        pier.position.set(gx, 1.4, hd);
        grp.add(pier);
      }
      const signTex = createSchoolSignTexture(sc.nameZh, sc.nameEn, sc.accentHex);
      const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.38 });
      const signBoard = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.45, 0.18), signMat);
      signBoard.position.set(0, 3.25, hd);
      grp.add(signBoard);

      // Twin stainless-steel school flagpoles flanking the entrance courtyard
      const flagRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.7, side: THREE.DoubleSide });
      const flagBlueMat = new THREE.MeshStandardMaterial({ color: sc.accentHex, roughness: 0.7, side: THREE.DoubleSide });
      for (let fi = 0; fi < 2; fi++) {
        const fx = -gateW * 0.65 - 2.2 + fi * 1.6;
        const fPole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.06, 7.6, 6), whiteMetalMat);
        fPole.position.set(fx, 3.8, hd - 2.2);
        grp.add(fPole);
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.85), fi === 0 ? flagRedMat : flagBlueMat);
        flag.position.set(fx + 0.66, 7.1, hd - 2.2);
        grp.add(flag);
      }

      scene.add(grp);
      registerLandmarkFootprint(sx, sz, W * 0.92, D * 0.92, H, sc.yaw, 'school');
    };

    for (const sc of KOWLOON_SCHOOLS) {
      buildSchoolCampus(sc);
    }
  }

  // =========================================================================
  // 2. ULTRA-DETAILED SPORTS GROUNDS, STADIUMS, LCSD PLAYGROUNDS & SWIMMING POOL
  // =========================================================================
  {
    const concreteStandMat = new THREE.MeshStandardMaterial({ color: 0xcfd4dc, roughness: 0.78 });
    const standRoofMat = new THREE.MeshStandardMaterial({ color: 0xe8edf3, roughness: 0.42, metalness: 0.28 });
    const standSeatCols = [0xc93b3b, 0x2a6fb8, 0xe0a624, 0x2c8a56];

    const buildCoveredGrandstand = (len: number, depth: number, height: number, roofCurve = false): THREE.Group => {
      const g = new THREE.Group();
      // Rear concrete concourse wall
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(len, height, 2.2), concreteStandMat);
      backWall.position.set(0, height * 0.5, -depth * 0.5 + 1.1);
      backWall.castShadow = !isSoftwareGPU;
      backWall.receiveShadow = true;
      g.add(backWall);

      // 6 stepped concrete seating tiers with colorful HK LCSD seat rows
      const tiers = 6;
      for (let t = 0; t < tiers; t++) {
        const frac = t / (tiers - 1);
        const ty = 1.1 + frac * (height * 0.56);
        const tz = depth * 0.42 - frac * (depth * 0.74);
        const step = new THREE.Mesh(new THREE.BoxGeometry(len - 1.2, 1.15, depth * 0.16), concreteStandMat);
        step.position.set(0, ty, tz);
        step.receiveShadow = true;
        g.add(step);
        const seatStrip = new THREE.Mesh(
          new THREE.BoxGeometry(len - 3.6, 0.34, depth * 0.11),
          new THREE.MeshStandardMaterial({ color: standSeatCols[t % standSeatCols.length], roughness: 0.6 }),
        );
        seatStrip.position.set(0, ty + 0.62, tz + 0.1);
        g.add(seatStrip);
      }

      // Cantilevered corrugated roof canopy + angled steel support ribs
      const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 2.4, 0.48, depth + 3.4), standRoofMat);
      roof.position.set(0, height + 1.35, 0.8);
      roof.rotation.x = roofCurve ? 0.08 : -0.11;
      roof.castShadow = !isSoftwareGPU;
      g.add(roof);

      const trussCount = Math.max(5, Math.round(len / 11));
      for (let ti = 0; ti < trussCount; ti++) {
        const tx = -len * 0.48 + (ti / (trussCount - 1)) * len * 0.96;
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.65, depth + 2.6), poleMat);
        rib.position.set(tx, height + 0.95, 0.6);
        rib.rotation.x = roofCurve ? 0.08 : -0.11;
        g.add(rib);
      }

      // Elevated glazed commentary / press box at center rear
      const press = new THREE.Mesh(
        new THREE.BoxGeometry(12, 2.8, 3.4),
        new THREE.MeshStandardMaterial({ color: 0x26384a, roughness: 0.25, metalness: 0.6 }),
      );
      press.position.set(0, height - 1.6, -depth * 0.25);
      g.add(press);
      return g;
    };

    // 2A. Sham Shui Po Sports Ground (深水埗運動場 — Screenshot 204334!)
    {
      const [sx, sz] = ll(22.3367, 114.1524);
      const g = new THREE.Group();
      g.position.set(sx, 0, sz);
      g.rotation.y = 0.62;

      // Full 1024x512 400m 8-lane tartan athletics track + mowed-stripe FIFA football pitch
      const trackTex = createAthleticsTrackAndPitchTexture();
      const trackMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(158, 86),
        new THREE.MeshStandardMaterial({
          map: trackTex,
          roughness: 0.88,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      trackMesh.rotation.x = -Math.PI / 2;
      trackMesh.position.y = 0.036;
      trackMesh.receiveShadow = true;
      g.add(trackMesh);

      // Twin FIFA football goals + 4 yellow corner flags + team dugouts
      const goalW = buildFootballGoal(7.3, 2.44, 2.2);
      goalW.position.set(-34.2, 0.04, 0);
      goalW.rotation.y = Math.PI / 2;
      g.add(goalW);
      const goalE = buildFootballGoal(7.3, 2.44, 2.2);
      goalE.position.set(34.2, 0.04, 0);
      goalE.rotation.y = -Math.PI / 2;
      g.add(goalE);

      const flagMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, side: THREE.DoubleSide });
      for (const [fx, fz] of [[-34, -22], [34, -22], [-34, 22], [34, 22]]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 5), whiteMetalMat);
        pole.position.set(fx, 0.78, fz);
        g.add(pole);
        const fl = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.28), flagMat);
        fl.position.set(fx + 0.21, 1.38, fz);
        g.add(fl);
      }

      // Twin player dugouts along south touchline
      const dugoutMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.55, roughness: 0.2 });
      for (const dx of [-12, 12]) {
        const dg = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.1, 1.8), dugoutMat);
        dg.position.set(dx, 1.08, 25.5);
        g.add(dg);
      }

      // Iconic Sham Shui Po Sports Ground Covered Spectator Grandstand (NW touchline)
      const stand = buildCoveredGrandstand(86, 14.5, 11.5, false);
      stand.position.set(0, 0, -49.5);
      g.add(stand);

      // 4 Tall Stadium Floodlight Towers
      for (const [tx, tz, ry] of [
        [-58, -44, 0.5],
        [58, -44, -0.5],
        [-58, 44, Math.PI - 0.5],
        [58, 44, -Math.PI + 0.5],
      ]) {
        const tower = buildFloodlightTower(26, 10);
        tower.position.set(tx, 0, tz);
        tower.rotation.y = ry;
        g.add(tower);
      }

      // Electronic stadium scoreboard on East curve
      const sbPole = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 7.5, 8), poleMat);
      sbPole.position.set(78, 3.75, 0);
      g.add(sbPole);
      const sbBox = new THREE.Mesh(
        new THREE.BoxGeometry(0.6, 3.8, 9.2),
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35 }),
      );
      sbBox.position.set(78, 8.2, 0);
      g.add(sbBox);

      buildChainLinkPerimeter(g, 162, 92, 2.6, 0.04, true);

      scene.add(g);
      const standWx = sx - Math.sin(0.62) * 49.5;
      const standWz = sz - Math.cos(0.62) * 49.5;
      if (obbClearanceFromRoads(standWx, standWz, 86, 15, 0.62, true).minClear >= 1.5) {
        registerLandmarkFootprint(standWx, standWz, 86, 15, 13, 0.62, 'highrise');
      }
    }

    // 2B. Mong Kok Stadium (旺角大球場 — Mowed FIFA Pitch + Twin Arched Grandstands + 4 Floodlight Pylons)
    {
      const [sx, sz] = ll(22.3261, 114.1726);
      const g = new THREE.Group();
      g.position.set(sx, 0, sz);

      const mkPitch = new THREE.Mesh(
        new THREE.PlaneGeometry(110, 72),
        new THREE.MeshStandardMaterial({
          map: createStadiumPitchTexture(),
          roughness: 0.88,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        }),
      );
      mkPitch.rotation.x = -Math.PI / 2;
      mkPitch.position.y = 0.038;
      mkPitch.receiveShadow = true;
      g.add(mkPitch);

      const gL = buildFootballGoal(7.3, 2.44, 2.2);
      gL.position.set(-49.5, 0.04, 0);
      gL.rotation.y = Math.PI / 2;
      g.add(gL);
      const gR = buildFootballGoal(7.3, 2.44, 2.2);
      gR.position.set(49.5, 0.04, 0);
      gR.rotation.y = -Math.PI / 2;
      g.add(gR);

      const northStand = buildCoveredGrandstand(108, 15, 14, true);
      northStand.position.set(0, 0, -43);
      g.add(northStand);
      const southStand = buildCoveredGrandstand(108, 15, 14, true);
      southStand.position.set(0, 0, 43);
      southStand.rotation.y = Math.PI;
      g.add(southStand);

      // Iconic Mong Kok Stadium Scalloped White Tension-Fabric Sail Canopy Modules (PE Photo 07!)
      const sailMat = new THREE.MeshPhysicalMaterial({
        color: 0xf8fafc,
        roughness: 0.36,
        metalness: 0.08,
        clearcoat: 0.25,
        side: THREE.DoubleSide,
      });
      const sailCount = 8;
      const sailSpan = 104 / sailCount;
      for (const side of [-1, 1]) {
        for (let si = 0; si < sailCount; si++) {
          const sxPos = -52 + (si + 0.5) * sailSpan;
          const sail = new THREE.Mesh(new THREE.ConeGeometry(sailSpan * 0.62, 5.2, 4), sailMat);
          sail.scale.set(1.0, 1.0, 1.55);
          sail.rotation.y = Math.PI * 0.25;
          sail.position.set(sxPos, 17.6, side * 41.5);
          g.add(sail);
          const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 17.5, 6), whiteMetalMat);
          strut.position.set(sxPos, 8.75, side * 48.2);
          g.add(strut);
        }
      }
      // Open curved concrete end terrace stands + LED scoreboard on west end
      for (const ex of [-60, 60]) {
        const endStand = new THREE.Mesh(new THREE.BoxGeometry(10, 7.2, 54), graniteMat);
        endStand.position.set(ex, 3.6, 0);
        g.add(endStand);
      }
      const mkScore = new THREE.Mesh(
        new THREE.BoxGeometry(1.2, 5.2, 11.5),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: new THREE.Color(0x1e3a5f), emissiveIntensity: 0.45, roughness: 0.3 }),
      );
      mkScore.position.set(-64.5, 11.2, 0);
      g.add(mkScore);

      for (const [tx, tz, ry] of [
        [-58, -36, 0.7],
        [58, -36, -0.7],
        [-58, 36, Math.PI - 0.7],
        [58, 36, -Math.PI + 0.7],
      ]) {
        const tower = buildFloodlightTower(32, 12);
        tower.position.set(tx, 0, tz);
        tower.rotation.y = ry;
        g.add(tower);
      }

      scene.add(g);
      registerLandmarkFootprint(sx, sz - 43, 108, 15, 19, 0, 'highrise');
      registerLandmarkFootprint(sx, sz + 43, 108, 15, 16, 0, 'highrise');
    }

    // 2C. Lai Chi Kok Park Sports Ground (荔枝角公園運動場 — Screenshot 204530 top-right!)
    {
      const [lpX, lpZ] = ll(22.3412, 114.1381);
      const g = new THREE.Group();
      g.position.set(lpX, 0, lpZ);
      g.rotation.y = -0.15;

      const pitch = new THREE.Mesh(new THREE.PlaneGeometry(98, 62), hardFootballBrightMat);
      pitch.rotation.x = -Math.PI / 2;
      pitch.position.y = 0.04;
      pitch.receiveShadow = true;
      g.add(pitch);

      const gL = buildFootballGoal(6.8, 2.3, 1.9);
      gL.position.set(-42.5, 0.04, 0);
      gL.rotation.y = Math.PI / 2;
      g.add(gL);
      const gR = buildFootballGoal(6.8, 2.3, 1.9);
      gR.position.set(42.5, 0.04, 0);
      gR.rotation.y = -Math.PI / 2;
      g.add(gR);

      // Covered spectator bleacher along north edge + tall ball-stop fence + 4 floodlights
      const bleacher = buildCoveredGrandstand(52, 8.5, 6.2, false);
      bleacher.position.set(0, 0, -35.5);
      g.add(bleacher);
      buildChainLinkPerimeter(g, 100, 64, 4.2, 0.04, true);

      for (const [fx, fz, ry] of [
        [-48, -32, 0.6],
        [48, -32, -0.6],
        [-48, 32, Math.PI - 0.6],
        [48, 32, -Math.PI + 0.6],
      ]) {
        const fl = buildFloodlightTower(18, 6);
        fl.position.set(fx, 0, fz);
        fl.rotation.y = ry;
        g.add(fl);
      }
      scene.add(g);
    }

    // 2D. Hing Wah Street Playground (興華街遊樂場 — Screenshots 204319 & 204334!)
    {
      const [hx, hz] = ll(22.3372, 114.1551);
      const g = new THREE.Group();
      g.position.set(hx, 0, hz);
      g.rotation.y = 0.72;

      // Iconic dark-green hard-surface 7-a-side football pitch with terracotta perimeter
      const fb = new THREE.Mesh(new THREE.PlaneGeometry(34, 26), hardFootballDarkMat);
      fb.rotation.x = -Math.PI / 2;
      fb.position.set(-10, 0.038, 0);
      fb.receiveShadow = true;
      g.add(fb);
      for (const [gx, ry] of [[-24.2, Math.PI / 2], [4.2, -Math.PI / 2]]) {
        const gl = buildFootballGoal(4.8, 2.0, 1.4);
        gl.position.set(gx, 0.04, 0);
        gl.rotation.y = ry;
        g.add(gl);
      }

      // Adjacent red-surface outdoor basketball court (exact from 204319 & 204334!)
      const bball = new THREE.Mesh(new THREE.PlaneGeometry(18, 13.5), courtRedDarkMat);
      bball.rotation.x = -Math.PI / 2;
      bball.position.set(18, 0.038, 0);
      bball.receiveShadow = true;
      g.add(bball);
      for (const [bx, ry] of [[10.8, Math.PI / 2], [25.2, -Math.PI / 2]]) {
        const hp = buildBasketballHoop();
        hp.position.set(bx, 0.04, 0);
        hp.rotation.y = ry;
        g.add(hp);
      }

      buildChainLinkPerimeter(g, 56, 30, 4.0, 0.04, true);
      for (const [fx, fz, ry] of [[-27, -14, 0.4], [27, -14, -0.4], [-27, 14, 2.7], [27, 14, -2.7]]) {
        const fl = buildFloodlightTower(14, 4);
        fl.position.set(fx, 0, fz);
        fl.rotation.y = ry;
        g.add(fl);
      }
      scene.add(g);
    }

    // 2E. Cheung Sha Wan Playground (長沙灣遊樂場 — Screenshot 204319!)
    {
      const [cx, cz] = ll(22.3345, 114.1557);
      const g = new THREE.Group();
      g.position.set(cx, 0, cz);
      g.rotation.y = 0.72;

      // Twin green/red hard-surface mini-football & basketball courts
      const pitch = new THREE.Mesh(new THREE.PlaneGeometry(34, 24), hardFootballBrightMat);
      pitch.rotation.x = -Math.PI / 2;
      pitch.position.set(-10, 0.038, 0);
      pitch.receiveShadow = true;
      g.add(pitch);
      for (const [gx, ry] of [[-24, Math.PI / 2], [4, -Math.PI / 2]]) {
        const gl = buildFootballGoal(4.6, 1.9, 1.4);
        gl.position.set(gx, 0.04, 0);
        gl.rotation.y = ry;
        g.add(gl);
      }

      const bball = new THREE.Mesh(new THREE.PlaneGeometry(18, 13.5), courtGreenRedMat);
      bball.rotation.x = -Math.PI / 2;
      bball.position.set(18, 0.038, 0);
      bball.receiveShadow = true;
      g.add(bball);
      for (const [bx, ry] of [[10.8, Math.PI / 2], [25.2, -Math.PI / 2]]) {
        const hp = buildBasketballHoop();
        hp.position.set(bx, 0.04, 0);
        hp.rotation.y = ry;
        g.add(hp);
      }

      buildChainLinkPerimeter(g, 56, 28, 3.6, 0.04, true);
      scene.add(g);
    }

    // 2F. Kowloon Park Outdoor 50m Swimming Pool & Tennis Court (IMG_4847 & real Kowloon Park!)
    {
      const [kx, kz] = ll(22.3010, 114.1708);
      const g = new THREE.Group();
      g.position.set(kx, 0, kz);
      g.rotation.y = 0.06;

      // Pale travertine pool deck apron
      const deck = new THREE.Mesh(
        new THREE.BoxGeometry(58, 0.24, 34),
        new THREE.MeshStandardMaterial({ color: 0xdedad0, roughness: 0.78 }),
      );
      deck.position.set(0, 0.12, -10);
      deck.receiveShadow = true;
      g.add(deck);

      // Sparkling 50m lap pool surface with lane lines
      const poolMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(48, 22),
        new THREE.MeshStandardMaterial({
          map: createSwimmingPoolTexture(),
          roughness: 0.12,
          metalness: 0.18,
          envMapIntensity: 1.8,
        }),
      );
      poolMesh.rotation.x = -Math.PI / 2;
      poolMesh.position.set(0, 0.26, -10);
      g.add(poolMesh);

      // 8 Starting blocks along West pool end
      for (let l = 0; l < 8; l++) {
        const blk = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.55, 0.65), whiteMetalMat);
        blk.position.set(-24.8, 0.52, -19.6 + l * 2.75);
        g.add(blk);
      }

      // Adjacent Kowloon Park hard-surface green/blue multi-court south of the pool
      const kpCourt = new THREE.Mesh(new THREE.PlaneGeometry(30, 18), courtBlueRedMat);
      kpCourt.rotation.x = -Math.PI / 2;
      kpCourt.position.set(0, 0.04, 18);
      kpCourt.receiveShadow = true;
      g.add(kpCourt);
      for (const [bx, ry] of [[-12.5, Math.PI / 2], [12.5, -Math.PI / 2]]) {
        const hp = buildBasketballHoop();
        hp.position.set(bx, 0.04, 18);
        hp.rotation.y = ry;
        g.add(hp);
      }
      scene.add(g);
    }
  }

  // =========================================================================
  // 3. LUSH HONG KONG PARKS, MEANDERING TERRACOTTA FOOTPATHS, PAVILIONS,
  //    ORNAMENTAL PONDS, LCSD PLAYGROUNDS & TST / MEI FOO WATERFRONT PLAZAS
  // =========================================================================
  {
    const pathBuf = makeBuf();
    const benchPositions: { x: number; z: number; yaw: number }[] = [];
    const pathLampPositions: { x: number; z: number }[] = [];

    // Generate authentic meandering Hong Kong terracotta footpath loops & cross-paths in every park
    for (const zone of PARK_ZONES) {
      if (zone.kind === 'stadium' || zone.id === 'hing_wah_playground' || zone.id === 'csw_playground') continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [px, pz] of zone.poly) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      const cx = (minX + maxX) * 0.5;
      const cz = (minZ + maxZ) * 0.5;
      const rx = (maxX - minX) * 0.34;
      const rz = (maxZ - minZ) * 0.34;
      if (rx < 18 || rz < 18) continue;

      // Meandering organic perimeter loop path
      const loopPts: [number, number][] = [];
      const segs = 24;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const wob = 1.0 + 0.12 * Math.sin(a * 3 + cx * 0.01) + 0.07 * Math.cos(a * 5);
        const px = cx + Math.cos(a) * rx * wob;
        const pz = cz + Math.sin(a) * rz * wob;
        loopPts.push([px, pz]);

        if (i < segs && i % 3 === 0 && !isPointOnGroundCarriageway(px, pz, 2.5, false)) {
          const outX = px + Math.cos(a) * 2.4;
          const outZ = pz + Math.sin(a) * 2.4;
          if (!isPointOnGroundCarriageway(outX, outZ, 2.0, false)) {
            benchPositions.push({ x: outX, z: outZ, yaw: Math.atan2(-Math.cos(a), -Math.sin(a)) });
          }
        }
        if (i < segs && i % 2 === 0 && !isPointOnGroundCarriageway(px, pz, 2.2, false)) {
          pathLampPositions.push({ x: px + Math.cos(a) * 1.9, z: pz + Math.sin(a) * 1.9 });
        }
      }
      appendPathRibbon(pathBuf, loopPts, 3.0, 0.030, 3.6);

      // Diagonal meandering central walkway linking opposite park corners
      const diagPts: [number, number][] = [];
      for (let s = 0; s <= 10; s++) {
        const t = s / 10;
        const wx = minX + (maxX - minX) * (0.14 + t * 0.72) + Math.sin(t * Math.PI * 2) * rx * 0.16;
        const wz = minZ + (maxZ - minZ) * (0.14 + t * 0.72) + Math.cos(t * Math.PI * 2) * rz * 0.12;
        diagPts.push([wx, wz]);
      }
      appendPathRibbon(pathBuf, diagPts, 2.4, 0.032, 3.4);
    }

    // TST Waterfront Promenade Granite Walkway & Stainless Steel Harbour Railing (IMG_4842 & IMG_4843!)
    {
      const promPts: [number, number][] = KOWLOON_LAND_POLY.slice(0, 8);
      appendPathRibbon(pathBuf, promPts, 7.5, 0.036, 4.5);

      const railBuf: THREE.BufferGeometry[] = [];
      const railMat = new THREE.MeshStandardMaterial({ color: 0xcbd2da, metalness: 0.88, roughness: 0.22 });
      for (let i = 0; i < promPts.length - 1; i++) {
        const [ax, az] = promPts[i];
        const [bx, bz] = promPts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 4) continue;
        const yaw = Math.atan2(-(bz - az), bx - ax);
        const mx = (ax + bx) * 0.5;
        const mz = (az + bz) * 0.5;
        const bar = new THREE.BoxGeometry(len, 0.07, 0.07).toNonIndexed();
        bar.rotateY(yaw);
        bar.translate(mx, 1.05, mz);
        railBuf.push(bar);
        const midBar = new THREE.BoxGeometry(len, 0.04, 0.04).toNonIndexed();
        midBar.rotateY(yaw);
        midBar.translate(mx, 0.56, mz);
        railBuf.push(midBar);
      }
      if (railBuf.length > 0) {
        const rMesh = new THREE.Mesh(mergeGeometries(railBuf, false), railMat);
        scene.add(rMesh);
      }
    }

    if (pathBuf.pos.length > 0) {
      const pMesh = new THREE.Mesh(toGeo(pathBuf), terracottaPathMat);
      pMesh.receiveShadow = true;
      scene.add(pMesh);
    }

    // Traditional Chinese Hong Kong Park Pavilions (涼亭 — Lai Chi Kok Park Lingnan Garden, Kowloon Park, Nam Cheong Park, King's Park, SSP Park!)
    const pavilionRedMat = new THREE.MeshStandardMaterial({ color: 0x9e2a24, roughness: 0.52 });
    const pavilionGreenRoofMat = new THREE.MeshStandardMaterial({ color: 0x266b46, roughness: 0.45, metalness: 0.15 });
    const pavilionGoldMat = new THREE.MeshStandardMaterial({ color: 0xe6b438, roughness: 0.3, metalness: 0.75 });
    const buildChinesePavilion = (lat: number, lon: number, scale = 1.0) => {
      const [px, pz] = ll(lat, lon);
      if (isPointOnGroundCarriageway(px, pz, 6.5 * scale, false)) return;
      const g = new THREE.Group();
      g.position.set(px, 0, pz);
      g.scale.setScalar(scale);

      // Two-step octagonal granite stone plinth
      const base1 = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 5.1, 0.36, 8), graniteMat);
      base1.position.y = 0.18;
      base1.receiveShadow = true;
      g.add(base1);
      const base2 = new THREE.Mesh(new THREE.CylinderGeometry(4.1, 4.3, 0.28, 8), graniteMat);
      base2.position.y = 0.50;
      g.add(base2);

      // 6 Crimson lacquered timber columns
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 3.6, 8), pavilionRedMat);
        col.position.set(Math.cos(a) * 3.3, 2.4, Math.sin(a) * 3.3);
        col.castShadow = !isSoftwareGPU;
        g.add(col);
      }
      // Double-tiered traditional upturned hexagonal glazed tile eaves roof + golden finial
      const roof1 = new THREE.Mesh(new THREE.ConeGeometry(5.6, 1.8, 6), pavilionGreenRoofMat);
      roof1.position.y = 4.95;
      roof1.castShadow = !isSoftwareGPU;
      g.add(roof1);
      const roof2 = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.45, 6), pavilionGreenRoofMat);
      roof2.position.y = 6.25;
      g.add(roof2);
      const finial = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), pavilionGoldMat);
      finial.position.y = 7.15;
      g.add(finial);

      scene.add(g);
      collisionWorld.addCircle(px, pz, 4.8 * scale, 7.5);
    };

    buildChinesePavilion(22.3366, 114.1347, 1.15); // Lai Chi Kok Park Lingnan Garden
    buildChinesePavilion(22.3018, 114.1709, 1.1);  // Kowloon Park
    buildChinesePavilion(22.3272, 114.1554, 1.0);  // Nam Cheong Park
    buildChinesePavilion(22.3114, 114.1743, 1.05); // King's Park
    buildChinesePavilion(22.3324, 114.1550, 0.95); // Sham Shui Po Park

    // Ornamental Park Lotus Ponds & TST Clock Tower / Space Museum Reflecting Pools (IMG_4842, IMG_4843, 204530!)
    const pondWaterMat = new THREE.MeshStandardMaterial({
      color: 0x1e6f78,
      roughness: 0.10,
      metalness: 0.32,
      envMapIntensity: 2.0,
    });
    const buildOrnamentalPond = (lat: number, lon: number, rx: number, rz: number, yaw = 0, withBridge = false) => {
      const [px, pz] = ll(lat, lon);
      const g = new THREE.Group();
      g.position.set(px, 0, pz);
      g.rotation.y = yaw;

      const rimShape = new THREE.Shape();
      rimShape.absellipse(0, 0, rx + 0.9, rz + 0.9, 0, Math.PI * 2, false, 0);
      const rimGeo = new THREE.ShapeGeometry(rimShape, 24);
      rimGeo.rotateX(-Math.PI / 2);
      const rim = new THREE.Mesh(rimGeo, graniteMat);
      rim.position.y = 0.04;
      g.add(rim);

      const waterShape = new THREE.Shape();
      waterShape.absellipse(0, 0, rx, rz, 0, Math.PI * 2, false, 0);
      const waterGeo = new THREE.ShapeGeometry(waterShape, 24);
      waterGeo.rotateX(-Math.PI / 2);
      const water = new THREE.Mesh(waterGeo, pondWaterMat);
      water.position.y = 0.065;
      g.add(water);

      if (withBridge) {
        const bridge = new THREE.Mesh(
          new THREE.BoxGeometry(rx * 2.1, 0.22, 2.2),
          new THREE.MeshStandardMaterial({ color: 0x8a5b3c, roughness: 0.78 }),
        );
        bridge.position.y = 0.62;
        g.add(bridge);
        for (const bz of [-1.0, 1.0]) {
          const rail = new THREE.Mesh(new THREE.BoxGeometry(rx * 2.05, 0.75, 0.12), pavilionRedMat);
          rail.position.set(0, 1.05, bz);
          g.add(rail);
        }
      }
      scene.add(g);
    };

    buildOrnamentalPond(22.3371, 114.1348, 12, 8, 0.3, true);  // Lai Chi Kok Park Lingnan Lotus Pond + arched bridge
    buildOrnamentalPond(22.3023, 114.1708, 14, 9, 0.1, true);  // Kowloon Park Bird Lake
    buildOrnamentalPond(22.2935, 114.1699, 14, 4.8, 0.55, false); // TST Clock Tower Reflecting Pool (IMG_4843!)
    buildOrnamentalPond(22.2942, 114.1719, 20, 16, 0, false);  // HK Space Museum Circular Water Moat (IMG_4842!)

    // Mei Foo Sun Chuen Podium Sunburst Stone Plazas (exact from Screenshots 204515 & 204530!)
    {
      const plazaMat = new THREE.MeshStandardMaterial({ color: 0xc9c3b6, roughness: 0.82 });
      const ringMat = new THREE.MeshStandardMaterial({ color: 0x998e7c, roughness: 0.85 });
      for (const [lat, lon, rad] of [
        [22.3358, 114.1384, 11],
        [22.3385, 114.1386, 10],
      ] as [number, number, number][]) {
        const [px, pz] = ll(lat, lon);
        if (isPointOnGroundCarriageway(px, pz, rad, false)) continue;
        const disc = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, 0.12, 24), plazaMat);
        disc.position.set(px, 0.06, pz);
        disc.receiveShadow = true;
        scene.add(disc);
        const centerRing = new THREE.Mesh(new THREE.CylinderGeometry(rad * 0.32, rad * 0.32, 0.16, 16), ringMat);
        centerRing.position.set(px, 0.08, pz);
        scene.add(centerRing);
      }
    }

    // LCSD Children's Playgrounds (IMG_4846 Nam Cheong Park, 204530 Lai Chi Kok Park, Kowloon Park, CSW Playground!)
    const playYellowMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45 });
    const playBlueMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.45 });
    const playRedMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 });
    const sailWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.72, side: THREE.DoubleSide });
    const buildChildrenPlayground = (lat: number, lon: number, yaw = 0) => {
      const [px, pz] = ll(lat, lon);
      if (isPointOnGroundCarriageway(px, pz, 11, false)) return;
      const g = new THREE.Group();
      g.position.set(px, 0, pz);
      g.rotation.y = yaw;

      // Colorful EPDM safety rubberized mat
      const mat = new THREE.Mesh(new THREE.PlaneGeometry(18, 15), playgroundMatMat);
      mat.rotation.x = -Math.PI / 2;
      mat.position.y = 0.044;
      mat.receiveShadow = true;
      g.add(mat);

      // Multi-deck climbing play tower + yellow slide chute
      const deck = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.2, 3.2), playBlueMat);
      deck.position.set(-2.4, 1.4, -1.2);
      g.add(deck);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(2.6, 1.3, 4), playRedMat);
      roof.rotation.y = Math.PI / 4;
      roof.position.set(-2.4, 3.4, -1.2);
      g.add(roof);
      const slide = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.18, 3.4), playYellowMat);
      slide.position.set(-2.4, 1.15, 1.7);
      slide.rotation.x = 0.56;
      g.add(slide);

      // Swing frame
      const swingBar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 4.6, 6), playRedMat);
      swingBar.rotation.z = Math.PI / 2;
      swingBar.position.set(3.8, 2.75, 1.5);
      g.add(swingBar);
      for (const sx of [1.5, 6.1]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 2.8, 6), playRedMat);
        leg.position.set(sx, 1.4, 1.5);
        g.add(leg);
      }

      // White architectural tension shade sail overhead (seen in IMG_4846 Nam Cheong Park!)
      const sail = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 8.2), sailWhiteMat);
      sail.rotation.x = -Math.PI / 2 + 0.14;
      sail.rotation.z = 0.18;
      sail.position.set(0.5, 4.5, 0);
      g.add(sail);
      for (const [sx, sz] of [[-4.2, -3.8], [5.2, -3.8], [-4.2, 3.8], [5.2, 3.8]]) {
        const sp = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 4.6, 6), poleMat);
        sp.position.set(sx, 2.3, sz);
        g.add(sp);
      }

      scene.add(g);
    };

    buildChildrenPlayground(22.3264, 114.1554, 0.35); // Nam Cheong Park (exact from IMG_4846!)
    buildChildrenPlayground(22.3360, 114.1345, 0.2);  // Lai Chi Kok Park Stage III Children's Playground (204530!)
    buildChildrenPlayground(22.3001, 114.1709, 0.05); // Kowloon Park Children's Playground

    // Instanced Hong Kong LCSD Timber & Iron Park Benches (1 draw call!)
    if (benchPositions.length > 0) {
      const bParts: THREE.BufferGeometry[] = [];
      const seat = new THREE.BoxGeometry(1.85, 0.08, 0.48).toNonIndexed();
      seat.translate(0, 0.48, 0);
      const back = new THREE.BoxGeometry(1.85, 0.42, 0.07).toNonIndexed();
      back.rotateX(-0.18);
      back.translate(0, 0.78, -0.22);
      const legL = new THREE.BoxGeometry(0.08, 0.48, 0.44).toNonIndexed();
      legL.translate(-0.76, 0.24, 0);
      const legR = new THREE.BoxGeometry(0.08, 0.48, 0.44).toNonIndexed();
      legR.translate(0.76, 0.24, 0);
      bParts.push(seat, back, legL, legR);
      const benchGeo = mergeGeometries(bParts, false);
      const benchMat = new THREE.MeshStandardMaterial({ color: 0x6b4a34, roughness: 0.78 });
      const benchInst = new THREE.InstancedMesh(benchGeo, benchMat, benchPositions.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < benchPositions.length; i++) {
        const bp = benchPositions[i];
        dummy.position.set(bp.x, 0.02, bp.z);
        dummy.rotation.set(0, bp.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        benchInst.setMatrixAt(i, dummy.matrix);
      }
      benchInst.instanceMatrix.needsUpdate = true;
      scene.add(benchInst);
    }

    // Instanced Glowing Hong Kong Park Path Bollard Lamps (2 draw calls total!)
    if (pathLampPositions.length > 0) {
      const postGeo = new THREE.CylinderGeometry(0.09, 0.11, 2.4, 8);
      postGeo.translate(0, 1.2, 0);
      const headGeo = new THREE.SphereGeometry(0.22, 10, 8);
      headGeo.translate(0, 2.52, 0);
      const postMat = new THREE.MeshStandardMaterial({ color: 0x22382b, roughness: 0.48, metalness: 0.62 });
      const postInst = new THREE.InstancedMesh(postGeo, postMat, pathLampPositions.length);
      const headInst = new THREE.InstancedMesh(headGeo, pathLampBulbMat, pathLampPositions.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < pathLampPositions.length; i++) {
        const lp = pathLampPositions[i];
        dummy.position.set(lp.x, 0.02, lp.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        postInst.setMatrixAt(i, dummy.matrix);
        headInst.setMatrixAt(i, dummy.matrix);
      }
      postInst.instanceMatrix.needsUpdate = true;
      headInst.instanceMatrix.needsUpdate = true;
      scene.add(postInst, headInst);
    }
  }

  // =========================================================================
  // 4. ROAD & PEDESTRIAN INFRASTRUCTURE: CENTRAL REFUGE ISLANDS, LANE ARROWS,
  //    SPEED STENCILS, CHEVRON GORES, BUS STOP BOXES, ACOUSTIC NOISE BARRIERS,
  //    MEDIAN HIGHWAY LIGHTS, TREE PIT GRATES, HK ORANGE BINS & STREET PLAQUES
  // =========================================================================

  // 4A. Central Pedestrian Refuge Islands at Wide Signalized Crossings (Strictly on verified median legs!)
  {
    const refugePlacements: { x: number; z: number; yaw: number }[] = [];
    for (const it of REAL_INTERSECTIONS) {
      if (!it.signalized) continue;
      for (const leg of it.legs) {
        if (!leg.hasMedian || leg.width < 20) continue;
        const rx = it.x + leg.dx * leg.clearDist;
        const rz = it.z + leg.dz * leg.clearDist;
        refugePlacements.push({
          x: rx,
          z: rz,
          yaw: Math.atan2(-leg.dx, -leg.dz),
        });
      }
    }

    if (refugePlacements.length > 0) {
      const curbParts: THREE.BufferGeometry[] = [];
      const curbTop = new THREE.BoxGeometry(1.45, 0.18, 4.2).toNonIndexed();
      curbTop.translate(0, 0.14, 0);
      curbParts.push(curbTop);
      const curbInst = new THREE.InstancedMesh(mergeGeometries(curbParts, false), graniteMat, refugePlacements.length);

      const bolParts: THREE.BufferGeometry[] = [];
      const b1 = new THREE.CylinderGeometry(0.14, 0.17, 0.92, 8).toNonIndexed();
      b1.translate(0, 0.64, -1.65);
      const b2 = new THREE.CylinderGeometry(0.14, 0.17, 0.92, 8).toNonIndexed();
      b2.translate(0, 0.64, 1.65);
      bolParts.push(b1, b2);
      const bolMat = new THREE.MeshStandardMaterial({ color: 0xf4c618, roughness: 0.34, metalness: 0.12 });
      const bolInst = new THREE.InstancedMesh(mergeGeometries(bolParts, false), bolMat, refugePlacements.length);

      const tacGeo = new THREE.PlaneGeometry(1.15, 2.2);
      tacGeo.rotateX(-Math.PI / 2);
      tacGeo.translate(0, 0.24, 0);
      const tacMat = new THREE.MeshStandardMaterial({ map: tactileTex, roughness: 0.68 });
      const tacInst = new THREE.InstancedMesh(tacGeo, tacMat, refugePlacements.length);

      const dummy = new THREE.Object3D();
      for (let i = 0; i < refugePlacements.length; i++) {
        const rp = refugePlacements[i];
        dummy.position.set(rp.x, 0, rp.z);
        dummy.rotation.set(0, rp.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        curbInst.setMatrixAt(i, dummy.matrix);
        bolInst.setMatrixAt(i, dummy.matrix);
        tacInst.setMatrixAt(i, dummy.matrix);
      }
      curbInst.instanceMatrix.needsUpdate = true;
      bolInst.instanceMatrix.needsUpdate = true;
      tacInst.instanceMatrix.needsUpdate = true;
      scene.add(curbInst, bolInst, tacInst);
    }
  }

  // 4B. Painted White Lane Directional Arrows ahead of Signalized Intersections (Strictly per verified LHT leg!)
  {
    const straightBuf = makeBuf();
    const straightLeftBuf = makeBuf();
    for (const it of REAL_INTERSECTIONS) {
      if (!it.signalized) continue;
      for (const leg of it.legs) {
        if (leg.width < 16) continue;
        // Approaching LHT traffic travels INWARD along (-leg.dx, -leg.dz)
        const fx = -leg.dx;
        const fz = -leg.dz;
        const leftX = fz;
        const leftZ = -fx;
        const distBack = leg.clearDist + 10.5;
        const baseX = it.x + leg.dx * distBack;
        const baseZ = it.z + leg.dz * distBack;

        // Kerbside LHT lane center (well clear of double yellow & dashed divider!)
        const lane1Off = leg.width * 0.36;
        const lane1X = baseX + leftX * lane1Off;
        const lane1Z = baseZ + leftZ * lane1Off;
        appendDecalQuad(straightLeftBuf, lane1X, lane1Z, 1.75, 4.4, 0.086, fx, fz);

        // Inner fast lane center (strictly clear of 0.85m raised central median & dashed lane divider!)
        if (leg.width >= 20) {
          const lane2Off = Math.max(leg.hasMedian ? 3.5 : 2.5, leg.width * 0.19);
          const lane2X = baseX + leftX * lane2Off;
          const lane2Z = baseZ + leftZ * lane2Off;
          appendDecalQuad(straightBuf, lane2X, lane2Z, 1.6, 4.4, 0.086, fx, fz);
        }
      }
    }

    const mkDecalMat = (tex: THREE.CanvasTexture) =>
      new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 0.56,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -5,
      });

    if (straightBuf.pos.length > 0) {
      scene.add(new THREE.Mesh(toGeo(straightBuf), mkDecalMat(createLaneArrowTexture('straight'))));
    }
    if (straightLeftBuf.pos.length > 0) {
      scene.add(new THREE.Mesh(toGeo(straightLeftBuf), mkDecalMat(createLaneArrowTexture('straight_left'))));
    }
  }

  // 4C. Painted Speed Limit Numerals (50 / 70 / 80), Chevron Gore Zones & Right-Side-Up Bus Stop Bay Boxes
  {
    const stencilMats: Record<string, THREE.MeshStandardMaterial> = {
      speed_50: new THREE.MeshStandardMaterial({
        map: createRoadSpeedStencilTexture('50'),
        transparent: true, depthWrite: false, roughness: 0.55,
        polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
      }),
      speed_70: new THREE.MeshStandardMaterial({
        map: createRoadSpeedStencilTexture('70'),
        transparent: true, depthWrite: false, roughness: 0.55,
        polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
      }),
      speed_80: new THREE.MeshStandardMaterial({
        map: createRoadSpeedStencilTexture('80'),
        transparent: true, depthWrite: false, roughness: 0.55,
        polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
      }),
      chevron_white: new THREE.MeshStandardMaterial({
        map: createRoadChevronGoreTexture('white'),
        transparent: true, depthWrite: false, roughness: 0.55,
        polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
      }),
      chevron_yellow: new THREE.MeshStandardMaterial({
        map: createRoadChevronGoreTexture('yellow'),
        transparent: true, depthWrite: false, roughness: 0.55,
        polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
      }),
    };

    for (const st of KOWLOON_ROAD_STENCILS) {
      const [rawX, rawZ] = ll(st.lat, st.lon);
      const targetY = st.baseY ?? 0.055;
      const near = nearestRoadSegmentAtElevation(rawX, rawZ, targetY);
      const w = st.width ?? 3.2;
      const l = st.length ?? 5.4;
      const geo = new THREE.PlaneGeometry(w, l);
      geo.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(geo, stencilMats[st.kind]);

      if (near.seg && near.dist < near.seg.hw + 14) {
        const seg = near.seg;
        // Align speed numerals cleanly inside the LHT forward lane (left of seg.u) facing +seg.u!
        const isSpeed = st.kind.startsWith('speed_');
        const laneOff = isSpeed ? (seg.road.oneWay ? 0 : Math.max(seg.road.hasMedian ? 3.8 : 2.6, seg.road.width * 0.27)) : 0;
        const leftX = seg.uz;
        const leftZ = -seg.ux;
        m.position.set(near.projX + leftX * laneOff, near.projY + 0.044, near.projZ + leftZ * laneOff);
        m.rotation.y = Math.atan2(-seg.ux, -seg.uz);
      } else {
        m.position.set(rawX, targetY + 0.044, rawZ);
        m.rotation.y = st.yaw;
      }
      scene.add(m);
    }

    // Localized Yellow "巴士站 BUS STOP" kerbside bay boxes at KMB stops — strictly RIGHT-SIDE-UP in LHT travel direction!
    const fbPts = KOWLOON_FOOTBRIDGES.map((fb) => ll(fb.lat, fb.lon));
    const busBoxBuf = makeBuf();
    for (const tp of KOWLOON_TRANSIT_PROPS) {
      if (tp.kind !== 'kmb_stop') continue;
      const [rx, rz] = ll(tp.lat, tp.lon);
      const near = nearestGroundRoadSegment(rx, rz);
      if (!near.seg || near.dist > near.seg.hw + 14) continue;
      const seg = near.seg;
      const rightX = -seg.uz;
      const rightZ = seg.ux;
      const side = (rx - near.projX) * rightX + (rz - near.projZ) * rightZ >= 0 ? 1 : -1;

      // Match WorldBuilder KMB shelter longitudinal shift away from nearby footbridge columns
      let px = near.projX;
      let pz = near.projZ;
      for (const [fx, fz] of fbPts) {
        if (Math.hypot(px - fx, pz - fz) < 15.0) {
          px += seg.ux * 18.0;
          pz += seg.uz * 18.0;
          break;
        }
      }

      const laneCenterOff = Math.max(2.6, seg.hw - 2.15);
      const bx = px + rightX * side * laneCenterOff;
      const bz = pz + rightZ * side * laneCenterOff;
      // CRITICAL LHT FIX: On left side (side = -1), traffic travels in +seg.u; on right side (side = +1), traffic travels in -seg.u!
      // Therefore travelDir = (-seg.ux * side, -seg.uz * side) so "巴士站 BUS STOP" ALWAYS reads right-side-up to approaching drivers!
      appendDecalQuad(busBoxBuf, bx, bz, 3.0, 11.2, 0.084, -seg.ux * side, -seg.uz * side);
    }
    if (busBoxBuf.pos.length > 0) {
      const busBoxMat = new THREE.MeshStandardMaterial({
        map: createBusStopRoadBoxTexture(),
        transparent: true,
        depthWrite: false,
        roughness: 0.58,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -5,
      });
      scene.add(new THREE.Mesh(toGeo(busBoxBuf), busBoxMat));
    }
  }

  // 4D. Expressway Acoustic Noise Barriers (透明隔音屏障) & Double-Arm Central Highway Streetlights
  {
    const barrierPanelBuf = makeBuf();
    const barrierPostList: { x: number; y: number; z: number; yaw: number }[] = [];
    const hwyLampList: { x: number; y: number; z: number; yaw: number }[] = [];

    for (const road of REAL_ROADS) {
      const isFlyover = road.elevated && road.elevations;
      const isHwy = road.kind === 'highway';
      if (!isFlyover && !isHwy) continue;

      const hw = road.width * 0.5;
      for (let i = 0; i < road.pts.length - 1; i++) {
        const [ax, az] = road.pts[i];
        const [bx, bz] = road.pts[i + 1];
        const ay = road.elevations ? (road.elevations[i] ?? 0.055) : 0.055;
        const by = road.elevations ? (road.elevations[i + 1] ?? 0.055) : 0.055;
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 16) continue;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        const rx = -uz;
        const rz = ux;
        const yaw = Math.atan2(-uz, ux);

        if (isFlyover && ay > 4.2 && by > 4.2) {
          const bH = 2.6;
          for (const side of [-1, 1]) {
            const ox = rx * side * (hw + 0.02);
            const oz = rz * side * (hw + 0.02);
            const y0Bot = ay + 1.02;
            const y1Bot = by + 1.02;
            const y0Top = y0Bot + bH;
            const y1Top = y1Bot + bH;
            const repU = Math.max(1, len / 4.0);
            pushTexturedQuad(
              barrierPanelBuf,
              [ax + ox, y0Bot, az + oz],
              [bx + ox, y1Bot, bz + oz],
              [bx + ox, y1Top, bz + oz],
              [ax + ox, y0Top, az + oz],
              [rx * side, 0, rz * side],
              0, 0, repU, 1,
            );
            for (let s = 4; s < len - 2; s += 8.0) {
              const t = s / len;
              barrierPostList.push({
                x: ax + ux * s + ox,
                y: ay + (by - ay) * t + 1.02,
                z: az + uz * s + oz,
                yaw,
              });
            }
          }
        }

        const lampStep = isSoftwareGPU ? 56 : 36;
        for (let s = 18; s < len - 16; s += lampStep) {
          const t = s / len;
          const py = ay + (by - ay) * t;
          if (isFlyover && py < 2.8) continue;
          const lx = ax + ux * s;
          const lz = az + uz * s;
          if (!isFlyover && isPointOnGroundCarriageway(lx, lz, 0.5, true)) continue;
          hwyLampList.push({ x: lx, y: py + 0.82, z: lz, yaw: Math.atan2(-ux, -uz) });
        }
      }
    }

    if (barrierPanelBuf.pos.length > 0) {
      const acousticGlassMat = new THREE.MeshPhysicalMaterial({
        color: 0x7cb8ad,
        transparent: true,
        opacity: 0.38,
        roughness: 0.14,
        metalness: 0.12,
        side: THREE.DoubleSide,
      });
      scene.add(new THREE.Mesh(toGeo(barrierPanelBuf), acousticGlassMat));
    }
    if (barrierPostList.length > 0) {
      const bpGeo = new THREE.BoxGeometry(0.14, 2.75, 0.16);
      bpGeo.translate(0, 1.375, 0);
      const bpInst = new THREE.InstancedMesh(bpGeo, poleMat, barrierPostList.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < barrierPostList.length; i++) {
        const bp = barrierPostList[i];
        dummy.position.set(bp.x, bp.y, bp.z);
        dummy.rotation.set(0, bp.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        bpInst.setMatrixAt(i, dummy.matrix);
      }
      bpInst.instanceMatrix.needsUpdate = true;
      scene.add(bpInst);
    }

    if (hwyLampList.length > 0) {
      const poleParts: THREE.BufferGeometry[] = [];
      const mast = new THREE.CylinderGeometry(0.10, 0.14, 8.8, 7).toNonIndexed();
      mast.translate(0, 4.4, 0);
      const cross = new THREE.BoxGeometry(4.4, 0.12, 0.12).toNonIndexed();
      cross.translate(0, 8.75, 0);
      poleParts.push(mast, cross);
      const hPoleInst = new THREE.InstancedMesh(mergeGeometries(poleParts, false), poleMat, hwyLampList.length);

      const headParts: THREE.BufferGeometry[] = [];
      const hL = new THREE.BoxGeometry(0.75, 0.12, 0.30).toNonIndexed();
      hL.translate(-2.05, 8.65, 0);
      const hR = new THREE.BoxGeometry(0.75, 0.12, 0.30).toNonIndexed();
      hR.translate(2.05, 8.65, 0);
      headParts.push(hL, hR);
      const hHeadInst = new THREE.InstancedMesh(mergeGeometries(headParts, false), hwyLampBulbMat, hwyLampList.length);

      const dummy = new THREE.Object3D();
      for (let i = 0; i < hwyLampList.length; i++) {
        const hl = hwyLampList[i];
        dummy.position.set(hl.x, hl.y, hl.z);
        dummy.rotation.set(0, hl.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        hPoleInst.setMatrixAt(i, dummy.matrix);
        hHeadInst.setMatrixAt(i, dummy.matrix);
      }
      hPoleInst.instanceMatrix.needsUpdate = true;
      hHeadInst.instanceMatrix.needsUpdate = true;
      scene.add(hPoleInst, hHeadInst);
    }
  }

  // 4E. Sidewalk Tree Pit Grates, Yau Tsim Mong Cast-Iron Bollards, HK Orange Rubbish Bins & District Street Plaques
  {
    const pitPositions: { x: number; z: number; yaw: number }[] = [];
    for (let i = 0; i < trees.length; i++) {
      const t = trees[i];
      const near = nearestGroundRoadSegment(t.x, t.z);
      if (near.seg && near.dist < near.seg.hw + 4.8) {
        pitPositions.push({ x: t.x, z: t.z, yaw: Math.atan2(-near.seg.uz, near.seg.ux) });
      }
    }
    if (pitPositions.length > 0) {
      const pitGeo = new THREE.BoxGeometry(1.55, 0.08, 1.55);
      pitGeo.translate(0, 0.06, 0);
      const pitMat = new THREE.MeshStandardMaterial({ color: 0x454950, roughness: 0.78, metalness: 0.35 });
      const pitInst = new THREE.InstancedMesh(pitGeo, pitMat, pitPositions.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < pitPositions.length; i++) {
        const p = pitPositions[i];
        dummy.position.set(p.x, 0, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        pitInst.setMatrixAt(i, dummy.matrix);
      }
      pitInst.instanceMatrix.needsUpdate = true;
      scene.add(pitInst);
    }

    // Authentic Yau Tsim Mong District Council Cast-Iron Bollards (油尖旺區議會標柱) along Nathan Rd corridor!
    const ytmBollardPts: [number, number][] = [];
    const nathanRoad = REAL_ROADS.find((r) => r.id === 'nathan');
    if (nathanRoad) {
      const hw = nathanRoad.width * 0.5;
      for (let i = 0; i < nathanRoad.pts.length - 1; i++) {
        const [ax, az] = nathanRoad.pts[i];
        const [bx, bz] = nathanRoad.pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 20) continue;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        const rx = -uz;
        const rz = ux;
        for (let s = 14; s < len - 14; s += 16) {
          for (const side of [-1, 1]) {
            const px = ax + ux * s + rx * side * (hw + 1.05);
            const pz = az + uz * s + rz * side * (hw + 1.05);
            if (!isPointOnGroundCarriageway(px, pz, 0.65, false)) {
              ytmBollardPts.push([px, pz]);
            }
          }
        }
      }
    }
    if (ytmBollardPts.length > 0) {
      const ybParts: THREE.BufferGeometry[] = [];
      const shaft = new THREE.CylinderGeometry(0.08, 0.11, 0.88, 8).toNonIndexed();
      shaft.translate(0, 0.44, 0);
      const cap = new THREE.SphereGeometry(0.10, 8, 6).toNonIndexed();
      cap.translate(0, 0.90, 0);
      const ring = new THREE.CylinderGeometry(0.105, 0.105, 0.08, 8).toNonIndexed();
      ring.translate(0, 0.72, 0);
      ybParts.push(shaft, cap, ring);
      const ytmMat = new THREE.MeshStandardMaterial({ color: 0x1b3b2c, roughness: 0.36, metalness: 0.76 });
      const ytmInst = new THREE.InstancedMesh(mergeGeometries(ybParts, false), ytmMat, ytmBollardPts.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < ytmBollardPts.length; i++) {
        dummy.position.set(ytmBollardPts[i][0], 0.12, ytmBollardPts[i][1]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        ytmInst.setMatrixAt(i, dummy.matrix);
      }
      ytmInst.instanceMatrix.needsUpdate = true;
      scene.add(ytmInst);
    }

    // Iconic Hong Kong Orange Public Rubbish Bins (橙色垃圾桶) placed near KMB stops & MTR exits
    const binPts: [number, number][] = [];
    for (const tp of KOWLOON_TRANSIT_PROPS) {
      const [rawX, rawZ] = ll(tp.lat, tp.lon);
      const [bx, bz] = snapPropToSidewalk(rawX + 4.0, rawZ + 2.0, 2.3, 0.055);
      if (!isPointOnGroundCarriageway(bx, bz, 0.6, false)) {
        binPts.push([bx, bz]);
      }
    }
    if (binPts.length > 0) {
      const binParts: THREE.BufferGeometry[] = [];
      const body = new THREE.CylinderGeometry(0.24, 0.22, 0.96, 10).toNonIndexed();
      body.translate(0, 0.48, 0);
      const cap = new THREE.SphereGeometry(0.25, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55).toNonIndexed();
      cap.translate(0, 0.96, 0);
      binParts.push(body, cap);
      const binMat = new THREE.MeshStandardMaterial({ color: 0xeb6b1c, roughness: 0.42, metalness: 0.1 });
      const binInst = new THREE.InstancedMesh(mergeGeometries(binParts, false), binMat, binPts.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < binPts.length; i++) {
        dummy.position.set(binPts[i][0], 0.08, binPts[i][1]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        binInst.setMatrixAt(i, dummy.matrix);
      }
      binInst.instanceMatrix.needsUpdate = true;
      scene.add(binInst);
    }

    // Flagship Hong Kong White-and-Black Bilingual Street Name Plaques across ALL Kowloon districts!
    const streetPlaques: [number, number, string, string][] = [
      [22.2954, 114.1720, '梳士巴利道', 'Salisbury Rd'],
      [22.2986, 114.1723, '彌敦道', 'Nathan Rd'],
      [22.3052, 114.1714, '佐敦道', 'Jordan Rd'],
      [22.3110, 114.1706, '眾坊街', 'Public Square St'],
      [22.3128, 114.1704, '窩打老道', 'Waterloo Rd'],
      [22.3191, 114.1696, '亞皆老街', 'Argyle St'],
      [22.3245, 114.1684, '太子道西', 'Prince Edward Rd W'],
      [22.3268, 114.1675, '界限街', 'Boundary St'],
      [22.3309, 114.1621, '大埔道', 'Tai Po Rd'],
      [22.3350, 114.1575, '長沙灣道', 'Cheung Sha Wan Rd'],
      [22.3369, 114.1544, '興華街', 'Hing Wah St'],
      [22.3365, 114.1426, '荔枝角道', 'Lai Chi Kok Rd'],
      [22.3363, 114.1396, '百老匯街', 'Broadway'],
      [22.3378, 114.1407, '美荔道', 'Mei Lai Rd'],
    ];
    for (const [lat, lon, zh, en] of streetPlaques) {
      const [rawX, rawZ] = ll(lat, lon);
      const near = nearestGroundRoadSegment(rawX, rawZ);
      const [px, pz] = snapPropToSidewalk(rawX, rawZ, 2.0, 0.055);
      if (isPointOnGroundCarriageway(px, pz, 0.6, false)) continue;
      const g = new THREE.Group();
      g.position.set(px, 0.08, pz);
      g.rotation.y = near.seg ? Math.atan2(-near.seg.ux, -near.seg.uz) : 0;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 2.6, 6), poleMat);
      post.position.y = 1.3;
      g.add(post);
      const plaqueMat = new THREE.MeshStandardMaterial({
        map: createStreetNamePlaqueTexture(zh, en),
        roughness: 0.35,
      });
      const plaque = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.58, 0.08), plaqueMat);
      plaque.position.set(0, 2.72, 0);
      g.add(plaque);
      scene.add(g);
    }

    // 4F. 3D Cast-Iron Roadside Stormwater Gully Grates (InstancedMesh flush along major road kerbs!)
    const gratePts: { x: number; z: number; yaw: number }[] = [];
    for (const road of REAL_ROADS) {
      if (!road.major || road.elevated || road.isRoundabout || road.kind === 'highway') continue;
      const hw = road.width * 0.5;
      for (let i = 0; i < road.pts.length - 1; i++) {
        const [ax, az] = road.pts[i];
        const [bx, bz] = road.pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        if (len < 34) continue;
        const ux = (bx - ax) / len;
        const uz = (bz - az) / len;
        const rx = -uz;
        const rz = ux;
        const yaw = Math.atan2(-ux, -uz);
        const step = isSoftwareGPU ? 42 : 28;
        for (let s = 16; s < len - 16; s += step) {
          for (const side of [-1, 1]) {
            const gx = ax + ux * s + rx * side * (hw - 0.34);
            const gz = az + uz * s + rz * side * (hw - 0.34);
            let nearInt = false;
            for (let k = 0; k < REAL_INTERSECTIONS.length; k++) {
              const it = REAL_INTERSECTIONS[k];
              if (Math.hypot(gx - it.x, gz - it.z) < Math.max(it.wA, it.wB) * 0.5 + 8) {
                nearInt = true;
                break;
              }
            }
            if (!nearInt) gratePts.push({ x: gx, z: gz, yaw });
          }
        }
      }
    }
    if (gratePts.length > 0) {
      const gParts: THREE.BufferGeometry[] = [];
      const frame = new THREE.BoxGeometry(0.46, 0.032, 0.78).toNonIndexed();
      frame.translate(0, 0.016, 0);
      gParts.push(frame);
      for (let b = -3; b <= 3; b++) {
        const bar = new THREE.BoxGeometry(0.36, 0.042, 0.045).toNonIndexed();
        bar.translate(0, 0.022, b * 0.095);
        gParts.push(bar);
      }
      const grateGeo = mergeGeometries(gParts, false);
      const grateMat = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.58, metalness: 0.72 });
      const grateInst = new THREE.InstancedMesh(grateGeo, grateMat, gratePts.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < gratePts.length; i++) {
        const gp = gratePts[i];
        dummy.position.set(gp.x, 0.056, gp.z);
        dummy.rotation.set(0, gp.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        grateInst.setMatrixAt(i, dummy.matrix);
      }
      grateInst.instanceMatrix.needsUpdate = true;
      scene.add(grateInst);
    }

    // Authentic Hong Kong Bilingual Road Surface Destination Stencils — Snapped to exact LHT travel lane & RIGHT-SIDE-UP!
    const destStencils: [number, number, number, string, string, string][] = [
      [22.33655, 114.14245, 0.055, '美 孚', 'MEI FOO', ''],
      [22.33735, 114.1462, 0.055, '青山道', 'CASTLE', 'PEAK RD'],
      [22.3350, 114.1569, 0.055, '長沙灣', 'CHEUNG', 'SHA WAN'],
      [22.3238, 114.1684, 0.055, '太 子', 'PRINCE', 'EDWARD'],
      [22.3176, 114.1697, 0.055, '旺 角', 'MONG KOK', ''],
      [22.3105, 114.1709, 0.055, '油麻地', 'YAU MA', 'TEI'],
      [22.2966, 114.1721, 0.055, '尖沙咀', 'TSIM SHA', 'TSUI'],
      [22.3371, 114.1394, 7.8, '葵 涌', 'KWAI', 'CHUNG'],
      [22.3365, 114.1308, 11.2, '青 衣', 'TSING YI', 'AIRPORT'],
    ];
    for (const [lat, lon, baseY, zh, en1, en2] of destStencils) {
      const [rawX, rawZ] = ll(lat, lon);
      const near = nearestRoadSegmentAtElevation(rawX, rawZ, baseY);
      if (!near.seg) continue;
      const seg = near.seg;
      const leftX = seg.uz;
      const leftZ = -seg.ux;
      // Place squarely inside the forward LHT travel lane & align yaw strictly to forward direction (+seg.u)!
      const laneOff = seg.road.oneWay ? 0 : Math.max(seg.road.hasMedian ? 4.0 : 2.6, seg.road.width * 0.28);
      const tex = createRoadDestinationStencilTexture(zh, en1, en2);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 0.56,
        polygonOffset: true,
        polygonOffsetFactor: -6,
        polygonOffsetUnits: -6,
      });
      const geo = new THREE.PlaneGeometry(3.1, 6.2);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(near.projX + leftX * laneOff, near.projY + 0.044, near.projZ + leftZ * laneOff);
      mesh.rotation.y = Math.atan2(-seg.ux, -seg.uz);
      scene.add(mesh);
    }

    // Iconic Hong Kong Street-Level Furniture: Traffic Signal Controller Cabinets, Red Fire Hydrants & Green Post Boxes
    const cabinetPts: { x: number; z: number; yaw: number }[] = [];
    const hydrantPts: [number, number][] = [];
    const postboxPts: [number, number][] = [];

    for (let i = 0; i < REAL_INTERSECTIONS.length; i++) {
      const it = REAL_INTERSECTIONS[i];
      if (!it.signalized || it.legs.length < 2) continue;
      const leg0 = it.legs[0];
      const [cx, cz] = snapPropToSidewalk(
        it.x + leg0.dx * (leg0.clearDist + 5.2) + leg0.dz * (leg0.width * 0.5 + 2.4),
        it.z + leg0.dz * (leg0.clearDist + 5.2) - leg0.dx * (leg0.width * 0.5 + 2.4),
        2.3,
        0.055,
      );
      if (!isPointOnGroundCarriageway(cx, cz, 0.75, false)) {
        cabinetPts.push({ x: cx, z: cz, yaw: Math.atan2(-leg0.dx, -leg0.dz) });
      }
      if (i % 2 === 0 && it.legs.length >= 2) {
        const leg1 = it.legs[1];
        const [hx, hz] = snapPropToSidewalk(
          it.x + leg1.dx * (leg1.clearDist + 6.0) + leg1.dz * (leg1.width * 0.5 + 2.0),
          it.z + leg1.dz * (leg1.clearDist + 6.0) - leg1.dx * (leg1.width * 0.5 + 2.0),
          1.9,
          0.055,
        );
        if (!isPointOnGroundCarriageway(hx, hz, 0.55, false)) {
          hydrantPts.push([hx, hz]);
        }
      }
      if (i % 4 === 0) {
        const [px, pz] = snapPropToSidewalk(
          it.x + leg0.dx * (leg0.clearDist + 8.5) - leg0.dz * (leg0.width * 0.5 + 2.6),
          it.z + leg0.dz * (leg0.clearDist + 8.5) + leg0.dx * (leg0.width * 0.5 + 2.6),
          2.4,
          0.055,
        );
        if (!isPointOnGroundCarriageway(px, pz, 0.65, false)) {
          postboxPts.push([px, pz]);
        }
      }
    }

    if (cabinetPts.length > 0) {
      const cabGeo = new THREE.BoxGeometry(0.92, 1.38, 0.52);
      cabGeo.translate(0, 0.69, 0);
      const cabMat = new THREE.MeshStandardMaterial({ color: 0x6c737c, roughness: 0.52, metalness: 0.48 });
      const cabInst = new THREE.InstancedMesh(cabGeo, cabMat, cabinetPts.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < cabinetPts.length; i++) {
        const c = cabinetPts[i];
        dummy.position.set(c.x, 0.12, c.z);
        dummy.rotation.set(0, c.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        cabInst.setMatrixAt(i, dummy.matrix);
      }
      cabInst.instanceMatrix.needsUpdate = true;
      scene.add(cabInst);
    }

    if (hydrantPts.length > 0) {
      const hParts: THREE.BufferGeometry[] = [];
      const hCol = new THREE.CylinderGeometry(0.11, 0.13, 0.78, 8).toNonIndexed();
      hCol.translate(0, 0.39, 0);
      const hCap = new THREE.SphereGeometry(0.12, 8, 6).toNonIndexed();
      hCap.translate(0, 0.80, 0);
      const hNoz = new THREE.CylinderGeometry(0.05, 0.05, 0.34, 6).toNonIndexed();
      hNoz.rotateZ(Math.PI / 2);
      hNoz.translate(0, 0.56, 0);
      hParts.push(hCol, hCap, hNoz);
      const hydMat = new THREE.MeshStandardMaterial({ color: 0xc81e24, roughness: 0.38, metalness: 0.32 });
      const hydInst = new THREE.InstancedMesh(mergeGeometries(hParts, false), hydMat, hydrantPts.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < hydrantPts.length; i++) {
        dummy.position.set(hydrantPts[i][0], 0.12, hydrantPts[i][1]);
        dummy.rotation.set(0, i * 0.7, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        hydInst.setMatrixAt(i, dummy.matrix);
      }
      hydInst.instanceMatrix.needsUpdate = true;
      scene.add(hydInst);
    }

    if (postboxPts.length > 0) {
      const pParts: THREE.BufferGeometry[] = [];
      const pBody = new THREE.CylinderGeometry(0.24, 0.25, 1.18, 10).toNonIndexed();
      pBody.translate(0, 0.59, 0);
      const pDome = new THREE.CylinderGeometry(0.20, 0.27, 0.16, 10).toNonIndexed();
      pDome.translate(0, 1.24, 0);
      pParts.push(pBody, pDome);
      const pbMat = new THREE.MeshStandardMaterial({ color: 0x0f6b46, roughness: 0.36, metalness: 0.30 });
      const pbInst = new THREE.InstancedMesh(mergeGeometries(pParts, false), pbMat, postboxPts.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < postboxPts.length; i++) {
        dummy.position.set(postboxPts[i][0], 0.12, postboxPts[i][1]);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        pbInst.setMatrixAt(i, dummy.matrix);
      }
      pbInst.instanceMatrix.needsUpdate = true;
      scene.add(pbInst);
    }
  }

  void concretePierMat;

  function setLightingMode(preset: LightPreset): void {
    if (preset === 'day') {
      for (const m of floodlightMats) m.emissiveIntensity = 0.15;
      for (const m of pathLampMats) m.emissiveIntensity = 0.65;
      for (const m of highwayLampMats) m.emissiveIntensity = 0.90;
    } else if (preset === 'sunset') {
      for (const m of floodlightMats) m.emissiveIntensity = 1.8;
      for (const m of pathLampMats) m.emissiveIntensity = 1.9;
      for (const m of highwayLampMats) m.emissiveIntensity = 2.0;
    } else {
      for (const m of floodlightMats) m.emissiveIntensity = 3.2;
      for (const m of pathLampMats) m.emissiveIntensity = 2.8;
      for (const m of highwayLampMats) m.emissiveIntensity = 3.1;
    }
  }

  return { setLightingMode };
}
