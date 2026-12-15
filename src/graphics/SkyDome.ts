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

const BAKE_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BAKE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uMidSkyColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunColor;
  uniform vec3 uCloudLitColor;
  uniform vec3 uCloudShadeColor;
  uniform float uCloudCoverage;
  uniform float uSunDiscIntensity;
  uniform float uNightFactor;

  varying vec2 vUv;

  const float PI = 3.14159265359;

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
    // Equirectangular UV -> unit direction vector
    float phi = (vUv.x - 0.5) * 2.0 * PI;
    float theta = (1.0 - vUv.y) * PI;
    float sinT = sin(theta);
    vec3 dir = normalize(vec3(sinT * sin(phi), cos(theta), sinT * cos(phi)));
    vec3 sunD = normalize(uSunDir);
    float y = max(dir.y, 0.0);

    // 1. Expansive Rayleigh + Atmospheric Horizon Depth Gradient
    float horizonFactor = pow(1.0 - y, 3.2);
    float midFactor = pow(1.0 - y, 1.25);
    vec3 sky = mix(uZenithColor, uMidSkyColor, midFactor);
    sky = mix(sky, uHorizonColor, horizonFactor);

    // Aerial horizon glow band toward sun azimuth
    float sunDot = max(dot(dir, sunD), 0.0);
    float mieGlow = pow(sunDot, 6.0) * 0.38 + pow(sunDot, 42.0) * 0.55;
    sky += uSunColor * mieGlow * (1.0 - uNightFactor * 0.85);

    // Crisp Solar Disc + Corona
    float sunDisc = smoothstep(0.99915, 0.99975, dot(dir, sunD));
    sky += uSunColor * sunDisc * uSunDiscIntensity;

    // 2. Natural Multi-Layer Clouds (Cumulus lower deck + wispy high Cirrus)
    if (dir.y > 0.012) {
      vec2 uvCumulus = (dir.xz / (dir.y + 0.16)) * 0.62;
      vec2 uvCirrus = (dir.xz / (dir.y + 0.28)) * 1.15;

      float baseNoise = fbm(uvCumulus);
      float detailNoise = fbm(uvCumulus * 2.4 + vec2(4.2, -2.8));
      float cumulusShape = baseNoise * 0.72 + detailNoise * 0.28;
      float cloudAlpha = smoothstep(uCloudCoverage, uCloudCoverage + 0.30, cumulusShape);

      vec2 sunStep = sunD.xz / (max(sunD.y, 0.25) + 0.25) * 0.11;
      float towardSun = fbm(uvCumulus + sunStep);
      float litFactor = clamp(0.55 + (baseNoise - towardSun) * 2.4 + pow(sunDot, 3.0) * 0.35, 0.0, 1.0);

      float silverLining = pow(sunDot, 9.0) * (1.0 - cloudAlpha * 0.55) * 0.85;
      vec3 cloudCol = mix(uCloudShadeColor, uCloudLitColor, litFactor) + uSunColor * silverLining;

      float cirrus = fbm(vec2(uvCirrus.x * 1.8, uvCirrus.y * 0.65));
      float cirrusAlpha = smoothstep(0.56, 0.84, cirrus) * 0.28;

      float horizonFade = smoothstep(0.012, 0.22, dir.y);
      sky = mix(sky, uCloudLitColor * 0.96, cirrusAlpha * horizonFade * (1.0 - uNightFactor * 0.75));
      sky = mix(sky, cloudCol, cloudAlpha * 0.92 * horizonFade);
    }

    // Ground hemisphere bounce below horizon (for accurate PMREM reflections)
    if (dir.y < 0.0) {
      vec3 groundBounce = mix(uHorizonColor * 0.88, vec3(0.42, 0.46, 0.52) * (1.0 - uNightFactor * 0.8), clamp(-dir.y * 3.8, 0.0, 1.0));
      sky = groundBounce;
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

// Ultra-fast 1-texture-fetch sky dome rendered at exact far-plane depth (Early-Z rejects all occluded pixels!)
const SKY_DISPLAY_VERTEX = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = clip.xyww;
  }
`;

const SKY_DISPLAY_FRAGMENT = /* glsl */ `
  uniform sampler2D uBakedSky;
  uniform float uDrift;
  varying vec3 vWorldDir;
  const float INV_2PI = 0.15915494309;
  const float INV_PI = 0.31830988618;
  void main() {
    vec3 d = normalize(vWorldDir);
    float u = fract(atan(d.x, d.z) * INV_2PI + 0.5 + uDrift);
    float v = 1.0 - acos(clamp(d.y, -1.0, 1.0)) * INV_PI;
    gl_FragColor = texture2D(uBakedSky, vec2(u, v));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createCloudSkySystem(renderer: THREE.WebGLRenderer): CloudSkySystem {
  const sunDirection = new THREE.Vector3(0.45, 0.62, -0.64).normalize();

  const bakeUniforms = {
    uSunDir: { value: sunDirection.clone() },
    uZenithColor: { value: new THREE.Color(0x1f62b8) },
    uMidSkyColor: { value: new THREE.Color(0x5da1e4) },
    uHorizonColor: { value: new THREE.Color(0xd2e6f7) },
    uSunColor: { value: new THREE.Color(0xfff6e0) },
    uCloudLitColor: { value: new THREE.Color(0xffffff) },
    uCloudShadeColor: { value: new THREE.Color(0x9fb4cc) },
    uCloudCoverage: { value: 0.44 },
    uSunDiscIntensity: { value: 8.0 },
    uNightFactor: { value: 0.0 },
  };

  // Offscreen 1024x512 HDR HalfFloat equirectangular sky bake target (computed ONCE per preset!)
  const skyRT = new THREE.WebGLRenderTarget(1024, 512, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false,
  });
  skyRT.texture.mapping = THREE.EquirectangularReflectionMapping;

  const bakeScene = new THREE.Scene();
  const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const bakeMat = new THREE.ShaderMaterial({
    vertexShader: BAKE_VERTEX_SHADER,
    fragmentShader: BAKE_FRAGMENT_SHADER,
    uniforms: bakeUniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  bakeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bakeMat));

  const displayUniforms = {
    uBakedSky: { value: skyRT.texture },
    uDrift: { value: 0.0 },
  };

  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_DISPLAY_VERTEX,
    fragmentShader: SKY_DISPLAY_FRAGMENT,
    uniforms: displayUniforms,
    side: THREE.BackSide,
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
    depthWrite: false,
    toneMapped: true,
  });

  // Low-poly sky sphere rendered AFTER opaque world geometry so Early-Z culls ~65% of pixels!
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(4800, 24, 16), material);
  mesh.renderOrder = 999;
  mesh.frustumCulled = false;

  function rebakeSkyTexture(): void {
    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(skyRT);
    renderer.render(bakeScene, bakeCam);
    renderer.setRenderTarget(prevTarget);
  }

  function applyPreset(preset: LightPreset): void {
    if (preset === 'day') {
      const phi = THREE.MathUtils.degToRad(90 - 38);
      const theta = THREE.MathUtils.degToRad(144);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      bakeUniforms.uSunDir.value.copy(sunDirection);
      bakeUniforms.uZenithColor.value.setHex(0x1d5db0);
      bakeUniforms.uMidSkyColor.value.setHex(0x5fa2e2);
      bakeUniforms.uHorizonColor.value.setHex(0xd6e9f8);
      bakeUniforms.uSunColor.value.setHex(0xfff7e2);
      bakeUniforms.uCloudLitColor.value.setHex(0xffffff);
      bakeUniforms.uCloudShadeColor.value.setHex(0x9cb1c9);
      bakeUniforms.uCloudCoverage.value = 0.43;
      bakeUniforms.uSunDiscIntensity.value = 9.0;
      bakeUniforms.uNightFactor.value = 0.0;
    } else if (preset === 'sunset') {
      const phi = THREE.MathUtils.degToRad(90 - 10.5);
      const theta = THREE.MathUtils.degToRad(244);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      bakeUniforms.uSunDir.value.copy(sunDirection);
      bakeUniforms.uZenithColor.value.setHex(0x1e3562);
      bakeUniforms.uMidSkyColor.value.setHex(0x885c72);
      bakeUniforms.uHorizonColor.value.setHex(0xf3a26c);
      bakeUniforms.uSunColor.value.setHex(0xffb46b);
      bakeUniforms.uCloudLitColor.value.setHex(0xffd0a1);
      bakeUniforms.uCloudShadeColor.value.setHex(0x5a4a68);
      bakeUniforms.uCloudCoverage.value = 0.46;
      bakeUniforms.uSunDiscIntensity.value = 7.0;
      bakeUniforms.uNightFactor.value = 0.15;
    } else {
      const phi = THREE.MathUtils.degToRad(90 + 18);
      const theta = THREE.MathUtils.degToRad(180);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      bakeUniforms.uSunDir.value.copy(sunDirection);
      bakeUniforms.uZenithColor.value.setHex(0x050914);
      bakeUniforms.uMidSkyColor.value.setHex(0x0b162c);
      bakeUniforms.uHorizonColor.value.setHex(0x1a2844);
      bakeUniforms.uSunColor.value.setHex(0x7ca2e8);
      bakeUniforms.uCloudLitColor.value.setHex(0x283959);
      bakeUniforms.uCloudShadeColor.value.setHex(0x0c1324);
      bakeUniforms.uCloudCoverage.value = 0.50;
      bakeUniforms.uSunDiscIntensity.value = 0.0;
      bakeUniforms.uNightFactor.value = 1.0;
    }
    rebakeSkyTexture();
  }

  function bakeEnvironment(pmremGenerator: THREE.PMREMGenerator): THREE.WebGLRenderTarget {
    return pmremGenerator.fromEquirectangular(skyRT.texture);
  }

  applyPreset('day');

  return {
    mesh,
    material,
    sunDirection,
    updateTime: (simTime: number) => {
      displayUniforms.uDrift.value = simTime * 0.00055;
    },
    applyPreset,
    bakeEnvironment,
  };
}
