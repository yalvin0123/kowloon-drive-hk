import * as THREE from 'three';

export interface WorldSurfaceUniforms {
  uTime: { value: number };
  uWetness: { value: number };
  uRainIntensity: { value: number };
  uNightFactor: { value: number };
  uSunsetFactor: { value: number };
  uPlanarReflTex: { value: THREE.Texture };
  uPlanarReflMatrix: { value: THREE.Matrix4 };
  uPlanarReflStrength: { value: number };
  uPlanarReflPlaneY: { value: number };
}

function createBlack1x1Texture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

export function createWorldSurfaceUniforms(): WorldSurfaceUniforms {
  return {
    uTime: { value: 0 },
    uWetness: { value: 0.08 },
    uRainIntensity: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uSunsetFactor: { value: 0.0 },
    uPlanarReflTex: { value: createBlack1x1Texture() },
    uPlanarReflMatrix: { value: new THREE.Matrix4() },
    uPlanarReflStrength: { value: 0.0 },
    uPlanarReflPlaneY: { value: 4.5 },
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
 * Injects zero-draw-call world-space PBR micro-asphalt aggregate normal relief, tire-wear tracks,
 * rain puddles with animated concentric ripple rings, AND real-time projective Planar Reflections
 * (reflecting real 3D HK skyscrapers, neon signs, traffic lights, streetlamps, and vehicles!)
 * into every road MeshStandardMaterial across all 13 HK chunks.
 */
export function upgradeRoadMaterial(
  mat: THREE.MeshStandardMaterial,
  isExpressway: boolean,
  u: WorldSurfaceUniforms,
): void {
  if (patchedMats.has(mat)) return;
  patchedMats.add(mat);

  mat.customProgramCacheKey = () => (isExpressway ? 'hk_road_expr_v3' : 'hk_road_urban_v3');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHkTime = u.uTime;
    shader.uniforms.uHkWetness = u.uWetness;
    shader.uniforms.uHkRain = u.uRainIntensity;
    shader.uniforms.uHkNight = u.uNightFactor;
    shader.uniforms.uHkSunset = u.uSunsetFactor;
    shader.uniforms.uHkReflTex = u.uPlanarReflTex;
    shader.uniforms.uHkReflMatrix = u.uPlanarReflMatrix;
    shader.uniforms.uHkReflStrength = u.uPlanarReflStrength;
    shader.uniforms.uHkReflPlaneY = u.uPlanarReflPlaneY;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform mat4 uHkReflMatrix;
        varying vec3 vHkWorldPos;
        varying vec3 vHkWorldNormal;
        varying vec4 vHkReflClip;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 hkWp = modelMatrix * vec4(transformed, 1.0);
        vHkWorldPos = hkWp.xyz;
        vHkWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        vHkReflClip = uHkReflMatrix * hkWp;`,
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
        uniform sampler2D uHkReflTex;
        uniform float uHkReflStrength;
        uniform float uHkReflPlaneY;
        varying vec3 vHkWorldPos;
        varying vec3 vHkWorldNormal;
        varying vec4 vHkReflClip;
        ${GLSL_NOISE_HELPERS}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 hkRoadXZ = vHkWorldPos.xz;
        float hkCamDist = length(cameraPosition - vHkWorldPos);
        float hkMicroFade = 1.0 / (1.0 + hkCamDist * 0.032);
        float hkMidFade = 1.0 / (1.0 + hkCamDist * 0.006);

        // Multi-scale asphalt aggregate stone texture + bitumen variation + tar seams
        float hkGrainFine = hkNoise2D(hkRoadXZ * 18.0) - 0.5;
        float hkGrainMed = hkNoise2D(hkRoadXZ * 4.2) - 0.5;
        float hkPatch = hkFbm2D(hkRoadXZ * 0.085);
        float hkTarCrack = smoothstep(0.485, 0.50, abs(hkFbm2D(hkRoadXZ * 0.32) - 0.5));

        float hkTone = 1.0 + (hkPatch - 0.5) * 0.16 * hkMidFade + (hkGrainFine * 0.14 + hkGrainMed * 0.09) * hkMicroFade;
        diffuseColor.rgb *= hkTone;
        diffuseColor.rgb *= mix(1.0, 0.84, (1.0 - hkTarCrack) * 0.35 * hkMicroFade);

        // Wet asphalt darkens physically as water fills micro-pores
        float hkPuddleField = hkFbm2D(hkRoadXZ * 0.11 + vec2(3.1, 7.4));
        float hkPuddleMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkPuddleField) * smoothstep(0.05, 0.35, uHkWetness);
        float hkDampDarken = mix(1.0, 0.56, clamp(uHkWetness * 0.86 + hkPuddleMask * 0.38, 0.0, 0.94));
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

        // Dry aggregate micro-roughness + quartz stone glint
        float hkBaseRough = roughnessFactor + (hkWear - 0.5) * 0.14 - smoothstep(0.84, 0.98, hkSparkle) * 0.22 * hkRMicro;
        // Wet asphalt sheen & mirror-smooth standing puddles
        float hkWetRough = mix(hkBaseRough, ${isExpressway ? '0.24' : '0.30'}, uHkWetness * 0.78);
        hkWetRough = mix(hkWetRough, 0.04, hkPMask);
        roughnessFactor = clamp(hkWetRough, 0.04, 0.98);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec2 hkNXZ = vHkWorldPos.xz;
          float hkNDist = length(cameraPosition - vHkWorldPos);
          // Analytical PBR micro-asphalt stone normal relief near camera
          if (hkNDist < 65.0) {
            float nFade = (1.0 - hkNDist / 65.0) * 0.16;
            float g0 = hkNoise2D(hkNXZ * 16.0);
            float gx = hkNoise2D(hkNXZ * 16.0 + vec2(0.12, 0.0));
            float gz = hkNoise2D(hkNXZ * 16.0 + vec2(0.0, 0.12));
            normal = normalize(normal + vec3((g0 - gx) * nFade, (g0 - gz) * nFade, 0.0));
          }
          if (uHkWetness > 0.04) {
            float hkNPField = hkFbm2D(hkNXZ * 0.11 + vec2(3.1, 7.4));
            float hkNPMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkNPField) * smoothstep(0.05, 0.35, uHkWetness);
            // Flatten asphalt bump inside standing puddles so planar reflections are glassy
            normal = normalize(mix(normal, nonPerturbedNormal, hkNPMask * 0.90));
            // Animated concentric raindrop ripple normal perturbation in puddles
            if (uHkRain > 0.05 && hkNPMask > 0.05 && hkNDist < 95.0) {
              float r0 = hkRainRipples(hkNXZ, uHkTime);
              float rx = hkRainRipples(hkNXZ + vec2(0.03, 0.0), uHkTime);
              float rz = hkRainRipples(hkNXZ + vec2(0.0, 0.03), uHkTime);
              float ripFade = (1.0 - hkNDist / 95.0) * uHkRain * hkNPMask * 0.24;
              normal = normalize(normal + vec3((r0 - rx) * ripFade * 14.0, (r0 - rz) * ripFade * 14.0, 0.0));
            }
          }
        }`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        `// Real-Time Hardware Planar Reflections + PBR Schlick Fresnel in linear HDR space!
        if (uHkWetness > 0.06 || uHkNight > 0.15) {
          vec3 hkV = normalize(cameraPosition - vHkWorldPos);
          float hkNoV = max(dot(normalize(vHkWorldNormal), hkV), 0.0);
          float hkFres = 0.04 + 0.96 * pow(1.0 - hkNoV, 4.0);
          vec2 hkSXZ = vHkWorldPos.xz;
          float hkSPField = hkFbm2D(hkSXZ * 0.11 + vec2(3.1, 7.4));
          float hkSPMask = smoothstep(0.56 - uHkWetness * 0.24, 0.72 - uHkWetness * 0.20, hkSPField) * smoothstep(0.05, 0.35, uHkWetness);

          // 1. Sample TRUE mirrored 3D Planar Reflection texture on road decks near active planeY
          float hkPlaneGate = smoothstep(4.2, 0.8, abs(vHkWorldPos.y - uHkReflPlaneY));
          if (uHkReflStrength > 0.02 && hkPlaneGate > 0.01 && vHkReflClip.w > 0.1) {
            vec2 reflUv = (vHkReflClip.xy / vHkReflClip.w) * 0.5 + 0.5;
            // Subtle micro-asphalt & puddle ripple distortion on reflection UVs
            float ripDistort = (uHkRain > 0.05 && hkSPMask > 0.05) ? hkRainRipples(hkSXZ, uHkTime) * 0.012 : 0.0;
            vec2 microDistort = (vec2(hkNoise2D(hkSXZ * 6.0), hkNoise2D(hkSXZ * 6.0 + 9.3)) - 0.5) * mix(0.018, 0.003, hkSPMask);
            vec2 sampleUv = clamp(reflUv + microDistort + vec2(ripDistort, ripDistort * 0.7), 0.002, 0.998);
            vec3 planarCol = texture2D(uHkReflTex, sampleUv).rgb;
            // Blend physically: crisp mirror inside puddles, soft glossy sheen on damp asphalt
            float reflWeight = clamp((uHkWetness * 0.30 + hkSPMask * 0.68 + uHkNight * 0.12) * hkFres * uHkReflStrength * hkPlaneGate, 0.0, 0.88);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, planarCol, reflWeight);
          }

          // 2. Subtle residual HK neon & warm golden grazing sheen for elevated decks beyond active planeY
          if (uHkNight > 0.1) {
            float neonBandA = sin(hkSXZ.x * 0.065 + hkSXZ.y * 0.035) * 0.5 + 0.5;
            float neonBandB = sin(hkSXZ.x * 0.03 - hkSXZ.y * 0.075 + 1.8) * 0.5 + 0.5;
            vec3 neonMix = mix(
              mix(vec3(1.0, 0.56, 0.18), vec3(0.08, 0.85, 1.0), neonBandA),
              vec3(1.0, 0.14, 0.48),
              neonBandB * 0.55
            );
            float streak = 0.55 + 0.45 * hkNoise2D(hkSXZ * vec2(0.85, 0.22));
            float wetBoost = (uHkWetness * 0.28 + hkSPMask * 0.52) * hkFres * uHkNight * mix(1.0, 0.35, hkPlaneGate * uHkReflStrength);
            gl_FragColor.rgb += neonMix * streak * wetBoost * 0.65;
          }
          if (uHkSunset > 0.1) {
            float gBoost = (uHkWetness * 0.22 + hkSPMask * 0.42) * hkFres * uHkSunset;
            gl_FragColor.rgb += vec3(1.0, 0.62, 0.28) * gBoost * 0.40;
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
        roughnessFactor = clamp(mix(roughnessFactor, 0.34, uHkWetness * 0.58), 0.16, 0.96);`,
      );
  };
  mat.needsUpdate = true;
}

/**
 * Injects grounded street-level Ambient Occlusion, architectural facade PBR micro-detail,
 * and vibrant night emissive Hong Kong urban window / street-level neon uplight bounce.
 */
export function upgradeBuildingMaterial(
  mat: THREE.MeshStandardMaterial,
  isGlass: boolean,
  u: WorldSurfaceUniforms,
): void {
  if (patchedMats.has(mat)) return;
  patchedMats.add(mat);

  mat.customProgramCacheKey = () => (isGlass ? 'hk_bldg_glass_v3' : 'hk_bldg_facade_v3');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHkWetness = u.uWetness;
    shader.uniforms.uHkNight = u.uNightFactor;
    shader.uniforms.uHkTime = u.uTime;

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
        uniform float uHkTime;
        varying vec3 vHkBldgWorldPos;
        varying vec3 vHkBldgWorldNormal;
        ${GLSL_NOISE_HELPERS}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Street-level Ambient Occlusion grounding buildings onto L1 pavements
        float hkBaseAO = mix(0.75, 1.0, smoothstep(4.2, 11.8, vHkBldgWorldPos.y));
        float hkBDist = length(cameraPosition - vHkBldgWorldPos);
        float hkBFade = 1.0 / (1.0 + hkBDist * 0.012);
        float hkFacadeTex = (hkNoise2D(vec2(vHkBldgWorldPos.x + vHkBldgWorldPos.z, vHkBldgWorldPos.y) * 2.2) - 0.5) * ${isGlass ? '0.04' : '0.08'} * hkBFade;
        diffuseColor.rgb *= hkBaseAO * (1.0 + hkFacadeTex);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(mix(roughnessFactor, ${isGlass ? '0.07' : '0.44'}, uHkWetness * 0.48), 0.05, 0.96);`,
      )
      .replace(
        '#include <tonemapping_fragment>',
        `// Warm/cool street-level HK shopfront uplight + HDR night skyscraper window life (linear HDR, fog-aware!)
        if (uHkNight > 0.15) {
          float hkWallMask = 1.0 - abs(vHkBldgWorldNormal.y);
          float hkShopGlow = smoothstep(18.0, 4.5, vHkBldgWorldPos.y) * hkWallMask;
          float hkWarmVar = hkNoise2D(floor(vHkBldgWorldPos.xz * 0.08));
          vec3 hkStreetBounce = mix(vec3(0.36, 0.20, 0.08), vec3(0.08, 0.28, 0.36), smoothstep(0.55, 0.85, hkWarmVar));
          gl_FragColor.rgb += hkStreetBounce * hkShopGlow * uHkNight * 0.28;

          // Subtle architectural HDR window sparkle on upper floors so night towers feel alive
          vec2 winCell = floor(vec2((vHkBldgWorldPos.x + vHkBldgWorldPos.z) * 0.36, vHkBldgWorldPos.y * 0.30));
          vec2 winFrac = fract(vec2((vHkBldgWorldPos.x + vHkBldgWorldPos.z) * 0.36, vHkBldgWorldPos.y * 0.30));
          float winRect = step(0.22, winFrac.x) * step(winFrac.x, 0.78) * step(0.26, winFrac.y) * step(winFrac.y, 0.74);
          float winSeed = hkHash21(winCell);
          float winLit = step(0.84, winSeed) * winRect * hkWallMask * smoothstep(12.0, 20.0, vHkBldgWorldPos.y);
          vec3 winCol = mix(vec3(1.15, 0.86, 0.52), vec3(0.65, 0.92, 1.25), fract(winSeed * 19.3));
          gl_FragColor.rgb += winCol * winLit * uHkNight * ${isGlass ? '0.36' : '0.18'};
        }
        #include <tonemapping_fragment>`,
      );
  };
  mat.needsUpdate = true;
}
