/**
 * Demo entry. Wires the three parts together:
 *   scheduler core (@frameslice/core)  ->  decides which jobs run each frame
 *   adapter (Three.js or fake)          ->  runs the chosen batch on the GPU
 *   dashboard (@frameslice/dashboard)   ->  shows PCBs, Gantt and metrics live
 *
 * The page starts on the fake adapter straight away, so the dashboard is never
 * empty. Then it starts the 3D scene in the background, on WebGPU when the
 * browser offers it and on WebGL 2 otherwise. Only once a real batch has
 * finished on the GPU does it switch the dashboard over to the live scene. If
 * anything on that path throws, hangs or reports a GPU error, the simulation
 * keeps running and the note under the scene says what went wrong.
 */
import { PriorityAging, Scheduler, type JobSpec } from '@frameslice/core';
import { FakeAdapter, type FakeJob } from '@frameslice/adapter-fake';
import { mount, type DashboardHandle } from '@frameslice/dashboard';
import { JOB_COLORS, JOB_COST_HINTS, JOB_NAMES, JOB_PRIORITIES } from './scene/plan';
import { QUALITY, QUALITY_ORDER, isQualityName, type QualityName } from './scene/quality';
import type { Demo } from './scene';

const BUDGET_MS = 16;
/** How long each step of the scene start-up may take before we give up on it. */
const ADAPTER_TIMEOUT_MS = 6000;
const SCENE_TIMEOUT_MS = 20000;
const FIRST_BATCH_TIMEOUT_MS = 6000;

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const panel = document.querySelector<HTMLElement>('#dashboard')!;
const note = document.querySelector<HTMLElement>('#note')!;
const modeLine = document.querySelector<HTMLElement>('#mode')!;
const statsLine = document.querySelector<HTMLElement>('#stats')!;
const qualityLine = document.querySelector<HTMLElement>('#quality')!;
const params = new URLSearchParams(location.search);

/** Frame number of the scheduler that ticked last. */
let frame = 0;

/** A scheduler, its dashboard and its frame loop, which can be stopped as a unit. */
interface Running {
  sched: Scheduler;
  stop(): void;
}

function run(sched: Scheduler, onPressure: (x: number) => void): Running {
  let dash: DashboardHandle | null = mount(panel, sched, { pressure: 1, onPressure });
  let stopped = false;
  const loop = () => {
    if (stopped) return;
    // One scheduling decision per display frame. tick() never waits for the
    // GPU: it submits and returns, and defers if two batches are in flight.
    frame = sched.tick().frame;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return {
    sched,
    stop() {
      stopped = true;
      dash?.destroy();
      dash = null;
      panel.replaceChildren();
    },
  };
}

function staleness(sched: Scheduler) {
  return (name: string): number => {
    const job = sched.getJob(name);
    if (!job || job.lastServedFrame < 0) return 0;
    return frame - job.lastServedFrame;
  };
}

function startSimulated(): Running {
  const adapter = new FakeAdapter({ seed: 7 });
  const sched = new Scheduler({ policy: new PriorityAging(), adapter, frameBudgetMs: BUDGET_MS });
  const jobs: JobSpec<FakeJob>[] = JOB_NAMES.map(name => ({
    name,
    priority: JOB_PRIORITIES[name],
    costHintMs: JOB_COST_HINTS[name],
    color: JOB_COLORS[name],
    handle: { meanMs: JOB_COST_HINTS[name] },
  }));
  jobs.push({
    name: 'composite',
    mandatory: true,
    costHintMs: JOB_COST_HINTS.composite,
    color: JOB_COLORS.composite,
    handle: { meanMs: JOB_COST_HINTS.composite },
  });
  for (const job of jobs) sched.register(job);
  Object.assign(globalThis, { frameslice: { sched, adapter } });
  return run(sched, x => (adapter.pressure = x));
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function showNote(title: string, body: string, detail?: string): void {
  canvas.hidden = true;
  note.hidden = false;
  note.innerHTML = `
    <div class="note">
      <h2>${title}</h2>
      ${body}
      ${detail ? `<p class="detail">What the browser said: <code>${escapeHtml(detail)}</code></p>` : ''}
    </div>`;
}

const SIM_TEXT = `
  <p>The scheduler panel is still live. It runs the same six jobs on a
  simulated GPU, so you can switch policies, squeeze the budget and see which
  jobs starve.</p>`;

function explainNoScene(reason: string, detail?: string): void {
  showNote(
    'No 3D view in this browser',
    `<p>${reason}</p>
     <p>The scene runs on WebGPU where the browser offers it and on WebGL 2
     everywhere else, so almost any browser from the last few years should show
     it. If yours doesn't, check that hardware acceleration is on in the
     browser's settings.</p>
     ${SIM_TEXT}`,
    detail,
  );
  modeLine.textContent = 'Simulated GPU';
}

/** The parts of GPUDevice used here (the WebGPU types are not installed). */
interface GpuDeviceLike extends EventTarget {
  lost?: Promise<{ message: string; reason: string }>;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms);
    p.then(
      v => (clearTimeout(t), resolve(v)),
      e => (clearTimeout(t), reject(e)),
    );
  });
}

function message(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

const qualityParam = params.get('quality');
/** Set by ?quality=low|medium|high. Then the page never changes it by itself. */
const pinnedQuality: QualityName | null = isQualityName(qualityParam) ? qualityParam : null;

/** Phones and tablets start on "low", everything else on "medium". */
function startQuality(): QualityName {
  if (pinnedQuality) return pinnedQuality;
  const small = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
  return small ? 'low' : 'medium';
}

/** Frame times and main-thread time of the frame loop, over the last ~2 seconds. */
class Meter {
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

  /** Mean main-thread time per frame spent in the loop (scheduler + encoding the GPU work). */
  get cpuMs(): number {
    return this.cpu.length ? this.cpu.reduce((a, b) => a + b, 0) / this.cpu.length : 0;
  }
}

type LoopMode = 'scheduled' | 'baseline';

/** The live scene's frame loop: the scheduler picks jobs, or (baseline) every job runs every frame. */
interface Live {
  mode: LoopMode;
  readonly meter: Meter;
  stop(): void;
}

function runLive(sched: Scheduler, demo: Demo, mode: LoopMode): Live {
  const meter = new Meter();
  const dash: DashboardHandle | null =
    mode === 'scheduled' ? mount(panel, sched, { pressure: 1, onPressure: x => demo.setPressure(x) }) : null;
  if (!dash) {
    panel.innerHTML = `<div class="note baseline-note"><h2>No scheduler</h2>
      <p>This is the baseline: every job renders every frame, in the same render
      targets, with no scheduler and no GPU timing. Compare its frame rate with
      the normal page, or open <code>?bench</code> to measure both.</p></div>`;
  }
  let stopped = false;
  const live: Live = {
    mode,
    meter,
    stop() {
      stopped = true;
      dash?.destroy();
      panel.replaceChildren();
    },
  };
  const loop = (now: number) => {
    if (stopped) return;
    const t0 = performance.now();
    if (live.mode === 'scheduled') frame = sched.tick().frame;
    else demo.renderAll();
    meter.frame(now, performance.now() - t0);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return live;
}

function showStats(live: Live, demo: Demo): void {
  const m = live.meter;
  if (m.samples < 10) return;
  const gpu =
    live.mode === 'scheduled' && demo.adapter.lastTiming === 'timestamp' && demo.adapter.lastResult
      ? `GPU ${demo.adapter.lastResult.totalMs.toFixed(1)} ms`
      : 'GPU not timed';
  statsLine.hidden = false;
  statsLine.textContent = `${Math.round(m.fps)} fps, slowest frames ${m.p95Ms.toFixed(0)} ms · main thread ${m.cpuMs.toFixed(1)} ms · ${gpu}`;
}

function showQuality(current: QualityName, auto: boolean): void {
  qualityLine.hidden = false;
  qualityLine.replaceChildren(document.createTextNode(auto ? 'Quality (lowered to keep up):' : 'Quality:'));
  for (const q of QUALITY_ORDER) {
    const a = document.createElement('a');
    const p = new URLSearchParams(location.search);
    p.set('quality', q);
    a.href = `?${p}`;
    a.textContent = q;
    if (q === current) a.setAttribute('aria-current', 'true');
    qualityLine.append(a);
  }
}

/**
 * Drops one quality tier when the page runs under 50 fps for two seconds,
 * unless the tier was set in the address.
 */
function autoQuality(live: Live, demo: Demo, busy: () => boolean): void {
  let lowered = false;
  const check = setInterval(() => {
    if (busy() || live.meter.samples < 60) return;
    const i = QUALITY_ORDER.indexOf(demo.quality.name);
    if (live.meter.fps >= 50 || i <= 0) return;
    const next = QUALITY_ORDER[i - 1]!;
    demo.setQuality(QUALITY[next]);
    live.meter.reset();
    lowered = true;
    showQuality(next, lowered);
    if (next === 'low') clearInterval(check);
  }, 2000);
}

/** Skippable jobs (all but the composite) in the live scene. */
const SKIPPABLE = JOB_NAMES.length;

interface BenchRow {
  mode: LoopMode;
  pressure: number;
  fps: number;
  p95Ms: number;
  cpuMs: number;
  /** Share of skippable jobs left out per frame, deferred frames counted as all left out. */
  skipped: number | null;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * ?bench: runs the baseline and the scheduler at pressure ×1, ×2 and ×3,
 * 4 seconds each after 1.5 seconds to settle, and shows a table.
 */
async function runBench(live: Live, demo: Demo, sched: Scheduler, setBaseline: (b: boolean) => void): Promise<void> {
  const rows: BenchRow[] = [];
  showNote('Measuring…', '<p>About 35 seconds. Keep this tab in front.</p>');
  canvas.hidden = false;
  note.classList.add('corner');
  for (const pressure of [1, 2, 3]) {
    for (const mode of ['baseline', 'scheduled'] as const) {
      live.mode = mode;
      setBaseline(mode === 'baseline');
      demo.setPressure(pressure);
      await sleep(1500);
      live.meter.reset();
      const f0 = sched.getTrace().at(-1)?.frame ?? 0;
      await sleep(4000);
      let skipped: number | null = null;
      if (mode === 'scheduled') {
        const recs = sched.getTrace().filter(r => r.frame > f0);
        const mandatory = new Set(sched.getJobs().filter(j => j.mandatory).map(j => j.id));
        const left = recs.map(r => (r.deferred ? SKIPPABLE : SKIPPABLE - r.batch.filter(id => !mandatory.has(id)).length));
        skipped = recs.length ? left.reduce((a, b) => a + b, 0) / (recs.length * SKIPPABLE) : null;
      }
      rows.push({ mode, pressure, fps: live.meter.fps, p95Ms: live.meter.p95Ms, cpuMs: live.meter.cpuMs, skipped });
    }
  }
  live.mode = 'scheduled';
  setBaseline(false);
  demo.setPressure(1);
  console.table(rows);
  const cells = rows
    .map(
      r => `<tr><td>${r.mode === 'baseline' ? 'No scheduler' : 'Scheduler'}</td><td>×${r.pressure}</td>
        <td>${r.fps.toFixed(0)}</td><td>${r.p95Ms.toFixed(1)}</td><td>${r.cpuMs.toFixed(1)}</td>
        <td>${r.skipped === null ? '–' : `${Math.round(r.skipped * 100)}%`}</td></tr>`,
    )
    .join('');
  note.classList.remove('corner');
  showNote(
    'Benchmark',
    `<p>${demo.adapter.backendName}, ${demo.quality.name} quality, 16 ms budget.</p>
     <table class="bench"><thead><tr><th>Run</th><th>Pressure</th><th>fps</th><th>Slowest frames, ms</th>
     <th>Main thread, ms</th><th>Work left out</th></tr></thead><tbody>${cells}</tbody></table>
     <p>Reload the page to go back to the scene.</p>`,
  );
}

async function tryLive(sim: Running): Promise<void> {
  const { isWebGPUAvailable } = await import('@frameslice/adapter-three');
  // Like folio-2025 and three's own examples, one WebGPURenderer covers both
  // APIs: WebGPU when the browser hands out an adapter, WebGL 2 otherwise.
  // Asking first lets us pick WebGL 2 straight away instead of waiting for
  // three to fail over, and ?webgl forces it for testing.
  const webgpu =
    !params.has('webgl') &&
    (await withTimeout(isWebGPUAvailable(), ADAPTER_TIMEOUT_MS, 'Asking for a GPU adapter').catch(() => false));

  if (!webgpu && !document.createElement('canvas').getContext('webgl2')) {
    throw new Error('This browser has neither WebGPU nor WebGL 2 turned on.');
  }

  // Errors that escape the scene code (WebGPU validation errors arrive this way).
  // On WebGL there is no device, so only these listeners and the scheduler's
  // own 'error' event catch problems.
  let gpuError: string | null = null;
  const onError = (e: ErrorEvent) => (gpuError ??= e.message);
  const onRejection = (e: PromiseRejectionEvent) => (gpuError ??= message(e.reason));
  addEventListener('error', onError);
  addEventListener('unhandledrejection', onRejection);

  const { createDemo } = await withTimeout(import('./scene'), SCENE_TIMEOUT_MS, 'Loading the scene code');
  let sched: Scheduler | null = null;
  let baseline = params.get('mode') === 'baseline';
  canvas.hidden = false;
  const demo = await withTimeout(
    createDemo(canvas, {
      quality: QUALITY[startQuality()],
      forceWebGL: !webgpu,
      staleness: name => (sched && !baseline ? staleness(sched)(name) : 0),
    }),
    SCENE_TIMEOUT_MS,
    'Setting up the 3D scene',
  );
  const device = (demo.renderer.backend as unknown as { device?: GpuDeviceLike }).device;
  device?.addEventListener('uncapturederror', e => (gpuError ??= (e as Event & { error?: { message?: string } }).error?.message ?? 'GPU error'));
  void device?.lost?.then(info => (gpuError ??= `GPU device lost: ${info.message || info.reason}`));

  sched = new Scheduler({ policy: new PriorityAging(), adapter: demo.adapter, frameBudgetMs: BUDGET_MS });
  for (const job of demo.jobs) sched.register(job);
  const resize = () => demo.resize(canvas.clientWidth, canvas.clientHeight);
  new ResizeObserver(resize).observe(canvas);
  resize();

  // Run the live scheduler on its own until one batch comes back from the GPU.
  const liveSched = sched;
  let firstBatch: () => void = () => {};
  const settled = new Promise<void>(r => (firstBatch = r));
  liveSched.on('settled', () => firstBatch());
  liveSched.on('error', e => (gpuError ??= message(e)));
  let warming = true;
  const warm = () => {
    if (!warming) return;
    frame = liveSched.tick().frame;
    requestAnimationFrame(warm);
  };
  requestAnimationFrame(warm);
  try {
    await withTimeout(settled, FIRST_BATCH_TIMEOUT_MS, 'The first frame on the GPU');
  } finally {
    warming = false;
  }
  if (gpuError) throw new Error(gpuError);

  sim.stop();
  note.hidden = true;
  const live = runLive(liveSched, demo, baseline ? 'baseline' : 'scheduled');
  modeLine.textContent = baseline
    ? `${demo.adapter.backendName}, no scheduler`
    : `${demo.adapter.backendName}, timed with ${demo.adapter.hasTimestamps ? 'GPU timer queries' : 'the wall clock'}`;
  showQuality(demo.quality.name, false);
  const statsTimer = setInterval(() => showStats(live, demo), 500);
  const benching = params.has('bench');
  if (!pinnedQuality) autoQuality(live, demo, () => benching);
  if (benching) void runBench(live, demo, liveSched, b => (baseline = b));
  Object.assign(globalThis, { frameslice: { sched: liveSched, demo, live } });

  // A GPU error after the switch: stop the scene and go back to the simulation.
  const watch = setInterval(() => {
    if (!gpuError) return;
    clearInterval(watch);
    clearInterval(statsTimer);
    statsLine.hidden = true;
    qualityLine.hidden = true;
    live.stop();
    demo.dispose();
    startSimulated();
    explainNoScene('The 3D scene stopped with a GPU error on this device.', gpuError);
  }, 1000);
}

async function main(): Promise<void> {
  const sim = startSimulated();
  if (params.has('sim')) {
    explainNoScene('You opened the page with <code>?sim</code>, so it skips the GPU.');
    return;
  }
  showNote('Loading the 3D view…', SIM_TEXT);
  modeLine.textContent = 'Simulated GPU while the scene loads';
  try {
    await tryLive(sim);
  } catch (err) {
    console.error('[frameslice] scene setup failed, staying on the simulation', err);
    explainNoScene('Neither WebGPU nor WebGL 2 could start the scene on this device.', message(err));
  }
}

void main();
