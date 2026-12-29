import type { CarType, SimState } from '../types';
import { DEFAULT_VEHICLE_SPEC, type VehicleAudioProfile } from '../data/vehicleSpecs';

/**
 * Next-Gen Procedural Web Audio Automotive Sound Engine:
 * - Warm exhaust WaveShaper saturation + resonant muffler filter (authentic throaty GT-R VR38DETT growl!)
 * - Supports all 7 HK vehicle profiles (EV whine, LPG taxi, Diesel double-decker bus, V6 SUV/MPV)
 * - Turbo spool whistle + authentic Blow-Off Valve (BOV) flutter chirp on throttle lift
 * - DCT gearshift exhaust pop / backfire crackle
 * - Speed-mapped tire rolling hum (shifts to wet-asphalt hiss in HK Rain!)
 * - Subsea tunnel acoustic resonance boost + subtle ambient rain patter + dual-tone HK horn + speed cam shutter
 */
export class EngineAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private oscHarm: OscillatorNode | null = null;
  private oscTurbo: OscillatorNode | null = null;
  private engGain: GainNode | null = null;
  private harmGain: GainNode | null = null;
  private turboGain: GainNode | null = null;
  private screechGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private roadGain: GainNode | null = null;
  private roadFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private tunnelPeak: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private profile: VehicleAudioProfile = DEFAULT_VEHICLE_SPEC.audio;
  private maxRpm = DEFAULT_VEHICLE_SPEC.redlineRpm;
  private enabled = false;
  private prevBoost = 0;

  public setProfile(profile: VehicleAudioProfile, maxRpm: number): void {
    this.profile = profile;
    this.maxRpm = Math.max(1000, maxRpm);
    if (this.harmGain && this.ctx) {
      this.harmGain.gain.setTargetAtTime(profile.harmGain, this.ctx.currentTime, 0.05);
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public toggle(): boolean {
    if (!this.ctx) {
      this.init();
    }
    this.enabled = !this.enabled;
    if (this.ctx && this.ctx.state === 'suspended' && this.enabled) {
      void this.ctx.resume();
    }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.enabled ? 0.34 : 0.0, this.ctx.currentTime, 0.05);
    }
    return this.enabled;
  }

  private createExhaustSaturationCurve(): Float32Array<ArrayBuffer> {
    const samples = 512;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      // Soft asymmetric tube/exhaust warmth
      curve[i] = Math.tanh(x * 2.4) * 0.85 + Math.tanh(x * 0.8) * 0.15;
    }
    return curve;
  }

  private init(): void {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    this.master = master;

    // Subtle tunnel resonant acoustic enhancer
    const tunnelPeak = ctx.createBiquadFilter();
    tunnelPeak.type = 'peaking';
    tunnelPeak.frequency.value = 260;
    tunnelPeak.Q.value = 1.4;
    tunnelPeak.gain.value = 0;
    tunnelPeak.connect(master);
    this.tunnelPeak = tunnelPeak;

    // Warm exhaust waveshaper saturation
    const shaper = ctx.createWaveShaper();
    shaper.curve = this.createExhaustSaturationCurve();
    shaper.oversample = '2x';
    shaper.connect(tunnelPeak);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 3.0;
    filter.connect(shaper);
    this.filter = filter;

    const engGain = ctx.createGain();
    engGain.gain.value = 0.25;
    engGain.connect(filter);
    this.engGain = engGain;

    const oscMain = ctx.createOscillator();
    oscMain.type = 'sawtooth';
    oscMain.frequency.value = 65;
    oscMain.connect(engGain);
    oscMain.start();
    this.oscMain = oscMain;

    const oscSub = ctx.createOscillator();
    oscSub.type = 'triangle';
    oscSub.frequency.value = 32.5;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.78;
    oscSub.connect(subGain);
    subGain.connect(engGain);
    oscSub.start();
    this.oscSub = oscSub;

    const oscHarm = ctx.createOscillator();
    oscHarm.type = 'square';
    oscHarm.frequency.value = 130;
    const harmGain = ctx.createGain();
    harmGain.gain.value = this.profile.harmGain;
    oscHarm.connect(harmGain);
    harmGain.connect(engGain);
    oscHarm.start();
    this.oscHarm = oscHarm;
    this.harmGain = harmGain;

    // Turbo spool whine
    const oscTurbo = ctx.createOscillator();
    oscTurbo.type = 'sine';
    oscTurbo.frequency.value = 1400;
    const turboGain = ctx.createGain();
    turboGain.gain.value = 0;
    oscTurbo.connect(turboGain);
    turboGain.connect(master);
    oscTurbo.start();
    this.oscTurbo = oscTurbo;
    this.turboGain = turboGain;

    // Shared white noise buffer for tire screech, aerodynamic wind, asphalt rolling hum & rain patter
    const bufSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuf = noiseBuf;

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    // Tire screech bandpass
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1650;
    bp.Q.value = 5.5;
    const screechGain = ctx.createGain();
    screechGain.gain.value = 0;
    noiseSrc.connect(bp);
    bp.connect(screechGain);
    screechGain.connect(master);
    this.screechGain = screechGain;

    // Aerodynamic wind rush
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 0.7;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    noiseSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    this.windFilter = windFilter;
    this.windGain = windGain;

    // Tire-on-asphalt rolling hum (shifts higher & louder when road is wet!)
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'bandpass';
    roadFilter.frequency.value = 180;
    roadFilter.Q.value = 0.85;
    const roadGain = ctx.createGain();
    roadGain.gain.value = 0;
    noiseSrc.connect(roadFilter);
    roadFilter.connect(roadGain);
    roadGain.connect(tunnelPeak);
    this.roadFilter = roadFilter;
    this.roadGain = roadGain;

    // Subtle rain ambience
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 2400;
    rainFilter.Q.value = 0.55;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    noiseSrc.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(master);
    this.rainGain = rainGain;

    noiseSrc.start();
  }

  public update(state: SimState, carType: CarType): void {
    if (!this.enabled || !this.ctx || !this.oscMain || !this.oscSub || !this.oscHarm || !this.filter || !this.engGain || !this.oscTurbo || !this.turboGain || !this.screechGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const rpmNorm = Math.max(0, Math.min(1, state.rpm / 7200));

    const baseFreq = carType === 'gtr' ? 38 + rpmNorm * 185 : 34 + rpmNorm * 155;
    this.oscMain.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);
    this.oscHarm.frequency.setTargetAtTime(baseFreq * (carType === 'gtr' ? 1.5 : 2.0), now, 0.03);

    const cutoff = (carType === 'gtr' ? 280 : 210) + rpmNorm * 1350 + state.boostBar * 420;
    this.filter.frequency.setTargetAtTime(cutoff, now, 0.04);
    this.engGain.gain.setTargetAtTime(0.2 + rpmNorm * 0.25, now, 0.04);

    const turboFreq = 1200 + state.boostBar * 1850 + rpmNorm * 650;
    const turboVol = carType === 'gtr' ? Math.max(0, (state.boostBar - 0.25) * 0.065) : Math.max(0, (state.boostBar - 0.35) * 0.025);
    this.oscTurbo.frequency.setTargetAtTime(turboFreq, now, 0.05);
    this.turboGain.gain.setTargetAtTime(turboVol, now, 0.06);

    const speed = Math.hypot(state.vx, state.vz);
    const screech = speed > 4.5 && state.slipRatio > 0.28 ? Math.min(0.22, (state.slipRatio - 0.28) * 0.36) : 0;
    this.screechGain.gain.setTargetAtTime(screech, now, 0.04);
  }

  public updateTelemetry(
    rpm: number,
    boostBar: number,
    speedMs: number,
    slipRatio: number,
    wetness = 0.06,
    rainIntensity = 0.0,
    inTunnel = false,
  ): void {
    if (!this.enabled || !this.ctx || !this.oscMain || !this.oscSub || !this.oscHarm || !this.filter || !this.engGain || !this.oscTurbo || !this.turboGain || !this.screechGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const p = this.profile;
    const rpmNorm = Math.max(0, Math.min(1, rpm / this.maxRpm));
    const baseFreq = p.baseFreqHz + rpmNorm * p.freqSpanHz;
    this.oscMain.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseFreq * p.subRatio, now, 0.03);
    this.oscHarm.frequency.setTargetAtTime(baseFreq * p.harmRatio, now, 0.03);
    this.filter.frequency.setTargetAtTime(p.filterBaseHz + rpmNorm * p.filterSpanHz + boostBar * 440, now, 0.04);
    const volScale = p.engineType === 'ev_whine' ? 0.08 + rpmNorm * 0.14 : 0.20 + rpmNorm * 0.26;
    this.engGain.gain.setTargetAtTime(volScale, now, 0.04);
    this.oscTurbo.frequency.setTargetAtTime(1250 + boostBar * 1950 + rpmNorm * 650, now, 0.05);
    this.turboGain.gain.setTargetAtTime(Math.max(0, (boostBar - 0.25) * p.turboGain), now, 0.06);

    // Trigger subtle Turbo Blow-Off Valve chirp on sudden high-boost throttle lift
    if (p.turboGain > 0.02 && this.prevBoost > 0.72 && boostBar < this.prevBoost - 0.22) {
      this.playTurboBov();
    }
    this.prevBoost = boostBar;

    const screech = speedMs > 4.5 && slipRatio > 0.26 ? Math.min(0.22, (slipRatio - 0.26) * 0.38) : 0;
    this.screechGain.gain.setTargetAtTime(screech, now, 0.04);

    if (this.windGain && this.windFilter) {
      const spdNorm = Math.max(0, Math.min(1, (speedMs - 8) / 55));
      this.windFilter.frequency.setTargetAtTime(340 + spdNorm * 920, now, 0.08);
      this.windGain.gain.setTargetAtTime(spdNorm * spdNorm * p.windGain, now, 0.08);
    }

    // Asphalt tire rolling hum (shifts to crisp wet-spray hiss in HK Rain!)
    if (this.roadGain && this.roadFilter) {
      const rollNorm = Math.max(0, Math.min(1, speedMs / 36));
      this.roadFilter.frequency.setTargetAtTime(160 + rollNorm * 280 + wetness * 760, now, 0.08);
      this.roadGain.gain.setTargetAtTime(rollNorm * (0.045 + wetness * 0.09), now, 0.08);
    }

    if (this.rainGain) {
      this.rainGain.gain.setTargetAtTime(rainIntensity * 0.065, now, 0.12);
    }

    if (this.tunnelPeak) {
      this.tunnelPeak.gain.setTargetAtTime(inTunnel ? 7.5 : 0.0, now, 0.18);
    }
  }

  public playShiftPop(): void {
    if (!this.enabled || !this.ctx || !this.master || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(220, now);
    bp.frequency.exponentialRampToValueAtTime(75, now + 0.11);
    bp.Q.value = 1.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.tunnelPeak ?? this.master);
    src.start(now);
    src.stop(now + 0.14);
  }

  private playTurboBov(): void {
    if (!this.enabled || !this.ctx || !this.master || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3400, now);
    bp.frequency.exponentialRampToValueAtTime(1600, now + 0.22);
    bp.Q.value = 3.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.09, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start(now);
    src.stop(now + 0.26);
  }

  public playHorn(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    for (const freq of [410, 515]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.16, now + 0.02);
      g.gain.setValueAtTime(0.16, now + 0.28);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      osc.connect(g);
      g.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.38);
    }
  }

  public playCameraShutter(): void {
    if (!this.enabled || !this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    for (const offset of [0, 0.14]) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1450, now + offset);
      osc.frequency.exponentialRampToValueAtTime(320, now + offset + 0.055);
      g.gain.setValueAtTime(0.22, now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.06);
      osc.connect(g);
      g.connect(this.master);
      osc.start(now + offset);
      osc.stop(now + offset + 0.07);
    }
  }
}
