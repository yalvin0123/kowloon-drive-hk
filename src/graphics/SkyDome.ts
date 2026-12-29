import * as THREE from 'three';
import type { LightPreset } from '../types';

export interface CloudSkySystem {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  sunDirection: THREE.Vector3;
  updateTime: (simTime: number) => void;
  applyPreset: (preset: LightPreset, weather?: 'clear' | 'overcast' | 'rain') => void;
  bakeEnvironment: (pmremGenerator: THREE.PMREMGenerator) => THREE.WebGLRenderTarget;
}

const BAKE_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Bakes stationary Rayleigh/Mie/horizon/anti-solar/sun sky + Hong Kong urban IBL reflection bands into skyRT
const BAKE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uZenithColor;
  uniform vec3 uMidSkyColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uAntiSolarColor;
  uniform vec3 uSunColor;
  uniform float uSunDiscIntensity;
  uniform float uSunsetFactor;
  uniform float uNightFactor;
  uniform float uOvercastFactor;

  varying vec2 vUv;

  const float PI = 3.14159265359;

  void main() {
    float phi = (vUv.x - 0.5) * 2.0 * PI;
    float theta = (1.0 - vUv.y) * PI;
    float sinT = sin(theta);
    vec3 dir = normalize(vec3(sinT * sin(phi), cos(theta), sinT * cos(phi)));
    vec3 sunD = normalize(uSunDir);
    float y = max(dir.y, 0.0);

    // 1. Expansive Rayleigh + Multi-Band Horizon Gradient
    float horizonFactor = pow(1.0 - y, 3.0);
    float midFactor = pow(1.0 - y, 1.25);
    vec3 sky = mix(uZenithColor, uMidSkyColor, midFactor);

    float sunDot = dot(dir, sunD);
    float sunPos = max(sunDot, 0.0);
    float antiSolar = max(-sunDot, 0.0);
    vec3 horizCol = mix(uAntiSolarColor, uHorizonColor, smoothstep(-0.4, 0.85, sunDot));
    sky = mix(sky, horizCol, horizonFactor);

    // Rich warm amber-orange Golden Hour Mie scattering bands (attenuated by overcast/rain)
    float clearVis = 1.0 - uOvercastFactor * 0.72;
    float wideMie = pow(sunPos, 4.0) * (0.36 + uSunsetFactor * 0.46) * clearVis;
    float midMie = pow(sunPos, 16.0) * (0.32 + uSunsetFactor * 0.54) * clearVis;
    float tightMie = pow(sunPos, 68.0) * (0.50 + uSunsetFactor * 0.45) * clearVis;
    float lowBand = pow(1.0 - y, 3.6) * pow(sunPos, 1.8) * uSunsetFactor * clearVis;
    sky += mix(uSunColor, vec3(1.0, 0.52, 0.18), lowBand * 0.45) * (wideMie + midMie + tightMie) * (1.0 - uNightFactor * 0.88);
    sky += vec3(1.0, 0.48, 0.16) * lowBand * 0.38;

    float venusBand = smoothstep(0.0, 0.16, dir.y) * smoothstep(0.42, 0.10, dir.y) * pow(antiSolar, 1.4) * uSunsetFactor * clearVis;
    sky += vec3(0.48, 0.32, 0.30) * venusBand * 0.25;

    // Rich Hong Kong urban horizon skyglow + vibrant night neon reflection bands for glossy car paint & puddles!
    float hkCityGlow = pow(1.0 - y, 4.0) * uNightFactor;
    float neonWaveA = 0.5 + 0.5 * sin(phi * 5.0 + 0.6);
    float neonWaveB = 0.5 + 0.5 * sin(phi * 9.0 - 1.2);
    vec3 hkGlowCol = mix(vec3(0.36, 0.20, 0.08), vec3(0.09, 0.34, 0.44), neonWaveA * 0.55);
    hkGlowCol += vec3(0.28, 0.06, 0.16) * neonWaveB * 0.35;
    sky += hkGlowCol * hkCityGlow * 1.15;

    // Crisp Solar Disc + Corona
    float sunDisc = smoothstep(0.99920, 0.99978, sunDot);
    sky += uSunColor * sunDisc * uSunDiscIntensity * clearVis;

    // Overcast / Rain subtropical Hong Kong cloud deck tint
    if (uOvercastFactor > 0.01) {
      vec3 stormDay = mix(vec3(0.42, 0.48, 0.55), vec3(0.58, 0.64, 0.70), horizonFactor);
      vec3 stormNight = mix(vec3(0.05, 0.08, 0.14), vec3(0.16, 0.18, 0.24), horizonFactor);
      vec3 stormCol = mix(stormDay, stormNight, uNightFactor);
      sky = mix(sky, stormCol, uOvercastFactor * 0.62);
    }

    // Ground hemisphere urban bounce (gives metallic car clearcoat & alloy rims crisp city-street reflection bands!)
    if (dir.y < 0.0) {
      float urbanRibbon = 0.72 + 0.28 * sin(phi * 8.0) * sin(phi * 3.0 + 1.1);
      vec3 groundBase = mix(vec3(0.32, 0.36, 0.42) * urbanRibbon, vec3(0.06, 0.08, 0.13) * urbanRibbon, uNightFactor);
      vec3 groundBounce = mix(horizCol * 0.82, groundBase, clamp(-dir.y * 3.4, 0.0, 1.0));
      sky = groundBounce;
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

// Sky dome rendered at exact far-plane depth (Early-Z rejects all occluded pixels!)
const SKY_DISPLAY_VERTEX = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = clip.xyww;
  }
`;

// B081: uBakedSky (sun + Rayleigh + Mie) is STRICTLY LOCKED to sunLight.position!
// ONLY the procedural cloud overlay drifts over time!
// B082: Twinkling night starfield + soft moon disc/halo when uNightFactor > 0!
const SKY_DISPLAY_FRAGMENT = /* glsl */ `
  uniform sampler2D uBakedSky;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uMoonDir;
  uniform vec3 uCloudLitColor;
  uniform vec3 uCloudShadeColor;
  uniform float uCloudCoverage;
  uniform float uTime;
  uniform float uNightFactor;
  uniform float uSunsetFactor;

  varying vec3 vWorldDir;

  const float INV_2PI = 0.15915494309;
  const float INV_PI = 0.31830988618;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i + vec2(0.0, 0.0)), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float val = 0.0;
    float amp = 0.52;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      val += amp * noise(p);
      p = rot * p * 2.04 + vec2(17.1, 31.7);
      amp *= 0.5;
    }
    return val;
  }

  void main() {
    vec3 d = normalize(vWorldDir);
    vec3 sunD = normalize(uSunDir);
    vec3 moonD = normalize(uMoonDir);

    // 1. Sample stationary baked sky (sun disc & Mie glow NEVER drift!)
    float u = fract(atan(d.x, d.z) * INV_2PI + 0.5);
    float v = 1.0 - acos(clamp(d.y, -1.0, 1.0)) * INV_PI;
    vec3 sky = texture2D(uBakedSky, vec2(u, v)).rgb;

    // 2. B093/B094: Tiny crisp pinpoint twinkling night stars (NO giant polka dots!) + soft moon disc
    float nightVis = smoothstep(0.35, 0.95, uNightFactor);
    if (nightVis > 0.01 && d.y > 0.04) {
      float starFade = smoothstep(0.04, 0.30, d.y) * nightVis;
      // Fine high-frequency pinpoint stars with varied brightness
      vec3 g1 = floor(d * 340.0);
      float s1 = hash31(g1);
      if (s1 > 0.986) {
        vec3 cellC = normalize((g1 + 0.5) / 340.0);
        float sep = length(d - cellC) * 340.0;
        float twinkle = 0.60 + 0.40 * sin(uTime * (1.8 + fract(s1 * 37.0) * 3.0) + s1 * 120.0);
        float bri = 0.35 + 0.65 * pow(fract(s1 * 143.0), 2.0);
        float mag = smoothstep(0.24, 0.03, sep) * twinkle * bri;
        vec3 starCol = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.90, 0.78), fract(s1 * 91.0));
        sky += starCol * mag * starFade * 1.15;
      }
      vec3 g2 = floor(d * 520.0);
      float s2 = hash31(g2 + 19.7);
      if (s2 > 0.980) {
        vec3 cellC = normalize((g2 + 0.5) / 520.0);
        float sep = length(d - cellC) * 520.0;
        float twinkle = 0.70 + 0.30 * sin(uTime * 1.5 + s2 * 85.0);
        float mag = smoothstep(0.22, 0.02, sep) * twinkle;
        sky += vec3(0.92, 0.95, 1.0) * mag * starFade * 0.62;
      }

      // Soft Moon disc + cool silver halo
      float moonDot = dot(d, moonD);
      float moonHalo = pow(max(moonDot, 0.0), 14.0) * 0.14 + pow(max(moonDot, 0.0), 85.0) * 0.28;
      float moonDisc = smoothstep(0.99935, 0.99968, moonDot);
      float crater = 0.88 + 0.12 * noise(d.xy * 110.0);
      sky += vec3(0.62, 0.74, 0.96) * moonHalo * nightVis;
      sky += vec3(0.92, 0.95, 1.0) * crater * moonDisc * 2.2 * nightVis;
    }

    // 3. Separate DRIFTING multi-layer procedural clouds (cumulus + wispy cirrus)
    if (d.y > 0.015) {
      vec2 driftCumulus = vec2(uTime * 0.0085, uTime * 0.0024);
      vec2 driftCirrus = vec2(uTime * 0.013, -uTime * 0.0018);

      vec2 uvCumulus = (d.xz / (d.y + 0.17)) * 0.62 + driftCumulus;
      vec2 uvCirrus = (d.xz / (d.y + 0.28)) * 1.15 + driftCirrus;

      float baseNoise = fbm(uvCumulus);
      float detailNoise = fbm(uvCumulus * 2.35 + vec2(4.2, -2.8));
      float cumulusShape = baseNoise * 0.72 + detailNoise * 0.28;
      float cloudAlpha = smoothstep(uCloudCoverage, uCloudCoverage + 0.30, cumulusShape);

      float sunDot = max(dot(d, sunD), 0.0);
      vec2 sunStep = sunD.xz / (max(sunD.y, 0.22) + 0.24) * 0.10;
      float towardSun = fbm(uvCumulus + sunStep);
      float litFactor = clamp(0.54 + (baseNoise - towardSun) * 2.35 + pow(sunDot, 3.0) * 0.35, 0.0, 1.0);

      float silverLining = pow(sunDot, 8.0) * (1.0 - cloudAlpha * 0.55) * (0.75 + uSunsetFactor * 0.55) * (1.0 - uNightFactor * 0.85);
      vec3 cloudCol = mix(uCloudShadeColor, uCloudLitColor, litFactor) + uSunColor * silverLining;

      // Subtle moonlight rim on night clouds
      if (nightVis > 0.01) {
        float moonRim = pow(max(dot(d, moonD), 0.0), 6.0) * (1.0 - cloudAlpha * 0.45) * 0.28 * nightVis;
        cloudCol += vec3(0.55, 0.68, 0.92) * moonRim;
      }

      float cirrus = fbm(vec2(uvCirrus.x * 1.85, uvCirrus.y * 0.62));
      float cirrusAlpha = smoothstep(0.57, 0.85, cirrus) * 0.24;

      float horizonFade = smoothstep(0.015, 0.24, d.y);
      sky = mix(sky, uCloudLitColor * 0.94, cirrusAlpha * horizonFade * (1.0 - nightVis * 0.72));
      sky = mix(sky, cloudCol, cloudAlpha * 0.88 * horizonFade * (1.0 - nightVis * 0.32));
    }

    gl_FragColor = vec4(sky, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createCloudSkySystem(renderer: THREE.WebGLRenderer): CloudSkySystem {
  const sunDirection = new THREE.Vector3(0.45, 0.62, -0.64).normalize();
  const moonDirection = new THREE.Vector3(-0.32, 0.42, -0.85).normalize();

  const bakeUniforms = {
    uSunDir: { value: sunDirection.clone() },
    uZenithColor: { value: new THREE.Color(0x1f62b8) },
    uMidSkyColor: { value: new THREE.Color(0x5da1e4) },
    uHorizonColor: { value: new THREE.Color(0xd2e6f7) },
    uAntiSolarColor: { value: new THREE.Color(0xb8d4ee) },
    uSunColor: { value: new THREE.Color(0xfff6e0) },
    uSunDiscIntensity: { value: 8.5 },
    uSunsetFactor: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uOvercastFactor: { value: 0.0 },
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
    uSunDir: { value: sunDirection.clone() },
    uSunColor: { value: new THREE.Color(0xfff6e0) },
    uMoonDir: { value: moonDirection.clone() },
    uCloudLitColor: { value: new THREE.Color(0xffffff) },
    uCloudShadeColor: { value: new THREE.Color(0x9fb4cc) },
    uCloudCoverage: { value: 0.44 },
    uTime: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uSunsetFactor: { value: 0.0 },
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

  function applyPreset(preset: LightPreset, weather: 'clear' | 'overcast' | 'rain' = 'clear'): void {
    const overcast = weather === 'rain' ? 1.0 : weather === 'overcast' ? 0.72 : 0.0;
    bakeUniforms.uOvercastFactor.value = overcast;

    if (preset === 'day') {
      const phi = THREE.MathUtils.degToRad(90 - 38);
      const theta = THREE.MathUtils.degToRad(144);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      bakeUniforms.uSunDir.value.copy(sunDirection);
      bakeUniforms.uZenithColor.value.setHex(0x1653aa);
      bakeUniforms.uMidSkyColor.value.setHex(0x529be6);
      bakeUniforms.uHorizonColor.value.setHex(0xd8ecfc);
      bakeUniforms.uAntiSolarColor.value.setHex(0xc4dff7);
      bakeUniforms.uSunColor.value.setHex(0xfff7e0);
      bakeUniforms.uSunDiscIntensity.value = 9.5;
      bakeUniforms.uSunsetFactor.value = 0.0;
      bakeUniforms.uNightFactor.value = 0.0;

      displayUniforms.uCloudLitColor.value.setHex(weather === 'rain' ? 0x9aa6b4 : weather === 'overcast' ? 0xd4dde8 : 0xffffff);
      displayUniforms.uCloudShadeColor.value.setHex(weather === 'rain' ? 0x525d6b : weather === 'overcast' ? 0x7e8d9e : 0x9cb3cc);
      displayUniforms.uCloudCoverage.value = weather === 'rain' ? 0.14 : weather === 'overcast' ? 0.24 : 0.42;
    } else if (preset === 'sunset') {
      const phi = THREE.MathUtils.degToRad(90 - 11.5);
      const theta = THREE.MathUtils.degToRad(244);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      bakeUniforms.uSunDir.value.copy(sunDirection);
      bakeUniforms.uZenithColor.value.setHex(0x2662a8);
      bakeUniforms.uMidSkyColor.value.setHex(0xf2aa80);
      bakeUniforms.uHorizonColor.value.setHex(0xffa04a);
      bakeUniforms.uAntiSolarColor.value.setHex(0x7aa0cc);
      bakeUniforms.uSunColor.value.setHex(0xffc062);
      bakeUniforms.uSunDiscIntensity.value = 10.5;
      bakeUniforms.uSunsetFactor.value = 1.0;
      bakeUniforms.uNightFactor.value = 0.0;

      displayUniforms.uCloudLitColor.value.setHex(weather === 'rain' ? 0x99796c : 0xffd7a4);
      displayUniforms.uCloudShadeColor.value.setHex(weather === 'rain' ? 0x4b3e42 : 0xb37f6c);
      displayUniforms.uCloudCoverage.value = weather === 'rain' ? 0.16 : weather === 'overcast' ? 0.26 : 0.44;
    } else {
      const phi = THREE.MathUtils.degToRad(90 + 18);
      const theta = THREE.MathUtils.degToRad(180);
      sunDirection.setFromSphericalCoords(1, phi, theta).normalize();

      bakeUniforms.uSunDir.value.copy(sunDirection);
      bakeUniforms.uZenithColor.value.setHex(0x040814);
      bakeUniforms.uMidSkyColor.value.setHex(0x0c1932);
      bakeUniforms.uHorizonColor.value.setHex(0x24304a);
      bakeUniforms.uAntiSolarColor.value.setHex(0x1b2640);
      bakeUniforms.uSunColor.value.setHex(0x88b0f0);
      bakeUniforms.uSunDiscIntensity.value = 0.0;
      bakeUniforms.uSunsetFactor.value = 0.0;
      bakeUniforms.uNightFactor.value = 1.0;

      displayUniforms.uCloudLitColor.value.setHex(weather === 'rain' ? 0x263246 : 0x2e3f60);
      displayUniforms.uCloudShadeColor.value.setHex(0x0b1220);
      displayUniforms.uCloudCoverage.value = weather === 'rain' ? 0.20 : weather === 'overcast' ? 0.34 : 0.56;
    }

    displayUniforms.uSunDir.value.copy(sunDirection);
    displayUniforms.uSunColor.value.copy(bakeUniforms.uSunColor.value);
    displayUniforms.uNightFactor.value = bakeUniforms.uNightFactor.value;
    displayUniforms.uSunsetFactor.value = bakeUniforms.uSunsetFactor.value;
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
      displayUniforms.uTime.value = simTime;
    },
    applyPreset,
    bakeEnvironment,
  };
}
