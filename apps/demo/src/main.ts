/**
 * Demo entry. Wires the three parts together:
 *   scheduler core (@frameslice/core)  ->  decides which jobs run each frame
 *   adapter (Three.js or fake)          ->  runs the chosen batch on the GPU
 *   dashboard (@frameslice/dashboard)   ->  shows PCBs, Gantt and metrics live
 *
 * Without WebGPU (or with ?sim in the URL) the same jobs run on the fake
 * adapter, so the scheduler and dashboard still work and only the 3D view is
 * replaced by an explanation.
 */
import { PriorityAging, Scheduler, type JobSpec } from '@frameslice/core';
import { FakeAdapter, type FakeJob } from '@frameslice/adapter-fake';
import { mount } from '@frameslice/dashboard';
import { JOB_COLORS, JOB_COST_HINTS, JOB_NAMES, JOB_PRIORITIES } from './scene/plan';

const BUDGET_MS = 16;

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const panel = document.querySelector<HTMLElement>('#dashboard')!;
const fallback = document.querySelector<HTMLElement>('#fallback')!;
const modeChip = document.querySelector<HTMLElement>('#mode')!;
const params = new URLSearchParams(location.search);

let frame = 0;

function startLoop(sched: Scheduler, onFrame?: () => void): void {
  const loop = () => {
    // One scheduling decision per display frame. tick() never waits for the
    // GPU: it submits and returns, and defers if two batches are in flight.
    frame = sched.tick().frame;
    onFrame?.();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

function staleness(sched: Scheduler) {
  return (name: string): number => {
    const job = sched.getJob(name);
    if (!job || job.lastServedFrame < 0) return 0;
    return frame - job.lastServedFrame;
  };
}

function showFallback(reason: string): void {
  fallback.hidden = false;
  fallback.innerHTML = `
    <div class="card">
      <h2>The 3D view needs WebGPU</h2>
      <p>${reason}</p>
      <p>Open this page in a recent Chrome or Edge on desktop, or Safari 26 or later.
      On Linux, Chrome may need <code>chrome://flags/#enable-unsafe-webgpu</code>.</p>
      <p>Meanwhile the scheduler is running the same six jobs on a simulated GPU,
      so the dashboard on the right is live: switch policies, squeeze the budget
      and watch who gets starved.</p>
    </div>`;
}

async function runLive(): Promise<void> {
  const { createDemo } = await import('./scene');
  let sched: Scheduler | null = null;
  const demo = await createDemo(canvas, {
    staleness: name => (sched ? staleness(sched)(name) : 0),
  });
  sched = new Scheduler({ policy: new PriorityAging(), adapter: demo.adapter, frameBudgetMs: BUDGET_MS });
  for (const job of demo.jobs) sched.register(job);

  const resize = () => demo.resize(canvas.clientWidth, canvas.clientHeight);
  new ResizeObserver(resize).observe(canvas);
  resize();

  mount(panel, sched, { pressure: 1, onPressure: x => demo.setPressure(x) });
  sched.on('error', e => console.error('[frameslice] batch failed', e));
  modeChip.textContent = demo.adapter.hasTimestamps ? 'WebGPU, GPU timestamps' : 'WebGPU, wall-clock timing';
  modeChip.classList.add('live');
  startLoop(sched);
  Object.assign(globalThis, { frameslice: { sched, demo } });
}

function runSimulated(reason: string): void {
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
  mount(panel, sched, { pressure: 1, onPressure: x => (adapter.pressure = x) });
  showFallback(reason);
  canvas.hidden = true;
  modeChip.textContent = 'Simulated GPU';
  modeChip.classList.add('sim');
  startLoop(sched);
  Object.assign(globalThis, { frameslice: { sched, adapter } });
}

async function main(): Promise<void> {
  if (params.has('sim')) return runSimulated('Simulated mode was chosen with ?sim in the address.');
  const { isWebGPUAvailable } = await import('@frameslice/adapter-three');
  if (!(await isWebGPUAvailable())) {
    return runSimulated('This browser does not offer WebGPU, or no GPU adapter was found.');
  }
  try {
    await runLive();
  } catch (err) {
    console.error('[frameslice] WebGPU setup failed, falling back to simulation', err);
    panel.replaceChildren();
    canvas.hidden = false;
    runSimulated('WebGPU started but the scene could not be set up on this device.');
  }
}

void main();
