/**
 * The seasons, on a clock of their own: spring, summer, autumn and winter in
 * SEASON_LENGTH seconds, so a viewer sees all four inside ten minutes.
 *
 * The clock gives two numbers the scene reads every frame: how far the leaves
 * have turned (autumn, 0..1) and how much snow the ground should hold (0..1),
 * which is the larger of the winter and what a snowfall has piled up. Snow
 * from the weather builds while it snows and melts slowly after.
 *
 * The snow itself is laid on the ground by the "seasons" job, a few chunks a
 * frame (see SnowCover in index.ts), so the cover spreads out over many frames.
 *
 * No Three.js here: plain numbers, tested in Node.
 */

export const SEASON_NAMES = [
  "auto",
  "spring",
  "summer",
  "autumn",
  "winter",
] as const;
export type SeasonName = (typeof SEASON_NAMES)[number];

/** One year, in seconds. */
export const SEASON_LENGTH = 480;

/** Where each season sits in the year (0..1), at its middle. */
const MIDDLE: Readonly<Record<Exclude<SeasonName, "auto">, number>> = {
  spring: 0.125,
  summer: 0.375,
  autumn: 0.625,
  winter: 0.875,
};

export interface SeasonState {
  /** 0..1 through the year. */
  progress: number;
  /** spring, summer, autumn or winter. */
  name: Exclude<SeasonName, "auto">;
  /** How far the leaves have turned: 0 green, 1 full autumn colour. */
  autumn: number;
  /** Fresh spring green on the leaves, 0..1. */
  spring: number;
  /** How much snow the ground should hold, 0..1. */
  snow: number;
}

function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

/** A bump that is 1 across the middle of a season and eases out over its edges. */
function around(p: number, middle: number, half = 0.125, edge = 0.06): number {
  let d = Math.abs(p - middle);
  d = Math.min(d, 1 - d);
  return smooth((half + edge - d) / (2 * edge));
}

export function seasonName(p: number): Exclude<SeasonName, "auto"> {
  const q = ((p % 1) + 1) % 1;
  return q < 0.25
    ? "spring"
    : q < 0.5
      ? "summer"
      : q < 0.75
        ? "autumn"
        : "winter";
}

export class SeasonClock {
  /** Seconds into the year. Keeps its place while a season is picked by hand. */
  time: number;
  mode: SeasonName = "auto";
  /** Snow piled up by the weather, 0..1. */
  fallen = 0;
  readonly state: SeasonState = {
    progress: 0,
    name: "spring",
    autumn: 0,
    spring: 1,
    snow: 0,
  };
  /** The picked season eases in over a few seconds. */
  private shown = 0;

  constructor(start = MIDDLE.summer * SEASON_LENGTH) {
    this.time = start;
    this.shown = this.time / SEASON_LENGTH;
    this.advance(0, 0);
  }

  set(mode: SeasonName): void {
    this.mode = mode;
  }

  /**
   * Moves the year on by dt seconds. `snowing` is how hard it snows now (the
   * weather's snow amount, 0..1); `melting` how fast warm weather or rain takes it away.
   */
  advance(dt: number, snowing: number, melting = 0): SeasonState {
    const step = Math.max(0, dt);
    if (this.mode === "auto") this.time = (this.time + step) % SEASON_LENGTH;
    const goal =
      this.mode === "auto" ? this.time / SEASON_LENGTH : MIDDLE[this.mode];
    // The shown point in the year follows the goal the short way round.
    let d = goal - this.shown;
    if (d > 0.5) d -= 1;
    if (d < -0.5) d += 1;
    const k =
      this.mode === "auto" && Math.abs(d) < 0.01 ? 1 : Math.min(1, step / 2.5);
    this.shown =
      (((this.shown + d * (step === 0 && this.mode === "auto" ? 1 : k)) % 1) +
        1) %
      1;
    // Snowfall piles up in about 40 s of heavy snow; it melts in a minute and a half, faster in rain.
    if (snowing > 0.3)
      this.fallen = Math.min(1, this.fallen + (step / 40) * snowing);
    else
      this.fallen = Math.max(
        0,
        this.fallen - (step / 90) * (1 + 3 * Math.max(0, melting)),
      );
    const p = this.shown;
    const s = this.state;
    s.progress = p;
    s.name = seasonName(p);
    s.autumn = around(p, MIDDLE.autumn);
    s.spring = around(p, MIDDLE.spring);
    s.snow = Math.max(around(p, MIDDLE.winter, 0.1, 0.05), this.fallen);
    return s;
  }
}
