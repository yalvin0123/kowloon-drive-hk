import {
  CAR_SPECS,
  getNearestRoad,
  KOWLOON_SPEED_CAMERAS,
  ll,
  phaseForHeading,
  sampleRoadSurface,
} from '../data/kowloonMap';
import { CollisionWorld } from './CollisionWorld';
import type {
  AICarAgent,
  InputState,
  SimState,
  TrafficLightController,
} from '../types';

export { CollisionWorld };

export interface PhysicsCallbacks {
  onViolation: (fineHKD: number, intersectionName: string) => void;
  onSpeedCamera?: (fineHKD: number, speedKmh: number, limitKmh: number, roadName: string) => void;
  onShift?: (gear: number) => void;
}

const GRAVITY = 9.81;

/**
 * 120Hz Dynamic Bicycle + Pacejka Magic Formula Tire Vehicle Physics Engine
 * with grip-limited progressive steering, combined-slip friction circle, ABS/ESC,
 * rev limiter, standstill reverse delay, and spatial OBB/circle + seawall collisions.
 * Coordinate convention: +X East, +Y Up, -Z North (yaw=0 faces North -Z; +yaw turns Left CCW).
 */
export function stepVehiclePhysics(
  state: SimState,
  input: InputState,
  dt: number,
  collisionWorld: CollisionWorld,
  trafficLights: TrafficLightController[],
  aiAgents: AICarAgent[],
  callbacks: PhysicsCallbacks,
): void {
  const spec = CAR_SPECS[state.carType];
  const keys = input.keys;

  const throttleIn =
    keys['KeyW'] || keys['ArrowUp'] || input.touch.gas ? 1 : 0;
  const brakeIn =
    keys['KeyS'] || keys['ArrowDown'] || input.touch.brake ? 1 : 0;
  const steerLeft =
    keys['KeyA'] || keys['ArrowLeft'] || input.touch.left ? 1 : 0;
  const steerRight =
    keys['KeyD'] || keys['ArrowRight'] || input.touch.right ? 1 : 0;
  const handbrake = keys['Space'] ? 1 : 0;

  // Forward unit vector (yaw=0 -> -Z) and Right unit vector (+X when yaw=0)
  const fx = -Math.sin(state.yaw);
  const fz = -Math.cos(state.yaw);
  const rx = Math.cos(state.yaw);
  const rz = -Math.sin(state.yaw);

  // Local frame velocities: +vLong = forward, +vLat = right
  const vLong = state.vx * fx + state.vz * fz;
  const vLat = state.vx * rx + state.vz * rz;
  const speed = Math.hypot(state.vx, state.vz);

  const lf = 1.34;
  const lr = 1.42;
  const wheelbase = lf + lr;
  const muBaseF = state.carType === 'gtr' ? 1.18 : 1.02;
  const muBaseR = state.carType === 'gtr' ? 1.22 : 1.04;
  const muAvg = (muBaseF + muBaseR) * 0.5;

  // Grip-limited, speed-sensitive progressive steering (prevents high-speed tire saturation & snap spins)
  const rawSteer = steerLeft - steerRight; // +1 = left, -1 = right
  const steerCurve = spec.steerMax / (1.0 + (speed / 22.0) ** 1.65);
  const aLatMax = 1.08 * muAvg * GRAVITY;
  const gripCap =
    speed > 6.0
      ? Math.atan((wheelbase * aLatMax * (state.carType === 'gtr' ? 1.24 : 1.16)) / (speed * speed))
      : spec.steerMax;
  const maxAllowedSteer = Math.max(0.032, Math.min(spec.steerMax, steerCurve, gripCap));
  const targetSteer = rawSteer * maxAllowedSteer;
  const steerRate = rawSteer !== 0 ? 7.6 : 13.0;
  state.steerAngle += (targetSteer - state.steerAngle) * Math.min(1, dt * steerRate);

  // Automatic / Manual transmission + clean Forward/Reverse state machine with standstill delay
  let thr = throttleIn;
  let brk = brakeIn;

  if (state.autoGear) {
    if (state.gear === -1) {
      // Currently in Reverse
      if (throttleIn > 0 && vLong < -0.35) {
        // W while reversing brakes smoothly to a stop first
        thr = 0;
        brk = throttleIn;
        state.standstillTime = 0;
      } else if (throttleIn > 0 && vLong >= -0.35) {
        state.gear = 1;
        state.reversing = false;
        thr = throttleIn;
        brk = 0;
        state.standstillTime = 0;
      } else if (brakeIn > 0) {
        // S accelerates backward in Reverse
        thr = brakeIn;
        brk = 0;
        state.standstillTime = 0;
      } else {
        thr = 0;
        brk = 0;
        if (Math.abs(vLong) < 0.15) {
          state.standstillTime += dt;
        }
      }
    } else {
      // Forward gears: require a deliberate ~0.32s brake hold at standstill before engaging Reverse
      if (brakeIn > 0 && vLong > 0.35) {
        thr = 0;
        brk = brakeIn;
        state.standstillTime = 0;
      } else if (brakeIn > 0 && vLong <= 0.35) {
        state.standstillTime += dt;
        if (state.standstillTime >= 0.32) {
          state.gear = -1;
          state.reversing = true;
          thr = brakeIn;
          brk = 0;
          state.standstillTime = 0;
        } else {
          thr = 0;
          brk = brakeIn;
        }
      } else {
        state.standstillTime = 0;
      }
    }
  } else {
    state.reversing = state.gear === -1;
    state.standstillTime = 0;
  }

  state.braking = brk > 0.05 || handbrake > 0.5;
  state.shiftCooldown = Math.max(0, state.shiftCooldown - dt);

  // Wheel RPM & Engine RPM
  const gearIdx = Math.max(0, Math.min(spec.gears.length - 1, Math.abs(state.gear) - 1));
  const gearRatio = state.gear === -1 ? 3.55 : spec.gears[gearIdx];
  const wheelOmega = Math.abs(vLong) / spec.wheelRadius;
  const wheelRpm = (wheelOmega * 60) / (2 * Math.PI);
  const coupledRpm = wheelRpm * gearRatio * spec.finalDrive;
  const targetRpm = Math.max(
    spec.idleRpm + thr * 1800,
    Math.min(spec.redline, coupledRpm + thr * 280),
  );
  state.rpm += (targetRpm - state.rpm) * Math.min(1, dt * 13);
  if (state.rpm > spec.redline) state.rpm = spec.redline;

  // Auto upshift / downshift
  if (state.autoGear && state.gear >= 1 && state.shiftCooldown <= 0) {
    const shiftCheckRpm = Math.max(state.rpm, coupledRpm);
    if (shiftCheckRpm > spec.redline * 0.91 && state.gear < spec.gears.length && thr > 0.15) {
      state.gear++;
      state.shiftCooldown = 0.28;
      callbacks.onShift?.(state.gear);
    } else if (state.rpm < spec.redline * 0.35 && state.gear > 1) {
      state.gear--;
      state.shiftCooldown = 0.25;
      callbacks.onShift?.(state.gear);
    }
  }

  // Realistic torque curve + twin-turbo boost spool + soft rev limiter
  const rpmNorm = Math.max(0, Math.min(1, (state.rpm - spec.idleRpm) / (spec.redline - spec.idleRpm)));
  const torqueShape = (0.68 + 0.36 * Math.sin(rpmNorm * Math.PI * 0.88)) * (1 - 0.14 * Math.max(0, rpmNorm - 0.82) / 0.18);
  const targetBoost =
    state.carType === 'gtr'
      ? thr * (0.25 + 1.15 * Math.min(1, rpmNorm * 1.4))
      : thr * (0.18 + 0.78 * Math.min(1, rpmNorm * 1.3));
  state.boostBar += (targetBoost - state.boostBar) * Math.min(1, dt * 5.5);

  let revLimiter = 1.0;
  if (coupledRpm > spec.redline * 0.98) {
    revLimiter = Math.max(0, 1.0 - (coupledRpm - spec.redline * 0.98) / (spec.redline * 0.025));
  }
  // Electronic speed governor: BMW X3 M40i ~250 km/h (69.5 m/s); GT-R governed naturally by 6th gear redline (~313 km/h)
  if (state.carType === 'x3' && vLong > 69.5 && state.gear >= 1) {
    revLimiter = 0;
  }

  // Brief transmission shift torque dip (0.12s) for authentic DCT/ZF gear changes
  const shiftTorqueScale = state.shiftCooldown > 0.16 && state.gear > 1 ? 0.28 : 1.0;
  const engineTorque =
    spec.maxTorque * torqueShape * thr * revLimiter * shiftTorqueScale * (state.gear === -1 ? 0.58 : 1.0);
  const driveSign = state.gear === -1 ? -1 : 1;
  // Realistic Hong Kong street-tire longitudinal traction envelope (~0.62g peak launch) -> 0-100 km/h in ~5.5s
  const maxTractionForce = spec.mass * GRAVITY * 0.62;
  let fDrive = ((engineTorque * gearRatio * spec.finalDrive * 0.88) / spec.wheelRadius) * driveSign;
  fDrive = Math.max(-maxTractionForce, Math.min(maxTractionForce, fDrive));

  // Reverse top speed governor (~46 km/h)
  if (state.gear === -1 && vLong < -12.8) {
    fDrive = 0;
  }

  // Braking + ABS modulation + Aero drag + Rolling resistance
  const aeroDrag = -0.5 * 1.225 * spec.dragCoeff * 2.25 * vLong * Math.abs(vLong);
  const rollingRes = -Math.sign(vLong) * (Math.abs(vLong) > 0.04 ? spec.mass * 0.14 : 0);

  let fBrakeService = 0;
  let fBrakeHand = 0;
  state.absActive = false;
  if (brk > 0 || handbrake > 0) {
    const rawService = brk * spec.brakeForce;
    const rawHand = handbrake * spec.brakeForce * 0.62;
    const rawTotal = rawService + rawHand;
    if (Math.abs(vLong) > 0.04 && rawTotal > 0) {
      const stopClamp = (Math.abs(vLong) * spec.mass) / dt;
      const totalApplied = Math.min(rawTotal, stopClamp);
      const scale = totalApplied / rawTotal;
      const dir = -Math.sign(vLong);
      fBrakeService = dir * rawService * scale;
      fBrakeHand = dir * rawHand * scale;
      state.absActive = brk > 0.7 && Math.abs(vLong) > 7.5;
    } else if (thr < 0.05) {
      state.vx *= 0.7;
      state.vz *= 0.7;
    }
  }
  const fBrake = fBrakeService + fBrakeHand;

  // Dynamic weight transfer (clamped for realistic anti-dive/anti-squat suspension travel)
  const cgH = state.carType === 'gtr' ? 0.48 : 0.66;
  const Iz = spec.mass * (lf * lr) * 1.18;

  const fzStaticF = (spec.mass * GRAVITY * lr) / wheelbase;
  const fzStaticR = (spec.mass * GRAVITY * lf) / wheelbase;
  const rawTransfer = (spec.mass * state.longAccel * cgH) / wheelbase;
  const transfer = Math.max(-fzStaticR * 0.56, Math.min(fzStaticF * 0.56, rawTransfer));
  const FzF = Math.max(1800, fzStaticF - transfer);
  const FzR = Math.max(1800, fzStaticR + transfer);

  const delta = state.steerAngle;
  const cosD = Math.cos(delta);
  const sinD = Math.sin(delta);

  let aLong = (fDrive + fBrake + aeroDrag + rollingRes) / spec.mass;
  let aLat = 0;

  if (Math.abs(vLong) < 2.2) {
    // Smooth low-speed Ackermann kinematic model (zero Pacejka low-speed oscillation)
    const kinYawRate = (vLong / wheelbase) * Math.tan(delta);
    state.yawRate += (kinYawRate - state.yawRate) * Math.min(1, dt * 18);
    const latDamp = -vLat * 10.5;
    aLat = latDamp;
    state.slipRatio = handbrake > 0.5 && Math.abs(vLong) > 0.8 ? 0.45 : 0;
  } else {
    // Full Dynamic Bicycle + Pacejka Magic Formula + Combined-Slip Friction Circle + ESC
    const vF_lat = (vLat - lf * state.yawRate) * cosD + vLong * sinD;
    const vF_long = Math.max(2.0, Math.abs(vLong * cosD - (vLat - lf * state.yawRate) * sinD));
    const alphaF = Math.atan2(vF_lat, vF_long);

    const vR_lat = vLat + lr * state.yawRate;
    const vR_long = Math.max(2.0, Math.abs(vLong));
    const alphaR = Math.atan2(vR_lat, vR_long);

    const B = state.carType === 'gtr' ? 10.2 : 8.6;
    const C = 1.38;
    const muF = muBaseF;
    const muR = muBaseR * (handbrake > 0.5 ? 0.36 : 1.0);

    // Friction circle (65% front / 35% rear brake bias, 35% front / 65% rear AWD torque split)
    const fxF = fDrive * 0.35 + fBrakeService * 0.65;
    const fxR = fDrive * 0.65 + fBrakeService * 0.35 + fBrakeHand;
    const utilF = Math.min(0.88, Math.abs(fxF) / Math.max(1200, muF * FzF));
    const utilR = Math.min(0.88, Math.abs(fxR) / Math.max(1200, muR * FzR));
    const latScaleF = Math.sqrt(Math.max(0.32, 1.0 - 0.62 * utilF * utilF));
    const latScaleR = Math.sqrt(Math.max(0.38, 1.0 - 0.52 * utilR * utilR));

    const Fyf = -muF * latScaleF * FzF * Math.sin(C * Math.atan(B * alphaF));
    const Fyr = -muR * latScaleR * FzR * Math.sin(C * Math.atan(B * alphaR));

    // Yaw acceleration (+yaw = left turn)
    const yawAccel = (-lf * Fyf * cosD + lr * Fyr) / Iz;
    state.yawRate += yawAccel * dt;
    state.yawRate *= Math.exp(-dt * 1.2);

    aLong = (fDrive + fBrake + aeroDrag + rollingRes + Fyf * sinD) / spec.mass;
    aLat = (Fyf * cosD + Fyr) / spec.mass;

    // Electronic Stability Control (VDC / DSC): respects actual friction-circle lateral grip & damps body sideslip
    // Yields completely while handbrake is pulled so intentional drifts work and recover smoothly on release
    if (handbrake < 0.5 && speed > 4.0 && vLong > 0) {
      const availLatG = muAvg * GRAVITY * Math.min(latScaleF, latScaleR) * 0.92;
      const maxSafeYaw = availLatG / Math.max(4.5, vLong);
      const beta = Math.atan2(vLat, Math.max(2.0, vLong));
      const rawOmegaTarget = Math.max(
        -maxSafeYaw,
        Math.min(maxSafeYaw, (vLong / wheelbase) * Math.tan(delta)),
      );
      // Counter-stabilize excess body sideslip beta (turning right => vLat < 0, beta < 0 => reduce negative yawRate)
      const betaCorrection = Math.abs(beta) > 0.06 ? -Math.sign(beta) * (Math.abs(beta) - 0.06) * 2.2 : 0;
      const omegaTarget = rawOmegaTarget + betaCorrection;

      const excessRearSlip = Math.max(0, Math.abs(alphaR) - 0.085);
      const excessBeta = Math.max(0, Math.abs(beta) - 0.06);
      const yawErr = Math.abs(state.yawRate - omegaTarget);
      if (excessRearSlip > 0 || excessBeta > 0 || yawErr > 0.14) {
        const escGain = 5.0 + excessRearSlip * 22.0 + excessBeta * 26.0 + Math.max(0, yawErr - 0.14) * 8.0;
        state.yawRate += (omegaTarget - state.yawRate) * Math.min(1, dt * escGain);
      }
    }

    const slipAngle = Math.max(Math.abs(alphaF), Math.abs(alphaR));
    state.slipRatio = Math.min(1, slipAngle * 2.1 + (handbrake > 0.5 && speed > 5 ? 0.65 : 0));
  }

  // World-space integration preserves exact centripetal/Coriolis inertia
  state.vx += (fx * aLong + rx * aLat) * dt;
  state.vz += (fz * aLong + rz * aLat) * dt;

  // Complete stop deadzone to avoid micro-creep
  if (thr < 0.05 && Math.hypot(state.vx, state.vz) < 0.06) {
    state.vx = 0;
    state.vz = 0;
    state.yawRate *= 0.8;
  }

  state.x += state.vx * dt;
  state.z += state.vz * dt;
  state.yaw += state.yawRate * dt;
  state.wheelSpin += (vLong / spec.wheelRadius) * dt;

  // Smooth suspension body roll & pitch telemetry
  // Positive rotation.x lifts the front (-Z nose rises = squat under acceleration; nose dives under braking)
  state.longAccel += (aLong - state.longAccel) * Math.min(1, dt * 10);
  state.latAccel += (aLat - state.latAccel) * Math.min(1, dt * 10);
  const targetPitch = Math.max(-0.048, Math.min(0.048, state.longAccel * spec.pitchFactor));
  const targetRoll = Math.max(-0.075, Math.min(0.075, state.latAccel * spec.rollFactor));
  state.pitch += (targetPitch - state.pitch) * Math.min(1, dt * 9);
  state.roll += (targetRoll - state.roll) * Math.min(1, dt * 9);

  // Grade-Separated Flyover Surface Elevation & Concrete Parapet Guardrail Constraints
  const surf = sampleRoadSurface(state.x, state.z, state.y);
  state.y += (surf.y - state.y) * Math.min(1, dt * 18);
  state.onFlyover = surf.onFlyover;

  if (surf.onFlyover && surf.flyoverSeg) {
    const seg = surf.flyoverSeg;
    const rxSeg = -seg.uz;
    const rzSeg = seg.ux;
    const maxLat = seg.hw - 1.15;
    const minMedLat = 1.32; // Central concrete New Jersey divider (half-width 0.38m + car half-width 0.94m)
    if (Math.abs(surf.lateralSigned) > maxLat) {
      const sign = Math.sign(surf.lateralSigned);
      state.x = surf.projX + rxSeg * sign * maxLat;
      state.z = surf.projZ + rzSeg * sign * maxLat;
      // Reflect outward velocity smoothly off concrete flyover parapet
      const vn = state.vx * (rxSeg * sign) + state.vz * (rzSeg * sign);
      if (vn > 0) {
        state.vx -= 1.2 * vn * (rxSeg * sign);
        state.vz -= 1.2 * vn * (rzSeg * sign);
      }
      state.vx *= 0.94;
      state.vz *= 0.94;
      state.yawRate *= 0.72;
    } else if (Math.abs(surf.lateralSigned) < minMedLat && state.y > 2.6) {
      const sign = surf.lateralSigned >= 0 ? 1 : -1;
      state.x = surf.projX + rxSeg * sign * minMedLat;
      state.z = surf.projZ + rzSeg * sign * minMedLat;
      const vn = state.vx * (rxSeg * sign) + state.vz * (rzSeg * sign);
      if (vn < 0) {
        state.vx -= 1.2 * vn * (rxSeg * sign);
        state.vz -= 1.2 * vn * (rzSeg * sign);
      }
      state.vx *= 0.95;
      state.vz *= 0.95;
      state.yawRate *= 0.76;
    }
  }

  // Spatial OBB (buildings/landmarks) + Circle (trees/poles/flyover piers) + Kowloon seawall collision
  collisionWorld.resolveVehicle(state);

  // Soft AI vehicle collision avoidance / bump (grade-separated by elevation!)
  for (let i = 0; i < aiAgents.length; i++) {
    const a = aiAgents[i];
    if (Math.abs(state.y - a.y) > 2.5) continue;
    const dx = state.x - a.x;
    const dz = state.z - a.z;
    const minDist = a.type === 'bus' ? 3.5 : a.type === 'minibus_green' || a.type === 'minibus_red' ? 2.9 : 2.6;
    const d2 = dx * dx + dz * dz;
    if (d2 < minDist * minDist && d2 > 1e-5) {
      const d = Math.sqrt(d2);
      const nx = dx / d;
      const nz = dz / d;
      state.x += nx * (minDist - d) * 0.7;
      state.z += nz * (minDist - d) * 0.7;
      const vn = state.vx * nx + state.vz * nz;
      if (vn < 0) {
        state.vx -= 1.2 * vn * nx;
        state.vz -= 1.2 * vn * nz;
      }
      state.yawRate *= 0.72;
      a.speed *= 0.4;
    }
  }
}

// Pre-project HK Speed Enforcement Cameras once at module load (zero per-frame lat/lon conversions!)
const SPEED_CAMERA_WORLD = KOWLOON_SPEED_CAMERAS.map((sc) => {
  const [x, z] = ll(sc.lat, sc.lon);
  return { sc, x, z };
});

/**
 * Runs statutory Hong Kong speed limit tracking, speed enforcement cameras, and red-light cameras
 * once per frame (instead of 2-6x inside high-frequency physics substeps) to eliminate redundant CPU scans.
 */
export function stepRoadRulesAndEnforcement(
  state: SimState,
  trafficLights: TrafficLightController[],
  callbacks: PhysicsCallbacks,
): void {
  const speed = Math.hypot(state.vx, state.vz);
  const speedKmh = speed * 3.6;
  const fx = -Math.sin(state.yaw);
  const fz = -Math.cos(state.yaw);

  // Statutory Hong Kong Speed Limit Zone Tracking (50 / 70 / 80 km/h)
  const currentRoad = getNearestRoad(state.x, state.z, state.y);
  state.speedLimit = currentRoad.speedLimit;
  state.overspeeding = speedKmh > state.speedLimit + 5;

  // Hong Kong Speed Enforcement Cameras (fine when >15 km/h over statutory zone limit)
  if (speedKmh > state.speedLimit + 15) {
    for (let i = 0; i < SPEED_CAMERA_WORLD.length; i++) {
      const { sc, x: scx, z: scz } = SPEED_CAMERA_WORLD[i];
      if (state.simTime - sc.lastTriggeredAt < 10.0) continue;
      if (Math.abs(state.y - sc.baseY) > 2.8) continue;
      const dx = state.x - scx;
      const dz = state.z - scz;
      if (dx * dx + dz * dz < 18 * 18 && speedKmh > sc.speedLimit + 15) {
        sc.lastTriggeredAt = state.simTime;
        state.violationCount++;
        const fine = speedKmh > sc.speedLimit + 30 ? 600 : 450;
        state.finesHKD += fine;
        state.flashAlpha = 0.92;
        callbacks.onSpeedCamera?.(fine, Math.round(speedKmh), sc.speedLimit, sc.roadName);
      }
    }
  }

  // Hong Kong Red-Light Camera Enforcement (ground-level intersections only)
  if (speed > 2.2 && !state.onFlyover) {
    for (let i = 0; i < trafficLights.length; i++) {
      const tl = trafficLights[i];
      if (state.simTime - tl.lastViolatedAt < 8.0) continue;
      if (Math.abs(state.x - tl.x) < tl.hw * 0.65 && Math.abs(state.z - tl.z) < tl.hd * 0.65) {
        const activePhase = phaseForHeading(tl, fx, fz);
        if (activePhase === 'red') {
          tl.lastViolatedAt = state.simTime;
          state.violationCount++;
          state.finesHKD += 600;
          state.flashAlpha = 1.0;
          callbacks.onViolation(600, tl.name || 'Kowloon Signal');
        }
      }
    }
  }
}
