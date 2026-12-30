import * as THREE from 'three';

export interface RoadParticleSystem {
  points: THREE.Points;
  emitSparks: (x: number, y: number, z: number, vx: number, vz: number, count?: number) => void;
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
    isUrban?: boolean,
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
  g.addColorStop(0.0, 'rgba(255, 255, 255, 0.88)');
  g.addColorStop(0.32, 'rgba(235, 236, 240, 0.56)');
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
 * Single-draw-call GPU Particle Physics + Gravity System (220 pooled particles):
 *  - Type 0: Billowing Tire Drift Smoke (warm thermal buoyancy + lateral turbulence curl)
 *  - Type 1: Wet-Road Rain Spray (ballistic arc under g = -9.81 m/s² + aerodynamic drag)
 *  - Type 2: HDR Emissive Sparks (backfire / curb scrape / hard brake sparks with g = -9.81 m/s² & elastic asphalt bounce!)
 *  - Type 3: Subtropical HK Wake Leaves / Debris (swirling aerodynamic flutter + gentle gravity)
 */
export function createRoadParticleSystem(): RoadParticleSystem {
  const COUNT = 220;
  const GRAVITY = -9.81;

  const positions = new Float32Array(COUNT * 3);
  const velocities = new Float32Array(COUNT * 3);
  const life = new Float32Array(COUNT);
  const maxLife = new Float32Array(COUNT);
  const lifeNorm = new Float32Array(COUNT);
  const sizes = new Float32Array(COUNT);
  const pType = new Float32Array(COUNT); // 0=smoke, 1=spray, 2=sparks, 3=leaves
  const phase = new Float32Array(COUNT);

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
    pType[i] = 0;
    phase[i] = rnd() * 6.2831;
  }

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  const lifeAttr = new THREE.BufferAttribute(lifeNorm, 1);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const typeAttr = new THREE.BufferAttribute(pType, 1);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  lifeAttr.setUsage(THREE.DynamicDrawUsage);
  sizeAttr.setUsage(THREE.DynamicDrawUsage);
  typeAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('position', posAttr);
  geo.setAttribute('aLife', lifeAttr);
  geo.setAttribute('aSize', sizeAttr);
  geo.setAttribute('aType', typeAttr);

  const puffTex = createSmokePuffTexture();
  const uniforms = {
    uMap: { value: puffTex },
    uSmokeColor: { value: new THREE.Color(0xdad8d2) },
    uSprayColor: { value: new THREE.Color(0xc2d4e6) },
    uLeafColor: { value: new THREE.Color(0x4b7034) },
    uOpacity: { value: 0.42 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      attribute float aType;
      varying float vAlpha;
      varying float vType;
      varying float vLife;
      void main() {
        vType = aType;
        vLife = aLife;
        float fadeIn = smoothstep(0.0, aType > 1.5 && aType < 2.5 ? 0.04 : 0.14, aLife);
        float fadeOut = smoothstep(1.0, aType > 1.5 && aType < 2.5 ? 0.28 : 0.18, aLife);
        vAlpha = fadeIn * fadeOut;

        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        // Sparks stay crisp & shrink as they cool; smoke & spray expand over lifetime
        float grow = aType > 1.5 && aType < 2.5
          ? aSize * (1.15 - aLife * 0.65)
          : aType > 2.5
            ? aSize * 0.92
            : aSize * (0.65 + aLife * 1.48);
        gl_PointSize = clamp(grow * (310.0 / max(1.0, -mv.z)), 2.0, 128.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uSmokeColor;
      uniform vec3 uSprayColor;
      uniform vec3 uLeafColor;
      uniform float uOpacity;
      varying float vAlpha;
      varying float vType;
      varying float vLife;
      void main() {
        if (vAlpha < 0.005) discard;
        vec2 pc = gl_PointCoord - 0.5;

        if (vType > 1.5 && vType < 2.5) {
          // Type 2: Incandescent HDR Emissive Sparks (white-hot core -> molten orange tail, triggers UnrealBloom!)
          float r = length(pc) * 2.0;
          if (r > 1.0) discard;
          float core = exp(-r * r * 5.2);
          vec3 sparkCol = mix(vec3(3.4, 2.35, 1.15), vec3(2.4, 0.72, 0.14), clamp(vLife * 1.25 + r * 0.4, 0.0, 1.0));
          gl_FragColor = vec4(sparkCol, core * vAlpha);
          return;
        }

        if (vType > 2.5) {
          // Type 3: Subtropical HK Leaf / Urban Debris silhouette card
          float ang = vLife * 7.5;
          float ca = cos(ang), sa = sin(ang);
          vec2 rp = vec2(pc.x * ca - pc.y * sa, pc.x * sa + pc.y * ca);
          float leafShape = length(vec2(rp.x * 2.2, rp.y * 4.2));
          if (leafShape > 0.85) discard;
          float vein = 0.84 + 0.16 * smoothstep(0.18, 0.0, abs(rp.y));
          gl_FragColor = vec4(uLeafColor * vein, vAlpha * 0.92);
          return;
        }

        // Type 0 (Tire Smoke) & Type 1 (Wet-Road Spray)
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float isSpray = smoothstep(0.25, 0.75, vType);
        float a = tex.a * vAlpha * uOpacity * mix(1.0, 0.64, isSpray);
        if (a < 0.005) discard;
        vec3 col = mix(uSmokeColor, uSprayColor, isSpray);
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
  const dayLeaf = new THREE.Color(0x4d7335);
  const nightLeaf = new THREE.Color(0x283a22);

  let spawnCursor = 0;
  let spawnAccum = 0;
  let leafAccum = 0;
  let activeCount = 0;
  let simClock = 0;

  function allocSlot(): number {
    const idx = spawnCursor;
    spawnCursor = (spawnCursor + 1) % COUNT;
    return idx;
  }

  function emitSparks(x: number, y: number, z: number, vx: number, vz: number, count = 16): void {
    const n = Math.min(48, Math.max(1, Math.floor(count)));
    for (let k = 0; k < n; k++) {
      const wi = allocSlot();
      const i3 = wi * 3;
      positions[i3] = x + (rnd() - 0.5) * 0.45;
      positions[i3 + 1] = y + 0.08 + rnd() * 0.16;
      positions[i3 + 2] = z + (rnd() - 0.5) * 0.45;

      const spreadAng = rnd() * Math.PI * 2;
      const spreadSpd = 1.8 + rnd() * 4.6;
      velocities[i3] = vx * 0.35 + Math.cos(spreadAng) * spreadSpd;
      velocities[i3 + 1] = 1.9 + rnd() * 4.4;
      velocities[i3 + 2] = vz * 0.35 + Math.sin(spreadAng) * spreadSpd;

      const ml = 0.28 + rnd() * 0.42;
      life[wi] = ml;
      maxLife[wi] = ml;
      lifeNorm[wi] = 0.01;
      sizes[wi] = 0.14 + rnd() * 0.11;
      pType[wi] = 2.0;
    }
    activeCount = Math.max(activeCount, n);
    points.visible = true;
  }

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
    isUrban = true,
  ): void {
    simClock += dt;
    const speed2 = vx * vx + vz * vz;
    const speed = Math.sqrt(speed2);
    const isDrifting = slipRatio > 0.30;
    const isWetSpray = wetness > 0.42 && speed > 9.5;
    const isWakeLeaves = isUrban && wetness < 0.35 && speed > 14.0;
    const emitting = isDrifting || isWetSpray || isWakeLeaves;

    if (!emitting && activeCount === 0) {
      points.visible = false;
      return;
    }

    points.visible = true;
    uniforms.uSmokeColor.value.copy(isNight ? nightSmoke : daySmoke);
    uniforms.uSprayColor.value.copy(isNight ? nightSpray : daySpray);
    uniforms.uLeafColor.value.copy(isNight ? nightLeaf : dayLeaf);
    uniforms.uOpacity.value = isNight ? 0.28 : 0.40;

    const fx = -Math.sin(carYaw);
    const fz = -Math.cos(carYaw);
    const rx = Math.cos(carYaw);
    const rz = -Math.sin(carYaw);

    if (isDrifting || isWetSpray) {
      const rate = isDrifting
        ? 28 + Math.min(1.0, slipRatio) * 60
        : 20 + Math.min(1.0, (speed - 9.5) / 35) * 44;
      spawnAccum += rate * dt;

      while (spawnAccum >= 1.0) {
        spawnAccum -= 1.0;
        const wi = allocSlot();
        const i3 = wi * 3;
        const side = wi % 2 === 0 ? -0.82 : 0.82;
        const sprayMode = !isDrifting && isWetSpray;

        positions[i3] = carX - fx * 1.42 + rx * side + (rnd() - 0.5) * 0.24;
        positions[i3 + 1] = carY + 0.10 + rnd() * 0.10;
        positions[i3 + 2] = carZ - fz * 1.42 + rz * side + (rnd() - 0.5) * 0.24;

        const kickBack = (sprayMode ? 2.6 : 1.0) + speed * (sprayMode ? 0.20 : 0.08) + rnd() * 1.2;
        velocities[i3] = vx * 0.24 - fx * kickBack + rx * (rnd() - 0.5) * (isDrifting ? 2.2 : 1.3);
        velocities[i3 + 1] = sprayMode
          ? 2.2 + Math.min(2.8, speed * 0.08) + rnd() * 1.2
          : 0.92 + rnd() * 0.65;
        velocities[i3 + 2] = vz * 0.24 - fz * kickBack + rz * (rnd() - 0.5) * (isDrifting ? 2.2 : 1.3);

        const ml = (isDrifting ? 0.60 : 0.44) + rnd() * 0.34;
        life[wi] = ml;
        maxLife[wi] = ml;
        lifeNorm[wi] = 0.01;
        sizes[wi] = isDrifting ? 0.40 + rnd() * 0.22 : 0.32 + rnd() * 0.18;
        pType[wi] = sprayMode ? 1.0 : 0.0;
      }
    }

    // Wake leaves swirling behind fast urban driving (low emission rate so they feel natural)
    if (isWakeLeaves) {
      leafAccum += Math.min(7.5, (speed - 12) * 0.22) * dt;
      while (leafAccum >= 1.0) {
        leafAccum -= 1.0;
        const wi = allocSlot();
        const i3 = wi * 3;
        const side = (rnd() > 0.5 ? 1 : -1) * (1.1 + rnd() * 1.6);
        positions[i3] = carX - fx * 1.9 + rx * side;
        positions[i3 + 1] = carY + 0.06 + rnd() * 0.14;
        positions[i3 + 2] = carZ - fz * 1.9 + rz * side;

        velocities[i3] = vx * 0.16 - fx * (1.4 + rnd() * 1.6) + rx * (side > 0 ? -1.4 : 1.4);
        velocities[i3 + 1] = 1.6 + rnd() * 1.8;
        velocities[i3 + 2] = vz * 0.16 - fz * (1.4 + rnd() * 1.6) + rz * (side > 0 ? -1.4 : 1.4);

        const ml = 0.85 + rnd() * 0.65;
        life[wi] = ml;
        maxLife[wi] = ml;
        lifeNorm[wi] = 0.01;
        sizes[wi] = 0.15 + rnd() * 0.08;
        pType[wi] = 3.0;
      }
    }

    let alive = 0;
    const smokeDrag = 1 - Math.min(0.85, dt * 2.1);
    const sparkDrag = 1 - Math.min(0.50, dt * 0.75);
    const leafDrag = 1 - Math.min(0.80, dt * 1.65);
    const groundY = carY + 0.04;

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
      const t = pType[i];

      if (t > 1.5 && t < 2.5) {
        // Sparks: true -9.81 m/s² gravity + elastic asphalt collision bounce!
        velocities[i3 + 1] += GRAVITY * dt;
        velocities[i3] *= sparkDrag;
        velocities[i3 + 2] *= sparkDrag;
        positions[i3] += velocities[i3] * dt;
        positions[i3 + 1] += velocities[i3 + 1] * dt;
        positions[i3 + 2] += velocities[i3 + 2] * dt;
        if (positions[i3 + 1] < groundY) {
          positions[i3 + 1] = groundY;
          velocities[i3 + 1] = Math.abs(velocities[i3 + 1]) * 0.48;
          velocities[i3] *= 0.82;
          velocities[i3 + 2] *= 0.82;
        }
      } else if (t > 2.5) {
        // Wake leaves: gentle gravity + sinusoidal aerodynamic vortex flutter
        const swirl = Math.sin(simClock * 6.5 + phase[i]);
        velocities[i3] = velocities[i3] * leafDrag + swirl * 1.8 * dt;
        velocities[i3 + 2] = velocities[i3 + 2] * leafDrag + Math.cos(simClock * 5.2 + phase[i]) * 1.8 * dt;
        velocities[i3 + 1] = Math.max(-1.6, velocities[i3 + 1] - 2.6 * dt);
        positions[i3] += velocities[i3] * dt;
        positions[i3 + 1] += velocities[i3 + 1] * dt;
        positions[i3 + 2] += velocities[i3 + 2] * dt;
        if (positions[i3 + 1] < groundY) {
          positions[i3 + 1] = groundY;
          velocities[i3 + 1] = 0.0;
          velocities[i3] *= 0.72;
          velocities[i3 + 2] *= 0.72;
        }
      } else if (t > 0.5) {
        // Wet spray: ballistic gravity (-9.81 m/s²) with air resistance
        velocities[i3 + 1] += GRAVITY * 0.78 * dt;
        velocities[i3] *= smokeDrag;
        velocities[i3 + 2] *= smokeDrag;
        positions[i3] += velocities[i3] * dt;
        positions[i3 + 1] += velocities[i3 + 1] * dt;
        positions[i3 + 2] += velocities[i3 + 2] * dt;
        if (positions[i3 + 1] < groundY) {
          positions[i3 + 1] = groundY;
          velocities[i3 + 1] = Math.abs(velocities[i3 + 1]) * 0.18;
        }
      } else {
        // Tire drift smoke: warm buoyant rise + curl dispersion
        positions[i3] += velocities[i3] * dt;
        positions[i3 + 1] += velocities[i3 + 1] * dt;
        positions[i3 + 2] += velocities[i3 + 2] * dt;
        velocities[i3] *= smokeDrag;
        velocities[i3 + 2] *= smokeDrag;
        velocities[i3 + 1] = Math.max(-0.25, velocities[i3 + 1] - 0.55 * dt);
        if (positions[i3 + 1] < groundY) {
          positions[i3 + 1] = groundY;
          velocities[i3 + 1] = Math.max(0, velocities[i3 + 1]);
        }
      }
    }

    activeCount = alive;
    posAttr.needsUpdate = true;
    lifeAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
    typeAttr.needsUpdate = true;
  }

  return { points, emitSparks, update };
}
