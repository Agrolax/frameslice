/**
 * Sound for Beacon Island. No music, no sound files: every effect and the
 * ambience is made on the spot with Web Audio (noise, filters and a few
 * oscillators), so there is nothing to license.
 *
 * Game code only queues sound events. The "audio" job drains the queue,
 * builds the nodes, pans each sound by where it is on screen, and moves the
 * ambience (sea, wind, leaves, creaks) with where Pip stands. An event that
 * waited longer than a quarter second is dropped, so a busy frame never
 * makes a late splash.
 *
 * Audio starts on the first tap or key press, which browsers (and iPhone
 * Safari) require.
 */
import { Vector3, type Camera } from 'three/webgpu';

export type SoundKind =
  | 'step'
  | 'hop'
  | 'land'
  | 'talk'
  | 'pickup'
  | 'chest'
  | 'gem'
  | 'turn'
  | 'grind'
  | 'seal'
  | 'servo'
  | 'launch'
  | 'impact'
  | 'hurt'
  | 'warp'
  | 'core'
  | 'finale'
  | 'down'
  | 'scrape'
  | 'checkpoint';

interface Ev {
  kind: SoundKind;
  at: number;
  pos?: { x: number; y: number; z: number };
  /** Kind-specific number: ground softness for steps, voice pitch for talk. */
  n?: number;
}

type Ambience = 'island' | 'forest' | 'pass';

const KEY = 'beacon-island-sound';

export class Sound {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private amb!: GainNode;
  private noise!: AudioBuffer;
  private readonly queue: Ev[] = [];
  private beds: { sea: GainNode; wind: GainNode; leaves: GainNode; windFilter: BiquadFilterNode; leafFilter: BiquadFilterNode } | null = null;
  private motor: { low: OscillatorNode; high: OscillatorNode; filter: BiquadFilterNode; gain: GainNode; rumble: GainNode } | null = null;
  /**
   * The jeep's engine, set every frame by the game: on while driving, rpm
   * 0..1 from speed, load 0..1 from the throttle. Made from two detuned
   * oscillators through a low-pass filter that opens with the revs.
   */
  readonly engine = { on: false, rpm: 0, load: 0 };
  private nextCreak = 3;
  private t = 0;
  private readonly v = new Vector3();
  /** 0..1 */
  volume = 0.8;
  muted = false;
  /** Events played and dropped, for the panel and the AI helper. */
  played = 0;
  dropped = 0;

  constructor() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { volume?: number; muted?: boolean };
      if (typeof s.volume === 'number') this.volume = s.volume;
      if (typeof s.muted === 'boolean') this.muted = s.muted;
    } catch {
      /* first visit */
    }
    const unlock = () => {
      this.start();
      if (this.ctx?.state === 'running') {
        removeEventListener('pointerdown', unlock, true);
        removeEventListener('touchend', unlock, true);
        removeEventListener('keydown', unlock, true);
      }
    };
    addEventListener('pointerdown', unlock, true);
    addEventListener('touchend', unlock, true);
    addEventListener('keydown', unlock, true);
  }

  get running(): boolean {
    return this.ctx?.state === 'running';
  }

  /** Creates or resumes the audio context. Must run inside a tap or key press. */
  start(): void {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = (this.ctx = new AC());
      this.master = ctx.createGain();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(ctx.destination);
      this.sfx = ctx.createGain();
      this.amb = ctx.createGain();
      this.sfx.connect(this.master);
      this.amb.connect(this.master);
      this.amb.gain.value = 0;
      const len = ctx.sampleRate * 2;
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      // iOS wants a sound started inside the gesture before it lets go.
      const blip = ctx.createBufferSource();
      blip.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      blip.connect(ctx.destination);
      blip.start();
      this.applyVolume();
      this.makeBeds();
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  setVolume(v: number): void {
    this.volume = v;
    this.applyVolume();
    this.save();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyVolume();
    this.save();
  }

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify({ volume: this.volume, muted: this.muted }));
    } catch {
      /* private mode */
    }
  }

  private applyVolume(): void {
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
  }

  /** Queues a sound. Cheap; the "audio" job does the work. */
  play(kind: SoundKind, pos?: { x: number; y: number; z: number }, n?: number): void {
    if (!this.running || this.muted) return;
    if (this.queue.length > 48) this.queue.shift();
    this.queue.push({ kind, at: performance.now(), pos: pos ? { x: pos.x, y: pos.y, z: pos.z } : undefined, n });
  }

  /** Waiting events, for the job's hasWork. */
  get pending(): number {
    return this.queue.length;
  }

  /**
   * The "audio" job. Plays queued events panned by screen position and
   * moves the ambience: `sea` and `leaves` are 0..1 amounts for where Pip is.
   */
  update(dt: number, cam: Camera, listener: Vector3, mix: { area: Ambience; sea: number; gust: number }): void {
    if (!this.ctx || !this.running) return;
    this.t += dt;
    const now = performance.now();
    while (this.queue.length) {
      const e = this.queue.shift()!;
      if (now - e.at > 250) {
        this.dropped++;
        continue;
      }
      let pan = 0;
      let gain = 1;
      if (e.pos) {
        const v = this.v.set(e.pos.x, e.pos.y, e.pos.z);
        const dist = v.distanceTo(listener);
        v.project(cam);
        pan = Math.max(-1, Math.min(1, v.x * 0.8));
        gain = 1 / (1 + Math.max(0, dist - 3) * 0.12);
      }
      this.fire(e, pan, gain);
      this.played++;
    }
    this.mix(mix, dt);
  }

  // ---- building blocks ------------------------------------------------------

  private out(pan: number, gain: number): GainNode {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.value = gain;
    if (pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p).connect(this.sfx);
    } else g.connect(this.sfx);
    return g;
  }

  /** A burst of filtered noise with a quick attack and an exponential tail. */
  private hiss(to: AudioNode, at: number, dur: number, type: BiquadFilterType, f0: number, f1: number, q: number, peak: number): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, at);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + Math.min(0.02, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f).connect(g).connect(to);
    src.start(at, Math.random() * 1.5);
    src.stop(at + dur + 0.05);
  }

  /** A pitched blip that glides from f0 to f1. */
  private tone(to: AudioNode, at: number, dur: number, type: OscillatorType, f0: number, f1: number, peak: number, attack = 0.005): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, at);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(to);
    o.start(at);
    o.stop(at + dur + 0.05);
  }

  private fire(e: Ev, pan: number, gain: number): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + 0.005;
    const o = this.out(pan, gain);
    switch (e.kind) {
      case 'step': {
        // Soft ground thuds; sandier and crunchier on paths.
        const soft = e.n ?? 1;
        const f = 500 + Math.random() * 300;
        this.hiss(o, t, 0.09, 'bandpass', soft ? f : f * 2.4, soft ? f * 0.5 : f * 1.4, soft ? 1.2 : 2, soft ? 0.12 : 0.1);
        this.tone(o, t, 0.06, 'sine', 140, 70, soft ? 0.1 : 0.06);
        break;
      }
      case 'hop':
        this.tone(o, t, 0.18, 'sine', 300, 720, 0.18);
        this.tone(o, t, 0.1, 'triangle', 600, 1100, 0.05);
        break;
      case 'land':
        this.tone(o, t, 0.12, 'sine', 160, 60, 0.22);
        this.hiss(o, t, 0.08, 'lowpass', 900, 300, 0.7, 0.12);
        break;
      case 'talk': {
        // Bot chatter: a little burst of squarish blips around the bot's own pitch.
        const base = e.n ?? 440;
        const count = 3 + Math.floor(Math.random() * 3);
        for (let i = 0; i < count; i++) {
          const f = base * (0.85 + Math.random() * 0.4);
          this.tone(o, t + i * 0.075, 0.06, 'square', f, f * (0.9 + Math.random() * 0.25), 0.045);
        }
        break;
      }
      case 'pickup':
        // A bright two-step "got it".
        this.tone(o, t, 0.12, 'triangle', 880, 900, 0.16);
        this.tone(o, t + 0.09, 0.22, 'triangle', 1320, 1340, 0.16);
        this.hiss(o, t + 0.05, 0.25, 'highpass', 6000, 9000, 0.5, 0.03);
        break;
      case 'chest':
        // Hinge creak, then a sparkle.
        this.tone(o, t, 0.32, 'sawtooth', 180, 240, 0.05, 0.03);
        this.hiss(o, t, 0.3, 'bandpass', 1200, 900, 6, 0.08);
        this.tone(o, t + 0.32, 0.14, 'triangle', 988, 1000, 0.13);
        this.tone(o, t + 0.42, 0.3, 'triangle', 1480, 1500, 0.13);
        this.hiss(o, t + 0.35, 0.4, 'highpass', 7000, 10000, 0.5, 0.04);
        break;
      case 'gem':
        // Crystal chime: three rising glassy notes and a shimmer.
        this.tone(o, t, 0.5, 'triangle', 1175, 1180, 0.12);
        this.tone(o, t + 0.08, 0.5, 'triangle', 1568, 1575, 0.11);
        this.tone(o, t + 0.16, 0.7, 'sine', 2349, 2360, 0.1);
        this.hiss(o, t + 0.05, 0.6, 'highpass', 6000, 11000, 0.6, 0.05);
        break;
      case 'turn':
        // A stone mirror turning on its base: a click and a short grind.
        this.tone(o, t, 0.05, 'square', 900, 600, 0.06);
        this.hiss(o, t + 0.02, 0.3, 'bandpass', 500, 300, 3, 0.12);
        break;
      case 'grind':
        // A stone block sliding a step: low rumble and grit.
        this.hiss(o, t, 0.4, 'lowpass', 700, 250, 0.9, 0.3);
        this.tone(o, t, 0.35, 'sawtooth', 70, 55, 0.05, 0.03);
        break;
      case 'seal':
        // The shrine seal sinking: a long rumble, then a bright chord.
        this.hiss(o, t, 1.4, 'lowpass', 500, 150, 0.8, 0.35);
        this.tone(o, t, 1.2, 'sawtooth', 60, 45, 0.06, 0.2);
        this.tone(o, t + 1.1, 0.8, 'triangle', 880, 880, 0.1);
        this.tone(o, t + 1.1, 0.8, 'triangle', 1320, 1320, 0.08);
        this.tone(o, t + 1.1, 0.9, 'sine', 1760, 1760, 0.07);
        break;
      case 'servo':
        // Robot motor winding up.
        this.tone(o, t, 0.6, 'sawtooth', 110, 260, 0.05, 0.08);
        this.hiss(o, t, 0.6, 'bandpass', 600, 1800, 8, 0.05);
        break;
      case 'launch':
        // Cannon thump and a rising whoosh.
        this.tone(o, t, 0.25, 'sine', 120, 45, 0.5);
        this.hiss(o, t, 0.12, 'lowpass', 2000, 300, 0.7, 0.3);
        this.hiss(o, t + 0.03, 0.7, 'bandpass', 400, 1600, 1.4, 0.16);
        break;
      case 'impact':
        // Fiery splash: low boom and crackle.
        this.tone(o, t, 0.4, 'sine', 90, 35, 0.55);
        this.hiss(o, t, 0.5, 'lowpass', 3000, 200, 0.8, 0.4);
        for (let i = 0; i < 5; i++) this.hiss(o, t + 0.05 + Math.random() * 0.35, 0.03, 'highpass', 3000, 4000, 1, 0.12);
        break;
      case 'hurt':
        this.tone(o, t, 0.3, 'square', 520, 180, 0.09);
        this.tone(o, t + 0.04, 0.28, 'sine', 400, 150, 0.15);
        break;
      case 'down':
        this.tone(o, t, 0.7, 'triangle', 600, 120, 0.15);
        this.tone(o, t + 0.1, 0.6, 'square', 300, 80, 0.05);
        break;
      case 'warp':
        // The iris: a falling swoosh.
        this.hiss(o, t, 0.75, 'bandpass', 2400, 300, 3, 0.22);
        this.tone(o, t, 0.6, 'sine', 900, 200, 0.08);
        break;
      case 'core':
        this.tone(o, t, 0.6, 'sine', 220, 880, 0.18, 0.05);
        this.hiss(o, t, 0.8, 'bandpass', 800, 5000, 2, 0.08);
        this.tone(o, t + 0.5, 0.6, 'triangle', 1760, 1760, 0.1);
        break;
      case 'scrape':
        // Metal along rock: a gritty band of noise with a squeal on top.
        this.hiss(o, t, 0.3, 'bandpass', 1800, 900, 4, 0.12);
        this.tone(o, t, 0.22, 'sawtooth', 1400 + Math.random() * 400, 900, 0.025);
        break;
      case 'checkpoint':
        this.tone(o, t, 0.12, 'triangle', 880, 880, 0.12);
        this.tone(o, t + 0.11, 0.22, 'triangle', 1320, 1320, 0.12);
        break;
      case 'finale':
        // The lamp powering up: hum, rising swell, then a bright ding.
        this.tone(o, t, 1.6, 'sawtooth', 55, 110, 0.06, 0.4);
        this.hiss(o, t, 1.8, 'bandpass', 300, 4000, 1.5, 0.1);
        this.tone(o, t + 1.6, 1.4, 'sine', 1320, 1320, 0.22);
        this.tone(o, t + 1.6, 1.0, 'sine', 2640, 2640, 0.06);
        break;
    }
  }

  // ---- ambience ---------------------------------------------------------------

  private makeBeds(): void {
    const ctx = this.ctx!;
    const loop = (f: BiquadFilterNode) => {
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.connect(f);
      s.start(0, Math.random() * 1.5);
    };
    // Sea: low rumble whose level rolls like waves.
    const seaF = ctx.createBiquadFilter();
    seaF.type = 'lowpass';
    seaF.frequency.value = 520;
    const sea = ctx.createGain();
    sea.gain.value = 0;
    loop(seaF);
    seaF.connect(sea).connect(this.amb);
    // Wind: a slow band of air.
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 700;
    windFilter.Q.value = 0.8;
    const wind = ctx.createGain();
    wind.gain.value = 0;
    loop(windFilter);
    windFilter.connect(wind).connect(this.amb);
    // Leaves: high, airy rustle.
    const leafFilter = ctx.createBiquadFilter();
    leafFilter.type = 'highpass';
    leafFilter.frequency.value = 2600;
    const leaves = ctx.createGain();
    leaves.gain.value = 0;
    loop(leafFilter);
    leafFilter.connect(leaves).connect(this.amb);
    this.beds = { sea, wind, leaves, windFilter, leafFilter };
    // Engine: idles silent until the jeep is driven.
    const low = ctx.createOscillator();
    low.type = 'sawtooth';
    low.frequency.value = 38;
    const high = ctx.createOscillator();
    high.type = 'square';
    high.frequency.value = 76.7;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 220;
    filter.Q.value = 2.5;
    const hg = ctx.createGain();
    hg.gain.value = 0.35;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    low.connect(filter);
    high.connect(hg).connect(filter);
    filter.connect(gain).connect(this.sfx);
    // Tyres on gravel: a low noise bed that rises with speed.
    const rumbleF = ctx.createBiquadFilter();
    rumbleF.type = 'lowpass';
    rumbleF.frequency.value = 380;
    const rumble = ctx.createGain();
    rumble.gain.value = 0;
    loop(rumbleF);
    rumbleF.connect(rumble).connect(this.sfx);
    low.start();
    high.start();
    this.motor = { low, high, filter, gain, rumble };
    this.amb.gain.setTargetAtTime(1, ctx.currentTime, 1.5);
  }

  private mix(m: { area: Ambience; sea: number; gust: number }, dt: number): void {
    const b = this.beds;
    if (!b) return;
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const t = this.t;
    const wave = 0.55 + 0.45 * Math.sin(t * 0.9) * Math.sin(t * 0.37 + 1);
    const gust = Math.max(0, Math.min(1, m.gust));
    const e = this.engine;
    if (this.motor) {
      const rpm = Math.max(0, Math.min(1, e.rpm));
      const hz = 38 + rpm * 70 + e.load * 8;
      this.motor.low.frequency.setTargetAtTime(hz, now, 0.08);
      this.motor.high.frequency.setTargetAtTime(hz * 2.02, now, 0.08);
      this.motor.filter.frequency.setTargetAtTime(220 + rpm * 900 + e.load * 500, now, 0.1);
      this.motor.gain.gain.setTargetAtTime(e.on ? 0.05 + 0.05 * e.load + 0.03 * rpm : 0, now, 0.15);
      this.motor.rumble.gain.setTargetAtTime(e.on ? 0.2 * rpm : 0, now, 0.2);
    }
    if (m.area === 'pass') {
      // A dry canyon: more wind, hardly any leaves, no sea.
      b.sea.gain.setTargetAtTime(0, now, 0.4);
      b.wind.gain.setTargetAtTime(0.08 + 0.12 * gust, now, 0.5);
      b.leaves.gain.setTargetAtTime(0.006 + 0.01 * gust, now, 0.5);
    } else if (m.area === 'island') {
      b.sea.gain.setTargetAtTime(0.32 * m.sea * wave, now, 0.3);
      b.wind.gain.setTargetAtTime(0.05 + 0.08 * gust, now, 0.5);
      b.leaves.gain.setTargetAtTime(0.012 + 0.02 * gust, now, 0.5);
    } else {
      b.sea.gain.setTargetAtTime(0, now, 0.4);
      b.wind.gain.setTargetAtTime(0.04 + 0.06 * gust, now, 0.5);
      b.leaves.gain.setTargetAtTime(0.03 + 0.07 * gust, now, 0.4);
      // Old trunks creak now and then.
      this.nextCreak -= dt;
      if (this.nextCreak <= 0) {
        this.nextCreak = 4 + Math.random() * 7;
        const o = this.out(Math.random() * 1.6 - 0.8, 0.5);
        const at = now + 0.01;
        const f = 70 + Math.random() * 60;
        const dur = 0.6 + Math.random() * 0.8;
        // A creak is a slow saw with a wobbling pitch, through a narrow band.
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(f, at);
        for (let i = 1; i <= 6; i++) osc.frequency.linearRampToValueAtTime(f * (0.85 + Math.random() * 0.35), at + (dur * i) / 6);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 900 + Math.random() * 500;
        bp.Q.value = 5;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.12, at + 0.1);
        g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        osc.connect(bp).connect(g).connect(o);
        osc.start(at);
        osc.stop(at + dur + 0.05);
      }
    }
    b.windFilter.frequency.setTargetAtTime(500 + gust * 600, now, 0.5);
    b.leafFilter.frequency.setTargetAtTime(2400 + gust * 1600, now, 0.5);
  }
}
