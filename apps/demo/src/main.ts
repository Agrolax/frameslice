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
 *
 * Where the scene runs:
 *   ?worker=0 (default)  on the page's main thread, next to the dashboard (live.ts)
 *   ?worker=1            in a Web Worker on an OffscreenCanvas (worker.ts); the
 *                        page keeps only the dashboard, fed by SchedulerMirror
 */
import { PriorityAging, Scheduler, type JobSpec } from '@frameslice/core';
import { FakeAdapter, type FakeJob } from '@frameslice/adapter-fake';
import { mount, type DashboardHandle } from '@frameslice/dashboard';
import { attachControls } from './controls';
import { BURSTY, JOB_COLORS, JOB_COST_HINTS, JOB_NAMES, JOB_PRIORITIES } from './scene/plan';
import { QUALITY_ORDER, isQualityName, type QualityName } from './scene/quality';
import {
  SceneStartError,
  ADAPTER_TIMEOUT_MS,
  BUDGET_MS,
  FIRST_BATCH_TIMEOUT_MS,
  Meter,
  SCENE_TIMEOUT_MS,
  autoQuality,
  message,
  runBench,
  startScene,
  type BenchRow,
  type LoopMode,
  type Stats,
} from './live';
import { SchedulerMirror } from './mirror';
import type { FromWorker, Snapshot, ToWorker } from './protocol';

let canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const panel = document.querySelector<HTMLElement>('#dashboard')!;
const note = document.querySelector<HTMLElement>('#note')!;
const modeLine = document.querySelector<HTMLElement>('#mode')!;
const statsLine = document.querySelector<HTMLElement>('#stats')!;
const qualityLine = document.querySelector<HTMLElement>('#quality')!;
const threadLine = document.querySelector<HTMLElement>('#thread')!;
const params = new URLSearchParams(location.search);

const wantWorker = params.get('worker') === '1';
const canWorker = typeof canvas.transferControlToOffscreen === 'function' && typeof Worker === 'function';
const loopMode: LoopMode = params.get('mode') === 'baseline' ? 'baseline' : 'scheduled';
const benching = params.has('bench');

// ---------------------------------------------------------------- simulation

/** The simulated scheduler, its dashboard and its frame loop, stopped as a unit. */
interface Running {
  stop(): void;
}

function startSimulated(): Running {
  const adapter = new FakeAdapter({ seed: 7 });
  const sched = new Scheduler({ policy: new PriorityAging(), adapter, frameBudgetMs: BUDGET_MS });
  // The CPU jobs have work in bursts, as when the jeep drives into new ground.
  const burst = (phase: number) => () => Math.sin(performance.now() / 1300 + phase) > 0.1;
  const jobs: JobSpec<FakeJob>[] = JOB_NAMES.map((name, i) => ({
    name,
    priority: JOB_PRIORITIES[name],
    costHintMs: JOB_COST_HINTS[name],
    color: JOB_COLORS[name],
    handle: { meanMs: JOB_COST_HINTS[name] },
    ...(BURSTY.has(name) ? { hasWork: burst(i * 1.7) } : {}),
  }));
  jobs.push({
    name: 'draw',
    mandatory: true,
    costHintMs: JOB_COST_HINTS.draw,
    color: JOB_COLORS.draw,
    handle: { meanMs: JOB_COST_HINTS.draw },
  });
  for (const job of jobs) sched.register(job);
  Object.assign(globalThis, { frameslice: { sched, adapter } });

  let dash: DashboardHandle | null = mount(panel, sched, { pressure: 1, onPressure: x => (adapter.pressure = x) });
  let stopped = false;
  const loop = () => {
    if (stopped) return;
    sched.tick();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return {
    stop() {
      stopped = true;
      dash?.destroy();
      dash = null;
      panel.replaceChildren();
    },
  };
}

// ---------------------------------------------------------------- notes and header

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function showNote(title: string, body: string, detail?: string): void {
  canvas.hidden = true;
  note.hidden = false;
  note.classList.remove('corner');
  note.innerHTML = `
    <div class="note">
      <h2>${title}</h2>
      ${body}
      ${detail ? `<p class="detail">What the browser said: <code>${escapeHtml(detail)}</code></p>` : ''}
    </div>`;
}

const SIM_TEXT = `
  <p>The scheduler panel is still live. It runs the same eight jobs on a
  simulated GPU (the CPU jobs get work in bursts, as if the jeep were driving), so you can switch policies, squeeze the budget and see which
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
  statsLine.hidden = true;
  qualityLine.hidden = true;
}

/** This page's address with one parameter changed. */
function withParam(key: string, value: string): string {
  const p = new URLSearchParams(location.search);
  p.set(key, value);
  return `?${p}`;
}

function linkRow(line: HTMLElement, label: string, key: string, options: [string, string][], current: string): void {
  line.hidden = false;
  line.replaceChildren(document.createTextNode(label));
  for (const [value, text] of options) {
    const a = document.createElement('a');
    a.href = withParam(key, value);
    a.textContent = text;
    if (value === current) a.setAttribute('aria-current', 'true');
    line.append(a);
  }
}

function showQuality(current: QualityName, lowered: boolean): void {
  linkRow(
    qualityLine,
    lowered ? 'Quality (lowered to keep up):' : 'Quality:',
    'quality',
    QUALITY_ORDER.map(q => [q, q]),
    current,
  );
}

function showThread(inWorker: boolean): void {
  linkRow(threadLine, 'Scene runs on:', 'worker', [['0', 'main thread'], ['1', 'worker']], inWorker ? '1' : '0');
}

/**
 * The header's numbers. `sceneMs` is the frame loop's own time on whichever
 * thread runs the scene; `mainMs` is everything the page's main thread spent
 * per frame (the loop too, when the scene runs there).
 */
function showStats(s: Stats, mainMs: number, inWorker: boolean): void {
  if (s.fps <= 0) return;
  const gpu = s.gpuMs === null ? 'GPU not timed' : `GPU ${s.gpuMs.toFixed(1)} ms`;
  const threads = inWorker
    ? `worker thread ${s.cpuMs.toFixed(1)} ms · main thread ${mainMs.toFixed(1)} ms`
    : `main thread ${mainMs.toFixed(1)} ms`;
  statsLine.hidden = false;
  statsLine.textContent = `${Math.round(s.fps)} fps, slowest frames ${s.p95Ms.toFixed(0)} ms · ${threads} · ${gpu}`;
}

function backendLine(backend: string, timestamps: boolean): string {
  return loopMode === 'baseline'
    ? `${backend}, no scheduler`
    : `${backend}, timed with ${timestamps ? 'GPU timer queries' : 'the wall clock'}`;
}

function showBaselinePanel(): void {
  panel.innerHTML = `<div class="note baseline-note"><h2>No scheduler</h2>
    <p>This is the baseline: every job renders every frame, in the same render
    targets, with no scheduler and no GPU timing. Compare its frame rate with
    the normal page, or open <code>?bench</code> to measure both.</p></div>`;
}

function showBenchRunning(): void {
  showNote('Measuring…', '<p>About 35 seconds. Keep this tab in front.</p>');
  canvas.hidden = false;
  note.classList.add('corner');
}

function showBenchTable(rows: BenchRow[], backend: string, quality: string, inWorker: boolean): void {
  console.table(rows);
  const cells = rows
    .map(
      r => `<tr><td>${r.mode === 'baseline' ? 'No scheduler' : 'Scheduler'}</td><td>×${r.pressure}</td>
        <td>${r.fps.toFixed(0)}</td><td>${r.p95Ms.toFixed(1)}</td><td>${r.cpuMs.toFixed(1)}</td>
        <td>${r.skipped === null ? '–' : `${Math.round(r.skipped * 100)}%`}</td></tr>`,
    )
    .join('');
  showNote(
    'Benchmark',
    `<p>${backend}, ${quality} quality, 16 ms budget, scene on the ${inWorker ? 'worker thread' : 'main thread'}.</p>
     <table class="bench"><thead><tr><th>Run</th><th>Pressure</th><th>fps</th><th>Slowest frames, ms</th>
     <th>Scene thread, ms</th><th>Work left out</th></tr></thead><tbody>${cells}</tbody></table>
     <p>Reload the page to go back to the scene.</p>`,
  );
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

/** Frame rate of the page's own main thread, to turn "ms per second" into "ms per frame". */
function pageMeter(): Meter {
  const m = new Meter();
  const loop = (now: number) => {
    m.frame(now, 0);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return m;
}

// ---------------------------------------------------------------- scene on the main thread

/** What a running scene (main thread or worker) gives back to the page. */
interface Live {
  backend: string;
  stop(): void;
}

/** Called once when a running scene breaks. `webgpu`: it was running on WebGPU. */
type OnFault = (reason: string, webgpu: boolean) => void;

/**
 * A canvas can hold one kind of context for its whole life, and a transferred
 * canvas is gone for good, so every restart gets a fresh <canvas>.
 */
function freshCanvas(): void {
  const next = canvas.cloneNode(false) as HTMLCanvasElement;
  canvas.replaceWith(next);
  canvas = next;
}

async function tryMainThread(sim: Running, forceWebGL: boolean, onFault: OnFault): Promise<Live> {
  canvas.hidden = false;
  const r = await startScene(canvas, {
    quality: startQuality(),
    forceWebGL,
    mode: loopMode,
    cssSize: { width: canvas.clientWidth, height: canvas.clientHeight },
  });
  const sceneCanvas = canvas;
  const resize = new ResizeObserver(() => r.demo.resize(sceneCanvas.clientWidth, sceneCanvas.clientHeight));
  resize.observe(sceneCanvas);
  const stopControls = attachControls(sceneCanvas, { input: i => r.demo.setInput(i), autopilot: on => r.demo.setAutopilot(on) });

  sim.stop();
  note.hidden = true;
  const dash = loopMode === 'scheduled' ? mount(panel, r.sched, { pressure: 1, onPressure: x => r.demo.setPressure(x) }) : null;
  if (!dash) showBaselinePanel();
  modeLine.textContent = backendLine(r.demo.adapter.backendName, r.demo.adapter.hasTimestamps);
  showQuality(r.demo.quality.name, false);
  const statsTimer = setInterval(() => {
    const s = r.stats();
    const dashMs = dash && s.fps > 0 ? dash.workMsPerSecond() / s.fps : 0;
    showStats(s, s.cpuMs + dashMs, false);
  }, 500);
  const stopAuto = pinnedQuality ? () => {} : autoQuality(r, () => benching, q => showQuality(q, true));
  Object.assign(globalThis, { frameslice: { sched: r.sched, demo: r.demo, run: r } });
  if (benching) {
    showBenchRunning();
    void runBench(r).then(rows => showBenchTable(rows, r.demo.adapter.backendName, r.demo.quality.name, false));
  }

  let stopped = false;
  const live: Live = {
    backend: r.backend,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(watch);
      clearInterval(statsTimer);
      stopAuto();
      stopControls();
      resize.disconnect();
      dash?.destroy();
      panel.replaceChildren();
      r.stop();
    },
  };
  const watch = setInterval(() => {
    if (!r.fault) return;
    const reason = r.fault;
    live.stop();
    onFault(reason, r.backend === 'WebGPU');
  }, 500);
  return live;
}

// ---------------------------------------------------------------- scene in a worker

/** Longest the worker may take from start to its first snapshot. */
const WORKER_START_MS = ADAPTER_TIMEOUT_MS + SCENE_TIMEOUT_MS + FIRST_BATCH_TIMEOUT_MS;
/** A running worker that sends no snapshot for this long counts as stuck. */
const WORKER_SILENT_MS = 5000;

async function tryWorker(sim: Running, forceWebGL: boolean, onFault: OnFault): Promise<Live> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const post = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
  canvas.hidden = false;
  const sceneCanvas = canvas;
  const offscreen = canvas.transferControlToOffscreen();
  post(
    {
      type: 'init',
      canvas: offscreen,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      quality: startQuality(),
      autoQuality: !pinnedQuality,
      forceWebGL,
      mode: loopMode,
      bench: benching,
    },
    [offscreen],
  );

  // Wait for the worker's first snapshot, which means one batch came back from the GPU.
  let backend = '';
  let timestamps = false;
  const first = await new Promise<Snapshot>((resolve, reject) => {
    const t = setTimeout(
      () => reject(new SceneStartError(`The worker took longer than ${WORKER_START_MS / 1000} s to start the scene`, !forceWebGL)),
      WORKER_START_MS,
    );
    worker.onerror = e => (clearTimeout(t), reject(new SceneStartError(e.message || 'The worker script failed to load', false)));
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      if (m.type === 'ready') {
        backend = m.backend;
        timestamps = m.hasTimestamps;
      } else if (m.type === 'snapshot') {
        clearTimeout(t);
        resolve(m);
      } else if (m.type === 'error') {
        clearTimeout(t);
        reject(new SceneStartError(m.message, m.webgpu));
      }
    };
  }).catch(err => {
    worker.terminate();
    throw err;
  });

  sim.stop();
  note.hidden = true;
  const mirror = new SchedulerMirror(post, first.budgetMs, first.policyName);
  mirror.apply(first);
  const dash = loopMode === 'scheduled' ? mount(panel, mirror, { pressure: 1, onPressure: x => post({ type: 'pressure', x }) }) : null;
  if (!dash) showBaselinePanel();
  modeLine.textContent = `${backendLine(backend, timestamps)}, in a worker`;
  showQuality(first.quality, first.qualityLowered);
  const resize = new ResizeObserver(() =>
    post({ type: 'resize', width: sceneCanvas.clientWidth, height: sceneCanvas.clientHeight }),
  );
  resize.observe(sceneCanvas);
  const stopControls = attachControls(sceneCanvas, {
    input: input => post({ type: 'drive', input }),
    autopilot: on => post({ type: 'autopilot', on }),
  });
  if (benching) showBenchRunning();

  // Main-thread time spent taking in snapshots, per second (snapshots arrive ~10 times a second).
  const applied: { t: number; ms: number }[] = [];
  const page = pageMeter();
  let last = first;
  let lastSeen = performance.now();
  let stopped = false;
  const live: Live = {
    backend,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(statsTimer);
      stopControls();
      resize.disconnect();
      worker.terminate();
      dash?.destroy();
      panel.replaceChildren();
    },
  };
  const fail = (reason: string, webgpu: boolean) => {
    if (stopped) return;
    live.stop();
    onFault(reason, webgpu);
  };
  // An uncaught error inside the worker no longer ends the scene by itself:
  // the worker's frame loop survives it, and only a fault report or silence does.
  worker.onerror = e => {
    e.preventDefault();
    console.warn('[frameslice] worker error', e.message);
  };
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    lastSeen = performance.now();
    if (m.type === 'snapshot') {
      const t0 = performance.now();
      mirror.apply(m);
      const t1 = performance.now();
      applied.push({ t: t1, ms: t1 - t0 });
      while (applied.length > 0 && applied[0]!.t < t1 - 2000) applied.shift();
      if (m.quality !== last.quality || m.qualityLowered !== last.qualityLowered) showQuality(m.quality, m.qualityLowered);
      last = m;
    } else if (m.type === 'bench') {
      showBenchTable(m.rows, m.backend, m.quality, true);
    } else if (m.type === 'error') {
      fail(m.message, m.webgpu);
    }
  };
  const statsTimer = setInterval(() => {
    // Background tabs throttle timers, so silence only counts while the page is visible.
    if (document.visibilityState === 'visible' && performance.now() - lastSeen > WORKER_SILENT_MS) {
      fail(`The worker sent nothing for ${WORKER_SILENT_MS / 1000} s`, backend === 'WebGPU');
      return;
    }
    const perSecond = applied.reduce((a, w) => a + w.ms, 0) / 2 + (dash?.workMsPerSecond() ?? 0);
    const fps = page.fps || 60;
    showStats(last.stats, perSecond / fps, true);
  }, 500);
  document.addEventListener('visibilitychange', () => (lastSeen = performance.now()));
  Object.assign(globalThis, { frameslice: { mirror, worker } });
  return live;
}

// ---------------------------------------------------------------- start and fall back

const inWorker = wantWorker && canWorker;
/**
 * Renderer order: WebGPU, then WebGL 2 with the full scene, then the
 * simulated GPU. Each step down happens at start-up (WebGPU would not start)
 * or while running (device lost, repeated GPU errors, a stuck worker).
 */
async function launch(sim: Running, forceWebGL: boolean, fellBack: string | null): Promise<void> {
  try {
    const live = await (inWorker ? tryWorker : tryMainThread)(sim, forceWebGL, (reason, webgpu) => {
      console.warn('[frameslice] the scene stopped:', reason);
      const next = startSimulated();
      freshCanvas();
      if (webgpu) {
        showNote('Switching to WebGL 2…', `<p>WebGPU stopped on this device, so the scene is restarting on WebGL 2.</p>${SIM_TEXT}`, reason);
        modeLine.textContent = 'Simulated GPU while the scene restarts';
        void launch(next, true, `WebGPU stopped (${reason})`);
      } else {
        explainNoScene('The 3D scene stopped with a GPU error on this device.', reason);
      }
    });
    if (wantWorker && !canWorker) modeLine.textContent += ' (this browser cannot run it in a worker)';
    if (fellBack) {
      modeLine.textContent += ' · fell back from WebGPU';
      modeLine.title = fellBack;
    }
    void live;
  } catch (err) {
    if (!forceWebGL && err instanceof SceneStartError && err.webgpu) {
      console.warn('[frameslice] WebGPU could not start, trying WebGL 2:', message(err));
      freshCanvas();
      return launch(sim, true, `WebGPU could not start (${message(err)})`);
    }
    console.error('[frameslice] scene setup failed, staying on the simulation', err);
    if (inWorker) {
      explainNoScene(
        `The scene could not start in a worker thread. <a href="${withParam('worker', '0')}">Try it on the main thread</a>.`,
        message(err),
      );
    } else {
      explainNoScene('Neither WebGPU nor WebGL 2 could start the scene on this device.', message(err));
    }
  }
}

async function main(): Promise<void> {
  const sim = startSimulated();
  if (params.has('sim')) {
    explainNoScene('You opened the page with <code>?sim</code>, so it skips the GPU.');
    return;
  }
  showThread(inWorker);
  showNote('Loading the 3D view…', SIM_TEXT);
  modeLine.textContent = 'Simulated GPU while the scene loads';
  await launch(sim, params.has('webgl'), null);
}

void main();
