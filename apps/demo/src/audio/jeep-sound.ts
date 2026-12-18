/**
 * The jeep world's sounds, all made in code (synth.ts): no music, only the
 * jeep and the weather. The scene's "audio" job calls update() with what the
 * jeep and the sky are doing; this turns it into levels and pitches.
 *
 * - Engine: two detuned saws and a sub, through a low-pass that opens with
 *   load; the pitch climbs through five made-up gears and drops on each shift.
 * - Boost: a rushing band of noise over the engine.
 * - Tyres: gravel rumble with speed, a squeal when sliding or braking hard,
 *   mud splashes in puddles.
 * - Air and landings: wind rises with speed and in the air; landing is a
 *   thud, a crunch and a spring creak, louder after a longer flight.
 * - Self-righting: a whoosh then a bump.
 * - Barrel roll: a whoosh that swings across, one per roll, and a rising
 *   thump for its kick upwards; a bright ping when it is well timed.
 * - Air-time score: a soft chime each time the jump reaches a new tier, two
 *   rising notes when the landing scores, a falling one after a wipe-out.
 * - Weather: rain on the ground, thunder after each strike, cold wind in snow,
 *   and a faint breeze over the fields the rest of the time.
 */
import { clamp01, type Bed, type Synth } from "./synth";

export interface SoundState {
  /** m/s along the heading (negative backwards). */
  speed: number;
  boosting: boolean;
  braking: boolean;
  airborne: boolean;
  /** Sideways slide, m/s. */
  lateral: number;
  /** Wheels on the ground, 0..4. */
  contacts: number;
  /** Vertical speed, m/s (negative falling). */
  vy: number;
  flips: number;
  /** Barrel rolls so far, and the well-timed ones. */
  rolls: number;
  perfects?: number;
  /** Climb kicks from rolling (one each half turn). */
  kicks?: number;
  /** The air-time tier reached in this jump (-1 none), jumps scored so far, and whether the last one ended in a wipe-out. */
  tier?: number;
  scored?: number;
  wiped?: boolean;
  muddy: boolean;
  /** 0..1 */
  rain: number;
  /** Lightning strikes so far. */
  strikes: number;
  /** clear, cloudy, rain, storm, snow. */
  weather: string;
  /** 0..1 how much snow lies on the ground (the season). */
  snow: number;
}

/** Top speed of each made-up gear, m/s. */
const GEARS = [6, 12, 19, 27, 36, 60];

export class JeepSound {
  private engine: {
    saw1: OscillatorNode;
    saw2: OscillatorNode;
    sub: OscillatorNode;
    filter: BiquadFilterNode;
    gain: GainNode;
  } | null = null;
  private beds: {
    boost: Bed;
    wind: Bed;
    gravel: Bed;
    skid: Bed;
    rain: Bed;
    rainLow: Bed;
    snow: Bed;
    breeze: Bed;
  } | null = null;
  private gear = 0;
  private lastSpeed = 0;
  private wasAirborne = false;
  private fallSpeed = 0;
  private airTime = 0;
  private flips = -1;
  private rolls = -1;
  private perfects = -1;
  private kicks = -1;
  private tier = -1;
  private scored = -1;
  private strikes = -1;
  private splashIn = 0;
  private clock = 0;

  constructor(private readonly synth: Synth) {}

  /** Plays the current gear and the levels for this state. dt in seconds. */
  update(s: SoundState, dt: number): void {
    const synth = this.synth;
    if (!synth.ready) return;
    this.start();
    const ctx = synth.ctx!;
    const e = this.engine!;
    const b = this.beds!;
    const t = ctx.currentTime;
    this.clock += dt;
    const v = Math.abs(s.speed);
    const grip = s.contacts / 4;

    // --- Engine -------------------------------------------------------------
    const accel = dt > 0 ? (v - this.lastSpeed) / dt : 0;
    this.lastSpeed = v;
    let g = 0;
    while (g < GEARS.length - 1 && v > GEARS[g]!) g++;
    if (g > this.gear && !s.airborne) this.shift();
    this.gear = g;
    const lo = g === 0 ? 0 : GEARS[g - 1]!;
    const frac = clamp01((v - lo) / (GEARS[g]! - lo));
    // In the air the wheels spin free: the revs rise.
    const rev = s.airborne ? Math.min(1, frac + 0.35) : frac;
    const load = clamp01(accel / 6) * (s.airborne ? 0.3 : 1) + (s.boosting ? 0.6 : 0);
    const f = 34 + rev * 52 + g * 4 + (s.boosting ? 10 : 0);
    e.saw1.frequency.setTargetAtTime(f, t, 0.06);
    e.saw2.frequency.setTargetAtTime(f * 1.013, t, 0.06);
    e.sub.frequency.setTargetAtTime(f * 0.5, t, 0.06);
    e.filter.frequency.setTargetAtTime(260 + rev * 500 + load * 900, t, 0.08);
    e.gain.gain.setTargetAtTime(0.11 + load * 0.08 + rev * 0.04, t, 0.08);
    b.boost.set(s.boosting ? 0.16 : 0, s.boosting ? 1500 + v * 20 : 900, 0.15);

    // --- Tyres and air --------------------------------------------------------
    b.wind.set(Math.min(0.32, (v / 32) ** 2 * 0.22 + (s.airborne ? 0.08 : 0)), 350 + v * 28, 0.2);
    b.gravel.set(grip * Math.min(0.16, v / 22 * 0.13), 380 + v * 12, 0.1);
    const slide = clamp01((Math.abs(s.lateral) - 1.8) / 5);
    const hardBrake = s.braking && v > 4 ? 0.7 : 0;
    b.skid.set(grip * Math.max(slide, hardBrake) * 0.2, 900 + v * 15, 0.05);
    b.skid.pan.pan.setTargetAtTime(Math.max(-0.6, Math.min(0.6, -s.lateral / 8)), t, 0.1);

    if (s.muddy && v > 2.5 && !s.airborne) {
      this.splashIn -= dt;
      if (this.splashIn <= 0) {
        this.splashIn = 0.25 + Math.random() * 0.25 + 4 / (v + 4);
        synth.burst({
          colour: "brown",
          freq: 900,
          freqEnd: 220,
          level: 0.18 + Math.min(0.2, v / 80),
          decay: 0.22 + Math.random() * 0.1,
          pan: Math.random() * 0.8 - 0.4,
        });
      }
    }

    // --- Landings -------------------------------------------------------------
    if (s.airborne) {
      this.airTime += dt;
      this.fallSpeed = Math.max(this.fallSpeed, -s.vy);
    } else if (this.wasAirborne) {
      if (this.airTime > 0.15) this.land(clamp01(Math.max(this.airTime / 1.2, this.fallSpeed / 9)));
      this.airTime = 0;
      this.fallSpeed = 0;
    }
    this.wasAirborne = s.airborne;

    // --- Flipping back over -----------------------------------------------------
    if (this.flips >= 0 && s.flips > this.flips) {
      synth.burst({ colour: "pink", type: "bandpass", freq: 500, freqEnd: 1800, q: 1.2, level: 0.22, attack: 0.12, decay: 0.5 });
      synth.tone({ freq: 95, freqEnd: 45, level: 0.3, decay: 0.3, delay: 0.7 });
    }
    this.flips = s.flips;
    // Barrel roll: a whoosh that swings from one ear to the other as it turns.
    if (this.rolls >= 0 && s.rolls > this.rolls) {
      synth.burst({ colour: "pink", type: "bandpass", freq: 700, freqEnd: 2600, q: 1.6, level: 0.2, attack: 0.08, decay: 0.28, pan: -0.7 });
      synth.burst({ colour: "white", type: "bandpass", freq: 2400, freqEnd: 600, q: 1.4, level: 0.16, attack: 0.06, decay: 0.3, delay: 0.2, pan: 0.7 });
    }
    const kicks = s.kicks ?? s.rolls;
    if (this.kicks >= 0 && kicks > this.kicks) {
      // The kick: a low thump that rises, with air rushing up behind it.
      synth.tone({ freq: 70, freqEnd: 150, level: 0.22, attack: 0.01, decay: 0.22 });
      synth.burst({ colour: "pink", type: "bandpass", freq: 300, freqEnd: 1400, q: 0.9, level: 0.16, attack: 0.02, decay: 0.35 });
    }
    this.rolls = s.rolls;
    this.kicks = kicks;
    const perfects = s.perfects ?? 0;
    if (this.perfects >= 0 && perfects > this.perfects) {
      synth.tone({ type: "triangle", freq: 1320, level: 0.07, decay: 0.12 });
      synth.tone({ type: "triangle", freq: 1980, level: 0.06, decay: 0.18, delay: 0.06 });
    }
    this.perfects = perfects;

    // --- Air-time score -----------------------------------------------------------
    const tier = s.tier ?? -1;
    if (tier > this.tier && tier >= 1) {
      const f = [660, 784, 988, 1175][Math.min(3, tier)]!;
      synth.tone({ type: "triangle", freq: f, level: 0.06, decay: 0.3 });
      synth.tone({ type: "sine", freq: f * 2, level: 0.025, decay: 0.22, delay: 0.03 });
    }
    this.tier = tier;
    const scored = s.scored ?? 0;
    if (this.scored >= 0 && scored > this.scored) {
      if (s.wiped) {
        synth.tone({ freq: 260, freqEnd: 120, level: 0.07, decay: 0.4, delay: 0.1 });
      } else {
        synth.tone({ type: "triangle", freq: 880, level: 0.06, decay: 0.14, delay: 0.05 });
        synth.tone({ type: "triangle", freq: 1320, level: 0.06, decay: 0.24, delay: 0.15 });
      }
    }
    this.scored = scored;

    // --- Weather ----------------------------------------------------------------
    b.rain.set(s.rain * 0.2, 2600, 0.4);
    b.rainLow.set(s.rain * 0.12, 500, 0.4);
    const cold = s.weather === "snow" ? 1 : s.snow * 0.4;
    // Cold wind comes in gusts.
    const gust = 0.6 + 0.4 * Math.sin(this.clock * 0.7) * Math.sin(this.clock * 0.23 + 1);
    b.snow.set(cold * 0.14 * gust, 260 + gust * 180, 0.5);
    b.breeze.set(0.035 * (1 - s.rain) * (1 - cold), 320, 1);
    if (this.strikes >= 0 && s.strikes > this.strikes) this.thunder();
    this.strikes = s.strikes;
  }

  /** Stops every sound this made (the synth stays). */
  stop(): void {
    if (this.engine) {
      for (const o of [this.engine.saw1, this.engine.saw2, this.engine.sub]) o.stop();
      this.engine.gain.disconnect();
      this.engine = null;
    }
    if (this.beds) {
      for (const bed of Object.values(this.beds)) bed.stop();
      this.beds = null;
    }
  }

  private start(): void {
    if (this.engine) return;
    const synth = this.synth;
    const ctx = synth.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 300;
    filter.Q.value = 2.5;
    // A little drive gives the saws a rougher, diesel edge.
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * 2 - 1;
      curve[i] = Math.tanh(x * 2.2);
    }
    shaper.curve = curve;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const osc = (type: OscillatorType, level: number) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = 40;
      const g = ctx.createGain();
      g.gain.value = level;
      o.connect(g).connect(shaper);
      o.start();
      return o;
    };
    const saw1 = osc("sawtooth", 0.35);
    const saw2 = osc("sawtooth", 0.3);
    const sub = osc("triangle", 0.6);
    shaper.connect(filter).connect(gain).connect(synth.master!);
    this.engine = { saw1, saw2, sub, filter, gain };
    const bed = synth.bed.bind(synth);
    this.beds = {
      boost: bed("pink", "bandpass", 1500, 1.4)!,
      wind: bed("pink", "bandpass", 500, 0.6)!,
      gravel: bed("brown", "lowpass", 500, 0.9)!,
      skid: bed("white", "bandpass", 1100, 2.2)!,
      rain: bed("white", "bandpass", 2600, 0.5)!,
      rainLow: bed("pink", "lowpass", 500, 0.5)!,
      snow: bed("pink", "lowpass", 300, 0.8)!,
      breeze: bed("pink", "bandpass", 320, 0.5)!,
    };
  }

  private shift(): void {
    const e = this.engine;
    const ctx = this.synth.ctx;
    if (!e || !ctx) return;
    // The revs dip for a moment as the clutch goes in.
    const t = ctx.currentTime;
    e.gain.gain.cancelScheduledValues(t);
    e.gain.gain.setTargetAtTime(0.05, t, 0.02);
    this.synth.tone({ type: "triangle", freq: 140, freqEnd: 90, level: 0.05, decay: 0.06 });
  }

  private land(strength: number): void {
    const s = this.synth;
    s.tone({ freq: 120, freqEnd: 40, level: 0.25 + strength * 0.45, decay: 0.25 + strength * 0.25 });
    s.burst({ colour: "brown", freq: 700, freqEnd: 150, level: 0.15 + strength * 0.3, decay: 0.2 + strength * 0.2 });
    // The springs creak as they come back up.
    s.tone({ type: "triangle", freq: 640, freqEnd: 520, level: 0.03 + strength * 0.04, decay: 0.16, delay: 0.09 });
    s.tone({ type: "triangle", freq: 560, freqEnd: 600, level: 0.02 + strength * 0.03, decay: 0.12, delay: 0.24 });
  }

  private thunder(): void {
    const s = this.synth;
    const near = Math.random();
    const delay = 0.2 + (1 - near) * 1.6;
    const pan = Math.random() * 1.4 - 0.7;
    if (near > 0.5)
      s.burst({ colour: "white", type: "highpass", freq: 1400, level: 0.12 * near, decay: 0.18, delay, pan });
    s.burst({ colour: "brown", freq: 220, freqEnd: 55, level: 0.35 + near * 0.35, attack: 0.05, decay: 2.2 + Math.random(), delay: delay + 0.05, pan });
    s.burst({ colour: "brown", freq: 120, level: 0.25, attack: 0.3, decay: 1.6, delay: delay + 0.6, pan: -pan * 0.5 });
  }
}
