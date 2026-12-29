import * as THREE from 'three';

export interface WorldSurfaceUniforms {
  uTime: { value: number };
  uWetness: { value: number };
  uRainIntensity: { value: number };
  uNightFactor: { value: number };
  uSunsetFactor: { value: number };
}

export function createWorldSurfaceUniforms(): WorldSurfaceUniforms {
  return {
    uTime: { value: 0 },
    uWetness: { value: 0.08 },
    uRainIntensity: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uSunsetFactor: { value: 0.0 },
  };
}

const GLSL_NOISE_HELPERS = /* glsl */ `
float hkHash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float hkNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hkHash21(i + vec2(0.0, 0.0)), hkHash21(i + vec2(1.0, 0.0)), u.x),
    mix(hkHash21(i + vec2(0.0, 1.0)), hkHash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float hkFbm2D(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    v += a * hkNoise2D(p);
    p = rot * p * 2.03 + vec2(13.7, 29.1);
    a *= 0.5;
  }
  return v;
}

// Animated expanding concentric raindrop ripples in road puddles
float hkRainRipples(vec2 wp, float t) {
  vec2 cell = floor(wp * 2.4);
  vec2 f = fract(wp * 2.4) - 0.5;
  float h = hkHash21(cell);
  float phase = fract(t * (1.25 + h * 0.7) + h * 7.31);
  vec2 center = (vec2(hkHash21(cell + 11.3), hkHash21(cell + 27.9)) - 0.5) * 0.55;
  float d = length(f - center);
  float ring = sin((d - phase * 0.52) * 34.0) * exp(-d * 6.5) * (1.0 - phase) * smoothstep(0.0, 0.08, phase);
  return ring;
}
`;

const patchedMats = new WeakSet<THREE.Material>();

/**
 * Injects zero-draw-call world-space micro-asphalt aggregate grain, realistic tire-wear tracks,
 * asphalt patches, rain puddles with animated ripple rings, and night neon wet-asphalt sheen
 * into every road MeshStandardMaterial across all 13 HK chunks.
 */
export function upgradeRoadMaterial(
  mat: THREE.MeshStandardMaterial,
  isExpressway: boolean,
  u: WorldSurfaceUniforms,
): void {
  if (patchedMats.has(mat)) return;
  patchedMats.add(mat);

  mat.customProgramCacheKey = () => (isExpressway ? 'hk_road_expr_v2' : 'hk_road_urban_v2');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHkTime = u.uTime;
    shader.uniforms.uHkWetness = u.uWetness;
    shader.uniforms.uHkRain = u.uRainIntensity;
    shader.uniforms.uHkNight = u.uNightFactor;
    shader.uniforms.uHkSunset = u.uSunsetFactor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHkWorldPos;
        varying vec3 vHkWorldNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 hkWp = modelMatrix * vec4(transformed, 1.0);
        vHkWorldPos = hkWp.xyz;
        vHkWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uHkTime;
        uniform float uHkWetness;
        uniform float uHkRain;
        uniform float uHkNight;
        uniform float uHkSunset;
        varying vec3 vHkWorldPos;
        varying vec3 vHkWorldNormal;
        ${GLSL_NOISE_HELPERS}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 hkRoadXZ = vHkWorldPos.xz;
        float hkCamDist = length(cameraPosition - vHkWorldPos);
        float hkMicroFade = 1.0 / (1.0 + hkCamDist * 0.032);
        float hkMidFade = 1.0 / (1.0 + hkCamDist * 0.006);

        // Multi-scale asphalt aggregate stone texture + subtle bitumen variation
        float hkGrainFine = hkNoise2D(hkRoadXZ * 18.0) - 0.5;
        float hkGrainMed = hkNoise2D(hkRoadXZ * 4.2) - 0.5;
        float hkPatch = hkFbm2D(hkRoadXZ * 0.085);
        float hkTarCrack = smoothstep(0.485, 0.50, abs(hkFbm2D(hkRoadXZ * 0.32) - 0.5));

        // Subtle asphalt tonal richness & micro-stone speckle
        float hkTone = 1.0 + (hkPatch - 0.5) * 0.16 * hkMidFade + (hkGrainFine * 0.14 + hkGrainMed * 0.09) * hkMicroFade;
        diffuseColor.rgb *= hkTone;
        diffuseColor.rgb *= mix(1.0, 0.84, (1.0 - hkTarCrack) * 0.35 * hkMicroFade);

        // Rain-soaked asphalt darkens realistically (water film reduces diffuse scatter)
        float hkPuddleField = hkFbm2D(hkRoadXZ * 0.11 + vec2(3.1, 7.4));
        float hkPuddleMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkPuddleField) * smoothstep(0.05, 0.35, uHkWetness);
        float hkDampDarken = mix(1.0, 0.58, clamp(uHkWetness * 0.85 + hkPuddleMask * 0.35, 0.0, 0.92));
        diffuseColor.rgb *= hkDampDarken;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        vec2 hkRoughXZ = vHkWorldPos.xz;
        float hkRDist = length(cameraPosition - vHkWorldPos);
        float hkRMicro = 1.0 / (1.0 + hkRDist * 0.025);
        float hkSparkle = hkNoise2D(hkRoughXZ * 26.0);
        float hkWear = hkFbm2D(hkRoughXZ * 0.14);
        float hkPField = hkFbm2D(hkRoughXZ * 0.11 + vec2(3.1, 7.4));
        float hkPMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkPField) * smoothstep(0.05, 0.35, uHkWetness);

        // Dry aggregate stone micro-roughness variation (prevents plastic flat look)
        float hkBaseRough = roughnessFactor + (hkWear - 0.5) * 0.14 - smoothstep(0.84, 0.98, hkSparkle) * 0.20 * hkRMicro;
        // Wet sheen & mirror-smooth puddles
        float hkWetRough = mix(hkBaseRough, ${isExpressway ? '0.26' : '0.32'}, uHkWetness * 0.75);
        hkWetRough = mix(hkWetRough, 0.045, hkPMask);
        roughnessFactor = clamp(hkWetRough, 0.04, 0.98);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        if (uHkWetness > 0.04) {
          vec2 hkNXZ = vHkWorldPos.xz;
          float hkNDist = length(cameraPosition - vHkWorldPos);
          float hkNPField = hkFbm2D(hkNXZ * 0.11 + vec2(3.1, 7.4));
          float hkNPMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkNPField) * smoothstep(0.05, 0.35, uHkWetness);
          // Flatten asphalt bump inside standing puddles so reflections are glassy
          normal = normalize(mix(normal, nonPerturbedNormal, hkNPMask * 0.88));
          // Add expanding raindrop ripple normal perturbation in puddles when raining
          if (uHkRain > 0.05 && hkNPMask > 0.05 && hkNDist < 95.0) {
            float r0 = hkRainRipples(hkNXZ, uHkTime);
            float rx = hkRainRipples(hkNXZ + vec2(0.03, 0.0), uHkTime);
            float rz = hkRainRipples(hkNXZ + vec2(0.0, 0.03), uHkTime);
            float ripFade = (1.0 - hkNDist / 95.0) * uHkRain * hkNPMask * 0.22;
            normal = normalize(normal + vec3((r0 - rx) * ripFade * 14.0, (r0 - rz) * ripFade * 14.0, 0.0));
          }
        }`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        `// Grazing wet-road specular & Hong Kong neon/sodium reflection shimmer in linear HDR space (before tone-map & fog!)
        if (uHkWetness > 0.06 || uHkNight > 0.15) {
          vec3 hkV = normalize(cameraPosition - vHkWorldPos);
          float hkNoV = max(dot(normalize(vHkWorldNormal), hkV), 0.0);
          float hkFres = pow(1.0 - hkNoV, 4.2);
          vec2 hkSXZ = vHkWorldPos.xz;
          float hkSPField = hkFbm2D(hkSXZ * 0.11 + vec2(3.1, 7.4));
          float hkSPMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkSPField) * smoothstep(0.05, 0.35, uHkWetness);

          // Subtle Hong Kong neon & warm sodium puddle color pools at night
          if (uHkNight > 0.1) {
            float neonBandA = sin(hkSXZ.x * 0.065 + hkSXZ.y * 0.035) * 0.5 + 0.5;
            float neonBandB = sin(hkSXZ.x * 0.03 - hkSXZ.y * 0.075 + 1.8) * 0.5 + 0.5;
            vec3 neonMix = mix(
              mix(vec3(1.0, 0.56, 0.18), vec3(0.08, 0.85, 1.0), neonBandA),
              vec3(1.0, 0.14, 0.48),
              neonBandB * 0.55
            );
            float streak = 0.55 + 0.45 * hkNoise2D(hkSXZ * vec2(0.85, 0.22));
            float wetBoost = (uHkWetness * 0.44 + hkSPMask * 0.86) * hkFres * uHkNight;
            gl_FragColor.rgb += neonMix * streak * wetBoost * 0.92;
          }
          // Golden Hour warm sun reflection grazing on asphalt & puddles
          if (uHkSunset > 0.1) {
            float gBoost = (uHkWetness * 0.26 + hkSPMask * 0.52) * hkFres * uHkSunset;
            gl_FragColor.rgb += vec3(1.0, 0.62, 0.28) * gBoost * 0.48;
          }
        }
        #include <tonemapping_fragment>`,
      );
  };
  mat.needsUpdate = true;
}

/**
 * Injects subtle world-space concrete grain, Hong Kong subtropical humidity weathering,
 * and wet-surface darkening into viaducts, sidewalks, kerbs, barriers, and tunnels.
 */
export function upgradeConcreteMaterial(
  mat: THREE.MeshStandardMaterial,
  u: WorldSurfaceUniforms,
): void {
  if (patchedMats.has(mat)) return;
  patchedMats.add(mat);

  mat.customProgramCacheKey = () => 'hk_concrete_v2';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHkWetness = u.uWetness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHkConcWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vHkConcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uHkWetness;
        varying vec3 vHkConcWorldPos;
        ${GLSL_NOISE_HELPERS}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float hkCDist = length(cameraPosition - vHkConcWorldPos);
        float hkCFade = 1.0 / (1.0 + hkCDist * 0.018);
        float hkGrain = (hkNoise2D(vHkConcWorldPos.xz * 8.0 + vHkConcWorldPos.y * 4.0) - 0.5) * 0.11 * hkCFade;
        float hkWeather = (hkFbm2D(vec2(vHkConcWorldPos.x * 0.18 + vHkConcWorldPos.z * 0.18, vHkConcWorldPos.y * 0.45)) - 0.5) * 0.12;
        diffuseColor.rgb *= (1.0 + hkGrain + hkWeather) * mix(1.0, 0.78, uHkWetness * 0.75);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(mix(roughnessFactor, 0.36, uHkWetness * 0.55), 0.18, 0.96);`,
      );
  };
  mat.needsUpdate = true;
}

/**
 * Injects grounded street-level Ambient Occlusion (subtle contact shadow where buildings meet
 * the pavement), architectural height-fade depth, and wet facade sheen into LandsD buildings
 * at ZERO extra draw calls.
 */
export function upgradeBuildingMaterial(
  mat: THREE.MeshStandardMaterial,
  isGlass: boolean,
  u: WorldSurfaceUniforms,
): void {
  if (patchedMats.has(mat)) return;
  patchedMats.add(mat);

  mat.customProgramCacheKey = () => (isGlass ? 'hk_bldg_glass_v2' : 'hk_bldg_facade_v2');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHkWetness = u.uWetness;
    shader.uniforms.uHkNight = u.uNightFactor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vHkBldgWorldPos;
        varying vec3 vHkBldgWorldNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vHkBldgWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vHkBldgWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uHkWetness;
        uniform float uHkNight;
        varying vec3 vHkBldgWorldPos;
        varying vec3 vHkBldgWorldNormal;
        ${GLSL_NOISE_HELPERS}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Street-level Ambient Occlusion: gently ground building bases where they meet L1 sidewalks (y ~ 4.5m)
        float hkBaseAO = mix(0.76, 1.0, smoothstep(4.2, 11.5, vHkBldgWorldPos.y));
        // Subtle architectural concrete micro-variation so large towers feel richly detailed up close
        float hkBDist = length(cameraPosition - vHkBldgWorldPos);
        float hkBFade = 1.0 / (1.0 + hkBDist * 0.012);
        float hkFacadeTex = (hkNoise2D(vec2(vHkBldgWorldPos.x + vHkBldgWorldPos.z, vHkBldgWorldPos.y) * 2.2) - 0.5) * ${isGlass ? '0.04' : '0.08'} * hkBFade;
        diffuseColor.rgb *= hkBaseAO * (1.0 + hkFacadeTex);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(mix(roughnessFactor, ${isGlass ? '0.08' : '0.46'}, uHkWetness * 0.45), 0.06, 0.96);`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        `// Subtle warm street-level HK shopfront / neon uplight bounce on lower 3 floors at Night (linear HDR, fog-aware!)
        if (uHkNight > 0.15) {
          float hkShopGlow = smoothstep(18.0, 4.5, vHkBldgWorldPos.y) * (1.0 - abs(vHkBldgWorldNormal.y));
          float hkWarmVar = hkNoise2D(floor(vHkBldgWorldPos.xz * 0.08));
          vec3 hkStreetBounce = mix(vec3(0.32, 0.19, 0.08), vec3(0.08, 0.24, 0.30), smoothstep(0.55, 0.85, hkWarmVar));
          gl_FragColor.rgb += hkStreetBounce * hkShopGlow * uHkNight * 0.26;
        }
        #include <tonemapping_fragment>`,
      );
  };
  mat.needsUpdate = true;
}
