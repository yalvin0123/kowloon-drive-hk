import type { CarType, SimState } from '../types';
import { DEFAULT_VEHICLE_SPEC, type VehicleAudioProfile } from '../data/vehicleSpecs';

/**
 * Procedural Web Audio Engine Synthesizer:
 * - Nissan GT-R R35: VR38DETT Twin-Turbo V6 growl + high-frequency turbo spool whistle
 * - Ready for all 7 vehicle audio profiles (EV whine, LPG taxi, Diesel double-decker bus, V6 SUV/MPV)
 * - Tire screech bandpass noise, aerodynamic wind rush, dual-tone HK horn, and camera double shutter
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
  private filter: BiquadFilterNode | null = null;
  private profile: VehicleAudioProfile = DEFAULT_VEHICLE_SPEC.audio;
  private maxRpm = DEFAULT_VEHICLE_SPEC.redlineRpm;
  private enabled = false;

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
      this.master.gain.setTargetAtTime(this.enabled ? 0.32 : 0.0, this.ctx.currentTime, 0.05);
    }
    return this.enabled;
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

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.Q.value = 2.6;
    filter.connect(master);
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
    subGain.gain.value = 0.7;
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

    // Tire screech noise loop
    const bufSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1650;
    bp.Q.value = 5.5;
    const screechGain = ctx.createGain();
    screechGain.gain.value = 0;
    noiseSrc.connect(bp);
    bp.connect(screechGain);
    screechGain.connect(master);
    noiseSrc.start();
    this.screechGain = screechGain;

    // Aerodynamic speed-mapped wind rush (shares the looping noise buffer)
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
  }

  public update(state: SimState, carType: CarType): void {
    if (!this.enabled || !this.ctx || !this.oscMain || !this.oscSub || !this.oscHarm || !this.filter || !this.engGain || !this.oscTurbo || !this.turboGain || !this.screechGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const rpmNorm = Math.max(0, Math.min(1, state.rpm / 7200));

    // GT-R V6 has deeper uneven harmonic bark; BMW B58 inline-6 is smoother
    const baseFreq = carType === 'gtr' ? 38 + rpmNorm * 185 : 34 + rpmNorm * 155;
    this.oscMain.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);
    this.oscHarm.frequency.setTargetAtTime(baseFreq * (carType === 'gtr' ? 1.5 : 2.0), now, 0.03);

    const cutoff = (carType === 'gtr' ? 280 : 210) + rpmNorm * 1350 + state.boostBar * 420;
    this.filter.frequency.setTargetAtTime(cutoff, now, 0.04);
    this.engGain.gain.setTargetAtTime(0.2 + rpmNorm * 0.25, now, 0.04);

    // Turbo spool whistle
    const turboFreq = 1200 + state.boostBar * 1850 + rpmNorm * 650;
    const turboVol = carType === 'gtr' ? Math.max(0, (state.boostBar - 0.25) * 0.065) : Math.max(0, (state.boostBar - 0.35) * 0.025);
    this.oscTurbo.frequency.setTargetAtTime(turboFreq, now, 0.05);
    this.turboGain.gain.setTargetAtTime(turboVol, now, 0.06);

    // Tire screech
    const speed = Math.hypot(state.vx, state.vz);
    const screech = speed > 4.5 && state.slipRatio > 0.28 ? Math.min(0.22, (state.slipRatio - 0.28) * 0.36) : 0;
    this.screechGain.gain.setTargetAtTime(screech, now, 0.04);
  }

  public updateTelemetry(rpm: number, boostBar: number, speedMs: number, slipRatio: number): void {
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
    const screech = speedMs > 4.5 && slipRatio > 0.26 ? Math.min(0.22, (slipRatio - 0.26) * 0.38) : 0;
    this.screechGain.gain.setTargetAtTime(screech, now, 0.04);
    if (this.windGain && this.windFilter) {
      const spdNorm = Math.max(0, Math.min(1, (speedMs - 8) / 55));
      this.windFilter.frequency.setTargetAtTime(340 + spdNorm * 920, now, 0.08);
      this.windGain.gain.setTargetAtTime(spdNorm * spdNorm * p.windGain, now, 0.08);
    }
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
