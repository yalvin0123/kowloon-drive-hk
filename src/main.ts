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
import { RapierWorld } from './physics/RapierWorld';
import { RaycastVehicle, pollGamepadControls } from './physics/RaycastVehicle';
import { SpatialRoadTracker, type RoadNetworkData } from './physics/SpatialRoadTracker';
import { EngineAudio } from './audio/EngineAudio';
import { DrivingHud, SPAWN_SPOTS, type MinimapData, type SpawnSpot } from './ui/DrivingHud';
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
  renderer.shadowMap.type = THREE.PCFShadowMap;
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
    0.30, // strength
    0.35, // radius
    1.14, // threshold (selective bloom ONLY on HDR emissives/lamps/signals/taillights!)
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  // 2. SkyDome + PMREM HDRI IBL
  const cloudSky = createCloudSkySystem(renderer);
  scene.add(cloudSky.mesh);
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  let envRT: THREE.WebGLRenderTarget | null = null;

  // B024: Crisp tightened ±52m frustum (~5 cm/texel), tightened shadow bias to eliminate roof/trunk acne!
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
  sunLight.shadow.bias = -0.00022;
  sunLight.shadow.normalBias = 0.018;
  scene.add(sunLight, sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0xaad0f5, 0x4b4740, 0.78);
  scene.add(hemiLight);

  // B053/B117/B131/B188: Player-following soft warm night road/viaduct bounce pool
  const nightBounceLight = new THREE.PointLight(0xffcf88, 0, 36, 1.8);
  scene.add(nightBounceLight);

  let lightPreset: LightPreset = 'day';
  let headlights = false;
  let camMode: CameraViewMode = 'chase';
  let presetBounceIntensity = 0;
  let streamerRef: ChunkStreamer | null = null;
  let hudRef: DrivingHud | null = null;
  const applyLighting = (preset: LightPreset) => {
    lightPreset = preset;
    cloudSky.applyPreset(preset);
    if (envRT) envRT.dispose();
    envRT = cloudSky.bakeEnvironment(pmrem);
    scene.environment = envRT.texture;

    if (preset === 'day') {
      sunLight.color.setHex(0xfff7ec);
      sunLight.intensity = 3.85;
      hemiLight.color.setHex(0xaad0f5);
      hemiLight.groundColor.setHex(0x4b4740);
      hemiLight.intensity = 0.78;
      presetBounceIntensity = 0;
      nightBounceLight.intensity = 0;
      // B074: Push Day fog further (0.00022) so HK Island skyline reads crisply across Victoria Harbour!
      sceneFog.color.setHex(0xc9def2);
      sceneFog.density = 0.00022;
      renderer.toneMappingExposure = 1.04;
      bloomPass.strength = 0.24;
    } else if (preset === 'sunset') {
      // B091/B092: Warm golden sunset bounce fill + azure sky balance
      sunLight.color.setHex(0xffbe68);
      sunLight.intensity = 4.0;
      hemiLight.color.setHex(0xffd0a0);
      hemiLight.groundColor.setHex(0x4c3a32);
      hemiLight.intensity = 0.85;
      presetBounceIntensity = 4.0;
      nightBounceLight.intensity = 4.0;
      sceneFog.color.setHex(0xe8a87a);
      sceneFog.density = 0.00028;
      renderer.toneMappingExposure = 1.08;
      bloomPass.strength = 0.28;
    } else {
      // B053/B117/B131/B188: Brightened Night ambient fill (hemi=0.72) + warm road bounce
      sunLight.color.setHex(0x88aee0);
      sunLight.intensity = 0.82;
      hemiLight.color.setHex(0x42587d);
      hemiLight.groundColor.setHex(0x221d1a);
      hemiLight.intensity = 0.72;
      presetBounceIntensity = 18.0;
      nightBounceLight.intensity = 18.0;
      sceneFog.color.setHex(0x10182b);
      sceneFog.density = 0.00044;
      renderer.toneMappingExposure = 1.24;
      bloomPass.strength = 0.34;
    }

    headlights = preset === 'night' || preset === 'sunset';
    streamerRef?.setLightingPreset(preset);
    hero.setLightsIntensity(preset === 'night', preset === 'sunset');
    hudRef?.syncModeButtons(preset, camMode);
  };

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

  let vehicle = new RaycastVehicle(
    rapier,
    hero.wheelRestLocalPos,
    new THREE.Vector3(snapped0.x, snapped0.y, snapped0.z),
    snapped0.yaw,
    DEFAULT_VEHICLE_SPEC,
  );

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
      vehicle = nextVehicle;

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

  // B029/B030/B102: Unified camera mode setter keeps buttons & KeyC 100% synced
  const setCameraMode = (m: CameraViewMode) => {
    camMode = m;
    hudRef?.syncModeButtons(lightPreset, camMode);
  };

  const teleportTo = async (x: number, z: number, explicitY?: number, preferredYawDeg?: number) => {
    const snap = roadTracker.snapToNearestRoad(x, z, explicitY, preferredYawDeg);
    const tx = snap ? snap.x : x;
    const ty = explicitY !== undefined ? explicitY : (snap ? snap.y : 4.5);
    const tz = snap ? snap.z : z;
    const tyaw = snap ? snap.yaw : (preferredYawDeg !== undefined ? (preferredYawDeg * Math.PI) / 180 : 0);
    await streamer.ensureLoadedAt(tx, tz);
    roadTracker.resetWrongWay();
    vehicle.teleport(new THREE.Vector3(tx, ty, tz), tyaw);
    traffic.respawnAround(tx, tz, tyaw, camera, ty);
    lastSpawn = { x: tx, y: ty, z: tz, yaw: tyaw };
    // B165/B207: Reset orbit angles & revert cleanly to chase cam on teleport
    orbitYaw = 0;
    orbitPitch = 0.16;
    setCameraMode('chase');
    snapCamNext = true;
    // B193: Flush HUD synchronously so old district names never flash!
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
    onSetCamera: setCameraMode,
    onSetTraffic: (n) => traffic.setDensity(n),
    onSetQuality: (q) => {
      if (q === 'low') {
        dpr = 0.85;
        renderer.shadowMap.enabled = false;
      } else if (q === 'med') {
        dpr = 1.0;
        renderer.shadowMap.enabled = true;
        sunLight.shadow.mapSize.set(1024, 1024);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
      } else {
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        renderer.shadowMap.enabled = true;
        sunLight.shadow.mapSize.set(2048, 2048);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
      }
      streamer.setQuality(q);
      // B198: Apply chunk load/unload radii immediately on quality toggle!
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
    setCamera: setCameraMode,
    getStats: () => ({
      fps: Math.round(fpsSmooth),
      drawCalls: lastDrawCalls,
      rendererCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      chunks: streamer.activeChunkCount,
      loadedChunks: streamer.getLoadedChunkIds(),
      lightPreset,
      camMode,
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
      const order: CameraViewMode[] = ['chase', 'hood', 'bumper', 'orbit'];
      setCameraMode(order[(order.indexOf(camMode) + 1) % order.length]);
    } else if (e.code === 'KeyN') {
      hud.toggleFullMap();
    } else if (e.code === 'Escape') {
      hud.toggleFullMap(false);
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
  let smoothAccelPull = 0;
  const smoothCamPos = new THREE.Vector3(snapped0.x, snapped0.y + 3.0, snapped0.z + 8.0);
  const smoothLookAt = new THREE.Vector3(snapped0.x, snapped0.y + 1.0, snapped0.z);
  const tmpCamTarget = new THREE.Vector3();
  const tmpLookTarget = new THREE.Vector3();
  const tmpPivot = new THREE.Vector3();
  const tmpRayDir = new THREE.Vector3();
  const tmpLightRight = new THREE.Vector3();
  const tmpLightUp = new THREE.Vector3();
  const tmpLightFwd = new THREE.Vector3();
  const tmpWorldUp = new THREE.Vector3(0, 1, 0);
  const tmpYAxis = new THREE.Vector3(0, 1, 0);

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) * 0.001));
    prevTime = now;
    simTime += dt;
    fpsSmooth = fpsSmooth * 0.9 + (1 / dt) * 0.1;

    // Poll keyboard + Gamepad API
    const gp = pollGamepadControls();
    const shiftUpKey = Boolean(keys['KeyE'] || keys['ShiftLeft']);
    const shiftDownKey = Boolean(keys['KeyQ'] || keys['ControlLeft']);
    const sUpEdge = (shiftUpKey && !prevShiftUp) || Boolean(gp?.shiftUp);
    const sDnEdge = (shiftDownKey && !prevShiftDown) || Boolean(gp?.shiftDown);
    prevShiftUp = shiftUpKey;
    prevShiftDown = shiftDownKey;

    const input = {
      throttle: Math.max((keys['KeyW'] || keys['ArrowUp']) ? 1 : 0, gp?.throttle ?? 0),
      brake: Math.max((keys['KeyS'] || keys['ArrowDown']) ? 1 : 0, gp?.brake ?? 0),
      steer: gp && Math.abs(gp.steer ?? 0) > 0.05
        ? (gp.steer ?? 0)
        : ((keys['KeyA'] || keys['ArrowLeft']) ? 1 : 0) - ((keys['KeyD'] || keys['ArrowRight']) ? 1 : 0),
      handbrake: Boolean(keys['Space']) || Boolean(gp?.handbrake),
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
      snapCamNext = true;
      pendingHudFlush = true;
      tel = vehicle.getTelemetry();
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

    // Update streaming chunks, AI traffic, particles & audio
    streamer.update(dt, tel.position.x, tel.position.z);
    traffic.update(
      dt,
      tel.position.x,
      tel.position.z,
      simTime,
      lightPreset === 'night' || lightPreset === 'sunset',
      { x: tel.position.x, y: tel.position.y, z: tel.position.z, yaw: tel.headingYaw, speedMs: tel.speedMs },
      camera,
    );
    const road = roadTracker.query(tel.position.x, tel.position.y, tel.position.z, tel.headingYaw, tel.speedKmh, simTime);
    if (road.cameraTriggered) audio.playCameraShutter();
    audio.updateTelemetry(tel.rpm, tel.boostBar, tel.speedMs, tel.slipRatio);

    // Track player with soft warm night streetlamp / L0 subsea tunnel bounce fill light
    const inSubseaTunnel = Boolean(road.tunnel && tel.position.y < 2.0);
    nightBounceLight.position.set(
      tel.position.x,
      tel.position.y + (inSubseaTunnel ? 4.4 : 7.5),
      tel.position.z,
    );
    const targetBounce = inSubseaTunnel
      ? Math.max(presetBounceIntensity, lightPreset === 'night' ? 22.0 : 14.0)
      : presetBounceIntensity;
    if (Math.abs(nightBounceLight.intensity - targetBounce) > 0.05) {
      nightBounceLight.intensity += (targetBounce - nightBounceLight.intensity) * Math.min(1, dt * 6.0);
    } else {
      nightBounceLight.intensity = targetBounce;
    }

    const lv = vehicle.body.linvel();
    particles.update(dt, tel.position.x, tel.position.y, tel.position.z, tel.headingYaw, lv.x, lv.z, tel.slipRatio, lightPreset === 'night');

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

    // B080: Dynamic speed-based FOV (60° -> 75°), gentle accel pull-back & turn look-ahead
    const speedFrac = Math.max(0, Math.min(1, tel.speedKmh / 220));
    const targetFov = camMode === 'orbit' ? 58 : 60 + speedFrac * 15;
    if (Math.abs(targetFov - smoothFov) > 0.05) {
      smoothFov += (targetFov - smoothFov) * Math.min(1, dt * 5.0);
      camera.fov = smoothFov;
      camera.updateProjectionMatrix();
    }

    const longAccel = (tel.speedMs - prevSpeedMs) / dt;
    prevSpeedMs = tel.speedMs;
    const clampedAccel = Math.max(-14, Math.min(14, longAccel));
    smoothAccelPull += (clampedAccel * 0.048 - smoothAccelPull) * Math.min(1, dt * 4.2);

    // Camera modes (Chase / Hood / Bumper / Orbit)
    const carQ = tel.quaternion;
    if (camMode === 'chase') {
      const chaseOffset = hero.anchors.chase.clone();
      chaseOffset.z += Math.max(-0.35, Math.min(0.65, smoothAccelPull));
      chaseOffset.applyAxisAngle(tmpYAxis, orbitYaw);
      tmpCamTarget.copy(tel.position).add(chaseOffset.applyQuaternion(carQ));

      // Gentle turn look-ahead toward steering direction
      const lookAheadX = -tel.steerAngle * Math.min(2.4, tel.speedMs * 0.08);
      tmpLookTarget.copy(tel.position).add(new THREE.Vector3(lookAheadX, 1.15, -3.2).applyQuaternion(carQ));

      // B047: Rapier3D building/wall raycast push-in so Chase cam NEVER clips inside building walls!
      tmpPivot.copy(tel.position).add(new THREE.Vector3(0, 1.25, 0));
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
    } else if (camMode === 'hood') {
      tmpCamTarget.copy(tel.position).add(hero.anchors.hood.clone().applyQuaternion(carQ));
      tmpLookTarget.copy(tel.position).add(new THREE.Vector3(0, 1.12, -25).applyQuaternion(carQ));
    } else if (camMode === 'bumper') {
      tmpCamTarget.copy(tel.position).add(hero.anchors.bumper.clone().applyQuaternion(carQ));
      tmpLookTarget.copy(tel.position).add(new THREE.Vector3(0, 0.78, -28).applyQuaternion(carQ));
    } else {
      const dist = orbitDist;
      tmpCamTarget.set(
        tel.position.x + Math.sin(orbitYaw) * Math.cos(orbitPitch) * dist,
        tel.position.y + 1.2 + Math.sin(orbitPitch) * dist,
        tel.position.z + Math.cos(orbitYaw) * Math.cos(orbitPitch) * dist,
      );
      tmpLookTarget.copy(tel.position).add(new THREE.Vector3(0, 0.9, 0));
    }

    const camLerp = (snapCamNext || camMode === 'hood' || camMode === 'bumper') ? 1.0 : Math.min(1, dt * 9.5);
    snapCamNext = false;
    smoothCamPos.lerp(tmpCamTarget, camLerp);
    smoothLookAt.lerp(tmpLookTarget, camLerp);
    camera.position.copy(smoothCamPos);
    camera.lookAt(smoothLookAt);

    // Update animated Victoria Harbour water, 4-phase HK traffic signals & bridge aviation beacons
    const inTunnel = Boolean(road.tunnel || tel.position.y < 3.6 || camera.position.y < 3.6);
    streamer.updateVisuals(simTime, camera.position, sunDir, sceneFog.color, sceneFog.density, inTunnel);

    // B076: Run selective bloom EffectComposer on BOTH sunset (Golden Hour) AND night!
    if (lightPreset === 'night' || lightPreset === 'sunset') {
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
