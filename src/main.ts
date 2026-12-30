import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

import './style.css';
import type { LightPreset } from './types';
import { createCloudSkySystem } from './graphics/SkyDome';
import { loadPlayableVehicle, type CameraViewMode, type HeroVehicleHandle, type VehicleManifestEntry } from './graphics/HeroVehicleLoader';
import { ChunkStreamer } from './graphics/ChunkStreamer';
import { TrafficAI } from './vehicles/trafficAI';
import { createRoadParticleSystem } from './graphics/RoadParticles';
import { createCinematicPostPass, type WeatherMode } from './graphics/PostProcessing';
import { createWeatherSystem } from './graphics/WeatherSystem';
import { createStreetDetailsSystem, type StreetDetailsHandle } from './graphics/StreetDetailsSystem';
import { createMeiFooStreetView, type MeiFooStreetViewHandle } from './graphics/MeiFooStreetView';
import { createPlanarReflectionSystem } from './graphics/PlanarReflection';
import { createCockpitView } from './graphics/CockpitView';
import { createTireMarksSystem } from './graphics/TireMarks';
import { RapierWorld } from './physics/RapierWorld';
import { RaycastVehicle, pollGamepadControls } from './physics/RaycastVehicle';
import { SpatialRoadTracker, type RoadNetworkData } from './physics/SpatialRoadTracker';
import { EngineAudio } from './audio/EngineAudio';
import { DrivingHud, SPAWN_SPOTS, type MinimapData, type SpawnSpot } from './ui/DrivingHud';
import { createMobileControls } from './ui/MobileControls';
import { DEFAULT_VEHICLE_SPEC, VEHICLE_SPECS, VEHICLE_SPECS_BY_ID } from './data/vehicleSpecs';

const ORIGIN_LAT = 22.315;
const ORIGIN_LON = 114.165;
const METERS_PER_LON = 102983.5;
const METERS_PER_LAT = 110735.0;

function llToThree(lat: number, lon: number): [number, number] {
  return [(lon - ORIGIN_LON) * METERS_PER_LON, -(lat - ORIGIN_LAT) * METERS_PER_LAT];
}

function avgClusterXZ(pts: [number, number][], pred: (p: [number, number]) => boolean): THREE.Vector2 | null {
  let sx = 0, sz = 0, n = 0;
  for (const p of pts) {
    if (pred(p)) {
      sx += p[0];
      sz += p[1];
      n++;
    }
  }
  return n > 0 ? new THREE.Vector2(sx / n, sz / n) : null;
}

function deriveWhcCorridor(
  segments: RoadNetworkData['segments'],
  fallbackA: [number, number],
  fallbackB: [number, number],
  fallbackC: [number, number],
): [THREE.Vector2, THREE.Vector2, THREE.Vector2] {
  const subsea = segments.filter(
    (s) => s.tunnel && /western harbour/i.test(s.nameEn) && s.pts.some((p) => p[1] < 4.5),
  );
  const deep = subsea.filter((s) => s.pts.some((p) => p[1] <= -12.0));
  const allPts: [number, number][] = [];
  for (const s of subsea) for (const p of s.pts) allPts.push([p[0], p[2]]);
  const deepEnds: [number, number][] = [];
  for (const s of deep) {
    if (s.pts.length < 2) continue;
    const p0 = s.pts[0];
    const p1 = s.pts[s.pts.length - 1];
    deepEnds.push([p0[0], p0[2]], [p1[0], p1[2]]);
  }
  if (allPts.length < 2 || deepEnds.length < 2) {
    return [
      new THREE.Vector2(fallbackA[0], fallbackA[1]),
      new THREE.Vector2(fallbackB[0], fallbackB[1]),
      new THREE.Vector2(fallbackC[0], fallbackC[1]),
    ];
  }
  let minZ = Infinity, maxDeepZ = -Infinity, minX = Infinity;
  for (const p of allPts) {
    if (p[1] < minZ) minZ = p[1];
    if (p[0] < minX) minX = p[0];
  }
  for (const p of deepEnds) {
    if (p[1] > maxDeepZ) maxDeepZ = p[1];
  }
  const a = avgClusterXZ(allPts, (p) => Math.abs(p[1] - minZ) <= 45) ?? new THREE.Vector2(...fallbackA);
  const b = avgClusterXZ(deepEnds, (p) => Math.abs(p[1] - maxDeepZ) <= 45) ?? new THREE.Vector2(...fallbackB);
  const c = avgClusterXZ(allPts, (p) => Math.abs(p[0] - minX) <= 45) ?? new THREE.Vector2(...fallbackC);
  if (a.distanceTo(b) < 100 || b.distanceTo(c) < 100 || a.distanceTo(c) < 100) {
    return [
      new THREE.Vector2(fallbackA[0], fallbackA[1]),
      new THREE.Vector2(fallbackB[0], fallbackB[1]),
      new THREE.Vector2(fallbackC[0], fallbackC[1]),
    ];
  }
  return [a, b, c];
}

function deriveTunnelCorridor(
  segments: RoadNetworkData['segments'],
  namePattern: RegExp,
  fallbackA: [number, number],
  fallbackB: [number, number],
): [THREE.Vector2, THREE.Vector2] {
  const matched = segments.filter((s) => s.tunnel && namePattern.test(s.nameEn));
  const subsea = matched.filter((s) => s.pts.some((p) => p[1] < 4.5));
  const pool = subsea.length > 0 ? subsea : matched;
  const pts: [number, number][] = [];
  for (const seg of pool) {
    for (const p of seg.pts) {
      if (subsea.length > 0 || p[2] >= 1350) {
        pts.push([p[0], p[2]]);
      }
    }
  }
  if (pts.length < 2) {
    return [new THREE.Vector2(fallbackA[0], fallbackA[1]), new THREE.Vector2(fallbackB[0], fallbackB[1])];
  }
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  const a = avgClusterXZ(pts, (p) => Math.abs(p[1] - minZ) <= 45) ?? new THREE.Vector2(...fallbackA);
  const b = avgClusterXZ(pts, (p) => Math.abs(p[1] - maxZ) <= 45) ?? new THREE.Vector2(...fallbackB);
  if (a.distanceTo(b) < 100) {
    return [new THREE.Vector2(fallbackA[0], fallbackA[1]), new THREE.Vector2(fallbackB[0], fallbackB[1])];
  }
  return [a, b];
}

function setLoadingProgress(pct: number, text: string): void {
  const fill = document.getElementById('loadingFill');
  const lbl = document.getElementById('loadingText');
  if (fill) fill.style.width = `${pct}%`;
  if (lbl) lbl.textContent = text;
}

async function main(): Promise<void> {
  const container = document.getElementById('app')!;

  // 1. WebGL2 Renderer (ACES Filmic + hardware PCF shadows)
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  let dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  // B079: Single FogExp2 mutated in-place (zero reallocations!)
  const sceneFog = new THREE.FogExp2(0xc9def2, 0.00028);
  scene.fog = sceneFog;

  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.35, 14000);

  // B076 / B077: Selective Bloom EffectComposer (runs on BOTH sunset & night!)
  const composerRT = new THREE.WebGLRenderTarget(
    Math.max(1, Math.floor(window.innerWidth * dpr)),
    Math.max(1, Math.floor(window.innerHeight * dpr)),
    { samples: 2, type: THREE.HalfFloatType },
  );
  const composer = new EffectComposer(renderer, composerRT);
  composer.setPixelRatio(dpr);
  composer.setSize(window.innerWidth, window.innerHeight);
  const renderPass = new RenderPass(scene, camera);
  const origRenderPass = renderPass.render.bind(renderPass);
  let lastSceneDrawCalls = 0;
  renderPass.render = (r, wb, rb, dt, ma) => {
    origRenderPass(r, wb, rb, dt, ma);
    lastSceneDrawCalls = r.info.render.calls;
  };
  composer.addPass(renderPass);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(window.innerWidth * 0.5)), Math.max(1, Math.floor(window.innerHeight * 0.5))),
    0.26, // strength
    0.36, // radius
    1.16, // threshold (selective bloom ONLY on HDR emissives/lamps/signals/neon/taillights!)
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  const cinematicPost = createCinematicPostPass();
  composer.addPass(cinematicPost.pass);

  // 2. SkyDome + Dedicated Hong Kong Urban PMREM IBL + Planar Reflections + 3D Rain Weather System
  const cloudSky = createCloudSkySystem(renderer);
  scene.add(cloudSky.mesh);
  const weatherSystem = createWeatherSystem();
  scene.add(weatherSystem.group);
  const planarRefl = createPlanarReflectionSystem();
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  let envRT: THREE.WebGLRenderTarget | null = null;

  // Tightened ±52m PCFSoftShadowMap frustum (~5 cm/texel) with smooth penumbra radius & zero shadow acne
  const SHADOW_FRUSTUM_HALF = 52;
  const sunLight = new THREE.DirectionalLight(0xfff6e8, 3.6);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 380;
  sunLight.shadow.camera.left = -SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.right = SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.top = SHADOW_FRUSTUM_HALF;
  sunLight.shadow.camera.bottom = -SHADOW_FRUSTUM_HALF;
  sunLight.shadow.bias = -0.00018;
  sunLight.shadow.normalBias = 0.022;
  sunLight.shadow.radius = 2.4;
  scene.add(sunLight, sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0xaad0f5, 0x4b4740, 0.78);
  scene.add(hemiLight);

  // B053/B117/B131/B188: Player-following soft warm night road/viaduct bounce pool
  const nightBounceLight = new THREE.PointLight(0xffcf88, 0, 36, 1.8);
  scene.add(nightBounceLight);

  let lightPreset: LightPreset = 'day';
  let weatherMode: WeatherMode = 'clear';
  let postFxEnabled = true;
  let planarReflEnabled = true;
  let motionBlurEnabled = true;
  let streetPropsEnabled = true;
  let photoMode = false;
  let baseExposure = 1.04;
  let baseEnvIntensity = 1.04;
  let headlights = false;
  let camMode: CameraViewMode = 'chase';
  let presetBounceIntensity = 0;
  let streamerRef: ChunkStreamer | null = null;
  let streetDetailsRef: StreetDetailsHandle | null = null;
  let meiFooRef: MeiFooStreetViewHandle | null = null;
  let vehicleRef: RaycastVehicle | null = null;
  let hudRef: DrivingHud | null = null;

  const applyAtmosphere = (preset: LightPreset, weather: WeatherMode) => {
    lightPreset = preset;
    weatherMode = weather;
    weatherSystem.setWeather(weather);
    cloudSky.applyPreset(preset, weather);
    if (envRT) envRT.dispose();
    envRT = cloudSky.bakeEnvironment(pmrem);
    scene.environment = envRT.texture;

    const isRain = weather === 'rain';
    const isOvercast = weather === 'overcast';
    const sunDim = isRain ? 0.42 : isOvercast ? 0.65 : 1.0;

    if (preset === 'day') {
      sunLight.color.setHex(isRain ? 0xdbe6f2 : 0xfff7ec);
      sunLight.intensity = 3.85 * sunDim;
      hemiLight.color.setHex(isRain ? 0x9aaec2 : 0xaad0f5);
      hemiLight.groundColor.setHex(isRain ? 0x363b42 : 0x4b4740);
      hemiLight.intensity = isRain ? 1.05 : isOvercast ? 0.94 : 0.80;
      presetBounceIntensity = 0;
      nightBounceLight.intensity = 0;
      sceneFog.color.setHex(isRain ? 0x8ea0b2 : isOvercast ? 0xb4c7d9 : 0xc9def2);
      sceneFog.density = isRain ? 0.00052 : isOvercast ? 0.00034 : 0.00022;
      baseExposure = isRain ? 1.06 : 1.04;
      baseEnvIntensity = isRain ? 1.16 : isOvercast ? 0.96 : 1.05;
      bloomPass.strength = isRain ? 0.22 : 0.16;
      bloomPass.threshold = 1.24;
    } else if (preset === 'sunset') {
      sunLight.color.setHex(isRain ? 0xdba482 : 0xffbe68);
      sunLight.intensity = 4.0 * sunDim;
      hemiLight.color.setHex(isRain ? 0xb5958a : 0xffd0a0);
      hemiLight.groundColor.setHex(0x4c3a32);
      hemiLight.intensity = isRain ? 0.98 : 0.86;
      presetBounceIntensity = isRain ? 7.5 : 4.0;
      nightBounceLight.intensity = presetBounceIntensity;
      sceneFog.color.setHex(isRain ? 0x9e7a6d : 0xe8a87a);
      sceneFog.density = isRain ? 0.00056 : isOvercast ? 0.00038 : 0.00028;
      baseExposure = 1.08;
      baseEnvIntensity = 1.14;
      bloomPass.strength = 0.28;
      bloomPass.threshold = 1.12;
    } else {
      sunLight.color.setHex(0x88aee0);
      sunLight.intensity = isRain ? 0.64 : 0.82;
      hemiLight.color.setHex(0x42587d);
      hemiLight.groundColor.setHex(0x221d1a);
      hemiLight.intensity = isRain ? 0.78 : 0.72;
      presetBounceIntensity = isRain ? 22.0 : 18.0;
      nightBounceLight.intensity = presetBounceIntensity;
      sceneFog.color.setHex(isRain ? 0x0c1424 : 0x10182b);
      sceneFog.density = isRain ? 0.00062 : 0.00044;
      baseExposure = isRain ? 1.28 : 1.24;
      baseEnvIntensity = isRain ? 1.32 : 1.22;
      bloomPass.strength = isRain ? 0.44 : 0.38;
      bloomPass.threshold = 1.04;
    }
    renderer.toneMappingExposure = baseExposure;
    scene.environmentIntensity = baseEnvIntensity;

    headlights = preset === 'night' || preset === 'sunset' || isRain;
    if (vehicleRef) vehicleRef.wetRoad = isRain;
    streamerRef?.setLightingPreset(preset);
    streetDetailsRef?.setLightingPreset(preset);
    meiFooRef?.setLightingPreset(preset);
    hero.setLightsIntensity(preset === 'night', preset === 'sunset');
    hudRef?.syncModeButtons(preset, camMode, weather);
  };

  const applyLighting = (preset: LightPreset) => applyAtmosphere(preset, weatherMode);
  const applyWeather = (weather: WeatherMode) => applyAtmosphere(lightPreset, weather);

  // 3. Load global data, Rapier3D, hero GT-R, backdrop & traffic kit
  setLoadingProgress(18, 'Initializing Rapier3D physics engine...');
  const rapier = new RapierWorld();
  await rapier.init();

  // Load vehicles_manifest.json alongside road network so all 7 vehicles & 6 traffic LODs resolve cleanly
  setLoadingProgress(34, 'Loading 21,151 real OpenStreetMap roads & vehicle manifest...');
  const [netRes, miniRes, manRes] = await Promise.all([
    fetch('./assets/global/road_network.json'),
    fetch('./assets/global/road_minimap.json'),
    fetch('./assets/vehicles/vehicles_manifest.json').catch(() => null),
  ]);
  const roadNet: RoadNetworkData = await netRes.json();
  const minimapData: MinimapData = await miniRes.json();
  const manifestJson = manRes && manRes.ok ? await manRes.json().catch(() => null) : null;
  const manifestVehicles: VehicleManifestEntry[] = Array.isArray(manifestJson?.vehicles)
    ? manifestJson.vehicles
    : VEHICLE_SPECS.map((s) => ({
        id: s.id,
        name: s.name,
        shortName: s.shortName,
        labelZh: s.labelZh,
        category: s.category,
        ready: s.ready,
        milestone: s.milestone,
        glbUrl: s.glbUrl,
        lodUrl: s.lodUrl,
      }));
  const roadTracker = new SpatialRoadTracker(roadNet);

  setLoadingProgress(56, 'Loading rigged 2013 Nissan GT-R Patrol (.glb)...');
  const firstEntry = manifestVehicles.find((v) => v.id === DEFAULT_VEHICLE_SPEC.id) ?? manifestVehicles[0];
  let hero: HeroVehicleHandle = await loadPlayableVehicle(firstEntry, DEFAULT_VEHICLE_SPEC);
  scene.add(hero.root);
  applyLighting('day');

  const particles = createRoadParticleSystem();
  scene.add(particles.points);

  const tireMarks = createTireMarksSystem();
  scene.add(tireMarks.mesh);

  const cockpit = createCockpitView();
  scene.add(cockpit.root);

  const streetDetails = createStreetDetailsSystem(roadNet);
  streetDetailsRef = streetDetails;
  scene.add(streetDetails.group);

  const meiFooStreetView = createMeiFooStreetView(roadNet);
  meiFooRef = meiFooStreetView;
  scene.add(meiFooStreetView.group);

  setLoadingProgress(74, 'Streaming Victoria Harbour backdrop & Mei Foo corridor...');
  const streamer = new ChunkStreamer(scene, rapier, roadNet.districts);
  streamer.setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());
  streamerRef = streamer;
  await streamer.loadGlobalBackdrop();

  // Auto-calibrate subsea tunnel water masks (WHC 2-seg incl. HK portal curve & CHT) from road_network.json
  const [whcA, whcB, whcC] = deriveWhcCorridor(roadNet.segments, [-870, 1544], [-1939, 2785], [-2221, 2842]);
  const [chtA, chtB] = deriveTunnelCorridor(roadNet.segments, /cross.?harbour/i, [1601, 1656], [1852, 3453]);
  streamer.setTunnelCorridors(whcA, whcB, chtA, chtB, whcC);

  // Milestone 1 default spawn: Mei Foo (Route 5 Exits 9/9A), with optional URL query override (?x=&y=&z=&yaw=)
  const initialSpot = SPAWN_SPOTS.find((s) => s.id === 'mei_foo') ?? SPAWN_SPOTS[0];
  const [sxDef, szDef] = llToThree(initialSpot.lat, initialSpot.lon);
  const qParams = new URLSearchParams(window.location.search);
  const qx = qParams.has('x') ? Number(qParams.get('x')) : NaN;
  const qy = qParams.has('y') ? Number(qParams.get('y')) : NaN;
  const qz = qParams.has('z') ? Number(qParams.get('z')) : NaN;
  const qyaw = qParams.has('yaw') ? Number(qParams.get('yaw')) : NaN;
  const useUrlSpawn = Number.isFinite(qx) && Number.isFinite(qz);
  const sx0 = useUrlSpawn ? qx : sxDef;
  const sz0 = useUrlSpawn ? qz : szDef;
  const sy0 = useUrlSpawn && Number.isFinite(qy) ? qy : initialSpot.y;
  const syaw0 = useUrlSpawn && Number.isFinite(qyaw) ? qyaw : initialSpot.yawDeg;
  const snapped0 =
    roadTracker.snapToNearestRoad(sx0, sz0, sy0, syaw0) ?? { x: sx0, y: sy0 ?? 12.6, z: sz0, yaw: 0 };
  await streamer.ensureLoadedAt(snapped0.x, snapped0.z);
  streetDetails.update(snapped0.x, snapped0.z, 0);
  meiFooStreetView.update(snapped0.x, snapped0.z);

  let vehicle = new RaycastVehicle(
    rapier,
    hero.wheelRestLocalPos,
    new THREE.Vector3(snapped0.x, snapped0.y, snapped0.z),
    snapped0.yaw,
    DEFAULT_VEHICLE_SPEC,
  );
  vehicleRef = vehicle;

  const traffic = new TrafficAI(roadNet, rapier);
  await traffic.init(manifestVehicles);
  traffic.respawnAround(snapped0.x, snapped0.z, snapped0.yaw);
  scene.add(traffic.group);

  const audio = new EngineAudio();
  audio.setProfile(DEFAULT_VEHICLE_SPEC.audio, DEFAULT_VEHICLE_SPEC.redlineRpm);

  let isSwappingVehicle = false;
  let lastSpawn = { x: snapped0.x, y: snapped0.y, z: snapped0.z, yaw: snapped0.yaw };
  let snapCamNext = true;
  let pendingHudFlush = true;
  let patrolBar = false;
  let sigLeft = false;
  let sigRight = false;
  let orbitYaw = 0;
  let orbitPitch = 0.16;
  let orbitDist = 7.0;
  let isDragging = false;
  let prevShiftUp = false;
  let prevShiftDown = false;

  const switchVehicle = async (vehicleId: string): Promise<boolean> => {
    if (isSwappingVehicle || vehicleId === hero.vehicleId) return false;
    const entry = manifestVehicles.find((v) => v.id === vehicleId);
    const spec = VEHICLE_SPECS_BY_ID[vehicleId];
    if (!entry || !entry.ready || !spec) {
      console.warn(`[Fleet] Vehicle not ready: ${vehicleId}`);
      return false;
    }
    isSwappingVehicle = true;
    try {
      const telNow = vehicle.getTelemetry();
      const preservePos = telNow.position.clone();
      const preserveYaw = telNow.headingYaw;
      const keepAbs = vehicle.absEnabled;
      const keepTcs = vehicle.tcsEnabled;
      const keepAuto = vehicle.autoGear;

      const nextHero = await loadPlayableVehicle(entry, spec);
      const oldHero = hero;
      const oldBody = vehicle.body;

      // Find exact road surface directly underneath so hot-swaps land flush at groundClearance=0 (zero air drop!)
      let spawnRoadY = preservePos.y - (vehicle.spec.groundLift || 0.05);
      const downRay = new RAPIER.Ray(
        { x: preservePos.x, y: preservePos.y + 2.0, z: preservePos.z },
        { x: 0, y: -1, z: 0 },
      );
      const downHit = rapier.world.castRayAndGetNormal(downRay, 8.0, true, undefined, undefined, oldBody.collider(0));
      if (downHit && downHit.normal.y > 0.55) {
        const surf = rapier.getSurface(downHit.collider.handle);
        if (surf !== 'building' && surf !== 'barrier') {
          spawnRoadY = preservePos.y + 2.0 - downHit.timeOfImpact;
        }
      }

      scene.remove(oldHero.root);
      oldHero.dispose();
      rapier.world.removeRigidBody(oldBody);

      hero = nextHero;
      hero.setLightsIntensity(lightPreset === 'night', lightPreset === 'sunset');
      scene.add(hero.root);

      const nextVehicle = new RaycastVehicle(
        rapier,
        hero.wheelRestLocalPos,
        new THREE.Vector3(preservePos.x, spawnRoadY, preservePos.z),
        preserveYaw,
        { ...spec, wheelRadius: hero.wheelRadius },
      );
      // Place rigid body directly at static equilibrium height (no +0.65m drop-in bounce!)
      nextVehicle.body.setTranslation(
        { x: preservePos.x, y: spawnRoadY + spec.groundLift, z: preservePos.z },
        true,
      );
      nextVehicle.absEnabled = keepAbs;
      nextVehicle.tcsEnabled = keepTcs;
      nextVehicle.autoGear = keepAuto;
      nextVehicle.wetRoad = weatherMode === 'rain';
      vehicle = nextVehicle;
      vehicleRef = nextVehicle;

      audio.setProfile(spec.audio, spec.redlineRpm);
      if (!spec.hasPatrolBar) patrolBar = false;
      orbitDist = spec.massKg >= 8000 ? 15.5 : 7.0;
      snapCamNext = true;
      pendingHudFlush = true;
      hudRef?.setActiveVehicle(vehicleId);
      console.info(`[Fleet] Swapped to ${spec.name} (${spec.massKg}kg, ${spec.drivetrain})`);
      return true;
    } catch (err) {
      console.error(`[Fleet] Failed to swap to ${vehicleId}:`, err);
      return false;
    } finally {
      isSwappingVehicle = false;
    }
  };

  // Control & Camera State
  const keys: Record<string, boolean> = {};

  const togglePhotoMode = (force?: boolean) => {
    photoMode = force !== undefined ? force : !photoMode;
    document.body.classList.toggle('hud-hidden', photoMode);
    document.getElementById('togPhoto')?.classList.toggle('active', photoMode);
    return photoMode;
  };

  // Unified camera mode setter keeps buttons, cockpit visibility, hero visibility & KeyC 100% synced
  const setCameraMode = (m: CameraViewMode) => {
    camMode = m;
    cockpit.setVisible(m === 'cockpit');
    hero.root.visible = m !== 'cockpit' && m !== 'street';
    hudRef?.syncModeButtons(lightPreset, camMode, weatherMode);
  };

  const teleportTo = async (x: number, z: number, explicitY?: number, preferredYawDeg?: number) => {
    const snap = roadTracker.snapToNearestRoad(x, z, explicitY, preferredYawDeg);
    const tx = snap ? snap.x : x;
    const ty = explicitY !== undefined ? explicitY : (snap ? snap.y : 4.5);
    const tz = snap ? snap.z : z;
    const tyaw = snap ? snap.yaw : (preferredYawDeg !== undefined ? (preferredYawDeg * Math.PI) / 180 : 0);
    await streamer.ensureLoadedAt(tx, tz);
    roadTracker.resetWrongWay();
    tireMarks.clear();
    vehicle.teleport(new THREE.Vector3(tx, ty, tz), tyaw);
    streetDetails.update(tx, tz, simTime);
    meiFooStreetView.update(tx, tz);
    traffic.respawnAround(tx, tz, tyaw, camera, ty);
    lastSpawn = { x: tx, y: ty, z: tz, yaw: tyaw };
    // Reset orbit angles & preserve cockpit/street if user chose them, otherwise chase
    orbitYaw = 0;
    orbitPitch = 0.16;
    if (camMode === 'orbit') setCameraMode('chase');
    snapCamNext = true;
    pendingHudFlush = true;
  };

  const syncRenderSize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h);
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloomPass.resolution.set(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
  };

  const mobileControls = createMobileControls({
    onCycleCamera: () => {
      const order: CameraViewMode[] = ['chase', 'cockpit', 'hood', 'street', 'orbit'];
      setCameraMode(order[(order.indexOf(camMode) + 1) % order.length]);
    },
    onToggleLights: () => {
      headlights = !headlights;
    },
    onCycleWeather: () => {
      const wOrder: WeatherMode[] = ['clear', 'overcast', 'rain'];
      applyWeather(wOrder[(wOrder.indexOf(weatherMode) + 1) % wOrder.length]);
    },
    onHorn: () => audio.playHorn(),
    onReset: () => {
      roadTracker.resetWrongWay();
      tireMarks.clear();
      vehicle.teleport(new THREE.Vector3(lastSpawn.x, lastSpawn.y, lastSpawn.z), lastSpawn.yaw);
      snapCamNext = true;
      pendingHudFlush = true;
    },
  });

  const hud = new DrivingHud(minimapData, roadNet.segments, {
    onTeleportSpot: (sp: SpawnSpot) => {
      const [wx, wz] = llToThree(sp.lat, sp.lon);
      void teleportTo(wx, wz, sp.y, sp.yawDeg);
    },
    onTeleportWorld: (wx: number, wz: number) => {
      void teleportTo(wx, wz);
    },
    onSelectVehicle: (vehicleId: string) => {
      void switchVehicle(vehicleId);
    },
    onSetLight: applyLighting,
    onSetWeather: applyWeather,
    onSetCamera: setCameraMode,
    onSetTraffic: (n) => traffic.setDensity(n),
    onSetQuality: (q) => {
      if (q === 'low') {
        dpr = 0.85;
        renderer.shadowMap.enabled = false;
        postFxEnabled = false;
        planarReflEnabled = false;
        motionBlurEnabled = false;
      } else if (q === 'med') {
        dpr = 1.0;
        renderer.shadowMap.enabled = true;
        postFxEnabled = true;
        planarReflEnabled = true;
        motionBlurEnabled = true;
        sunLight.shadow.mapSize.set(1024, 1024);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
      } else {
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        renderer.shadowMap.enabled = true;
        postFxEnabled = true;
        planarReflEnabled = true;
        motionBlurEnabled = true;
        sunLight.shadow.mapSize.set(2048, 2048);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
      }
      planarRefl.setEnabled(planarReflEnabled);
      document.getElementById('togPostFx')?.classList.toggle('active', postFxEnabled);
      document.getElementById('togPlanarRefl')?.classList.toggle('active', planarReflEnabled);
      document.getElementById('togMotionBlur')?.classList.toggle('active', motionBlurEnabled);
      streamer.setQuality(q);
      const pos = vehicle.getTelemetry().position;
      streamer.update(10, pos.x, pos.z);
      syncRenderSize();
    },
    onToggleABS: () => { vehicle.absEnabled = !vehicle.absEnabled; return vehicle.absEnabled; },
    onToggleTCS: () => { vehicle.tcsEnabled = !vehicle.tcsEnabled; return vehicle.tcsEnabled; },
    onTogglePatrol: () => { patrolBar = !patrolBar; return patrolBar; },
    onToggleAudio: () => audio.toggle(),
    onToggleAutoGear: () => { vehicle.autoGear = !vehicle.autoGear; return vehicle.autoGear; },
    onToggleHeadlights: () => { headlights = !headlights; return headlights; },
    onTogglePostFx: () => { postFxEnabled = !postFxEnabled; return postFxEnabled; },
    onTogglePlanarRefl: () => {
      planarReflEnabled = !planarReflEnabled;
      planarRefl.setEnabled(planarReflEnabled);
      return planarReflEnabled;
    },
    onToggleMotionBlur: () => {
      motionBlurEnabled = !motionBlurEnabled;
      return motionBlurEnabled;
    },
    onToggleStreetProps: () => {
      streetPropsEnabled = !streetPropsEnabled;
      streetDetails.setEnabled(streetPropsEnabled);
      return streetPropsEnabled;
    },
    onTogglePhotoMode: () => togglePhotoMode(),
    onToggleTouchControls: () => mobileControls.toggle(),
  });
  hudRef = hud;
  hud.setManifestEntries(manifestVehicles);

  let lastDrawCalls = 0;
  const debugApi = {
    switchVehicle,
    teleportSpot: (id: string) => {
      const sp = SPAWN_SPOTS.find((s) => s.id === id);
      if (sp) {
        const [wx, wz] = llToThree(sp.lat, sp.lon);
        return teleportTo(wx, wz, sp.y, sp.yawDeg);
      }
    },
    teleportWorld: (lat: number, lon: number, y?: number, yawDeg?: number) => {
      const [wx, wz] = llToThree(lat, lon);
      return teleportTo(wx, wz, y, yawDeg);
    },
    setLight: applyLighting,
    setWeather: applyWeather,
    setCamera: setCameraMode,
    togglePostFx: () => { postFxEnabled = !postFxEnabled; return postFxEnabled; },
    togglePlanarRefl: () => {
      planarReflEnabled = !planarReflEnabled;
      planarRefl.setEnabled(planarReflEnabled);
      return planarReflEnabled;
    },
    toggleMotionBlur: () => { motionBlurEnabled = !motionBlurEnabled; return motionBlurEnabled; },
    toggleStreetProps: () => {
      streetPropsEnabled = !streetPropsEnabled;
      streetDetails.setEnabled(streetPropsEnabled);
      return streetPropsEnabled;
    },
    togglePhotoMode,
    toggleTouchControls: () => mobileControls.toggle(),
    setTouchControls: (on: boolean) => mobileControls.setEnabled(on),
    getStats: () => ({
      fps: Math.round(fpsSmooth),
      drawCalls: lastDrawCalls,
      rendererCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      chunks: streamer.activeChunkCount,
      loadedChunks: streamer.getLoadedChunkIds(),
      lightPreset,
      weatherMode,
      camMode,
      postFxEnabled,
      planarReflEnabled,
      motionBlurEnabled,
      streetPropsEnabled,
      activeVehicle: vehicle.spec.id,
      telemetry: vehicle.getTelemetry(),
    }),
    getTrafficStats: () => traffic.getTrafficStats(),
    getWheelStats: () => ({
      vehicleId: hero.vehicleId,
      wheelRadius: hero.wheelRadius,
      wheelCount: hero.wheels.filter(Boolean).length,
      wheels: hero.getWheelDebugState(),
    }),
    getFleet: () => hud.getFleetEntries(),
    setControls: (patch: Partial<Record<string, boolean>>) => {
      Object.assign(keys, patch);
    },
    setInput: (patch: Partial<Record<string, boolean>>) => {
      Object.assign(keys, patch);
    },
  };
  (window as unknown as Record<string, unknown>).__HK_SIM_DEBUG__ = debugApi;
  (window as unknown as Record<string, unknown>).__HK_SIM__ = debugApi;

  // Keyboard & Pointer Input
  window.addEventListener('keydown', (e) => {
    keys[e.code] = true;
    if (e.code === 'Space') e.preventDefault();
    if (e.code === 'KeyC') {
      const order: CameraViewMode[] = ['chase', 'cockpit', 'hood', 'street', 'orbit'];
      const curIdx = order.indexOf(camMode);
      setCameraMode(order[(curIdx + 1) % order.length]);
    } else if (e.code === 'KeyG') {
      const wOrder: WeatherMode[] = ['clear', 'overcast', 'rain'];
      applyWeather(wOrder[(wOrder.indexOf(weatherMode) + 1) % wOrder.length]);
    } else if (e.code === 'KeyV') {
      togglePhotoMode();
    } else if (e.code === 'KeyN') {
      hud.toggleFullMap();
    } else if (e.code === 'Escape') {
      hud.toggleFullMap(false);
      if (photoMode) togglePhotoMode(false);
    } else if (e.code === 'KeyL') {
      headlights = !headlights;
    } else if (e.code === 'KeyP') {
      patrolBar = !patrolBar;
    } else if (e.code === 'KeyZ') {
      sigLeft = !sigLeft; if (sigLeft) sigRight = false;
    } else if (e.code === 'KeyX') {
      sigRight = !sigRight; if (sigRight) sigLeft = false;
    } else if (e.code === 'KeyM') {
      vehicle.autoGear = !vehicle.autoGear;
    } else if (e.code === 'KeyT') {
      const order: LightPreset[] = ['day', 'sunset', 'night'];
      applyLighting(order[(order.indexOf(lightPreset) + 1) % order.length]);
    } else if (e.code === 'KeyH') {
      audio.playHorn();
    } else if (e.code === 'KeyR') {
      roadTracker.resetWrongWay();
      tireMarks.clear();
      vehicle.teleport(new THREE.Vector3(lastSpawn.x, lastSpawn.y, lastSpawn.z), lastSpawn.yaw);
      snapCamNext = true;
      pendingHudFlush = true;
    } else if (e.code.startsWith('Digit')) {
      const num = Number(e.code.slice(5));
      if (num >= 1 && num <= 7) {
        const entry = manifestVehicles[num - 1];
        if (entry?.ready) void switchVehicle(entry.id);
      }
    }
  });
  window.addEventListener('keyup', (e) => { keys[e.code] = false; });

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (e.button === 0) isDragging = true;
  });
  window.addEventListener('pointerup', () => { isDragging = false; });
  window.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    orbitYaw -= e.movementX * 0.0055;
    // B182: Allow lower polar angle (-0.38..0.95 rad) to inspect Tsing Ma lower truss & viaduct piers!
    orbitPitch = Math.max(-0.38, Math.min(0.95, orbitPitch + e.movementY * 0.0045));
  });
  // B182: Mouse wheel zoom in Orbit (4.5..24.0m)
  renderer.domElement.addEventListener(
    'wheel',
    (e) => {
      if (camMode !== 'orbit') return;
      e.preventDefault();
      orbitDist = Math.max(4.5, Math.min(24.0, orbitDist + e.deltaY * 0.012));
    },
    { passive: false },
  );

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    syncRenderSize();
  });

  // Hide loading overlay
  setLoadingProgress(100, 'Ready — Hong Kong LHT Online');
  setTimeout(() => document.getElementById('loadingOverlay')?.classList.add('hide'), 220);

  // 4. Main Fixed-Timestep 120 Hz Physics + 60 FPS Render Loop
  const FIXED_DT = 1 / 120;
  let physAccum = 0;
  let simTime = 0;
  let prevTime = performance.now();
  let fpsSmooth = 60;
  let smoothFov = 60;
  let prevSpeedMs = 0;
  let prevGear = 1;
  let smoothAccelPull = 0;
  const smoothCamPos = new THREE.Vector3(snapped0.x, snapped0.y + 3.0, snapped0.z + 8.0);
  const smoothLookAt = new THREE.Vector3(snapped0.x, snapped0.y + 1.0, snapped0.z);
  const tmpCamTarget = new THREE.Vector3();
  const tmpLookTarget = new THREE.Vector3();
  const tmpOffset = new THREE.Vector3();
  const tmpPivot = new THREE.Vector3();
  const tmpRayDir = new THREE.Vector3();
  const tmpLightRight = new THREE.Vector3();
  const tmpLightUp = new THREE.Vector3();
  const tmpLightFwd = new THREE.Vector3();
  const tmpWorldUp = new THREE.Vector3(0, 1, 0);
  const tmpYAxis = new THREE.Vector3(0, 1, 0);
  const prevCamFwd = new THREE.Vector3(0, 0, -1);
  const curCamFwd = new THREE.Vector3(0, 0, -1);
  const tmpCamRight = new THREE.Vector3(1, 0, 0);
  const tmpCamUp = new THREE.Vector3(0, 1, 0);
  let hasPrevCamDir = false;
  let smoothAngVelX = 0;
  let smoothAngVelY = 0;
  let sparkCooldown = 0;

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) * 0.001));
    prevTime = now;
    simTime += dt;
    fpsSmooth = fpsSmooth * 0.9 + (1 / dt) * 0.1;

    // Poll keyboard + Gamepad API + Mobile Multi-Touch Steering Wheel & Adaptive Pedals
    mobileControls.update(dt, prevSpeedMs * 3.6);
    const touchIn = mobileControls.getInput();
    const gp = pollGamepadControls();
    const shiftUpKey = Boolean(keys['KeyE'] || keys['ShiftLeft']);
    const shiftDownKey = Boolean(keys['KeyQ'] || keys['ControlLeft']);
    const sUpEdge = (shiftUpKey && !prevShiftUp) || Boolean(gp?.shiftUp);
    const sDnEdge = (shiftDownKey && !prevShiftDown) || Boolean(gp?.shiftDown);
    prevShiftUp = shiftUpKey;
    prevShiftDown = shiftDownKey;

    const keySteer = ((keys['KeyA'] || keys['ArrowLeft']) ? 1 : 0) - ((keys['KeyD'] || keys['ArrowRight']) ? 1 : 0);
    const combinedSteer =
      Math.abs(touchIn.steer) > 0.01
        ? touchIn.steer
        : gp && Math.abs(gp.steer ?? 0) > 0.05
          ? (gp.steer ?? 0)
          : keySteer;

    const input = {
      throttle: Math.max((keys['KeyW'] || keys['ArrowUp']) ? 1 : 0, gp?.throttle ?? 0, touchIn.throttle),
      brake: Math.max((keys['KeyS'] || keys['ArrowDown']) ? 1 : 0, gp?.brake ?? 0, touchIn.brake),
      steer: combinedSteer,
      handbrake: Boolean(keys['Space']) || Boolean(gp?.handbrake) || touchIn.handbrake,
      shiftUp: sUpEdge,
      shiftDown: sDnEdge,
    };

    physAccum = Math.min(physAccum + dt, FIXED_DT * 4);
    while (physAccum >= FIXED_DT) {
      vehicle.step(input, FIXED_DT);
      rapier.step(FIXED_DT);
      physAccum -= FIXED_DT;
    }

    let tel = vehicle.getTelemetry();

    // B106: Fallback safety recovery if car ever drops below road/tunnel void datum
    if (tel.position.y < -38.0) {
      vehicle.teleport(new THREE.Vector3(lastSpawn.x, lastSpawn.y, lastSpawn.z), lastSpawn.yaw);
      roadTracker.resetWrongWay();
      tireMarks.clear();
      snapCamNext = true;
      pendingHudFlush = true;
      tel = vehicle.getTelemetry();
    }

    const lv = vehicle.body.linvel();

    // Trigger exhaust backfire plasma flame, DCT shift pop & HDR bouncing exhaust sparks on high-RPM gear shifts!
    if (tel.gear !== prevGear) {
      if (tel.gear >= 1 && prevGear >= 1 && tel.rpm > 3800 && !vehicle.spec.isElectric) {
        hero.triggerBackfire();
        audio.playShiftPop();
        const fx = -Math.sin(tel.headingYaw);
        const fz = -Math.cos(tel.headingYaw);
        particles.emitSparks(
          tel.position.x - fx * 2.15,
          tel.position.y + 0.28,
          tel.position.z - fz * 2.15,
          lv.x - fx * 6.0,
          lv.z - fz * 6.0,
          14,
        );
      }
      prevGear = tel.gear;
    }

    // Emit incandescent bouncing sparks under extreme high-speed brake lockup / aggressive drift scraping
    sparkCooldown = Math.max(0, sparkCooldown - dt);
    if (sparkCooldown <= 0 && tel.speedMs > 16.5 && (tel.slipRatio > 0.65 || (tel.braking && tel.slipRatio > 0.48))) {
      sparkCooldown = 0.08;
      const fx = -Math.sin(tel.headingYaw);
      const fz = -Math.cos(tel.headingYaw);
      particles.emitSparks(
        tel.position.x - fx * 1.1,
        tel.position.y + 0.14,
        tel.position.z - fz * 1.1,
        lv.x,
        lv.z,
        6,
      );
    }

    // Update hero car visual rig (with camMode & groundClearance for roof-bleed suppression + dynamic contact shadow)
    hero.update(
      tel.position,
      tel.quaternion,
      tel.steerAngle,
      tel.wheelSpinRad,
      tel.suspensionOffset,
      { headlights, braking: tel.braking, reversing: tel.reversing, signalLeft: sigLeft, signalRight: sigRight, patrolBar },
      simTime,
      camMode,
      tel.groundClearance,
    );

    // Update streaming chunks, real HK street-view props, AI traffic, skid marks, particles & audio
    streamer.update(dt, tel.position.x, tel.position.z);
    streetDetails.update(tel.position.x, tel.position.z, simTime);
    meiFooStreetView.update(tel.position.x, tel.position.z);
    traffic.update(
      dt,
      tel.position.x,
      tel.position.z,
      simTime,
      lightPreset === 'night' || lightPreset === 'sunset' || weatherMode === 'rain',
      { x: tel.position.x, y: tel.position.y, z: tel.position.z, yaw: tel.headingYaw, speedMs: tel.speedMs },
      camera,
    );
    const road = roadTracker.query(tel.position.x, tel.position.y, tel.position.z, tel.headingYaw, tel.speedKmh, simTime);
    if (road.cameraTriggered) audio.playCameraShutter();

    // Track player with soft warm night streetlamp / L0 subsea tunnel bounce fill light + eye-adaptation exposure + dynamic IBL
    const inSubseaTunnel = Boolean(road.tunnel && tel.position.y < 2.0);
    nightBounceLight.position.set(
      tel.position.x,
      tel.position.y + (inSubseaTunnel ? 4.4 : 7.5),
      tel.position.z,
    );
    const targetBounce = inSubseaTunnel
      ? Math.max(presetBounceIntensity, lightPreset === 'night' ? 24.0 : 16.0)
      : presetBounceIntensity;
    if (Math.abs(nightBounceLight.intensity - targetBounce) > 0.05) {
      nightBounceLight.intensity += (targetBounce - nightBounceLight.intensity) * Math.min(1, dt * 6.0);
    } else {
      nightBounceLight.intensity = targetBounce;
    }

    // Dynamic human-eye HDR auto-exposure & IBL intensity adaptation entering/exiting subsea tunnels
    const targetExposure = inSubseaTunnel ? baseExposure * 1.18 : baseExposure;
    renderer.toneMappingExposure += (targetExposure - renderer.toneMappingExposure) * Math.min(1, dt * 3.2);
    const targetEnvInt = inSubseaTunnel ? 0.34 : baseEnvIntensity;
    scene.environmentIntensity += (targetEnvInt - scene.environmentIntensity) * Math.min(1, dt * 4.0);

    const wetness = weatherSystem.getWetness();
    const rainIntensity = weatherSystem.getRainIntensity();
    const isUrbanStreet = !road.tunnel && road.speedLimit <= 70;

    audio.updateTelemetry(tel.rpm, tel.boostBar, tel.speedMs, tel.slipRatio, wetness, rainIntensity, inSubseaTunnel);
    particles.update(
      dt,
      tel.position.x,
      tel.position.y,
      tel.position.z,
      tel.headingYaw,
      lv.x,
      lv.z,
      tel.slipRatio,
      lightPreset === 'night',
      wetness,
      isUrbanStreet,
    );
    tireMarks.update(tel.position, tel.quaternion, hero.wheelRestLocalPos, tel.slipRatio, tel.braking, tel.speedMs, tel.groundClearance);

    // B078: Texel-snapped sun shadow frustum so shadows NEVER swim as the car moves!
    const sunDir = cloudSky.sunDirection;
    const mapRes = sunLight.shadow.mapSize.x || 2048;
    const texelWorldSize = (SHADOW_FRUSTUM_HALF * 2) / mapRes;
    tmpLightFwd.copy(sunDir).normalize();
    tmpLightRight.crossVectors(tmpWorldUp, tmpLightFwd).normalize();
    if (tmpLightRight.lengthSq() < 1e-4) tmpLightRight.set(1, 0, 0);
    tmpLightUp.crossVectors(tmpLightFwd, tmpLightRight).normalize();

    const pR = tel.position.dot(tmpLightRight);
    const pU = tel.position.dot(tmpLightUp);
    const pF = tel.position.dot(tmpLightFwd);
    const sR = Math.round(pR / texelWorldSize) * texelWorldSize;
    const sU = Math.round(pU / texelWorldSize) * texelWorldSize;

    sunLight.target.position
      .set(0, 0, 0)
      .addScaledVector(tmpLightRight, sR)
      .addScaledVector(tmpLightUp, sU)
      .addScaledVector(tmpLightFwd, pF);
    sunLight.target.updateMatrixWorld();
    sunLight.position.copy(sunLight.target.position).addScaledVector(tmpLightFwd, 150);

    cloudSky.mesh.position.copy(tel.position);
    cloudSky.updateTime(simTime);

    // Dynamic speed-based FOV tailored to each camera view (Street View uses crisp wide-angle 74°!)
    const speedFrac = Math.max(0, Math.min(1, tel.speedKmh / 220));
    const targetFov =
      camMode === 'orbit'
        ? 56
        : camMode === 'cockpit'
          ? 64 + speedFrac * 8
          : camMode === 'street'
            ? 74 + speedFrac * 10
            : 60 + speedFrac * 15;
    if (Math.abs(targetFov - smoothFov) > 0.05) {
      smoothFov += (targetFov - smoothFov) * Math.min(1, dt * 5.0);
      camera.fov = smoothFov;
      camera.updateProjectionMatrix();
    }

    const longAccel = (tel.speedMs - prevSpeedMs) / dt;
    prevSpeedMs = tel.speedMs;
    const clampedAccel = Math.max(-14, Math.min(14, longAccel));
    smoothAccelPull += (clampedAccel * 0.048 - smoothAccelPull) * Math.min(1, dt * 4.2);

    // Subtle high-speed road surface micro-vibration for realistic asphalt tactility
    const speedShakeAmp = Math.max(0, (tel.speedKmh - 65) / 220) * (camMode === 'orbit' ? 0 : 0.016);
    const shakeX = Math.sin(simTime * 47.0) * speedShakeAmp;
    const shakeY = Math.cos(simTime * 61.0) * speedShakeAmp * 0.7;

    // 5 Camera modes (Chase / RHD Cockpit / Hood / Real HK Street View / Orbit + Bumper)
    const carQ = tel.quaternion;
    if (camMode === 'chase') {
      tmpOffset.copy(hero.anchors.chase);
      tmpOffset.z += Math.max(-0.35, Math.min(0.65, smoothAccelPull));
      // Subtle Forza-style lateral drift swing
      tmpOffset.x += -tel.steerAngle * Math.min(0.45, tel.speedMs * 0.014);
      tmpOffset.applyAxisAngle(tmpYAxis, orbitYaw);
      tmpCamTarget.copy(tel.position).add(tmpOffset.applyQuaternion(carQ));

      const lookAheadX = -tel.steerAngle * Math.min(2.4, tel.speedMs * 0.08);
      tmpOffset.set(lookAheadX, 1.15, -3.2).applyQuaternion(carQ);
      tmpLookTarget.copy(tel.position).add(tmpOffset);

      // B047: Rapier3D building/wall raycast push-in so Chase cam NEVER clips inside building walls!
      tmpPivot.set(tel.position.x, tel.position.y + 1.25, tel.position.z);
      tmpRayDir.copy(tmpCamTarget).sub(tmpPivot);
      const rayLen = tmpRayDir.length();
      if (rayLen > 0.5) {
        tmpRayDir.multiplyScalar(1 / rayLen);
        const wallRay = new RAPIER.Ray(
          { x: tmpPivot.x, y: tmpPivot.y, z: tmpPivot.z },
          { x: tmpRayDir.x, y: tmpRayDir.y, z: tmpRayDir.z },
        );
        const hit = rapier.world.castRayAndGetNormal(
          wallRay,
          rayLen,
          true,
          undefined,
          undefined,
          vehicle.chassisCollider,
        );
        if (hit && hit.timeOfImpact > 0.8) {
          const surface = rapier.getSurface(hit.collider.handle);
          if (surface === 'building' || surface === 'barrier') {
            tmpCamTarget.copy(tmpPivot).addScaledVector(tmpRayDir, Math.max(1.8, hit.timeOfImpact - 0.55));
          }
        }
      }

      if (!isDragging) orbitYaw *= 1 - Math.min(1, dt * 3.0);
    } else if (camMode === 'cockpit') {
      // Authentic HK Right-Hand Drive (RHD) Driver's-Eye Cockpit Perspective
      tmpOffset.copy(hero.anchors.cockpit);
      tmpOffset.x += shakeX * 0.45;
      tmpOffset.y += shakeY * 0.45;
      tmpCamTarget.copy(tel.position).add(tmpOffset.applyQuaternion(carQ));
      const glanceX = 0.38 - tel.steerAngle * 3.2;
      tmpOffset.set(glanceX, hero.anchors.cockpit.y - 0.06, -24).applyQuaternion(carQ);
      tmpLookTarget.copy(tel.position).add(tmpOffset);
    } else if (camMode === 'street') {
      // Real Hong Kong Street-View Dashcam Perspective (wide-angle windscreen mount)
      tmpOffset.copy(hero.anchors.street);
      tmpOffset.x += shakeX * 0.4;
      tmpOffset.y += shakeY * 0.4;
      tmpCamTarget.copy(tel.position).add(tmpOffset.applyQuaternion(carQ));
      tmpOffset.set(-tel.steerAngle * 2.2, hero.anchors.street.y - 0.08, -28).applyQuaternion(carQ);
      tmpLookTarget.copy(tel.position).add(tmpOffset);
    } else if (camMode === 'hood') {
      tmpOffset.copy(hero.anchors.hood);
      tmpCamTarget.copy(tel.position).add(tmpOffset.applyQuaternion(carQ));
      tmpOffset.set(0, 1.12, -25).applyQuaternion(carQ);
      tmpLookTarget.copy(tel.position).add(tmpOffset);
    } else if (camMode === 'bumper') {
      tmpOffset.copy(hero.anchors.bumper);
      tmpCamTarget.copy(tel.position).add(tmpOffset.applyQuaternion(carQ));
      tmpOffset.set(0, 0.78, -28).applyQuaternion(carQ);
      tmpLookTarget.copy(tel.position).add(tmpOffset);
    } else {
      const dist = orbitDist;
      tmpCamTarget.set(
        tel.position.x + Math.sin(orbitYaw) * Math.cos(orbitPitch) * dist,
        tel.position.y + 1.2 + Math.sin(orbitPitch) * dist,
        tel.position.z + Math.cos(orbitYaw) * Math.cos(orbitPitch) * dist,
      );
      tmpLookTarget.set(tel.position.x, tel.position.y + 0.9, tel.position.z);
    }

    const snappedThisFrame = snapCamNext;
    const isMountedCam = camMode === 'cockpit' || camMode === 'hood' || camMode === 'street' || camMode === 'bumper';
    const camLerp = (snapCamNext || isMountedCam) ? 1.0 : Math.min(1, dt * 9.5);
    snapCamNext = false;
    smoothCamPos.lerp(tmpCamTarget, camLerp);
    smoothLookAt.lerp(tmpLookTarget, camLerp);
    camera.position.set(smoothCamPos.x + shakeX, smoothCamPos.y + shakeY, smoothCamPos.z);
    camera.lookAt(smoothLookAt);
    camera.updateMatrixWorld();

    // Compute smooth camera rotational shutter velocity (yaw/pitch whip-pan) for 8-tap Motion Blur
    camera.getWorldDirection(curCamFwd);
    if (snappedThisFrame || !hasPrevCamDir) {
      prevCamFwd.copy(curCamFwd);
      smoothAngVelX = 0;
      smoothAngVelY = 0;
      hasPrevCamDir = true;
    } else {
      tmpCamRight.crossVectors(curCamFwd, tmpWorldUp).normalize();
      tmpCamUp.crossVectors(tmpCamRight, curCamFwd).normalize();
      const dYaw = (curCamFwd.x - prevCamFwd.x) * tmpCamRight.x + (curCamFwd.z - prevCamFwd.z) * tmpCamRight.z;
      const dPitch = (curCamFwd.x - prevCamFwd.x) * tmpCamUp.x + (curCamFwd.y - prevCamFwd.y) * tmpCamUp.y + (curCamFwd.z - prevCamFwd.z) * tmpCamUp.z;
      const targetAx = Math.max(-0.022, Math.min(0.022, dYaw * 0.65));
      const targetAy = Math.max(-0.015, Math.min(0.015, dPitch * 0.55));
      smoothAngVelX += (targetAx - smoothAngVelX) * Math.min(1, dt * 14.0);
      smoothAngVelY += (targetAy - smoothAngVelY) * Math.min(1, dt * 14.0);
      prevCamFwd.copy(curCamFwd);
    }

    // Update 3D slanted rain streaks around camera, water/surface/signal visuals, and RHD cockpit + live mirror
    const inTunnel = Boolean(road.tunnel || tel.position.y < 3.6 || camera.position.y < 3.6);
    weatherSystem.update(dt, simTime, camera.position, lv.x, lv.z, lightPreset === 'night', inTunnel);
    streamer.updateVisuals(
      simTime,
      camera.position,
      sunDir,
      sceneFog.color,
      sceneFog.density,
      inTunnel,
      wetness,
      rainIntensity,
    );

    // Real-Time Hardware Planar Reflections pass (uses dummyTexture swap during pass for zero WebGL2 feedback loop!)
    if (planarReflEnabled) {
      streamer.setPlanarReflection(planarRefl.dummyTexture, planarRefl.matrix, 0.0, tel.position.y);
      planarRefl.render({
        renderer,
        scene,
        mainCamera: camera,
        planeY: tel.position.y,
        wetness,
        isNight: lightPreset === 'night',
        inTunnel,
        hiddenObjects: [cockpit.root, weatherSystem.group],
      });
      streamer.setPlanarReflection(planarRefl.texture, planarRefl.matrix, planarRefl.getStrength(), tel.position.y);
    } else {
      streamer.setPlanarReflection(planarRefl.dummyTexture, planarRefl.matrix, 0.0, tel.position.y);
    }

    if (camMode === 'cockpit') {
      cockpit.update({
        pos: tel.position,
        quat: tel.quaternion,
        telemetry: {
          speedKmh: tel.speedKmh,
          rpm: tel.rpm,
          redlineRpm: vehicle.spec.redlineRpm,
          gear: tel.gear,
          boostBar: tel.boostBar,
          maxBoostBar: vehicle.spec.maxBoostBar,
          steerAngle: tel.steerAngle,
          signalLeft: sigLeft,
          signalRight: sigRight,
          headlights,
          braking: tel.braking,
          speedLimit: road.speedLimit,
          roadNameEn: road.roadNameEn,
        },
        simTime,
        dt,
        isRain: weatherMode === 'rain' && !inTunnel,
        isNight: lightPreset === 'night',
        renderer,
        scene,
        heroRoot: hero.root,
      });
    }

    // Unified Cinema Post-Processing + 8-Tap Camera-Velocity Motion Blur pipeline!
    if (postFxEnabled || motionBlurEnabled) {
      cinematicPost.update({
        simTime,
        speedKmh: tel.speedKmh,
        preset: lightPreset,
        weather: weatherMode,
        camera,
        sunDir,
        inTunnel,
        enabled: postFxEnabled,
        motionBlurEnabled,
        angularVelX: smoothAngVelX,
        angularVelY: smoothAngVelY,
      });
      composer.render();
      lastDrawCalls = lastSceneDrawCalls;
    } else {
      renderer.render(scene, camera);
      lastDrawCalls = renderer.info.render.calls;
    }

    const forceHud = pendingHudFlush;
    pendingHudFlush = false;
    hud.update(
      dt,
      tel,
      road,
      { headlights, patrol: patrolBar, sigL: sigLeft, sigR: sigRight },
      { fps: fpsSmooth, frameMs: dt * 1000, drawCalls: lastDrawCalls, chunks: streamer.activeChunkCount },
      { absEnabled: vehicle.absEnabled, tcsEnabled: vehicle.tcsEnabled },
      forceHud,
      {
        redlineRpm: vehicle.spec.redlineRpm,
        maxBoostBar: vehicle.spec.maxBoostBar,
        isElectric: vehicle.spec.isElectric,
        gearCount: vehicle.spec.gears.length,
      },
    );
  }

  requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error(err);
  setLoadingProgress(0, `Error: ${err instanceof Error ? err.message : String(err)}`);
});
