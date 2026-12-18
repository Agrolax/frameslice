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

describe("Banker's algorithm in the scheduler", () => {
  /** Three jobs share 2 staging buffers, 1 render target and 1 depth copy; minimap and glow take the last two in opposite orders. */
  function three(avoidance: 'none' | 'bankers') {
    const s = new Scheduler({ policy: new PriorityAging(), adapter, frameBudgetMs: 16, deadlockRecovery: 'wait' });
    s.avoidance = avoidance;
    s.resources = { staging: 2 };
    s.register({ name: 'minimap', handle: null, locks: ['staging', 'target', 'depth'] });
    s.register({ name: 'glow', handle: null, locks: ['staging', 'depth', 'target'] });
    s.register({ name: 'tracks', handle: null, locks: ['staging', 'staging'] });
    return s;
  }

  it('without avoidance, opposite orders deadlock and a third job is stuck behind them', async () => {
    const s = three('none');
    const { deadlocks } = await run(s, 40);
    expect(deadlocks).toBeGreaterThan(20);
    const dl = findDeadlock(s.getJobs(), s.resources)!;
    expect(dl.cycle.map(id => s.getJobs()[id]!.name).sort()).toEqual(['glow', 'minimap']);
    expect(dl.stuck!.map(id => s.getJobs()[id]!.name).sort()).toEqual(['glow', 'minimap', 'tracks']);
  });

  it('with Banker\'s on, unsafe requests wait, nothing deadlocks and every job keeps running', async () => {
    const s = three('bankers');
    let denied = 0;
    let unsafe = 0;
    const ran = new Map<string, number>();
    for (let i = 0; i < 200; i++) {
      const r = s.tick();
      expect(r.deadlock).toBeUndefined();
      denied += r.banker?.denied.length ?? 0;
      if (r.banker && r.banker.safeSequence === null) unsafe++;
      for (const id of r.batch) {
        const name = s.getJobs()[id]!.name;
        ran.set(name, (ran.get(name) ?? 0) + 1);
      }
      await flush();
    }
    expect(unsafe).toBe(0);
    expect(denied).toBeGreaterThan(0);
    for (const name of ['minimap', 'glow', 'tracks']) expect(ran.get(name) ?? 0).toBeGreaterThan(10);
  });
});

