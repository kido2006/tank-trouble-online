/**
 * Procedural Web Audio API synthesizer for classic Tank Trouble sound effects.
 * Zero external MP3 dependencies, instant zero-latency playback!
 */
export class SoundFX {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('tt_muted') === '1';
  }

  ensureContext() {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem('tt_muted', this.muted ? '1' : '0');
    return this.muted;
  }

  tone({ type = 'square', freqStart = 440, freqEnd = 220, duration = 0.1, gain = 0.14, delay = 0 }) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, t0);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + duration);
    }
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + duration);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.01);
  }

  noise({ duration = 0.25, gain = 0.2, filterFreq = 900, delay = 0 }) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterFreq, t0);
    filter.frequency.exponentialRampToValueAtTime(120, t0 + duration);

    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + duration);

    src.connect(filter);
    filter.connect(g);
    g.connect(ctx.destination);
    src.start(t0);
  }

  shoot(weapon = 'normal') {
    if (weapon === 'gatling') {
      this.tone({ type: 'sawtooth', freqStart: 420, freqEnd: 130, duration: 0.055, gain: 0.08 });
      return;
    }
    if (weapon === 'missile') {
      this.tone({ type: 'sawtooth', freqStart: 190, freqEnd: 520, duration: 0.18, gain: 0.11 });
      this.noise({ duration: 0.16, gain: 0.12, filterFreq: 1400 });
      return;
    }
    if (weapon === 'frag') {
      this.tone({ type: 'triangle', freqStart: 220, freqEnd: 75, duration: 0.16, gain: 0.16 });
      return;
    }
    this.tone({ type: 'triangle', freqStart: 320, freqEnd: 95, duration: 0.09, gain: 0.15 });
    this.noise({ duration: 0.05, gain: 0.07, filterFreq: 1600 });
  }

  bounce() {
    this.tone({ type: 'sine', freqStart: 540, freqEnd: 340, duration: 0.045, gain: 0.055 });
  }

  laser() {
    this.tone({ type: 'sawtooth', freqStart: 1400, freqEnd: 180, duration: 0.24, gain: 0.16 });
    this.tone({ type: 'square', freqStart: 920, freqEnd: 140, duration: 0.22, gain: 0.09 });
  }

  explode() {
    this.noise({ duration: 0.42, gain: 0.26, filterFreq: 950 });
    this.tone({ type: 'sawtooth', freqStart: 140, freqEnd: 32, duration: 0.36, gain: 0.2 });
  }

  fragBoom() {
    this.noise({ duration: 0.3, gain: 0.22, filterFreq: 1700 });
    this.tone({ type: 'square', freqStart: 280, freqEnd: 60, duration: 0.22, gain: 0.15 });
  }

  pickup() {
    this.tone({ type: 'sine', freqStart: 520, freqEnd: 660, duration: 0.08, gain: 0.11, delay: 0 });
    this.tone({ type: 'sine', freqStart: 780, freqEnd: 1040, duration: 0.12, gain: 0.11, delay: 0.07 });
  }

  shieldBreak() {
    this.tone({ type: 'sine', freqStart: 1100, freqEnd: 280, duration: 0.2, gain: 0.15 });
    this.noise({ duration: 0.12, gain: 0.1, filterFreq: 3200 });
  }

  mineDrop() {
    this.tone({ type: 'sine', freqStart: 420, freqEnd: 420, duration: 0.07, gain: 0.09 });
  }

  go() {
    this.tone({ type: 'triangle', freqStart: 660, freqEnd: 880, duration: 0.15, gain: 0.13 });
  }

  roundWin() {
    this.tone({ type: 'triangle', freqStart: 523, freqEnd: 523, duration: 0.12, gain: 0.12, delay: 0 });
    this.tone({ type: 'triangle', freqStart: 659, freqEnd: 659, duration: 0.12, gain: 0.12, delay: 0.11 });
    this.tone({ type: 'triangle', freqStart: 784, freqEnd: 784, duration: 0.2, gain: 0.13, delay: 0.22 });
  }
}
