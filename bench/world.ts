import { Scheduler, type Policy } from '@frameslice/core';
import { FakeAdapter, type FakeJob } from '@frameslice/adapter-fake';
import { JOB_COST_HINTS, JOB_NAMES, JOB_PRIORITIES } from '../apps/demo/src/scene/plan';

/**
 * The demo's Hill road jobs on the fake adapter: same names, priorities and
 * cost guesses as apps/demo/src/scene/plan.ts, so benchmark numbers describe
 * the scene that is shown on screen. Here every job always has work (the
 * worst case: the jeep driving fast into new ground).
 */
export const WORLD_COST_MS = JOB_NAMES.reduce((a, n) => a + JOB_COST_HINTS[n], 0) + JOB_COST_HINTS.draw;

export function buildWorld(policy: Policy, frameBudgetMs: number, seed = 42, pressure = 1) {
  const adapter = new FakeAdapter({ seed, pressure });
  const sched = new Scheduler({ policy, adapter, frameBudgetMs, now: () => 0 });
  for (const name of JOB_NAMES) {
    const job: FakeJob = { meanMs: JOB_COST_HINTS[name] };
    sched.register({ name, priority: JOB_PRIORITIES[name], costHintMs: job.meanMs, handle: job });
  }
  const draw: FakeJob = { meanMs: JOB_COST_HINTS.draw };
  sched.register({ name: 'draw', mandatory: true, costHintMs: draw.meanMs, handle: draw });
  return { sched, adapter };
}
