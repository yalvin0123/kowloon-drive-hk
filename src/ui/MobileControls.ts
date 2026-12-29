export interface MobileControlInput {
  throttle: number;  // 0..1 adaptive analog
  brake: number;     // 0..1 adaptive analog
  steer: number;     // -1 (right) .. +1 (left), matching RaycastVehicle convention
  handbrake: boolean;
  active: boolean;   // true if any touch control is actively held
}

export interface MobileControlsCallbacks {
  onCycleCamera: () => void;
  onToggleLights: () => void;
  onCycleWeather: () => void;
  onHorn: () => void;
  onReset: () => void;
  onShiftUp?: () => void;
  onShiftDown?: () => void;
}

export interface MobileControlsHandle {
  isEnabled: () => boolean;
  setEnabled: (enabled: boolean) => void;
  toggle: () => boolean;
  update: (dt: number, speedKmh: number) => void;
  getInput: () => MobileControlInput;
}

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
  const narrow = window.innerWidth <= 920 && (navigator.maxTouchPoints > 0 || 'ontouchstart' in window);
  return coarse || narrow;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function vibrateTap(ms = 8): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // Ignore unsupported vibration
  }
}

/**
 * Multi-Touch Mobile Driving Controls:
 * - Left thumb: Interactive rotatable sport steering wheel with smooth angle tracking,
 *   progressive center precision, glowing lock-angle indicator ring, and caster self-centering spring.
 * - Right thumb: Adaptive analog Gas & Brake pedals (slide vertically on pedal for 0%->100% pressure,
 *   with speed-adaptive low-speed urban finesse vs highway full-boost curve) + dedicated Drift handbrake.
 * - Quick action pills: View, Lights, Weather, Horn, Reset.
 */
export function createMobileControls(cb: MobileControlsCallbacks): MobileControlsHandle {
  const root = document.getElementById('mobileControls');
  const wheelWrap = document.getElementById('mcWheelWrap');
  const wheelGraphic = document.getElementById('mcWheelGraphic');
  const wheelArc = document.getElementById('mcWheelArc') as SVGPathElement | null;
  const wheelDegEl = document.getElementById('mcWheelDeg');

  const gasPedal = document.getElementById('mcGasPedal');
  const gasFill = document.getElementById('mcGasFill');
  const gasVal = document.getElementById('mcGasVal');

  const brakePedal = document.getElementById('mcBrakePedal');
  const brakeFill = document.getElementById('mcBrakeFill');
  const brakeVal = document.getElementById('mcBrakeVal');

  const driftBtn = document.getElementById('mcDriftBtn');

  let enabled = detectTouchDevice();

  // Steering wheel state
  const MAX_WHEEL_DEG = 145;
  let wheelPointerId: number | null = null;
  let wheelPrevAngleRad = 0;
  let wheelStartClientX = 0;
  let wheelAngleDeg = 0; // negative = left turn (+steer), positive = right turn (-steer)
  let rawSteer = 0;      // -1 right .. +1 left

  // Adaptive Gas & Brake state
  let gasPointerId: number | null = null;
  let gasRaw = 0;
  let gasSmooth = 0;
  let brakePointerId: number | null = null;
  let brakeRaw = 0;
  let brakeSmooth = 0;
  let handbrakeHeld = false;
  let driftPointerId: number | null = null;

  function applyVisibility(): void {
    root?.classList.toggle('show', enabled);
    document.body.classList.toggle('mobile-controls-on', enabled);
    document.getElementById('togTouch')?.classList.toggle('active', enabled);
  }

  function computeAdaptivePedal(clientY: number, rect: DOMRect, speedKmh: number, isGas: boolean): number {
    // Bottom of pedal = gentle 24% touch; top of pedal = 100% full throttle / full brake!
    const norm = clamp((rect.bottom - clientY) / Math.max(1, rect.height), 0, 1);
    const base = 0.22 + norm * 0.78;
    if (isGas) {
      // Adaptive throttle curve:
      // - Urban low speeds (< 40 km/h): progressive gentle bottom end for smooth HK street cruising
      // - Highway speeds (> 70 km/h): linear/punchy response for effortless overtakes
      const urbanFactor = 1.0 - clamp((speedKmh - 25) / 55, 0, 1);
      const exponent = 1.0 + urbanFactor * 0.55; // 1.55 in urban traffic -> 1.0 on highway
      return clamp(Math.pow(base, exponent), 0, 1);
    }
    // Adaptive brake curve: progressive modulation so urban stops feel smooth without abrupt ABS lockup
    const speedBoost = clamp(speedKmh / 120, 0, 1);
    const exponent = 1.38 - speedBoost * 0.28;
    return clamp(Math.pow(base, exponent), 0, 1);
  }

  let latestSpeedKmh = 0;

  // --- STEERING WHEEL MULTI-TOUCH HANDLERS ---
  if (wheelWrap) {
    const getAngleFromCenter = (clientX: number, clientY: number): { ang: number; dist: number } => {
      const r = wheelWrap.getBoundingClientRect();
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;
      const dx = clientX - cx;
      const dy = clientY - cy;
      return { ang: Math.atan2(dy, dx), dist: Math.hypot(dx, dy) };
    };

    wheelWrap.addEventListener('pointerdown', (e) => {
      if (wheelPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      wheelPointerId = e.pointerId;
      wheelWrap.setPointerCapture(e.pointerId);
      wheelWrap.classList.add('active');
      const { ang } = getAngleFromCenter(e.clientX, e.clientY);
      wheelPrevAngleRad = ang;
      wheelStartClientX = e.clientX;
    });

    wheelWrap.addEventListener('pointermove', (e) => {
      if (e.pointerId !== wheelPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      const { ang, dist } = getAngleFromCenter(e.clientX, e.clientY);
      if (dist > 22) {
        // True rotary wheel drag around rim
        let delta = ang - wheelPrevAngleRad;
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        wheelPrevAngleRad = ang;
        wheelAngleDeg = clamp(wheelAngleDeg + (delta * 180) / Math.PI * 1.18, -MAX_WHEEL_DEG, MAX_WHEEL_DEG);
      } else {
        // Smooth horizontal fallback when thumb slides across center hub
        const dx = e.clientX - wheelStartClientX;
        wheelAngleDeg = clamp(wheelAngleDeg + dx * 0.9, -MAX_WHEEL_DEG, MAX_WHEEL_DEG);
        wheelStartClientX = e.clientX;
        wheelPrevAngleRad = ang;
      }
      wheelStartClientX = e.clientX;
    });

    const releaseWheel = (e: PointerEvent) => {
      if (e.pointerId !== wheelPointerId) return;
      wheelPointerId = null;
      wheelWrap.classList.remove('active');
    };
    wheelWrap.addEventListener('pointerup', releaseWheel);
    wheelWrap.addEventListener('pointercancel', releaseWheel);
  }

  // --- ADAPTIVE GAS PEDAL MULTI-TOUCH HANDLERS ---
  if (gasPedal) {
    gasPedal.addEventListener('pointerdown', (e) => {
      if (gasPointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      gasPointerId = e.pointerId;
      gasPedal.setPointerCapture(e.pointerId);
      gasPedal.classList.add('pressed');
      gasRaw = computeAdaptivePedal(e.clientY, gasPedal.getBoundingClientRect(), latestSpeedKmh, true);
    });
    gasPedal.addEventListener('pointermove', (e) => {
      if (e.pointerId !== gasPointerId) return;
      e.preventDefault();
      e.stopPropagation();
      gasRaw = computeAdaptivePedal(e.clientY, gasPedal.getBoundingClientRect(), latestSpeedKmh, true);
    });
    const releaseGas = (e: PointerEvent) => {
      if (e.pointerId !== gasPointerId) return;
      gasPointerId = null;
      gasRaw = 0;
      gasPedal.classList.remove('pressed');
    };
    gasPedal.addEventListener('pointerup', releaseGas);
    gasPedal.addEventListener('pointercancel', releaseGas);
  }

  // --- ADAPTIVE BRAKE PEDAL MULTI-TOUCH HANDLERS ---
  if (brakePedal) {
    brakePedal.addEventListener('pointerdown', (e) => {
      if (brakePointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
      brakePointerId = e.pointerId;
      brakePedal.setPointerCapture(e.pointerId);
      brakePedal.classList.add('pressed');
      brakeRaw = computeAdaptivePedal(e.clientY, brakePedal.getBoundingClientRect(), latestSpeedKmh, false);
    });
    brakePedal.addEventListener('pointermove', (e) => {
      if (e.pointerId !== brakePointerId) return;
      e.preventDefault();
      e.stopPropagation();
      brakeRaw = computeAdaptivePedal(e.clientY, brakePedal.getBoundingClientRect(), latestSpeedKmh, false);
    });
    const releaseBrake = (e: PointerEvent) => {
      if (e.pointerId !== brakePointerId) return;
      brakePointerId = null;
      brakeRaw = 0;
      brakePedal.classList.remove('pressed');
    };
    brakePedal.addEventListener('pointerup', releaseBrake);
    brakePedal.addEventListener('pointercancel', releaseBrake);
  }

  // --- HANDBRAKE / DRIFT BUTTON ---
  if (driftBtn) {
    driftBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      driftPointerId = e.pointerId;
      driftBtn.setPointerCapture(e.pointerId);
      handbrakeHeld = true;
      driftBtn.classList.add('pressed');
      vibrateTap(12);
    });
    const releaseDrift = (e: PointerEvent) => {
      if (e.pointerId !== driftPointerId) return;
      driftPointerId = null;
      handbrakeHeld = false;
      driftBtn.classList.remove('pressed');
    };
    driftBtn.addEventListener('pointerup', releaseDrift);
    driftBtn.addEventListener('pointercancel', releaseDrift);
  }

  // --- QUICK MOBILE ACTION PILLS ---
  const bindTap = (id: string, fn: () => void) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      vibrateTap(8);
      fn();
    });
  };
  bindTap('mcBtnCam', () => cb.onCycleCamera());
  bindTap('mcBtnLights', () => cb.onToggleLights());
  bindTap('mcBtnWeather', () => cb.onCycleWeather());
  bindTap('mcBtnHorn', () => cb.onHorn());
  bindTap('mcBtnReset', () => cb.onReset());

  function updateWheelArc(deg: number): void {
    if (!wheelArc) return;
    const r = 74;
    const cx = 80;
    const cy = 80;
    if (Math.abs(deg) < 2) {
      wheelArc.setAttribute('d', '');
      return;
    }
    const startRad = -Math.PI * 0.5;
    const endRad = startRad + (deg * Math.PI) / 180;
    const x0 = cx + r * Math.cos(startRad);
    const y0 = cy + r * Math.sin(startRad);
    const x1 = cx + r * Math.cos(endRad);
    const y1 = cy + r * Math.sin(endRad);
    const largeArc = Math.abs(deg) > 180 ? 1 : 0;
    const sweep = deg > 0 ? 1 : 0;
    wheelArc.setAttribute('d', `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${largeArc} ${sweep} ${x1.toFixed(1)} ${y1.toFixed(1)}`);
  }

  function update(dt: number, speedKmh: number): void {
    latestSpeedKmh = speedKmh;
    if (!enabled) return;

    // Caster self-centering steering wheel return spring (faster return at higher speed, like a real car!)
    if (wheelPointerId === null && Math.abs(wheelAngleDeg) > 0.05) {
      const returnRate = 7.5 + clamp(speedKmh / 45, 0, 5.5);
      wheelAngleDeg *= Math.max(0, 1 - Math.min(1, dt * returnRate));
      if (Math.abs(wheelAngleDeg) < 0.25) wheelAngleDeg = 0;
    }

    // Progressive steering curve (crisp center stability on highways, full authority in tight city turns)
    const normAngle = clamp(-wheelAngleDeg / MAX_WHEEL_DEG, -1, 1); // +1 left, -1 right
    const absN = Math.abs(normAngle);
    const shaped = Math.sign(normAngle) * (absN * 0.42 + absN * absN * 0.58);
    rawSteer = shaped;

    // Smooth adaptive pedal response (eliminates finger jitter while preserving instant bite)
    const gasRate = gasRaw > gasSmooth ? 14.0 : 18.0;
    const brkRate = brakeRaw > brakeSmooth ? 16.0 : 20.0;
    gasSmooth += (gasRaw - gasSmooth) * Math.min(1, dt * gasRate);
    brakeSmooth += (brakeRaw - brakeSmooth) * Math.min(1, dt * brkRate);
    if (gasSmooth < 0.005) gasSmooth = 0;
    if (brakeSmooth < 0.005) brakeSmooth = 0;

    // Update wheel visual rotation & telemetry arc
    if (wheelGraphic) {
      wheelGraphic.style.transform = `rotate(${wheelAngleDeg.toFixed(1)}deg)`;
    }
    updateWheelArc(wheelAngleDeg);
    if (wheelDegEl) {
      const d = Math.round(wheelAngleDeg);
      wheelDegEl.textContent = d === 0 ? '0°' : `${d > 0 ? '+' : ''}${d}°`;
    }

    // Update live analog pedal fill bars
    if (gasFill) gasFill.style.height = `${(gasSmooth * 100).toFixed(0)}%`;
    if (gasVal) gasVal.textContent = `${Math.round(gasSmooth * 100)}%`;
    if (brakeFill) brakeFill.style.height = `${(brakeSmooth * 100).toFixed(0)}%`;
    if (brakeVal) brakeVal.textContent = `${Math.round(brakeSmooth * 100)}%`;
  }

  applyVisibility();

  return {
    isEnabled: () => enabled,
    setEnabled(next: boolean) {
      enabled = next;
      if (!next) {
        wheelPointerId = null;
        gasPointerId = null;
        brakePointerId = null;
        driftPointerId = null;
        wheelAngleDeg = 0;
        rawSteer = 0;
        gasRaw = 0;
        gasSmooth = 0;
        brakeRaw = 0;
        brakeSmooth = 0;
        handbrakeHeld = false;
      }
      applyVisibility();
    },
    toggle() {
      this.setEnabled(!enabled);
      return enabled;
    },
    update,
    getInput(): MobileControlInput {
      if (!enabled) {
        return { throttle: 0, brake: 0, steer: 0, handbrake: false, active: false };
      }
      const active =
        wheelPointerId !== null ||
        gasPointerId !== null ||
        brakePointerId !== null ||
        handbrakeHeld ||
        Math.abs(rawSteer) > 0.01 ||
        gasSmooth > 0.01 ||
        brakeSmooth > 0.01;
      return {
        throttle: gasSmooth,
        brake: brakeSmooth,
        steer: rawSteer,
        handbrake: handbrakeHeld,
        active,
      };
    },
  };
}
