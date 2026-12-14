import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { CAR_SPECS, MAJOR_ROADS, phaseForHeading } from '../data/kowloonMap';
import type { AICarAgent, CarType, SimState, TrafficLightController } from '../types';
import {
  createCarbonTextures,
  createContactShadowTexture,
  createLeatherTextures,
  createLicensePlateTexture,
} from './Textures';

export interface PlayerVehicleRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  proceduralExterior: THREE.Group;
  customGlbHolder: THREE.Group;
  interiorGroup: THREE.Group;
  steeringWheel: THREE.Group;
  wheelPivots: THREE.Group[]; // [FL, FR, RL, RR]
  wheelSpinGroups: THREE.Group[]; // [FL, FR, RL, RR]
  paintMat: THREE.MeshPhysicalMaterial;
  brakeLightMat: THREE.MeshStandardMaterial;
  reverseLightMat: THREE.MeshStandardMaterial;
  headLightMat: THREE.MeshStandardMaterial;
  leftIndMat: THREE.MeshStandardMaterial;
  rightIndMat: THREE.MeshStandardMaterial;
  headSpotL: THREE.SpotLight;
  headSpotR: THREE.SpotLight;
  cockpitScreenMat: THREE.MeshStandardMaterial;
  mirrorMat: THREE.MeshBasicMaterial;
  setCarType: (type: CarType, paintIdx: number) => void;
  setPaint: (hex: number) => void;
  loadCustomGLB: (file: File) => Promise<string>;
  flipCustomGLB: () => void;
  clearCustomGLB: () => void;
  hasCustomGLB: () => boolean;
  updateVisuals: (state: SimState, dt: number) => void;
}

interface ProfileStation {
  z: number;
  wBot: number;
  wBelt: number;
  wRoof: number;
  yBot: number;
  yBelt: number;
  yRoof: number;
}

/**
 * Generates a smooth, continuously lofted automotive body shell from longitudinal cross-section stations.
 * Much cleaner and more sculptural than primitive boxes, with smooth normals across curves.
 */
function buildLoftedBodyGeometry(stations: ProfileStation[], subdivisions = 36): THREE.BufferGeometry {
  // Interpolate stations with Catmull-Rom splines for silky automotive surfacing
  const zPts = stations.map((s) => new THREE.Vector3(s.z, s.yBot, s.yBelt));
  const wPts = stations.map((s) => new THREE.Vector3(s.wBot, s.wBelt, s.wRoof));
  const rPts = stations.map((s) => new THREE.Vector3(s.yRoof, 0, 0));

  const cZ = new THREE.CatmullRomCurve3(zPts, false, 'centripetal', 0.45);
  const cW = new THREE.CatmullRomCurve3(wPts, false, 'centripetal', 0.45);
  const cR = new THREE.CatmullRomCurve3(rPts, false, 'centripetal', 0.45);

  // Ring profile per station (12 points around cross-section from bottom-center -> right -> roof -> left -> bottom)
  const ringCount = 13;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= subdivisions; i++) {
    const t = i / subdivisions;
    const zInfo = cZ.getPoint(t);
    const wInfo = cW.getPoint(t);
    const rInfo = cR.getPoint(t);

    const z = zInfo.x;
    const yBot = zInfo.y;
    const yBelt = zInfo.z;
    const yRoof = Math.max(yBelt + 0.02, rInfo.x);
    const wBot = Math.max(0.06, wInfo.x);
    const wBelt = Math.max(0.08, wInfo.y);
    const wRoof = Math.max(0.05, wInfo.z);

    // Sculpted automotive cross-section with flared shoulder & curved tumblehome
    const ring: [number, number][] = [
      [0, yBot],
      [wBot * 0.68, yBot],
      [wBot, yBot + (yBelt - yBot) * 0.16],
      [wBelt * 1.03, yBot + (yBelt - yBot) * 0.58], // flared fender arch shoulder
      [wBelt, yBelt],
      [wRoof * 0.96, yBelt + (yRoof - yBelt) * 0.65],
      [0, yRoof],
      [-wRoof * 0.96, yBelt + (yRoof - yBelt) * 0.65],
      [-wBelt, yBelt],
      [-wBelt * 1.03, yBot + (yBelt - yBot) * 0.58],
      [-wBot, yBot + (yBelt - yBot) * 0.16],
      [-wBot * 0.68, yBot],
      [0, yBot],
    ];

    for (let j = 0; j < ringCount; j++) {
      positions.push(ring[j][0], ring[j][1], z);
      uvs.push(j / (ringCount - 1), t);
    }
  }

  for (let i = 0; i < subdivisions; i++) {
    for (let j = 0; j < ringCount - 1; j++) {
      const a = i * ringCount + j;
      const b = (i + 1) * ringCount + j;
      const c = (i + 1) * ringCount + (j + 1);
      const d = i * ringCount + (j + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a high-detail automotive wheel assembly: lathed rubber tire + deep-dish concave multi-spoke rim + brake disc & Brembo/M-Sport caliper.
 */
function buildDetailedWheel(radius: number, width: number, isGTR: boolean): { pivot: THREE.Group; spin: THREE.Group } {
  const pivot = new THREE.Group();
  const spin = new THREE.Group();
  pivot.add(spin);

  const tireMat = new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.86, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({
    color: isGTR ? 0x3b4048 : 0xc6ccd4,
    metalness: 0.88,
    roughness: 0.22,
    envMapIntensity: 1.5,
  });
  const discMat = new THREE.MeshStandardMaterial({ color: 0x8e959e, metalness: 0.82, roughness: 0.35 });
  const caliperMat = new THREE.MeshStandardMaterial({
    color: isGTR ? 0xe89018 : 0x1452d6, // Gold/Orange GT-R Brembo vs Blue BMW M-Sport caliper
    metalness: 0.55,
    roughness: 0.28,
  });

  // Tire tread & curved sidewall via LatheGeometry rotated around X axis
  const rOut = radius;
  const rIn = radius * 0.64;
  const hw = width * 0.5;
  const tirePts = [
    new THREE.Vector2(rIn, -hw * 0.92),
    new THREE.Vector2(rOut * 0.96, -hw),
    new THREE.Vector2(rOut, -hw * 0.78),
    new THREE.Vector2(rOut, hw * 0.78),
    new THREE.Vector2(rOut * 0.96, hw),
    new THREE.Vector2(rIn, hw * 0.92),
  ];
  const tireGeo = new THREE.LatheGeometry(tirePts, 28);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, tireMat);
  tire.castShadow = true;
  spin.add(tire);

  // Outer alloy rim barrel
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(rIn * 1.01, rIn * 1.01, width * 0.84, 24, 1, true), rimMat);
  barrel.rotation.z = Math.PI / 2;
  spin.add(barrel);

  // Center hub & 10 sculpted spokes
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(rIn * 0.26, rIn * 0.28, width * 0.4, 14), rimMat);
  hub.rotation.z = Math.PI / 2;
  spin.add(hub);

  const spokeCount = isGTR ? 10 : 8;
  const spokeGeo = new THREE.BoxGeometry(width * 0.14, rIn * 0.92, isGTR ? 0.032 : 0.044);
  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2;
    const spoke = new THREE.Mesh(spokeGeo, rimMat);
    spoke.position.set(0, Math.cos(a) * rIn * 0.48, Math.sin(a) * rIn * 0.48);
    spoke.rotation.x = a;
    spin.add(spoke);
  }

  // Brake rotor disc (spins with wheel)
  const rotor = new THREE.Mesh(new THREE.CylinderGeometry(rIn * 0.78, rIn * 0.78, 0.035, 20), discMat);
  rotor.rotation.z = Math.PI / 2;
  spin.add(rotor);

  // Non-rotating brake caliper mounted on pivot
  const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.11, rIn * 0.44, rIn * 0.28), caliperMat);
  caliper.position.set(0, 0.05, -rIn * 0.56);
  pivot.add(caliper);

  return { pivot, spin };
}

/**
 * Builds the complete Player Vehicle Rig supporting instant switching between Nissan GT-R R35,
 * BMW X3 M40i, and any imported .GLB / .GLTF CAD car model, with live mirror & cockpit screen textures.
 */
export function createPlayerVehicleRig(
  cockpitCanvasTexture: THREE.CanvasTexture,
  mirrorRenderTexture: THREE.Texture,
): PlayerVehicleRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  const proceduralExterior = new THREE.Group();
  const customGlbHolder = new THREE.Group();
  const interiorGroup = new THREE.Group();
  const steeringWheel = new THREE.Group();

  root.add(bodyGroup);
  bodyGroup.add(proceduralExterior);
  bodyGroup.add(customGlbHolder);
  bodyGroup.add(interiorGroup);

  const leather = createLeatherTextures();
  const carbon = createCarbonTextures();
  const aoTex = createContactShadowTexture();

  // Shared physical automotive paint material (clearcoat + HDRI reflections)
  const paintMat = new THREE.MeshPhysicalMaterial({
    color: CAR_SPECS.gtr.paints[0].hex,
    metalness: 0.68,
    roughness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.85,
  });

  // Real see-through automotive physical glass (interior seats & dash visible from outside!)
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x162430,
    transparent: true,
    opacity: 0.36,
    roughness: 0.04,
    metalness: 0.12,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    envMapIntensity: 2.2,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const trimMat = new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.48, metalness: 0.32 });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xdde3ea, metalness: 0.94, roughness: 0.12, envMapIntensity: 1.8 });
  const carbonMat = new THREE.MeshStandardMaterial({
    map: carbon.map,
    normalMap: carbon.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.28,
    metalness: 0.35,
  });
  const leatherMat = new THREE.MeshStandardMaterial({
    map: leather.map,
    normalMap: leather.normalMap,
    normalScale: new THREE.Vector2(1.3, 1.3),
    roughness: 0.72,
    metalness: 0.08,
  });
  const redStitchMat = new THREE.MeshStandardMaterial({ color: 0xd62424, roughness: 0.55 });

  // Emissive lights (trigger UnrealBloomPass cleanly)
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0x660606,
    emissive: new THREE.Color(0xff1414),
    emissiveIntensity: 0.9,
    roughness: 0.15,
  });
  const reverseLightMat = new THREE.MeshStandardMaterial({
    color: 0xd8dde5,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.0,
    roughness: 0.2,
  });
  const headLightMat = new THREE.MeshStandardMaterial({
    color: 0xf4f8ff,
    emissive: new THREE.Color(0xdcebff),
    emissiveIntensity: 1.4,
    roughness: 0.1,
  });
  const leftIndMat = new THREE.MeshStandardMaterial({
    color: 0x523404,
    emissive: new THREE.Color(0xff9900),
    emissiveIntensity: 0,
    roughness: 0.2,
  });
  const rightIndMat = new THREE.MeshStandardMaterial({
    color: 0x523404,
    emissive: new THREE.Color(0xff9900),
    emissiveIntensity: 0,
    roughness: 0.2,
  });

  // Live Cockpit Screen & Live Mirror Texture Materials
  const cockpitScreenMat = new THREE.MeshStandardMaterial({
    map: cockpitCanvasTexture,
    emissive: new THREE.Color(0xffffff),
    emissiveMap: cockpitCanvasTexture,
    emissiveIntensity: 0.95,
    roughness: 0.22,
  });

  // Horizontally flipped UV texture for realistic mirror reflection
  mirrorRenderTexture.wrapS = THREE.RepeatWrapping;
  mirrorRenderTexture.repeat.x = -1;
  mirrorRenderTexture.offset.x = 1;
  const mirrorMat = new THREE.MeshBasicMaterial({ map: mirrorRenderTexture });

  // Ground contact AO shadow skirt directly beneath car
  const aoShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.65, 5.45),
    new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, opacity: 0.85, depthWrite: false }),
  );
  aoShadow.rotation.x = -Math.PI / 2;
  aoShadow.position.y = 0.04;
  root.add(aoShadow);

  // Dual Headlight SpotLights
  const headSpotL = new THREE.SpotLight(0xeef5ff, 0, 62, Math.PI * 0.22, 0.55, 1.4);
  const headSpotR = new THREE.SpotLight(0xeef5ff, 0, 62, Math.PI * 0.22, 0.55, 1.4);
  const targetL = new THREE.Object3D();
  const targetR = new THREE.Object3D();
  targetL.position.set(-0.65, 0.2, -24);
  targetR.position.set(0.65, 0.2, -24);
  bodyGroup.add(headSpotL, headSpotR, targetL, targetR);
  headSpotL.target = targetL;
  headSpotR.target = targetR;
  headSpotL.position.set(-0.68, 0.72, -2.18);
  headSpotR.position.set(0.68, 0.72, -2.18);

  const wheelPivots: THREE.Group[] = [];
  const wheelSpinGroups: THREE.Group[] = [];
  let customGlbFlipped = false;
  let customGlbActive = false;
  let currentType: CarType = 'gtr';

  function clearGroup(g: THREE.Group): void {
    while (g.children.length > 0) {
      g.remove(g.children[0]);
    }
  }

  /**
   * Constructs the sculpted exterior + matching detailed RHD cockpit + wheels for GT-R R35 or BMW X3.
   */
  function rebuildProceduralVehicle(type: CarType): void {
    clearGroup(proceduralExterior);
    clearGroup(interiorGroup);
    clearGroup(steeringWheel);
    for (const wp of wheelPivots) root.remove(wp);
    wheelPivots.length = 0;
    wheelSpinGroups.length = 0;

    const isGTR = type === 'gtr';

    // 1. Sculpted Lofted Lower & Upper Body Shell
    const stations: ProfileStation[] = isGTR
      ? [
          { z: -2.35, wBot: 0.76, wBelt: 0.80, wRoof: 0.62, yBot: 0.20, yBelt: 0.54, yRoof: 0.58 },
          { z: -2.05, wBot: 0.90, wBelt: 0.94, wRoof: 0.76, yBot: 0.19, yBelt: 0.68, yRoof: 0.72 },
          { z: -1.35, wBot: 0.94, wBelt: 0.96, wRoof: 0.80, yBot: 0.19, yBelt: 0.82, yRoof: 0.86 },
          { z: -0.78, wBot: 0.94, wBelt: 0.95, wRoof: 0.74, yBot: 0.19, yBelt: 0.88, yRoof: 0.92 },
          { z: -0.15, wBot: 0.93, wBelt: 0.95, wRoof: 0.64, yBot: 0.19, yBelt: 0.89, yRoof: 1.35 },
          { z: 0.75,  wBot: 0.95, wBelt: 0.97, wRoof: 0.63, yBot: 0.20, yBelt: 0.92, yRoof: 1.33 },
          { z: 1.55,  wBot: 0.96, wBelt: 0.98, wRoof: 0.74, yBot: 0.22, yBelt: 0.96, yRoof: 1.04 },
          { z: 2.24,  wBot: 0.88, wBelt: 0.92, wRoof: 0.76, yBot: 0.24, yBelt: 0.92, yRoof: 0.96 },
          { z: 2.36,  wBot: 0.74, wBelt: 0.80, wRoof: 0.66, yBot: 0.26, yBelt: 0.86, yRoof: 0.88 },
        ]
      : [
          // BMW X3 M40i Luxury SUV sculpted profile
          { z: -2.36, wBot: 0.80, wBelt: 0.84, wRoof: 0.68, yBot: 0.26, yBelt: 0.78, yRoof: 0.82 },
          { z: -2.02, wBot: 0.93, wBelt: 0.96, wRoof: 0.82, yBot: 0.25, yBelt: 0.94, yRoof: 0.98 },
          { z: -1.15, wBot: 0.96, wBelt: 0.98, wRoof: 0.84, yBot: 0.25, yBelt: 1.04, yRoof: 1.08 },
          { z: -0.58, wBot: 0.96, wBelt: 0.97, wRoof: 0.78, yBot: 0.25, yBelt: 1.08, yRoof: 1.12 },
          { z: 0.05,  wBot: 0.96, wBelt: 0.98, wRoof: 0.72, yBot: 0.25, yBelt: 1.10, yRoof: 1.66 },
          { z: 1.38,  wBot: 0.96, wBelt: 0.98, wRoof: 0.70, yBot: 0.26, yBelt: 1.12, yRoof: 1.63 },
          { z: 2.02,  wBot: 0.94, wBelt: 0.96, wRoof: 0.74, yBot: 0.28, yBelt: 1.10, yRoof: 1.50 },
          { z: 2.34,  wBot: 0.86, wBelt: 0.90, wRoof: 0.76, yBot: 0.30, yBelt: 1.04, yRoof: 1.08 },
        ];

    // Lower painted body split around open cabin tub (front hood/fenders + rear deck + sculpted side doors)
    // so the RHD dashboard, steering wheel & bucket seats are 100% unobstructed in Interior & Outside views!
    const beltY = isGTR ? 0.89 : 1.09;
    const frontStations = stations.slice(0, 4).map((s) => ({
      ...s,
      yRoof: s.yBelt + 0.02,
      wRoof: s.wBelt * 0.92,
    }));
    const frontHull = new THREE.Mesh(buildLoftedBodyGeometry(frontStations, 22), paintMat);
    frontHull.castShadow = true;
    frontHull.receiveShadow = true;
    proceduralExterior.add(frontHull);

    const rearStartIdx = isGTR ? 6 : 6;
    const rearStations = [
      { ...stations[rearStartIdx], z: isGTR ? 1.15 : 1.72, yRoof: stations[rearStartIdx].yBelt + 0.02, wRoof: stations[rearStartIdx].wBelt * 0.90 },
      ...stations.slice(rearStartIdx).map((s) => ({
        ...s,
        yRoof: s.yBelt + 0.02,
        wRoof: s.wBelt * 0.92,
      })),
    ];
    const rearHull = new THREE.Mesh(buildLoftedBodyGeometry(rearStations, 20), paintMat);
    rearHull.castShadow = true;
    rearHull.receiveShadow = true;
    proceduralExterior.add(rearHull);

    // Sculpted Left & Right Outer Door Panels + Side Skirts framing the recessed cockpit tub
    const doorZ0 = isGTR ? -0.82 : -0.62;
    const doorZ1 = isGTR ? 1.22 : 1.76;
    const doorLen = doorZ1 - doorZ0;
    const doorMidZ = (doorZ0 + doorZ1) * 0.5;
    const doorBotY = isGTR ? 0.21 : 0.27;
    const doorH = beltY - doorBotY;
    for (const side of [-1, 1]) {
      const doorOuter = new THREE.Mesh(new THREE.BoxGeometry(0.16, doorH, doorLen), paintMat);
      doorOuter.position.set(side * 0.88, doorBotY + doorH * 0.5, doorMidZ);
      doorOuter.castShadow = true;
      doorOuter.receiveShadow = true;
      proceduralExterior.add(doorOuter);

      const doorInner = new THREE.Mesh(new THREE.BoxGeometry(0.05, doorH * 0.86, doorLen * 0.92), leatherMat);
      doorInner.position.set(side * 0.78, doorBotY + doorH * 0.48, doorMidZ);
      proceduralExterior.add(doorInner);
    }

    // Painted Roof Cap & Exact Point-to-Point Sloped A/B/C Pillars (zero gaps, inward tumblehome!)
    const roofY = isGTR ? 1.34 : 1.65;
    const roofW = isGTR ? 1.24 : 1.40;
    const roofZ0 = isGTR ? -0.18 : -0.12;
    const roofZ1 = isGTR ? 0.88 : 1.64;
    const roofLen = roofZ1 - roofZ0;
    const roofMesh = new THREE.Mesh(new THREE.BoxGeometry(roofW, 0.055, roofLen), paintMat);
    roofMesh.position.set(0, roofY, (roofZ0 + roofZ1) * 0.5);
    roofMesh.castShadow = true;
    proceduralExterior.add(roofMesh);

    const addStrut = (
      p0: [number, number, number],
      p1: [number, number, number],
      wX: number,
      wY: number,
      mat: THREE.Material,
    ) => {
      const v0 = new THREE.Vector3(...p0);
      const v1 = new THREE.Vector3(...p1);
      const len = v0.distanceTo(v1);
      const strut = new THREE.Mesh(new THREE.BoxGeometry(wX, wY, len), mat);
      strut.position.copy(v0).add(v1).multiplyScalar(0.5);
      strut.lookAt(v1);
      strut.castShadow = true;
      proceduralExterior.add(strut);
    };

    const beltHalfW = 0.88;
    const roofHalfW = roofW * 0.5;
    const wsBotZ = isGTR ? -0.78 : -0.58;
    const rearBotZ = isGTR ? 1.54 : 1.98;
    const rearBeltY = isGTR ? 0.96 : 1.12;

    for (const side of [-1, 1]) {
      // Sloped A-pillar connecting cowl corner to roof front corner
      addStrut(
        [side * beltHalfW, beltY, wsBotZ],
        [side * roofHalfW, roofY, roofZ0],
        0.065,
        0.065,
        trimMat,
      );
      // B-pillar leaning cleanly inward from beltline to roof
      addStrut(
        [side * (beltHalfW + 0.01), beltY, 0.34],
        [side * roofHalfW, roofY, 0.36],
        0.055,
        0.10,
        trimMat,
      );
      // Swept C-pillar connecting roof rear corner down to rear haunches
      addStrut(
        [side * roofHalfW, roofY, roofZ1],
        [side * (beltHalfW + 0.01), rearBeltY, rearBotZ],
        0.095,
        0.12,
        paintMat,
      );

      // Sloped Side Translucent Glass leaning inward to match tumblehome
      const dy = roofY - beltY;
      const dx = beltHalfW - roofHalfW;
      const tilt = Math.atan2(dx, dy);
      const sideH = Math.hypot(dx, dy);
      const sideWin = new THREE.Mesh(new THREE.PlaneGeometry(isGTR ? 1.38 : 1.88, sideH), glassMat);
      sideWin.position.set(side * ((beltHalfW + roofHalfW) * 0.5), (beltY + roofY) * 0.5, isGTR ? 0.30 : 0.72);
      sideWin.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      sideWin.rotation.order = 'YXZ';
      sideWin.rotation.x = -tilt;
      proceduralExterior.add(sideWin);
    }

    // Flush Sloped Windshield & Rear Fastback Glass (oriented exactly between beltline & roof!)
    {
      const wsDy = roofY - beltY;
      const wsDz = roofZ0 - wsBotZ;
      const wsLen = Math.hypot(wsDy, wsDz);
      const windshield = new THREE.Mesh(new THREE.PlaneGeometry(roofW + 0.36, wsLen), glassMat);
      windshield.position.set(0, (beltY + roofY) * 0.5, (wsBotZ + roofZ0) * 0.5);
      windshield.rotation.x = -Math.atan2(wsDz, wsDy);
      proceduralExterior.add(windshield);

      const rgDy = roofY - rearBeltY;
      const rgDz = rearBotZ - roofZ1;
      const rgLen = Math.hypot(rgDy, rgDz);
      const rearGlass = new THREE.Mesh(new THREE.PlaneGeometry(roofW + 0.34, rgLen), glassMat);
      rearGlass.position.set(0, (rearBeltY + roofY) * 0.5, (roofZ1 + rearBotZ) * 0.5);
      rearGlass.rotation.x = Math.atan2(rgDz, rgDy);
      proceduralExterior.add(rearGlass);
    }

    // Recessed Dark Wheel Wells so tires sit deeply inside the fenders
    const wheelZ = isGTR ? [-1.42, 1.40] : [-1.44, 1.42];
    const wellGeo = new THREE.CylinderGeometry(isGTR ? 0.41 : 0.46, isGTR ? 0.41 : 0.46, 0.34, 18);
    wellGeo.rotateZ(Math.PI / 2);
    for (const wz of wheelZ) {
      for (const sx of [-0.82, 0.82]) {
        const well = new THREE.Mesh(wellGeo, trimMat);
        well.position.set(sx, isGTR ? 0.37 : 0.42, wz);
        proceduralExterior.add(well);
      }
    }

    // 2. Signature Front Fascia, Grilles, Headlights & Rear Styling
    if (isGTR) {
      // GT-R R35 Aggressive V-Motion Grille + Carbon Front Splitter
      const grille = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.34, 0.12), trimMat);
      grille.position.set(0, 0.44, -2.31);
      proceduralExterior.add(grille);

      const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.04, 0.14), chromeMat);
      vBar.position.set(0, 0.56, -2.32);
      proceduralExterior.add(vBar);

      const gtrBadge = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.04), redStitchMat);
      gtrBadge.position.set(-0.28, 0.48, -2.36);
      proceduralExterior.add(gtrBadge);

      const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.06, 0.42), carbonMat);
      splitter.position.set(0, 0.19, -2.22);
      proceduralExterior.add(splitter);

      // Hood NACA ducts
      for (const sx of [-0.36, 0.36]) {
        const duct = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.025, 0.32), trimMat);
        duct.position.set(sx, 0.82, -1.35);
        proceduralExterior.add(duct);
      }

      // Swept GT-R LED Headlights + Amber Side Indicators
      for (const side of [-1, 1]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.12, 0.38), headLightMat);
        hl.position.set(side * 0.72, 0.65, -2.06);
        hl.rotation.y = side * 0.28;
        hl.rotation.x = 0.22;
        proceduralExterior.add(hl);

        const ind = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.06, 0.18), side < 0 ? leftIndMat : rightIndMat);
        ind.position.set(side * 0.90, 0.58, -1.96);
        proceduralExterior.add(ind);
      }

      // Iconic GT-R R35 4-Ring Circular LED Taillights
      const ringOffsets = [
        [-0.64, 0.12],
        [-0.36, 0.095],
        [0.36, 0.095],
        [0.64, 0.12],
      ];
      for (const [rx, rad] of ringOffsets) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.024, 10, 22), brakeLightMat);
        ring.position.set(rx, 0.80, 2.34);
        proceduralExterior.add(ring);

        const center = new THREE.Mesh(new THREE.CircleGeometry(rad * 0.55, 14), trimMat);
        center.position.set(rx, 0.80, 2.33);
        proceduralExterior.add(center);
      }

      // Reverse white strips
      for (const sx of [-0.36, 0.36]) {
        const rev = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.04), reverseLightMat);
        rev.position.set(sx, 0.66, 2.35);
        proceduralExterior.add(rev);
      }

      // Carbon Rear Wing + Twin Sculpted Pylons + Rear Diffuser + Quad Titanium Exhausts
      const wing = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.055, 0.28), carbonMat);
      wing.position.set(0, 1.15, 2.08);
      wing.rotation.x = 0.08;
      wing.castShadow = true;
      proceduralExterior.add(wing);

      for (const sx of [-0.56, 0.56]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.24, 0.22), paintMat);
        pylon.position.set(sx, 1.02, 2.04);
        proceduralExterior.add(pylon);
      }

      const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.74, 0.22, 0.25), carbonMat);
      diffuser.position.set(0, 0.32, 2.26);
      proceduralExterior.add(diffuser);

      for (const ex of [-0.66, -0.48, 0.48, 0.66]) {
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.062, 0.26, 14), chromeMat);
        pipe.rotation.x = Math.PI / 2;
        pipe.position.set(ex, 0.31, 2.34);
        proceduralExterior.add(pipe);
      }
    } else {
      // BMW X3 M40i Signature Twin Kidney Grille with Chrome Surround
      for (const sx of [-0.24, 0.24]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.08), chromeMat);
        frame.position.set(sx, 0.72, -2.34);
        proceduralExterior.add(frame);
        const slats = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.29, 0.10), trimMat);
        slats.position.set(sx, 0.72, -2.35);
        proceduralExterior.add(slats);
      }

      // BMW Angel-Eye Twin LED Headlights
      for (const side of [-1, 1]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.15, 0.26), headLightMat);
        hl.position.set(side * 0.68, 0.80, -2.20);
        hl.rotation.y = side * 0.2;
        proceduralExterior.add(hl);

        const ind = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.18), side < 0 ? leftIndMat : rightIndMat);
        ind.position.set(side * 0.90, 0.78, -2.08);
        proceduralExterior.add(ind);
      }

      // Roof Rails & Rear Roof Spoiler
      for (const sx of [-0.60, 0.60]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.06, 1.62), chromeMat);
        rail.position.set(sx, 1.70, 0.76);
        proceduralExterior.add(rail);
      }
      const suvSpoiler = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.08, 0.24), paintMat);
      suvSpoiler.position.set(0, 1.63, 1.84);
      proceduralExterior.add(suvSpoiler);

      // Iconic 3D L-Shaped BMW Taillights
      for (const side of [-1, 1]) {
        const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.09, 0.08), brakeLightMat);
        hBar.position.set(side * 0.62, 1.02, 2.34);
        proceduralExterior.add(hBar);
        const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.22, 0.08), brakeLightMat);
        vBar.position.set(side * 0.84, 1.09, 2.34);
        proceduralExterior.add(vBar);

        const rev = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.06), reverseLightMat);
        rev.position.set(side * 0.56, 0.94, 2.35);
        proceduralExterior.add(rev);

        // Dual Trapezoidal M40i Exhaust Tips
        const pipe = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.11, 0.18), chromeMat);
        pipe.position.set(side * 0.62, 0.36, 2.32);
        proceduralExterior.add(pipe);
      }

      // Brushed Silver Skid Plates
      const skidR = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.14, 0.12), chromeMat);
      skidR.position.set(0, 0.34, 2.32);
      proceduralExterior.add(skidR);
    }

    // Crisp Hong Kong Front (White) & Rear (Yellow) License Plates
    const plateStr = isGTR ? 'GTR 35' : 'BM 8833';
    const frontPlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.13),
      new THREE.MeshBasicMaterial({ map: createLicensePlateTexture(plateStr, false) }),
    );
    frontPlate.position.set(0, isGTR ? 0.34 : 0.48, -2.375);
    frontPlate.rotation.y = Math.PI;
    proceduralExterior.add(frontPlate);

    const rearPlate = new THREE.Mesh(
      new THREE.PlaneGeometry(0.52, 0.13),
      new THREE.MeshBasicMaterial({ map: createLicensePlateTexture(plateStr, true) }),
    );
    rearPlate.position.set(0, isGTR ? 0.54 : 0.72, 2.375);
    proceduralExterior.add(rearPlate);

    // Side Wing Mirror Housings with LIVE WebGLRenderTarget Glass!
    const mirrorY = isGTR ? 0.96 : 1.18;
    const mirrorZ = isGTR ? -0.46 : -0.40;
    for (const side of [-1, 1]) {
      const mGroup = new THREE.Group();
      mGroup.position.set(side * 1.03, mirrorY, mirrorZ);

      const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.06), trimMat);
      stalk.position.set(-side * 0.08, -0.04, 0);
      mGroup.add(stalk);

      const shell = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.13, 0.14), paintMat);
      shell.castShadow = true;
      mGroup.add(shell);

      // Live rendered mirror glass facing the driver (+Z)
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.20, 0.105), mirrorMat);
      glass.position.set(0, 0, 0.073);
      mGroup.add(glass);

      proceduralExterior.add(mGroup);
    }

    // 3. Detailed Right-Hand Drive (RHD) 3D Cockpit Interior (visible in both Interior & through glass in Outside!)
    const floorY = isGTR ? 0.34 : 0.54;
    const dashY = isGTR ? 0.80 : 1.02;

    // Cabin Floor & Center Tunnel
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.06, 2.0), trimMat);
    floor.position.set(0, floorY, 0.25);
    interiorGroup.add(floor);

    const tunnel = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.34, 1.48), carbonMat);
    tunnel.position.set(0, floorY + 0.18, 0.05);
    interiorGroup.add(tunnel);

    // Perforated Leather Dashboard (positioned cleanly behind z = -0.48 so screens are never occluded!)
    const dashMain = new THREE.Mesh(new THREE.BoxGeometry(1.64, 0.26, 0.42), leatherMat);
    dashMain.position.set(0, dashY, -0.68);
    interiorGroup.add(dashMain);

    // Red contrast stitch trim strip neatly along lower edge of dashboard (never crosses gauge screen!)
    const stitchStrip = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.018, 0.025), isGTR ? redStitchMat : chromeMat);
    stitchStrip.position.set(0, dashY - 0.068, -0.472);
    interiorGroup.add(stitchStrip);

    // Open-Front Binnacle Hood Arch above the RHD Driver Gauge Cluster (x = +0.36)
    const hoodTop = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.035, 0.24), leatherMat);
    hoodTop.position.set(0.36, dashY + 0.20, -0.58);
    interiorGroup.add(hoodTop);

    // Live 1024x256 Digital Instrument Cluster + Center 3D GPS Screen (clear unobstructed Z = -0.455)
    const clusterScreen = new THREE.Mesh(new THREE.PlaneGeometry(1.02, 0.23), cockpitScreenMat);
    clusterScreen.position.set(0.18, dashY + 0.065, -0.455);
    interiorGroup.add(clusterScreen);

    // Interior Overhead Rearview Mirror (also mapped to LIVE WebGLRenderTarget!)
    const rearMirrorCase = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.04), trimMat);
    rearMirrorCase.position.set(0, roofY - 0.12, -0.34);
    interiorGroup.add(rearMirrorCase);
    const rearMirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.255, 0.062), mirrorMat);
    rearMirrorGlass.position.set(0, roofY - 0.12, -0.318);
    interiorGroup.add(rearMirrorGlass);

    // Gear Shifter & Sport Paddle Assembly
    const shifter = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.018, 0.16, 10), chromeMat);
    shifter.position.set(0, floorY + 0.42, -0.18);
    shifter.rotation.x = -0.15;
    interiorGroup.add(shifter);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 10), leatherMat);
    knob.position.set(0, floorY + 0.50, -0.20);
    interiorGroup.add(knob);

    // Sculpted Left & Right Sport Bucket Seats (RHD Driver on +X!)
    for (const sx of [-0.40, 0.40]) {
      const seat = new THREE.Group();
      seat.position.set(sx, floorY + 0.12, 0.36);

      const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.11, 0.48), leatherMat);
      seat.add(cushion);

      const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.62, 0.11), leatherMat);
      backrest.position.set(0, 0.34, 0.22);
      backrest.rotation.x = -0.18;
      seat.add(backrest);

      // Sport side bolsters
      for (const bx of [-0.22, 0.22]) {
        const bolster = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.50, 0.14), isGTR ? redStitchMat : leatherMat);
        bolster.position.set(bx, 0.30, 0.18);
        bolster.rotation.x = -0.18;
        seat.add(bolster);
      }

      const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.10), leatherMat);
      headrest.position.set(0, 0.72, 0.29);
      seat.add(headrest);

      interiorGroup.add(seat);
    }

    // Right-Hand Drive (RHD) Perforated Leather Sport Steering Wheel (x = +0.36)
    steeringWheel.position.set(0.36, dashY + 0.01, -0.22);
    steeringWheel.rotation.x = -0.32;

    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.165, 0.022, 12, 32), leatherMat);
    steeringWheel.add(rim);

    // 12 o'clock GT-R Red Race Center Marker / BMW M-Blue Marker
    const marker = new THREE.Mesh(
      new THREE.TorusGeometry(0.165, 0.024, 8, 8, 0.22),
      isGTR ? redStitchMat : new THREE.MeshStandardMaterial({ color: 0x1668ff, roughness: 0.4 }),
    );
    marker.rotation.z = Math.PI * 0.5 - 0.11;
    steeringWheel.add(marker);

    // Center hub + 3 metallic spokes + multifunction steering buttons (IMG_4816 detail!)
    const hubBoss = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.062, 0.045, 18), leatherMat);
    hubBoss.rotation.x = Math.PI / 2;
    steeringWheel.add(hubBoss);

    const emblem = new THREE.Mesh(
      new THREE.CircleGeometry(0.024, 16),
      new THREE.MeshBasicMaterial({ color: isGTR ? 0xe62020 : 0x2080ff }),
    );
    emblem.position.z = 0.025;
    steeringWheel.add(emblem);

    for (const [sx, sy, rw, rh] of [
      [-0.095, 0.0, 0.11, 0.034],
      [0.095, 0.0, 0.11, 0.034],
      [0, -0.095, 0.042, 0.11],
    ]) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(rw, rh, 0.018), chromeMat);
      spoke.position.set(sx, sy, -0.004);
      steeringWheel.add(spoke);
    }

    // Illuminated spoke cruise/audio buttons
    const btnMat = new THREE.MeshStandardMaterial({ color: 0x1e222a, emissive: new THREE.Color(0x5ab0ff), emissiveIntensity: 0.4 });
    for (const sx of [-0.095, 0.095]) {
      const btn = new THREE.Mesh(new THREE.BoxGeometry(0.046, 0.028, 0.016), btnMat);
      btn.position.set(sx, 0.005, 0.008);
      steeringWheel.add(btn);
    }

    interiorGroup.add(steeringWheel);

    // 4. Four Independently Rotating & Front-Steering Wheels
    const wheelRadius = CAR_SPECS[type].wheelRadius;
    const wheelWidth = isGTR ? 0.30 : 0.28;
    const trackX = isGTR ? 0.88 : 0.90;
    const wheelPos: [number, number][] = [
      [-trackX, wheelZ[0]], // FL
      [trackX, wheelZ[0]],  // FR
      [-trackX, wheelZ[1]], // RL
      [trackX, wheelZ[1]],  // RR
    ];

    for (const [wx, wz] of wheelPos) {
      const { pivot, spin } = buildDetailedWheel(wheelRadius, wheelWidth, isGTR);
      pivot.position.set(wx, wheelRadius, wz);
      root.add(pivot);
      wheelPivots.push(pivot);
      wheelSpinGroups.push(spin);
    }
  }

  rebuildProceduralVehicle('gtr');

  // Three.js GLTFLoader + DRACOLoader for real CAD .glb / .gltf car models
  const gltfLoader = new GLTFLoader();
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  gltfLoader.setDRACOLoader(dracoLoader);

  async function loadCustomGLB(file: File): Promise<string> {
    const url = URL.createObjectURL(file);
    try {
      const gltf = await gltfLoader.loadAsync(url);
      clearGroup(customGlbHolder);

      const model = gltf.scene;
      // Compute bounding box, auto-scale to authentic ~4.72m car length, ground cleanly on y=0
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      const maxHorizontal = Math.max(size.x, size.z) || 1;
      const scale = 4.72 / maxHorizontal;
      model.scale.setScalar(scale);

      // If model's longest horizontal axis is X instead of Z, rotate 90°
      if (size.x > size.z * 1.12) {
        model.rotation.y = Math.PI / 2;
      }

      const scaledBox = new THREE.Box3().setFromObject(model);
      const scaledCenter = new THREE.Vector3();
      scaledBox.getCenter(scaledCenter);
      model.position.x -= scaledCenter.x;
      model.position.z -= scaledCenter.z;
      model.position.y -= scaledBox.min.y;

      model.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) {
            if (m && 'envMapIntensity' in m) {
              (m as THREE.MeshStandardMaterial).envMapIntensity = 1.55;
            }
          }
        }
      });

      customGlbHolder.add(model);
      customGlbFlipped = false;
      customGlbHolder.rotation.y = 0;
      customGlbActive = true;
      proceduralExterior.visible = false;
      for (const wp of wheelPivots) wp.visible = false;

      return file.name;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function flipCustomGLB(): void {
    if (!customGlbActive) return;
    customGlbFlipped = !customGlbFlipped;
    customGlbHolder.rotation.y = customGlbFlipped ? Math.PI : 0;
  }

  function clearCustomGLB(): void {
    clearGroup(customGlbHolder);
    customGlbActive = false;
    proceduralExterior.visible = true;
    for (const wp of wheelPivots) wp.visible = true;
  }

  return {
    root,
    bodyGroup,
    proceduralExterior,
    customGlbHolder,
    interiorGroup,
    steeringWheel,
    wheelPivots,
    wheelSpinGroups,
    paintMat,
    brakeLightMat,
    reverseLightMat,
    headLightMat,
    leftIndMat,
    rightIndMat,
    headSpotL,
    headSpotR,
    cockpitScreenMat,
    mirrorMat,
    setCarType: (type: CarType, paintIdx: number) => {
      currentType = type;
      clearCustomGLB();
      rebuildProceduralVehicle(type);
      const p = CAR_SPECS[type].paints[paintIdx] ?? CAR_SPECS[type].paints[0];
      paintMat.color.setHex(p.hex);
    },
    setPaint: (hex: number) => {
      paintMat.color.setHex(hex);
    },
    loadCustomGLB,
    flipCustomGLB,
    clearCustomGLB,
    hasCustomGLB: () => customGlbActive,
    updateVisuals: (state: SimState, _dt: number) => {
      root.position.set(state.x, state.y, state.z);
      root.rotation.y = state.yaw;

      // Dynamic suspension body pitch & roll
      bodyGroup.rotation.x = state.pitch;
      bodyGroup.rotation.z = state.roll;

      // Steering wheel & 4 physical wheels animation
      steeringWheel.rotation.z = state.steerAngle * 2.8;
      if (wheelPivots.length === 4) {
        wheelPivots[0].rotation.y = state.steerAngle;
        wheelPivots[1].rotation.y = state.steerAngle;
        for (let i = 0; i < 4; i++) {
          wheelSpinGroups[i].rotation.x = -state.wheelSpin;
        }
      }

      // Strict daylight lighting: no unrequested vehicle emitters in daylight unless user presses L or brakes
      const isDay = state.lightPreset === 'day';
      const headOn = state.headlights || !isDay;
      brakeLightMat.emissiveIntensity = state.braking ? (isDay ? 1.2 : 3.8) : headOn ? 1.2 : 0.0;
      reverseLightMat.emissiveIntensity = state.reversing ? (isDay ? 0.9 : 2.8) : 0.0;
      headLightMat.emissiveIntensity = headOn ? 3.0 : 0.0;
      const spotPower = state.lightPreset === 'night' && headOn ? 95 : state.lightPreset === 'sunset' && headOn ? 42 : 0;
      headSpotL.intensity = spotPower;
      headSpotR.intensity = spotPower;

      const blink = Math.floor(state.simTime * 2.4) % 2 === 0;
      leftIndMat.emissiveIntensity = state.signalLeft && blink ? (isDay ? 1.3 : 3.2) : 0;
      rightIndMat.emissiveIntensity = state.signalRight && blink ? (isDay ? 1.3 : 3.2) : 0;

      // Keep interior roof/hood crisp in Interior mode (if custom GLB is loaded, hide GLB inside cockpit so camera isn't blocked)
      if (customGlbActive) {
        customGlbHolder.visible = state.camMode === 'outside';
      }
      void currentType;
    },
  };
}

/**
 * Builds realistic Hong Kong AI Traffic vehicles:
 * - Iconic HK Red Urban Taxis (crimson clearcoat + silver metallic roof)
 * - Iconic KMB Double-Decker Buses (champagne gold/red livery + glossy panoramic glass)
 * - Authentic Hong Kong 19-seat Green & Red Minibuses (專線小巴 / 紅色小巴)
 * - Sleek Urban Clearcoat Sedans
 */
export function spawnAITraffic(
  scene: THREE.Scene,
  count: number,
  startX = 0,
  startZ = 0,
): AICarAgent[] {
  const agents: AICarAgent[] = [];
  const aoTex = createContactShadowTexture();
  const aoMat = new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, opacity: 0.72, depthWrite: false });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x162430,
    roughness: 0.05,
    metalness: 0.45,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 2.35,
  });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x181a1f, roughness: 0.85 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd0d7e0, metalness: 0.92, roughness: 0.16, envMapIntensity: 2.1 });
  const headMat = new THREE.MeshPhysicalMaterial({
    color: 0xe6eef8,
    metalness: 0.75,
    roughness: 0.08,
    clearcoat: 1.0,
    envMapIntensity: 2.2,
  });

  const sedanColors = [0x1c2838, 0xdce2ea, 0x3b424c, 0x123a63, 0x6b2025];

  function createAIMesh(
    type: AICarAgent['type'],
    idx: number,
  ): { mesh: THREE.Group; brakeMat: THREE.MeshStandardMaterial } {
    const g = new THREE.Group();
    const brakeMat = new THREE.MeshStandardMaterial({
      color: 0x680a0a,
      emissive: new THREE.Color(0xff1414),
      emissiveIntensity: 0.0,
      roughness: 0.16,
      metalness: 0.25,
    });

    if (type === 'bus') {
      // Iconic KMB Hong Kong Double-Decker Bus (11.4m long, 4.1m tall)
      const kmbBody = new THREE.MeshPhysicalMaterial({
        color: idx % 2 === 0 ? 0xd0a860 : 0xc82428,
        metalness: 0.48,
        roughness: 0.20,
        clearcoat: 0.92,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.9,
      });
      const lower = new THREE.Mesh(new THREE.BoxGeometry(2.55, 1.85, 10.6), kmbBody);
      lower.position.y = 1.32;
      lower.castShadow = true;
      g.add(lower);

      const upper = new THREE.Mesh(new THREE.BoxGeometry(2.52, 1.72, 10.5), kmbBody);
      upper.position.y = 3.12;
      upper.castShadow = true;
      g.add(upper);

      const winL = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.85, 9.6), glassMat);
      winL.position.y = 1.56;
      g.add(winL);
      const winU = new THREE.Mesh(new THREE.BoxGeometry(2.56, 0.96, 9.8), glassMat);
      winU.position.y = 3.22;
      g.add(winU);

      const led = new THREE.Mesh(
        new THREE.PlaneGeometry(1.7, 0.34),
        new THREE.MeshStandardMaterial({ color: 0xd49622, roughness: 0.25, metalness: 0.15 }),
      );
      led.position.set(0, 2.26, -5.31);
      led.rotation.y = Math.PI;
      g.add(led);

      for (const sx of [-0.95, 0.95]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.08), headMat);
        hl.position.set(sx, 0.85, -5.31);
        g.add(hl);
        const tl = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.38, 0.08), brakeMat);
        tl.position.set(sx, 1.05, 5.31);
        g.add(tl);
      }

      const wGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.32, 14);
      wGeo.rotateZ(Math.PI / 2);
      for (const wz of [-3.3, 1.8, 3.2]) {
        for (const sx of [-1.18, 1.18]) {
          const w = new THREE.Mesh(wGeo, wheelMat);
          w.position.set(sx, 0.48, wz);
          g.add(w);
        }
      }

      const ao = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 11.4), aoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.y = 0.04;
      g.add(ao);
    } else if (type === 'minibus_green' || type === 'minibus_red') {
      // Authentic Hong Kong 19-seat Public Light Bus (Cream body + Emerald Green or Crimson Red roof)
      const isGreen = type === 'minibus_green';
      const creamMat = new THREE.MeshPhysicalMaterial({
        color: 0xf4ecd0,
        metalness: 0.25,
        roughness: 0.22,
        clearcoat: 0.85,
        envMapIntensity: 1.75,
      });
      const capMat = new THREE.MeshPhysicalMaterial({
        color: isGreen ? 0x0e6b3d : 0xc81e28,
        metalness: 0.35,
        roughness: 0.22,
        clearcoat: 0.85,
      });
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.08, 1.48, 6.4), creamMat);
      body.position.y = 1.12;
      body.castShadow = true;
      g.add(body);

      const roofCap = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.56, 6.1), capMat);
      roofCap.position.y = 2.12;
      roofCap.castShadow = true;
      g.add(roofCap);

      // Side & front panoramic windows
      const win = new THREE.Mesh(new THREE.BoxGeometry(2.11, 0.72, 5.7), glassMat);
      win.position.y = 1.54;
      g.add(win);

      // Authentic green/red destination stripe along waist
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.14, 6.42), capMat);
      stripe.position.y = 0.96;
      g.add(stripe);

      for (const sx of [-0.74, 0.74]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.14, 0.08), headMat);
        hl.position.set(sx, 0.74, -3.21);
        g.add(hl);
        const tl = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 0.08), brakeMat);
        tl.position.set(sx, 0.82, 3.21);
        g.add(tl);
      }

      const wGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 12);
      wGeo.rotateZ(Math.PI / 2);
      for (const wz of [-2.0, 1.9]) {
        for (const sx of [-0.94, 0.94]) {
          const w = new THREE.Mesh(wGeo, wheelMat);
          w.position.set(sx, 0.36, wz);
          g.add(w);
        }
      }

      const ao = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 7.0), aoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.y = 0.04;
      g.add(ao);
    } else {
      const isTaxi = type === 'taxi';
      const bodyMat = new THREE.MeshPhysicalMaterial({
        color: isTaxi ? 0xc81622 : sedanColors[idx % sedanColors.length],
        metalness: 0.62,
        roughness: 0.15,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 2.05,
      });
      const roofMat = isTaxi
        ? new THREE.MeshPhysicalMaterial({
            color: 0xdce2e8,
            metalness: 0.78,
            roughness: 0.16,
            clearcoat: 1.0,
            envMapIntensity: 2.1,
          })
        : bodyMat;

      const lower = new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.64, 4.52), bodyMat);
      lower.position.y = 0.60;
      lower.castShadow = true;
      g.add(lower);

      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.54, 2.25), glassMat);
      cabin.position.set(0, 1.14, 0.18);
      g.add(cabin);

      const roof = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.07, 1.88), roofMat);
      roof.position.set(0, 1.43, 0.18);
      roof.castShadow = true;
      g.add(roof);

      if (isTaxi) {
        const dome = new THREE.Mesh(
          new THREE.BoxGeometry(0.46, 0.16, 0.20),
          new THREE.MeshPhysicalMaterial({ color: 0xf4f6f8, roughness: 0.18, clearcoat: 0.9, envMapIntensity: 1.8 }),
        );
        dome.position.set(0, 1.54, 0.02);
        g.add(dome);
      }

      for (const sx of [-0.66, 0.66]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.14, 0.08), headMat);
        hl.position.set(sx, 0.66, -2.27);
        g.add(hl);
        const tl = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.16, 0.08), brakeMat);
        tl.position.set(sx, 0.72, 2.27);
        g.add(tl);
      }

      const wGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 14);
      wGeo.rotateZ(Math.PI / 2);
      const rGeo = new THREE.CylinderGeometry(0.20, 0.20, 0.25, 10);
      rGeo.rotateZ(Math.PI / 2);
      for (const wz of [-1.35, 1.35]) {
        for (const sx of [-0.84, 0.84]) {
          const w = new THREE.Mesh(wGeo, wheelMat);
          w.position.set(sx, 0.33, wz);
          g.add(w);
          const r = new THREE.Mesh(rGeo, rimMat);
          r.position.set(sx, 0.33, wz);
          g.add(r);
        }
      }

      const ao = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 5.0), aoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.y = 0.04;
      g.add(ao);
    }

    return { mesh: g, brakeMat };
  }

  function cruiseSpeedForRoad(type: AICarAgent['type'], speedLimitKmh: number, seed: number): number {
    // Statutory Hong Kong speed limits converted to m/s (buses capped at 70 km/h per HK regulations)
    const effectiveKmh = type === 'bus' ? Math.min(speedLimitKmh, 70) : speedLimitKmh;
    const baseMs = effectiveKmh / 3.6;
    const factor =
      type === 'bus'
        ? 0.78 + (seed % 3) * 0.04
        : type === 'minibus_red' || type === 'minibus_green'
          ? 0.88 + (seed % 3) * 0.03
          : 0.84 + (seed % 4) * 0.035;
    return baseMs * factor;
  }

  const majorRoads = MAJOR_ROADS.filter((r) => r.pts.length >= 2);

  function assignAgentToRoad(
    agent: AICarAgent,
    roadIdx: number,
    segIdx: number,
    tFrac: number,
    seed: number,
  ): void {
    const road = majorRoads[roadIdx];
    // Never reverse one-way roads or clockwise Hong Kong roundabouts!
    const reverseDir = road.oneWay || road.isRoundabout ? false : (seed & 1) === 1;
    const pts = reverseDir ? [...road.pts].reverse() : [...road.pts];
    const elevations = road.elevations
      ? reverseDir
        ? [...road.elevations].reverse()
        : [...road.elevations]
      : undefined;

    const cum: number[] = [0];
    let totalLen = 0;
    for (let k = 0; k < pts.length - 1; k++) {
      totalLen += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
      cum.push(totalLen);
    }

    const mappedSeg = reverseDir ? Math.max(0, pts.length - 2 - segIdx) : segIdx;
    const segStart = cum[mappedSeg] ?? 0;
    const segEnd = cum[mappedSeg + 1] ?? totalLen;
    const s = segStart + (segEnd - segStart) * tFrac;

    agent.roadId = road.id;
    agent.pts = pts;
    agent.elevations = elevations;
    agent.cum = cum;
    agent.totalLen = Math.max(10, totalLen);
    agent.s = Math.max(2, Math.min(agent.totalLen - 2, s));
    agent.speedLimit = road.speedLimit;
    agent.isOneWay = Boolean(road.oneWay);
    agent.isRoundabout = Boolean(road.isRoundabout);

    // Strictly Hong Kong Left-Hand Traffic (LHT):
    // - On roundabouts: circulate clockwise in outer/inner lanes
    // - On dual carriageways with central concrete/greenery medians: stay strictly clear of ±0.85m median!
    if (road.isRoundabout) {
      agent.lane = (seed % 2 === 0 ? -1 : 1) * road.width * 0.22;
    } else if (agent.type === 'bus') {
      agent.lane = road.width * 0.31;
    } else if (road.hasMedian || road.elevated) {
      agent.lane = Math.max(3.1, road.width * (seed % 3 === 0 ? 0.21 : 0.32));
    } else {
      agent.lane = road.width * (seed % 3 === 0 ? 0.18 : 0.29);
    }

    agent.maxSpeed = cruiseSpeedForRoad(agent.type, road.speedLimit, seed);
    agent.speed = agent.maxSpeed * 0.78;
  }

  function assignAgentNear(
    agent: AICarAgent,
    refX: number,
    refZ: number,
    seed: number,
    minDist = 80,
    maxDist = 360,
  ): void {
    const cands: { roadIdx: number; segIdx: number; t: number }[] = [];
    for (let ri = 0; ri < majorRoads.length; ri++) {
      const road = majorRoads[ri];
      for (let si = 0; si < road.pts.length - 1; si++) {
        const mx = (road.pts[si][0] + road.pts[si + 1][0]) * 0.5;
        const mz = (road.pts[si][1] + road.pts[si + 1][1]) * 0.5;
        const d = Math.hypot(mx - refX, mz - refZ);
        if (d >= minDist && d <= maxDist) {
          cands.push({ roadIdx: ri, segIdx: si, t: 0.25 + ((seed * 37) % 50) / 100 });
        }
      }
    }

    const pick =
      cands.length > 0
        ? cands[Math.abs(seed) % cands.length]
        : { roadIdx: Math.abs(seed) % majorRoads.length, segIdx: 0, t: 0.35 };
    assignAgentToRoad(agent, pick.roadIdx, pick.segIdx, pick.t, seed);
  }

  for (let i = 0; i < count; i++) {
    const type: AICarAgent['type'] =
      i % 6 === 0
        ? 'bus'
        : i % 6 === 1
          ? 'minibus_green'
          : i % 6 === 4
            ? 'minibus_red'
            : i % 2 === 0
              ? 'taxi'
              : 'sedan';
    const { mesh, brakeMat } = createAIMesh(type, i);
    scene.add(mesh);

    const agent: AICarAgent = {
      type,
      mesh,
      brakeLights: [brakeMat],
      roadId: '',
      pts: [],
      cum: [0],
      totalLen: 100,
      s: 0,
      lane: 4,
      x: startX,
      y: 0.055,
      z: startZ,
      yaw: 0,
      speed: 10.0,
      maxSpeed: 12.5,
      speedLimit: 50,
      isOneWay: false,
      isRoundabout: false,
      braking: false,
    };
    assignAgentNear(agent, startX, startZ, i * 17 + 3, 55, 420);
    agents.push(agent);
  }

  return agents;
}

let respawnCounter = 1;

function respawnAgentNearPlayer(a: AICarAgent, playerX: number, playerZ: number): void {
  const majorRoads = MAJOR_ROADS;
  const cands: { roadIdx: number; segIdx: number }[] = [];
  for (let ri = 0; ri < majorRoads.length; ri++) {
    const road = majorRoads[ri];
    for (let si = 0; si < road.pts.length - 1; si++) {
      const mx = (road.pts[si][0] + road.pts[si + 1][0]) * 0.5;
      const mz = (road.pts[si][1] + road.pts[si + 1][1]) * 0.5;
      const d = Math.hypot(mx - playerX, mz - playerZ);
      if (d >= 120 && d <= 360) {
        cands.push({ roadIdx: ri, segIdx: si });
      }
    }
  }
  if (cands.length === 0) {
    a.s = 2;
    return;
  }
  const seed = respawnCounter++;
  const pick = cands[seed % cands.length];
  const road = majorRoads[pick.roadIdx];
  const reverseDir = road.oneWay || road.isRoundabout ? false : (seed & 1) === 1;
  const pts = reverseDir ? [...road.pts].reverse() : [...road.pts];
  const elevations = road.elevations
    ? reverseDir
      ? [...road.elevations].reverse()
      : [...road.elevations]
    : undefined;

  const cum: number[] = [0];
  let totalLen = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    totalLen += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
    cum.push(totalLen);
  }

  const mappedSeg = reverseDir ? Math.max(0, pts.length - 2 - pick.segIdx) : pick.segIdx;
  const segStart = cum[mappedSeg] ?? 0;
  const segEnd = cum[mappedSeg + 1] ?? totalLen;

  a.roadId = road.id;
  a.pts = pts;
  a.elevations = elevations;
  a.cum = cum;
  a.totalLen = Math.max(10, totalLen);
  a.s = segStart + (segEnd - segStart) * (0.2 + ((seed * 29) % 60) / 100);
  a.speedLimit = road.speedLimit;
  a.isOneWay = Boolean(road.oneWay);
  a.isRoundabout = Boolean(road.isRoundabout);

  if (road.isRoundabout) {
    a.lane = (seed % 2 === 0 ? -1 : 1) * road.width * 0.22;
  } else if (a.type === 'bus') {
    a.lane = road.width * 0.31;
  } else if (road.hasMedian || road.elevated) {
    a.lane = Math.max(3.1, road.width * (seed % 3 === 0 ? 0.21 : 0.32));
  } else {
    a.lane = road.width * (seed % 3 === 0 ? 0.18 : 0.29);
  }

  const effectiveKmh = a.type === 'bus' ? Math.min(road.speedLimit, 70) : road.speedLimit;
  a.maxSpeed = (effectiveKmh / 3.6) * (a.type === 'bus' ? 0.82 : 0.88 + (seed % 3) * 0.03);
  a.speed = a.maxSpeed * 0.72;
}

/**
 * Updates AI Hong Kong taxis, KMB double-decker buses, green/red minibuses, and sedans along real
 * Kowloon polylines, clockwise roundabouts, and grade-separated flyovers in strict Left-Hand Traffic (LHT),
 * honoring statutory 50 / 70 / 80 km/h speed limit zones and angled HK traffic signals.
 */
export function updateAITraffic(
  agents: AICarAgent[],
  dt: number,
  trafficLights: TrafficLightController[],
  playerX: number,
  playerZ: number,
  isDaylight = true,
  playerY = 0.055,
): void {
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];

    // Loop clockwise roundabouts continuously; recycle distant/finished vehicles cleanly around player
    const distToPlayer = Math.hypot(a.x - playerX, a.z - playerZ);
    if (a.isRoundabout && a.s >= a.totalLen - 1.5 && distToPlayer <= 420) {
      a.s = (a.s % a.totalLen) + 0.5;
    } else if (distToPlayer > 460 || a.s >= a.totalLen - 3) {
      respawnAgentNearPlayer(a, playerX, playerZ);
    }

    // Sample current polyline point, elevation & unit forward vector
    let segIdx = 0;
    for (let k = 0; k < a.cum.length - 1; k++) {
      if (a.s >= a.cum[k] && a.s <= a.cum[k + 1]) {
        segIdx = k;
        break;
      }
    }
    const [ax, az] = a.pts[segIdx];
    const [bx, bz] = a.pts[segIdx + 1];
    const segLen = Math.max(0.01, a.cum[segIdx + 1] - a.cum[segIdx]);
    const t = Math.max(0, Math.min(1, (a.s - a.cum[segIdx]) / segLen));

    const ay = a.elevations ? (a.elevations[segIdx] ?? 0.055) : 0.055;
    const by = a.elevations ? (a.elevations[segIdx + 1] ?? 0.055) : 0.055;
    const cy = ay + (by - ay) * t;

    const fx = (bx - ax) / segLen;
    const fz = (bz - az) / segLen;

    // Hong Kong Left-Hand Traffic (LHT): Left perpendicular of unit (fx, fz) is (fz, -fx)
    const lx = fz;
    const lz = -fx;

    const cx = ax + (bx - ax) * t + lx * a.lane;
    const cz = az + (bz - az) * t + lz * a.lane;
    const targetYaw = Math.atan2(-fx, -fz);

    let mustStop = false;

    // Ground-level AI vehicles obey angled HK traffic signals (grade-separated flyover traffic skips ground signals)
    if (cy < 2.2 && !a.isRoundabout) {
      for (let j = 0; j < trafficLights.length; j++) {
        const tl = trafficLights[j];
        const dx = tl.x - cx;
        const dz = tl.z - cz;
        if (Math.abs(dx) > 40 || Math.abs(dz) > 40) continue;
        const forwardDist = dx * fx + dz * fz;
        const lateralDist = Math.abs(dx * lx + dz * lz);
        if (forwardDist > 12 && forwardDist < 28 && lateralDist < Math.max(tl.hw, tl.hd) + 2) {
          const phase = phaseForHeading(tl, fx, fz);
          if (phase === 'red' || phase === 'amber' || phase === 'red_amber') {
            mustStop = true;
            break;
          }
        }
      }
    }

    // Check player car directly ahead on same elevation layer
    if (!mustStop && Math.abs(playerY - cy) < 2.5) {
      const pdx = playerX - cx;
      const pdz = playerZ - cz;
      const pFwd = pdx * fx + pdz * fz;
      const pLat = Math.abs(pdx * lx + pdz * lz);
      if (pFwd > 2 && pFwd < (a.type === 'bus' ? 16 : 12) && pLat < 2.8) {
        mustStop = true;
      }
    }

    // Check other AI cars ahead in same lane & elevation layer
    if (!mustStop) {
      for (let j = 0; j < agents.length; j++) {
        if (i === j) continue;
        const o = agents[j];
        if (Math.abs(o.y - cy) > 2.5) continue;
        const odx = o.x - cx;
        const odz = o.z - cz;
        const oFwd = odx * fx + odz * fz;
        const oLat = Math.abs(odx * lx + odz * lz);
        if (oFwd > 2 && oFwd < (a.type === 'bus' || o.type === 'bus' ? 17 : 11.5) && oLat < 2.4) {
          mustStop = true;
          break;
        }
      }
    }

    a.braking = mustStop;
    const desiredSpeed = mustStop ? 0 : a.maxSpeed;
    const accelRate = mustStop ? 11.0 : 4.2;
    a.speed += (desiredSpeed - a.speed) * Math.min(1, dt * accelRate);
    if (mustStop && a.speed < 0.25) a.speed = 0;

    a.s += a.speed * dt;
    a.x = cx;
    a.y = cy;
    a.z = cz;
    a.yaw = targetYaw;

    a.mesh.position.set(cx, cy, cz);
    a.mesh.rotation.y = targetYaw;
    for (const bm of a.brakeLights) {
      bm.emissiveIntensity = a.braking ? (isDaylight ? 0.9 : 3.2) : isDaylight ? 0.0 : 0.65;
    }
  }
}
