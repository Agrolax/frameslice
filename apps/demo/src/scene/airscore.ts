/**
 * Ours: points for air time. Every jump that lasts long enough scores; the
 * longer the jeep stays up, the higher the tier and its multiplier. Each
 * barrel roll adds points, a well-timed one more, and a clean landing adds a
 * quarter on top. Landing on the roof (or the self-righting hop) scores
 * nothing. Off while a bench runs and while the autopilot drives.
 */

export interface Tier {
  readonly name: string;
  /** Seconds in the air to reach it. */
  readonly at: number;
  readonly mult: number;
}

export const TIERS: readonly Tier[] = [
  { name: "Hop", at: 0.6, mult: 1 },
  { name: "Big air", at: 1.5, mult: 1.5 },
  { name: "Sky high", at: 3, mult: 2 },
  { name: "Orbit", at: 5, mult: 3 },
];

/** Points per second in the air, per roll, extra per well-timed roll, and the clean-landing bonus. */
export const PER_SECOND = 100;
export const PER_ROLL = 150;
export const PER_PERFECT = 100;
export const CLEAN_BONUS = 1.25;
/** How long after touching down the landing is judged (s), and how long the result shows. */
const SETTLE = 0.5;
const SHOW = 2.4;

export interface AirSample {
  airborne: boolean;
  airTime: number;
  rolls: number;
  perfects: number;
  flips: number;
  upright: number;
  /** Metres above the ground. */
  height: number;
}

export interface AirResult {
  points: number;
  tier: number;
  time: number;
  rolls: number;
  perfects: number;
  height: number;
  clean: boolean;
  wiped: boolean;
}

export interface AirView {
  phase: "idle" | "air" | "landing" | "result";
  /** Seconds up so far, the tier reached (-1 none yet) and the points so far. */
  time: number;
  tier: number;
  points: number;
  rolls: number;
  perfects: number;
  /** Highest point of this jump (m). */
  height: number;
  /** The last scored jump, and how long ago it landed (s). */
  result: AirResult | null;
  resultAge: number;
  /** Best single jump and the total this session. */
  best: number;
  total: number;
  /** Counts up with each scored jump, for the sound. */
  scored: number;
}

export function tierAt(time: number): number {
  let t = -1;
  for (let i = 0; i < TIERS.length; i++) if (time >= TIERS[i]!.at) t = i;
  return t;
}

export function jumpPoints(time: number, rolls: number, perfects: number): number {
  const tier = tierAt(time);
  const mult = tier < 0 ? 1 : TIERS[tier]!.mult;
  return Math.round((time * PER_SECOND * mult + rolls * PER_ROLL + perfects * PER_PERFECT) / 10) * 10;
}

export class AirScore {
  readonly view: AirView = {
    phase: "idle",
    time: 0,
    tier: -1,
    points: 0,
    rolls: 0,
    perfects: 0,
    height: 0,
    result: null,
    resultAge: 0,
    best: 0,
    total: 0,
    scored: 0,
  };
  private startRolls = 0;
  private startPerfects = 0;
  private startFlips = 0;
  private landAge = 0;
  private landUpright = 1;

  constructor(best = 0) {
    this.view.best = best;
  }

  update(dt: number, s: AirSample, on: boolean): void {
    const v = this.view;
    v.resultAge += dt;
    if (!on) {
      if (v.phase !== "result") v.phase = "idle";
      return;
    }
    if (s.airborne && s.airTime > 0) {
      if (v.phase === "landing" && this.landAge < 0.15) {
        // A bounce: the same jump goes on.
        v.phase = "air";
      } else if (v.phase !== "air") {
        if (v.phase === "landing") this.finish(s);
        v.phase = "air";
        this.startRolls = s.rolls;
        this.startPerfects = s.perfects;
        this.startFlips = s.flips;
        v.time = 0;
        v.height = 0;
      }
      v.time += dt;
      v.height = Math.max(v.height, s.height);
      v.rolls = s.rolls - this.startRolls;
      v.perfects = s.perfects - this.startPerfects;
      v.tier = tierAt(v.time);
      v.points = jumpPoints(v.time, v.rolls, v.perfects);
      return;
    }
    if (v.phase === "air") {
      if (v.time < TIERS[0]!.at && v.rolls === 0) {
        v.phase = v.result && v.resultAge < SHOW ? "result" : "idle";
        return;
      }
      v.phase = "landing";
      this.landAge = 0;
      this.landUpright = s.upright;
      return;
    }
    if (v.phase === "landing") {
      this.landAge += dt;
      if (s.flips > this.startFlips || s.upright < 0.5 || this.landAge >= SETTLE) this.finish(s);
      return;
    }
    if (v.phase === "result" && v.resultAge > SHOW) v.phase = "idle";
  }

  private finish(s: AirSample): void {
    const v = this.view;
    const wiped = s.flips > this.startFlips || s.upright < 0.5 || this.landUpright < 0.5;
    const clean = !wiped && this.landUpright > 0.85 && s.upright > 0.85;
    const points = wiped ? 0 : Math.round((v.points * (clean ? CLEAN_BONUS : 1)) / 10) * 10;
    v.result = {
      points,
      tier: v.tier,
      time: v.time,
      rolls: v.rolls,
      perfects: v.perfects,
      height: v.height,
      clean,
      wiped,
    };
    v.total += points;
    v.best = Math.max(v.best, points);
    v.scored++;
    v.resultAge = 0;
    v.phase = "result";
  }
}
