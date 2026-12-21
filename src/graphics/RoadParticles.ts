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
 * Soft billowing radial puff sprite for drift smoke & high-speed rear-tire wake.
 */
function createSmokePuffTexture(): THREE.CanvasTexture {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 2, S * 0.5, S * 0.5, S * 0.49);
  g.addColorStop(0.0, 'rgba(248, 246, 242, 0.72)');
  g.addColorStop(0.35, 'rgba(225, 222, 218, 0.48)');
  g.addColorStop(0.70, 'rgba(180, 178, 174, 0.16)');
  g.addColorStop(1.0, 'rgba(140, 140, 140, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Single-draw-call drift tire smoke & highway wake (96 soft puffs, 0.22–0.44m).
 * Triggers on slipRatio > 0.16 at ANY speed (including standing burnouts!) and
 * adopts a subtle warm headlight tint at night (B100).
 */
export function createRoadParticleSystem(): RoadParticleSystem {
  const WAKE_COUNT = 96;

  const positions = new Float32Array(WAKE_COUNT * 3);
  const wakeVel = new Float32Array(WAKE_COUNT * 3);
  const wakeLife = new Float32Array(WAKE_COUNT);
  const wakeMaxLife = new Float32Array(WAKE_COUNT);

  let seed = 90210;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < WAKE_COUNT; i++) {
    positions[i * 3 + 1] = -999;
    wakeLife[i] = 0;
    wakeMaxLife[i] = 0.5;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);

  const dayColor = new THREE.Color(0xd8d6d0);
  const nightColor = new THREE.Color(0x9b8d7a);

  const mat = new THREE.PointsMaterial({
    map: createSmokePuffTexture(),
    color: dayColor.clone(),
    size: 0.34, // 0.22–0.44m visual envelope with soft radial edge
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
    const isDrifting = slipRatio > 0.36; // Only emit on strong drift/burnout; dial back mild TCS cornering puffs
    const emitting = isDrifting;

    if (!emitting && activeCount === 0) {
      points.visible = false;
      return;
    }

    points.visible = true;
    mat.color.copy(isNight ? nightColor : dayColor);

    // Grow puff size slightly during strong drift
    const targetSize = 0.26 + Math.min(0.16, (slipRatio - 0.30) * 0.22);
    mat.size += (targetSize - mat.size) * Math.min(1, dt * 6);
    mat.opacity = isNight ? 0.20 : 0.28;

    const speed = Math.sqrt(speed2);
    const fx = -Math.sin(carYaw);
    const fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw);
    const rz = -Math.sin(carYaw);

    if (emitting) {
      const emitRate = 16 + Math.min(1.0, slipRatio) * 42;
      spawnAccum += emitRate * dt;

      while (spawnAccum >= 1.0) {
        spawnAccum -= 1.0;
        const wi = spawnCursor;
        spawnCursor = (spawnCursor + 1) % WAKE_COUNT;
        const i3 = wi * 3;
        const side = wi % 2 === 0 ? -0.82 : 0.82;

        // Rear tires in world space
        positions[i3] = carX - fx * 1.38 + rx * side + (rnd() - 0.5) * 0.22;
        positions[i3 + 1] = carY + 0.08 + rnd() * 0.08;
        positions[i3 + 2] = carZ - fz * 1.38 + rz * side + (rnd() - 0.5) * 0.22;

        const kickBack = (isDrifting ? 0.9 : 1.5) + speed * 0.10 + rnd() * 1.1;
        wakeVel[i3] = vx * 0.22 - fx * kickBack + rx * (rnd() - 0.5) * (isDrifting ? 1.8 : 0.9);
        wakeVel[i3 + 1] = (isDrifting ? 0.65 : 0.32) + rnd() * 0.55;
        wakeVel[i3 + 2] = vz * 0.22 - fz * kickBack + rz * (rnd() - 0.5) * (isDrifting ? 1.8 : 0.9);

        const ml = (isDrifting ? 0.42 : 0.26) + rnd() * 0.34;
        wakeLife[wi] = ml;
        wakeMaxLife[wi] = ml;
      }
    }

    let alive = 0;
    const drag = 1 - Math.min(0.85, dt * 2.4);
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
      // Gentle buoyancy for warm drift smoke
      wakeVel[i3 + 1] = Math.max(-0.25, wakeVel[i3 + 1] - 0.85 * dt);
      if (positions[i3 + 1] < carY + 0.04) {
        positions[i3 + 1] = carY + 0.04;
        wakeVel[i3 + 1] = Math.max(0, wakeVel[i3 + 1]);
      }
    }
    activeCount = alive;
    posAttr.needsUpdate = true;
  }

  return { points, update };
}
