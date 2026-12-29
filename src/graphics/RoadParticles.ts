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
    wetness?: number,
  ) => void;
}

function createSmokePuffTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 4, S * 0.5, S * 0.5, S * 0.49);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 0.85)');
  g.addColorStop(0.32, 'rgba(235, 236, 240, 0.54)');
  g.addColorStop(0.68, 'rgba(190, 195, 205, 0.18)');
  g.addColorStop(1.0, 'rgba(150, 160, 175, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Single-draw-call custom-GLSL Tire Smoke & Wet-Road Rain Spray system (160 pooled particles).
 * Each particle smoothly expands and fades over its lifetime via per-vertex attributes (aLife, aSize).
 * Automatically shifts from thick tire drift smoke to misty rooster-tail road spray when driving fast in HK Rain!
 */
export function createRoadParticleSystem(): RoadParticleSystem {
  const COUNT = 160;

  const positions = new Float32Array(COUNT * 3);
  const velocities = new Float32Array(COUNT * 3);
  const life = new Float32Array(COUNT);
  const maxLife = new Float32Array(COUNT);
  const lifeNorm = new Float32Array(COUNT);
  const sizes = new Float32Array(COUNT);
  const tintMix = new Float32Array(COUNT); // 0 = tire smoke, 1 = wet road spray

  let seed = 90210;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < COUNT; i++) {
    positions[i * 3 + 1] = -999;
    life[i] = 0;
    maxLife[i] = 0.6;
    lifeNorm[i] = 0;
    sizes[i] = 0.3;
    tintMix[i] = 0;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const lifeAttr = new THREE.BufferAttribute(lifeNorm, 1);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const mixAttr = new THREE.BufferAttribute(tintMix, 1);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  lifeAttr.setUsage(THREE.DynamicDrawUsage);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);
  mixAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('aLife', lifeAttr);
  geo.setAttribute('aSize', sizeAttr);
  geo.setAttribute('aMix', mixAttr);

  const puffTex = createSmokePuffTexture();
  const uniforms = {
    uMap: { value: puffTex },
    uSmokeColor: { value: new THREE.Color(0xdad8d2) },
    uSprayColor: { value: new THREE.Color(0xc2d4e6) },
    uOpacity: { value: 0.42 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      attribute float aMix;
      varying float vAlpha;
      varying float vMix;
      void main() {
        vMix = aMix;
        // Fade in quickly, dissolve smoothly over lifetime
        float fadeIn = smoothstep(0.0, 0.14, aLife);
        float fadeOut = smoothstep(1.0, 0.18, aLife);
        vAlpha = fadeIn * fadeOut;

        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float grow = aSize * (0.65 + aLife * 1.45);
        gl_PointSize = clamp(grow * (310.0 / max(1.0, -mv.z)), 2.0, 128.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uSmokeColor;
      uniform vec3 uSprayColor;
      uniform float uOpacity;
      varying float vAlpha;
      varying float vMix;
      void main() {
        if (vAlpha < 0.005) discard;
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float a = tex.a * vAlpha * uOpacity * mix(1.0, 0.62, vMix);
        if (a < 0.005) discard;
        vec3 col = mix(uSmokeColor, uSprayColor, vMix);
        gl_FragColor = vec4(col * tex.rgb, a);
      }
    `,
    transparent: true,
    depthWrite: false,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.visible = false;

  const daySmoke = new THREE.Color(0xdad8d2);
  const nightSmoke = new THREE.Color(0x9a8d7d);
  const daySpray = new THREE.Color(0xc8daea);
  const nightSpray = new THREE.Color(0x788da4);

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
    wetness = 0.06,
  ): void {
    const speed2 = vx * vx + vz * vz;
    const speed = Math.sqrt(speed2);
    const isDrifting = slipRatio > 0.30;
    const isWetSpray = wetness > 0.42 && speed > 9.5;
    const emitting = isDrifting || isWetSpray;

    if (!emitting && activeCount === 0) {
      points.visible = false;
      return;
    }

    points.visible = true;
    uniforms.uSmokeColor.value.copy(isNight ? nightSmoke : daySmoke);
    uniforms.uSprayColor.value.copy(isNight ? nightSpray : daySpray);
    uniforms.uOpacity.value = isNight ? 0.28 : 0.40;

    const fx = -Math.sin(carYaw);
    const fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw);
    const rz = -Math.sin(carYaw);

    if (emitting) {
      const rate = isDrifting
        ? 26 + Math.min(1.0, slipRatio) * 58
        : 18 + Math.min(1.0, (speed - 9.5) / 35) * 42;
      spawnAccum += rate * dt;

      while (spawnAccum >= 1.0) {
        spawnAccum -= 1.0;
        const wi = spawnCursor;
        spawnCursor = (spawnCursor + 1) % COUNT;
        const i3 = wi * 3;
        const side = wi % 2 === 0 ? -0.82 : 0.82;
        const sprayMode = !isDrifting && isWetSpray;

        positions[i3] = carX - fx * 1.42 + rx * side + (rnd() - 0.5) * 0.24;
        positions[i3 + 1] = carY + 0.10 + rnd() * 0.10;
        positions[i3 + 2] = carZ - fz * 1.42 + rz * side + (rnd() - 0.5) * 0.24;

        const kickBack = (sprayMode ? 2.2 : 1.0) + speed * (sprayMode ? 0.16 : 0.08) + rnd() * 1.2;
        velocities[i3] = vx * 0.25 - fx * kickBack + rx * (rnd() - 0.5) * (isDrifting ? 2.1 : 1.1);
        velocities[i3 + 1] = (isDrifting ? 0.85 : 0.55) + rnd() * 0.65;
        velocities[i3 + 2] = vz * 0.25 - fz * kickBack + rz * (rnd() - 0.5) * (isDrifting ? 2.1 : 1.1);

        const ml = (isDrifting ? 0.58 : 0.36) + rnd() * 0.34;
        life[wi] = ml;
        maxLife[wi] = ml;
        lifeNorm[wi] = 0.01;
        sizes[wi] = isDrifting ? 0.38 + rnd() * 0.22 : 0.32 + rnd() * 0.18;
        tintMix[wi] = sprayMode ? 1.0 : 0.0;
      }
    }

    let alive = 0;
    const drag = 1 - Math.min(0.85, dt * 2.2);
    for (let i = 0; i < COUNT; i++) {
      const i3 = i * 3;
      if (life[i] <= 0) {
        positions[i3 + 1] = -999;
        lifeNorm[i] = 0;
        continue;
      }
      life[i] -= dt;
      if (life[i] <= 0) {
        positions[i3 + 1] = -999;
        lifeNorm[i] = 0;
        continue;
      }
      alive++;
      lifeNorm[i] = 1.0 - life[i] / maxLife[i];
      positions[i3] += velocities[i3] * dt;
      positions[i3 + 1] += velocities[i3 + 1] * dt;
      positions[i3 + 2] += velocities[i3 + 2] * dt;
      velocities[i3] *= drag;
      velocities[i3 + 2] *= drag;
      velocities[i3 + 1] = Math.max(-0.3, velocities[i3 + 1] - (tintMix[i] > 0.5 ? 1.4 : 0.65) * dt);
      if (positions[i3 + 1] < carY + 0.05) {
        positions[i3 + 1] = carY + 0.05;
        velocities[i3 + 1] = Math.max(0, velocities[i3 + 1]);
      }
    }
    activeCount = alive;
    posAttr.needsUpdate = true;
    lifeAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    mixAttr.needsUpdate = true;
  }

  return { points, update };
}
