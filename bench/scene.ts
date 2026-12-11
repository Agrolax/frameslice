import { Scheduler, type Policy } from '@frameslice/core';
import { FakeAdapter, type FakeJob } from '@frameslice/adapter-fake';

/**
 * The five-job landscape scene used by tests and the Node benchmark.
 * Costs are rough guesses for a mid-range laptop GPU; the real numbers come
 * from the Three.js adapter later. Clouds read the sky, so they depend on it.
 */
export const SCENE: { name: string; priority: number; deps?: string[]; job: FakeJob }[] = [
  { name: 'sky', priority: 5, job: { meanMs: 1 } },
  { name: 'sea', priority: 4, job: { meanMs: 6 } },
  { name: 'land', priority: 3, job: { meanMs: 3 } },
  { name: 'clouds', priority: 2, deps: ['sky'], job: { meanMs: 2 } },
  { name: 'grass', priority: 1, job: { meanMs: 2 } },
];

/** Sum of the scene's mean costs: the budget at which nothing has to be skipped. */
export const SCENE_COST_MS = SCENE.reduce((a, j) => a + j.job.meanMs, 0);

export function buildScene(policy: Policy, frameBudgetMs: number, seed = 42, pressure = 1) {
  const adapter = new FakeAdapter({ seed, pressure });
  const sched = new Scheduler({ policy, adapter, frameBudgetMs, now: () => 0 });
  for (const s of SCENE) {
    sched.register({ name: s.name, priority: s.priority, deps: s.deps ?? [], costHintMs: s.job.meanMs, handle: s.job });
  }
  return { sched, adapter };
}

/** Runs n frames, waiting for each batch so results are deterministic. */
export async function runFrames(sched: Scheduler, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    sched.tick();
    await sched.idle();
  }
  sched.settleNow();
}
