/**
 * ?worker=1: the scene, the scheduler and the frame loop run here, on a
 * separate OS thread, drawing into an OffscreenCanvas the page handed over.
 * The page keeps only the dashboard. About 10 times a second this thread
 * posts a snapshot of the scheduler for the dashboard to draw.
 */
import type { TransitionEvent } from '@frameslice/core';
import { defaultPolicies } from '@frameslice/dashboard';
import { autoQuality, message, runBench, startScene, type SceneRun } from './live';
import type { FromWorker, PcbData, ToWorker } from './protocol';

/** Rows of the trace sent with each snapshot: the Gantt chart shows the last 120 frames. */
const TRACE_SENT = 130;
const SNAPSHOT_MS = 100;

const scope = self as unknown as {
  postMessage(m: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};
const post = (m: FromWorker) => scope.postMessage(m);

let run: SceneRun | null = null;
let qualityLowered = false;
let benching = false;
const transitions: TransitionEvent[] = [];
/** Messages that arrive while the scene is still starting. */
const queued: ToWorker[] = [];

function snapshot(r: SceneRun): void {
  const s = r.sched;
  const jobs: PcbData[] = s.getJobs().map(j => ({ ...j, handle: null }));
  post({
    type: 'snapshot',
    jobs,
    trace: s.getTrace().slice(-TRACE_SENT),
    transitions: transitions.splice(0),
    metrics: s.metrics(),
    budgetMs: s.frameBudgetMs,
    policyName: s.policy.name,
    stats: r.stats(),
    quality: r.demo.quality.name,
    qualityLowered,
  });
}

function handle(r: SceneRun, m: ToWorker): void {
  switch (m.type) {
    case 'resize':
      r.demo.resize(m.width, m.height);
      break;
    case 'pressure':
      r.demo.setPressure(m.x);
      break;
    case 'budget':
      r.sched.frameBudgetMs = m.ms;
      break;
    case 'policy': {
      const make = Object.values(defaultPolicies()).find(f => f().name === m.name);
      if (make) r.sched.policy = make();
      break;
    }
    case 'resetStats':
      r.sched.resetStats();
      break;
    case 'init':
      break;
  }
}

async function start(m: Extract<ToWorker, { type: 'init' }>): Promise<void> {
  try {
    run = await startScene(m.canvas, {
      quality: m.quality,
      forceWebGL: m.forceWebGL,
      mode: m.mode,
      devicePixelRatio: m.devicePixelRatio,
      cssSize: { width: m.width, height: m.height },
    });
  } catch (err) {
    post({ type: 'error', message: message(err), stage: 'start' });
    return;
  }
  const r = run;
  for (const q of queued.splice(0)) handle(r, q);
  r.sched.on('transition', t => {
    transitions.push(t);
    if (transitions.length > 2000) transitions.splice(0, transitions.length - 2000);
  });
  post({ type: 'ready', backend: r.demo.adapter.backendName, hasTimestamps: r.demo.adapter.hasTimestamps });
  snapshot(r);
  const timer = setInterval(() => {
    if (r.gpuError) {
      clearInterval(timer);
      post({ type: 'error', message: r.gpuError, stage: 'running' });
      r.stop();
      run = null;
      return;
    }
    snapshot(r);
  }, SNAPSHOT_MS);
  if (m.autoQuality) autoQuality(r, () => benching, () => (qualityLowered = true));
  if (m.bench) {
    benching = true;
    const rows = await runBench(r);
    benching = false;
    post({ type: 'bench', rows, backend: r.demo.adapter.backendName, quality: r.demo.quality.name });
  }
}

scope.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') void start(m);
  else if (run) handle(run, m);
  else queued.push(m);
};
