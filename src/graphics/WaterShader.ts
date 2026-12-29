import * as THREE from 'three';
import type { LightPreset } from '../types';

export interface WaterShaderHandle {
  material: THREE.ShaderMaterial;
  applyPreset: (preset: LightPreset) => void;
  setTunnelCorridors: (
    whcA: THREE.Vector2,
    whcB: THREE.Vector2,
    chtA: THREE.Vector2,
    chtB: THREE.Vector2,
    whcC?: THREE.Vector2,
  ) => void;
  update: (
    simTime: number,
    cameraPos: THREE.Vector3,
    sunDir: THREE.Vector3,
    fogColor: THREE.Color,
    fogDensity: number,
    inTunnel?: boolean,
    rainIntensity?: number,
  ) => void;
}

const WATER_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorldPos;
  varying vec2 vUv;
  varying float vWaveH;

  // Subtle GPU vertex swell for subdivided Victoria Harbour mesh
  float swell(vec2 p, vec2 dir, float freq, float speed, float amp) {
    return sin(dot(p, dir) * freq + uTime * speed) * amp;
  }

  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    float h = 0.0;
    h += swell(wp.xz, normalize(vec2(0.86, 0.51)), 0.035, 1.15, 0.14);
    h += swell(wp.xz, normalize(vec2(-0.52, 0.85)), 0.062, 1.48, 0.09);
    h += swell(wp.xz, normalize(vec2(0.24, -0.97)), 0.115, 1.92, 0.045);
    wp.y += h;
    vWorldPos = wp.xyz;
    vWaveH = h;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyHorizon;
  uniform vec3 uSkyZenith;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uNightFactor;
  uniform float uInTunnel;
  uniform float uRainIntensity;
  uniform vec2 uWhcA;
  uniform vec2 uWhcB;
  uniform vec2 uWhcC;
  uniform vec2 uChtA;
  uniform vec2 uChtB;

  varying vec3 vWorldPos;
  varying vec2 vUv;
  varying float vWaveH;

  float distToSeg2D(vec2 p, vec2 a, vec2 b) {
    vec2 ab = b - a;
    float l2 = dot(ab, ab);
    float t = l2 < 1e-4 ? 0.0 : clamp(dot(p - a, ab) / l2, 0.0, 1.0);
    return length(p - (a + ab * t));
  }

  // Analytical multi-octave rotated wave heightfield for smooth anti-aliased ripples
  float waveOctave(vec2 p, vec2 d, float freq, float speed) {
    return sin(dot(p, d) * freq + uTime * speed);
  }

  vec3 computeWaterNormal(vec2 xz, float dist) {
    // Attenuate high-frequency ripples with distance to prevent shimmering/aliasing
    float nearFade = 1.0 / (1.0 + dist * 0.0022);
    float midFade = 1.0 / (1.0 + dist * 0.00055);

    float eps = 0.25 + dist * 0.0008;
    float h0 =
      waveOctave(xz, vec2(0.86, 0.51), 0.11, 1.35) * 0.36 * midFade +
      waveOctave(xz, vec2(-0.54, 0.84), 0.19, 1.85) * 0.26 * midFade +
      waveOctave(xz, vec2(0.28, -0.96), 0.37, 2.40) * 0.16 * nearFade +
      waveOctave(xz, vec2(-0.92, -0.39), 0.71, 3.05) * 0.09 * nearFade +
      waveOctave(xz, vec2(0.64, -0.77), 1.32, 3.65) * 0.05 * nearFade;

    vec2 px = xz + vec2(eps, 0.0);
    float hx =
      waveOctave(px, vec2(0.86, 0.51), 0.11, 1.35) * 0.36 * midFade +
      waveOctave(px, vec2(-0.54, 0.84), 0.19, 1.85) * 0.26 * midFade +
      waveOctave(px, vec2(0.28, -0.96), 0.37, 2.40) * 0.16 * nearFade +
      waveOctave(px, vec2(-0.92, -0.39), 0.71, 3.05) * 0.09 * nearFade +
      waveOctave(px, vec2(0.64, -0.77), 1.32, 3.65) * 0.05 * nearFade;

    vec2 pz = xz + vec2(0.0, eps);
    float hz =
      waveOctave(pz, vec2(0.86, 0.51), 0.11, 1.35) * 0.36 * midFade +
      waveOctave(pz, vec2(-0.54, 0.84), 0.19, 1.85) * 0.26 * midFade +
      waveOctave(pz, vec2(0.28, -0.96), 0.37, 2.40) * 0.16 * nearFade +
      waveOctave(pz, vec2(-0.92, -0.39), 0.71, 3.05) * 0.09 * nearFade +
      waveOctave(pz, vec2(0.64, -0.77), 1.32, 3.65) * 0.05 * nearFade;

    // Gentle boat wake / harbour chop + raindrop surface disturbance
    float chop = sin(xz.x * 0.022 + uTime * 0.55) * cos(xz.y * 0.019 - uTime * 0.42) * 0.03;
    float rainChop = sin(xz.x * 1.9 + uTime * 9.0) * cos(xz.y * 2.1 - uTime * 8.2) * 0.045 * uRainIntensity * nearFade;
    vec3 n = vec3((h0 - hx) / eps * 0.26 + chop + rainChop, 1.0, (h0 - hz) / eps * 0.26 - chop - rainChop);
    return normalize(n);
  }

  void main() {
    // Subsea tunnel water masking (WHC & CHT bores + descending portal ramps)
    if (uCameraPos.y < 1.8 && uInTunnel > 0.5) {
      discard;
    }
    if (uInTunnel > 0.5 || uCameraPos.y < 3.8) {
      if (
        distToSeg2D(vWorldPos.xz, uWhcA, uWhcB) < 56.0 ||
        distToSeg2D(vWorldPos.xz, uWhcB, uWhcC) < 56.0 ||
        distToSeg2D(vWorldPos.xz, uChtA, uChtB) < 48.0
      ) {
        discard;
      }
    }

    vec3 toCam = uCameraPos - vWorldPos;
    float dist = length(toCam);
    vec3 V = toCam / max(dist, 0.001);
    vec3 N = computeWaterNormal(vWorldPos.xz, dist);
    vec3 L = normalize(uSunDir);
    // Keep night moonlight reflection coming from elevated moon direction
    if (uNightFactor > 0.65) {
      L = normalize(vec3(-0.32, 0.42, -0.85));
    }

    // Schlick Fresnel reflection factor
    float NoV = max(dot(N, V), 0.0);
    float fresnel = 0.06 + 0.94 * pow(1.0 - NoV, 3.6);

    // Reflected sky gradient
    vec3 R = reflect(-V, N);
    float rUp = clamp(R.y, 0.0, 1.0);
    vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, pow(rUp, 0.62));

    // Subtle Victoria Harbour emerald-teal depth + swell crest brightness
    float crest = smoothstep(-0.18, 0.22, vWaveH);
    vec3 waterBase = mix(uDeepColor, uShallowColor, crest * 0.45 + (1.0 - NoV) * 0.28);

    // Vibrant Symphony of Lights Hong Kong skyline neon column shimmer across Victoria Harbour at Night!
    if (uNightFactor > 0.1) {
      float colA = sin(vWorldPos.x * 0.042) * 0.5 + 0.5;
      float colB = sin(vWorldPos.x * 0.095 + 2.1) * 0.5 + 0.5;
      float shimmer = sin(vWorldPos.x * 0.22 + uTime * 2.4 + N.x * 16.0) * 0.5 + 0.5;
      float sparkle = pow(sin(vWorldPos.z * 0.14 - uTime * 1.8 + N.z * 12.0) * 0.5 + 0.5, 2.0);
      vec3 neonSkyline = mix(
        mix(vec3(0.05, 0.34, 0.52), vec3(0.62, 0.36, 0.14), colA),
        vec3(0.54, 0.12, 0.34),
        colB * 0.42
      );
      skyRefl += neonSkyline * (0.45 + 0.55 * shimmer + 0.35 * sparkle) * uNightFactor * (0.34 + 0.36 * fresnel);
    }

    // Combine refracted harbour body with Fresnel sky reflection
    vec3 col = mix(waterBase, skyRefl, clamp(fresnel * 0.88 + 0.08, 0.0, 0.95));

    // Crisp Sun / moon specular glitter trail
    vec3 H = normalize(L + V);
    float NoH = max(dot(N, H), 0.0);
    float broadGlint = pow(NoH, 38.0) * 0.28;
    float tightGlint = pow(NoH, 420.0) * (uNightFactor > 0.65 ? 1.8 : 3.0);
    float sunVis = smoothstep(-0.08, 0.16, L.y);
    col += uSunColor * (broadGlint + tightGlint) * sunVis * (1.0 - uRainIntensity * 0.55);

    // Subtle horizon exponential fog blend (matches scene.fog exactly)
    float fogFactor = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
    col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createWaterShaderMaterial(): WaterShaderHandle {
  const uniforms = {
    uTime: { value: 0 },
    uCameraPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0.45, 0.62, -0.64).normalize() },
    uSunColor: { value: new THREE.Color(0xfff4dc) },
    uSkyHorizon: { value: new THREE.Color(0xd2e7f8) },
    uSkyZenith: { value: new THREE.Color(0x1f62b8) },
    uDeepColor: { value: new THREE.Color(0x062f3f) },
    uShallowColor: { value: new THREE.Color(0x0c5966) },
    uFogColor: { value: new THREE.Color(0xc9def2) },
    uFogDensity: { value: 0.00022 },
    uNightFactor: { value: 0.0 },
    uInTunnel: { value: 0.0 },
    uRainIntensity: { value: 0.0 },
    uWhcA: { value: new THREE.Vector2(-858, 1530) },
    uWhcB: { value: new THREE.Vector2(-1939, 2785) },
    uWhcC: { value: new THREE.Vector2(-2233, 2839) },
    uChtA: { value: new THREE.Vector2(1601, 1656) },
    uChtB: { value: new THREE.Vector2(1852, 3453) },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: WATER_FRAGMENT_SHADER,
    uniforms,
    side: THREE.FrontSide,
    depthWrite: true,
    toneMapped: true,
  });

  function applyPreset(preset: LightPreset): void {
    if (preset === 'day') {
      uniforms.uSunColor.value.setHex(0xfff6e0);
      uniforms.uSkyHorizon.value.setHex(0xd4e8f8);
      uniforms.uSkyZenith.value.setHex(0x1d5db0);
      uniforms.uDeepColor.value.setHex(0x053345);
      uniforms.uShallowColor.value.setHex(0x0c636e);
      uniforms.uNightFactor.value = 0.0;
    } else if (preset === 'sunset') {
      uniforms.uSunColor.value.setHex(0xffbe68);
      uniforms.uSkyHorizon.value.setHex(0xffa04a);
      uniforms.uSkyZenith.value.setHex(0x2662a8);
      uniforms.uDeepColor.value.setHex(0x092438);
      uniforms.uShallowColor.value.setHex(0x1f5266);
      uniforms.uNightFactor.value = 0.15;
    } else {
      uniforms.uSunColor.value.setHex(0x9abbf0);
      uniforms.uSkyHorizon.value.setHex(0x1b2d4d);
      uniforms.uSkyZenith.value.setHex(0x060b18);
      uniforms.uDeepColor.value.setHex(0x03111c);
      uniforms.uShallowColor.value.setHex(0x082838);
      uniforms.uNightFactor.value = 1.0;
    }
  }

  function setTunnelCorridors(
    whcA: THREE.Vector2,
    whcB: THREE.Vector2,
    chtA: THREE.Vector2,
    chtB: THREE.Vector2,
    whcC?: THREE.Vector2,
  ): void {
    uniforms.uWhcA.value.copy(whcA);
    uniforms.uWhcB.value.copy(whcB);
    if (whcC) uniforms.uWhcC.value.copy(whcC);
    uniforms.uChtA.value.copy(chtA);
    uniforms.uChtB.value.copy(chtB);
  }

  function update(
    simTime: number,
    cameraPos: THREE.Vector3,
    sunDir: THREE.Vector3,
    fogColor: THREE.Color,
    fogDensity: number,
    inTunnel = false,
    rainIntensity = 0.0,
  ): void {
    uniforms.uTime.value = simTime;
    uniforms.uCameraPos.value.copy(cameraPos);
    uniforms.uSunDir.value.copy(sunDir);
    uniforms.uFogColor.value.copy(fogColor);
    uniforms.uFogDensity.value = fogDensity;
    uniforms.uInTunnel.value = inTunnel ? 1.0 : 0.0;
    uniforms.uRainIntensity.value = rainIntensity;
  }

  applyPreset('day');
  return { material, applyPreset, setTunnelCorridors, update };
}
