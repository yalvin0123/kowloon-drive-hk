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
 * Tiny soft circular grain sprite for subtle rear-tire road grit & dust wake at highway speeds.
 */
function createTinyGritTexture(): THREE.CanvasTexture {
  const S = 16;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 0.5, S * 0.5, S * 0.5, S * 0.48);
  g.addColorStop(0.0, 'rgba(235, 232, 226, 0.85)');
  g.addColorStop(0.55, 'rgba(180, 178, 174, 0.42)');
  g.addColorStop(1.0, 'rgba(120, 120, 120, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ultra-lightweight single-draw-call rear-tire grit & dust wake (64 tiny particles).
 * Only activates behind the rear tires at speed (> 28 km/h) or under tire slip — zero strange floating dots!
 */
export function createRoadParticleSystem(): RoadParticleSystem {
  const WAKE_COUNT = 64;

  const positions = new Float32Array(WAKE_COUNT * 3);
  const wakeVel = new Float32Array(WAKE_COUNT * 3);
  const wakeLife = new Float32Array(WAKE_COUNT);

  let seed = 90210;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < WAKE_COUNT; i++) {
    positions[i * 3 + 1] = -999;
    wakeLife[i] = 0;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);

  const mat = new THREE.PointsMaterial({
    map: createTinyGritTexture(),
    color: 0xc2c0ba,
    size: 0.048,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.visible = false;

  let spawnCursor = 0;
  let spawnAccum = 0;
  let activeCount = 0;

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
    const speed2 = vx * vx + vz * vz;
    const emitting = speed2 > 64 || (slipRatio > 0.14 && speed2 > 16); // > ~28 km/h or drifting

    if (!emitting && activeCount === 0) {
      points.visible = false;
      return;
    }

    points.visible = true;
    mat.opacity = isNight ? 0.22 : 0.42;

    const speed = Math.sqrt(speed2);
    const fx = -Math.sin(carYaw);
    const fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw);
    const rz = -Math.sin(carYaw);

    if (emitting) {
      const speedFactor = Math.max(0, Math.min(1, (speed - 8.0) / 30.0));
      const emitRate = speedFactor * 48 + (slipRatio > 0.14 ? slipRatio * 55 : 0);
      spawnAccum += emitRate * dt;

      while (spawnAccum >= 1.0) {
        spawnAccum -= 1.0;
        const wi = spawnCursor;
        spawnCursor = (spawnCursor + 1) % WAKE_COUNT;
        const i3 = wi * 3;
        const side = wi % 2 === 0 ? -0.84 : 0.84;

        positions[i3] = carX - fx * 1.52 + rx * side + (rnd() - 0.5) * 0.18;
        positions[i3 + 1] = carY + 0.03 + rnd() * 0.04;
        positions[i3 + 2] = carZ - fz * 1.52 + rz * side + (rnd() - 0.5) * 0.18;

        const kickBack = 1.4 + speed * 0.14 + rnd() * 1.4;
        wakeVel[i3] = vx * 0.28 - fx * kickBack + rx * (rnd() - 0.5) * 1.1;
        wakeVel[i3 + 1] = 0.28 + rnd() * (0.55 + speedFactor * 0.45);
        wakeVel[i3 + 2] = vz * 0.28 - fz * kickBack + rz * (rnd() - 0.5) * 1.1;

        wakeLife[wi] = 0.22 + rnd() * 0.24;
      }
    }

    let alive = 0;
    const drag = 1 - Math.min(0.85, dt * 3.0);
    for (let i = 0; i < WAKE_COUNT; i++) {
      const i3 = i * 3;
      if (wakeLife[i] <= 0) {
        positions[i3 + 1] = -999;
        continue;
      }
      wakeLife[i] -= dt;
      if (wakeLife[i] <= 0) {
        positions[i3 + 1] = -999;
        continue;
      }
      alive++;
      positions[i3] += wakeVel[i3] * dt;
      positions[i3 + 1] += wakeVel[i3 + 1] * dt;
      positions[i3 + 2] += wakeVel[i3 + 2] * dt;
      wakeVel[i3] *= drag;
      wakeVel[i3 + 2] *= drag;
      wakeVel[i3 + 1] -= 3.6 * dt;
      if (positions[i3 + 1] < carY + 0.015) {
        positions[i3 + 1] = carY + 0.015;
        wakeVel[i3 + 1] = 0;
      }
    }
    activeCount = alive;
    posAttr.needsUpdate = true;
  }

  return { points, update };
}
