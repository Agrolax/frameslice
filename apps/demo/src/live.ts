/**
 * The live 3D scene and its frame loop, with no DOM access, so the same code
 * runs on the main thread (main.ts) and in a Web Worker on an OffscreenCanvas
 * (worker.ts).
 */
import { PriorityAging, Scheduler } from '@frameslice/core';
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
  private intervals: number[] = [];
  private cpu: number[] = [];
  private last = -1;

  frame(now: number, cpuMs: number): void {
    if (this.last >= 0) this.intervals.push(now - this.last);
    this.last = now;
    this.cpu.push(cpuMs);
    if (this.intervals.length > 120) this.intervals.shift();
    if (this.cpu.length > 120) this.cpu.shift();
  }

  reset(): void {
    this.intervals = [];
    this.cpu = [];
    this.last = -1;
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

  /** 95th percentile frame interval: what the slow frames feel like. */
  get p95Ms(): number {
    if (this.intervals.length === 0) return 0;
    const sorted = [...this.intervals].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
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
  /** Loop time per frame on the thread that runs the scene. */
  cpuMs: number;
  /** GPU time of the last batch from timestamp queries, null when not timed. */
  gpuMs: number | null;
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
  mode: LoopMode;
  /** Screen pixel ratio and CSS size of the canvas, for a worker that cannot read them. */
  devicePixelRatio?: number;
  cssSize?: { width: number; height: number };
  /** Called after each frame of the live loop. */
  onFrame?: () => void;
  /** Passed on to createDemo (dev tools: start further along the road). */
  demo?: Partial<DemoOptions>;
}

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
  const { isWebGPUAvailable } = await import('@frameslice/adapter-three');
  const webgpu =
    !opts.forceWebGL &&
    (await withTimeout(isWebGPUAvailable(), ADAPTER_TIMEOUT_MS, 'Asking for a GPU adapter').catch(() => false));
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

    const s = new Scheduler({ policy: new PriorityAging(), adapter: demo.adapter, frameBudgetMs: BUDGET_MS });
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
  let stopped = false;
  let loopFailures = 0;
  let paused = false;
  let stepsWanted = 0;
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
    stats() {
      const r = d.adapter.lastResult;
      return {
        fps: meter.fps,
        p95Ms: meter.p95Ms,
        cpuMs: meter.cpuMs,
        gpuMs: mode === 'scheduled' && d.adapter.lastTiming === 'timestamp' && r ? r.totalMs : null,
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
  // One bad frame must never end the loop: the next frame is always booked.
  const loop = (now: number) => {
    if (stopped) return;
    raf(loop);
    const t0 = performance.now();
    try {
      if (paused) {
        if (stepsWanted > 0) {
          stepsWanted--;
          frame = s.tick().frame;
        }
      } else if (mode === 'scheduled') frame = s.tick().frame;
      else d.renderAll();
      loopFailures = 0;
    } catch (err) {
      warn(`Frame failed: ${message(err)}`);
      if (++loopFailures >= MAX_LOOP_FAILURES) fault ??= `Every frame fails: ${message(err)}`;
    }
    meter.frame(now, performance.now() - t0);
    opts.onFrame?.();
  };
  raf(loop);
  return run;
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
  fps: number;
  p95Ms: number;
  cpuMs: number;
  /**
   * Share of the steady GPU jobs (sky, minimap, bloom) left out per frame,
   * deferred frames counted as all left out. The bursty CPU jobs are not
   * counted: they often have no work, and waiting for work is not a skip.
   */
  skipped: number | null;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Runs the baseline and the scheduler at pressure ×1, ×2 and ×3, 4 seconds
 * each after 1.5 seconds to settle. About 33 seconds in all.
 */
export const BENCH_STEPS = 6;

export async function runBench(run: SceneRun, onStep?: (done: number, label: string) => void): Promise<BenchRow[]> {
  const rows: BenchRow[] = [];
  for (const pressure of [1, 2, 3]) {
    for (const mode of ['baseline', 'scheduled'] as const) {
      onStep?.(rows.length, `${mode === 'baseline' ? 'No scheduler' : 'Scheduler'}, pressure ×${pressure}`);
      run.mode = mode;
      run.demo.setPressure(pressure);
      await sleep(1500);
      run.meter.reset();
      const f0 = run.sched.getTrace().at(-1)?.frame ?? 0;
      await sleep(4000);
      let skipped: number | null = null;
      if (mode === 'scheduled') {
        const recs = run.sched.getTrace().filter(r => r.frame > f0);
        const steady = new Set(run.sched.getJobs().filter(j => !j.mandatory && !(BURSTY as ReadonlySet<string>).has(j.name)).map(j => j.id));
        const skippable = Math.max(1, steady.size);
        const left = recs.map(r => (r.deferred ? skippable : skippable - r.batch.filter(id => steady.has(id)).length));
        skipped = recs.length ? left.reduce((a, b) => a + b, 0) / (recs.length * skippable) : null;
      }
      rows.push({ mode, pressure, fps: run.meter.fps, p95Ms: run.meter.p95Ms, cpuMs: run.meter.cpuMs, skipped });
    }
  }
  run.mode = 'scheduled';
  run.demo.setPressure(1);
  onStep?.(rows.length, 'Done');
  return rows;
}
