import * as THREE from 'three';
import type { WeatherMode } from './PostProcessing';

export interface WeatherSystemHandle {
  group: THREE.Group;
  setWeather: (mode: WeatherMode) => void;
  getWeather: () => WeatherMode;
  getWetness: () => number;
  getRainIntensity: () => number;
  update: (
    dt: number,
    simTime: number,
    camPos: THREE.Vector3,
    carVelX: number,
    carVelZ: number,
    isNight: boolean,
    inTunnel: boolean,
  ) => void;
}

/**
 * Single-draw-call GPU 3D Slanted Rain Streak system wrapped seamlessly in a 54m × 30m × 54m
 * camera-centered volume — responds dynamically to car velocity (streaks slant into windshield!)
 * and illuminates warmly under night streetlamps/headlights.
 */
export function createWeatherSystem(): WeatherSystemHandle {
  const group = new THREE.Group();
  group.name = 'HK_Weather_System';

  const DROP_COUNT = 1800;
  const BOX_XZ = 52.0;
  const BOX_Y = 28.0;

  // Each raindrop is a 2-vertex line segment (top & tail), updated purely on the GPU!
  const positions = new Float32Array(DROP_COUNT * 2 * 3);
  const seeds = new Float32Array(DROP_COUNT * 2 * 3); // [phase, speedMult, isTail(0|1)]

  let rng = 48271;
  const rnd = () => {
    rng = (rng * 16807) % 2147483647;
    return (rng - 1) / 2147483646;
  };

  for (let i = 0; i < DROP_COUNT; i++) {
    const x = (rnd() - 0.5) * BOX_XZ;
    const y = rnd() * BOX_Y;
    const z = (rnd() - 0.5) * BOX_XZ;
    const phase = rnd() * 20.0;
    const spd = 0.8 + rnd() * 0.45;

    const i0 = i * 6;
    positions[i0] = x;
    positions[i0 + 1] = y;
    positions[i0 + 2] = z;
    positions[i0 + 3] = x;
    positions[i0 + 4] = y;
    positions[i0 + 5] = z;

    seeds[i0] = phase;
    seeds[i0 + 1] = spd;
    seeds[i0 + 2] = 0.0; // head
    seeds[i0 + 3] = phase;
    seeds[i0 + 4] = spd;
    seeds[i0 + 5] = 1.0; // tail
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));

  const uniforms = {
    uTime: { value: 0 },
    uCenter: { value: new THREE.Vector3() },
    uWindVel: { value: new THREE.Vector3(1.2, -24.0, 0.8) },
    uOpacity: { value: 0.0 },
    uColor: { value: new THREE.Color(0xc8dcf0) },
    uBoxXZ: { value: BOX_XZ },
    uBoxY: { value: BOX_Y },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform vec3 uCenter;
      uniform vec3 uWindVel;
      uniform float uBoxXZ;
      uniform float uBoxY;
      varying float vAlpha;

      void main() {
        float phase = aSeed.x;
        float spd = aSeed.y;
        float isTail = aSeed.z;

        // Infinite tiled fall volume anchored around camera
        vec3 base = position;
        vec3 drift = vec3(uWindVel.x * 0.14, uWindVel.y * spd, uWindVel.z * 0.14) * (uTime + phase);
        vec3 rel = base + drift - uCenter;
        rel.x = mod(rel.x + uBoxXZ * 0.5, uBoxXZ) - uBoxXZ * 0.5;
        rel.y = mod(rel.y + uBoxY * 0.35, uBoxY) - uBoxY * 0.35;
        rel.z = mod(rel.z + uBoxXZ * 0.5, uBoxXZ) - uBoxXZ * 0.5;

        vec3 wp = uCenter + rel;
        // Stretch raindrop along relative velocity vector (tail trails behind fall + car motion)
        vec3 streakVec = normalize(uWindVel) * (0.48 + 0.18 * spd);
        wp -= streakVec * isTail;

        float dist = length(rel.xz);
        float nearFade = smoothstep(1.2, 3.8, dist);
        float farFade = 1.0 - smoothstep(uBoxXZ * 0.32, uBoxXZ * 0.49, dist);
        vAlpha = nearFade * farFade * mix(0.85, 0.18, isTail);

        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform vec3 uColor;
      varying float vAlpha;

      void main() {
        float a = vAlpha * uOpacity;
        if (a < 0.005) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const rainLines = new THREE.LineSegments(geo, mat);
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  group.add(rainLines);

  let mode: WeatherMode = 'clear';
  let wetness = 0.06;
  let rainIntensity = 0.0;

  function setWeather(next: WeatherMode): void {
    mode = next;
  }

  function update(
    dt: number,
    simTime: number,
    camPos: THREE.Vector3,
    carVelX: number,
    carVelZ: number,
    isNight: boolean,
    inTunnel: boolean,
  ): void {
    const targetRain = mode === 'rain' && !inTunnel ? 1.0 : 0.0;
    const targetWet = mode === 'rain' ? 0.94 : mode === 'overcast' ? 0.38 : 0.06;
    rainIntensity += (targetRain - rainIntensity) * Math.min(1, dt * 3.5);
    wetness += (targetWet - wetness) * Math.min(1, dt * 1.4);

    if (rainIntensity < 0.01) {
      rainLines.visible = false;
      return;
    }

    rainLines.visible = true;
    uniforms.uTime.value = simTime;
    uniforms.uCenter.value.copy(camPos);
    // Relative rain velocity shifts with car motion so high-speed driving slants streaks realistically
    uniforms.uWindVel.value.set(1.4 - carVelX * 0.32, -23.5, 0.9 - carVelZ * 0.32);
    uniforms.uOpacity.value = rainIntensity * (isNight ? 0.42 : 0.34);
    uniforms.uColor.value.setHex(isNight ? 0xdde8f8 : 0xd0e0ee);
  }

  return {
    group,
    setWeather,
    getWeather: () => mode,
    getWetness: () => wetness,
    getRainIntensity: () => rainIntensity,
    update,
  };
}
