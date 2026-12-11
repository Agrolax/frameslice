import { describe, expect, it } from 'vitest';
import { FCFS, PriorityAging, RoundRobin, SJF } from '@frameslice/core';
import { ctx, job } from '../helpers/pcb';

describe('FCFS', () => {
  it('picks the job that has been READY longest', () => {
    const a = job(0, { readySince: 5 });
    const b = job(1, { readySince: 2 });
    expect(new FCFS().pick([a, b])).toBe(b);
  });
  it('breaks ties by id and blocks on a miss', () => {
    const p = new FCFS();
    expect(p.pick([job(2), job(1)])!.id).toBe(1);
    expect(p.blocksOnMiss).toBe(true);
  });
});

describe('SJF', () => {
  it('picks the lowest estimated cost', () => {
    const sea = job(0, { costEstMs: 6 });
    const sky = job(1, { costEstMs: 1 });
    const land = job(2, { costEstMs: 3 });
    expect(new SJF().pick([sea, sky, land])).toBe(sky);
  });
});

describe('Round Robin', () => {
  it('continues after the last job scheduled this frame and wraps around', () => {
    const rr = new RoundRobin();
    const [a, b, c] = [job(0), job(1), job(2)];
    expect(rr.pick([a, b, c], ctx())).toBe(a);
    expect(rr.pick([b, c], ctx([a]))).toBe(b);
    expect(rr.pick([a, c], ctx([b]))).toBe(c);
    expect(rr.pick([a, b], ctx([c]))).toBe(a);
  });

  it('starts the next frame at the first job that missed its turn', () => {
    const rr = new RoundRobin();
    const jobs = [job(0), job(1), job(2), job(3)];
    // Frame 0: jobs 0 and 1 ran, 2 and 3 missed.
    jobs[0]!.lastServedFrame = 0;
    jobs[1]!.lastServedFrame = 0;
    rr.onFrameEnd(jobs, 0);
    expect(rr.pick(jobs, ctx([], 10, 1))!.id).toBe(2);
  });
});

describe('Priority with aging', () => {
  it('without aging, always prefers the higher base priority', () => {
    const p = new PriorityAging({ k: 0 });
    const high = job(0, { basePriority: 5 });
    const low = job(1, { basePriority: 1, waitFrames: 1000 });
    expect(p.pick([high, low])).toBe(high);
  });

  it('with aging, a job that waits long enough overtakes', () => {
    const p = new PriorityAging({ k: 0.5 });
    const high = job(0, { basePriority: 5, waitFrames: 0 });
    const low = job(1, { basePriority: 1, waitFrames: 10 }); // 1 + 5 = 6 > 5
    expect(p.pick([high, low])).toBe(low);
  });

  it('publishes effective priority for the dashboard', () => {
    const p = new PriorityAging({ k: 0.5 });
    const j = job(0, { basePriority: 2, waitFrames: 4 });
    p.onFrameEnd([j]);
    expect(j.effectivePriority).toBe(4);
  });
});
