import { frameGpuTime, tapSpans, type PassTime } from './gpu-time';
import type { Adapter, BatchResult, JobId, PCB } from '@frameslice/core';
import { InspectorBase, type RenderTarget, type WebGPURenderer } from 'three/webgpu';

/**
 * What a Three.js job puts in JobSpec.handle. A layer draws into its own
 * render target (or the canvas when target is null). A layer the scheduler
 * does not pick keeps last frame's pixels in its target, so it visibly freezes.
 */
export interface ThreeLayer {
  /** Where the layer draws. null = the canvas (used by the final composite). */
  readonly target: RenderTarget | null;
  /** Pressure weight: the layer is drawn max(1, ceil(weight * pressure)) times.
   * 0 = never repeated (use for the composite). Default 1. */
  readonly weight?: number;
  /** Drawn after every other job in the same batch, whatever the batch order
   * says. Use it for a final composite that reads the other layers' targets
   * this frame (the scheduler puts mandatory jobs first). Same as order =
   * Infinity. Default false. */
  readonly last?: boolean;
  /** Encode order inside a batch: layers are drawn by ascending order, ties
   * keep the batch (dependency) order. Use it for a layer that reads other
   * layers' targets but should not depend on them, e.g. a post pass that
   * should see this frame's pixels when they were rendered. Default 0. */
  readonly order?: number;
  /** Optional pipeline precompile, awaited by warm-up code before the first frame. */
  compile?(renderer: WebGPURenderer): Promise<void>;
  /** Encode the layer's GPU work. Must clear the target on the first repeat
   * and draw on top of it on the rest. Runs synchronously. `pressure` is the
   * adapter's current pressure, for layers that scale a cost knob (blade
   * count, taps...) instead of, or as well as, repeating. */
  render(renderer: WebGPURenderer, target: RenderTarget | null, timeSec: number, repeats: number, pressure: number): void;
}

export interface ThreeAdapterOptions {
  /** Pressure multiplier, see setPressure(). Default 1. */
  pressure?: number;
  /** Seconds since start, passed to every layer. Default: performance.now() based. */
  clock?: () => number;
  /** Runs once per batch before any layer, e.g. to move the shared camera. */
  beforeBatch?: (timeSec: number, frame: number) => void;
}

// Minimal structural views of renderer internals that @types/three leaves out.
interface TimestampPoolLike {
  hasTimestampQuery(uid: string): boolean;
  getTimestamp(uid: string): number;
}
interface GPUQueueLike {
  onSubmittedWorkDone(): Promise<void>;
}
/** The parts of WebGL2RenderingContext used for fences (WebGL backend only). */
interface GLLike {
  readonly SYNC_GPU_COMMANDS_COMPLETE: number;
  readonly ALREADY_SIGNALED: number;
  readonly CONDITION_SATISFIED: number;
  readonly WAIT_FAILED: number;
  fenceSync(condition: number, flags: number): unknown;
  clientWaitSync(sync: unknown, flags: number, timeout: number): number;
  deleteSync(sync: unknown): void;
  flush(): void;
}
interface BackendLike {
  trackTimestamp?: boolean;
  /** True when the device or context can time passes (WebGPU timestamp-query or EXT_disjoint_timer_query_webgl2). */
  hasTimestamp?: boolean;
  isWebGPUBackend?: boolean;
  isWebGLBackend?: boolean;
  device?: { queue: GPUQueueLike } | null;
  gl?: GLLike | null;
  timestampQueryPool?: Record<string, TimestampPoolLike | null | undefined>;
}

/**
 * Records which render passes belong to which job. Three calls beginRender()
 * with the pass's timestamp-query uid for every render() call, nested output
 * passes included, so per-job GPU time can be read back after resolving.
 */
class PassRecorder extends InspectorBase {
  currentJob: JobId | null = null;
  sink: Map<string, JobId> | null = null;
  /** Jobs that drew at least one pass in the current batch, timed or not. */
  readonly drew = new Set<JobId>();

  override beginRender(uid?: string): void {
    if (this.currentJob === null) return;
    this.drew.add(this.currentJob);
    if (uid !== undefined && this.sink !== null) this.sink.set(uid, this.currentJob);
  }
}

/** Timestamp key for the whole unscheduled (baseline) frame; real job ids start at 1. */
const BASELINE_ID = -1 as JobId;

/** Encode order of a layer, see ThreeLayer.order and ThreeLayer.last. */
export function layerOrder(layer: ThreeLayer): number {
  if (layer.last === true) return Number.POSITIVE_INFINITY;
  return layer.order ?? 0;
}

/** Batch order, stably sorted by layer order (`last` layers at the end). */
function ordered(batch: readonly PCB[]): readonly PCB[] {
  const keyed = batch.map((job, i) => ({ job, i, o: layerOrder(job.handle as ThreeLayer) }));
  if (keyed.every(k => k.o === 0)) return batch;
  keyed.sort((a, b) => (a.o === b.o ? a.i - b.i : a.o < b.o ? -1 : 1));
  return keyed.map(k => k.job);
}

/**
 * WebGL has no onSubmittedWorkDone(): insert a fence and poll it without
 * blocking the main thread. Polling every ~1 ms makes wall-clock times a
 * little coarser than on WebGPU.
 */
function glFence(gl: GLLike): Promise<void> {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!sync) return Promise.resolve();
  gl.flush();
  return new Promise(resolve => {
    const started = globalThis.performance.now();
    const poll = () => {
      const r = gl.clientWaitSync(sync, 0, 0);
      const done = r === gl.ALREADY_SIGNALED || r === gl.CONDITION_SATISFIED || r === gl.WAIT_FAILED;
      // Give up after 2 s so a lost context cannot stall the scheduler forever.
      if (done || globalThis.performance.now() - started > 2000) {
        gl.deleteSync(sync);
        resolve();
      } else {
        setTimeout(poll, 1);
      }
    };
    poll();
  });
}

/** True when the browser exposes WebGPU and hands out an adapter. */
interface AdapterLike {
  isFallbackAdapter?: boolean;
  info?: { description?: string; vendor?: string; architecture?: string; isFallbackAdapter?: boolean };
}

/** CPU renderers that pass for a GPU: SwiftShader, llvmpipe, lavapipe, WARP. */
const SOFTWARE_ADAPTER = /swiftshader|llvmpipe|lavapipe|softpipe|warp|basic render/i;

/**
 * What WebGPU the browser offers: 'hardware', 'software' (a fallback adapter
 * that draws on the CPU, such as SwiftShader when the graphics driver is
 * blocked), or 'none'.
 */
export async function webGPUAdapterKind(): Promise<'hardware' | 'software' | 'none'> {
  const gpu = (
    globalThis.navigator as (Navigator & { gpu?: { requestAdapter(o?: object): Promise<AdapterLike | null> } }) | undefined
  )?.gpu;
  if (!gpu) return 'none';
  try {
    const a = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return 'none';
    const info = a.info;
    const name = [info?.description, info?.vendor, info?.architecture].filter(Boolean).join(' ');
    return a.isFallbackAdapter || info?.isFallbackAdapter || SOFTWARE_ADAPTER.test(name) ? 'software' : 'hardware';
  } catch {
    return 'none';
  }
}

/** True when the browser hands out a hardware WebGPU adapter. A software one does not count. */
export async function isWebGPUAvailable(): Promise<boolean> {
  return (await webGPUAdapterKind()) === 'hardware';
}

/**
 * Runs scheduler batches on a WebGPURenderer. Each job's handle is a
 * ThreeLayer. GPU time comes from timestamp queries when the device supports
 * them (create the renderer with trackTimestamp: true), otherwise from wall
 * time around encode + queue.onSubmittedWorkDone().
 */
export class ThreeAdapter implements Adapter {
  readonly renderer: WebGPURenderer;
  private pressureValue: number;
  private readonly clock: () => number;
  private readonly beforeBatch: ((timeSec: number, frame: number) => void) | undefined;
  private readonly recorder = new PassRecorder();
  /** Last batch, for debugging and the dashboard. */
  lastResult: BatchResult | null = null;
  /** GPU time of the passes in the last batch (timestamp queries, often a frame or two old); null when not timed. */
  lastGpuMs: number | null = null;
  /** 'timestamp' when the last batch was timed with GPU queries, else 'wallclock'. */
  lastTiming: 'timestamp' | 'wallclock' = 'wallclock';

  constructor(renderer: WebGPURenderer, opts: ThreeAdapterOptions = {}) {
    this.renderer = renderer;
    this.pressureValue = opts.pressure ?? 1;
    const t0 = globalThis.performance.now();
    this.clock = opts.clock ?? (() => (globalThis.performance.now() - t0) / 1000);
    this.beforeBatch = opts.beforeBatch;
    renderer.inspector = this.recorder;
  }

  get pressure(): number {
    return this.pressureValue;
  }

  /** GPU load knob: every layer is drawn ceil(weight * x) times. x >= 0. */
  setPressure(x: number): void {
    this.pressureValue = Math.max(0, Number.isFinite(x) ? x : 1);
  }

  repeatsFor(layer: ThreeLayer): number {
    const w = layer.weight ?? 1;
    if (w <= 0) return 1;
    return Math.max(1, Math.ceil(w * this.pressureValue));
  }

  /** Whether batches are timed with GPU timestamp queries. Valid after renderer.init(). */
  get hasTimestamps(): boolean {
    return this.backend.trackTimestamp === true && this.backend.hasTimestamp !== false;
  }

  /** Which graphics API the renderer ended up on. Valid after renderer.init(). */
  get backendName(): 'WebGPU' | 'WebGL 2' {
    return this.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2';
  }

  private get backend(): BackendLike {
    return this.renderer.backend as unknown as BackendLike;
  }

  /** Seconds on the adapter's clock. */
  now(): number {
    return this.clock();
  }

  /** Encodes the layers in the order given, outside the scheduler (warm-up, resize). */
  renderLayers(layers: readonly ThreeLayer[], timeSec = this.clock()): void {
    this.beforeBatch?.(timeSec, -1);
    for (const layer of layers) layer.render(this.renderer, layer.target, timeSec, 1, this.pressureValue);
  }

  /**
   * Renders every layer as the scheduler would if it picked all of them, with
   * pressure repeats, but with no timing. Used as the "no scheduler" baseline.
   */
  renderUnscheduled(layers: readonly ThreeLayer[], timeSec = this.clock()): void {
    this.beforeBatch?.(timeSec, -1);
    const sorted = [...layers].sort((a, b) => layerOrder(a) - layerOrder(b) || 0);
    const passes = new Map<string, JobId>();
    const timed = this.hasTimestamps;
    if (timed) {
      this.recorder.sink = passes;
      this.recorder.currentJob = BASELINE_ID;
    }
    try {
      for (const layer of sorted) layer.render(this.renderer, layer.target, timeSec, this.repeatsFor(layer), this.pressureValue);
    } finally {
      this.recorder.currentJob = null;
      this.recorder.sink = null;
    }
    if (timed && passes.size > 0) this.collectTimestamps(passes, ++this.baselineFrame);
  }

  private baselineFrame = 0;

  /** GPU time of a recent whole baseline frame, from timestamp queries; null when not timed. */
  get baselineGpuMs(): number | null {
    return this.hasTimestamps ? (this.latestMs.get(BASELINE_ID) ?? null) : null;
  }

  /** Precompiles every layer that supports it; errors are ignored (render compiles too). */
  async compileLayers(layers: readonly ThreeLayer[]): Promise<void> {
    for (const layer of layers) {
      try {
        await layer.compile?.(this.renderer);
      } catch {
        /* first render compiles synchronously instead */
      }
    }
  }

  /** Resolves once the GPU has finished all work submitted so far. */
  async gpuIdle(): Promise<void> {
    const device = this.backend.device;
    if (device) {
      await device.queue.onSubmittedWorkDone();
      return;
    }
    const gl = this.backend.gl;
    if (gl) await glFence(gl);
  }

  async runBatch(batch: readonly PCB[], frame: number): Promise<BatchResult> {
    const timeSec = this.clock();
    this.beforeBatch?.(timeSec, frame);

    const passes = new Map<string, JobId>();
    const cpuMs = new Map<JobId, number>();
    const start = globalThis.performance.now();
    this.recorder.sink = passes;
    this.recorder.drew.clear();
    try {
      for (const job of ordered(batch)) {
        const layer = job.handle as ThreeLayer;
        this.recorder.currentJob = job.id;
        const t0 = globalThis.performance.now();
        layer.render(this.renderer, layer.target, timeSec, this.repeatsFor(layer), this.pressureValue);
        cpuMs.set(job.id, globalThis.performance.now() - t0);
      }
    } finally {
      this.recorder.currentJob = null;
      this.recorder.sink = null;
    }

    // Timestamps are read in the background and never hold the batch up:
    // waiting for the readback (a buffer map) kept batches "on the GPU" for
    // two or three display frames, so the scheduler deferred whole frames and
    // the scene stuttered. The batch is done when the GPU is done; per-job
    // times come from the newest readback, usually a frame or two old, which
    // is fine for the scheduler's moving-average cost estimates.
    if (this.hasTimestamps && passes.size > 0) this.collectTimestamps(passes, frame);
    // With GPU timestamps the costs do not depend on when this promise
    // resolves, so the batch is released as soon as it is submitted and its
    // jobs are free again next frame. The GPU is held back the same way a
    // plain render loop holds it back: busy() stays true while two frames of
    // work are still queued, and the scheduler submits nothing that frame.
    // (Waiting for completion inside the batch kept jobs from running in
    // back-to-back frames on Safari, where "work done" lands late, and let
    // three frames of work pile up on the GPU.) Without timestamps the wall
    // clock is the cost, so the batch still waits for its own work.
    if (this.hasTimestamps) {
      this.gpuQueued++;
      this.gpuIdle()
        .catch(() => {})
        .finally(() => this.gpuQueued--);
    } else {
      await this.gpuIdle();
    }
    const wallMs = globalThis.performance.now() - start;

    // A job that drew passes costs its GPU time; a job that drew nothing (CPU
    // work such as building geometry) costs the CPU time it took. Without GPU
    // timing for every job that drew, the batch falls back to the wall clock.
    const drew = new Set(this.recorder.drew);
    let perJobMs: Map<JobId, number> | null = new Map();
    let total = 0;
    for (const j of batch) {
      // A pass with no readback yet keeps its current estimate.
      const ms = drew.has(j.id) ? (this.hasTimestamps ? (this.latestMs.get(j.id) ?? j.costEstMs) : undefined) : cpuMs.get(j.id);
      if (ms === undefined) {
        perJobMs = null;
        break;
      }
      perJobMs.set(j.id, ms);
      total += ms;
    }
    let gpu: number | null = this.hasTimestamps ? 0 : null;
    for (const id of drew) {
      const ms = this.latestMs.get(id);
      if (gpu === null || ms === undefined) {
        gpu = null;
        break;
      }
      gpu += ms;
    }
    this.lastGpuMs = gpu;
    const result: BatchResult = perJobMs ? { frame, perJobMs, totalMs: total } : { frame, perJobMs: null, totalMs: wallMs };
    this.lastTiming = perJobMs ? 'timestamp' : 'wallclock';
    this.lastResult = result;
    return result;
  }

  /** Batches sent to the GPU and not finished yet (timestamp path only). */
  private gpuQueued = 0;

  /** True while two frames of work are still on the GPU: the scheduler waits a frame. */
  busy(): boolean {
    return this.gpuQueued >= 2;
  }

  /** Newest GPU time per job, from the last timestamp readback that covered it. */
  private readonly latestMs = new Map<JobId, number>();
  private collecting = false;
  private readbackToken = 0;
  /**
   * What happened to timestamp readbacks so far, for the benchmark to explain
   * a missing GPU time: started, settled, given up (stalled), failed, passes
   * the pool had no result for (missing), results thrown out as nonsense (bad),
   * and frames that produced a time.
   */
  readonly readback = { started: 0, done: 0, stalled: 0, errors: 0, noPool: 0, missing: 0, bad: 0, frames: 0 };
  /** End of the newest timed frame on the GPU clock, per kind of frame. */
  private readonly lastEnd: Record<'base' | 'sched', number | null> = { base: null, sched: null };
  /** Plain sum of the newest frame's pass times, before the overlap fix (for comparison). */
  latestSummedMs: number | null = null;
  /** Passes not read yet: timestamp uid -> job and the frame it ran in. */
  private unread = new Map<string, { id: JobId; frame: number }>();

  /**
   * Starts one timestamp readback unless one is already running. Passes of
   * batches that start while it runs wait for the next readback.
   */
  private collectTimestamps(passes: Map<string, JobId>, frame: number): void {
    for (const [uid, id] of passes) this.unread.set(uid, { id, frame });
    if (this.collecting) return;
    this.collecting = true;
    const token = ++this.readbackToken;
    this.readback.started++;
    const wanted = this.unread;
    this.unread = new Map();
    // A readback that never settles (a query result that never shows up, seen
    // with WebGL timer queries on a busy GPU) would stop every later readback.
    // Give up on it after a while and start fresh with the next batch.
    const stall = setTimeout(() => {
      if (this.readbackToken !== token) return;
      this.readback.stalled++;
      this.readbackToken++;
      this.collecting = false;
    }, READBACK_GIVE_UP_MS);
    void this.renderer
      .resolveTimestampsAsync('render')
      .then(() => {
        if (this.readbackToken !== token) return;
        this.readback.done++;
        // Read right away: the pool replaces its uid map on the next resolve.
        const pool = this.backend.timestampQueryPool?.['render'];
        if (!pool) {
          this.readback.noPool++;
          return;
        }
        const spans = tapSpans(pool);
        // Group the passes by batch (baseline frames and scheduler frames apart),
        // and drop a batch if any pass of it is missing.
        const batches = new Map<string, { base: boolean; frame: number; passes: PassTime<JobId>[]; broken: boolean }>();
        for (const [uid, { id, frame: f }] of wanted) {
          const base = id === BASELINE_ID;
          const key = `${base ? 'b' : 's'}${f}`;
          let b = batches.get(key);
          if (!b) batches.set(key, (b = { base, frame: f, passes: [], broken: false }));
          if (!pool.hasTimestampQuery(uid)) {
            this.readback.missing++;
            b.broken = true;
            continue;
          }
          // Some drivers (seen in software WebGL on phones) hand back a
          // wrapped 64-bit counter: a pass of 2^64 ns. Drop the whole batch.
          const raw = pool.getTimestamp(uid);
          if (!sane(raw)) {
            this.readback.bad++;
            b.broken = true;
            continue;
          }
          const span = spans?.get(uid);
          b.passes.push(span ? { id, ms: raw, start: span[0], end: span[1] } : { id, ms: raw });
        }
        const sorted = [...batches.values()].filter(b => !b.broken && b.passes.length > 0).sort((a, b) => a.frame - b.frame);
        for (const b of sorted) {
          const kind = b.base ? 'base' : 'sched';
          const t = frameGpuTime(b.passes, this.lastEnd[kind]);
          if (![...t.perJob.values()].every(sane)) {
            this.readback.bad++;
            continue;
          }
          this.readback.frames++;
          if (t.end !== null) this.lastEnd[kind] = t.end;
          for (const [id, ms] of t.perJob) this.latestMs.set(id, ms);
          this.latestSummedMs = t.summedMs;
        }
      })
      .catch(() => {
        /* timing is optional: the wall clock covers for it */
        if (this.readbackToken === token) this.readback.errors++;
      })
      .finally(() => {
        clearTimeout(stall);
        if (this.readbackToken === token) this.collecting = false;
      });
  }
}

/** How long a timestamp readback may take before the adapter gives up on it. */
const READBACK_GIVE_UP_MS = 2000;

/** A pass time we can believe: finite, not negative, under a second. */
function sane(ms: number): boolean {
  return Number.isFinite(ms) && ms >= 0 && ms < 1000;
}
