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

const BUDGET_MS = 16;
/** How long each step of the scene start-up may take before we give up on it. */
const ADAPTER_TIMEOUT_MS = 6000;
const SCENE_TIMEOUT_MS = 20000;
const FIRST_BATCH_TIMEOUT_MS = 6000;

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const panel = document.querySelector<HTMLElement>('#dashboard')!;
const note = document.querySelector<HTMLElement>('#note')!;
const modeLine = document.querySelector<HTMLElement>('#mode')!;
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

/** Phones and tablets get a lighter scene: no MSAA, fewer blades. */
function sceneOptions() {
  const small = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 700;
  return small ? { msaa: 0, grassCount: 12000, maxPixelRatio: 1 } : {};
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
  canvas.hidden = false;
  const demo = await withTimeout(
    createDemo(canvas, { ...sceneOptions(), forceWebGL: !webgpu, staleness: name => (sched ? staleness(sched)(name) : 0) }),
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
  const live = run(liveSched, x => demo.setPressure(x));
  modeLine.textContent = `${demo.adapter.backendName}, timed with ${demo.adapter.hasTimestamps ? 'GPU timer queries' : 'the wall clock'}`;
  Object.assign(globalThis, { frameslice: { sched: liveSched, demo } });

  // A GPU error after the switch: stop the scene and go back to the simulation.
  const watch = setInterval(() => {
    if (!gpuError) return;
    clearInterval(watch);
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
