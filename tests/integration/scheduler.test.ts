import { describe, expect, it } from 'vitest';
import { FCFS, PriorityAging, RoundRobin, Scheduler, SJF, type BatchResult, type Policy } from '@frameslice/core';
import { FakeAdapter } from '@frameslice/adapter-fake';
import { buildScene, runFrames, SCENE_COST_MS } from '../../bench/scene';

const FRAMES = 300;
const served = (s: Scheduler, name: string) => s.getJob(name)!.served;

async function run(policy: Policy, budgetMs: number, seed = 42) {
  const { sched, adapter } = buildScene(policy, budgetMs, seed);
  await runFrames(sched, FRAMES);
  return { sched, adapter, m: sched.metrics() };
}

describe('with enough budget, policy does not matter', () => {
  for (const make of [() => new FCFS(), () => new SJF(), () => new RoundRobin(), () => new PriorityAging()]) {
    it(make().name, async () => {
      const { sched, m } = await run(make(), SCENE_COST_MS * 1.5);
      for (const j of sched.getJobs()) expect(j.served).toBe(FRAMES);
      expect(m.fairness).toBeCloseTo(1);
      expect(m.maxWaitFrames).toBe(0);
    });
  }
});

describe('behaviour under GPU pressure (budget 8 ms for a 14 ms scene)', () => {
  it('SJF starves the most expensive job (sea)', async () => {
    const { sched, m } = await run(new SJF(), 8);
    expect(served(sched, 'sea')).toBe(0);
    expect(m.maxWaitFrames).toBeGreaterThanOrEqual(FRAMES - 1);
  });

  it('plain priority starves the low-priority jobs', async () => {
    const { sched } = await run(new PriorityAging({ k: 0 }), 8);
    expect(served(sched, 'grass')).toBe(0);
    expect(served(sched, 'sky')).toBe(FRAMES);
  });

  it('aging fixes that starvation', async () => {
    const { sched, m } = await run(new PriorityAging({ k: 0.5 }), 8);
    for (const j of sched.getJobs()) expect(j.served).toBeGreaterThan(FRAMES / 10);
    expect(m.maxWaitFrames).toBeLessThan(10);
  });

  it('Round Robin is the fairest and keeps every wait short', async () => {
    const rr = (await run(new RoundRobin(), 8)).m;
    const sjf = (await run(new SJF(), 8)).m;
    const prio = (await run(new PriorityAging({ k: 0 }), 8)).m;
    expect(rr.fairness).toBeGreaterThan(0.9);
    expect(rr.fairness).toBeGreaterThan(sjf.fairness);
    expect(rr.fairness).toBeGreaterThan(prio.fairness);
    expect(rr.maxWaitFrames).toBeLessThanOrEqual(3);
  });

  it('FCFS shows the convoy effect: it stops at the first job that does not fit and wastes budget', async () => {
    // At 10 ms, FCFS often stops behind a job that does not fit, even when a
    // smaller job further back would have filled the gap. Round Robin skips it.
    const budget = 10;
    const use = async (p: Policy) => {
      const { adapter } = await run(p, budget);
      return {
        utilisation: adapter.log.reduce((a, b) => a + b.totalMs, 0) / (FRAMES * budget),
        earlyStops: adapter.log.filter(b => budget - b.totalMs >= 2).length,
      };
    };
    const fcfs = await use(new FCFS());
    const rr = await use(new RoundRobin());
    expect(fcfs.utilisation).toBeLessThan(rr.utilisation - 0.1);
    expect(fcfs.earlyStops).toBeGreaterThan(rr.earlyStops * 2);
  });
});

describe('scheduler mechanics', () => {
  it('runs dependencies first: clouds never run before the sky has rendered', async () => {
    const { adapter } = await run(new SJF(), 8);
    let skyRendered = false;
    for (const b of adapter.log) {
      const sky = b.jobs.indexOf('sky');
      const clouds = b.jobs.indexOf('clouds');
      if (clouds >= 0) expect(skyRendered || (sky >= 0 && sky < clouds)).toBe(true);
      if (sky >= 0) skyRendered = true;
    }
  });

  it('is deterministic for a given seed', async () => {
    const a = (await run(new RoundRobin(), 8, 7)).adapter.log;
    const b = (await run(new RoundRobin(), 8, 7)).adapter.log;
    expect(a).toEqual(b);
  });

  it('defers a frame when two batches are already in flight', () => {
    const never: Promise<BatchResult> = new Promise(() => {});
    const sched = new Scheduler({ policy: new RoundRobin(), adapter: { runBatch: () => never }, frameBudgetMs: 16, now: () => 0 });
    sched.register({ name: 'a', handle: null });
    expect(sched.tick().deferred).toBe(false);
    // 'a' is still SUBMITTED, so frame 2 submits nothing and frame 3 has room.
    sched.register({ name: 'b', handle: null });
    expect(sched.tick().deferred).toBe(false);
    expect(sched.inFlightCount).toBe(2);
    expect(sched.tick().deferred).toBe(true);
  });

  it('mandatory jobs run every frame regardless of budget', async () => {
    const adapter = new FakeAdapter({ seed: 1 });
    const sched = new Scheduler({ policy: new SJF(), adapter, frameBudgetMs: 2, now: () => 0 });
    sched.register({ name: 'composite', mandatory: true, costHintMs: 3, handle: { meanMs: 3 } });
    sched.register({ name: 'sky', costHintMs: 1, handle: { meanMs: 1 } });
    await runFrames(sched, 50);
    expect(sched.getJob('composite')!.served).toBe(50);
  });

  it('learns job costs from measurements (EMA)', async () => {
    const { sched } = await run(new RoundRobin(), 100);
    expect(sched.getJob('sea')!.costEstMs).toBeGreaterThan(5);
    expect(sched.getJob('sea')!.costEstMs).toBeLessThan(7.5);
  });

  it('splits batch time by estimates when the adapter has no per-job timing', async () => {
    const adapter = new FakeAdapter({ seed: 3, perJobTiming: false });
    const sched = new Scheduler({ policy: new RoundRobin(), adapter, frameBudgetMs: 100, now: () => 0 });
    sched.register({ name: 'x', costHintMs: 1, handle: { meanMs: 4 } });
    sched.register({ name: 'y', costHintMs: 1, handle: { meanMs: 4 } });
    await runFrames(sched, 100);
    expect(sched.getJob('x')!.costEstMs).toBeCloseTo(4, 0);
  });

  it('rejects unknown dependencies and cycles', () => {
    const s = new Scheduler({ policy: new SJF(), adapter: new FakeAdapter(), frameBudgetMs: 10 });
    s.register({ name: 'a', deps: ['ghost'], handle: { meanMs: 1 } });
    expect(() => s.tick()).toThrow(/unknown job "ghost"/);

    const c = new Scheduler({ policy: new SJF(), adapter: new FakeAdapter(), frameBudgetMs: 10 });
    c.register({ name: 'a', deps: ['b'], handle: { meanMs: 1 } });
    c.register({ name: 'b', deps: ['a'], handle: { meanMs: 1 } });
    expect(() => c.tick()).toThrow(/cycle/);
  });

  it('terminated jobs never run again', async () => {
    const { sched } = buildScene(new RoundRobin(), 100);
    await runFrames(sched, 10);
    sched.terminate('grass');
    await runFrames(sched, 10);
    expect(sched.getJob('grass')!.state).toBe('TERMINATED');
    expect(sched.getJob('grass')!.served).toBe(10);
  });
});

describe('trace cap and resetStats', () => {
  it('keeps the trace bounded and resetStats clears counters', async () => {
    const { Scheduler, RoundRobin } = await import('@frameslice/core');
    const { FakeAdapter } = await import('@frameslice/adapter-fake');
    const sched = new Scheduler({ policy: new RoundRobin(), adapter: new FakeAdapter({ seed: 1 }), frameBudgetMs: 16, traceLimit: 40, now: () => 0 });
    sched.register({ name: 'a', color: '#f80', handle: { meanMs: 1 } });
    for (let i = 0; i < 200; i++) { sched.tick(); await sched.idle(); }
    sched.settleNow();
    expect(sched.getTrace().length).toBeLessThanOrEqual(40);
    expect(sched.getJob('a')?.color).toBe('#f80');
    expect(sched.getJob('a')!.served).toBeGreaterThan(100);
    sched.resetStats();
    expect(sched.getTrace().length).toBe(0);
    expect(sched.getJob('a')!.served).toBe(0);
  });
});

describe('switching policy mid-run (dashboard does this)', () => {
  it('jobs in flight when stats are reset return to READY and keep running', async () => {
    const adapter = new FakeAdapter({ seed: 3 });
    const sched = new Scheduler({ policy: new PriorityAging(), adapter, frameBudgetMs: 16 });
    for (const name of ['a', 'b', 'c']) sched.register({ name, costHintMs: 2, handle: { meanMs: 2 } });
    sched.tick();
    sched.tick(); // two batches on the "GPU"
    sched.policy = new SJF();
    sched.resetStats(); // clears the trace while those batches are in flight
    await sched.idle();
    for (let i = 0; i < 5; i++) {
      sched.tick();
      await sched.idle();
    }
    sched.settleNow();
    for (const j of sched.getJobs()) {
      expect(j.state).toBe('READY');
      expect(j.served).toBeGreaterThanOrEqual(5);
    }
  });
});
