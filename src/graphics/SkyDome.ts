import * as THREE from 'three';
import type { LightPreset } from '../types';

export interface CloudSkySystem {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  sunDirection: THREE.Vector3;
  updateTime: (simTime: number) => void;
  applyPreset: (preset: LightPreset) => void;
  bakeEnvironment: (pmremGenerator: THREE.PMREMGenerator) => THREE.WebGLRenderTarget;
}

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

/**
 * Photorealistic Expansive Atmospheric Sky + Multi-Layer Natural Cumulus & Cirrus Clouds.
 * Features Rayleigh/Mie horizon depth, radiant solar aureole, sunlit cloud tops,
 * cool atmospheric cloud undersides, and silver-lining forward scattering near the sun.
 */
const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uMidSkyColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunColor;
  uniform vec3 uCloudLitColor;
  uniform vec3 uCloudShadeColor;
  uniform float uCloudCoverage;
  uniform float uTime;
  uniform float uSunDiscIntensity;
  uniform float uNightFactor;

  varying vec3 vWorldDir;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float val = 0.0;
    float amp = 0.52;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      val += amp * noise(p);
      p = rot * p * 2.04 + vec2(17.1, 31.7);
      amp *= 0.5;
    }
    return val;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunD = normalize(uSunDir);
    float y = max(dir.y, 0.0);

    // 1. Expansive Rayleigh + Atmospheric Horizon Depth Gradient
    float horizonFactor = pow(1.0 - y, 3.2);
    float midFactor = pow(1.0 - y, 1.25);
    vec3 sky = mix(uZenithColor, uMidSkyColor, midFactor);
    sky = mix(sky, uHorizonColor, horizonFactor);

    // Subtle aerial horizon glow band toward sun azimuth
    float sunDot = max(dot(dir, sunD), 0.0);
    float mieGlow = pow(sunDot, 6.0) * 0.38 + pow(sunDot, 42.0) * 0.55;
    sky += uSunColor * mieGlow * (1.0 - uNightFactor * 0.85);

    // Crisp Solar Disc + Corona
    float sunDisc = smoothstep(0.99915, 0.99975, dot(dir, sunD));
    sky += uSunColor * sunDisc * uSunDiscIntensity;

    // 2. Natural Multi-Layer Clouds (Cumulus lower deck + wispy high Cirrus)
    if (dir.y > 0.012) {
      // Perspective sky-plane projection for natural expansive horizon foreshortening
      vec2 wind = vec2(uTime * 0.0045, uTime * 0.0022);
      vec2 uvCumulus = (dir.xz / (dir.y + 0.16)) * 0.62 + wind;
      vec2 uvCirrus = (dir.xz / (dir.y + 0.28)) * 1.15 - wind * 0.6;

      float baseNoise = fbm(uvCumulus);
      float detailNoise = fbm(uvCumulus * 2.4 + vec2(4.2, -2.8));
      float cumulusShape = baseNoise * 0.72 + detailNoise * 0.28;
      float cloudAlpha = smoothstep(uCloudCoverage, uCloudCoverage + 0.30, cumulusShape);

      // Directional self-shadowing inside clouds by sampling slightly toward the sun
      vec2 sunStep = sunD.xz / (max(sunD.y, 0.25) + 0.25) * 0.11;
      float towardSun = fbm(uvCumulus + sunStep);
      float litFactor = clamp(0.55 + (baseNoise - towardSun) * 2.4 + pow(sunDot, 3.0) * 0.35, 0.0, 1.0);

      // Silver-lining forward scatter when clouds pass near the sun
      float silverLining = pow(sunDot, 9.0) * (1.0 - cloudAlpha * 0.55) * 0.85;
      vec3 cloudCol = mix(uCloudShadeColor, uCloudLitColor, litFactor) + uSunColor * silverLining;

      // High wispy cirrus streaks
      float cirrus = fbm(vec2(uvCirrus.x * 1.8, uvCirrus.y * 0.65));
      float cirrusAlpha = smoothstep(0.56, 0.84, cirrus) * 0.28;

      // Atmospheric perspective blend near the distant horizon so clouds fade naturally into haze
      float horizonFade = smoothstep(0.012, 0.22, dir.y);
      sky = mix(sky, uCloudLitColor * 0.96, cirrusAlpha * horizonFade * (1.0 - uNightFactor * 0.75));
      sky = mix(sky, cloudCol, cloudAlpha * 0.92 * horizonFade);
    }

    // Subtle ground hemisphere bounce below horizon (crucial for accurate PMREM reflections!)
    if (dir.y < 0.0) {
      vec3 groundBounce = mix(uHorizonColor * 0.88, vec3(0.42, 0.46, 0.52) * (1.0 - uNightFactor * 0.8), clamp(-dir.y * 3.8, 0.0, 1.0));
      sky = groundBounce;
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

export function createCloudSkySystem(): CloudSkySystem {
  const sunDirection = new THREE.Vector3(0.45, 0.62, -0.64).normalize();

  const uniforms = {
    uSunDir: { value: sunDirection.clone() },
    uZenithColor: { value: new THREE.Color(0x1f62b8) },
    uMidSkyColor: { value: new THREE.Color(0x5da1e4) },
    uHorizonColor: { value: new THREE.Color(0xd2e6f7) },
    uSunColor: { value: new THREE.Color(0xfff6e0) },
    uCloudLitColor: { value: new THREE.Color(0xffffff) },
    uCloudShadeColor: { value: new THREE.Color(0x9fb4cc) },
    uCloudCoverage: { value: 0.44 },
    uTime: { value: 0 },
    uSunDiscIntensity: { value: 8.0 },
    uNightFactor: { value: 0.0 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(9500, 48, 32), material);
  mesh.renderOrder = -1;
  mesh.frustumCulled = false;

  function applyPreset(preset: LightPreset): void {
    if (preset === 'day') {
      // Crisp Hong Kong sunlit afternoon sky with expansive sunlit cumulus clouds
      const phi = THREE.MathUtils.degToRad(90 - 38); // 38° elevation for crisp, dramatic long shadows
      const theta = THREE.MathUtils.degToRad(144);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      uniforms.uSunDir.value.copy(sunDirection);
      uniforms.uZenithColor.value.setHex(0x1d5db0);
      uniforms.uMidSkyColor.value.setHex(0x5fa2e2);
      uniforms.uHorizonColor.value.setHex(0xd6e9f8);
      uniforms.uSunColor.value.setHex(0xfff7e2);
      uniforms.uCloudLitColor.value.setHex(0xffffff);
      uniforms.uCloudShadeColor.value.setHex(0x9cb1c9);
      uniforms.uCloudCoverage.value = 0.43;
      uniforms.uSunDiscIntensity.value = 9.0;
      uniforms.uNightFactor.value = 0.0;
    } else if (preset === 'sunset') {
      const phi = THREE.MathUtils.degToRad(90 - 10.5);
      const theta = THREE.MathUtils.degToRad(244);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      uniforms.uSunDir.value.copy(sunDirection);
      uniforms.uZenithColor.value.setHex(0x1e3562);
      uniforms.uMidSkyColor.value.setHex(0x885c72);
      uniforms.uHorizonColor.value.setHex(0xf3a26c);
      uniforms.uSunColor.value.setHex(0xffb46b);
      uniforms.uCloudLitColor.value.setHex(0xffd0a1);
      uniforms.uCloudShadeColor.value.setHex(0x5a4a68);
      uniforms.uCloudCoverage.value = 0.46;
      uniforms.uSunDiscIntensity.value = 7.0;
      uniforms.uNightFactor.value = 0.15;
    } else {
      const phi = THREE.MathUtils.degToRad(90 + 18);
      const theta = THREE.MathUtils.degToRad(180);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      uniforms.uSunDir.value.copy(sunDirection);
      uniforms.uZenithColor.value.setHex(0x050914);
      uniforms.uMidSkyColor.value.setHex(0x0b162c);
      uniforms.uHorizonColor.value.setHex(0x1a2844);
      uniforms.uSunColor.value.setHex(0x7ca2e8);
      uniforms.uCloudLitColor.value.setHex(0x283959);
      uniforms.uCloudShadeColor.value.setHex(0x0c1324);
      uniforms.uCloudCoverage.value = 0.50;
      uniforms.uSunDiscIntensity.value = 0.0;
      uniforms.uNightFactor.value = 1.0;
    }
  }

  function bakeEnvironment(pmremGenerator: THREE.PMREMGenerator): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    const envDome = new THREE.Mesh(new THREE.SphereGeometry(120, 32, 20), material);
    envScene.add(envDome);
    return pmremGenerator.fromScene(envScene, 0.025);
  }

  applyPreset('day');

  return {
    mesh,
    material,
    sunDirection,
    updateTime: (simTime: number) => {
      uniforms.uTime.value = simTime;
    },
    applyPreset,
    bakeEnvironment,
  };
}
