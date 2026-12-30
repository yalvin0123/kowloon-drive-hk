import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { LightPreset } from '../types';

export type WeatherMode = 'clear' | 'overcast' | 'rain';

export interface CinematicPostHandle {
  pass: ShaderPass;
  update: (params: {
    simTime: number;
    speedKmh: number;
    preset: LightPreset;
    weather: WeatherMode;
    camera: THREE.PerspectiveCamera;
    sunDir: THREE.Vector3;
    inTunnel: boolean;
    enabled: boolean;
    motionBlurEnabled?: boolean;
    angularVelX?: number;
    angularVelY?: number;
  }) => void;
}

const CINEMATIC_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0.0 },
    uSpeedNorm: { value: 0.0 },
    uAngularVel: { value: new THREE.Vector2(0.0, 0.0) },
    uMotionBlurEnabled: { value: 1.0 },
    uNightFactor: { value: 0.0 },
    uSunsetFactor: { value: 0.0 },
    uRainIntensity: { value: 0.0 },
    uOvercastFactor: { value: 0.0 },
    uSunScreenPos: { value: new THREE.Vector2(0.5, 0.7) },
    uSunVisibility: { value: 0.0 },
    uEnabled: { value: 1.0 },
    uAspect: { value: 1.777 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uSpeedNorm;
    uniform vec2 uAngularVel;
    uniform float uMotionBlurEnabled;
    uniform float uNightFactor;
    uniform float uSunsetFactor;
    uniform float uRainIntensity;
    uniform float uOvercastFactor;
    uniform vec2 uSunScreenPos;
    uniform float uSunVisibility;
    uniform float uEnabled;
    uniform float uAspect;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    // Sliding refractive camera-lens / windshield raindrops during HK Rain
    vec2 rainDropOffset(vec2 uv, float t) {
      vec2 grid = vec2(11.0 * uAspect, 9.0);
      vec2 st = uv * grid;
      vec2 id = floor(st);
      vec2 gv = fract(st) - 0.5;
      float n = hash12(id);
      float dropT = fract(t * (0.28 + n * 0.35) + n * 6.28);
      float y = mix(0.42, -0.42, dropT * dropT);
      float x = sin(dropT * 6.28 + n * 18.0) * 0.16;
      vec2 p = gv - vec2(x, y);
      p.y *= 0.62;
      float d = length(p);
      float mask = smoothstep(0.16, 0.04, d) * smoothstep(0.0, 0.12, dropT) * smoothstep(1.0, 0.85, dropT);
      return p * mask * 0.022;
    }

    void main() {
      if (uEnabled < 0.5 && uMotionBlurEnabled < 0.5) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }

      vec2 uv = vUv;

      // 1. Subtle refractive lens/windshield droplets in Rain
      if (uEnabled > 0.5 && uRainIntensity > 0.05) {
        vec2 dropOff = rainDropOffset(uv, uTime) + rainDropOffset(uv * 1.45 + 0.31, uTime * 1.2 + 2.1) * 0.65;
        uv = clamp(uv + dropOff * uRainIntensity, 0.001, 0.999);
      }

      // 2. True 8-Tap Camera-Velocity & Rotational Shutter Motion Blur (Forward Speed + Yaw/Drift Whip-Pan!)
      vec2 centerDelta = uv - vec2(0.5, 0.48);
      float radialDist = length(centerDelta);
      float speedFX = smoothstep(0.16, 1.0, uSpeedNorm);
      vec3 col;

      vec2 radialVel = centerDelta * speedFX * 0.0145 * smoothstep(0.10, 0.72, radialDist);
      // Camera angular pan velocity blurs the entire frame smoothly during rapid turns & drifts
      vec2 panVel = uAngularVel * (0.45 + radialDist * 0.65);
      vec2 totalVel = (radialVel + panVel) * uMotionBlurEnabled;
      float velMag = length(totalVel);

      if (velMag > 0.00055) {
        // Clamp extreme blur streaks so HUD/roads remain legible even during snap-camera switches
        float maxStreak = 0.032;
        if (velMag > maxStreak) {
          totalVel *= (maxStreak / velMag);
        }
        // Micro blue-noise shutter jitter removes multi-tap ghosting steps
        float jitter = hash12(gl_FragCoord.xy + fract(uTime * 17.3) * 100.0) - 0.5;
        vec3 accum = vec3(0.0);
        float wSum = 0.0;
        for (int i = 0; i < 8; i++) {
          float fi = (float(i) + 0.5 + jitter * 0.65) / 8.0 - 0.5;
          // Center-weighted Gaussian shutter kernel
          float w = exp(-fi * fi * 5.2);
          vec2 tapUv = clamp(uv - totalVel * fi * 2.0, 0.001, 0.999);
          accum += texture2D(tDiffuse, tapUv).rgb * w;
          wSum += w;
        }
        col = accum / wSum;

        // Subtle peripheral optical chromatic dispersion at high speed
        if (uEnabled > 0.5 && speedFX > 0.15) {
          float ca = speedFX * radialDist * 0.0024;
          col.r = mix(col.r, texture2D(tDiffuse, clamp(uv + centerDelta * ca, 0.001, 0.999)).r, 0.62);
          col.b = mix(col.b, texture2D(tDiffuse, clamp(uv - centerDelta * ca, 0.001, 0.999)).b, 0.62);
        }
      } else {
        col = texture2D(tDiffuse, uv).rgb;
      }

      if (uEnabled < 0.5) {
        gl_FragColor = vec4(max(col, 0.0), 1.0);
        return;
      }

      // 3. Optical Sun Glare / Anamorphic Lens Halo when facing sun in Day & Golden Hour
      if (uSunVisibility > 0.01) {
        vec2 sunDiff = (uv - uSunScreenPos) * vec2(uAspect, 1.0);
        float sunDist = length(sunDiff);
        float sunGlow = exp(-sunDist * 3.8) * 0.22 + exp(-sunDist * 12.0) * 0.28;
        float streak = exp(-abs(uv.y - uSunScreenPos.y) * 28.0) * exp(-abs(uv.x - uSunScreenPos.x) * 2.2) * 0.14;
        vec3 flareCol = mix(vec3(1.0, 0.95, 0.84), vec3(1.0, 0.62, 0.26), uSunsetFactor);
        col += flareCol * (sunGlow + streak) * uSunVisibility * (1.0 - uRainIntensity * 0.72) * (1.0 - uOvercastFactor * 0.65);
      }

      // 4. Filmic Hong Kong Color Grading (micro-contrast S-curve + crisp vibrance + subtle split-tone)
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 contrasted = mix(col, smoothstep(0.0, 1.0, col), mix(0.14, 0.08, uNightFactor));
      float maxC = max(contrasted.r, max(contrasted.g, contrasted.b));
      float minC = min(contrasted.r, min(contrasted.g, contrasted.b));
      float sat = maxC - minC;
      float vibAmt = mix(0.16, 0.22, uNightFactor) * (1.0 - uOvercastFactor * 0.35);
      col = mix(vec3(luma), contrasted, 1.0 + vibAmt * (1.0 - sat));

      // Split-tone polish: crisp subtropical daylight, warm golden amber, or cinematic emerald-indigo HK night
      vec3 dayShadow = vec3(0.97, 0.99, 1.03);
      vec3 sunsetGrade = vec3(1.04, 0.99, 0.93);
      vec3 nightShadow = vec3(0.93, 0.99, 1.06);
      vec3 nightHigh = vec3(1.04, 0.98, 0.94);
      vec3 grade = mix(dayShadow, sunsetGrade, uSunsetFactor);
      grade = mix(grade, mix(nightShadow, nightHigh, smoothstep(0.15, 0.85, luma)), uNightFactor);
      col *= grade;

      // 5. Subtle Cinematic Lens Vignette (enhances road depth & focal framing)
      float vig = 1.0 - smoothstep(0.42, 1.08, radialDist) * (0.20 + uNightFactor * 0.10 + speedFX * 0.08);
      col *= vig;

      // 6. Micro Blue-Noise Dithering (eliminates 8-bit gradient banding in sky/fog)
      float dither = (hash12(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) / 255.0;
      col += dither;

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

export function createCinematicPostPass(): CinematicPostHandle {
  const pass = new ShaderPass(CINEMATIC_SHADER);
  const tmpSunWorld = new THREE.Vector3();
  const tmpCamFwd = new THREE.Vector3();

  function update(params: {
    simTime: number;
    speedKmh: number;
    preset: LightPreset;
    weather: WeatherMode;
    camera: THREE.PerspectiveCamera;
    sunDir: THREE.Vector3;
    inTunnel: boolean;
    enabled: boolean;
    motionBlurEnabled?: boolean;
    angularVelX?: number;
    angularVelY?: number;
  }): void {
    const u = pass.uniforms;
    u.uTime.value = params.simTime;
    u.uEnabled.value = params.enabled ? 1.0 : 0.0;
    u.uMotionBlurEnabled.value = (params.motionBlurEnabled ?? true) ? 1.0 : 0.0;
    u.uSpeedNorm.value = Math.max(0, Math.min(1, (params.speedKmh - 32) / 185));
    u.uAngularVel.value.set(
      Math.max(-0.024, Math.min(0.024, params.angularVelX ?? 0)),
      Math.max(-0.018, Math.min(0.018, params.angularVelY ?? 0)),
    );
    u.uNightFactor.value = params.preset === 'night' ? 1.0 : 0.0;
    u.uSunsetFactor.value = params.preset === 'sunset' ? 1.0 : 0.0;
    u.uRainIntensity.value = params.weather === 'rain' ? (params.inTunnel ? 0.0 : 1.0) : 0.0;
    u.uOvercastFactor.value = params.weather === 'overcast' ? 0.85 : params.weather === 'rain' ? 1.0 : 0.0;
    u.uAspect.value = params.camera.aspect || 1.777;

    // Project sun into NDC for realistic optical sun flare
    if (params.preset === 'night' || params.inTunnel || params.sunDir.y < 0.01) {
      u.uSunVisibility.value = 0.0;
    } else {
      params.camera.getWorldDirection(tmpCamFwd);
      const facing = tmpCamFwd.dot(params.sunDir);
      if (facing > 0.25) {
        tmpSunWorld.copy(params.camera.position).addScaledVector(params.sunDir, 2000);
        tmpSunWorld.project(params.camera);
        u.uSunScreenPos.value.set(tmpSunWorld.x * 0.5 + 0.5, tmpSunWorld.y * 0.5 + 0.5);
        const edgeFade = Math.max(0, 1.0 - Math.max(Math.abs(tmpSunWorld.x), Math.abs(tmpSunWorld.y)) * 0.72);
        u.uSunVisibility.value = Math.min(1.0, (facing - 0.25) * 1.65) * edgeFade;
      } else {
        u.uSunVisibility.value = 0.0;
      }
    }
  }

  return { pass, update };
}
