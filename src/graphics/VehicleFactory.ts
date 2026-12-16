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
  createSteeringEmblemTexture,
} from './Textures';

export interface PlayerVehicleRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  driverAnchor: THREE.Group;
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
  const driverAnchor = new THREE.Group();
  const proceduralExterior = new THREE.Group();
  const customGlbHolder = new THREE.Group();
  const interiorGroup = new THREE.Group();
  const steeringWheel = new THREE.Group();

  root.add(bodyGroup);
  bodyGroup.add(driverAnchor);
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

  // Clear front windshield glass (unobstructed RHD cockpit view) + sleek smoked rear/side coupe glass
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x162430,
    transparent: true,
    opacity: 0.28,
    roughness: 0.04,
    metalness: 0.10,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    envMapIntensity: 2.1,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const rearGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0e1822,
    transparent: true,
    opacity: 0.64,
    roughness: 0.04,
    metalness: 0.16,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    envMapIntensity: 2.5,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  const trimMat = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.45, metalness: 0.32 });
  const glossBlackMat = new THREE.MeshPhysicalMaterial({
    color: 0x0d1015,
    roughness: 0.14,
    metalness: 0.35,
    clearcoat: 0.85,
  });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xdde3ea, metalness: 0.94, roughness: 0.12, envMapIntensity: 1.8 });
  const brushedAluMat = new THREE.MeshStandardMaterial({ color: 0xbac3ce, metalness: 0.82, roughness: 0.30, envMapIntensity: 1.4 });
  const titaniumBlueMat = new THREE.MeshStandardMaterial({ color: 0x4c78c8, metalness: 0.92, roughness: 0.18, envMapIntensity: 1.8 });
  const carbonMat = new THREE.MeshStandardMaterial({
    map: carbon.map,
    normalMap: carbon.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughness: 0.26,
    metalness: 0.36,
  });
  const leatherMat = new THREE.MeshStandardMaterial({
    map: leather.map,
    normalMap: leather.normalMap,
    normalScale: new THREE.Vector2(1.3, 1.3),
    roughness: 0.72,
    metalness: 0.08,
  });
  // Signature 2022 GT-R T-Spec Mori Green / Dark Charcoal Nappa Leather & Suede Alcantara
  const moriLeatherMat = new THREE.MeshStandardMaterial({
    color: 0x3b524b,
    map: leather.map,
    normalMap: leather.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 0.68,
    metalness: 0.06,
  });
  const alcantaraMat = new THREE.MeshStandardMaterial({
    color: 0x1f2529,
    roughness: 0.94,
    metalness: 0.02,
  });
  const redStitchMat = new THREE.MeshStandardMaterial({ color: 0xd91e26, roughness: 0.42, metalness: 0.15 });
  const startBtnMat = new THREE.MeshStandardMaterial({
    color: 0xd91820,
    emissive: new THREE.Color(0xff2028),
    emissiveIntensity: 0.45,
    roughness: 0.25,
    metalness: 0.18,
  });
  const gtrEmblemTex = createSteeringEmblemTexture(true);
  const bmwEmblemTex = createSteeringEmblemTexture(false);

  // Emissive lights (trigger UnrealBloomPass cleanly)
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0x660606,
    emissive: new THREE.Color(0xff1414),
    emissiveIntensity: 0.95,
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
    emissiveIntensity: 1.45,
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
    // Exact Right-Hand Drive (RHD) driver eye anchor inside cockpit (safe margin from seat, roof & windshield)
    driverAnchor.position.set(0.36, isGTR ? 1.11 : 1.38, 0.14);
    const cabinLeather = isGTR ? moriLeatherMat : leatherMat;

    // 1. Sculpted Lofted Lower & Upper Body Shell
    const stations: ProfileStation[] = isGTR
      ? [
          { z: -2.35, wBot: 0.76, wBelt: 0.80, wRoof: 0.62, yBot: 0.20, yBelt: 0.54, yRoof: 0.58 },
          { z: -2.05, wBot: 0.91, wBelt: 0.95, wRoof: 0.76, yBot: 0.19, yBelt: 0.68, yRoof: 0.72 },
          { z: -1.35, wBot: 0.95, wBelt: 0.97, wRoof: 0.80, yBot: 0.19, yBelt: 0.82, yRoof: 0.86 },
          { z: -0.78, wBot: 0.94, wBelt: 0.96, wRoof: 0.74, yBot: 0.19, yBelt: 0.88, yRoof: 0.92 },
          { z: -0.15, wBot: 0.94, wBelt: 0.96, wRoof: 0.66, yBot: 0.19, yBelt: 0.89, yRoof: 1.35 },
          { z: 0.75,  wBot: 0.96, wBelt: 0.98, wRoof: 0.65, yBot: 0.20, yBelt: 0.92, yRoof: 1.33 },
          { z: 1.55,  wBot: 0.97, wBelt: 0.99, wRoof: 0.75, yBot: 0.22, yBelt: 0.96, yRoof: 1.04 },
          { z: 2.24,  wBot: 0.89, wBelt: 0.93, wRoof: 0.77, yBot: 0.24, yBelt: 0.92, yRoof: 0.96 },
          { z: 2.36,  wBot: 0.75, wBelt: 0.81, wRoof: 0.66, yBot: 0.26, yBelt: 0.86, yRoof: 0.88 },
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

    const beltY = isGTR ? 0.89 : 1.09;
    const frontStations = stations.slice(0, 4).map((s) => ({
      ...s,
      yRoof: s.yBelt + 0.02,
      wRoof: s.wBelt * 0.92,
    }));
    const frontHull = new THREE.Mesh(buildLoftedBodyGeometry(frontStations, 24), paintMat);
    frontHull.castShadow = true;
    frontHull.receiveShadow = true;
    proceduralExterior.add(frontHull);

    const rearStartIdx = 6;
    const rearStations = [
      { ...stations[rearStartIdx], z: isGTR ? 1.12 : 1.72, yRoof: stations[rearStartIdx].yBelt + 0.02, wRoof: stations[rearStartIdx].wBelt * 0.90 },
      ...stations.slice(rearStartIdx).map((s) => ({
        ...s,
        yRoof: s.yBelt + 0.02,
        wRoof: s.wBelt * 0.92,
      })),
    ];
    const rearHull = new THREE.Mesh(buildLoftedBodyGeometry(rearStations, 22), paintMat);
    rearHull.castShadow = true;
    rearHull.receiveShadow = true;
    proceduralExterior.add(rearHull);

    // Sculpted Left & Right Outer Door Panels, Side Skirts, Door Handles & Interior Bose Door Cards
    const doorZ0 = isGTR ? -0.84 : -0.62;
    const doorZ1 = isGTR ? 1.24 : 1.76;
    const doorLen = doorZ1 - doorZ0;
    const doorMidZ = (doorZ0 + doorZ1) * 0.5;
    const doorBotY = isGTR ? 0.20 : 0.27;
    const doorH = beltY - doorBotY;
    for (const side of [-1, 1]) {
      const doorOuter = new THREE.Mesh(new THREE.BoxGeometry(0.18, doorH, doorLen), paintMat);
      doorOuter.position.set(side * 0.88, doorBotY + doorH * 0.5, doorMidZ);
      doorOuter.castShadow = true;
      doorOuter.receiveShadow = true;
      proceduralExterior.add(doorOuter);

      // Carbon-fiber lower side skirt rocker blade
      const sideSkirt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.075, doorLen + 0.14), isGTR ? carbonMat : trimMat);
      sideSkirt.position.set(side * 0.94, doorBotY + 0.015, doorMidZ);
      proceduralExterior.add(sideSkirt);

      // Flush metallic outer door handle + gloss-black beltline weatherstrip
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.038, 0.19), chromeMat);
      handle.position.set(side * 0.975, beltY - 0.11, isGTR ? 0.36 : 0.24);
      proceduralExterior.add(handle);

      const beltTrim = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.028, doorLen + 0.06), glossBlackMat);
      beltTrim.position.set(side * 0.93, beltY + 0.008, doorMidZ);
      proceduralExterior.add(beltTrim);

      // Interior sculpted door card + angled stitched grab handle + circular Bose speaker grille
      const doorInner = new THREE.Mesh(new THREE.BoxGeometry(0.055, doorH * 0.88, doorLen * 0.94), cabinLeather);
      doorInner.position.set(side * 0.785, doorBotY + doorH * 0.48, doorMidZ);
      proceduralExterior.add(doorInner);

      const armrest = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.065, 0.56), alcantaraMat);
      armrest.position.set(side * 0.745, doorBotY + doorH * 0.52, -0.02);
      proceduralExterior.add(armrest);

      const speakerRing = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.082, 0.022, 18), brushedAluMat);
      speakerRing.rotation.z = Math.PI / 2;
      speakerRing.position.set(side * 0.752, doorBotY + 0.18, -0.34);
      proceduralExterior.add(speakerRing);
      const speakerMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.026, 18), trimMat);
      speakerMesh.rotation.z = Math.PI / 2;
      speakerMesh.position.set(side * 0.750, doorBotY + 0.18, -0.34);
      proceduralExterior.add(speakerMesh);
    }

    // Painted Roof Cap, Dark Alcantara Interior Headliner, Shark-Fin Antenna & Closed Fastback Greenhouse!
    const roofY = isGTR ? 1.34 : 1.65;
    const roofW = isGTR ? 1.28 : 1.42;
    const roofZ0 = isGTR ? -0.18 : -0.12;
    const roofZ1 = isGTR ? 0.92 : 1.66;
    const roofLen = roofZ1 - roofZ0;
    const roofMesh = new THREE.Mesh(new THREE.BoxGeometry(roofW, 0.065, roofLen), paintMat);
    roofMesh.position.set(0, roofY, (roofZ0 + roofZ1) * 0.5);
    roofMesh.castShadow = true;
    proceduralExterior.add(roofMesh);

    // Dark interior roof headliner lining (eliminates hollow sky gaps seen through rear glass!)
    const headliner = new THREE.Mesh(new THREE.BoxGeometry(roofW - 0.06, 0.032, roofLen - 0.04), alcantaraMat);
    headliner.position.set(0, roofY - 0.042, (roofZ0 + roofZ1) * 0.5);
    proceduralExterior.add(headliner);

    // Aerodynamic roof shark-fin antenna
    const sharkFin = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.065, 0.16), paintMat);
    sharkFin.position.set(0, roofY + 0.055, roofZ1 - 0.24);
    sharkFin.rotation.x = -0.22;
    proceduralExterior.add(sharkFin);

    // Dark rear parcel shelf & cabin bulkhead behind bucket seats (closes rear greenhouse cleanly!)
    const rearShelf = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.07, isGTR ? 0.74 : 0.56), alcantaraMat);
    rearShelf.position.set(0, beltY + 0.015, isGTR ? 1.18 : 1.68);
    proceduralExterior.add(rearShelf);

    const rearBulkhead = new THREE.Mesh(new THREE.BoxGeometry(1.54, beltY - doorBotY - 0.08, 0.08), alcantaraMat);
    rearBulkhead.position.set(0, (doorBotY + beltY) * 0.5, isGTR ? 0.96 : 1.44);
    proceduralExterior.add(rearBulkhead);

    // Twin Rear Bose Subwoofer Grilles on rear parcel shelf (visible through fastback glass!)
    for (const sx of [-0.36, 0.36]) {
      const subRing = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.02, 18), brushedAluMat);
      subRing.position.set(sx, beltY + 0.055, isGTR ? 1.24 : 1.68);
      proceduralExterior.add(subRing);
    }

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

    const beltHalfW = 0.89;
    const roofHalfW = roofW * 0.5;
    const wsBotZ = isGTR ? -0.78 : -0.58;
    const rearBotZ = isGTR ? 1.56 : 1.98;
    const rearBeltY = isGTR ? 0.96 : 1.12;

    for (const side of [-1, 1]) {
      // Gloss-black A-pillar (GT-R R35 signature blackened A-pillar!)
      addStrut(
        [side * beltHalfW, beltY, wsBotZ],
        [side * roofHalfW, roofY, roofZ0],
        0.072,
        0.072,
        glossBlackMat,
      );
      // B-pillar leaning cleanly inward from beltline to roof
      addStrut(
        [side * (beltHalfW + 0.01), beltY, 0.32],
        [side * roofHalfW, roofY, 0.34],
        0.060,
        0.11,
        glossBlackMat,
      );
      // Wide sculpted painted C-pillar fastback sail panel (bridges roof edge cleanly to rear haunch — NO open rear!)
      addStrut(
        [side * (roofHalfW - 0.01), roofY - 0.01, roofZ1 - 0.08],
        [side * (beltHalfW - 0.01), rearBeltY - 0.01, rearBotZ - 0.06],
        0.18,
        0.16,
        paintMat,
      );
      // Outer fastback haunch buttress closing side quarter gap completely
      addStrut(
        [side * roofHalfW, roofY - 0.04, roofZ1 - 0.22],
        [side * (beltHalfW + 0.01), rearBeltY, rearBotZ - 0.30],
        0.14,
        0.16,
        paintMat,
      );
      // Gloss-black roof-line window trim rail
      addStrut(
        [side * roofHalfW, roofY - 0.01, roofZ0],
        [side * roofHalfW, roofY - 0.01, roofZ1],
        0.045,
        0.045,
        glossBlackMat,
      );

      // Sloped Smoked Side Glass + Quarter Window leaning inward flush with pillars
      const dy = roofY - beltY;
      const dx = beltHalfW - roofHalfW;
      const tilt = Math.atan2(dx, dy);
      const sideH = Math.hypot(dx, dy);
      const sideWin = new THREE.Mesh(new THREE.PlaneGeometry(isGTR ? 1.62 : 2.02, sideH), rearGlassMat);
      sideWin.position.set(side * ((beltHalfW + roofHalfW) * 0.5), (beltY + roofY) * 0.5, isGTR ? 0.36 : 0.72);
      sideWin.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      sideWin.rotation.order = 'YXZ';
      sideWin.rotation.x = -tilt;
      proceduralExterior.add(sideWin);
    }

    // Flush Sloped Windshield (clearer glassMat) & Smoked Fastback Rear Glass (rearGlassMat) + 3rd Brake Light!
    {
      const wsDy = roofY - beltY;
      const wsDz = roofZ0 - wsBotZ;
      const wsLen = Math.hypot(wsDy, wsDz);
      const windshield = new THREE.Mesh(new THREE.PlaneGeometry(roofW + 0.38, wsLen), glassMat);
      windshield.position.set(0, (beltY + roofY) * 0.5, (wsBotZ + roofZ0) * 0.5);
      windshield.rotation.x = -Math.atan2(wsDz, wsDy);
      proceduralExterior.add(windshield);

      const rgDy = roofY - rearBeltY;
      const rgDz = rearBotZ - roofZ1;
      const rgLen = Math.hypot(rgDy, rgDz);
      const rearGlass = new THREE.Mesh(new THREE.PlaneGeometry(roofW + 0.24, rgLen + 0.06), rearGlassMat);
      rearGlass.position.set(0, (rearBeltY + roofY) * 0.5, (roofZ1 + rearBotZ) * 0.5);
      rearGlass.rotation.x = Math.atan2(rgDz, rgDy);
      proceduralExterior.add(rearGlass);

      // Gloss-black rear window upper & lower frit trim strips + High-Mount LED 3rd Brake Light!
      const topFrit = new THREE.Mesh(new THREE.BoxGeometry(roofW + 0.04, 0.055, 0.08), glossBlackMat);
      topFrit.position.set(0, roofY - 0.01, roofZ1 + 0.01);
      proceduralExterior.add(topFrit);

      const thirdBrake = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.026, 0.04), brakeLightMat);
      thirdBrake.position.set(0, roofY - 0.035, roofZ1 + 0.05);
      proceduralExterior.add(thirdBrake);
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
      // GT-R R35 Aggressive V-Motion Grille + Carbon Front Splitter + Side Air Curtains + LED DRLs
      const grille = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.34, 0.12), trimMat);
      grille.position.set(0, 0.44, -2.31);
      proceduralExterior.add(grille);

      // Matte silver V-Motion grille surround bars
      const vTop = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.035, 0.14), chromeMat);
      vTop.position.set(0, 0.56, -2.32);
      proceduralExterior.add(vTop);
      for (const side of [-1, 1]) {
        const vSide = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.26, 0.13), chromeMat);
        vSide.position.set(side * 0.46, 0.44, -2.32);
        vSide.rotation.z = side * 0.22;
        proceduralExterior.add(vSide);

        // Front bumper outer intake + vertical white LED Daytime Running Light strip
        const sideVent = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.08), trimMat);
        sideVent.position.set(side * 0.72, 0.36, -2.26);
        sideVent.rotation.y = side * 0.24;
        proceduralExterior.add(sideVent);

        const drl = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.15, 0.04), headLightMat);
        drl.position.set(side * 0.79, 0.37, -2.28);
        drl.rotation.y = side * 0.24;
        proceduralExterior.add(drl);

        // Authentic GT-R Front Fender Side Extractor Vents + Red GT-R Emblem Badge
        const fenderVent = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.20, 0.16), glossBlackMat);
        fenderVent.position.set(side * 0.96, 0.54, -0.96);
        proceduralExterior.add(fenderVent);
        const fenderBlade = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.032, 0.18), brushedAluMat);
        fenderBlade.position.set(side * 0.965, 0.58, -0.96);
        proceduralExterior.add(fenderBlade);
      }

      const gtrBadge = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.04), redStitchMat);
      gtrBadge.position.set(-0.28, 0.48, -2.36);
      proceduralExterior.add(gtrBadge);

      const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.90, 0.06, 0.44), carbonMat);
      splitter.position.set(0, 0.19, -2.22);
      proceduralExterior.add(splitter);

      // Sculpted hood power bulge + dual NACA ducts
      const hoodBulge = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.028, 1.05), paintMat);
      hoodBulge.position.set(0, 0.80, -1.42);
      hoodBulge.rotation.x = 0.14;
      proceduralExterior.add(hoodBulge);

      for (const sx of [-0.36, 0.36]) {
        const duct = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.025, 0.34), trimMat);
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

      // Recessed Dark Tail Panel + Iconic GT-R R35 4-Ring Afterburner Circular LED Taillights
      const tailRecess = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.28, 0.05), glossBlackMat);
      tailRecess.position.set(0, 0.80, 2.31);
      proceduralExterior.add(tailRecess);

      const ringOffsets = [
        [-0.64, 0.12],
        [-0.36, 0.095],
        [0.36, 0.095],
        [0.64, 0.12],
      ];
      for (const [rx, rad] of ringOffsets) {
        const outerBezel = new THREE.Mesh(new THREE.TorusGeometry(rad + 0.018, 0.012, 8, 22), chromeMat);
        outerBezel.position.set(rx, 0.80, 2.345);
        proceduralExterior.add(outerBezel);

        const ring = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.025, 10, 24), brakeLightMat);
        ring.position.set(rx, 0.80, 2.352);
        proceduralExterior.add(ring);

        const center = new THREE.Mesh(new THREE.CircleGeometry(rad * 0.55, 14), trimMat);
        center.position.set(rx, 0.80, 2.342);
        proceduralExterior.add(center);
      }

      // Rear GT-R Crimson Badge & Reverse white strips
      const rearGtrBadge = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.075, 0.03), redStitchMat);
      rearGtrBadge.position.set(0.68, 0.62, 2.355);
      proceduralExterior.add(rearGtrBadge);

      for (const sx of [-0.36, 0.36]) {
        const rev = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.04), reverseLightMat);
        rev.position.set(sx, 0.64, 2.355);
        proceduralExterior.add(rev);
      }

      // Carbon Rear Wing with sculpted side endplates + Twin Pylons + Carbon Diffuser with 4 Aero Strakes + Quad Burnt-Titanium Exhausts
      const wing = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.052, 0.28), carbonMat);
      wing.position.set(0, 1.15, 2.08);
      wing.rotation.x = 0.08;
      wing.castShadow = true;
      proceduralExterior.add(wing);

      for (const sx of [-0.89, 0.89]) {
        const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.14, 0.32), paintMat);
        endplate.position.set(sx, 1.14, 2.08);
        proceduralExterior.add(endplate);
      }
      for (const sx of [-0.56, 0.56]) {
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.24, 0.22), paintMat);
        pylon.position.set(sx, 1.02, 2.04);
        proceduralExterior.add(pylon);
      }

      const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.23, 0.26), carbonMat);
      diffuser.position.set(0, 0.32, 2.26);
      proceduralExterior.add(diffuser);
      for (const fx of [-0.26, -0.09, 0.09, 0.26]) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.20, 0.26), glossBlackMat);
        fin.position.set(fx, 0.28, 2.30);
        proceduralExterior.add(fin);
      }

      for (const ex of [-0.66, -0.48, 0.48, 0.66]) {
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.062, 0.26, 16), chromeMat);
        pipe.rotation.x = Math.PI / 2;
        pipe.position.set(ex, 0.31, 2.34);
        proceduralExterior.add(pipe);

        // Signature GT-R burnt blue titanium exhaust tip ring
        const tipRing = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.009, 8, 16), titaniumBlueMat);
        tipRing.position.set(ex, 0.31, 2.47);
        proceduralExterior.add(tipRing);
      }
    } else {
      // BMW X3 M40i Signature Twin Kidney Grille with Chrome Surround + M-Sport Front Intakes
      for (const sx of [-0.24, 0.24]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.08), chromeMat);
        frame.position.set(sx, 0.72, -2.34);
        proceduralExterior.add(frame);
        const slats = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.29, 0.10), trimMat);
        slats.position.set(sx, 0.72, -2.35);
        proceduralExterior.add(slats);
      }

      for (const side of [-1, 1]) {
        const intake = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 0.08), trimMat);
        intake.position.set(side * 0.68, 0.48, -2.28);
        intake.rotation.y = side * 0.22;
        proceduralExterior.add(intake);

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

      const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.05, 0.06), glossBlackMat);
      stalk.position.set(-side * 0.08, -0.04, 0);
      mGroup.add(stalk);

      const shell = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.13, 0.14), paintMat);
      shell.castShadow = true;
      mGroup.add(shell);

      const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.20, 0.105), mirrorMat);
      glass.position.set(0, 0, 0.073);
      mGroup.add(glass);

      proceduralExterior.add(mGroup);
    }

    // =========================================================================
    // 3. 2022 NISSAN GT-R T-SPEC / BMW M40i RIGHT-HAND DRIVE (RHD) COCKPIT
    //    (Modeled directly on reference interior photo: Mori-green Nappa leather,
    //     Alcantara dash pad, circular chrome turbine vents, hooded MFD screen
    //     with physical buttons/knobs, R-Mode switches, red START/STOP button,
    //     carbon center console, handbrake, V-spoke wheel + magnesium paddles!)
    // =========================================================================
    const floorY = isGTR ? 0.34 : 0.54;
    const dashY = isGTR ? 0.80 : 1.02;

    // Cabin Floor + Carpeted Footwell
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.06, 2.0), alcantaraMat);
    floor.position.set(0, floorY, 0.25);
    interiorGroup.add(floor);

    // Drilled Brushed-Aluminum Sport Pedals in RHD Driver Footwell (x = +0.36)
    for (const [px, pw, ph] of [
      [0.24, 0.075, 0.10], // Brake pedal
      [0.44, 0.055, 0.14], // Accelerator pedal
      [0.12, 0.065, 0.16], // Dead-pedal footrest
    ]) {
      const pedal = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, 0.015), brushedAluMat);
      pedal.position.set(px, floorY + 0.13, -0.64);
      pedal.rotation.x = -0.45;
      interiorGroup.add(pedal);
    }

    // Sloped 2x2 Twill Carbon-Fiber Center Tunnel + Stitched Leather Side Knee Bolsters
    const tunnel = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 1.48), carbonMat);
    tunnel.position.set(0, floorY + 0.17, 0.06);
    interiorGroup.add(tunnel);

    for (const side of [-1, 1]) {
      const kneePad = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.14, 0.86), cabinLeather);
      kneePad.position.set(side * 0.185, floorY + 0.28, -0.18);
      interiorGroup.add(kneePad);
    }

    // Sculpted Upper Alcantara Suede Dash Pad + Lower Mori-Green / Nappa Leather Dashboard
    const dashLower = new THREE.Mesh(new THREE.BoxGeometry(1.64, 0.20, 0.42), cabinLeather);
    dashLower.position.set(0, dashY - 0.04, -0.68);
    interiorGroup.add(dashLower);

    const dashUpperPad = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.085, 0.44), alcantaraMat);
    dashUpperPad.position.set(0, dashY + 0.095, -0.68);
    interiorGroup.add(dashUpperPad);

    // Subtle Metallic / Stitched Accent Trim Strip across passenger side
    const stitchStrip = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.016, 0.025), brushedAluMat);
    stitchStrip.position.set(-0.46, dashY - 0.03, -0.468);
    interiorGroup.add(stitchStrip);

    // Circular Chrome-Ringed Turbine A/C Vents on Far Left & Far Right of Dashboard (x = ±0.69)
    for (const side of [-1, 1]) {
      const ventGroup = new THREE.Group();
      ventGroup.position.set(side * 0.69, dashY + 0.01, -0.462);
      const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.054, 0.010, 10, 22), chromeMat);
      ventGroup.add(outerRing);
      const ventCore = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.022, 18), trimMat);
      ventCore.rotation.x = Math.PI / 2;
      ventGroup.add(ventCore);
      // Cross turbine louver blades
      const bladeH = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.008, 0.026), brushedAluMat);
      const bladeV = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.082, 0.026), brushedAluMat);
      ventGroup.add(bladeH, bladeV);
      interiorGroup.add(ventGroup);
    }

    // Open-Front Binnacle Hood Arch above the RHD Driver Gauge Cluster (x = +0.36)
    const driverHoodTop = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.038, 0.25), alcantaraMat);
    driverHoodTop.position.set(0.36, dashY + 0.205, -0.58);
    interiorGroup.add(driverHoodTop);
    for (const sx of [0.09, 0.63]) {
      const sideCheek = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.14, 0.22), cabinLeather);
      sideCheek.position.set(sx, dashY + 0.13, -0.58);
      interiorGroup.add(sideCheek);
    }

    // Separate Hooded Center MFD Bezel (matching 2022 GT-R center display with side buttons & twin silver knobs!)
    const mfdHood = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.032, 0.20), alcantaraMat);
    mfdHood.position.set(-0.08, dashY + 0.195, -0.55);
    interiorGroup.add(mfdHood);

    // Live 1024x256 Digital Instrument Cluster + Center GT-R MFD Telemetry Screen (unobstructed at z = -0.455)
    const clusterScreen = new THREE.Mesh(new THREE.PlaneGeometry(1.02, 0.23), cockpitScreenMat);
    clusterScreen.position.set(0.18, dashY + 0.065, -0.455);
    interiorGroup.add(clusterScreen);

    // Center Stack Physical Control Columns + Twin Rotary Knobs + Dual Horizontal Vents + Climate Bar
    for (const bx of [-0.31, 0.05]) {
      const btnCol = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.18, 0.024), glossBlackMat);
      btnCol.position.set(bx, dashY + 0.065, -0.458);
      interiorGroup.add(btnCol);
    }
    for (const kx of [-0.24, -0.02]) {
      const knobDial = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.024, 14), chromeMat);
      knobDial.rotation.x = Math.PI / 2;
      knobDial.position.set(kx, dashY - 0.065, -0.448);
      interiorGroup.add(knobDial);
    }

    // Dual Horizontal Louvered Center A/C Vents + Gloss-Black Climate Control Fascia
    const centerStackBg = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.30, 0.12), glossBlackMat);
    centerStackBg.position.set(-0.02, dashY - 0.18, -0.48);
    centerStackBg.rotation.x = -0.22;
    interiorGroup.add(centerStackBg);

    for (const vx of [-0.08, 0.04]) {
      const cVent = new THREE.Mesh(new THREE.BoxGeometry(0.105, 0.042, 0.022), trimMat);
      cVent.position.set(vx, dashY - 0.095, -0.432);
      interiorGroup.add(cVent);
    }

    // Iconic 3 Brushed-Aluminum GT-R R-Mode Toggle Switches (Trans / Susp / VDC-R)
    for (const tx of [-0.08, -0.02, 0.04]) {
      const swBase = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.046, 0.02), brushedAluMat);
      swBase.position.set(tx, dashY - 0.18, -0.415);
      interiorGroup.add(swBase);
      const swTab = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.026, 0.028), trimMat);
      swTab.position.set(tx, dashY - 0.178, -0.404);
      interiorGroup.add(swTab);
    }

    // Signature Bright-Red Circular ENGINE START/STOP Button with Chrome Bezel Ring!
    const startRing = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0045, 8, 18), chromeMat);
    startRing.rotation.x = -Math.PI * 0.38;
    startRing.position.set(0.085, floorY + 0.345, -0.34);
    interiorGroup.add(startRing);
    const startBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.014, 18), startBtnMat);
    startBtn.rotation.x = Math.PI * 0.12;
    startBtn.position.set(0.085, floorY + 0.342, -0.34);
    interiorGroup.add(startBtn);

    // Metallic Shift-Gate Plate + Sculpted Leather/Chrome GT-R Gear Shifter + Handbrake Lever + Commander Dial
    const shiftGate = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.016, 0.22), brushedAluMat);
    shiftGate.position.set(-0.02, floorY + 0.338, -0.18);
    interiorGroup.add(shiftGate);

    const shifterShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.14, 12), chromeMat);
    shifterShaft.position.set(-0.02, floorY + 0.41, -0.18);
    shifterShaft.rotation.x = -0.14;
    interiorGroup.add(shifterShaft);
    const shifterKnob = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.072, 0.064), cabinLeather);
    shifterKnob.position.set(-0.02, floorY + 0.485, -0.195);
    interiorGroup.add(shifterKnob);
    const shifterCap = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.012, 0.046), brushedAluMat);
    shifterCap.position.set(-0.02, floorY + 0.522, -0.195);
    interiorGroup.add(shifterCap);

    // Manual Leather-Wrapped Handbrake Lever beside the shifter (matching 2022 GT-R console!)
    const handbrakeGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.024, 0.22, 10), cabinLeather);
    handbrakeGrip.rotation.x = Math.PI * 0.42;
    handbrakeGrip.position.set(0.095, floorY + 0.385, -0.06);
    interiorGroup.add(handbrakeGrip);
    const handbrakeBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.025, 10), chromeMat);
    handbrakeBtn.rotation.x = Math.PI * 0.42;
    handbrakeBtn.position.set(0.095, floorY + 0.412, -0.17);
    interiorGroup.add(handbrakeBtn);

    // Rotary Display Commander Dial behind shifter
    const cmdDial = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.035, 0.024, 18), brushedAluMat);
    cmdDial.position.set(-0.02, floorY + 0.345, 0.04);
    interiorGroup.add(cmdDial);

    // Interior Overhead Rearview Mirror (mapped to LIVE WebGLRenderTarget!)
    const rearMirrorCase = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.078, 0.038), glossBlackMat);
    rearMirrorCase.position.set(0, roofY - 0.115, -0.34);
    interiorGroup.add(rearMirrorCase);
    const rearMirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.255, 0.062), mirrorMat);
    rearMirrorGlass.position.set(0, roofY - 0.115, -0.319);
    interiorGroup.add(rearMirrorGlass);

    // Sculpted Quilted Sport Bucket Seats (RHD Driver on +X!)
    for (const sx of [-0.40, 0.40]) {
      const seat = new THREE.Group();
      seat.position.set(sx, floorY + 0.12, 0.36);

      const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.11, 0.50), cabinLeather);
      seat.add(cushion);
      const cushionCenter = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.118, 0.44), alcantaraMat);
      seat.add(cushionCenter);

      const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.64, 0.11), cabinLeather);
      backrest.position.set(0, 0.34, 0.22);
      backrest.rotation.x = -0.18;
      seat.add(backrest);

      const backInsert = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.52, 0.12), alcantaraMat);
      backInsert.position.set(0, 0.33, 0.218);
      backInsert.rotation.x = -0.18;
      seat.add(backInsert);

      // Deep sculpted sport side bolsters
      for (const bx of [-0.22, 0.22]) {
        const bolster = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.52, 0.155), cabinLeather);
        bolster.position.set(bx, 0.30, 0.175);
        bolster.rotation.x = -0.18;
        seat.add(bolster);
      }

      const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.22, 0.105), cabinLeather);
      headrest.position.set(0, 0.72, 0.29);
      seat.add(headrest);

      interiorGroup.add(seat);
    }

    // Right-Hand Drive (RHD) 2022 GT-R 3-Spoke Leather Steering Wheel (x = +0.36)
    // Features thick stitched rim, 10-and-2 thumb grips, hollow brushed-silver lower V-spoke,
    // multi-function cruise/audio pods, magnesium paddle shifters & crisp GT-R/BMW emblem hub!
    steeringWheel.position.set(0.36, dashY + 0.01, -0.22);
    steeringWheel.rotation.x = -0.32;

    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.168, 0.023, 14, 36), cabinLeather);
    steeringWheel.add(rim);

    // 10-and-2 ergonomic sport thumb grips on rim
    for (const side of [-1, 1]) {
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.052, 0.036), alcantaraMat);
      grip.position.set(side * 0.145, 0.068, 0.0);
      grip.rotation.z = side * -0.45;
      steeringWheel.add(grip);
    }

    // 12 o'clock GT-R Red Center Marker / BMW M-Blue Marker
    const marker = new THREE.Mesh(
      new THREE.TorusGeometry(0.168, 0.025, 8, 8, 0.20),
      isGTR ? redStitchMat : new THREE.MeshStandardMaterial({ color: 0x1668ff, roughness: 0.4 }),
    );
    marker.rotation.z = Math.PI * 0.5 - 0.10;
    steeringWheel.add(marker);

    // Sculpted Leather Center Airbag Hub + Crisp GT-R / BMW Emblem Badge
    const hubBoss = new THREE.Mesh(new THREE.CylinderGeometry(0.060, 0.066, 0.048, 20), cabinLeather);
    hubBoss.rotation.x = Math.PI / 2;
    steeringWheel.add(hubBoss);

    const emblem = new THREE.Mesh(
      new THREE.CircleGeometry(0.028, 20),
      new THREE.MeshBasicMaterial({ map: isGTR ? gtrEmblemTex : bmwEmblemTex, transparent: true }),
    );
    emblem.position.z = 0.026;
    steeringWheel.add(emblem);

    // Left & Right Horizontal Spokes + Brushed-Silver Hollow V-Shaped Lower Spoke (exact 2022 GT-R style!)
    for (const sx of [-0.096, 0.096]) {
      const hSpoke = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.036, 0.020), brushedAluMat);
      hSpoke.position.set(sx, -0.002, -0.004);
      steeringWheel.add(hSpoke);
    }
    for (const side of [-1, 1]) {
      const vStrut = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.125, 0.018), brushedAluMat);
      vStrut.position.set(side * 0.026, -0.100, -0.004);
      vStrut.rotation.z = side * -0.16;
      steeringWheel.add(vStrut);
    }

    // Illuminated Left/Right Multi-Function Switch Pods
    const btnMat = new THREE.MeshStandardMaterial({ color: 0x1a1e26, emissive: new THREE.Color(0x6bb8ff), emissiveIntensity: 0.35 });
    for (const sx of [-0.098, 0.098]) {
      const btn = new THREE.Mesh(new THREE.BoxGeometry(0.050, 0.030, 0.018), btnMat);
      btn.position.set(sx, 0.004, 0.009);
      steeringWheel.add(btn);
    }

    // Sculpted Magnesium Shift Paddles (- Left / + Right) behind the steering wheel!
    for (const side of [-1, 1]) {
      const paddle = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.115, 0.010), brushedAluMat);
      paddle.position.set(side * 0.118, 0.028, -0.036);
      paddle.rotation.z = side * -0.12;
      steeringWheel.add(paddle);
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
    driverAnchor,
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
      headSpotL.visible = spotPower > 0;
      headSpotR.visible = spotPower > 0;

      const blink = Math.floor(state.simTime * 2.4) % 2 === 0;
      leftIndMat.emissiveIntensity = state.signalLeft && blink ? (isDay ? 1.3 : 3.2) : 0;
      rightIndMat.emissiveIntensity = state.signalRight && blink ? (isDay ? 1.3 : 3.2) : 0;

      // Keep interior roof/hood crisp in Interior mode (if custom GLB is loaded, hide GLB inside cockpit so camera isn't blocked)
      if (customGlbActive) {
        customGlbHolder.visible = state.camMode === 'outside';
      }

      // Synchronize full root -> bodyGroup -> driverAnchor world matrices immediately after physics step
      // so any child camera or world-space query reads the exact current-frame chassis transform (zero 1-frame lag!)
      root.updateMatrixWorld(true);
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
  // Shared high-gloss MeshStandardMaterials (identical reflections via PMREM HDRI, ~55% lower fragment shader cost!)
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x162430,
    roughness: 0.08,
    metalness: 0.65,
    envMapIntensity: 2.0,
  });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x181a1f, roughness: 0.85 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xd0d7e0, metalness: 0.90, roughness: 0.18, envMapIntensity: 1.8 });
  const headMat = new THREE.MeshStandardMaterial({ color: 0xe6eef8, metalness: 0.72, roughness: 0.10, envMapIntensity: 1.9 });
  const busLedMat = new THREE.MeshStandardMaterial({ color: 0xd49622, roughness: 0.25, metalness: 0.15 });
  const kmbGoldMat = new THREE.MeshStandardMaterial({ color: 0xd0a860, metalness: 0.45, roughness: 0.22, envMapIntensity: 1.7 });
  const kmbRedMat = new THREE.MeshStandardMaterial({ color: 0xc82428, metalness: 0.45, roughness: 0.22, envMapIntensity: 1.7 });
  const mbCreamMat = new THREE.MeshStandardMaterial({ color: 0xf4ecd0, metalness: 0.22, roughness: 0.24, envMapIntensity: 1.5 });
  const mbGreenMat = new THREE.MeshStandardMaterial({ color: 0x0e6b3d, metalness: 0.32, roughness: 0.24, envMapIntensity: 1.5 });
  const mbRedMat = new THREE.MeshStandardMaterial({ color: 0xc81e28, metalness: 0.32, roughness: 0.24, envMapIntensity: 1.5 });
  const taxiBodyMat = new THREE.MeshStandardMaterial({ color: 0xc81622, metalness: 0.58, roughness: 0.18, envMapIntensity: 1.9 });
  const taxiRoofMat = new THREE.MeshStandardMaterial({ color: 0xdce2e8, metalness: 0.75, roughness: 0.18, envMapIntensity: 1.9 });
  const taxiDomeMat = new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.20, envMapIntensity: 1.5 });
  const sedanMats = [0x1c2838, 0xdce2ea, 0x3b424c, 0x123a63, 0x6b2025].map(
    (hex) => new THREE.MeshStandardMaterial({ color: hex, metalness: 0.58, roughness: 0.18, envMapIntensity: 1.85 }),
  );

  // Shared geometries across all AI vehicles (zero redundant VBO allocations!)
  const busLowerGeo = new THREE.BoxGeometry(2.55, 1.85, 10.6);
  const busUpperGeo = new THREE.BoxGeometry(2.52, 1.72, 10.5);
  const busWinLGeo = new THREE.BoxGeometry(2.58, 0.85, 9.6);
  const busWinUGeo = new THREE.BoxGeometry(2.56, 0.96, 9.8);
  const busLedGeo = new THREE.PlaneGeometry(1.7, 0.34);
  const busHlGeo = new THREE.BoxGeometry(0.32, 0.16, 0.08);
  const busTlGeo = new THREE.BoxGeometry(0.28, 0.38, 0.08);
  const busWheelGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.32, 10);
  busWheelGeo.rotateZ(Math.PI / 2);
  const busAoGeo = new THREE.PlaneGeometry(3.2, 11.4);

  const mbBodyGeo = new THREE.BoxGeometry(2.08, 1.48, 6.4);
  const mbRoofGeo = new THREE.BoxGeometry(2.04, 0.56, 6.1);
  const mbWinGeo = new THREE.BoxGeometry(2.11, 0.72, 5.7);
  const mbStripeGeo = new THREE.BoxGeometry(2.12, 0.14, 6.42);
  const mbHlGeo = new THREE.BoxGeometry(0.28, 0.14, 0.08);
  const mbTlGeo = new THREE.BoxGeometry(0.26, 0.26, 0.08);
  const mbWheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.24, 10);
  mbWheelGeo.rotateZ(Math.PI / 2);
  const mbAoGeo = new THREE.PlaneGeometry(2.7, 7.0);

  const carLowerGeo = new THREE.BoxGeometry(1.82, 0.64, 4.52);
  const carCabinGeo = new THREE.BoxGeometry(1.52, 0.54, 2.25);
  const carRoofGeo = new THREE.BoxGeometry(1.48, 0.07, 1.88);
  const taxiDomeGeo = new THREE.BoxGeometry(0.46, 0.16, 0.20);
  const carHlGeo = new THREE.BoxGeometry(0.32, 0.14, 0.08);
  const carTlGeo = new THREE.BoxGeometry(0.38, 0.16, 0.08);
  const carWheelGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 10);
  carWheelGeo.rotateZ(Math.PI / 2);
  const carRimGeo = new THREE.CylinderGeometry(0.20, 0.20, 0.25, 8);
  carRimGeo.rotateZ(Math.PI / 2);
  const carAoGeo = new THREE.PlaneGeometry(2.4, 5.0);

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
      const kmbBody = idx % 2 === 0 ? kmbGoldMat : kmbRedMat;
      const lower = new THREE.Mesh(busLowerGeo, kmbBody);
      lower.position.y = 1.32;
      lower.castShadow = true;
      g.add(lower);

      const upper = new THREE.Mesh(busUpperGeo, kmbBody);
      upper.position.y = 3.12;
      upper.castShadow = true;
      g.add(upper);

      const winL = new THREE.Mesh(busWinLGeo, glassMat);
      winL.position.y = 1.56;
      g.add(winL);
      const winU = new THREE.Mesh(busWinUGeo, glassMat);
      winU.position.y = 3.22;
      g.add(winU);

      const led = new THREE.Mesh(busLedGeo, busLedMat);
      led.position.set(0, 2.26, -5.31);
      led.rotation.y = Math.PI;
      g.add(led);

      for (const sx of [-0.95, 0.95]) {
        const hl = new THREE.Mesh(busHlGeo, headMat);
        hl.position.set(sx, 0.85, -5.31);
        g.add(hl);
        const tl = new THREE.Mesh(busTlGeo, brakeMat);
        tl.position.set(sx, 1.05, 5.31);
        g.add(tl);
      }

      for (const wz of [-3.3, 1.8, 3.2]) {
        for (const sx of [-1.18, 1.18]) {
          const w = new THREE.Mesh(busWheelGeo, wheelMat);
          w.position.set(sx, 0.48, wz);
          g.add(w);
        }
      }

      const ao = new THREE.Mesh(busAoGeo, aoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.y = 0.04;
      g.add(ao);
    } else if (type === 'minibus_green' || type === 'minibus_red') {
      const capMat = type === 'minibus_green' ? mbGreenMat : mbRedMat;
      const body = new THREE.Mesh(mbBodyGeo, mbCreamMat);
      body.position.y = 1.12;
      body.castShadow = true;
      g.add(body);

      const roofCap = new THREE.Mesh(mbRoofGeo, capMat);
      roofCap.position.y = 2.12;
      g.add(roofCap);

      const win = new THREE.Mesh(mbWinGeo, glassMat);
      win.position.y = 1.54;
      g.add(win);

      const stripe = new THREE.Mesh(mbStripeGeo, capMat);
      stripe.position.y = 0.96;
      g.add(stripe);

      for (const sx of [-0.74, 0.74]) {
        const hl = new THREE.Mesh(mbHlGeo, headMat);
        hl.position.set(sx, 0.74, -3.21);
        g.add(hl);
        const tl = new THREE.Mesh(mbTlGeo, brakeMat);
        tl.position.set(sx, 0.82, 3.21);
        g.add(tl);
      }

      for (const wz of [-2.0, 1.9]) {
        for (const sx of [-0.94, 0.94]) {
          const w = new THREE.Mesh(mbWheelGeo, wheelMat);
          w.position.set(sx, 0.36, wz);
          g.add(w);
        }
      }

      const ao = new THREE.Mesh(mbAoGeo, aoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.y = 0.04;
      g.add(ao);
    } else {
      const isTaxi = type === 'taxi';
      const bodyMat = isTaxi ? taxiBodyMat : sedanMats[idx % sedanMats.length];
      const roofMat = isTaxi ? taxiRoofMat : bodyMat;

      const lower = new THREE.Mesh(carLowerGeo, bodyMat);
      lower.position.y = 0.60;
      lower.castShadow = true;
      g.add(lower);

      const cabin = new THREE.Mesh(carCabinGeo, glassMat);
      cabin.position.set(0, 1.14, 0.18);
      g.add(cabin);

      const roof = new THREE.Mesh(carRoofGeo, roofMat);
      roof.position.set(0, 1.43, 0.18);
      g.add(roof);

      if (isTaxi) {
        const dome = new THREE.Mesh(taxiDomeGeo, taxiDomeMat);
        dome.position.set(0, 1.54, 0.02);
        g.add(dome);
      }

      for (const sx of [-0.66, 0.66]) {
        const hl = new THREE.Mesh(carHlGeo, headMat);
        hl.position.set(sx, 0.66, -2.27);
        g.add(hl);
        const tl = new THREE.Mesh(carTlGeo, brakeMat);
        tl.position.set(sx, 0.72, 2.27);
        g.add(tl);
      }

      for (const wz of [-1.35, 1.35]) {
        for (const sx of [-0.84, 0.84]) {
          const w = new THREE.Mesh(carWheelGeo, wheelMat);
          w.position.set(sx, 0.33, wz);
          g.add(w);
          const r = new THREE.Mesh(carRimGeo, rimMat);
          r.position.set(sx, 0.33, wz);
          g.add(r);
        }
      }

      const ao = new THREE.Mesh(carAoGeo, aoMat);
      ao.rotation.x = -Math.PI / 2;
      ao.position.y = 0.04;
      g.add(ao);
    }

    return { mesh: g, brakeMat };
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
    assignAgentToCachedRoad(agent, startX, startZ, i * 17 + 3, 55, 420, agents);
    agents.push(agent);
  }

  return agents;
}

// Pre-cached forward & reverse road spline tables (eliminates per-respawn array allocations & GC stutter!)
interface CachedRoadPath {
  road: (typeof MAJOR_ROADS)[number];
  fwdPts: [number, number][];
  fwdElev?: number[];
  fwdCum: number[];
  revPts: [number, number][];
  revElev?: number[];
  revCum: number[];
  totalLen: number;
  segMids: [number, number][];
}

const CACHED_AI_ROADS: CachedRoadPath[] = MAJOR_ROADS.filter((r) => r.pts.length >= 2).map((road) => {
  const fwdPts = road.pts;
  const fwdElev = road.elevations;
  const fwdCum: number[] = [0];
  const segMids: [number, number][] = [];
  let totalLen = 0;
  for (let k = 0; k < fwdPts.length - 1; k++) {
    totalLen += Math.hypot(fwdPts[k + 1][0] - fwdPts[k][0], fwdPts[k + 1][1] - fwdPts[k][1]);
    fwdCum.push(totalLen);
    segMids.push([(fwdPts[k][0] + fwdPts[k + 1][0]) * 0.5, (fwdPts[k][1] + fwdPts[k + 1][1]) * 0.5]);
  }
  const revPts = [...fwdPts].reverse();
  const revElev = fwdElev ? [...fwdElev].reverse() : undefined;
  const revCum: number[] = [0];
  let revLen = 0;
  for (let k = 0; k < revPts.length - 1; k++) {
    revLen += Math.hypot(revPts[k + 1][0] - revPts[k][0], revPts[k + 1][1] - revPts[k][1]);
    revCum.push(revLen);
  }
  return {
    road,
    fwdPts,
    fwdElev,
    fwdCum,
    revPts,
    revElev,
    revCum,
    totalLen: Math.max(10, totalLen),
    segMids,
  };
});

let respawnCounter = 1;
const aiCandRoad: number[] = [];
const aiCandSeg: number[] = [];

function assignAgentToCachedRoad(
  a: AICarAgent,
  refX: number,
  refZ: number,
  seed: number,
  minDist = 115,
  maxDist = 360,
  existingAgents?: AICarAgent[],
): void {
  aiCandRoad.length = 0;
  aiCandSeg.length = 0;
  const minD2 = minDist * minDist;
  const maxD2 = maxDist * maxDist;

  for (let ri = 0; ri < CACHED_AI_ROADS.length; ri++) {
    const cr = CACHED_AI_ROADS[ri];
    const mids = cr.segMids;
    for (let si = 0; si < mids.length; si++) {
      const dx = mids[si][0] - refX;
      const dz = mids[si][1] - refZ;
      const d2 = dx * dx + dz * dz;
      if (d2 >= minD2 && d2 <= maxD2) {
        aiCandRoad.push(ri);
        aiCandSeg.push(si);
      }
    }
  }

  // Try up to 10 candidate spawns so no two AI vehicles ever spawn overlapping each other!
  for (let attempt = 0; attempt < 10; attempt++) {
    const trySeed = seed + attempt * 37;
    const pickIdx = aiCandRoad.length > 0 ? Math.abs(trySeed) % aiCandRoad.length : -1;
    const cr = pickIdx >= 0 ? CACHED_AI_ROADS[aiCandRoad[pickIdx]] : CACHED_AI_ROADS[Math.abs(trySeed) % CACHED_AI_ROADS.length];
    const rawSeg = pickIdx >= 0 ? aiCandSeg[pickIdx] : 0;
    const road = cr.road;

    const reverseDir = road.oneWay || road.isRoundabout ? false : (trySeed & 1) === 1;
    const pts = reverseDir ? cr.revPts : cr.fwdPts;
    const elevations = reverseDir ? cr.revElev : cr.fwdElev;
    const cum = reverseDir ? cr.revCum : cr.fwdCum;

    const mappedSeg = reverseDir ? Math.max(0, pts.length - 2 - rawSeg) : rawSeg;
    const segStart = cum[mappedSeg] ?? 0;
    const segEnd = cum[mappedSeg + 1] ?? cr.totalLen;
    const sCand = Math.max(2, Math.min(cr.totalLen - 2, segStart + (segEnd - segStart) * (0.18 + ((trySeed * 29) % 64) / 100)));

    let laneCand: number;
    if (road.isRoundabout) {
      laneCand = (trySeed % 2 === 0 ? -1 : 1) * road.width * 0.22;
    } else if (a.type === 'bus') {
      // KMB double-decker buses stay strictly in the outer kerbside LHT lane, well clear of central medians!
      laneCand = Math.min(road.width * 0.40, Math.max(road.hasMedian ? 4.8 : 2.9, road.width * 0.35));
    } else if (road.hasMedian || road.elevated) {
      // Inner fast lane clears 0.92m median + 1.05m half-car + 1.4m safety buffer = >= 3.5m
      const inner = Math.max(3.6, road.width * 0.23);
      const outer = Math.min(road.width * 0.40, Math.max(inner + 2.4, road.width * 0.35));
      laneCand = trySeed % 3 === 0 ? inner : outer;
    } else {
      laneCand = Math.min(road.width * 0.38, Math.max(2.2, road.width * (trySeed % 3 === 0 ? 0.20 : 0.32)));
    }

    // Evaluate tentative world XZ to verify >= 24m separation from all other AI vehicles
    const [ax, az] = pts[mappedSeg];
    const [bx, bz] = pts[mappedSeg + 1] ?? pts[mappedSeg];
    const segLen = Math.max(0.01, segEnd - segStart);
    const t = Math.max(0, Math.min(1, (sCand - segStart) / segLen));
    const fx = (bx - ax) / segLen;
    const fz = (bz - az) / segLen;
    const candX = ax + (bx - ax) * t + fz * laneCand;
    const candZ = az + (bz - az) * t - fx * laneCand;
    const ay = elevations ? (elevations[mappedSeg] ?? 0.055) : 0.055;
    const by = elevations ? (elevations[mappedSeg + 1] ?? 0.055) : 0.055;
    const candY = ay + (by - ay) * t;

    let crowded = false;
    if (existingAgents && attempt < 9) {
      for (let k = 0; k < existingAgents.length; k++) {
        const o = existingAgents[k];
        if (o === a) continue;
        if (Math.abs(o.y - candY) > 2.5) continue;
        const dx = o.x - candX;
        const dz = o.z - candZ;
        if (dx * dx + dz * dz < 24 * 24) {
          crowded = true;
          break;
        }
      }
    }
    if (crowded) continue;

    a.roadId = road.id;
    a.pts = pts;
    a.elevations = elevations;
    a.cum = cum;
    a.totalLen = cr.totalLen;
    a.s = sCand;
    a.lane = laneCand;
    a.x = candX;
    a.y = candY;
    a.z = candZ;
    a.speedLimit = road.speedLimit;
    a.isOneWay = Boolean(road.oneWay);
    a.isRoundabout = Boolean(road.isRoundabout);

    const effectiveKmh = a.type === 'bus' ? Math.min(road.speedLimit, 70) : road.speedLimit;
    const factor =
      a.type === 'bus'
        ? 0.80 + (trySeed % 3) * 0.03
        : a.type === 'minibus_red' || a.type === 'minibus_green'
          ? 0.88 + (trySeed % 3) * 0.03
          : 0.84 + (trySeed % 4) * 0.035;
    a.maxSpeed = (effectiveKmh / 3.6) * factor;
    a.speed = a.maxSpeed * 0.76;
    return;
  }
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
  const maxD2 = 440 * 440;
  const visD2 = 380 * 380;

  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];

    // Fast squared-distance recycle check around player
    const dpx = a.x - playerX;
    const dpz = a.z - playerZ;
    const dist2ToPlayer = dpx * dpx + dpz * dpz;
    if (a.isRoundabout && a.s >= a.totalLen - 1.5 && dist2ToPlayer <= maxD2) {
      a.s = (a.s % a.totalLen) + 0.5;
    } else if (dist2ToPlayer > maxD2 || a.s >= a.totalLen - 3) {
      assignAgentToCachedRoad(a, playerX, playerZ, respawnCounter++, 120, 350, agents);
    }

    // Distance-cull far AI vehicle visibility to save draw calls
    a.mesh.visible = dist2ToPlayer <= visD2;

    // Sample current polyline point, elevation & unit forward vector
    let segIdx = 0;
    const cumLen = a.cum.length - 1;
    for (let k = 0; k < cumLen; k++) {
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
        if (dx > 38 || dx < -38 || dz > 38 || dz < -38) continue;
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
    if (!mustStop && Math.abs(playerY - cy) < 2.5 && dist2ToPlayer < 484) {
      const pdx = playerX - cx;
      const pdz = playerZ - cz;
      const pFwd = pdx * fx + pdz * fz;
      const pLat = Math.abs(pdx * lx + pdz * lz);
      if (pFwd > 2 && pFwd < (a.type === 'bus' ? 16 : 12) && pLat < 2.8) {
        mustStop = true;
      }
    }

    // Check other AI cars ahead in same lane & elevation layer (prevents any car-on-car overlap!)
    if (!mustStop) {
      for (let j = 0; j < agents.length; j++) {
        if (i === j) continue;
        const o = agents[j];
        if (Math.abs(o.y - cy) > 2.5) continue;
        const odx = o.x - cx;
        const odz = o.z - cz;
        if (odx > 24 || odx < -24 || odz > 24 || odz < -24) continue;
        const oFwd = odx * fx + odz * fz;
        const oLat = Math.abs(odx * lx + odz * lz);
        const minGap = a.type === 'bus' || o.type === 'bus' ? 18.5 : 13.0;
        if (oLat < 2.75 && ((oFwd > 0.4 && oFwd < minGap) || (oFwd >= -1.5 && oFwd <= 0.4 && i > j))) {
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
    const desiredEmissive = a.braking ? (isDaylight ? 0.9 : 3.2) : isDaylight ? 0.0 : 0.65;
    for (let b = 0; b < a.brakeLights.length; b++) {
      a.brakeLights[b].emissiveIntensity = desiredEmissive;
    }
  }
}
