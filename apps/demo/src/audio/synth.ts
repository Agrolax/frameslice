/**
 * A small sound kit built only from code: no audio files, so nothing to
 * license and nothing to download. One AudioContext, unlocked on the first
 * tap or key (browsers keep audio silent until then), a master volume with
 * mute that is saved in localStorage, three noise colours made in code, and
 * helpers for looped noise beds and one-shot sounds.
 *
 * The noise buffers are made a slice at a time by build(): the scene's
 * "audio" job calls it, so the work shows up on the scheduler like the
 * decoding a game with recorded sounds would do.
 *
 * No imports from the scene: the island game can use it too.
 */

export interface SoundSettings {
  on: boolean;
  /** 0..1 */
  volume: number;
}

const KEY = "frameslice.sound";
/** Seconds of each noise colour (looped, so its length only sets how soon it repeats). */
const NOISE_SECONDS = 3;

export function loadSoundSettings(): SoundSettings {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<SoundSettings>;
      return {
        on: s.on !== false,
        volume: typeof s.volume === "number" ? clamp01(s.volume) : 0.7,
      };
    }
  } catch {
    // Private mode or bad JSON: use the defaults.
  }
  return { on: true, volume: 0.7 };
}

function saveSoundSettings(s: SoundSettings): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(s));
  } catch {
    // Not saved; it still applies to this page.
  }
}

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export type NoiseColour = "white" | "pink" | "brown";

/**
 * Fills noise samples a slice at a time. Pink uses Paul Kellet's filter,
 * brown is integrated white noise; both are scaled to about the same level.
 */
export class NoiseMaker {
  readonly data: Record<NoiseColour, Float32Array>;
  private at = 0;
  private seed = 0x2f6b1d;
  private b = [0, 0, 0, 0, 0, 0, 0];
  private brown = 0;

  constructor(readonly sampleRate: number) {
    const n = Math.round(sampleRate * NOISE_SECONDS);
    this.data = {
      white: new Float32Array(n),
      pink: new Float32Array(n),
      brown: new Float32Array(n),
    };
  }

  get length(): number {
    return this.data.white.length;
  }

  get done(): boolean {
    return this.at >= this.length;
  }

  /** 0..1 */
  get progress(): number {
    return this.at / this.length;
  }

  private rand(): number {
    // xorshift32: the same noise on every device and every run.
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return (this.seed / 0xffffffff) * 2 - 1;
  }

  /** The next sample of each colour. */
  private next(): [number, number, number] {
    const w = this.rand();
    const b = this.b;
    b[0] = 0.99886 * b[0]! + w * 0.0555179;
    b[1] = 0.99332 * b[1]! + w * 0.0750759;
    b[2] = 0.969 * b[2]! + w * 0.153852;
    b[3] = 0.8665 * b[3]! + w * 0.3104856;
    b[4] = 0.55 * b[4]! + w * 0.5329522;
    b[5] = -0.7616 * b[5]! - w * 0.016898;
    const pink = (b[0]! + b[1]! + b[2]! + b[3]! + b[4]! + b[5]! + b[6]! + w * 0.5362) * 0.11;
    b[6] = w * 0.115926;
    this.brown = (this.brown + 0.02 * w) / 1.02;
    return [w * 0.5, pink, this.brown * 3.5];
  }

  /** Makes up to `samples` more samples of each colour. Returns how many it made. */
  step(samples: number): number {
    const end = Math.min(this.length, this.at + samples);
    const { white, pink, brown } = this.data;
    for (let i = this.at; i < end; i++) {
      const [w, p, br] = this.next();
      white[i] = w;
      pink[i] = p;
      brown[i] = br;
    }
    // Seamless loop: make 20 ms past the end and fade it into the start, so
    // the first sample is the one that would have followed the last.
    if (end === this.length && this.at < end) {
      const fade = Math.round(this.sampleRate * 0.02);
      for (let k = 0; k < fade; k++) {
        const t = k / fade;
        const more = this.next();
        [white, pink, brown].forEach((a, c) => {
          a[k] = a[k]! * t + more[c]! * (1 - t);
        });
      }
    }
    const made = end - this.at;
    this.at = end;
    return made;
  }
}

/** A looped noise colour through a filter, with a gain to fade it in and out. */
export interface Bed {
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly pan: StereoPannerNode;
  /** Eases the level (and the filter's frequency, if given) towards new values. */
  set(level: number, freq?: number, ease?: number): void;
  /** Ends the loop for good. */
  stop(): void;
}

export class Synth {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  settings: SoundSettings;
  /** Silenced for now by the page (a bench run), whatever the settings say. */
  held = false;
  private noise: NoiseMaker | null = null;
  private buffers: Partial<Record<NoiseColour, AudioBuffer>> = {};
  private listeners = new Set<() => void>();

  constructor() {
    this.settings = loadSoundSettings();
  }

  /** True once a tap or key has started the audio and the noise is made. */
  get ready(): boolean {
    return !!this.ctx && this.ctx.state === "running" && !!this.buffers.white;
  }

  /** Sound is wanted and could play (it may still be waiting for the first tap). */
  get audible(): boolean {
    return this.settings.on && this.settings.volume > 0;
  }

  /**
   * Waits for a tap or key anywhere on the page, then starts the audio. It
   * keeps listening until the audio really runs: iPhone Safari only lets a
   * touch's end (or a click) start sound, not the moment the finger lands,
   * and it can suspend the audio again when the page is hidden or a call
   * comes in.
   */
  unlockOnGesture(target: EventTarget = globalThis): void {
    const events = ["pointerdown", "pointerup", "touchend", "click", "keydown"];
    const go = () => {
      if (this.ctx?.state === "running") return;
      this.unlock();
      // resume() settles a moment later; check again then.
      setTimeout(() => this.emit(), 100);
    };
    for (const e of events) target.addEventListener(e, go, true);
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && this.ctx && this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
      });
  }

  unlock(): void {
    if (typeof AudioContext !== "function") return;
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      this.ctx = ctx;
      this.master = ctx.createGain();
      this.master.gain.value = this.level();
      // A gentle limiter so landings and thunder never clip.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 8;
      comp.ratio.value = 6;
      comp.attack.value = 0.004;
      comp.release.value = 0.2;
      this.master.connect(comp).connect(ctx.destination);
      this.noise = new NoiseMaker(ctx.sampleRate);
      ctx.addEventListener("statechange", () => this.emit());
    }
    const ctx = this.ctx;
    if (ctx.state !== "running") {
      // iPhone Safari wants a sound started inside the tap itself: a silent one will do.
      try {
        const src = ctx.createBufferSource();
        src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        /* ignore */
      }
      void ctx.resume().catch(() => {});
    }
    this.emit();
  }

  /**
   * Makes the next slice of noise (about `ms` worth of work). Returns true
   * while there is more to make.
   */
  build(samples = 24000): boolean {
    const n = this.noise;
    if (!n || !this.ctx || n.done) return false;
    n.step(samples);
    if (n.done) {
      for (const c of ["white", "pink", "brown"] as const) {
        const buf = this.ctx.createBuffer(1, n.length, n.sampleRate);
        buf.copyToChannel(n.data[c] as Float32Array<ArrayBuffer>, 0);
        this.buffers[c] = buf;
      }
      this.emit();
      return false;
    }
    return true;
  }

  get building(): boolean {
    return !!this.noise && !this.noise.done;
  }

  /** Silences everything while a bench runs, so its numbers match a silent page. */
  setHeld(held: boolean): void {
    if (this.held === held) return;
    this.held = held;
    this.apply(false);
  }

  /** A soft tick for buttons. */
  click(): void {
    if (!this.ready || !this.audible || this.held) return;
    this.tone({ type: "triangle", freq: 1800, freqEnd: 1100, level: 0.05, decay: 0.035 });
  }

  setOn(on: boolean): void {
    this.settings = { ...this.settings, on };
    this.apply();
  }

  setVolume(v: number): void {
    this.settings = { ...this.settings, volume: clamp01(v) };
    this.apply();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  private level(): number {
    // Volume on a curve: the slider feels even to the ear.
    return this.settings.on && !this.held ? this.settings.volume ** 2 : 0;
  }

  private apply(save = true): void {
    if (save) saveSoundSettings(this.settings);
    if (this.master && this.ctx)
      this.master.gain.setTargetAtTime(this.level(), this.ctx.currentTime, 0.05);
    this.emit();
  }

  /** A looped noise bed (silent until set() raises it). Needs ready. */
  bed(colour: NoiseColour, type: BiquadFilterType, freq: number, q = 0.7): Bed | null {
    const ctx = this.ctx;
    const buf = this.buffers[colour];
    if (!ctx || !buf || !this.master) return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    // Start each bed at a different point so two beds of one colour don't phase.
    const offset = Math.random() * buf.duration;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    src.connect(filter).connect(gain).connect(pan).connect(this.master);
    src.start(ctx.currentTime, offset);
    return {
      filter,
      gain,
      pan,
      set(level, f, ease = 0.08) {
        const t = ctx.currentTime;
        gain.gain.setTargetAtTime(Math.max(0, level), t, ease);
        if (f !== undefined) filter.frequency.setTargetAtTime(f, t, ease);
      },
      stop() {
        src.stop();
        pan.disconnect();
      },
    };
  }

  /**
   * A short burst of filtered noise with a fast attack and an exponential
   * fall: thumps, splashes, clicks, thunder.
   */
  burst(opts: {
    colour?: NoiseColour;
    type?: BiquadFilterType;
    freq: number;
    /** Where the filter ends up (a sweep), if different. */
    freqEnd?: number;
    q?: number;
    level: number;
    attack?: number;
    decay: number;
    delay?: number;
    pan?: number;
  }): void {
    const ctx = this.ctx;
    const buf = this.buffers[opts.colour ?? "white"];
    if (!ctx || !buf || !this.master) return;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const attack = opts.attack ?? 0.004;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = opts.type ?? "lowpass";
    filter.frequency.setValueAtTime(opts.freq, t0);
    if (opts.freqEnd !== undefined)
      filter.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), t0 + opts.decay);
    filter.Q.value = opts.q ?? 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, opts.level), t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + opts.decay);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, opts.pan ?? 0));
    src.connect(filter).connect(gain).connect(pan).connect(this.master);
    src.start(t0, Math.random() * (buf.duration - 1));
    src.stop(t0 + attack + opts.decay + 0.05);
  }

  /** A short tone that slides in pitch: thuds, creaks, UI ticks. */
  tone(opts: {
    type?: OscillatorType;
    freq: number;
    freqEnd?: number;
    level: number;
    attack?: number;
    decay: number;
    delay?: number;
    pan?: number;
  }): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const t0 = ctx.currentTime + (opts.delay ?? 0);
    const attack = opts.attack ?? 0.003;
    const osc = ctx.createOscillator();
    osc.type = opts.type ?? "sine";
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.freqEnd !== undefined)
      osc.frequency.exponentialRampToValueAtTime(Math.max(10, opts.freqEnd), t0 + attack + opts.decay);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, opts.level), t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + opts.decay);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, opts.pan ?? 0));
    osc.connect(gain).connect(pan).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + attack + opts.decay + 0.05);
  }
}
