/**
 * The governor: the scheduler tuning itself.
 *
 * Every half second it reads how the last frames went (how much work was
 * asked for against the budget, how often a frame ran over, how long the
 * longest-waiting job has waited) and picks the policy that suits that load:
 *
 *   light   everything fits           FCFS (cheapest to decide)
 *   medium  most of it fits           Round Robin (jobs take turns)
 *   heavy   more work than budget     SJF (fits the most jobs per frame),
 *                                     unless Priority + aging already runs
 *   a job starves, or did lately      Priority + aging (lifts the one waiting)
 *
 * SJF is on trial: if the slowest frames get worse after the switch to it,
 * the governor goes back to Priority + aging and does not try SJF again for
 * a while. On an iPhone at heavy load SJF made the slowest frames 100 ms
 * against 38 ms for Priority + aging: shortest-first keeps putting the big
 * jobs off until they starve and land all at once.
 *
 * Bands overlap (hysteresis) and a switch is held for a while, so the policy
 * does not flap when the load sits on a boundary. Its second knob is the
 * render resolution (ResolutionGovernor below): when even the right policy
 * cannot fit the work, it draws fewer pixels, and gives them back when there
 * is room again.
 */
import type { FrameRecord, PCB } from "./types";

export type GovPolicy = "FCFS" | "Round Robin" | "SJF" | "Priority + aging";
export type Load = "light" | "medium" | "heavy";

export const GOV_POLICIES: readonly GovPolicy[] = [
  "FCFS",
  "Round Robin",
  "SJF",
  "Priority + aging",
];

export interface GovernorSignals {
  /** Work asked for per frame (everything that wanted to run), as a share of the budget. */
  demand: number;
  /** Share of measured frames that went over budget. */
  missRate: number;
  /** Longest current wait of a ready, optional job, in frames. */
  maxWaitFrames: number;
  /** The job that has waited that long, if any. */
  waiting: string | null;
  /** Frames the signals were read from. */
  frames: number;
  /** Of those, frames that had the scheduler's decisions to read work demand from. */
  decided: number;
  /** Turns over the last 2 s: the optional job that got the fewest and the one that got the most. */
  turns?: TurnSpread | null;
}

/** How evenly the optional jobs that wanted to run got their turns. */
export interface TurnSpread {
  least: string;
  leastTurns: number;
  most: string;
  mostTurns: number;
}

/**
 * Turns each optional job got in these frames, counting only jobs that asked
 * to run at least once (a job with nothing to do is not short-changed).
 */
export function turnSpread(frames: readonly FrameRecord[]): TurnSpread | null {
  const turns = new Map<string, number>();
  for (const f of frames) {
    if (f.deferred || !f.decisions) continue;
    for (const d of f.decisions) {
      if (d.mandatory || !ASKED.has(d.outcome)) continue;
      turns.set(d.name, (turns.get(d.name) ?? 0) + (d.outcome === "ran" ? 1 : 0));
    }
  }
  if (turns.size < 2) return null;
  let least = "";
  let most = "";
  let lo = Infinity;
  let hi = -1;
  for (const [name, n] of turns) {
    if (n < lo) (lo = n), (least = name);
    if (n > hi) (hi = n), (most = name);
  }
  return { least, leastTurns: lo, most, mostTurns: hi };
}

/** Lopsided: the least-run job got under a third of the most-run job's turns. */
export function lopsided(t: TurnSpread | null | undefined): boolean {
  return !!t && t.mostTurns >= 6 && t.leastTurns * 3 < t.mostTurns;
}

export interface GovernorSwitch {
  timeMs: number;
  from: GovPolicy;
  to: GovPolicy;
  reason: string;
}

export interface GovernorStep {
  policy: GovPolicy;
  load: Load;
  reason: string;
  changed: boolean;
  signals: GovernorSignals;
}

/** How the frames on screen are doing, from the page's frame meter. */
export interface Pacing {
  /** Slowest 5% of the gaps between new pictures, ms. */
  p95Ms: number;
  /** The frame time being aimed for, ms. */
  targetMs: number;
  /** Share of display frames that were missed (0 to 1). */
  missShare: number;
}

/** Frames count as on time when the slowest 5% stay within this many targets and almost none are missed. */
const ON_TIME_P95 = 1.25;
const ON_TIME_MISS = 0.02;

/** True when the screen is getting its frames on time: no reason to change anything. */
export function onTime(p: Pacing): boolean {
  return p.p95Ms <= p.targetMs * ON_TIME_P95 && p.missShare < ON_TIME_MISS;
}

export interface GovernorOptions {
  /** A ready job waiting this many frames counts as starving. */
  starveFrames?: number;
  /** Least time between two switches (ms). */
  holdMs?: number;
  /** Least time before a switch to aging when a job starves (ms). */
  urgentHoldMs?: number;
  /** How long a starved job keeps aging on under heavy load (ms). */
  memoryMs?: number;
}

/** Work-demand bands. Entering a band needs a clearer signal than staying in it. */
const HEAVY_IN = 1.0;
const HEAVY_OUT = 0.85;
const LIGHT_IN = 0.6;
const LIGHT_OUT = 0.75;
const MISS_HEAVY = 0.1;
const MISS_LIGHT = 0.02;

/** SJF counts as worse when the slowest frames grow by this share and this many ms. */
const SJF_WORSE_SHARE = 1.15;
const SJF_WORSE_MS = 2;
/** How long SJF stays off after it made things worse (ms). */
const SJF_OFF_MS = 30000;

/** Turns are counted over this window (ms). */
const TURN_WINDOW_MS = 2000;

const ASKED = new Set(["ran", "too-big", "behind-miss", "not-picked"]);

/** Reads the signals from the frames since the last look and the jobs as they stand. */
export function readSignals(
  frames: readonly FrameRecord[],
  jobs: readonly PCB[],
): GovernorSignals {
  let demand = 0;
  let counted = 0;
  let measured = 0;
  let over = 0;
  for (const f of frames) {
    if (f.deferred) continue;
    if (f.decisions?.length) {
      let asked = 0;
      for (const d of f.decisions)
        if (ASKED.has(d.outcome)) asked += d.costEstMs;
      demand += asked / Math.max(0.001, f.budgetMs);
      counted++;
    }
    if (f.actualMs !== null) {
      measured++;
      if (f.actualMs > f.budgetMs * 1.05) over++;
    }
  }
  let maxWaitFrames = 0;
  let waiting: string | null = null;
  for (const j of jobs) {
    if (j.mandatory || j.state !== "READY") continue;
    if (j.waitFrames > maxWaitFrames) {
      maxWaitFrames = j.waitFrames;
      waiting = j.name;
    }
  }
  return {
    demand: counted ? demand / counted : 0,
    missRate: measured ? over / measured : 0,
    maxWaitFrames,
    waiting,
    frames: frames.length,
    decided: counted,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export class Governor {
  policy: GovPolicy;
  load: Load = "medium";
  reason = "Starting out";
  readonly switches: GovernorSwitch[] = [];
  private lastSwitchMs = Number.NEGATIVE_INFINITY;
  private lastStarveMs = Number.NEGATIVE_INFINITY;
  private readonly starveFrames: number;
  private readonly holdMs: number;
  private readonly urgentHoldMs: number;
  private readonly memoryMs: number;
  /** Smoothed demand and miss rate, so one odd half second does not flip the policy. */
  private demandAvg: number | null = null;
  private missAvg: number | null = null;
  /** The slowest frames just before the switch to SJF, to judge it by. */
  private sjfTrial: { atMs: number; p95Ms: number } | null = null;
  /** SJF made the slowest frames worse: keep it off until then. */
  private sjfOffUntil = Number.NEGATIVE_INFINITY;
  /** Frames of the last 2 s, for counting turns. */
  private recent: { t: number; f: FrameRecord }[] = [];

  constructor(
    start: GovPolicy = "Priority + aging",
    opts: GovernorOptions = {},
  ) {
    this.policy = start;
    this.starveFrames = opts.starveFrames ?? 45;
    this.holdMs = opts.holdMs ?? 2000;
    this.urgentHoldMs = opts.urgentHoldMs ?? 750;
    this.memoryMs = opts.memoryMs ?? 8000;
  }

  /** The load band for these signals, staying in the current band until the signal is clear. */
  private classify(s: GovernorSignals): Load {
    const heavy = s.demand >= HEAVY_IN || s.missRate >= MISS_HEAVY;
    const stillHeavy = s.demand >= HEAVY_OUT || s.missRate >= MISS_HEAVY / 2;
    const light = s.demand <= LIGHT_IN && s.missRate <= MISS_LIGHT;
    const stillLight = s.demand <= LIGHT_OUT && s.missRate <= MISS_LIGHT * 2;
    if (this.load === "heavy")
      return stillHeavy ? "heavy" : light ? "light" : "medium";
    if (this.load === "light")
      return stillLight ? "light" : heavy ? "heavy" : "medium";
    return heavy ? "heavy" : light ? "light" : "medium";
  }

  observe(
    nowMs: number,
    frames: readonly FrameRecord[],
    jobs: readonly PCB[],
    pacing?: Pacing,
  ): GovernorStep {
    // The policy it started with counts as just picked: hold it too.
    if (this.lastSwitchMs === Number.NEGATIVE_INFINITY)
      this.lastSwitchMs = nowMs;
    const raw = readSignals(frames, jobs);
    for (const f of frames) this.recent.push({ t: nowMs, f });
    while (this.recent.length && this.recent[0]!.t <= nowMs - TURN_WINDOW_MS)
      this.recent.shift();
    raw.turns = turnSpread(this.recent.map((r) => r.f));
    // No frame with decisions (all deferred, or none drawn): nothing new to judge by, so hold.
    if (raw.decided === 0)
      return {
        policy: this.policy,
        load: this.load,
        reason: this.reason,
        changed: false,
        signals: {
          ...raw,
          demand: this.demandAvg ?? 0,
          missRate: this.missAvg ?? 0,
        },
      };
    this.demandAvg =
      this.demandAvg === null
        ? raw.demand
        : this.demandAvg * 0.5 + raw.demand * 0.5;
    this.missAvg =
      this.missAvg === null
        ? raw.missRate
        : this.missAvg * 0.5 + raw.missRate * 0.5;
    const s: GovernorSignals = {
      ...raw,
      demand: this.demandAvg,
      missRate: this.missAvg,
    };
    this.load = this.classify(s);
    const starving = s.maxWaitFrames >= this.starveFrames;
    if (starving) this.lastStarveMs = nowMs;
    const starvedLately = nowMs - this.lastStarveMs < this.memoryMs;

    let want: GovPolicy;
    let why: string;
    // SJF on trial for as long as it runs: once it has had the hold to
    // settle, compare the slowest frames with how they were just before the
    // switch.
    let sjfWorse: string | null = null;
    if (
      this.policy === "SJF" &&
      this.sjfTrial &&
      pacing &&
      nowMs - this.sjfTrial.atMs >= this.holdMs
    ) {
      const before = this.sjfTrial.p95Ms;
      if (
        pacing.p95Ms > before * SJF_WORSE_SHARE &&
        pacing.p95Ms > before + SJF_WORSE_MS
      ) {
        this.sjfOffUntil = nowMs + SJF_OFF_MS;
        sjfWorse = `SJF made the slowest frames worse (${Math.round(pacing.p95Ms)} ms against ${Math.round(before)} ms before it), so back to Priority + aging`;
        this.sjfTrial = null;
      }
    }
    const sjfOff = nowMs < this.sjfOffUntil;
    const uneven = !starving && this.load === "medium" && lopsided(s.turns);
    if (uneven) {
      // Frames may be on time, but one job is getting far fewer turns than
      // another: take turns before it turns into starvation.
      const t = s.turns!;
      want = "Round Robin";
      why = `${t.least} got ${t.leastTurns} turns in 2 s against ${t.mostTurns} for ${t.most}, so jobs take turns`;
    } else if (!starving && pacing && onTime(pacing)) {
      // Frames are on time and nobody starves: a switch could only make things worse.
      want = this.policy;
      why = `Frames on time (slowest ${Math.round(pacing.p95Ms)} ms against ${Math.round(pacing.targetMs)}), so ${this.policy} stays`;
    } else if (starving) {
      want = "Priority + aging";
      why = `${s.waiting} waited ${s.maxWaitFrames} frames, so aging lifts it`;
    } else if (sjfWorse) {
      want = "Priority + aging";
      why = sjfWorse;
    } else if (this.load === "heavy" && starvedLately) {
      want = "Priority + aging";
      why = `Heavy load (${pct(s.demand)} of the budget) and a job starved lately, so aging stays on`;
    } else if (this.load === "heavy" && this.policy === "Priority + aging") {
      want = "Priority + aging";
      why = `Heavy load (${pct(s.demand)} of the budget); Priority + aging keeps every job moving, so it stays`;
    } else if (this.load === "heavy" && sjfOff) {
      want = "Priority + aging";
      why = `Heavy load (${pct(s.demand)} of the budget); SJF made the slowest frames worse here lately, so Priority + aging`;
    } else if (this.load === "heavy") {
      want = "SJF";
      why = `Heavy load (${pct(s.demand)} of the budget), so shortest jobs first fit the most work`;
    } else if (this.load === "medium") {
      want = "Round Robin";
      why = `Medium load (${pct(s.demand)} of the budget), so jobs take turns`;
    } else {
      want = "FCFS";
      why = `Light load (${pct(s.demand)} of the budget): everything fits, so the cheapest policy`;
    }

    const hold =
      want === "Priority + aging" && (starving || sjfWorse)
        ? this.urgentHoldMs
        : this.holdMs;
    let changed = false;
    if (want !== this.policy && nowMs - this.lastSwitchMs >= hold) {
      this.switches.push({
        timeMs: nowMs,
        from: this.policy,
        to: want,
        reason: why,
      });
      if (this.switches.length > 50) this.switches.shift();
      this.policy = want;
      this.lastSwitchMs = nowMs;
      changed = true;
      this.sjfTrial =
        want === "SJF" && pacing ? { atMs: nowMs, p95Ms: pacing.p95Ms } : null;
    }
    this.reason =
      want === this.policy ? why : `${why} (switching once the hold ends)`;
    return {
      policy: this.policy,
      load: this.load,
      reason: this.reason,
      changed,
      signals: s,
    };
  }
}

export interface ResolutionInput {
  demand: number;
  missRate: number;
  /** Slowest frames (95th percentile interval), ms. */
  frameP95Ms: number;
  /** The frame time being aimed for (16.7 at 60 fps, 33.3 in power save). */
  targetMs: number;
  /** The scene thread's own time per frame, ms. */
  cpuMs: number;
  /** Share of display frames missed (0 to 1). When given, only frames that
   * really reach the screen late count as strain, not the scheduler's estimates. */
  missShare?: number;
}

export interface ResolutionStep {
  scale: number;
  changed: boolean;
  reason: string;
}

/** Render scale steps, full to half. */
export const SCALE_STEPS: readonly number[] = [1, 0.875, 0.75, 0.625, 0.5];

/**
 * Lowers the render resolution one step when the GPU cannot keep up even with
 * the scheduler cutting work, and raises it again after a calm spell. It
 * stays put when the CPU is the bottleneck, and backs off when fewer pixels
 * did not lower the work (the load was not in the pixels).
 */
export class ResolutionGovernor {
  private i = 0;
  private lastChangeMs = Number.NEGATIVE_INFINITY;
  private calmSinceMs: number | null = null;
  private demandAtDrop: number | null = null;
  private p95AtDrop = 0;
  private lockedUntilMs = Number.NEGATIVE_INFINITY;
  reason = "Full resolution";

  get scale(): number {
    return SCALE_STEPS[this.i]!;
  }

  reset(): void {
    this.i = 0;
    this.lastChangeMs = Number.NEGATIVE_INFINITY;
    this.calmSinceMs = null;
    this.demandAtDrop = null;
    this.lockedUntilMs = Number.NEGATIVE_INFINITY;
    this.reason = "Full resolution";
  }

  private set(nowMs: number, i: number, reason: string): ResolutionStep {
    this.i = i;
    this.lastChangeMs = nowMs;
    this.calmSinceMs = null;
    this.reason = reason;
    return { scale: this.scale, changed: true, reason };
  }

  observe(nowMs: number, s: ResolutionInput): ResolutionStep {
    const same = (reason: string): ResolutionStep => {
      this.reason = reason;
      return { scale: this.scale, changed: false, reason };
    };
    // With the display's own misses to go by, fewer pixels only when frames
    // really reach the screen late AND the scheduler is out of budget: the
    // scheduler leaving work out is its job, not a reason to blur the picture.
    const late =
      s.missShare !== undefined
        ? s.missShare > 0.05 || s.frameP95Ms > s.targetMs * 1.5
        : true;
    const strained =
      late &&
      (s.demand > 1.15 ||
        s.missRate > 0.1 ||
        s.frameP95Ms > s.targetMs * 1.5);
    const calm =
      s.demand < 0.7 &&
      s.missRate < 0.02 &&
      s.frameP95Ms < s.targetMs * 1.2 &&
      (s.missShare === undefined || s.missShare < 0.01);
    const cpuBound = s.cpuMs > s.targetMs * 0.6;

    // Did the last drop help? If the work did not fall, the load is not in the pixels.
    if (this.demandAtDrop !== null && nowMs - this.lastChangeMs >= 1500) {
      const helped =
        s.demand < this.demandAtDrop * 0.95 ||
        s.frameP95Ms < this.p95AtDrop * 0.9;
      const before = this.demandAtDrop;
      this.demandAtDrop = null;
      if (!helped && this.i > 0) {
        this.lockedUntilMs = nowMs + 10000;
        return this.set(
          nowMs,
          this.i - 1,
          `Fewer pixels did not cut the work or the slow frames (${Math.round(before * 100)}% of the budget before), so back up`,
        );
      }
    }

    if (strained) {
      this.calmSinceMs = null;
      if (cpuBound)
        return same(
          "The CPU is the bottleneck, so fewer pixels would not help",
        );
      if (nowMs < this.lockedUntilMs)
        return same("Holding: fewer pixels did not help just now");
      if (this.i >= SCALE_STEPS.length - 1)
        return same("At the lowest resolution");
      if (nowMs - this.lastChangeMs < 1000) return same(this.reason);
      this.demandAtDrop = s.demand;
      this.p95AtDrop = s.frameP95Ms;
      return this.set(
        nowMs,
        this.i + 1,
        s.demand > 1.15
          ? `The GPU can't keep up (${Math.round(s.demand * 100)}% of the budget), so fewer pixels`
          : `Frames run slow (slowest ${Math.round(s.frameP95Ms)} ms against ${Math.round(s.targetMs)}), so fewer pixels`,
      );
    }
    if (calm && this.i > 0) {
      this.calmSinceMs ??= nowMs;
      if (
        nowMs - this.calmSinceMs >= 3000 &&
        nowMs - this.lastChangeMs >= 3000
      ) {
        return this.set(nowMs, this.i - 1, "Room to spare, so more pixels");
      }
      return same("Room to spare; waiting a moment before adding pixels");
    }
    this.calmSinceMs = null;
    return same(this.i === 0 ? "Full resolution" : "Holding this resolution");
  }
}
