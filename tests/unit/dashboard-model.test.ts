import { describe, expect, it } from 'vitest';
import { RoundRobin, SJF, type FrameRecord, type Metrics } from '@frameslice/core';
import {
  TransitionLog,
  buildGanttModel,
  buildMetricTiles,
  buildPcbRows,
  clamp,
  columnX,
  currentFrame,
  defaultPolicies,
  fmtMs,
  ganttLayout,
  jobColor,
  matchPolicyKey,
  niceCeil,
  pcbCellText,
  tail,
} from '@frameslice/dashboard';
import { buildScene } from '../../bench/scene';
import { job } from '../helpers/pcb';

function rec(frame: number, over: Partial<FrameRecord> = {}): FrameRecord {
  return {
    frame,
    budgetMs: 8,
    deferred: false,
    batch: [],
    predictedMs: 0,
    actualMs: null,
    overheadMs: 0,
    ...over,
  };
}

describe('policies', () => {
  it('offers the five policies in order, with distinct names', () => {
    const p = defaultPolicies();
    expect(Object.keys(p)).toEqual(['FCFS', 'SJF', 'Round Robin', 'Priority', 'Priority + aging']);
    const names = Object.values(p).map(make => make().name);
    expect(new Set(names).size).toBe(5);
    expect(p['Priority']!().name).toBe('Priority');
    expect(p['Priority + aging']!().name).toMatch(/^Priority \+ aging/);
  });

  it('matches the running policy to its switcher key by name', () => {
    const p = defaultPolicies();
    expect(matchPolicyKey(new SJF(), p)).toBe('SJF');
    expect(matchPolicyKey(new RoundRobin(), p)).toBe('Round Robin');
    expect(matchPolicyKey({ name: 'MLFQ', blocksOnMiss: false, pick: () => null }, p)).toBeNull();
  });
});

describe('helpers', () => {
  it('tail returns only the last n items of a long array', () => {
    const big = Array.from({ length: 100_000 }, (_, i) => i);
    expect(tail(big, 3)).toEqual([99_997, 99_998, 99_999]);
    expect(tail([1, 2], 5)).toEqual([1, 2]);
    expect(tail([1, 2], 0)).toEqual([]);
  });

  it('currentFrame is the last ticked frame', () => {
    expect(currentFrame([])).toBe(0);
    expect(currentFrame([rec(3), rec(4)])).toBe(4);
  });

  it('clamp, niceCeil, fmtMs', () => {
    expect(clamp(25, 4, 20)).toBe(20);
    expect(clamp(1, 4, 20)).toBe(4);
    expect(niceCeil(8.8)).toBe(10);
    expect(niceCeil(17.6)).toBe(20);
    expect(niceCeil(2.2)).toBe(2.5);
    expect(niceCeil(0)).toBe(1);
    expect(fmtMs(1.234)).toBe('1.23');
    expect(fmtMs(16.666)).toBe('16.7');
    expect(fmtMs(null)).toBe('–');
  });

  it('gives each job a stable color', () => {
    expect(jobColor(0)).toBe(jobColor(10));
    expect(jobColor(0)).not.toBe(jobColor(1));
  });
});

describe('TransitionLog', () => {
  it('answers the state at the end of each frame', () => {
    const log = new TransitionLog();
    log.record({ frame: 0, id: 1, name: 'a', from: 'NEW', to: 'READY' });
    log.record({ frame: 2, id: 1, name: 'a', from: 'READY', to: 'SUBMITTED' });
    log.record({ frame: 2, id: 1, name: 'a', from: 'SUBMITTED', to: 'COMPLETED' }); // dropped
    log.record({ frame: 4, id: 1, name: 'a', from: 'COMPLETED', to: 'READY' });
    log.record({ frame: 5, id: 1, name: 'a', from: 'READY', to: 'BLOCKED' });
    expect(log.statesOver(1, [0, 1, 2, 3, 4, 5, 6])).toEqual([
      'READY',
      'READY',
      'SUBMITTED',
      'SUBMITTED',
      'READY',
      'BLOCKED',
      'BLOCKED',
    ]);
    expect(log.statesOver(99, [0])).toEqual([undefined]);
  });

  it('prunes old entries but keeps the one in force at the cut', () => {
    const log = new TransitionLog();
    for (let f = 0; f < 10; f++) log.record({ frame: f, id: 0, name: 'a', from: 'READY', to: f % 2 ? 'BLOCKED' : 'READY' });
    log.prune(6);
    expect(log.size(0)).toBe(4); // frames 6..9
    expect(log.statesOver(0, [6, 7])).toEqual(['READY', 'BLOCKED']);
  });

  it('seed only fills in jobs with no history', () => {
    const log = new TransitionLog();
    log.record({ frame: 3, id: 0, name: 'a', from: 'READY', to: 'BLOCKED' });
    log.seed(0, 'READY', 5);
    log.seed(1, 'READY', 5);
    expect(log.statesOver(0, [5])).toEqual(['BLOCKED']);
    expect(log.statesOver(1, [4, 5])).toEqual([undefined, 'READY']);
  });
});

describe('buildGanttModel', () => {
  it('keeps only the last `window` frames of a long trace', () => {
    const trace = Array.from({ length: 5000 }, (_, f) => rec(f, { batch: [f % 2] }));
    const m = buildGanttModel(trace, [job(0), job(1)], 120);
    expect(m.columns).toHaveLength(120);
    expect(m.columns[0]!.frame).toBe(4880);
    expect(m.columns.at(-1)!.frame).toBe(4999);
    expect(m.rows.map(r => r.ranCount)).toEqual([60, 60]);
    expect(m.window).toBe(120);
  });

  it('fills a cell when the job ran, marks deferred frames and misses', () => {
    const trace = [
      rec(0, { batch: [0, 1], predictedMs: 5, actualMs: 6 }),
      rec(1, { batch: [1], predictedMs: 3, actualMs: 9 }),
      rec(2, { deferred: true }),
      rec(3, { batch: [0], predictedMs: 2, actualMs: null }),
    ];
    const m = buildGanttModel(trace, [job(1), job(0)], 10);
    expect(m.rows.map(r => r.id)).toEqual([0, 1]);
    expect(m.rows[0]!.cells).toEqual(['ran', 'waiting', 'waiting', 'ran']);
    expect(m.rows[1]!.cells).toEqual(['ran', 'ran', 'waiting', 'waiting']);
    expect(m.columns.map(c => c.deferred)).toEqual([false, false, true, false]);
    expect(m.columns.map(c => c.miss)).toEqual([false, true, false, false]);
    expect(m.scaleMs).toBe(10); // peak 9 ms * 1.1 -> 10
  });

  it('uses the transition log for blocked, in-flight and absent cells', () => {
    const log = new TransitionLog();
    const ev = (frame: number, id: number, to: 'READY' | 'BLOCKED' | 'SUBMITTED' | 'TERMINATED') =>
      log.record({ frame, id, name: `job${id}`, from: 'READY', to });
    ev(0, 0, 'READY');
    ev(0, 0, 'SUBMITTED');
    ev(3, 0, 'READY');
    ev(0, 1, 'READY');
    ev(1, 1, 'BLOCKED');
    ev(3, 1, 'READY');
    const late = job(2, { arrivalFrame: 2 });
    ev(2, 2, 'READY');
    const trace = [rec(0, { batch: [0] }), rec(1), rec(2), rec(3)];
    const m = buildGanttModel(trace, [job(0), job(1), late], 10, log);
    expect(m.rows[0]!.cells).toEqual(['ran', 'inflight', 'inflight', 'waiting']);
    expect(m.rows[1]!.cells).toEqual(['waiting', 'blocked', 'blocked', 'waiting']);
    expect(m.rows[2]!.cells).toEqual(['absent', 'absent', 'waiting', 'waiting']);
  });

  it('drops terminated jobs that no longer show in the window', () => {
    const log = new TransitionLog();
    log.record({ frame: 0, id: 1, name: 'b', from: 'READY', to: 'TERMINATED' });
    const gone = job(1, { state: 'TERMINATED' });
    const m = buildGanttModel([rec(5, { batch: [0] })], [job(0), gone], 10, log);
    expect(m.rows.map(r => r.id)).toEqual([0]);
  });

  it('handles an empty trace', () => {
    const m = buildGanttModel([], [job(0)], 120);
    expect(m.columns).toEqual([]);
    expect(m.rows[0]!.cells).toEqual([]);
    expect(m.scaleMs).toBe(1);
  });
});

describe('ganttLayout', () => {
  it('right-aligns columns so the newest frame is at the right edge', () => {
    const L = ganttLayout(600, 5, 120);
    const m = buildGanttModel([rec(0), rec(1)], [], 120);
    expect(columnX(L, m, 1) + L.cellW).toBeCloseTo(L.plotX + L.plotW);
    expect(L.height).toBeGreaterThan(5 * L.rowH);
    expect(L.tickEvery * L.cellW).toBeGreaterThanOrEqual(46);
  });
});

describe('PCB rows and metric tiles', () => {
  it('computes staleness from the current frame', () => {
    const rows = buildPcbRows([job(1, { lastServedFrame: 7 }), job(0)], 10);
    expect(rows.map(r => r.id)).toEqual([0, 1]);
    expect(rows[0]!.staleness).toBeNull();
    expect(rows[1]!.staleness).toBe(3);
    expect(pcbCellText(rows[0]!).stale).toBe('–');
    expect(pcbCellText(rows[1]!).cost).toBe('1.00');
  });

  it('formats metrics and flags bad values', () => {
    const m: Metrics = {
      frames: 100,
      missPct: 25,
      deferredPct: 0,
      fairness: 0.7,
      maxWaitFrames: 3,
      meanOverheadMs: 0.012,
      jobs: [],
    };
    const t = Object.fromEntries(buildMetricTiles(m).map(x => [x.key, x]));
    expect(t.miss!.value).toBe('25.0');
    expect(t.miss!.tone).toBe('bad');
    expect(t.deferred!.tone).toBe('good');
    expect(t.fairness!.tone).toBe('warn');
    expect(t.overhead!.value).toBe('12');
    expect(t.overhead!.unit).toBe('µs');
  });
});

describe('with a live scheduler', () => {
  it('builds a model that agrees with the trace, including deferred frames', async () => {
    const { sched } = buildScene(new RoundRobin(), 8);
    const log = new TransitionLog();
    sched.on('transition', ev => log.record(ev));

    for (let i = 0; i < 40; i++) {
      // Three ticks without waiting: the third hits maxInFlight and is deferred.
      sched.tick();
      sched.tick();
      sched.tick();
      await sched.idle();
    }
    sched.settleNow();

    const trace = sched.getTrace();
    const m = buildGanttModel(trace, sched.getJobs(), 60, log);
    expect(m.columns).toHaveLength(60);
    expect(m.columns.filter(c => c.deferred)).toHaveLength(20);
    for (const row of m.rows) {
      const expected = tail(trace, 60).filter(r => r.batch.includes(row.id)).length;
      expect(row.ranCount).toBe(expected);
      expect(row.cells).not.toContain('absent');
    }
    // A job that ran in the first of two back-to-back frames is still in flight in the second.
    expect(m.rows.some(r => r.cells.includes('inflight'))).toBe(true);
    const rows = buildPcbRows(sched.getJobs(), currentFrame(trace));
    expect(rows.every(r => r.staleness === null || r.staleness >= 0)).toBe(true);
  });
});
