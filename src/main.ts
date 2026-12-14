import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

import './style.css';
import { CAR_SPECS, KOWLOON_SPOTS, snapToNearestRoad } from './data/kowloonMap';
import type { CarType, DistrictSpot, InputState, LightPreset, SimState } from './types';
import { createCloudSkySystem } from './graphics/SkyDome';
import { buildKowloonWorld } from './graphics/WorldBuilder';
import { createPlayerVehicleRig, spawnAITraffic, updateAITraffic } from './graphics/VehicleFactory';
import { stepVehiclePhysics } from './physics/VehiclePhysics';
import { EngineAudio } from './audio/EngineAudio';
import { HudController } from './ui/HudController';

function detectSoftwareRenderer(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    if (!dbg) return false;
    const str = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '').toLowerCase();
    return /swiftshader|llvmpipe|software|mesa|angle.*swift/.test(str);
  } catch {
    return false;
  }
}

function main(): void {
  const container = document.getElementById('app')!;

  // 1. High-Fidelity WebGL2 Renderer with ACES Filmic Tone Mapping & PCFSoftShadowMap
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  const isSoftwareGPU = detectSoftwareRenderer(renderer);
  const dpr = isSoftwareGPU ? 0.85 : Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = !isSoftwareGPU;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xd0e4f6, 0.00028);

  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.35, 16000);

  // 2. Post-Processing Pipeline: 4x MSAA HalfFloat RenderTarget -> Subtle UnrealBloom -> OutputPass
  const rtWidth = Math.max(1, Math.floor(window.innerWidth * dpr));
  const rtHeight = Math.max(1, Math.floor(window.innerHeight * dpr));
  const msaaTarget = new THREE.WebGLRenderTarget(rtWidth, rtHeight, {
    samples: isSoftwareGPU ? 0 : 4,
    type: THREE.HalfFloatType,
  });
  const composer = new EffectComposer(renderer, msaaTarget);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.22, // subtle localized glow in daylight
    0.35,
    0.96, // high threshold so ONLY ~30% streetlights & red traffic lights softly halo
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  // 3. Photorealistic Expansive Cloudy Sky Dome (9500m radius, follows camera) + PMREM HDRI Reflection Baking
  const cloudSky = createCloudSkySystem();
  scene.add(cloudSky.mesh);

  const pmremGen = new THREE.PMREMGenerator(renderer);
  pmremGen.compileEquirectangularShader();
  let envRT: THREE.WebGLRenderTarget | null = null;

  // Bright Primary Directional Sun casting crisp natural shadows across Kowloon
  const sunLight = new THREE.DirectionalLight(0xfff8ec, 3.85);
  sunLight.castShadow = true;
  const shadowSize = isSoftwareGPU ? 1024 : 4096;
  const shadowSpan = isSoftwareGPU ? 80 : 120;
  sunLight.shadow.mapSize.set(shadowSize, shadowSize);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 1400;
  sunLight.shadow.camera.left = -shadowSpan;
  sunLight.shadow.camera.right = shadowSpan;
  sunLight.shadow.camera.top = shadowSpan;
  sunLight.shadow.camera.bottom = -shadowSpan;
  sunLight.shadow.bias = -0.00028;
  sunLight.shadow.normalBias = 0.032;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0xa6cef5, 0x4b4740, 0.72);
  scene.add(hemiLight);

  const sunDir = cloudSky.sunDirection;

  // 4. Live Mirror RenderTarget (powers real 3D side wing mirrors & rearview mirror in Interior view!)
  const mirrorRT = new THREE.WebGLRenderTarget(256, 256, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const mirrorCam = new THREE.PerspectiveCamera(68, 1.4, 0.4, 650);

  // 5. Simulation State & Input State (spawn directly at Mei Foo / Lai Chi Kok corridor)
  const startSpot = KOWLOON_SPOTS.meifoo;
  const state: SimState = {
    carType: 'gtr',
    paintIdx: 0,
    camMode: 'outside',
    lightPreset: 'day',
    x: startSpot.x,
    y: startSpot.y,
    z: startSpot.z,
    yaw: startSpot.yaw,
    camYaw: startSpot.yaw,
    vx: 0,
    vz: 0,
    yawRate: 0,
    steerAngle: 0,
    wheelSpin: 0,
    rpm: CAR_SPECS.gtr.idleRpm,
    gear: 1,
    autoGear: true,
    shiftCooldown: 0,
    standstillTime: 0,
    pitch: 0,
    roll: 0,
    longAccel: 0,
    latAccel: 0,
    slipRatio: 0,
    boostBar: 0,
    absActive: false,
    braking: false,
    reversing: false,
    headlights: false,
    signalLeft: false,
    signalRight: false,
    speedLimit: startSpot.speedLimit,
    overspeeding: false,
    onFlyover: startSpot.y > 1.8,
    finesHKD: 0,
    violationCount: 0,
    orbitYaw: 0,
    orbitPitch: 0.12,
    isDragging: false,
    lookBack: false,
    audioEnabled: false,
    simTime: 0,
    flashAlpha: 0,
  };

  const input: InputState = {
    keys: {},
    touch: { left: false, right: false, gas: false, brake: false },
  };

  // 6. Build Full 5.7km Kowloon World, AI Traffic, Engine Audio, HUD & Player Vehicle Rig
  const world = buildKowloonWorld(scene, isSoftwareGPU);
  const aiAgents = spawnAITraffic(scene, isSoftwareGPU ? 16 : 30, startSpot.x, startSpot.z);
  const audio = new EngineAudio();

  function teleportCar(x: number, z: number, yaw: number, y = 0.055): void {
    state.x = x;
    state.y = y;
    state.z = z;
    state.onFlyover = y > 1.8;
    state.yaw = yaw;
    state.camYaw = yaw;
    state.vx = 0;
    state.vz = 0;
    state.yawRate = 0;
    state.steerAngle = 0;
    state.gear = 1;
    state.reversing = false;
    state.standstillTime = 0;
    state.orbitYaw = 0;

    // Immediately snap camera behind vehicle so teleporting across the 5.7km city is instant
    const spec = CAR_SPECS[state.carType];
    camera.position.set(
      x + Math.sin(yaw) * spec.camDist,
      y + spec.camHeight,
      z + Math.cos(yaw) * spec.camDist,
    );
    camera.lookAt(x - Math.sin(yaw) * 4.5, y + 1.1, z - Math.cos(yaw) * 4.5);
  }

  const hud = new HudController(state, input, {
    onSelectCar: (type: CarType) => {
      state.carType = type;
      state.paintIdx = 0;
      state.gear = 1;
      state.rpm = CAR_SPECS[type].idleRpm;
      playerRig.setCarType(type, 0);
      hud.showFlipButton(false);
      hud.showToast(`Switched to ${CAR_SPECS[type].name}`);
    },
    onSelectPaint: (idx: number) => {
      state.paintIdx = idx;
      const paint = CAR_SPECS[state.carType].paints[idx];
      if (paint) {
        playerRig.setPaint(paint.hex);
        hud.showToast(`Paint: ${paint.name}`);
      }
    },
    onSetCamera: (mode) => {
      state.camMode = mode;
      state.orbitYaw = 0;
      if (mode === 'interior') {
        renderLiveMirrors();
      }
      hud.showToast(mode === 'interior' ? 'Interior RHD Cockpit (Live Mirrors ON)' : 'Outside Chase Camera');
    },
    onSetLight: (preset) => applyLightPreset(preset),
    onTeleportSpot: (spot: DistrictSpot) => {
      const s = KOWLOON_SPOTS[spot];
      teleportCar(s.x, s.z, s.yaw, s.y);
      state.speedLimit = s.speedLimit;
    },
    onTeleportWorldPoint: (wx: number, wz: number) => {
      const snapped = snapToNearestRoad(wx, wz);
      teleportCar(snapped.x, snapped.z, snapped.yaw, snapped.y);
      state.speedLimit = snapped.road.speedLimit;
      hud.showToast(`Driving on ${snapped.road.nameZh} ${snapped.road.nameEn} (${snapped.road.speedLimit} km/h)`);
    },
    onToggleAudio: () => {
      const enabled = audio.toggle();
      state.audioEnabled = enabled;
      return enabled;
    },
    onHorn: () => audio.playHorn(),
    onResetCar: () => {
      const snapped = snapToNearestRoad(state.x, state.z);
      teleportCar(snapped.x, snapped.z, snapped.yaw, snapped.y);
      state.speedLimit = snapped.road.speedLimit;
    },
    onLoadGLB: async (file: File) => {
      try {
        hud.showToast(`Loading ${file.name}...`, 4);
        const name = await playerRig.loadCustomGLB(file);
        hud.showFlipButton(true);
        hud.showToast(`Loaded 3D CAD Model: ${name}`, 4.5);
      } catch (err) {
        console.error(err);
        hud.showToast('Failed to load .GLB model — check file format');
      }
    },
    onFlipGLB: () => {
      playerRig.flipCustomGLB();
      hud.showToast('Flipped imported 3D model 180°');
    },
  });

  const playerRig = createPlayerVehicleRig(hud.cockpitTexture, mirrorRT.texture);
  scene.add(playerRig.root);

  /**
   * Configures photorealistic cloudy sky dome, bakes live HDR PMREM reflections of the sun & clouds,
   * and enforces crisp daylight lighting with localized ~30% streetlights & red traffic lights.
   */
  function applyLightPreset(preset: LightPreset): void {
    state.lightPreset = preset;
    cloudSky.applyPreset(preset);
    world.setLightingMode(preset);

    if (preset === 'day') {
      // Bright primary sun casting crisp natural shadows; realistic bright sky/urban bounce on shaded facades
      sunLight.color.setHex(0xfff8ec);
      sunLight.intensity = 3.85;
      hemiLight.color.setHex(0xc4e2fc);
      hemiLight.groundColor.setHex(0x8a857c);
      hemiLight.intensity = 1.32;
      (scene.fog as THREE.FogExp2).color.setHex(0xd0e4f6);
      (scene.fog as THREE.FogExp2).density = 0.00026;
      renderer.toneMappingExposure = 1.06;
      bloomPass.strength = 0.22;
      bloomPass.threshold = 0.96;
    } else if (preset === 'sunset') {
      sunLight.color.setHex(0xff924c);
      sunLight.intensity = 2.75;
      hemiLight.color.setHex(0xffa97a);
      hemiLight.groundColor.setHex(0x2a2433);
      hemiLight.intensity = 0.65;
      (scene.fog as THREE.FogExp2).color.setHex(0xc8826b);
      (scene.fog as THREE.FogExp2).density = 0.00052;
      renderer.toneMappingExposure = 1.02;
      bloomPass.strength = 0.42;
      bloomPass.threshold = 0.84;
    } else {
      // Iconic Hong Kong Neon Night
      sunLight.color.setHex(0x6d98e8);
      sunLight.intensity = 0.55;
      hemiLight.color.setHex(0x283e66);
      hemiLight.groundColor.setHex(0x131622);
      hemiLight.intensity = 0.48;
      (scene.fog as THREE.FogExp2).color.setHex(0x090f1d);
      (scene.fog as THREE.FogExp2).density = 0.00072;
      renderer.toneMappingExposure = 1.15;
      bloomPass.strength = 0.62;
      bloomPass.threshold = 0.70;
    }

    // Bake HDR Cloudy Sky PMREM environment texture for glossy road, window, metal & car clearcoat reflections
    const nextEnv = cloudSky.bakeEnvironment(pmremGen);
    envRT?.dispose();
    envRT = nextEnv;
    scene.environment = envRT.texture;
  }

  applyLightPreset('day');

  // Responsive Resize
  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    composer.setSize(w, h);
    bloomPass.resolution.set(w, h);
  });

  // 7. Main 120Hz Fixed-Timestep Simulation + Render Loop
  let lastTime = performance.now();
  let accumulator = 0;
  let frameCount = 0;
  const FIXED_DT = 1 / 120;

  const camPos = new THREE.Vector3();
  const camTarget = new THREE.Vector3();
  const sunOffsetVec = new THREE.Vector3();

  function updateCamera(dt: number): void {
    const spec = CAR_SPECS[state.carType];

    if (state.camMode === 'interior') {
      // Right-Hand Drive (RHD) Driver Eye Position (+X right side of cabin!)
      const isGTR = state.carType === 'gtr';
      const eyeLocal = new THREE.Vector3(0.36, isGTR ? 1.10 : 1.38, 0.14);
      const lookLocal = new THREE.Vector3(
        0.36 - Math.sin(state.orbitYaw) * 8,
        (isGTR ? 1.06 : 1.34) - state.orbitPitch * 3.5,
        state.lookBack ? 12.0 : -14.0,
      );

      playerRig.bodyGroup.updateMatrixWorld(true);
      eyeLocal.applyMatrix4(playerRig.bodyGroup.matrixWorld);
      lookLocal.applyMatrix4(playerRig.bodyGroup.matrixWorld);

      camera.position.copy(eyeLocal);
      camera.lookAt(lookLocal);
      if (camera.fov !== 66 || camera.near !== 0.08) {
        camera.fov = 66;
        camera.near = 0.08;
        camera.updateProjectionMatrix();
      }
    } else {
      // Smooth spring-damped Chase Camera behind car with clamped rate (zero drag explosion!)
      let yawDiff = state.yaw - state.camYaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      state.camYaw += yawDiff * Math.min(1, dt * 6.5);

      const effectiveYaw = state.camYaw + (state.lookBack ? Math.PI : state.orbitYaw);
      const dist = spec.camDist;
      const height = spec.camHeight + Math.sin(state.orbitPitch) * 2.4;

      const desiredX = state.x + Math.sin(effectiveYaw) * dist;
      const desiredZ = state.z + Math.cos(effectiveYaw) * dist;
      const desiredY = state.y + Math.max(0.85, height);

      const followRate = state.isDragging ? 1.0 : Math.min(1, dt * 14);
      camPos.set(
        THREE.MathUtils.lerp(camera.position.x || desiredX, desiredX, followRate),
        THREE.MathUtils.lerp(camera.position.y || desiredY, desiredY, followRate),
        THREE.MathUtils.lerp(camera.position.z || desiredZ, desiredZ, followRate),
      );

      camera.position.copy(camPos);
      camTarget.set(
        state.x - Math.sin(state.yaw) * 4.5,
        state.y + (state.carType === 'gtr' ? 1.0 : 1.35),
        state.z - Math.cos(state.yaw) * 4.5,
      );
      camera.lookAt(camTarget);
      if (camera.fov !== 60 || camera.near !== 0.35) {
        camera.fov = 60;
        camera.near = 0.35;
        camera.updateProjectionMatrix();
      }
    }
  }

  function renderLiveMirrors(): void {
    // Position rear-facing mirror camera at center-rear roof looking behind the vehicle
    const fx = -Math.sin(state.yaw);
    const fz = -Math.cos(state.yaw);
    mirrorCam.position.set(state.x - fx * 1.1, state.y + 1.35, state.z - fz * 1.1);
    mirrorCam.lookAt(state.x - fx * 28, state.y + 1.15, state.z - fz * 28);

    const prevVis = playerRig.root.visible;
    playerRig.root.visible = false;
    renderer.setRenderTarget(mirrorRT);
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(null);
    playerRig.root.visible = prevVis;
  }

  function tick(): void {
    const now = performance.now();
    const rawDt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    accumulator += rawDt;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < 6) {
      state.simTime += FIXED_DT;
      stepVehiclePhysics(
        state,
        input,
        FIXED_DT,
        world.collisionWorld,
        world.trafficLights,
        aiAgents,
        {
          onViolation: (fine, interName) => {
            audio.playCameraShutter();
            hud.showToast(`RED LIGHT CAMERA! +HK$${fine} fine (${interName})`, 4.0);
          },
          onSpeedCamera: (fine, speedKmh, limitKmh, roadName) => {
            audio.playCameraShutter();
            hud.showToast(`SPEED CAMERA! ${speedKmh} in ${limitKmh} km/h zone · +HK$${fine} (${roadName})`, 4.2);
          },
        },
      );
      accumulator -= FIXED_DT;
      steps++;
    }

    // Update Cloudy Sky drift, World Traffic Lights/Water/Streetlamps, AI Traffic, Vehicle Visuals & Audio
    cloudSky.updateTime(state.simTime);
    world.updateWorld(state.simTime, state.x, state.z);
    updateAITraffic(aiAgents, rawDt, world.trafficLights, state.x, state.z, state.lightPreset === 'day', state.y);
    playerRig.updateVisuals(state, rawDt);
    audio.update(state, state.carType);

    // Subtle Victoria Harbour shimmer
    (world.waterMesh.material as THREE.MeshPhysicalMaterial).roughness =
      0.08 + Math.sin(state.simTime * 1.7) * 0.02;

    // Texel-snapped directional sun shadow target around player car (zero shadow shimmer across 5.7km map!)
    const texelWorldSize = (shadowSpan * 2) / shadowSize;
    const snap = Math.max(1.5, texelWorldSize * 8);
    const sx = Math.round(state.x / snap) * snap;
    const sz = Math.round(state.z / snap) * snap;
    sunOffsetVec.copy(sunDir).normalize().multiplyScalar(600);
    sunLight.position.set(sx + sunOffsetVec.x, Math.max(85, sunOffsetVec.y), sz + sunOffsetVec.z);
    sunLight.target.position.set(sx, 0, sz);
    sunLight.target.updateMatrixWorld();

    updateCamera(rawDt);

    // Keep expansive sky dome centered around camera so horizon never clips across 5.7km Kowloon
    cloudSky.mesh.position.copy(camera.position);

    hud.update(rawDt, world.buildings, world.trafficLights, aiAgents);

    // Render live rear mirror pass when in Interior RHD mode
    frameCount++;
    const mirrorInterval = isSoftwareGPU ? 6 : 2;
    if (state.camMode === 'interior' && frameCount % mirrorInterval === 0) {
      renderLiveMirrors();
    }

    // Hardware GPUs use 4x MSAA HalfFloat UnrealBloom EffectComposer; software GPUs render direct ACES
    if (isSoftwareGPU) {
      renderer.render(scene, camera);
      setTimeout(() => requestAnimationFrame(tick), 55);
    } else {
      composer.render();
      requestAnimationFrame(tick);
    }
  }

  requestAnimationFrame(tick);
}

main();
