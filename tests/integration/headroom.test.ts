import { describe, expect, it } from 'vitest';
import { HeadroomGate, PriorityAging, Scheduler, type Adapter, type BatchResult, type PCB } from '@frameslice/core';

const T = 1000 / 60;

/** Adapter that reports every job as costing `ms`, and can say the GPU is busy. */
function adapter(ms: number): Adapter & { gpuBusy: boolean } {
  return {
    gpuBusy: false,
    busy() {
      return this.gpuBusy;
    },
    runBatch(batch: readonly PCB[], frame: number): Promise<BatchResult> {
      return Promise.resolve({ frame, perJobMs: new Map(batch.map(j => [j.id, ms])), totalMs: ms * batch.length });
    },
  };
}
const flush = () => new Promise(r => setTimeout(r, 0));

describe('HeadroomGate', () => {
  it('stretches the budget while pictures arrive on time and jobs are left out', () => {
    const g = new HeadroomGate();
    let t = 0;
    for (let i = 0; i < 120; i++) g.observe((t += T), true, T, true);
    expect(g.scale).toBeGreaterThan(2);
    expect(g.scale).toBeLessThanOrEqual(6);
  });

  it('does not stretch when nothing is left out', () => {
    const g = new HeadroomGate();
    let t = 0;
    for (let i = 0; i < 120; i++) g.observe((t += T), true, T, false);
    expect(g.scale).toBe(1);
  });

  it('pulls back on a late picture, never below 1', () => {
    const g = new HeadroomGate();
    let t = 0;
    for (let i = 0; i < 120; i++) g.observe((t += T), true, T, true);
    const before = g.scale;
    g.observe((t += 3 * T), true, T, true);
    expect(g.scale).toBeCloseTo(before * 0.7, 5);
    for (let i = 0; i < 20; i++) g.observe((t += 3 * T), true, T, true);
    expect(g.scale).toBe(1);
  });

  it('a frame with no new picture breaks the on-time run', () => {
    const g = new HeadroomGate({ streak: 4 });
    let t = 0;
    for (let i = 0; i < 40; i++) g.observe((t += T), i % 3 !== 0, T, true);
    expect(g.scale).toBe(1);
  });
});

describe('scheduler with a stretched budget', () => {
  it('runs jobs that the plain budget would leave out', async () => {
    const s = new Scheduler({ policy: new PriorityAging(), adapter: adapter(6), frameBudgetMs: 16 });
    for (const n of ['a', 'b', 'c', 'd']) s.register({ name: n, handle: null, costHintMs: 6 });
    expect(s.tick().batch).toHaveLength(2);
    await flush();
    s.budgetScale = 2;
    const r = s.tick();
    expect(r.budgetMs).toBe(32);
    expect(r.batch.length).toBeGreaterThanOrEqual(2);
    await flush();
    expect(s.tick().batch).toHaveLength(4);
  });

  it('submits nothing while the adapter says the GPU is busy', async () => {
    const a = adapter(1);
    const s = new Scheduler({ policy: new PriorityAging(), adapter: a, frameBudgetMs: 16 });
    s.register({ name: 'a', handle: null });
    a.gpuBusy = true;
    expect(s.tick().deferred).toBe(true);
    a.gpuBusy = false;
    expect(s.tick().batch).toHaveLength(1);
  });

  it('an oversized job waits oversizeWaitFrames before running alone', async () => {
    const s = new Scheduler({ policy: new PriorityAging(), adapter: adapter(40), frameBudgetMs: 16, oversizeWaitFrames: 5 });
    s.register({ name: 'big', handle: null, costHintMs: 40 });
    const ran: number[] = [];
    for (let f = 0; f < 20; f++) {
      if (s.tick().batch.length) ran.push(f);
      await flush();
    }
    // Runs about every sixth frame, not every frame.
    expect(ran.length).toBeGreaterThanOrEqual(3);
    expect(ran.length).toBeLessThanOrEqual(4);
  });
});
