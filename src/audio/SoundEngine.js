export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.initialized = false;
    this.engineType = "i4_turbo";
    this.prevThrottle = 0;
    this.hornActive = false;
    this.hornNodes = null;
    this.hornCooldownUntil = 0;
  }

  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume();
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      this.ctx = ctx;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.28;
      this.masterGain.connect(ctx.destination);

      // Engine harmonic oscillators + lowpass filter
      this.engineFilter = ctx.createBiquadFilter();
      this.engineFilter.type = "lowpass";
      this.engineFilter.frequency.value = 420;
      this.engineFilter.Q.value = 2.4;

      this.engineGain = ctx.createGain();
      this.engineGain.gain.value = 0.0;

      this.osc1 = ctx.createOscillator();
      this.osc1.type = "sawtooth";
      this.osc2 = ctx.createOscillator();
      this.osc2.type = "triangle";

      this.osc2Gain = ctx.createGain();
      this.osc2Gain.gain.value = 0.65;

      this.osc1.connect(this.engineFilter);
      this.osc2.connect(this.osc2Gain);
      this.osc2Gain.connect(this.engineFilter);
      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.masterGain);

      this.osc1.start();
      this.osc2.start();

      // Tire screech filtered white noise
      const noiseLen = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        data[i] = Math.random() * 2 - 1;
      }

      this.noiseSrc = ctx.createBufferSource();
      this.noiseSrc.buffer = noiseBuf;
      this.noiseSrc.loop = true;

      this.screechBand = ctx.createBiquadFilter();
      this.screechBand.type = "bandpass";
      this.screechBand.frequency.value = 1480;
      this.screechBand.Q.value = 6.5;

      this.screechGain = ctx.createGain();
      this.screechGain.gain.value = 0.0;

      this.noiseSrc.connect(this.screechBand);
      this.screechBand.connect(this.screechGain);
      this.screechGain.connect(this.masterGain);
      this.noiseSrc.start();

      this.initialized = true;
    } catch {
      // Ignore audio errors in headless/restricted browsers
    }
  }

  setEngineType(type) {
    this.engineType = type || "i4_turbo";
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0.0 : 0.28, this.ctx.currentTime, 0.04);
    }
    return this.muted;
  }

  triggerTurboFlutter() {
    if (!this.initialized || this.muted || this.engineType === "v8_gt" || this.engineType === "tofas_abarti") return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    const startHz = this.engineType === "i6_2jz" ? 2350 : 1950;
    osc.frequency.setValueAtTime(startHz, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.26);

    // Classic JDM "stututu" amplitude envelope
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.13, now + 0.03);
    g.gain.linearRampToValueAtTime(0.02, now + 0.07);
    g.gain.linearRampToValueAtTime(0.10, now + 0.11);
    g.gain.linearRampToValueAtTime(0.015, now + 0.15);
    g.gain.linearRampToValueAtTime(0.07, now + 0.19);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.27);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  /**
   * KORNA: iki kareli (dual-tone) korna. Basılı tutuldukça çalar, bırakılınca
   * kesilir. Uzaktan duyulan korna için `volume` düşük verilir.
   */
  hornStart(volume = 0.16) {
    if (!this.initialized || !this.ctx || this.muted) return false;
    const now = this.ctx.currentTime;
    if (this.hornActive) return true;
    if (now < this.hornCooldownUntil) return false;
    try {
      const out = this.ctx.createGain();
      out.gain.setValueAtTime(0.0001, now);
      out.gain.exponentialRampToValueAtTime(Math.max(0.001, volume), now + 0.04);

      const band = this.ctx.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.value = 1100;
      band.Q.value = 0.9;

      // Klasik çift tonlu korna: ~415 Hz + ~520 Hz
      const oscA = this.ctx.createOscillator();
      oscA.type = "square";
      oscA.frequency.setValueAtTime(415, now);
      const oscB = this.ctx.createOscillator();
      oscB.type = "sawtooth";
      oscB.frequency.setValueAtTime(523, now);

      const gA = this.ctx.createGain(); gA.gain.value = 0.55;
      const gB = this.ctx.createGain(); gB.gain.value = 0.45;

      oscA.connect(gA); oscB.connect(gB);
      gA.connect(band); gB.connect(band);
      band.connect(out);
      out.connect(this.masterGain);
      oscA.start(now); oscB.start(now);

      this.hornNodes = { oscA, oscB, out, band };
      this.hornActive = true;
      return true;
    } catch {
      return false;
    }
  }

  hornStop() {
    if (!this.hornActive || !this.hornNodes || !this.ctx) return;
    const { oscA, oscB, out } = this.hornNodes;
    const now = this.ctx.currentTime;
    try {
      out.gain.cancelScheduledValues(now);
      out.gain.setTargetAtTime(0.0001, now, 0.03);
      oscA.stop(now + 0.12);
      oscB.stop(now + 0.12);
    } catch {}
    this.hornNodes = null;
    this.hornActive = false;
    // İki korna arasında en az 120 ms boşluk (üst üste binmesin)
    this.hornCooldownUntil = now + 0.12;
  }

  /** Uzaktan korna: tek seferlik kısa "düt" (0.35 sn). */
  playRemoteHorn(volume = 0.1) {
    if (this.hornStart(volume)) {
      setTimeout(() => this.hornStop(), 350);
    }
  }

  update(physics, throttle, handbrake) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    const rpmNorm = (physics.rpm - 900) / 7000;
    let baseFreq = 58 + rpmNorm * 215;
    let subRatio = 1.5;
    if (this.engineType === "v8_gt") {
      baseFreq = 46 + rpmNorm * 165;
      subRatio = 0.5;
    } else if (this.engineType === "i6_2jz") {
      baseFreq = 68 + rpmNorm * 255;
      subRatio = 1.5;
    } else if (this.engineType === "rotary_13b") {
      // High-revving 13B Twin-Rotor Wankel scream + slight brap modulation at low RPM
      const brap = rpmNorm < 0.18 ? Math.sin(now * 36) * 8 : 0;
      baseFreq = 86 + rpmNorm * 315 + brap;
      subRatio = 1.333;
    } else if (this.engineType === "tofas_abarti") {
      baseFreq = 52 + rpmNorm * 192;
      subRatio = 2.0;
    } else if (this.engineType === "v6_vr38") {
      // VR38DETT (GT-R): derin, çift turbolu homurtu + üst devirde metalik keskinlik
      baseFreq = 60 + rpmNorm * 246 + (rpmNorm > 0.7 ? Math.sin(now * 19) * 3 : 0);
      subRatio = 1.0;
    }

    this.osc1.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.osc2.frequency.setTargetAtTime(baseFreq * subRatio, now, 0.03);
    this.engineFilter.frequency.setTargetAtTime(
      280 + rpmNorm * (throttle > 0 ? 1650 : 740),
      now,
      0.04
    );

    const engVol = 0.16 + rpmNorm * 0.22 + (throttle > 0 ? 0.09 : 0);
    this.engineGain.gain.setTargetAtTime(engVol, now, 0.04);

    // Trigger turbo flutter when lifting off gas at high RPM
    if (this.prevThrottle > 0 && throttle === 0 && physics.rpm > 4500) {
      this.triggerTurboFlutter();
    }
    this.prevThrottle = throttle;

    // Tire screech proportional to drift angle & handbrake
    const slideIntensity = physics.isDrifting
      ? Math.min(1.0, (physics.driftAngleDeg - 10) / 38)
      : handbrake > 0 && physics.speed > 5
      ? 0.55
      : 0.0;

    this.screechBand.frequency.setTargetAtTime(1250 + slideIntensity * 480, now, 0.05);
    this.screechGain.gain.setTargetAtTime(slideIntensity * 0.24, now, 0.05);
  }
}
