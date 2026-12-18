/**
 * The Simulation tab's engine, on the thread that runs the scene.
 *
 * Twice a second it reads the scheduler's recent frames and, when Auto is on,
 * lets the governor pick the policy; when dynamic resolution is on, the
 * resolution governor sets how many pixels the scene draws. It also applies
 * the artificial load: real busy work on the CPU each frame, a real extra GPU
 * pass inside the draw job, and Power save (30 fps, 33 ms budget). None of the
 * numbers it reports are made up: they are measured from the frames that ran.
 */
import {
  Governor,
  ResolutionGovernor,
  type GovPolicy,
  type GovernorSignals,
  type Load,
  type Pacing,
} from "@frameslice/core";
import { defaultPolicies } from "@frameslice/dashboard";
import {
  BUDGET_MS,
  minimapWaitMs,
  jobCosts,
  runBench,
  readbackSnapshot,
  gpuWhy,
  type BenchOptions,
  type BenchRow,
  type SceneRun,
} from "./live";

/** Share of display frames missed, from missed frames a minute and the frame target. */
export function missShare(missesPerMin: number, targetMs: number): number {
  const perSecond = 1000 / Math.max(1, targetMs);
  return Math.max(0, missesPerMin) / 60 / perSecond;
}

export interface LabSettings {
  /** The governor picks the policy. */
  auto: boolean;
  /** The resolution governor may lower the pixel count. */
  dynRes: boolean;
  /** Busy work on the scene thread per frame (ms). */
  cpuMs: number;
  /** Extra full-screen noise passes inside the draw job. */
  gpuLoad: number;
  /** 30 fps with a 33 ms budget. */
  powerSave: boolean;
}

export const LAB_DEFAULTS: LabSettings = {
  auto: false,
  dynRes: false,
  cpuMs: 0,
  gpuLoad: 0,
  powerSave: false,
};

export interface LabSample {
  /** Seconds since the lab started. */
  t: number;
  /** Mean frame interval over the last half second (ms). */
  frameMs: number;
  p95Ms: number;
  policy: string;
  scale: number;
  demand: number;
}

export interface LabStats {
  fps: number;
  p95Ms: number;
  p99Ms: number;
  missesPerMin: number;
  /** Longest gap between two minimap updates in the last 10 s (ms). */
  minimapWaitMs: number;
  cpuMs: number;
  gpuMs: number | null;
}

export interface LabSwitch {
  kind: "policy" | "resolution";
  from: string;
  to: string;
  reason: string;
  /** Seconds since the lab started. */
  t: number;
}

export interface LabReport {
  settings: LabSettings;
  /** The policy running now, short name. */
  policy: string;
  load: Load;
  /** Why the governor wants what it wants (only meaningful with auto on). */
  reason: string;
  scale: number;
  scaleReason: string;
  signals: GovernorSignals | null;
  samples: LabSample[];
  /** Newest last, times in seconds since the lab started. */
  switches: LabSwitch[];
  stats: LabStats;
  /** Seconds since the lab started. */
  now: number;
  targetMs: number;
}

const TICK_MS = 500;
const SAMPLES = 60;
const POWER_SAVE_BUDGET = 1000 / 30;

/** Short policy name for display and the governor ("Priority + aging (k=0.2)" becomes "Priority + aging"). */
export function shortPolicy(name: string): string {
  return name.startsWith("Priority + aging") ? "Priority + aging" : name;
}

export interface Lab {
  set(p: Partial<LabSettings>): void;
  report(): LabReport;
  /** Clears the samples and switch log (bench rows start clean). */
  reset(): void;
  /** Turns every setting off (for the plain bench) and returns a function that puts them back. */
  suspend(): () => void;
  readonly settings: LabSettings;
  stop(): void;
}

export function createLab(run: SceneRun): Lab {
  const factories = defaultPolicies();
  const t0 = performance.now();
  let settings: LabSettings = { ...LAB_DEFAULTS };
  let gov = new Governor(startPolicy());
  const res = new ResolutionGovernor();
  let lastFrame = run.sched.getTrace().at(-1)?.frame ?? 0;
  let signals: GovernorSignals | null = null;
  let scaleReason = "Full resolution";
  let samples: LabSample[] = [];
  let log: LabSwitch[] = [];
  let budgetBefore = run.sched.frameBudgetMs;
  const sec = (ms: number) => (ms - t0) / 1000;

  function startPolicy(): GovPolicy {
    const n = shortPolicy(run.sched.policy.name);
    return (
      ["FCFS", "Round Robin", "SJF", "Priority + aging"] as GovPolicy[]
    ).includes(n as GovPolicy)
      ? (n as GovPolicy)
      : "Priority + aging";
  }

  const tick = () => {
    const now = performance.now();
    const trace = run.sched.getTrace();
    const fresh = trace.filter((r) => r.frame > lastFrame);
    if (fresh.length) lastFrame = fresh.at(-1)!.frame;
    if (run.mode !== "scheduled" || run.paused || fresh.length === 0) return;
    const st = run.stats();
    const pacing: Pacing = {
      p95Ms: st.p95Ms,
      targetMs: run.meter.targetMs,
      missShare: missShare(st.missesPerMin, run.meter.targetMs),
    };
    const step = gov.observe(now, fresh, run.sched.getJobs(), pacing);
    signals = step.signals;
    if (settings.auto && shortPolicy(run.sched.policy.name) !== step.policy) {
      const make = factories[step.policy];
      if (make) run.sched.policy = make();
    }
    if (settings.auto && step.changed) {
      const s = gov.switches.at(-1)!;
      log.push({
        from: s.from,
        to: s.to,
        reason: s.reason,
        t: sec(s.timeMs),
        kind: "policy",
      });
    }
    if (settings.dynRes) {
      const r = res.observe(now, {
        demand: step.signals.demand,
        missRate: step.signals.missRate,
        frameP95Ms: st.p95Ms,
        targetMs: run.meter.targetMs,
        cpuMs: st.cpuMs,
        missShare: pacing.missShare,
      });
      scaleReason = r.reason;
      if (r.changed) {
        const before = run.demo.renderScale;
        run.demo.setRenderScale(r.scale);
        log.push({
          from: `${Math.round(before * 100)}%`,
          to: `${Math.round(r.scale * 100)}%`,
          reason: r.reason,
          t: sec(now),
          kind: "resolution",
        });
      }
    }
    if (log.length > 40) log = log.slice(-40);
    // Time between new pictures, so held-back frames show up as slow ones.
    const frameMs = run.meter.meanGapMs;
    samples.push({
      t: sec(now),
      frameMs,
      p95Ms: st.p95Ms,
      policy: shortPolicy(run.sched.policy.name),
      scale: run.demo.renderScale,
      demand: step.signals.demand,
    });
    if (samples.length > SAMPLES) samples = samples.slice(-SAMPLES);
  };
  const timer = setInterval(tick, TICK_MS);

  return {
    set(p) {
      const prev = settings;
      settings = { ...settings, ...p };
      if (p.cpuMs !== undefined) run.cpuLoadMs = settings.cpuMs;
      if (p.gpuLoad !== undefined) run.demo.setGpuLoad(settings.gpuLoad);
      if (p.powerSave !== undefined && p.powerSave !== prev.powerSave) {
        if (settings.powerSave) {
          budgetBefore = run.sched.frameBudgetMs;
          run.sched.frameBudgetMs = POWER_SAVE_BUDGET;
        } else
          run.sched.frameBudgetMs =
            budgetBefore === POWER_SAVE_BUDGET ? BUDGET_MS : budgetBefore;
        run.powerSave = settings.powerSave;
      }
      if (p.auto !== undefined && p.auto !== prev.auto) {
        // A fresh governor starts from whatever the person had picked by hand.
        gov = new Governor(startPolicy());
      }
      if (
        p.dynRes !== undefined &&
        p.dynRes !== prev.dynRes &&
        !settings.dynRes
      ) {
        res.reset();
        run.demo.setRenderScale(1);
        scaleReason = "Full resolution";
      }
    },
    report() {
      const now = performance.now();
      const st = run.stats();
      return {
        settings,
        policy: shortPolicy(run.sched.policy.name),
        load: gov.load,
        reason: settings.auto ? gov.reason : "You pick the policy by hand",
        scale: run.demo.renderScale,
        scaleReason: settings.dynRes
          ? scaleReason
          : "Dynamic resolution is off",
        signals,
        samples,
        switches: log.slice(-12),
        stats: {
          fps: st.fps,
          p95Ms: st.p95Ms,
          p99Ms: st.p99Ms,
          missesPerMin: st.missesPerMin,
          minimapWaitMs: minimapWaitMs(run.sched, now - 10000, now),
          cpuMs: st.cpuMs,
          gpuMs: run.demo.adapter.lastGpuMs,
        },
        now: sec(now),
        targetMs: run.meter.targetMs,
      };
    },
    get settings() {
      return settings;
    },
    suspend() {
      const saved = settings;
      this.set({ ...LAB_DEFAULTS });
      return () => this.set(saved);
    },
    reset() {
      samples = [];
      log = [];
      gov = new Governor(startPolicy());
      res.reset();
    },
    stop() {
      clearInterval(timer);
    },
  };
}

/**
 * The governor run measures each setup twice: at the scene's own load, where
 * a good governor changes nothing, and with every GPU layer drawn 8 times
 * over, where the frame no longer fits and the setups differ.
 */
export const GOV_LOADS = [
  { load: "light", pressure: 1, word: "light load" },
  // Where Round Robin can show: busy enough to leave jobs out, not overloaded.
  { load: "medium", pressure: 4, word: "medium load (×4)" },
  { load: "heavy", pressure: 8, word: "heavy load (×8)" },
] as const;
const GOV_SETTLE_MS = 2000;
const GOV_MEASURE_MS = 5000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs the benchmark the person picked. Quick and full measure the plain
 * scene, so the Simulation settings are turned off for the run and put back
 * after. The governor run keeps the Simulation load (or a default one when the
 * sliders are at zero) and measures three setups on it: the policy picked by
 * hand, the governor, and the governor with dynamic resolution.
 */
/**
 * Runs a bench with the scene held still in the ways that change its cost:
 * clear weather, midday, a fixed season. Rain, storms, snow and night lights
 * add GPU work, and the weather changes every few minutes on its own, so
 * without this two runs of the same build could disagree. Puts the user's
 * weather, time and season back afterwards.
 */
export async function runLabBench(
  run: SceneRun,
  lab: Lab,
  opts: BenchOptions,
  onStep?: (done: number, total: number, label: string) => void,
): Promise<BenchRow[]> {
  const before = run.demo.info();
  run.demo.setWeather("clear");
  run.demo.setTimeOfDay("day", false);
  run.demo.setSeason("summer");
  // The grass field the earlier bench runs measured (the wide one came later).
  run.demo.setGrassWide(false);
  run.demo.setStunts(false);
  // The weather eases over a few seconds; let it settle before the first row.
  await new Promise((r) => setTimeout(r, 3000));
  try {
    return await runLabBenchSteady(run, lab, opts, onStep);
  } finally {
    run.demo.setWeather(before.weatherMode);
    run.demo.setTimeOfDay(before.dayProgress, true);
    run.demo.setSeason(before.seasonMode);
    run.demo.setGrassWide(true);
    run.demo.setStunts(true);
  }
}

async function runLabBenchSteady(
  run: SceneRun,
  lab: Lab,
  opts: BenchOptions,
  onStep?: (done: number, total: number, label: string) => void,
): Promise<BenchRow[]> {
  if (opts.kind !== "governor") {
    const restore = lab.suspend();
    try {
      return await runBench(run, opts, onStep);
    } finally {
      restore();
    }
  }
  const saved = lab.settings;
  const manual = run.sched.policy;
  // Light load is the scene as it stands: the Simulation sliders as the user
  // set them, nothing added. (It used to add 4 ms of CPU and 12 GPU passes when they were at zero,
  // so the "light" rows on a phone were already overloaded.)
  const load = { cpuMs: saved.cpuMs, gpuLoad: saved.gpuLoad };
  const setups = [
    {
      setup: "manual",
      label: `Picked by hand (${shortPolicy(manual.name)})`,
      auto: false,
      dynRes: false,
    },
    { setup: "auto", label: "Governor", auto: true, dynRes: false },
    {
      setup: "auto-res",
      label: "Governor and dynamic resolution",
      auto: true,
      dynRes: true,
    },
  ] as const;
  const rows: BenchRow[] = [];
  const startBudget = run.sched.frameBudgetMs;
  const steps = GOV_LOADS.flatMap((l) => setups.map((x) => ({ ...x, ...l })));
  try {
    run.mode = "scheduled";
    for (let i = 0; i < steps.length; i++) {
      const x = steps[i]!;
      onStep?.(i, steps.length, `${x.label}, ${x.word}`);
      run.sched.policy = manual;
      run.demo.setPressure(x.pressure);
      lab.set({
        ...load,
        powerSave: saved.powerSave,
        auto: false,
        dynRes: false,
      });
      lab.reset();
      lab.set({ auto: x.auto, dynRes: x.dynRes });
      await sleep(GOV_SETTLE_MS);
      run.meter.reset();
      lab.reset();
      const m0 = performance.now();
      const rb0 = readbackSnapshot(run);
      const gpu: number[] = [];
      const scales: number[] = [];
      const policies: string[] = [];
      const sampler = setInterval(() => {
        const g = run.demo.adapter.lastGpuMs;
        if (g !== null && Number.isFinite(g)) gpu.push(g);
        scales.push(run.demo.renderScale);
        const p = shortPolicy(run.sched.policy.name);
        if (policies.at(-1) !== p) policies.push(p);
      }, 100);
      await sleep(GOV_MEASURE_MS);
      clearInterval(sampler);
      const rep = lab.report();
      rows.push({
        mode: "scheduled",
        pressure: x.pressure,
        load: x.load,
        quality: run.demo.quality.name,
        budgetMs: run.sched.frameBudgetMs,
        missTargetMs: run.meter.targetMs,
        fps: run.meter.fps,
        drawnFps: run.meter.drawnFps,
        p95Ms: run.meter.p95Ms,
        p99Ms: run.meter.p99Ms,
        missesPerMin: run.meter.missesPerMin,
        minimapWaitMs: minimapWaitMs(run.sched, m0, performance.now()),
        cpuMs: run.meter.cpuMs,
        gpuMs: gpu.length ? gpu.reduce((a, b) => a + b, 0) / gpu.length : null,
        ...gpuWhy(run, rb0, gpu.length > 0),
        heldBack: 1 - run.meter.drawnShare,
        leftOut: null,
        pixels: run.demo.drawPixels,
        setup: x.setup,
        switches: rep.switches.length,
        scale: scales.length
          ? scales.reduce((a, b) => a + b, 0) / scales.length
          : 1,
        policies,
        jobMs: jobCosts(run.sched),
      });
    }
  } finally {
    lab.set({ auto: false, dynRes: false });
    run.sched.policy = manual;
    run.sched.frameBudgetMs = startBudget;
    run.demo.setPressure(1);
    lab.set(saved);
    lab.reset();
  }
  onStep?.(steps.length, steps.length, "Done");
  return rows;
}
