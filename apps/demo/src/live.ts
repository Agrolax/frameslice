/**
 * The live 3D scene and its frame loop, with no DOM access, so the same code
 * runs on the main thread (main.ts) and in a Web Worker on an OffscreenCanvas
 * (worker.ts).
 */
import { HeadroomGate, PriorityAging, Scheduler } from '@frameslice/core';
import type { Demo, DemoOptions } from './scene';
import { BURSTY } from './scene/plan';
import { QUALITY, QUALITY_ORDER, type QualityName } from './scene/quality';

export const BUDGET_MS = 16;
/** How long each step of the scene start-up may take before we give up on it. */
export const ADAPTER_TIMEOUT_MS = 6000;
export const SCENE_TIMEOUT_MS = 20000;
export const FIRST_BATCH_TIMEOUT_MS = 6000;

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
    p.then(
      v => (clearTimeout(t), resolve(v)),
      e => (clearTimeout(t), reject(e)),
    );
  });
}

export function message(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** requestAnimationFrame where it exists (windows, and workers in current browsers), else a 60 Hz timer. */
const raf: (cb: (now: number) => void) => void =
  typeof globalThis.requestAnimationFrame === 'function'
    ? cb => globalThis.requestAnimationFrame(cb)
    : cb => setTimeout(() => cb(performance.now()), 1000 / 60);

/** Frame times and the loop's own thread time, over the last ~2 seconds. */
export class Meter {
  /** The frame time the loop aims for (ms): one 60 Hz refresh, or two in Power save. */
  targetMs = 1000 / 60;
  private intervals: number[] = [];
  private cpu: number[] = [];
  private drew: boolean[] = [];
  /** How long each new picture stayed on screen: the time from one drawn frame to the next. */
  private gaps: number[] = [];
  private last = -1;
  private lastDrawn = -1;
  private first = -1;

  /**
   * One display frame. `drew` is false when the loop ran but put no new
   * picture on screen (the scheduler held the frame back, or its batch had no
   * draw job), so the screen showed the previous picture again.
   */
  frame(now: number, cpuMs: number, drew = true): void {
    if (this.last >= 0) this.intervals.push(now - this.last);
    else this.first = now;
    this.last = now;
    this.cpu.push(cpuMs);
    this.drew.push(drew);
    if (drew) {
      if (this.lastDrawn >= 0) this.gaps.push(now - this.lastDrawn);
      this.lastDrawn = now;
      if (this.gaps.length > 120) this.gaps.shift();
    }
    if (this.intervals.length > 120) this.intervals.shift();
    if (this.cpu.length > 120) this.cpu.shift();
    if (this.drew.length > 120) this.drew.shift();
  }

  reset(): void {
    this.intervals = [];
    this.cpu = [];
    this.drew = [];
    this.gaps = [];
    this.last = -1;
    this.lastDrawn = -1;
    this.first = -1;
  }

  /**
   * The picture on screen now, if it has been up longer than one and a half
   * frames: counted as a gap too, so a stretch with no new picture at all
   * reads as slow rather than as no data.
   */
  private get openGap(): number {
    if (this.last < 0) return 0;
    const since = this.lastDrawn >= 0 ? this.lastDrawn : this.first;
    const g = this.last - since;
    return g > this.targetMs * 1.5 ? g : 0;
  }

  private allGaps(): number[] {
    const open = this.openGap;
    const gaps = [...this.gaps];
    // One new picture in the whole window: there is no gap between two
    // pictures yet, but the time before it was a wait all the same. Without
    // this a window with one picture read as 0 ms slowest frames.
    if (gaps.length === 0 && this.lastDrawn > this.first && this.first >= 0) gaps.push(this.lastDrawn - this.first);
    if (open > 0) gaps.push(open);
    return gaps;
  }

  /** Share of display frames that showed a new picture (1 when every frame drew). */
  get drawnShare(): number {
    return this.drew.length ? this.drew.filter(Boolean).length / this.drew.length : 1;
  }

  /** New pictures per second: the display rate times the share of frames that drew. */
  get drawnFps(): number {
    return this.fps * this.drawnShare;
  }

  get samples(): number {
    return this.intervals.length;
  }

  /** Mean frames per second. */
  get fps(): number {
    const n = this.intervals.length;
    if (n === 0) return 0;
    return 1000 / (this.intervals.reduce((a, b) => a + b, 0) / n);
  }

  /** Mean time between new pictures, ms. */
  get meanGapMs(): number {
    const g = this.allGaps();
    return g.length ? g.reduce((a, b) => a + b, 0) / g.length : 0;
  }

  private pct(q: number): number {
    const g = this.allGaps();
    if (g.length === 0) return 0;
    const sorted = [...g].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
  }

  /**
   * 95th percentile of the time between new pictures: what the slow frames
   * feel like. A frame that showed the old picture again stretches the gap,
   * so held-back frames count here even when the display kept its refresh rate.
   */
  get p95Ms(): number {
    return this.pct(0.95);
  }

  /** 99th percentile of the same gaps: the worst hitches, about one frame in a hundred. */
  get p99Ms(): number {
    return this.pct(0.99);
  }

  /**
   * Missed frames per minute: refreshes that should have shown a new picture
   * and did not, counted over the whole window: target refreshes in the time
   * span minus new pictures. Steady 21 ms frames miss about one refresh in
   * five; counting gap by gap rounded those to zero, so an evenly slow loop
   * read as never missing while one with fewer, longer hitches read worse.
   */
  get missesPerMin(): number {
    const gaps = this.allGaps();
    const span = gaps.reduce((a, b) => a + b, 0);
    if (span <= 0) return 0;
    const missed = Math.max(0, Math.round(span / this.targetMs) - gaps.length);
    return (missed / span) * 60000;
  }

  /** Mean time per frame the loop spends on its thread (scheduler + encoding the GPU work). */
  get cpuMs(): number {
    return this.cpu.length ? this.cpu.reduce((a, b) => a + b, 0) / this.cpu.length : 0;
  }
}

/** 'scheduled': the scheduler picks jobs. 'baseline': every job renders every frame, no scheduler. */
export type LoopMode = 'scheduled' | 'baseline';

export interface Stats {
  fps: number;
  p95Ms: number;
  p99Ms: number;
  missesPerMin: number;
  /** Loop time per frame on the thread that runs the scene. */
  cpuMs: number;
  /** GPU time of the last batch from timestamp queries, null when not timed. */
  gpuMs: number | null;
  /** How far the scheduler's budget is stretched right now (1 = as set). */
  budgetScale: number;
  mode: LoopMode;
}

export interface SceneRun {
  demo: Demo;
  sched: Scheduler;
  meter: Meter;
  mode: LoopMode;
  /** 'WebGPU' or 'WebGL 2'. */
  readonly backend: string;
  /**
   * Set once the scene can no longer draw: the GPU device or the WebGL
   * context was lost, the GPU reported errors several times, or batches keep
   * failing. The loop keeps running; the caller decides what to do (the page
   * restarts on WebGL 2 after a WebGPU fault, else falls back to the simulation).
   */
  readonly fault: string | null;
  /** Problems that were noted but did not stop the scene (stray script errors, one GPU warning). */
  readonly warnings: { count: number; last: string | null };
  /** While paused the loop keeps going but the scheduler does not tick, so the world and the trace stand still. */
  paused: boolean;
  /**
   * Simulation load: milliseconds of real busy work on this thread each frame,
   * outside the scheduler, standing in for the rest of a bigger game (physics,
   * AI, audio mixing). Counted in the meter's CPU time.
   */
  cpuLoadMs: number;
  /** Power save: the loop runs at 30 frames a second instead of every refresh. */
  powerSave: boolean;
  /** Runs exactly one scheduler frame while paused. */
  step(): void;
  stats(): Stats;
  stop(): void;
}

/** Thrown by startScene. `webgpu` says whether it was trying WebGPU, so the caller can retry on WebGL 2. */
export class SceneStartError extends Error {
  constructor(
    msg: string,
    readonly webgpu: boolean,
  ) {
    super(msg);
    this.name = 'SceneStartError';
  }
}

/** The parts of GPUDevice used here (the WebGPU types are not installed). */
interface GpuDeviceLike extends EventTarget {
  lost?: Promise<{ message: string; reason: string }>;
}

export interface StartOptions {
  quality: QualityName;
  /** Skip WebGPU and use WebGL 2 (?webgl, or after WebGPU failed). */
  forceWebGL: boolean;
  /**
   * Keep WebGPU even when the adapter is a software one or the first frames
   * are very slow (?renderer=webgpu, for testing).
   */
  keepWebGPU?: boolean;
  /**
   * Let the budget stretch while frames reach the screen on time (default
   * on). Off plans every frame against the fixed budget (?stretch=off).
   */
  budgetStretch?: boolean;
  mode: LoopMode;
  /** Screen pixel ratio and CSS size of the canvas, for a worker that cannot read them. */
  devicePixelRatio?: number;
  cssSize?: { width: number; height: number };
  /** Called after each frame of the live loop. */
  onFrame?: () => void;
  /** Passed on to createDemo (dev tools: start further along the road). */
  demo?: Partial<DemoOptions>;
}

/**
 * A job estimated larger than the whole budget runs alone at most about twice
 * a second: each time it runs it adds a long frame, so it waits half a second
 * first (still never starved).
 */
export const OVERSIZE_WAIT_FRAMES = 30;

/** Uncaptured GPU errors tolerated before the scene counts as broken. */
const MAX_GPU_ERRORS = 5;
/** Failed batches in a row (no good batch in between) before the scene counts as broken. */
const MAX_BATCH_FAILURES = 3;
/** Exceptions thrown by the frame loop in a row before the scene counts as broken. */
const MAX_LOOP_FAILURES = 30;

/**
 * Builds the scene, runs the scheduler until one batch has come back from the
 * GPU, then starts the frame loop. Throws a SceneStartError (after cleaning
 * up) when the scene cannot start. Like folio-2025, one WebGPURenderer covers
 * both APIs: WebGPU when the browser hands out an adapter, WebGL 2 otherwise.
 */
export async function startScene(canvas: HTMLCanvasElement | OffscreenCanvas, opts: StartOptions): Promise<SceneRun> {
  const { webGPUAdapterKind } = await import('@frameslice/adapter-three');
  const kind = opts.forceWebGL
    ? 'none'
    : await withTimeout(webGPUAdapterKind(), ADAPTER_TIMEOUT_MS, 'Asking for a GPU adapter').catch(() => 'none' as const);
  // A software adapter draws on the CPU: WebGL 2 is faster, unless the tester asked for WebGPU.
  const webgpu = kind === 'hardware' || (kind === 'software' && !!opts.keepWebGPU);
  if (!webgpu) {
    const probe =
      typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(1, 1)
        : typeof document !== 'undefined'
          ? document.createElement('canvas')
          : null;
    if (!probe?.getContext('webgl2')) throw new SceneStartError('This browser has neither WebGPU nor WebGL 2 turned on.', false);
  }

  // Only real GPU failures stop the scene. A stray script error or rejected
  // promise anywhere on the page (an extension, a dev tool, a timer) used to
  // count as a GPU error and kill the scene; now it is only noted.
  let fault: string | null = null;
  const warnings = { count: 0, last: null as string | null };
  const warn = (what: string) => {
    warnings.count++;
    if (warnings.last !== what) console.warn('[frameslice]', what);
    warnings.last = what;
  };
  const onError = (e: ErrorEvent) => warn(e.message || 'script error');
  const onRejection = (e: PromiseRejectionEvent) => warn(message(e.reason));
  const onContextLost = () => (fault ??= 'The WebGL context was lost');
  globalThis.addEventListener('error', onError);
  globalThis.addEventListener('unhandledrejection', onRejection);
  canvas.addEventListener('webglcontextlost', onContextLost);
  const unlisten = () => {
    globalThis.removeEventListener('error', onError);
    globalThis.removeEventListener('unhandledrejection', onRejection);
    canvas.removeEventListener('webglcontextlost', onContextLost);
  };

  let gpuErrors = 0;
  let batchFailures = 0;
  let frame = 0;
  let sched: Scheduler | null = null;
  let mode = opts.mode;
  let demo: Demo | null = null;
  try {
    const { createDemo } = await withTimeout(import('./scene'), SCENE_TIMEOUT_MS, 'Loading the scene code');
    demo = await withTimeout(
      createDemo(canvas, {
        quality: QUALITY[opts.quality],
        forceWebGL: !webgpu,
        devicePixelRatio: opts.devicePixelRatio,
        ...opts.demo,
        staleness: name => {
          const job = sched?.getJob(name);
          if (!job || mode === 'baseline' || job.lastServedFrame < 0) return 0;
          return frame - job.lastServedFrame;
        },
      }),
      SCENE_TIMEOUT_MS,
      'Setting up the 3D scene',
    );
    if (opts.cssSize) demo.resize(opts.cssSize.width, opts.cssSize.height);
    const device = (demo.renderer.backend as unknown as { device?: GpuDeviceLike }).device;
    device?.addEventListener('uncapturederror', e => {
      const what = (e as Event & { error?: { message?: string } }).error?.message ?? 'GPU error';
      warn(`GPU: ${what}`);
      if (++gpuErrors >= MAX_GPU_ERRORS) fault ??= `The GPU reported ${gpuErrors} errors, the last: ${what}`;
    });
    void device?.lost?.then(info => (fault ??= `The GPU device was lost: ${info.message || info.reason}`));

    const s = new Scheduler({
      policy: new PriorityAging(),
      adapter: demo.adapter,
      frameBudgetMs: BUDGET_MS,
      oversizeWaitFrames: OVERSIZE_WAIT_FRAMES,
    });
    sched = s;
    for (const job of demo.jobs) s.register(job);

    // Run the scheduler on its own until one batch comes back from the GPU.
    let firstBatch: () => void = () => {};
    const settled = new Promise<void>(r => (firstBatch = r));
    s.on('settled', r => {
      if (r.actualMs !== null) batchFailures = 0;
      firstBatch();
    });
    s.on('error', e => {
      warn(`Batch failed: ${message(e)}`);
      if (++batchFailures >= MAX_BATCH_FAILURES) fault ??= `GPU batches keep failing: ${message(e)}`;
    });
    let warming = true;
    const warm = () => {
      if (!warming) return;
      try {
        frame = s.tick().frame;
      } catch (err) {
        fault ??= message(err);
      }
      raf(warm);
    };
    raf(warm);
    try {
      await withTimeout(settled, FIRST_BATCH_TIMEOUT_MS, 'The first frame on the GPU');
    } finally {
      warming = false;
    }
    if (fault) throw new Error(fault);
  } catch (err) {
    unlisten();
    try {
      demo?.dispose();
    } catch {
      /* already broken */
    }
    throw err instanceof SceneStartError ? err : new SceneStartError(message(err), webgpu);
  }

  const d = demo;
  const s = sched;
  const meter = new Meter();
  /** Stretches the budget while frames are on time (see HeadroomGate). */
  const gate = opts.budgetStretch === false ? null : new HeadroomGate();
  /** The mandatory job that renders the frame to the screen. */
  const drawId = s.getJobs().find(j => j.mandatory)?.id ?? -1;
  let stopped = false;
  let loopFailures = 0;
  let paused = false;
  let stepsWanted = 0;
  let cpuLoadMs = 0;
  let powerSave = false;
  let lastTick = -Infinity;
  const run: SceneRun = {
    demo: d,
    sched: s,
    meter,
    backend: d.adapter.backendName,
    get mode() {
      return mode;
    },
    set mode(m: LoopMode) {
      mode = m;
      gate?.reset();
      s.budgetScale = 1;
    },
    get fault() {
      return fault;
    },
    warnings,
    get paused() {
      return paused;
    },
    set paused(p: boolean) {
      paused = p;
      stepsWanted = 0;
      d.setHeld(p);
    },
    step() {
      if (paused) stepsWanted++;
    },
    get cpuLoadMs() {
      return cpuLoadMs;
    },
    set cpuLoadMs(ms: number) {
      cpuLoadMs = Math.max(0, Math.min(30, ms));
    },
    get powerSave() {
      return powerSave;
    },
    set powerSave(on: boolean) {
      powerSave = on;
      meter.targetMs = on ? 1000 / 30 : 1000 / 60;
      meter.reset();
      gate?.reset();
      s.budgetScale = 1;
    },
    stats() {
      const r = d.adapter.lastResult;
      return {
        fps: meter.drawnFps,
        p95Ms: meter.p95Ms,
        p99Ms: meter.p99Ms,
        missesPerMin: meter.missesPerMin,
        cpuMs: meter.cpuMs,
        gpuMs: mode === 'scheduled' && d.adapter.lastTiming === 'timestamp' && r ? r.totalMs : null,
        budgetScale: s.budgetScale,
        mode,
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unlisten();
      try {
        d.dispose();
      } catch (err) {
        console.warn('[frameslice] dispose failed', err);
      }
    },
  };
  /** Baseline frames sent to the GPU and not finished yet. */
  let baselineInFlight = 0;
  const probe = webgpu && !opts.keepWebGPU ? new SlowProbe() : null;
  // One bad frame must never end the loop: the next frame is always booked.
  const loop = (now: number) => {
    if (stopped) return;
    raf(loop);
    // Power save: skip refreshes until a 30 fps frame is due (4 ms early is fine,
    // so a 60 Hz screen gets every other refresh and a 120 Hz one every fourth).
    if (powerSave && now - lastTick < 1000 / 30 - 4) return;
    lastTick = now;
    const t0 = performance.now();
    if (cpuLoadMs > 0) busyWork(cpuLoadMs);
    let drew = true;
    let leftOut = false;
    try {
      if (paused) {
        drew = false;
        if (stepsWanted > 0) {
          stepsWanted--;
          const rec = s.tick();
          frame = rec.frame;
          drew = rec.batch.includes(drawId);
        }
      } else if (mode === 'scheduled') {
        const rec = s.tick();
        frame = rec.frame;
        drew = rec.batch.includes(drawId);
        leftOut = !!rec.decisions?.some(x => x.outcome === 'too-big' || x.outcome === 'behind-miss');
      } else if (baselineInFlight < 2) {
        // The baseline does every job every frame, but it may not queue
        // frames faster than the GPU finishes them: two in flight at most,
        // like the scheduler. Without this a slow GPU let the loop run at the
        // display rate and the baseline read as 75 fps while each frame took
        // a second to reach the screen.
        d.renderAll();
        baselineInFlight++;
        d.adapter
          .gpuIdle()
          .catch(() => {})
          .finally(() => baselineInFlight--);
      } else drew = false;
      loopFailures = 0;
    } catch (err) {
      warn(`Frame failed: ${message(err)}`);
      if (++loopFailures >= MAX_LOOP_FAILURES) fault ??= `Every frame fails: ${message(err)}`;
    }
    meter.frame(now, performance.now() - t0, drew);
    if (gate && mode === 'scheduled' && !paused) s.budgetScale = gate.observe(now, drew, meter.targetMs, leftOut);
    if (probe && !paused && probe.frame(now, drew)) fault ??= probe.verdict();
    opts.onFrame?.();
  };
  raf(loop);
  return run;
}

/**
 * Each job's learned GPU cost (ms, the scheduler's running average of its
 * measured time, pressure included), for bench rows: it shows which part of
 * the scene grew when a whole frame gets slower.
 */
export function jobCosts(sched: Scheduler): Record<string, number> {
  const out: Record<string, number> = {};
  // A job that never ran (the photo, until one is taken) only has its starting guess.
  for (const j of sched.getJobs())
    if (j.state !== 'TERMINATED' && j.lastServedFrame >= 0) out[j.name] = Math.round(j.costEstMs * 100) / 100;
  return out;
}

/** Start of the fault text when WebGPU runs but far too slowly; main.ts keys on it. */
export const TOO_SLOW = 'WebGPU too slow in this browser';

/**
 * Times the first new pictures on WebGPU. Some browsers hand out a WebGPU
 * adapter that runs, but every picture takes a second to reach the screen
 * (Chromium on Linux with a GL compositor copies each WebGPU frame across and
 * waits for it). WebGL 2 runs the same scene at 60 fps there, so a median gap
 * over SLOW_MS between new pictures moves the page to WebGL 2.
 */
export class SlowProbe {
  // A phone can draw a few slow frames while it settles (shaders, uploads,
  // thermal), so wait 3 s and switch only on a clear stall: 300 ms a picture
  // over 12 pictures. A real broken path runs near one picture a second.
  static readonly WARMUP_MS = 3000;
  static readonly GAPS = 12;
  static readonly SLOW_MS = 300;
  private start = -1;
  private last = -1;
  private gaps: number[] = [];
  private done = false;

  /** One display frame. Returns true once, when the frames were too slow. */
  frame(now: number, drew: boolean): boolean {
    if (this.done) return false;
    if (this.start < 0) this.start = now;
    // The first frames compile shaders and upload the world: skip them.
    if (now - this.start < SlowProbe.WARMUP_MS || !drew) return false;
    if (this.last >= 0) this.gaps.push(now - this.last);
    this.last = now;
    if (this.gaps.length < SlowProbe.GAPS) return false;
    this.done = true;
    return this.median() > SlowProbe.SLOW_MS;
  }

  median(): number {
    const g = [...this.gaps].sort((a, b) => a - b);
    return g.length ? ((g[(g.length - 1) >> 1] ?? 0) + (g[g.length >> 1] ?? 0)) / 2 : 0;
  }

  verdict(): string {
    return `${TOO_SLOW}: new pictures took ${Math.round(this.median())} ms each`;
  }
}

/**
 * Longest gap between two minimap updates between `since` and `now` (ms),
 * counting the wait since its last update. 0 when the scene has no minimap.
 */
export function minimapWaitMs(sched: Scheduler, since: number, now: number): number {
  const id = sched.getJobs().find(j => j.name === 'minimap')?.id;
  if (id === undefined) return 0;
  let last: number | null = null;
  let worst = 0;
  for (const r of sched.getTrace()) {
    const t = r.timeMs;
    if (t === undefined || t < since || !r.batch.includes(id)) continue;
    if (last !== null) worst = Math.max(worst, t - last);
    last = t;
  }
  worst = Math.max(worst, now - (last ?? since));
  return worst;
}

/** Sink for busyWork's result, so the engine cannot drop the loop as dead code. */
let busySink = 0;

/** Real CPU work for `ms` milliseconds: a hash loop that checks the clock every 256 rounds. */
export function busyWork(ms: number): void {
  const end = performance.now() + ms;
  let x = busySink | 1;
  while (performance.now() < end) {
    for (let i = 0; i < 256; i++) x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + i;
  }
  busySink = x;
}

/**
 * Drops one quality tier each time the page runs under 50 fps for about two
 * seconds, down to "low". Returns a function that stops it.
 */
export function autoQuality(run: SceneRun, busy: () => boolean, onChange: (q: QualityName) => void): () => void {
  const check = setInterval(() => {
    if (busy() || run.meter.samples < 60) return;
    const i = QUALITY_ORDER.indexOf(run.demo.quality.name);
    if (run.meter.fps >= 50 || i <= 0) return;
    const next = QUALITY_ORDER[i - 1]!;
    run.demo.setQuality(QUALITY[next]);
    run.meter.reset();
    onChange(next);
    if (next === 'low') clearInterval(check);
  }, 2000);
  return () => clearInterval(check);
}

export interface BenchRow {
  mode: LoopMode;
  pressure: number;
  quality: QualityName;
  /** The scheduler's frame budget for this run (ms). */
  budgetMs: number;
  /** Display frames per second (the loop's rate, capped by the screen). */
  fps: number;
  /** New pictures per second: fps minus the frames that showed the old picture again. */
  drawnFps: number;
  p95Ms: number;
  /** 99th percentile frame time. */
  p99Ms?: number;
  /** Frames more than half a frame late, or with no new picture, per minute. */
  missesPerMin?: number;
  /** Scheduler only: longest time the minimap went without an update (ms). */
  minimapWaitMs?: number | null;
  /** Governor runs: which setup the row measured. */
  setup?: 'manual' | 'auto' | 'auto-res';
  /** Governor runs: policy and resolution changes during the measurement. */
  switches?: number;
  /** Governor runs: mean share of pixels drawn (1 = full resolution). */
  scale?: number;
  /** Governor runs: the policies that ran, in order. */
  policies?: string[];
  /** Scheduled runs: each job's measured GPU cost in ms when the run ended. */
  jobMs?: Record<string, number>;
  /** Loop time per frame on the scene's thread: scheduling, CPU jobs and encoding GPU work. */
  cpuMs: number;
  /** GPU time per drawn frame from timestamp queries; null when the device cannot time it. */
  gpuMs: number | null;
  /** Why gpuMs is null, in plain words (only set when it is). */
  gpuNote?: string;
  /** Timestamp readbacks during this row: started, settled, given up, failed, passes with no result, nonsense results, frames timed. */
  gpuReadback?: ReadbackCounts;
  /** Set on the last row of a quality when the heavier pressure steps were not run, with the reason. */
  stoppedHere?: string;
  /** Scheduler only: mean stretch of the budget from pacing feedback (1 = as set). */
  budgetScale?: number | null;
  /** Scheduler only: share of display frames with no new picture (frame held back, or the draw job still busy). */
  heldBack: number | null;
  /**
   * Scheduler only: share of the steady optional GPU jobs (wheel tracks, sky,
   * minimap, glow) that the budget left out, in frames that drew. Bursty CPU
   * jobs are not counted: they often have no work, and that is not a skip.
   */
  leftOut: number | null;
  /** Pixels drawn per frame (canvas drawing buffer). */
  pixels?: number;
  /** The frame time misses are counted against (ms); the same for both modes. */
  missTargetMs?: number;
  /** GPU time with every pass's time simply added up, as counted before Dec 17 night (ms). */
  gpuSummedMs?: number | null;
  /** Governor runs: the scene's own load, or heavy (pressure ×8). */
  load?: 'light' | 'medium' | 'heavy';
}

export type BenchKind = 'quick' | 'full' | 'governor';

export interface BenchOptions {
  kind: BenchKind;
  /** Scheduler budget for the run; 8 imitates a device with half the time per frame. */
  budgetMs?: number;
  /** Full runs: the qualities to measure on this page (default all). */
  qualities?: QualityName[];
}

/** GPU load steps. Each makes every GPU layer draw ceil(weight * x) times. */
export const BENCH_PRESSURES: Readonly<Record<'quick' | 'full', readonly number[]>> = {
  quick: [1, 4, 8],
  full: [1, 3, 5, 8, 12],
};
/** A quality's ladder stops after the first step where the baseline draws fewer than this many pictures a second. */
const BENCH_STOP_FPS = 40;

export type ReadbackCounts = { started: number; done: number; stalled: number; errors: number; noPool: number; missing: number; bad: number; frames: number };

/** Copies the adapter's readback counters, to diff them over one bench row. */
export function readbackSnapshot(run: SceneRun): ReadbackCounts {
  return { ...run.demo.adapter.readback };
}

/** Readbacks during a row, and why no GPU time came out of them when none did. */
export function gpuWhy(run: SceneRun, before: ReadbackCounts, gotTime: boolean): { gpuNote?: string; gpuReadback?: ReadbackCounts } {
  const now = run.demo.adapter.readback;
  const d = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v - before[k as keyof ReadbackCounts]])) as ReadbackCounts;
  if (gotTime) return { gpuReadback: d };
  let note: string;
  if (!run.demo.adapter.hasTimestamps) note = 'this browser gives no GPU timer queries';
  else if (d.started === 0) note = 'no timing readback started during the row';
  else if (d.frames === 0 && d.stalled > 0) note = `${d.stalled} of ${d.started} timing readbacks did not finish within 2 s`;
  else if (d.missing > 0) note = `the timer had no result for ${d.missing} passes, so no whole frame was timed`;
  else if (d.bad > 0) note = `${d.bad} timer results were out of range and thrown out`;
  else if (d.errors > 0) note = `${d.errors} timing readbacks failed`;
  else if (d.done === 0) note = `${d.started} timing readbacks started and none finished`;
  else note = 'readbacks finished but none covered a whole frame';
  return { gpuNote: note, gpuReadback: d };
}
const SETTLE_MS = 1200;
const MEASURE_MS = 3000;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Upper bound on the steps a run takes, for the progress bar. */
export function benchSteps(o: BenchOptions): number {
  if (o.kind === 'governor') return 9;
  return (o.kind === 'full' ? (o.qualities ?? QUALITY_ORDER).length : 1) * BENCH_PRESSURES[o.kind].length * 2;
}

/**
 * Measures the scene with and without the scheduler. Quick: the current
 * quality at pressure x1, x4 and x8, about 25 seconds. Full: low, medium and
 * high, each up a ladder of pressures until the baseline breaks down, about two
 * minutes. Each step settles for 1.2 s, then measures for 3 s.
 */
export async function runBench(
  run: SceneRun,
  opts: BenchOptions = { kind: 'quick' },
  onStep?: (done: number, total: number, label: string) => void,
): Promise<BenchRow[]> {
  const rows: BenchRow[] = [];
  const startQuality = run.demo.quality.name;
  const startBudget = run.sched.frameBudgetMs;
  const budgetMs = opts.budgetMs ?? startBudget;
  const qualities: QualityName[] =
    opts.kind === 'full' ? [...(opts.qualities ?? QUALITY_ORDER)] : [startQuality];
  const pressures = BENCH_PRESSURES[opts.kind === 'full' ? 'full' : 'quick'];
  let total = benchSteps(opts);
  let done = 0;
  const steady = new Set(
    run.sched
      .getJobs()
      .filter(j => !j.mandatory && !(BURSTY as ReadonlySet<string>).has(j.name))
      .map(j => j.id),
  );
  const drawId = run.sched.getJobs().find(j => j.mandatory)?.id ?? -1;
  const LEFT_OUT = new Set(['too-big', 'behind-miss', 'not-picked']);

  try {
    for (const quality of qualities) {
      if (run.demo.quality.name !== quality) run.demo.setQuality(QUALITY[quality]);
      for (let pi = 0; pi < pressures.length; pi++) {
        const pressure = pressures[pi]!;
        let broke = false;
        for (const mode of ['baseline', 'scheduled'] as const) {
          const name = `${quality}, ${mode === 'baseline' ? 'no scheduler' : 'scheduler'}, pressure ×${pressure}`;
          onStep?.(done, total, name[0]!.toUpperCase() + name.slice(1));
          run.mode = mode;
          run.sched.frameBudgetMs = mode === 'scheduled' ? budgetMs : startBudget;
          run.demo.setPressure(pressure);
          await sleep(SETTLE_MS);
          run.meter.reset();
          const m0 = performance.now();
          const f0 = run.sched.getTrace().at(-1)?.frame ?? 0;
          const rb0 = readbackSnapshot(run);
          const gpu: number[] = [];
          const summed: number[] = [];
          const stretch: number[] = [];
          const sampler = setInterval(() => {
            if (mode === 'scheduled') stretch.push(run.sched.budgetScale);
            const g = mode === 'baseline' ? run.demo.adapter.baselineGpuMs : run.demo.adapter.lastGpuMs;
            if (g !== null && Number.isFinite(g)) gpu.push(g);
            const raw = run.demo.adapter.latestSummedMs;
            if (raw !== null && Number.isFinite(raw)) summed.push(raw);
          }, 100);
          await sleep(MEASURE_MS);
          clearInterval(sampler);
          let leftOut: number | null = null;
          let heldBack: number | null = null;
          if (mode === 'scheduled') {
            heldBack = 1 - run.meter.drawnShare;
            const drew = run.sched.getTrace().filter(r => r.frame > f0 && r.batch.includes(drawId));
            let out = 0;
            for (const r of drew) for (const d of r.decisions ?? []) if (steady.has(d.id) && LEFT_OUT.has(d.outcome)) out++;
            leftOut = drew.length ? out / (drew.length * Math.max(1, steady.size)) : null;
          }
          const row: BenchRow = {
            mode,
            pressure,
            quality,
            budgetMs: mode === 'scheduled' ? budgetMs : startBudget,
            fps: run.meter.fps,
            drawnFps: run.meter.drawnFps,
            p95Ms: run.meter.p95Ms,
            p99Ms: run.meter.p99Ms,
            missesPerMin: run.meter.missesPerMin,
            minimapWaitMs: mode === 'scheduled' ? minimapWaitMs(run.sched, m0, performance.now()) : null,
            cpuMs: run.meter.cpuMs,
            gpuMs: gpu.length ? gpu.reduce((a, b) => a + b, 0) / gpu.length : null,
            ...gpuWhy(run, rb0, gpu.length > 0),
            gpuSummedMs: summed.length ? summed.reduce((a, b) => a + b, 0) / summed.length : null,
            missTargetMs: run.meter.targetMs,
            budgetScale: stretch.length ? stretch.reduce((a, b) => a + b, 0) / stretch.length : null,
            heldBack,
            leftOut,
            pixels: run.demo.drawPixels,
            ...(mode === 'scheduled' ? { jobMs: jobCosts(run.sched) } : {}),
          };
          rows.push(row);
          done++;
          if (mode === 'baseline' && row.drawnFps < BENCH_STOP_FPS) broke = true;
        }
        if (broke && pi < pressures.length - 1) {
          // Skip the heavier steps of this quality: the baseline has already broken down.
          const last = rows.at(-1)!;
          last.stoppedHere = `the baseline drew ${rows.at(-2)!.drawnFps.toFixed(0)} new frames a second here, under ${BENCH_STOP_FPS}, so the heavier steps (×${pressures.slice(pi + 1).join(', ×')}) were not run`;
          total -= (pressures.length - 1 - pi) * 2;
          break;
        }
      }
    }
  } finally {
    run.mode = 'scheduled';
    run.sched.frameBudgetMs = startBudget;
    run.demo.setPressure(1);
    if (run.demo.quality.name !== startQuality) run.demo.setQuality(QUALITY[startQuality]);
  }
  onStep?.(total, total, 'Done');
  return rows;
}
