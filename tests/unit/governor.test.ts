import { describe, expect, it } from 'vitest';
import { Governor, ResolutionGovernor, readSignals, turnSpread, type FrameRecord, type PCB } from '@frameslice/core';

/** A frame where jobs asking `asked` ms in total looked at a 16 ms budget; actual is the measured batch. */
function frame(n: number, asked: number, actual: number | null = asked > 16 ? 16 : asked): FrameRecord {
  return {
    frame: n,
    budgetMs: 16,
    deferred: false,
    batch: [],
    predictedMs: Math.min(asked, 16),
    actualMs: actual,
    overheadMs: 0.05,
    decisions: [
      { id: 1, name: 'draw', outcome: 'ran', costEstMs: 4, budgetLeftMs: 16, mandatory: true },
      { id: 2, name: 'sky', outcome: asked > 16 ? 'too-big' : 'ran', costEstMs: asked - 4, budgetLeftMs: 12 },
      { id: 3, name: 'dust', outcome: 'no-work', costEstMs: 9, budgetLeftMs: 0 },
    ],
  };
}
const frames = (asked: number, n = 30, actual?: number | null) => Array.from({ length: n }, (_, i) => frame(i, asked, actual));
const job = (name: string, waitFrames: number, state: PCB['state'] = 'READY') => ({ name, waitFrames, state, mandatory: false }) as PCB;

describe('governor signals', () => {
  it('counts the work asked for, not jobs with nothing to do', () => {
    const s = readSignals(frames(8), [job('minimap', 3), job('sky', 50, 'BLOCKED')]);
    expect(s.demand).toBeCloseTo(0.5);
    expect(s.missRate).toBe(0);
    expect(s.maxWaitFrames).toBe(3); // the blocked job is not waiting for the CPU
    expect(readSignals(frames(24, 10, 20), []).missRate).toBe(1);
  });
});

describe('governor', () => {
  it('picks the policy that suits the load', () => {
    const g = new Governor('Round Robin', { holdMs: 0 });
    // Demand is smoothed over looks, so give each load a few looks to settle.
    const settle = (t: number, f: FrameRecord[], jobs: PCB[] = []) => {
      for (let i = 0; i < 5; i++) g.observe(t + i * 500, f, jobs);
      return g.policy;
    };
    expect(settle(0, frames(6))).toBe('FCFS');
    expect(settle(5000, frames(26))).toBe('SJF');
    expect(settle(10000, frames(13), [job('minimap', 2)])).toBe('Round Robin');
  });

  it('holds when no frame had decisions to read, and smooths one odd look', () => {
    const g = new Governor('SJF', { holdMs: 0 });
    for (let i = 0; i < 4; i++) g.observe(i * 500, frames(26), []);
    const deferred = frames(26).map(f => ({ ...f, deferred: true }));
    const held = g.observe(2000, deferred, []);
    expect(held.policy).toBe('SJF');
    expect(held.signals.decided).toBe(0);
    // One light look after a heavy run is not enough to leave the heavy band.
    expect(g.observe(2500, frames(4), []).policy).toBe('SJF');
  });

  it('turns aging on when a job starves, and keeps it under heavy load for a while', () => {
    const g = new Governor('SJF', { holdMs: 2000, urgentHoldMs: 0 });
    const step = g.observe(0, frames(26), [job('minimap', 60)]);
    expect(step.policy).toBe('Priority + aging');
    expect(step.reason).toContain('minimap waited 60 frames');
    expect(g.observe(3000, frames(26), [job('minimap', 2)]).policy).toBe('Priority + aging');
    // Once the memory runs out it still stays: Priority + aging is not left for SJF at heavy load.
    const later = g.observe(12000, frames(26), [job('minimap', 2)]);
    expect(later.policy).toBe('Priority + aging');
    expect(later.reason).toContain('keeps every job moving');
  });

  it('does not flap on a boundary', () => {
    const g = new Governor('SJF', { holdMs: 2000 });
    g.observe(0, frames(26), []);
    // Demand 0.9 sits between the heavy band's exit (0.85) and entry (1.0): stay heavy.
    expect(g.observe(500, frames(14.4), []).load).toBe('heavy');
    // A clear drop still waits out the hold before it switches.
    const quick = g.observe(1000, frames(6), []);
    expect(quick.policy).toBe('SJF');
    expect(g.observe(2600, frames(6), []).policy).toBe('FCFS');
    expect(g.switches.map(s => s.to)).toEqual(['FCFS']);
  });
});

describe('governor: Round Robin for lopsided turns', () => {
  /** A medium-load frame (about 13 ms asked of 16) where sky always runs and the minimap only every `every` frames. */
  function lopsidedFrame(n: number, every: number): FrameRecord {
    const mini = n % every === 0;
    return {
      frame: n,
      budgetMs: 16,
      deferred: false,
      batch: [],
      predictedMs: 12,
      actualMs: 12,
      overheadMs: 0.05,
      decisions: [
        { id: 1, name: 'draw', outcome: 'ran', costEstMs: 4, budgetLeftMs: 16, mandatory: true },
        { id: 2, name: 'sky', outcome: 'ran', costEstMs: 6, budgetLeftMs: 12 },
        { id: 3, name: 'minimap', outcome: mini ? 'ran' : 'not-picked', costEstMs: 3, budgetLeftMs: 6 },
      ],
    };
  }
  const run = (every: number, n = 30, from = 0) => Array.from({ length: n }, (_, i) => lopsidedFrame(from + i, every));
  const onTimePacing = { p95Ms: 16.7, targetMs: 16.7, missShare: 0 };

  it('counts turns only for jobs that asked to run', () => {
    expect(turnSpread(run(5))).toEqual({ least: 'minimap', leastTurns: 6, most: 'sky', mostTurns: 30 });
  });

  it('switches to Round Robin at medium load even while frames are on time', () => {
    const g = new Governor('Priority + aging', { holdMs: 0 });
    let step = g.observe(0, run(5), [job('minimap', 4)], onTimePacing);
    for (let i = 1; i < 4; i++) step = g.observe(i * 500, run(5, 30, i * 30), [job('minimap', 4)], onTimePacing);
    expect(step.load).toBe('medium');
    expect(step.policy).toBe('Round Robin');
    expect(step.reason).toContain('minimap got');
    expect(g.switches.map(s => s.to)).toContain('Round Robin');
  });

  it('leaves the policy alone when turns are even, and lets starvation win', () => {
    const even = new Governor('Priority + aging', { holdMs: 0 });
    for (let i = 0; i < 4; i++) even.observe(i * 500, run(1, 30, i * 30), [job('minimap', 1)], onTimePacing);
    expect(even.policy).toBe('Priority + aging');
    const starved = new Governor('SJF', { holdMs: 0, urgentHoldMs: 0 });
    expect(starved.observe(0, run(5), [job('minimap', 60)], onTimePacing).policy).toBe('Priority + aging');
  });
});

describe('dynamic resolution', () => {
  const strained = { demand: 1.4, missRate: 0.2, frameP95Ms: 30, targetMs: 16.7, cpuMs: 4 };
  const calm = { demand: 0.5, missRate: 0, frameP95Ms: 17, targetMs: 16.7, cpuMs: 4 };

  it('drops a step at a time when the GPU cannot keep up, and climbs back when calm', () => {
    const r = new ResolutionGovernor();
    expect(r.observe(0, strained).scale).toBe(0.875);
    expect(r.observe(500, strained).scale).toBe(0.875); // rate limited
    expect(r.observe(1600, { ...strained, demand: 1.2 }).scale).toBe(0.75); // the drop helped, keep going
    expect(r.observe(5000, calm).scale).toBe(0.75);
    expect(r.observe(8100, calm).scale).toBe(0.875);
  });

  it('stays put when the CPU is the bottleneck', () => {
    const r = new ResolutionGovernor();
    const s = r.observe(0, { ...strained, cpuMs: 14 });
    expect(s.scale).toBe(1);
    expect(s.reason).toContain('CPU');
  });

  it('backs off when fewer pixels did not cut the work', () => {
    const r = new ResolutionGovernor();
    r.observe(0, strained);
    const s = r.observe(1600, strained);
    expect(s.scale).toBe(1);
    expect(s.reason).toContain('did not cut the work');
    expect(r.observe(3000, strained).scale).toBe(1); // locked for a while
  });
});

describe('headroom', () => {
  const heavy = (n: number) => Array.from({ length: n }, (_, f) => ({ frame: f, budgetMs: 16, deferred: false, actualMs: 10, batch: [], decisions: [{ id: 2, name: 'sky', outcome: 'too-big' as const, costEstMs: 26, budgetLeftMs: 12 }] })) as unknown as FrameRecord[];

  it('keeps the policy while frames are on time, even when the estimates look heavy', () => {
    const g = new Governor('Priority + aging');
    const onTime = { p95Ms: 17, targetMs: 16.7, missShare: 0 };
    for (let i = 0; i < 10; i++) g.observe(i * 500, heavy(30), [], onTime);
    expect(g.policy).toBe('Priority + aging');
    expect(g.switches).toHaveLength(0);
    expect(g.reason).toContain('on time');
  });

  it('acts once frames reach the screen late', () => {
    const g = new Governor('Round Robin');
    const late = { p95Ms: 33, targetMs: 16.7, missShare: 0.3 };
    for (let i = 0; i < 10; i++) g.observe(i * 500, heavy(30), [], late);
    expect(g.policy).toBe('SJF');
  });

  it('keeps Priority + aging at heavy load instead of trying SJF', () => {
    const g = new Governor('Priority + aging');
    const late = { p95Ms: 38, targetMs: 16.7, missShare: 0.3 };
    for (let i = 0; i < 10; i++) g.observe(i * 500, heavy(30), [], late);
    expect(g.policy).toBe('Priority + aging');
    expect(g.switches).toHaveLength(0);
    expect(g.reason).toContain('keeps every job moving');
  });

  it('leaves SJF when the slowest frames get worse, and keeps it off for a while', () => {
    const g = new Governor('Round Robin', { urgentHoldMs: 0 });
    const at = (p95Ms: number) => ({ p95Ms, targetMs: 16.7, missShare: 0.3 });
    let t = 0;
    for (; t < 5000; t += 500) g.observe(t, heavy(30), [], at(40));
    expect(g.policy).toBe('SJF');
    // Under SJF the slowest frames climb from 40 to 100 ms.
    for (const end = t + 1000; t < end; t += 500) g.observe(t, heavy(30), [], at(100));
    expect(g.policy).toBe('Priority + aging');
    expect(g.switches.at(-1)!.reason).toContain('SJF made the slowest frames worse (100 ms against 40 ms');
    // Medium load moves it to Round Robin; heavy load again does not bring SJF back yet.
    for (const end = t + 5000; t < end; t += 500) g.observe(t, frames(13), [], at(30));
    expect(g.policy).toBe('Round Robin');
    for (const end = t + 5000; t < end; t += 500) g.observe(t, heavy(30), [], at(40));
    expect(g.policy).toBe('Priority + aging');
    expect(g.switches.at(-1)!.reason).toContain('SJF made the slowest frames worse here lately');
    expect(g.switches.map(s => s.to)).toEqual(['SJF', 'Priority + aging', 'Round Robin', 'Priority + aging']);
  });

  it('keeps SJF when it does not make the slowest frames worse', () => {
    const g = new Governor('Round Robin');
    const at = (p95Ms: number) => ({ p95Ms, targetMs: 16.7, missShare: 0.3 });
    let t = 0;
    for (; t < 5000; t += 500) g.observe(t, heavy(30), [], at(40));
    expect(g.policy).toBe('SJF');
    for (; t < 15000; t += 500) g.observe(t, heavy(30), [], at(36));
    expect(g.policy).toBe('SJF');
  });

  it('keeps full resolution while the screen gets its frames on time', () => {
    const r = new ResolutionGovernor();
    const s = r.observe(0, { demand: 1.6, missRate: 0.5, frameP95Ms: 18, targetMs: 16.7, cpuMs: 4, missShare: 0 });
    expect(s.scale).toBe(1);
    expect(r.observe(0, { demand: 1.6, missRate: 0.5, frameP95Ms: 30, targetMs: 16.7, cpuMs: 4, missShare: 0.2 }).scale).toBe(0.875);
  });
});
