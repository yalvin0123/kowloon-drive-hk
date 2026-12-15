import * as THREE from 'three';

export interface RoadParticleSystem {
  points: THREE.Points;
  update: (
    dt: number,
    carX: number,
    carY: number,
    carZ: number,
    carYaw: number,
    vx: number,
    vz: number,
    slipRatio: number,
    isNight: boolean,
  ) => void;
}

/**
 * Creates a soft crisp stone/grit sprite texture for road-surface particles & rear-tire kickup.
 */
function createGritParticleTexture(): THREE.CanvasTexture {
  const S = 32;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 1, S * 0.5, S * 0.5, S * 0.48);
  g.addColorStop(0.0, 'rgba(255, 252, 245, 0.95)');
  g.addColorStop(0.42, 'rgba(218, 214, 206, 0.72)');
  g.addColorStop(0.78, 'rgba(155, 152, 148, 0.22)');
  g.addColorStop(1.0, 'rgba(120, 120, 120, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Lightweight single-draw-call road surface micro-grit & rear-tire wake particle system:
 * - 160 world-anchored micro-pebble / sunlit road dust motes hugging the asphalt around the car
 * - 80 dynamic rear-tire road-grit & tire-spray particles trailing behind the moving vehicle
 */
export function createRoadParticleSystem(): RoadParticleSystem {
  const AMBIENT_COUNT = 160;
  const WAKE_COUNT = 80;
  const TOTAL = AMBIENT_COUNT + WAKE_COUNT;

  const positions = new Float32Array(TOTAL * 3);
  const colors = new Float32Array(TOTAL * 3);
  const wakeVel = new Float32Array(WAKE_COUNT * 3);
  const wakeLife = new Float32Array(WAKE_COUNT);
  const wakeMaxLife = new Float32Array(WAKE_COUNT);

  let seed = 90210;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Initialize ambient surface grit particles around origin (recycled seamlessly as car moves)
  for (let i = 0; i < AMBIENT_COUNT; i++) {
    positions[i * 3] = (rnd() - 0.5) * 44;
    positions[i * 3 + 1] = 0.03 + rnd() * 0.14;
    positions[i * 3 + 2] = (rnd() - 0.5) * 44;
    const tone = 0.45 + rnd() * 0.42;
    colors[i * 3] = tone;
    colors[i * 3 + 1] = tone * 0.98;
    colors[i * 3 + 2] = tone * 0.94;
  }

  // Initialize rear-tire wake grit particles off-screen until vehicle accelerates
  for (let i = 0; i < WAKE_COUNT; i++) {
    const idx = AMBIENT_COUNT + i;
    positions[idx * 3] = 0;
    positions[idx * 3 + 1] = -999;
    positions[idx * 3 + 2] = 0;
    wakeLife[i] = 0;
    wakeMaxLife[i] = 0.4 + rnd() * 0.45;
    colors[idx * 3] = 0.65;
    colors[idx * 3 + 1] = 0.63;
    colors[idx * 3 + 2] = 0.60;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  colAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('color', colAttr);

  const mat = new THREE.PointsMaterial({
    map: createGritParticleTexture(),
    size: 0.16,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    vertexColors: true,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 3;

  let spawnCursor = 0;
  let spawnAccum = 0;

  function update(
    dt: number,
    carX: number,
    carY: number,
    carZ: number,
    carYaw: number,
    vx: number,
    vz: number,
    slipRatio: number,
    isNight: boolean,
  ): void {
    const speed = Math.hypot(vx, vz);
    const fx = -Math.sin(carYaw);
    const fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw);
    const rz = -Math.sin(carYaw);

    mat.opacity = isNight ? 0.34 : 0.62;

    // 1. Wrap ambient road-surface micro-particles in a 44m x 44m window around the car
    const span = 44;
    const half = span * 0.5;
    const targetCenterX = carX + fx * 10;
    const targetCenterZ = carZ + fz * 10;
    for (let i = 0; i < AMBIENT_COUNT; i++) {
      const i3 = i * 3;
      let dx = positions[i3] - targetCenterX;
      let dz = positions[i3 + 2] - targetCenterZ;
      if (dx > half) dx -= span;
      else if (dx < -half) dx += span;
      if (dz > half) dz -= span;
      else if (dz < -half) dz += span;
      positions[i3] = targetCenterX + dx;
      positions[i3 + 2] = targetCenterZ + dz;
      // Keep hugging current road elevation (works seamlessly on ground AND elevated flyovers!)
      positions[i3 + 1] = carY + 0.025 + ((i * 37) % 100) * 0.0011;
    }

    // 2. Spawn dynamic rear-tire road-grit kickup when moving (> 18 km/h) or slipping
    const speedFactor = Math.max(0, Math.min(1, (speed - 5.0) / 28.0));
    const emitRate = speedFactor * 68 + (slipRatio > 0.12 && speed > 3.5 ? slipRatio * 75 : 0);
    spawnAccum += emitRate * dt;

    while (spawnAccum >= 1.0) {
      spawnAccum -= 1.0;
      const wi = spawnCursor;
      spawnCursor = (spawnCursor + 1) % WAKE_COUNT;
      const idx = AMBIENT_COUNT + wi;
      const i3 = idx * 3;
      const side = wi % 2 === 0 ? -0.84 : 0.84;

      // Rear wheel contact patch position
      const wx = carX - fx * 1.48 + rx * side + (rnd() - 0.5) * 0.22;
      const wz = carZ - fz * 1.48 + rz * side + (rnd() - 0.5) * 0.22;
      positions[i3] = wx;
      positions[i3 + 1] = carY + 0.06 + rnd() * 0.08;
      positions[i3 + 2] = wz;

      // Kick particles slightly backward + upward + outward from spinning rear tires
      const kickBack = 1.6 + speed * 0.16 + rnd() * 1.8;
      wakeVel[wi * 3] = vx * 0.35 - fx * kickBack + rx * (rnd() - 0.5) * 1.4;
      wakeVel[wi * 3 + 1] = 0.45 + rnd() * (0.95 + speedFactor * 0.7);
      wakeVel[wi * 3 + 2] = vz * 0.35 - fz * kickBack + rz * (rnd() - 0.5) * 1.4;

      wakeMaxLife[wi] = 0.28 + rnd() * 0.34;
      wakeLife[wi] = wakeMaxLife[wi];

      const bright = slipRatio > 0.25 ? 0.82 : 0.48 + rnd() * 0.32;
      colors[i3] = bright;
      colors[i3 + 1] = bright * 0.98;
      colors[i3 + 2] = bright * 0.95;
    }

    // 3. Integrate active tire-grit wake particles
    for (let i = 0; i < WAKE_COUNT; i++) {
      const idx = AMBIENT_COUNT + i;
      const i3 = idx * 3;
      if (wakeLife[i] <= 0) {
        positions[i3 + 1] = -999;
        continue;
      }
      wakeLife[i] -= dt;
      if (wakeLife[i] <= 0) {
        positions[i3 + 1] = -999;
        continue;
      }
      const w3 = i * 3;
      positions[i3] += wakeVel[w3] * dt;
      positions[i3 + 1] += wakeVel[w3 + 1] * dt;
      positions[i3 + 2] += wakeVel[w3 + 2] * dt;
      wakeVel[w3] *= 1 - Math.min(0.9, dt * 2.8);
      wakeVel[w3 + 2] *= 1 - Math.min(0.9, dt * 2.8);
      wakeVel[w3 + 1] -= 3.8 * dt;
      if (positions[i3 + 1] < carY + 0.02) {
        positions[i3 + 1] = carY + 0.02;
        wakeVel[w3 + 1] = 0;
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  return { points, update };
}
