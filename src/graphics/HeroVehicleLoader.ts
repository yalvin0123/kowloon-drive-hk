import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { DEFAULT_VEHICLE_SPEC, type VehicleSpec } from '../data/vehicleSpecs';
import { getProceduralPbrPack } from './PbrTextures';

export type CameraViewMode = 'chase' | 'cockpit' | 'hood' | 'street' | 'bumper' | 'orbit';

export interface VehicleManifestEntry {
  id: string;
  name: string;
  shortName?: string;
  labelZh?: string;
  category?: string;
  ready: boolean;
  milestone?: number;
  forwardAxis?: string;
  glbUrl: string;
  lodUrl?: string;
  sizeMB?: number;
  lodSizeMB?: number;
  primitiveCount?: number;
  dimensionsM?: { width: number; length: number; height: number };
  wheelbaseM?: number;
  trackWidthM?: number;
  wheelRadiusM?: number;
  wheelHubsGltf?: Record<string, [number, number, number]>;
  cameraAnchorsGltf?: Record<string, [number, number, number]>;
}

export interface HeroVehicleLights {
  headlights: boolean;
  braking: boolean;
  reversing: boolean;
  signalLeft: boolean;
  signalRight: boolean;
  patrolBar: boolean;
}

export interface WheelDebugState {
  name: string;
  localPos: [number, number, number];
  rotX: number;
  rotY: number;
}

export interface HeroVehicleHandle {
  vehicleId: string;
  root: THREE.Group;
  chassisMesh: THREE.Object3D;
  wheels: (THREE.Object3D | null)[];       // [FL, FR, RL, RR] (+ optional [ML, MR])
  knuckles: (THREE.Object3D | null)[];     // [FL, FR]
  wheelRestLocalPos: THREE.Vector3[];      // always 4 physics mounts [FL, FR, RL, RR] in -Z root space
  wheelRadius: number;
  dimensions: { width: number; length: number; height: number };
  anchors: Record<CameraViewMode, THREE.Vector3>;
  update: (
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    steerAngle: number,
    wheelSpinRad: number,
    suspOffsetY: number[],
    lights: HeroVehicleLights,
    simTime: number,
    camMode?: CameraViewMode,
    groundClearance?: number,
  ) => void;
  setLightsIntensity: (isNight: boolean, isGolden?: boolean) => void;
  triggerBackfire: () => void;
  getWheelDebugState: () => WheelDebugState[];
  dispose: () => void;
}

let sharedDraco: DRACOLoader | null = null;
function getSharedDracoLoader(): DRACOLoader {
  if (!sharedDraco) {
    sharedDraco = new DRACOLoader();
    sharedDraco.setDecoderPath('./draco/');
  }
  return sharedDraco;
}

function createSoftFlareTexture(innerHex: string, midHex: string): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 2, S * 0.5, S * 0.5, S * 0.49);
  g.addColorStop(0.0, innerHex);
  g.addColorStop(0.28, midHex);
  g.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createVolumetricBeamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xfff1cc) },
      uOpacity: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float lengthFade = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.86, vUv.y);
        float edge = pow(abs(dot(normalize(vNormal), normalize(vViewDir))), 1.65);
        float alpha = uOpacity * lengthFade * edge;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function upgradeToClearcoat(oldMat: THREE.MeshStandardMaterial, isGtr: boolean, isBus: boolean): THREE.MeshPhysicalMaterial {
  const pbr = getProceduralPbrPack();
  return new THREE.MeshPhysicalMaterial({
    name: oldMat.name,
    color: isGtr ? new THREE.Color(0x20252d) : oldMat.color.clone(),
    map: oldMat.map,
    normalMap: oldMat.normalMap,
    normalScale: oldMat.normalScale.clone(),
    roughnessMap: oldMat.roughnessMap,
    metalnessMap: oldMat.metalnessMap,
    aoMap: oldMat.aoMap,
    aoMapIntensity: oldMat.aoMapIntensity,
    emissive: oldMat.emissive.clone(),
    emissiveMap: oldMat.emissiveMap,
    emissiveIntensity: oldMat.emissiveIntensity,
    roughness: isBus ? 0.28 : 0.18,
    metalness: isGtr ? 0.42 : isBus ? 0.16 : 0.30,
    clearcoat: isBus ? 0.76 : 1.0,
    clearcoatRoughness: isBus ? 0.11 : 0.04,
    clearcoatNormalMap: pbr.carFlakeNormal,
    clearcoatNormalScale: new THREE.Vector2(isBus ? 0.07 : 0.15, isBus ? 0.07 : 0.15),
    envMapIntensity: isBus ? 0.90 : 1.24,
    reflectivity: 0.94,
    ior: 1.52,
    transmission: 0,
  });
}

const TEX_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'envMap',
] as const;

function disposeObject3D(obj: THREE.Object3D): void {
  const pbr = getProceduralPbrPack();
  const sharedPbr = new Set<THREE.Texture>([
    pbr.carFlakeNormal,
    pbr.brushedMetalNormal,
    pbr.brushedMetalRough,
    pbr.leafClusterAlbedo,
    pbr.leafClusterAlpha,
    pbr.wireMeshAlpha,
  ]);
  const disposedTex = new Set<THREE.Texture>();
  const disposedMat = new Set<THREE.Material>();
  const disposedGeo = new Set<THREE.BufferGeometry>();
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry && !disposedGeo.has(mesh.geometry)) {
      disposedGeo.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const matOrArr = (mesh as { material?: THREE.Material | THREE.Material[] }).material;
    if (!matOrArr) return;
    const mats = Array.isArray(matOrArr) ? matOrArr : [matOrArr];
    for (const m of mats) {
      if (!m || disposedMat.has(m)) continue;
      disposedMat.add(m);
      const rec = m as unknown as Record<string, unknown>;
      for (const slot of TEX_SLOTS) {
        const tex = rec[slot];
        if (tex && tex instanceof THREE.Texture && !sharedPbr.has(tex) && !disposedTex.has(tex)) {
          disposedTex.add(tex);
          tex.dispose();
        }
      }
      m.dispose();
    }
  });
}

/**
 * Generic Milestone 1/2 playable vehicle loader supporting all 7 HK vehicles.
 * Contract: glTF +Z forward (+X left, +Y up) -> mounted inside visualPivot rotated PI around Y for -Z physics forward.
 */
export async function loadPlayableVehicle(
  entry: VehicleManifestEntry,
  spec: VehicleSpec = DEFAULT_VEHICLE_SPEC,
): Promise<HeroVehicleHandle> {
  const loader = new GLTFLoader();
  loader.setDRACOLoader(getSharedDracoLoader());

  const gltf = await loader.loadAsync(entry.glbUrl);
  const root = new THREE.Group();
  root.name = `HeroVehicle_${entry.id}`;
  const model = gltf.scene;
  const visualPivot = new THREE.Group();
  visualPivot.name = `VisualPivot_${entry.id}`;
  visualPivot.rotation.y = Math.PI;
  visualPivot.add(model);
  root.add(visualPivot);

  const isGtr = entry.id === 'gtr_patrol';
  const isBus = spec.massKg >= 8000 || (entry.dimensionsM?.length ?? 0) >= 8.0;

  // Measure fallback dimensions directly from the mounted model if manifest omits them
  root.updateMatrixWorld(true);
  const modelBox = new THREE.Box3().setFromObject(model);
  const boxSize = new THREE.Vector3();
  modelBox.getSize(boxSize);
  const dims = {
    width: entry.dimensionsM?.width ?? (boxSize.x > 0.5 ? boxSize.x : spec.chassisHalfExtents[0] * 2),
    length: entry.dimensionsM?.length ?? (boxSize.z > 0.5 ? boxSize.z : spec.chassisHalfExtents[2] * 2),
    height: entry.dimensionsM?.height ?? (boxSize.y > 0.5 ? boxSize.y : spec.chassisHalfExtents[1] * 2 + 0.5),
  };
  const halfW = dims.width * 0.5;
  const halfL = dims.length * 0.5;
  const wheelRadius = entry.wheelRadiusM ?? spec.wheelRadius;

  const find = (name: string): THREE.Object3D | null => {
    let hit: THREE.Object3D | null = null;
    model.traverse((obj) => {
      if (!hit && obj.name === name) hit = obj;
    });
    return hit;
  };

  const chassis = find('Chassis') ?? model;
  const wheelFL = find('Wheel_FL');
  const wheelFR = find('Wheel_FR');
  const wheelRL = find('Wheel_RL');
  const wheelRR = find('Wheel_RR');
  const wheelML = find('Wheel_ML');
  const wheelMR = find('Wheel_MR');
  const knuckleFL = find('Knuckle_FL');
  const knuckleFR = find('Knuckle_FR');

  const wheels: (THREE.Object3D | null)[] = [wheelFL, wheelFR, wheelRL, wheelRR];
  if (wheelML || wheelMR) {
    wheels.push(wheelML, wheelMR);
  }
  const knuckles: (THREE.Object3D | null)[] = [knuckleFL, knuckleFR];

  // Always compute 4 physics raycast wheel mounts [FL, FR, RL, RR] in root (-Z forward) space
  root.updateMatrixWorld(true);
  const wheelRestLocalPos: THREE.Vector3[] = [];
  const defaultTrackHalf = (entry.trackWidthM ?? dims.width * 0.80) * 0.5;
  const defaultWbHalf = (entry.wheelbaseM ?? dims.length * 0.58) * 0.5;
  const defaultOffsets = [
    new THREE.Vector3(-defaultTrackHalf, wheelRadius, -defaultWbHalf),
    new THREE.Vector3(defaultTrackHalf, wheelRadius, -defaultWbHalf),
    new THREE.Vector3(-defaultTrackHalf, wheelRadius, defaultWbHalf),
    new THREE.Vector3(defaultTrackHalf, wheelRadius, defaultWbHalf),
  ];
  for (let i = 0; i < 4; i++) {
    const obj = i < 2 ? (knuckles[i] ?? wheels[i]) : wheels[i];
    if (obj) {
      const wp = new THREE.Vector3();
      obj.getWorldPosition(wp);
      root.worldToLocal(wp);
      wheelRestLocalPos.push(wp);
    } else {
      wheelRestLocalPos.push(defaultOffsets[i].clone());
    }
  }

  // Record base local Y for each wheel/knuckle (including optional ML/MR tri-axle)
  const baseNodeY: number[] = [];
  for (let i = 0; i < wheels.length; i++) {
    const node = i < 2 ? (knuckles[i] ?? wheels[i]) : wheels[i];
    baseNodeY.push(node ? node.position.y : wheelRadius);
  }

  // Camera anchors in root (-Z forward) space, scaled cleanly for sedans, SUVs, and 12m double-deckers
  const getAnchor = (name: string, key: string, fallback: THREE.Vector3): THREE.Vector3 => {
    const emp = find(name);
    if (emp) {
      const v = new THREE.Vector3();
      emp.getWorldPosition(v);
      root.worldToLocal(v);
      return v;
    }
    const man = entry.cameraAnchorsGltf?.[key];
    if (man && man.length === 3) {
      // glTF (+Z fwd, +X left) -> physics (-Z fwd, -X left) via 180 deg Y rotation
      return new THREE.Vector3(-man[0], man[1], -man[2]);
    }
    return fallback;
  };

  const chaseFb = isBus
    ? new THREE.Vector3(0, dims.height + 1.4, halfL + 8.0)
    : new THREE.Vector3(0, Math.max(1.85, dims.height * 1.28), Math.max(5.65, halfL + 3.4));
  const cockpitFb = isBus
    ? new THREE.Vector3(0.58, 2.15, -(halfL - 1.35))
    : new THREE.Vector3(0.38, Math.max(1.16, dims.height * 0.78), 0.14);
  const streetFb = isBus
    ? new THREE.Vector3(0.0, 2.55, -(halfL - 0.65))
    : new THREE.Vector3(0.0, Math.max(1.36, dims.height * 0.92), -(halfL * 0.14));
  const bumperFb = new THREE.Vector3(0, isBus ? 1.15 : 0.78, -(halfL + 0.08));
  const hoodFb = new THREE.Vector3(0, isBus ? dims.height * 0.78 : Math.max(1.28, dims.height * 0.85), -(halfL * 0.30));
  const orbitFb = new THREE.Vector3(0, isBus ? dims.height * 0.52 : Math.max(0.92, dims.height * 0.55), 0);

  const bumperRaw = getAnchor('Cam_Bumper', 'bumper', bumperFb);
  bumperRaw.y = Math.max(bumperRaw.y, isBus ? 1.0 : 0.76);
  bumperRaw.z = Math.min(bumperRaw.z, -(halfL - 0.1));
  const hoodRaw = getAnchor('Cam_Hood', 'hood', hoodFb);
  hoodRaw.y = Math.max(hoodRaw.y, isBus ? 2.2 : 1.24);
  const anchors: Record<CameraViewMode, THREE.Vector3> = {
    chase: getAnchor('Cam_Chase', 'chase', chaseFb),
    cockpit: cockpitFb,
    hood: hoodRaw,
    street: streetFb,
    bumper: bumperRaw,
    orbit: getAnchor('Cam_Orbit', 'orbit', orbitFb),
  };

  // Collect standardized & legacy emissive materials + strip stray transmission + cap <= 6 shadow casters
  const headMats: THREE.MeshStandardMaterial[] = [];
  const brakeMats: THREE.MeshStandardMaterial[] = [];
  const indLMats: THREE.MeshStandardMaterial[] = [];
  const indRMats: THREE.MeshStandardMaterial[] = [];
  const reverseMats: THREE.MeshStandardMaterial[] = [];
  const roofSignMats: THREE.MeshStandardMaterial[] = [];
  const redBarMats: THREE.MeshStandardMaterial[] = [];
  const blueBarMats: THREE.MeshStandardMaterial[] = [];
  const upgradedMap = new Map<THREE.MeshStandardMaterial, THREE.MeshPhysicalMaterial>();
  let shadowCasterCount = 0;

  model.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    const mnCheck = mesh.name.toLowerCase();

    const isGlassOrLens =
      mnCheck.includes('glass') ||
      mnCheck.includes('window') ||
      mnCheck.includes('headlight') ||
      mnCheck.includes('taillight') ||
      mnCheck.includes('lightbar') ||
      mnCheck.includes('ind_') ||
      mnCheck.includes('reverse') ||
      mnCheck.includes('roofsign');

    const wantsShadow =
      !isGlassOrLens &&
      (mnCheck.includes('livery') ||
        mnCheck.includes('trim') ||
        mnCheck.includes('body') ||
        mnCheck.includes('chassis') ||
        mnCheck.includes('wheel') ||
        mnCheck.includes('shell'));

    if (wantsShadow && shadowCasterCount < 6) {
      mesh.castShadow = true;
      shadowCasterCount++;
    } else {
      mesh.castShadow = false;
    }
    mesh.receiveShadow = true;

    const isArr = Array.isArray(mesh.material);
    const list = isArr ? (mesh.material as THREE.Material[]) : [mesh.material as THREE.Material];
    const nextList = list.slice();
    let swapped = false;

    for (let idx = 0; idx < list.length; idx++) {
      const m = list[idx];
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      // CRITICAL: Eliminate Three.js full-scene renderTransmissionPass!
      if (m instanceof THREE.MeshPhysicalMaterial && m.transmission > 0) {
        m.transmission = 0;
        m.needsUpdate = true;
      }

      const mn = m.name.toLowerCase();

      if (mn.includes('lightbar_red')) {
        redBarMats.push(m);
      } else if (mn.includes('lightbar_blue')) {
        blueBarMats.push(m);
      } else if (mn.includes('taillight_housing')) {
        m.color.setHex(0x282c34);
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0.0;
        m.roughness = 0.22;
        m.metalness = 0.72;
      } else if (mn.includes('mat_veh_headlight') || mn === 'light') {
        m.color.setHex(0xeaf4ff);
        m.roughness = 0.14;
        headMats.push(m);
      } else if (mn.includes('mat_veh_taillight') || mn.includes('red_glass')) {
        m.color.setHex(0x240204);
        m.roughness = 0.14;
        m.metalness = 0.08;
        m.emissive.setHex(0xff0812);
        m.emissiveIntensity = 0.15;
        brakeMats.push(m);
      } else if (mn.includes('mat_veh_reverse') || mn.includes('mat_gtr_reverse')) {
        m.color.setHex(0x1e2228);
        m.emissive.setHex(0xffffff);
        m.emissiveIntensity = 0.0;
        reverseMats.push(m);
      } else if (mn.includes('mat_veh_ind_l') || mn.includes('mat_gtr_ind_l')) {
        indLMats.push(m);
      } else if (mn.includes('mat_veh_ind_r') || mn.includes('mat_gtr_ind_r')) {
        indRMats.push(m);
      } else if (mn.includes('mat_veh_roofsign')) {
        m.emissive.setHex(0xffe9b0);
        m.emissiveIntensity = 0.6;
        roofSignMats.push(m);
      } else if (mn.includes('mat_veh_glass') || mn.includes('windows') || mn.includes('glass')) {
        if (!isGtr) m.color.setHex(0x121922);
        m.transparent = true;
        m.opacity = isGtr ? 0.44 : 0.56;
        m.roughness = 0.04;
        m.metalness = 0.22;
        m.envMapIntensity = 1.45;
      } else if (isGtr && mn.includes('red') && !mn.includes('lightbar')) {
        m.color.setHex(0x980812);
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0.0;
        m.roughness = 0.24;
        m.metalness = 0.28;
      } else if (isGtr && mn.includes('orange_glass')) {
        m.color.setHex(0x521f04);
        m.emissive.setHex(0x000000);
        m.emissiveIntensity = 0.0;
        m.transparent = true;
        m.opacity = 0.22;
        m.roughness = 0.22;
      } else if (isGtr && mn.includes('mirror')) {
        m.color.setHex(0x121418);
        m.metalness = 0.12;
        m.roughness = 0.80;
        m.envMapIntensity = 0.28;
      } else if (isGtr && mn.includes('internal')) {
        m.color.setHex(0x16191f);
        m.roughness = 0.86;
        m.metalness = 0.05;
        m.envMapIntensity = 0.22;
      } else if (isGtr && mn.includes('grille')) {
        m.color.setHex(0x1a1d22);
        m.roughness = 0.36;
        m.metalness = 0.55;
        m.envMapIntensity = 0.72;
      } else if (isGtr && mn.includes('swatches')) {
        m.color.setHex(0x980812);
        m.emissiveIntensity = 0.0;
        m.roughness = 0.28;
        m.metalness = 0.25;
      } else if (mn.includes('tire') || mn.includes('tyre') || mn.includes('rubber')) {
        m.roughness = 0.86;
        m.metalness = 0.02;
        if (isGtr) m.color.setHex(0x111214);
      } else if (mn.includes('rim') || mn.includes('chrome') || mn.includes('alloy') || mn.includes('metal') || mn.includes('exhaust')) {
        const pbr = getProceduralPbrPack();
        m.roughness = Math.min(m.roughness, 0.22);
        m.metalness = Math.max(m.metalness, 0.84);
        m.envMapIntensity = 1.40;
        if (!m.normalMap) {
          m.normalMap = pbr.brushedMetalNormal;
          m.normalScale.set(0.24, 0.24);
        }
        if (!m.roughnessMap) {
          m.roughnessMap = pbr.brushedMetalRough;
        }
      } else if (
        mn.includes('livery') ||
        mn.includes('chassis') ||
        mn.includes('body') ||
        mn.includes('paint') ||
        mn.includes('carpaint') ||
        mn.includes('shell') ||
        mn.includes('ext') ||
        mnCheck.includes('body') ||
        mnCheck.includes('chassis')
      ) {
        let phys = upgradedMap.get(m);
        if (!phys) {
          phys = upgradeToClearcoat(m, isGtr, isBus);
          upgradedMap.set(m, phys);
        }
        nextList[idx] = phys;
        swapped = true;
      }
    }

    if (swapped) {
      mesh.material = isArr ? nextList : nextList[0];
    }
  });

  // Dynamic dual-stop realistic ambient occlusion contact shadow scaled to vehicle footprint
  const sc = document.createElement('canvas');
  sc.width = 256;
  sc.height = 256;
  const sctx = sc.getContext('2d')!;
  const grad = sctx.createRadialGradient(128, 128, 22, 128, 128, 122);
  grad.addColorStop(0.0, 'rgba(0,0,0,0.92)');
  grad.addColorStop(0.42, 'rgba(0,0,0,0.68)');
  grad.addColorStop(0.74, 'rgba(0,0,0,0.24)');
  grad.addColorStop(1.0, 'rgba(0,0,0,0.0)');
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, 256, 256);
  const shadowTex = new THREE.CanvasTexture(sc);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.82,
  });
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(dims.width * 1.28, dims.length * 1.12),
    shadowMat,
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.025;
  root.add(shadowPlane);

  // Dimension-scaled headlight SpotLights, cones & flares
  const hlX = Math.max(0.52, halfW * 0.70);
  const hlY = isBus ? 0.92 : Math.max(0.66, dims.height * 0.48);
  const hlZ = -(halfL + 0.12);

  const spotL = new THREE.SpotLight(0xeef6ff, 0, isBus ? 185 : 165, Math.PI * 0.24, 0.88, 1.35);
  spotL.position.set(-hlX, hlY, hlZ);
  spotL.target.position.set(-hlX * 0.7, -0.25, hlZ - 42);
  const spotR = new THREE.SpotLight(0xeef6ff, 0, isBus ? 185 : 165, Math.PI * 0.24, 0.88, 1.35);
  spotR.position.set(hlX, hlY, hlZ);
  spotR.target.position.set(hlX * 0.7, -0.25, hlZ - 42);
  root.add(spotL, spotL.target, spotR, spotR.target);

  const coneGeo = new THREE.ConeGeometry(isBus ? 3.8 : 3.2, isBus ? 19.0 : 16.5, 20, 1, true);
  coneGeo.rotateX(Math.PI / 2);
  coneGeo.translate(0, 0, isBus ? -9.5 : -8.25);
  const beamMat = createVolumetricBeamMaterial();
  beamMat.uniforms.uColor.value.setHex(0xeaf4ff);
  const beamL = new THREE.Mesh(coneGeo, beamMat);
  beamL.position.set(-hlX, hlY - 0.04, hlZ + 0.03);
  beamL.rotation.x = -0.055;
  beamL.renderOrder = 10;
  const beamR = new THREE.Mesh(coneGeo, beamMat);
  beamR.position.set(hlX, hlY - 0.04, hlZ + 0.03);
  beamR.rotation.x = -0.055;
  beamR.renderOrder = 10;
  root.add(beamL, beamR);

  const headFlareTex = createSoftFlareTexture('rgba(240,248,255,0.95)', 'rgba(180,220,255,0.34)');
  const headFlareMat = new THREE.SpriteMaterial({
    map: headFlareTex,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    opacity: 0.0,
  });
  const headFlareL = new THREE.Sprite(headFlareMat);
  headFlareL.position.set(-hlX, hlY, hlZ);
  headFlareL.scale.set(0.88, 0.56, 1);
  const headFlareR = new THREE.Sprite(headFlareMat);
  headFlareR.position.set(hlX, hlY, hlZ);
  headFlareR.scale.set(0.88, 0.56, 1);
  root.add(headFlareL, headFlareR);

  // Dimension-scaled reverse LEDs
  const revLedMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.0 });
  const revGeo = new THREE.BoxGeometry(0.20, 0.055, 0.04);
  const revL = new THREE.Mesh(revGeo, revLedMat);
  revL.position.set(-hlX * 0.62, hlY, halfL - 0.08);
  const revR = new THREE.Mesh(revGeo, revLedMat);
  revR.position.set(hlX * 0.62, hlY, halfL - 0.08);
  root.add(revL, revR);

  // Dimension-scaled amber LED turn indicators
  const amberFlareTex = createSoftFlareTexture('rgba(255,195,45,0.98)', 'rgba(255,120,0,0.42)');
  const indLedMatL = new THREE.MeshBasicMaterial({ color: 0xffa000, transparent: true, opacity: 0.0 });
  const indLedMatR = new THREE.MeshBasicMaterial({ color: 0xffa000, transparent: true, opacity: 0.0 });
  const indFlareMatL = new THREE.SpriteMaterial({
    map: amberFlareTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.0,
  });
  const indFlareMatR = new THREE.SpriteMaterial({
    map: amberFlareTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.0,
  });
  const cornerGeo = new THREE.BoxGeometry(0.14, 0.055, 0.08);
  const mirGeo = new THREE.BoxGeometry(0.055, 0.032, 0.12);
  const addIndEmitter = (x: number, y: number, z: number, side: 'L' | 'R', isMirror = false) => {
    const m = new THREE.Mesh(isMirror ? mirGeo : cornerGeo, side === 'L' ? indLedMatL : indLedMatR);
    m.position.set(x, y, z);
    const sp = new THREE.Sprite(side === 'L' ? indFlareMatL : indFlareMatR);
    sp.position.set(x + (side === 'L' ? -0.04 : 0.04), y, z + (z < 0 ? -0.05 : 0.05));
    const s = isMirror ? 0.34 : 0.56;
    sp.scale.set(s, s * 0.72, 1);
    root.add(m, sp);
    return { m, sp };
  };
  const indX = Math.max(0.68, halfW * 0.80);
  const indLeftEmitters = [
    addIndEmitter(-indX, hlY - 0.03, -(halfL - 0.18), 'L'),
    addIndEmitter(-indX, hlY + 0.08, halfL - 0.10, 'L'),
  ];
  const indRightEmitters = [
    addIndEmitter(indX, hlY - 0.03, -(halfL - 0.18), 'R'),
    addIndEmitter(indX, hlY + 0.08, halfL - 0.10, 'R'),
  ];
  if (isGtr) {
    indLeftEmitters.push(addIndEmitter(-0.97, 1.02, -0.58, 'L', true));
    indRightEmitters.push(addIndEmitter(0.97, 1.02, -0.58, 'R', true));
  }

  // Subtle crimson brake ground bounce behind rear bumper
  const brakeBounce = new THREE.PointLight(0xff0812, 0, isBus ? 9.5 : 7.5, 2.2);
  brakeBounce.position.set(0, isBus ? 0.90 : 0.62, halfL + 0.22);
  root.add(brakeBounce);

  // Patrol bar lights & flares (only created for vehicles with patrol bar)
  const hasPatrol = spec.hasPatrolBar || redBarMats.length > 0 || blueBarMats.length > 0;
  let patrolLightL: THREE.PointLight | null = null;
  let patrolLightR: THREE.PointLight | null = null;
  let redFlare: THREE.Sprite | null = null;
  let blueFlare: THREE.Sprite | null = null;
  let redFlareMat: THREE.SpriteMaterial | null = null;
  let blueFlareMat: THREE.SpriteMaterial | null = null;
  if (hasPatrol) {
    patrolLightL = new THREE.PointLight(0xff1418, 0, 13, 2.0);
    patrolLightL.position.set(-0.44, dims.height + 0.96, 0.08);
    patrolLightR = new THREE.PointLight(0x1a6dff, 0, 13, 2.0);
    patrolLightR.position.set(0.44, dims.height + 0.96, 0.08);
    const redFlareTex = createSoftFlareTexture('rgba(255,60,60,0.82)', 'rgba(255,20,20,0.22)');
    const blueFlareTex = createSoftFlareTexture('rgba(80,160,255,0.82)', 'rgba(20,90,255,0.22)');
    redFlareMat = new THREE.SpriteMaterial({
      map: redFlareTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.0,
    });
    blueFlareMat = new THREE.SpriteMaterial({
      map: blueFlareTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.0,
    });
    redFlare = new THREE.Sprite(redFlareMat);
    redFlare.position.set(-0.36, dims.height + 0.13, 0.06);
    redFlare.scale.set(0.95, 0.56, 1);
    blueFlare = new THREE.Sprite(blueFlareMat);
    blueFlare.position.set(0.36, dims.height + 0.13, 0.06);
    blueFlare.scale.set(0.95, 0.56, 1);
    root.add(patrolLightL, patrolLightR, redFlare, blueFlare);
  }

  // Twin titanium exhaust backfire flame cones on turbo sports cars (GT-R R35!)
  let flameL: THREE.Mesh | null = null;
  let flameR: THREE.Mesh | null = null;
  let flameMat: THREE.MeshBasicMaterial | null = null;
  let backfireTimer = 0;
  if (spec.hasTurbo && !isBus) {
    const flameGeo = new THREE.ConeGeometry(0.11, 0.58, 10, 1, true);
    flameGeo.rotateX(Math.PI / 2);
    flameGeo.translate(0, 0, 0.29);
    flameMat = new THREE.MeshBasicMaterial({
      color: 0xff8830,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    flameL = new THREE.Mesh(flameGeo, flameMat);
    flameL.position.set(-0.56, 0.30, halfL + 0.02);
    flameL.visible = false;
    flameR = new THREE.Mesh(flameGeo, flameMat);
    flameR.position.set(0.56, 0.30, halfL + 0.02);
    flameR.visible = false;
    root.add(flameL, flameR);
  }

  let nightBoost = 0.7;
  let showCones = false;
  let isDayMode = true;
  let lastSimTime = 0;

  return {
    vehicleId: entry.id,
    root,
    chassisMesh: chassis,
    wheels,
    knuckles,
    wheelRestLocalPos,
    wheelRadius,
    dimensions: dims,
    anchors,
    setLightsIntensity(isNight: boolean, isGolden = false) {
      nightBoost = isNight ? 2.1 : isGolden ? 1.25 : 0.7;
      showCones = isNight || isGolden;
      isDayMode = !isNight && !isGolden;
    },
    triggerBackfire() {
      if (flameL && flameR) {
        backfireTimer = 0.16;
      }
    },
    getWheelDebugState() {
      return wheels
        .map((w, idx) => {
          if (!w) return null;
          const p = new THREE.Vector3();
          w.getWorldPosition(p);
          root.worldToLocal(p);
          return {
            name: w.name || `Wheel_${idx}`,
            localPos: [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)] as [number, number, number],
            rotX: +w.rotation.x.toFixed(3),
            rotY: +((idx < 2 ? knuckles[idx]?.rotation.y : w.rotation.y) ?? 0).toFixed(3),
          };
        })
        .filter((x): x is WheelDebugState => x !== null);
    },
    dispose() {
      disposeObject3D(root);
      shadowTex.dispose();
      headFlareTex.dispose();
      amberFlareTex.dispose();
      if (redFlareMat?.map) redFlareMat.map.dispose();
      if (blueFlareMat?.map) blueFlareMat.map.dispose();
    },
    update(pos, quat, steerAngle, wheelSpinRad, suspOffsetY, lights, simTime, camMode = 'chase', groundClearance = 0) {
      const dt = Math.max(0.001, Math.min(0.05, simTime - lastSimTime));
      lastSimTime = simTime;

      root.position.copy(pos);
      root.quaternion.copy(quat);

      // Front steering (knuckles pivot around Y so calipers turn without spinning)
      if (knuckles[0]) knuckles[0].rotation.y = steerAngle;
      if (knuckles[1]) knuckles[1].rotation.y = steerAngle;

      // Wheel spin (around local X; visualPivot rotated 180 deg around Y -> +wheelSpinRad rolls forward)
      let avgSusp = 0;
      const rearAvg = ((suspOffsetY[2] ?? 0) + (suspOffsetY[3] ?? 0)) * 0.5;
      for (let i = 0; i < wheels.length; i++) {
        const w = wheels[i];
        const k = i < 2 ? knuckles[i] : null;
        const travel = i < 4 ? (suspOffsetY[i] ?? 0) : rearAvg;
        if (i < 4) avgSusp += travel;
        if (k) {
          k.position.y = baseNodeY[i] + travel;
        } else if (w) {
          w.position.y = baseNodeY[i] + travel;
        }
        if (w) {
          w.rotation.x = wheelSpinRad;
        }
      }
      avgSusp *= 0.25;

      const airLift = Math.max(0, groundClearance);
      shadowPlane.position.y = 0.025 + avgSusp - Math.min(0.4, airLift);
      shadowMat.opacity = Math.max(0.0, Math.min(0.88, 0.88 - airLift * 0.8));

      // Exhaust backfire shift plasma flame animation
      if (flameL && flameR && flameMat) {
        if (backfireTimer > 0) {
          backfireTimer = Math.max(0, backfireTimer - dt);
          const f = backfireTimer / 0.16;
          flameL.visible = true;
          flameR.visible = true;
          flameMat.opacity = f * 0.95;
          flameMat.color.setHex(f > 0.55 ? 0x80d4ff : 0xff7b1c);
          const lenScale = 0.65 + f * 0.85 + Math.sin(simTime * 90) * 0.18;
          flameL.scale.set(1, 1, lenScale);
          flameR.scale.set(1, 1, lenScale * 0.94);
        } else {
          flameL.visible = false;
          flameR.visible = false;
        }
      }

      // Front headlights + volumetric cones + glare sprites
      const hEmit = lights.headlights ? (isDayMode ? 2.8 : 4.4 * nightBoost) : 0.16;
      for (const m of headMats) {
        m.emissive.setHex(0xeaf4ff);
        m.emissiveIntensity = hEmit;
      }
      const spotInt = lights.headlights && !isDayMode ? (isBus ? 86 : 70) * nightBoost : 0;
      spotL.intensity = spotInt;
      spotR.intensity = spotInt;

      const coneTarget = lights.headlights && showCones ? (nightBoost > 1.6 ? 0.13 : 0.065) : 0.0;
      beamMat.uniforms.uOpacity.value = coneTarget;
      const hideInteriorBeams = camMode === 'bumper' || camMode === 'cockpit' || camMode === 'street';
      beamL.visible = coneTarget > 0.001 && !hideInteriorBeams;
      beamR.visible = beamL.visible;
      headFlareMat.opacity = lights.headlights ? (isDayMode ? 0.18 : Math.min(0.75, 0.30 * nightBoost)) : 0.0;
      headFlareL.visible = headFlareMat.opacity > 0.01 && !hideInteriorBeams;
      headFlareR.visible = headFlareL.visible;

      // Iconic HK Taxi roof sign / Bus LED route display
      const rsEmit = isDayMode ? 0.65 : nightBoost > 1.5 ? 2.8 : 1.6;
      for (const m of roofSignMats) {
        m.emissiveIntensity = rsEmit;
      }

      // Ruby taillights + strong crimson braking
      const bEmit = lights.braking ? 6.4 : lights.headlights ? 1.65 : 0.22;
      for (const m of brakeMats) {
        m.emissive.setHex(0xff0812);
        m.emissiveIntensity = bEmit;
      }
      brakeBounce.intensity = lights.braking
        ? 4.2 * (isDayMode ? 0.35 : nightBoost)
        : lights.headlights && !isDayMode
          ? 0.9 * nightBoost
          : 0.0;

      // Reverse lights strictly active in gear === -1
      const revOn = Boolean(lights.reversing);
      for (const m of reverseMats) {
        m.emissive.setHex(0xffffff);
        m.emissiveIntensity = revOn ? 4.2 : 0.0;
      }
      revLedMat.opacity = revOn ? 0.95 : 0.0;
      revL.visible = revOn;
      revR.visible = revOn;

      // Turn indicators
      const blink = Math.floor(simTime * 2.4) % 2 === 0;
      const onL = lights.signalLeft && blink;
      const onR = lights.signalRight && blink;
      for (const m of indLMats) {
        m.emissive.setHex(0xff9200);
        m.emissiveIntensity = onL ? 4.6 : 0.0;
      }
      for (const m of indRMats) {
        m.emissive.setHex(0xff9200);
        m.emissiveIntensity = onR ? 4.6 : 0.0;
      }
      indLedMatL.opacity = onL ? 0.98 : 0.0;
      indFlareMatL.opacity = onL ? 0.92 : 0.0;
      for (const em of indLeftEmitters) {
        em.m.visible = onL;
        em.sp.visible = onL;
      }
      indLedMatR.opacity = onR ? 0.98 : 0.0;
      indFlareMatR.opacity = onR ? 0.92 : 0.0;
      for (const em of indRightEmitters) {
        em.m.visible = onR;
        em.sp.visible = onR;
      }

      // Patrol bar strobes
      if (hasPatrol && patrolLightL && patrolLightR && redFlare && blueFlare && redFlareMat && blueFlareMat) {
        const inFrontCam = camMode === 'hood' || camMode === 'bumper' || camMode === 'cockpit' || camMode === 'street';
        if (lights.patrolBar) {
          const phase = Math.floor(simTime * 6.5) % 2 === 0;
          const redOn = phase;
          const blueOn = !phase;
          const barMult = isDayMode ? 0.55 : 0.88;
          for (const m of redBarMats) {
            m.emissive.setHex(0xff1014);
            m.emissiveIntensity = (redOn ? 4.8 : 0.18) * barMult;
          }
          for (const m of blueBarMats) {
            m.emissive.setHex(0x1460ff);
            m.emissiveIntensity = (blueOn ? 4.8 : 0.18) * barMult;
          }
          const lightMult = inFrontCam ? 0.0 : (isDayMode ? 1.4 : 4.8 * nightBoost);
          patrolLightL.intensity = redOn ? lightMult : 0.0;
          patrolLightR.intensity = blueOn ? lightMult : 0.0;
          const flarePeak = isDayMode ? 0.18 : Math.min(0.46, 0.24 * nightBoost);
          redFlareMat.opacity = inFrontCam || !redOn ? 0.0 : flarePeak;
          blueFlareMat.opacity = inFrontCam || !blueOn ? 0.0 : flarePeak;
          redFlare.visible = redFlareMat.opacity > 0.01;
          blueFlare.visible = blueFlareMat.opacity > 0.01;
        } else {
          for (const m of redBarMats) m.emissiveIntensity = 0.0;
          for (const m of blueBarMats) m.emissiveIntensity = 0.0;
          patrolLightL.intensity = 0;
          patrolLightR.intensity = 0;
          redFlare.visible = false;
          blueFlare.visible = false;
        }
      }
    },
  };
}

export async function loadHeroPatrolGTR(): Promise<HeroVehicleHandle> {
  return loadPlayableVehicle(
    {
      id: 'gtr_patrol',
      name: '2013 Nissan GT-R R35 Patrol',
      shortName: 'GT-R R35 Patrol',
      category: 'Sports Patrol',
      ready: true,
      milestone: 1,
      glbUrl: './assets/vehicles/hero_gtr_patrol.glb',
      dimensionsM: { width: 2.0, length: 4.68, height: 1.49 },
      wheelbaseM: 2.78,
      trackWidthM: 1.59,
      wheelRadiusM: 0.355,
    },
    DEFAULT_VEHICLE_SPEC,
  );
}
