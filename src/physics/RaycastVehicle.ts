import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { RapierWorld } from './RapierWorld';
import { DEFAULT_VEHICLE_SPEC, type VehicleSpec } from '../data/vehicleSpecs';

export interface VehicleTelemetry {
  speedKmh: number;
  speedMs: number;
  rpm: number;
  gear: number; // -1=R, 0=N, 1..6
  autoGear: boolean;
  steerAngle: number;
  wheelSpinRad: number;
  suspensionOffset: number[]; // [FL, FR, RL, RR] vertical travel (m)
  slipRatio: number;
  absActive: boolean;
  tcsActive: boolean;
  braking: boolean;
  reversing: boolean;
  boostBar: number;
  groundClearance: number; // average distance below rest contact (0 on asphalt, >0 airborne)
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  headingYaw: number; // Three.js yaw (0 = North -Z)
}

export interface VehicleControlsInput {
  throttle: number;   // 0..1
  brake: number;      // 0..1
  steer: number;      // -1 right .. +1 left
  handbrake: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
}

/**
 * 4-wheel raycast suspension + Pacejka combined-slip tire model running on Rapier3D.
 * Defaults to 2013 Nissan GT-R R35 Black Edition (ATTESA E-TS AWD, 545 hp / 628 Nm).
 * Parameterized via VehicleSpec for all 7 Milestone 1/2 vehicles.
 */
const GRAVITY = 9.81;

export class RaycastVehicle {
  public body!: RAPIER.RigidBody;
  public chassisCollider!: RAPIER.Collider;

  public autoGear = true;
  public absEnabled = true;
  public tcsEnabled = true;
  public wetRoad = false;

  public readonly spec: VehicleSpec;
  private readonly staticSag: number;
  private readonly rayMax: number;

  private gear = 1;
  private rpm = DEFAULT_VEHICLE_SPEC.idleRpm;
  private steerAngle = 0;
  private wheelSpin = 0;
  private shiftCooldown = 0;
  private standstillReverseTimer = 0;
  private prevCompression = [0.1, 0.1, 0.1, 0.1];
  private suspOffset = [0, 0, 0, 0];
  private absActive = false;
  private tcsActive = false;
  private slipRatio = 0;
  private boostBar = 0;
  private lastBraking = false;
  private lastReversing = false;
  private lastGroundClearance = 0;

  // Exact local wheel attachment points (above hub by equilibrium static sag so rest height = 0 offset)
  private wheelMounts: THREE.Vector3[];

  // Reusable scratch objects (zero GC churn at 120 Hz)
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _up = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _vel = new THREE.Vector3();
  private readonly _angVel = new THREE.Vector3();
  private readonly _wMountWorld = new THREE.Vector3();
  private readonly _rayDir = new THREE.Vector3();
  private readonly _rVec = new THREE.Vector3();
  private readonly _ptVel = new THREE.Vector3();
  private readonly _wheelFwd = new THREE.Vector3();
  private readonly _wheelRight = new THREE.Vector3();
  private readonly _force = new THREE.Vector3();

  constructor(
    private rapierWorld: RapierWorld,
    wheelRestLocal: THREE.Vector3[],
    spawnPos: THREE.Vector3,
    spawnYaw: number,
    spec: VehicleSpec = DEFAULT_VEHICLE_SPEC,
  ) {
    this.spec = spec;
    this.staticSag = (spec.massKg * GRAVITY) / (4 * spec.springK);
    this.rayMax = Math.max(spec.suspRest, 2 * this.staticSag) + spec.wheelRadius + 0.22;
    this.rpm = spec.idleRpm;
    this.prevCompression = [this.staticSag, this.staticSag, this.staticSag, this.staticSag];
    this.wheelMounts = wheelRestLocal.map(
      (p) => new THREE.Vector3(p.x, p.y + this.staticSag, p.z),
    );
    this.createBody(spawnPos, spawnYaw);
  }

  private createBody(spawnPos: THREE.Vector3, spawnYaw: number): void {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), spawnYaw);
    const [hx, hy, hz] = this.spec.chassisHalfExtents;
    const rbDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawnPos.x, spawnPos.y + 0.65, spawnPos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.08)
      .setAngularDamping(1.15)
      .setCanSleep(false)
      .setCcdEnabled(true);
    this.body = this.rapierWorld.world.createRigidBody(rbDesc);

    // Lowered box collider matching vehicle center of mass
    const colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(0, this.spec.chassisCenterY, 0)
      .setMass(this.spec.massKg)
      .setFriction(0.28)
      .setRestitution(0.05);
    this.chassisCollider = this.rapierWorld.world.createCollider(colDesc, this.body);
  }

  public teleport(pos: THREE.Vector3, yaw: number): void {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body.setTranslation({ x: pos.x, y: pos.y + 0.55, z: pos.z }, true);
    this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.gear = 1;
    this.rpm = this.spec.idleRpm;
    this.steerAngle = 0;
    this.standstillReverseTimer = 0;
    this.prevCompression = [this.staticSag, this.staticSag, this.staticSag, this.staticSag];
    this.suspOffset = [0, 0, 0, 0];
    this.lastGroundClearance = 0;
  }

  public step(input: VehicleControlsInput, dt: number): void {
    const s = this.spec;
    const MASS = s.massKg;
    const WHEEL_RADIUS = s.wheelRadius;
    const GROUND_LIFT = s.groundLift;
    const SUSP_REST = s.suspRest;
    const RAY_MAX = this.rayMax;
    const K_SPRING = s.springK;
    const C_BUMP = s.damperBump;
    const C_REBOUND = s.damperRebound;
    const K_ARB = s.arbK;
    const STATIC_SAG = this.staticSag;
    const GEARS = s.gears;
    const UPSHIFT_SPEEDS_KMH = s.upshiftKmh;
    const DOWNSHIFT_SPEEDS_KMH = s.downshiftKmh;
    const FINAL_DRIVE = s.finalDrive;
    const IDLE_RPM = s.idleRpm;
    const REDLINE_RPM = s.redlineRpm;
    const MAX_TORQUE_NM = s.maxTorqueNm;
    const BRAKE_FORCE_N = s.brakeForceN;

    const t = this.body.translation();
    const rot = this.body.rotation();
    this._pos.set(t.x, t.y, t.z);
    this._quat.set(rot.x, rot.y, rot.z, rot.w);

    const lv = this.body.linvel();
    const av = this.body.angvel();
    this._vel.set(lv.x, lv.y, lv.z);
    this._angVel.set(av.x, av.y, av.z);

    this._up.set(0, 1, 0).applyQuaternion(this._quat);
    this._fwd.set(0, 0, -1).applyQuaternion(this._quat); // -Z forward!
    this._right.set(1, 0, 0).applyQuaternion(this._quat);
    this._rayDir.copy(this._up).negate();

    const vLong = this._vel.dot(this._fwd);
    const speedMs = this._vel.length();

    // Speed-sensitive progressive steering
    const maxSteer = s.steerMaxRad / (1.0 + Math.pow(speedMs / 24.0, 1.45));
    const targetSteer = input.steer * Math.max(0.06, maxSteer);
    const steerRate = Math.abs(input.steer) > 0.05 ? 7.5 : 12.5;
    this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, dt * steerRate);

    // Transmission state machine (automatic reverse with brief standstill hold)
    let thr = input.throttle;
    let brk = input.brake;
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);

    if (!this.autoGear) {
      if (input.shiftUp && this.shiftCooldown <= 0 && this.gear < GEARS.length) {
        this.gear++;
        this.shiftCooldown = 0.22;
      } else if (input.shiftDown && this.shiftCooldown <= 0 && this.gear > -1) {
        this.gear--;
        this.shiftCooldown = 0.22;
      }
      this.lastReversing = this.gear === -1;
    } else {
      if (this.gear === -1) {
        if (input.throttle > 0.1 && vLong < -0.4) {
          thr = 0; brk = input.throttle;
        } else if (input.throttle > 0.1 && vLong >= -0.4) {
          this.gear = 1; thr = input.throttle; brk = 0;
        } else if (input.brake > 0.1) {
          thr = input.brake; brk = 0;
        } else {
          thr = 0; brk = 0;
        }
        this.lastReversing = true;
      } else {
        this.lastReversing = false;
        if (input.brake > 0.1 && vLong > 0.5) {
          thr = 0; brk = input.brake; this.standstillReverseTimer = 0;
        } else if (input.brake > 0.1 && vLong <= 0.5) {
          this.standstillReverseTimer += dt;
          if (this.standstillReverseTimer >= 0.28) {
            this.gear = -1; thr = input.brake; brk = 0; this.standstillReverseTimer = 0;
          } else {
            thr = 0; brk = input.brake;
          }
        } else {
          this.standstillReverseTimer = 0;
        }
      }
    }

    this.lastBraking = brk > 0.08 || input.handbrake;

    // Engine RPM & smooth DCT auto shifts (B199/B183: never stuck in Gear 1!)
    const speedKmh = Math.abs(vLong) * 3.6;
    const activeGear = this.gear === 0 ? 1 : Math.abs(this.gear);
    const ratio = this.gear === -1 ? s.reverseRatio : GEARS[Math.max(0, Math.min(GEARS.length - 1, activeGear - 1))];
    const wheelRpm = (Math.abs(vLong) / WHEEL_RADIUS) * (60 / Math.PI / 2);
    const coupledRpm = wheelRpm * ratio * FINAL_DRIVE;
    const tgtRpm = Math.max(IDLE_RPM + thr * 1650, Math.min(REDLINE_RPM, coupledRpm + thr * 220));
    this.rpm += (tgtRpm - this.rpm) * Math.min(1, dt * 14);

    if (this.autoGear && this.gear >= 1 && this.shiftCooldown <= 0) {
      const upSpeed = UPSHIFT_SPEEDS_KMH[this.gear - 1] ?? 999;
      const upRpm = this.gear === 4 && GEARS.length === 6 ? 5050 : s.upshiftRpm;
      if (
        this.gear < GEARS.length &&
        (
          (Math.max(this.rpm, coupledRpm) >= upRpm && thr > 0.08) ||
          speedKmh >= upSpeed
        )
      ) {
        this.gear++;
        this.shiftCooldown = 0.18;
      } else if (this.gear > 1) {
        const downSpeed = DOWNSHIFT_SPEEDS_KMH[this.gear - 2] ?? 0;
        if (coupledRpm < REDLINE_RPM * 0.30 && speedKmh < downSpeed) {
          this.gear--;
          this.shiftCooldown = 0.22;
        }
      }
    }

    const rpmNorm = Math.max(0, Math.min(1, (this.rpm - IDLE_RPM) / Math.max(1, REDLINE_RPM - IDLE_RPM)));
    // EV: instant flat torque from 0 RPM, tapering smoothly at top speed; ICE: curved torque band
    const torqueCurve = s.isElectric
      ? Math.max(0.38, 1.0 - Math.max(0, rpmNorm - 0.52) * 0.95)
      : 0.76 + 0.34 * Math.sin(rpmNorm * Math.PI * 0.85);
    // Top-speed governor (e.g. ~82 km/h for HK double-decker buses)
    const govCut =
      s.maxSpeedKmh && this.gear !== -1
        ? Math.max(0, Math.min(1, (s.maxSpeedKmh - speedKmh) / 6.0))
        : 1.0;
    // Lock turbo boost to 0 in Reverse or non-turbo / EV vehicles
    const targetBoost =
      !s.hasTurbo || this.gear === -1 ? 0 : thr * (0.25 + (s.maxBoostBar - 0.25) * Math.min(1, rpmNorm * 1.35));
    this.boostBar += (targetBoost - this.boostBar) * Math.min(1, dt * (this.gear === -1 ? 10.0 : 5.0));
    const revLim = !s.isElectric && coupledRpm > REDLINE_RPM * 0.995 ? 0.0 : 1.0;
    const driveSign = this.gear === -1 ? -1 : 1;
    const totalWheelTorque = (this.gear === 0 ? 0 : MAX_TORQUE_NM * torqueCurve * thr * revLim * govCut * ratio * FINAL_DRIVE * 0.92) * driveSign;

    // 4-wheel raycasts & suspension forces
    const compressions = [0, 0, 0, 0];
    const hitLoads = [0, 0, 0, 0];
    const hitPts: (THREE.Vector3 | null)[] = [null, null, null, null];
    const hitMus = [1.2, 1.2, 1.2, 1.2];

    this.absActive = false;
    this.tcsActive = false;
    let peakSlip = 0;

    let wheelsOnGround = 0;
    let clearanceSum = 0;
    for (let i = 0; i < 4; i++) {
      this._wMountWorld.copy(this.wheelMounts[i]).applyQuaternion(this._quat).add(this._pos);
      const ray = new RAPIER.Ray(
        { x: this._wMountWorld.x, y: this._wMountWorld.y, z: this._wMountWorld.z },
        { x: this._rayDir.x, y: this._rayDir.y, z: this._rayDir.z },
      );
      const hit = this.rapierWorld.world.castRayAndGetNormal(
        ray,
        RAY_MAX,
        true,
        undefined,
        undefined,
        this.chassisCollider,
      );

      // Ignore vertical wall hits (buildings/barriers) so scraping a wall never launches the car upward!
      const surface = hit ? this.rapierWorld.getSurface(hit.collider.handle) : 'asphalt';
      if (!hit || hit.normal.y < 0.55 || surface === 'building' || surface === 'barrier') {
        this.prevCompression[i] = 0;
        this.suspOffset[i] = -0.09;
        clearanceSum += 0.35;
        continue;
      }

      wheelsOnGround++;
      const toi = hit.timeOfImpact;
      const restDist = this.wheelMounts[i].y + STATIC_SAG + 0.014;
      const maxComp = Math.max(SUSP_REST + 0.08, STATIC_SAG * 2.2);
      const comp = Math.max(0, Math.min(maxComp, restDist - toi));
      compressions[i] = comp;
      const compVel = (comp - this.prevCompression[i]) / dt;
      this.prevCompression[i] = comp;
      // Offset relative to rigged equilibrium position: at rest comp == STATIC_SAG -> offset == 0.0!
      this.suspOffset[i] = Math.max(-0.11, Math.min(0.11, comp - STATIC_SAG));
      clearanceSum += Math.max(0, toi - restDist);

      const damper = compVel >= 0 ? C_BUMP : C_REBOUND;
      const normalLoad = Math.max(0, K_SPRING * comp + damper * compVel);
      hitLoads[i] = normalLoad;
      hitPts[i] = this._wMountWorld.clone().addScaledVector(this._rayDir, toi);

      hitMus[i] = (surface === 'kerb' ? 0.85 : s.tireMu) * (this.wetRoad ? 0.86 : 1.0);
    }
    this.lastGroundClearance = wheelsOnGround > 0 ? clearanceSum * 0.25 : 0.6;

    // Anti-roll bars (front 0/1, rear 2/3)
    const arbFront = (compressions[0] - compressions[1]) * K_ARB;
    const arbRear = (compressions[2] - compressions[3]) * K_ARB;
    hitLoads[0] = Math.max(0, hitLoads[0] + arbFront);
    hitLoads[1] = Math.max(0, hitLoads[1] - arbFront);
    hitLoads[2] = Math.max(0, hitLoads[2] + arbRear);
    hitLoads[3] = Math.max(0, hitLoads[3] - arbRear);

    // Per-vehicle drivetrain torque split (e.g. GT-R ATTESA E-TS 30/70 AWD)
    const torqueShare = s.torqueSplit;

    for (let i = 0; i < 4; i++) {
      const hp = hitPts[i];
      if (!hp || hitLoads[i] <= 0) continue;

      const isFront = i < 2;
      const steer = isFront ? this.steerAngle : 0;
      const cs = Math.cos(steer);
      const sn = Math.sin(steer);
      this._wheelFwd.copy(this._fwd).multiplyScalar(cs).addScaledVector(this._right, -sn).normalize();
      this._wheelRight.copy(this._right).multiplyScalar(cs).addScaledVector(this._fwd, sn).normalize();

      // Velocity of contact point
      this._rVec.copy(hp).sub(this._pos);
      this._ptVel.copy(this._angVel).cross(this._rVec).add(this._vel);
      const vWLong = this._ptVel.dot(this._wheelFwd);
      const vWLat = this._ptVel.dot(this._wheelRight);

      // Suspension vertical impulse
      this._force.copy(this._up).multiplyScalar(hitLoads[i]);

      // Tire grip envelope (combined-slip friction circle)
      const mu = hitMus[i] * (input.handbrake && !isFront ? 0.42 : 1.0);
      const maxGrip = hitLoads[i] * mu;

      // Lateral slip angle first so TCS checks real wheel slip (B025/B183/B199)
      const slipAngle = Math.atan2(vWLat, Math.abs(vWLong) + 1.8);
      const wheelSlip = Math.min(1, Math.abs(slipAngle) * 2.2);

      // Longitudinal force: drive + brake + engine braking + rolling drag
      let fLong = (totalWheelTorque * torqueShare[i]) / WHEEL_RADIUS;
      // B025/B183: Relax TCS on highway grades & smooth straight-line launches (only intervene when slip > 0.28!)
      if (this.tcsEnabled && Math.abs(fLong) > maxGrip * 1.05 && (wheelSlip > 0.28 || (this.wetRoad && Math.abs(vWLong) > 10))) {
        fLong = Math.sign(fLong) * maxGrip * 1.02;
        this.tcsActive = true;
      } else if (Math.abs(fLong) > maxGrip * 1.02 && wheelSlip <= 0.28) {
        // Gentle torque shaping without flashing amber TCS on straight-line 26 km/h launches
        fLong = Math.sign(fLong) * maxGrip * 1.02;
      }

      const wheelBrake = (input.handbrake && !isFront) ? 1.0 : brk;
      if (wheelBrake > 0.02) {
        const rawBrake = BRAKE_FORCE_N * (isFront ? 0.32 : 0.18) * wheelBrake;
        let bf = rawBrake;
        if (this.absEnabled && bf > maxGrip * 0.94) {
          bf = maxGrip * 0.94;
          this.absActive = true;
        }
        if (Math.abs(vWLong) > 0.25) {
          fLong -= Math.sign(vWLong) * bf;
        } else {
          fLong -= vWLong * MASS * 4.0;
        }
      } else if (thr < 0.05) {
        // Gentle EV regen braking or ICE engine braking + rolling resistance
        const regen = s.isElectric && s.regenBrakeForceN && Math.abs(vWLong) > 0.6
          ? Math.sign(vWLong) * (s.regenBrakeForceN * 0.25)
          : 0;
        fLong -= vWLong * (s.isElectric ? 24.0 : 18.0) + regen;
      }

      // Lateral Pacejka-style cornering force
      const pacejka = Math.sin(1.65 * Math.atan(9.2 * slipAngle));
      let fLat = -pacejka * maxGrip * (isFront ? 1.04 : 1.08);
      if (Math.abs(vWLong) < 0.5 && Math.abs(vWLat) < 0.5) {
        fLat = -vWLat * hitLoads[i] * 0.8;
      }

      // Friction circle clamping
      const fMag = Math.hypot(fLong, fLat);
      if (fMag > maxGrip && fMag > 1e-4) {
        const scale = maxGrip / fMag;
        fLong *= scale;
        fLat *= scale;
      }

      const slip = wheelSlip;
      if (slip > peakSlip) peakSlip = slip;

      this._force.addScaledVector(this._wheelFwd, fLong);
      this._force.addScaledVector(this._wheelRight, fLat);

      this.body.applyImpulseAtPoint(
        { x: this._force.x * dt, y: this._force.y * dt, z: this._force.z * dt },
        { x: hp.x, y: hp.y, z: hp.z },
        true,
      );
    }

    // Aerodynamic drag + subtle downforce
    if (speedMs > 1.0) {
      const drag = s.dragCoeff * speedMs * speedMs;
      const downforce = s.downforceCoeff * speedMs * speedMs;
      this.body.applyImpulse(
        {
          x: -this._vel.x / speedMs * drag * dt,
          y: -downforce * dt,
          z: -this._vel.z / speedMs * drag * dt,
        },
        true,
      );
    }

    // Gentle high-speed yaw stability assist to keep keyboard driving smooth
    const ang = this.body.angvel();
    if (Math.abs(input.steer) < 0.05 && speedMs > 8) {
      this.body.applyTorqueImpulse({ x: 0, y: -ang.y * MASS * 0.8 * dt, z: 0 }, true);
    }

    // B010: Anti-roll & self-righting upright stabilization so curbs/U-turns never flip the GT-R onto its roof!
    const upY = this._up.y;
    if (upY < 0.985) {
      // Cross product of current up with world up (0, 1, 0) gives righting torque axis
      const corrX = this._up.z;
      const corrZ = -this._up.x;
      const strength = upY < 0.65 ? MASS * 28.0 : MASS * 9.5;
      this.body.applyTorqueImpulse(
        {
          x: (corrX * strength - ang.x * MASS * 3.6) * dt,
          y: 0,
          z: (corrZ * strength - ang.z * MASS * 3.6) * dt,
        },
        true,
      );
    }
    // Clamp extreme angular pitch/roll velocity spikes from curb/barrier impacts
    const maxPitchRollVel = 2.6;
    if (Math.abs(ang.x) > maxPitchRollVel || Math.abs(ang.z) > maxPitchRollVel) {
      this.body.setAngvel(
        {
          x: Math.max(-maxPitchRollVel, Math.min(maxPitchRollVel, ang.x)),
          y: ang.y,
          z: Math.max(-maxPitchRollVel, Math.min(maxPitchRollVel, ang.z)),
        },
        true,
      );
    }
    // Hard rescue if violently knocked upside down (upY < 0.25)
    if (upY < 0.25) {
      const yaw = Math.atan2(-this._fwd.x, -this._fwd.z);
      const qRight = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.body.setRotation({ x: qRight.x, y: qRight.y, z: qRight.z, w: qRight.w }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setTranslation({ x: this._pos.x, y: this._pos.y + 0.45, z: this._pos.z }, true);
    }

    this.wheelSpin += (vLong / WHEEL_RADIUS) * dt;
    this.slipRatio = peakSlip;
  }

  public getTelemetry(): VehicleTelemetry {
    const t = this.body.translation();
    const rot = this.body.rotation();
    const lv = this.body.linvel();
    this._pos.set(t.x, t.y, t.z);
    this._quat.set(rot.x, rot.y, rot.z, rot.w);
    this._fwd.set(0, 0, -1).applyQuaternion(this._quat);
    const yaw = Math.atan2(-this._fwd.x, -this._fwd.z);
    const speedMs = Math.hypot(lv.x, lv.z);
    return {
      speedKmh: speedMs * 3.6,
      speedMs,
      rpm: this.rpm,
      gear: this.gear,
      autoGear: this.autoGear,
      steerAngle: this.steerAngle,
      wheelSpinRad: this.wheelSpin,
      suspensionOffset: this.suspOffset,
      slipRatio: this.slipRatio,
      absActive: this.absActive,
      tcsActive: this.tcsActive,
      braking: this.lastBraking,
      reversing: this.lastReversing,
      boostBar: this.boostBar,
      groundClearance: this.lastGroundClearance,
      position: this._pos,
      quaternion: this._quat,
      headingYaw: yaw,
    };
  }
}

export function pollGamepadControls(): Partial<VehicleControlsInput> | null {
  if (!navigator.getGamepads) return null;
  const pads = navigator.getGamepads();
  const gp = pads.find((p) => p && p.connected);
  if (!gp) return null;
  const dead = (v: number) => (Math.abs(v) < 0.10 ? 0 : v);
  return {
    steer: -dead(gp.axes[0] ?? 0),
    throttle: gp.buttons[7]?.value ?? 0,
    brake: gp.buttons[6]?.value ?? 0,
    handbrake: Boolean(gp.buttons[0]?.pressed),
    shiftUp: Boolean(gp.buttons[5]?.pressed),
    shiftDown: Boolean(gp.buttons[4]?.pressed),
  };
}
