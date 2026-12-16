import { describe, expect, it } from 'vitest';
import { PriorityAging, Scheduler, findDeadlock, type Adapter, type BatchResult, type PCB } from '@frameslice/core';

/** Adapter that finishes every batch at once. */
const adapter: Adapter = {
  runBatch(batch: readonly PCB[], frame: number): Promise<BatchResult> {
    return Promise.resolve({ frame, perJobMs: new Map(batch.map(j => [j.id, 1])), totalMs: batch.length });
  },
};

const flush = () => new Promise(r => setTimeout(r, 0));

function make(order: 'same' | 'opposite', recovery: 'wait' | 'preempt') {
  const s = new Scheduler({ policy: new PriorityAging(), adapter, frameBudgetMs: 16, deadlockRecovery: recovery });
  s.register({ name: 'minimap', handle: null, locks: ['target', 'depth'] });
  s.register({ name: 'glow', handle: null, locks: order === 'same' ? ['target', 'depth'] : ['depth', 'target'] });
  s.register({ name: 'sky', handle: null });
  return s;
}

/** Ticks n frames, letting each batch finish before the next. Returns how often each job ran. */
async function run(s: Scheduler, n: number) {
  const ran = new Map<string, number>();
  let deadlocks = 0;
  let broken = 0;
  for (let i = 0; i < n; i++) {
    const r = s.tick();
    if (r.deadlock) deadlocks++;
    if (r.deadlock?.broken !== undefined) broken++;
    for (const id of r.batch) {
      const name = s.getJobs()[id]!.name;
      ran.set(name, (ran.get(name) ?? 0) + 1);
    }
    await flush();
  }
  return { ran, deadlocks, broken };
}

describe('locks and deadlock', () => {
  it('jobs that take locks in the same order never deadlock and both run', async () => {
    const s = make('same', 'wait');
    const { ran, deadlocks } = await run(s, 60);
    expect(deadlocks).toBe(0);
    expect(ran.get('minimap')).toBeGreaterThan(5);
    expect(ran.get('glow')).toBeGreaterThan(5);
  });

  it('opposite order deadlocks: each holds one lock and waits for the other, forever', async () => {
    const s = make('opposite', 'wait');
    const { ran, deadlocks } = await run(s, 60);
    const mm = s.getJob('minimap')!;
    const glow = s.getJob('glow')!;
    expect(deadlocks).toBeGreaterThan(50);
    expect(mm.held).toEqual(['target']);
    expect(mm.wantsLock).toBe('depth');
    expect(glow.held).toEqual(['depth']);
    expect(glow.wantsLock).toBe('target');
    expect(mm.state).toBe('BLOCKED');
    expect(mm.waitingFor).toBe('lock');
    expect(ran.get('minimap') ?? 0).toBe(0);
    expect(ran.get('glow') ?? 0).toBe(0);
    expect(ran.get('sky')).toBe(60); // jobs outside the cycle carry on
    const dl = findDeadlock(s.getJobs())!;
    expect(new Set(dl.cycle)).toEqual(new Set([mm.id, glow.id]));
    const last = s.getTrace().at(-1)!;
    expect(last.decisions!.find(d => d.name === 'minimap')!.outcome).toBe('waiting-lock');
  });

  it('breakDeadlock takes the locks back from one job and the other one runs', async () => {
    const s = make('opposite', 'wait');
    await run(s, 10);
    const victim = s.breakDeadlock();
    expect(victim).not.toBeNull();
    expect(victim!.held).toEqual([]);
    expect(s.getTrace().at(-1)!.deadlock!.broken).toBe(victim!.id);
    const { ran } = await run(s, 3);
    const other = victim!.name === 'glow' ? 'minimap' : 'glow';
    expect(ran.get(other)).toBeGreaterThanOrEqual(1);
  });

  it('with preempt recovery the scheduler breaks every deadlock itself and both jobs keep running', async () => {
    const s = make('opposite', 'preempt');
    const { ran, deadlocks, broken } = await run(s, 120);
    expect(deadlocks).toBeGreaterThan(0);
    expect(broken).toBe(deadlocks);
    expect(ran.get('minimap')).toBeGreaterThan(10);
    expect(ran.get('glow')).toBeGreaterThan(10);
  });

  it('setLocks([]) frees a job that waits on a lock', async () => {
    const s = make('opposite', 'wait');
    await run(s, 5);
    s.setLocks('glow', []);
    s.setLocks('minimap', []);
    const { ran, deadlocks } = await run(s, 5);
    expect(deadlocks).toBe(0);
    expect(ran.get('minimap')).toBeGreaterThan(0);
    expect(ran.get('glow')).toBeGreaterThan(0);
  });
});
