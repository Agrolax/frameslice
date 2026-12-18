import { describe, expect, it } from 'vitest';
import {
  BenchControl,
  drawn,
  findings,
  headroom,
  helperQuestion,
  pairs,
  summary,
  toCsv,
  verdict,
  type BenchDevice,
  type BenchRowData,
} from '../../apps/demo/src/bench';
import { stickToDrive } from '../../apps/demo/src/touchpad';

const device: BenchDevice = {
  backend: 'WebGL 2',
  timed: 'the wall clock',
  quality: 'low',
  thread: 'main thread',
  browser: 'Safari on iOS',
  screen: '390×844 at 3x',
  cores: 6,
  touch: true,
};
// Md's iPhone run of Dec 17.
const rows: BenchRowData[] = [
  { mode: 'baseline', pressure: 1, fps: 47, p95Ms: 30, cpuMs: 4.5, skipped: null },
  { mode: 'baseline', pressure: 2, fps: 32, p95Ms: 39, cpuMs: 7.1, skipped: null },
  { mode: 'baseline', pressure: 3, fps: 30, p95Ms: 39, cpuMs: 7.3, skipped: null },
  { mode: 'scheduled', pressure: 1, fps: 58, p95Ms: 25, cpuMs: 3.1, skipped: 0.43 },
  { mode: 'scheduled', pressure: 2, fps: 56, p95Ms: 33, cpuMs: 3.3, skipped: 0.44 },
  { mode: 'scheduled', pressure: 3, fps: 51, p95Ms: 33, cpuMs: 4.0, skipped: 0.45 },
];

function memoryStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('bench', () => {
  it('runs, keeps the result, and survives a reload', () => {
    const store = memoryStore();
    let started = 0;
    const a = new BenchControl(() => started++, store);
    expect(a.canRun).toBe(false); // no device yet
    a.setDevice(device);
    expect(a.start()).toBe(true);
    expect(a.start()).toBe(false); // already running
    expect(started).toBe(1);
    a.progress(3, 'Scheduler, pressure ×1');
    expect(a.state.done).toBe(3);
    a.finish(rows, { quality: 'low' });
    expect(a.state.status).toBe('idle');
    const b = new BenchControl(() => {}, store);
    expect(b.state.history).toHaveLength(1);
    expect(b.state.current?.rows).toEqual(rows);
    b.forget(b.state.history[0]!.id);
    expect(new BenchControl(() => {}, store).state.history).toHaveLength(0);
  });

  it('summarises, exports and words a question for the helper', () => {
    const r = { id: 'x', at: '2026-12-17T07:21:00.000Z', device, rows };
    const s = summary(r);
    expect(s.base).toBeCloseTo(36.33, 1);
    expect(s.sched).toBeCloseTo(55, 1);
    expect(s.gain).toBeGreaterThan(0.5);
    const csv = toCsv([r]).trim().split('\n');
    expect(csv).toHaveLength(7);
    expect(csv[0]).toMatch(/^finished,backend/);
    const q = helperQuestion(r);
    expect(q.length).toBeLessThanOrEqual(2000);
    expect(q).toContain('low, scheduler, x3: 51 new fps');
    expect(q).toContain('45% work left out (old count)');
  });
});

// A new-style run: the iPhone keeps 60 fps until ×8, where the baseline breaks.
const sweep: BenchRowData[] = [
  { mode: 'baseline', quality: 'low', pressure: 1, budgetMs: 16, fps: 60, drawnFps: 60, p95Ms: 17, cpuMs: 3.3, gpuMs: 1.1, heldBack: null, leftOut: null },
  { mode: 'scheduled', quality: 'low', pressure: 1, budgetMs: 16, fps: 60, drawnFps: 60, p95Ms: 17, cpuMs: 3.2, gpuMs: 1.0, heldBack: 0, leftOut: 0 },
  { mode: 'baseline', quality: 'low', pressure: 8, budgetMs: 16, fps: 41, drawnFps: 41, p95Ms: 30, cpuMs: 4, gpuMs: 22, heldBack: null, leftOut: null },
  { mode: 'scheduled', quality: 'low', pressure: 8, budgetMs: 16, fps: 60, drawnFps: 58, p95Ms: 18, cpuMs: 3.5, gpuMs: 14, heldBack: 0.03, leftOut: 0.4 },
  { mode: 'baseline', quality: 'high', pressure: 1, budgetMs: 16, fps: 60, drawnFps: 60, p95Ms: 17, cpuMs: 5, gpuMs: 4, heldBack: null, leftOut: null },
  { mode: 'scheduled', quality: 'high', pressure: 1, budgetMs: 16, fps: 60, drawnFps: 60, p95Ms: 17, cpuMs: 5, gpuMs: 4, heldBack: 0, leftOut: 0 },
];

describe('bench sweep', () => {
  const r = { id: 'y', at: '2026-12-17T09:00:00.000Z', device, rows: sweep, kind: 'full' as const };

  it('counts new frames, not display refreshes, and finds the time to spare', () => {
    expect(drawn(sweep[3]!)).toBe(58);
    expect(drawn(rows[3]!)).toBe(58); // old rows fall back to fps
    expect(headroom(sweep[0]!)).toBeCloseTo(1000 / 60 - 3.3, 5);
    expect(headroom(sweep[2]!)).toBeLessThan(0); // GPU over the frame
  });

  it('pairs runs by quality and pressure and says where the scheduler helps', () => {
    const ps = pairs(r);
    expect(ps.map(p => `${p.quality}${p.pressure}`)).toEqual(['low1', 'low8', 'high1']);
    const f = findings(r);
    expect(f).toHaveLength(2);
    expect(f[0]).toContain('Low: the baseline fell to 41 fps at pressure ×8');
    expect(f[0]).toContain('the scheduler kept 58 fps against 41');
    expect(f[1]).toMatch(/^High: the baseline kept 60 fps up to pressure ×1/);
    expect(toCsv([r]).trim().split('\n')).toHaveLength(7);
  });

  it('sums the run up in one sentence', () => {
    expect(verdict(r)).toBe(
      'The scheduler helped once the frame ran out of time: 58 fps against 41 at low ×8, and matched the plain loop where there was time to spare.',
    );
    const easy = { ...r, rows: sweep.filter(x => x.pressure === 1) };
    expect(verdict(easy)).toMatch(/^This device kept 60 fps without the scheduler/);
    expect(verdict({ ...r, device: { ...device, software: true } })).toMatch(/^Not a scheduler result/);
  });
});

describe('full run across page loads', () => {
  function sessionStore() {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  }

  it('opens the page at each quality in turn and keeps every row', () => {
    const session = sessionStore();
    const history = memoryStore();
    const order = ['low', 'medium', 'high'] as const;
    const opened: string[] = [];
    const runs: unknown[] = [];
    // A page opened at `q`: its own control, as after a reload.
    const page = (q: (typeof order)[number]) => {
      const c = new BenchControl(o => runs.push(o), history);
      c.setDevice({ ...device, quality: q });
      const resumed = c.useTiers({ current: q, order, open: x => opened.push(x), store: session });
      return { c, resumed };
    };

    const first = page('high');
    expect(first.resumed).toBe(false);
    first.c.start({ kind: 'full', budgetMs: 8 });
    expect(opened).toEqual(['low']);
    expect(runs).toHaveLength(0);

    const low = page('low');
    expect(low.resumed).toBe(true);
    expect(runs.at(-1)).toEqual({ kind: 'full', budgetMs: 8, qualities: ['low'] });
    expect(low.c.finish([{ ...rows[0]!, quality: 'low' }])).toBeNull();
    expect(opened).toEqual(['low', 'medium']);

    const medium = page('medium');
    medium.c.finish([{ ...rows[0]!, quality: 'medium' }]);
    const high = page('high');
    const done = high.c.finish([{ ...rows[0]!, quality: 'high' }]);
    expect(done?.rows.map(x => x.quality)).toEqual(['low', 'medium', 'high']);
    expect(done?.device.quality).toBe('high');
    expect(done?.kind).toBe('full');
    // Nothing left to resume, and the result is in the history.
    expect(page('low').resumed).toBe(false);
    expect(new BenchControl(() => {}, history).state.history[0]?.id).toBe(done?.id);
  });

  it('ignores a run waiting for another quality', () => {
    const session = sessionStore();
    const order = ['low', 'medium', 'high'] as const;
    const a = new BenchControl(() => {}, memoryStore());
    a.setDevice(device);
    a.useTiers({ current: 'medium', order, open: () => {}, store: session });
    a.start({ kind: 'full' });
    const b = new BenchControl(() => {}, memoryStore());
    b.setDevice(device);
    expect(b.useTiers({ current: 'high', order, open: () => {}, store: session })).toBe(false);
  });
});

describe('touch stick', () => {
  it('has a dead zone, steers left as +1 and reverses when pulled down', () => {
    expect(stickToDrive(2, 2)).toEqual({ throttle: 0, steer: 0 });
    const up = stickToDrive(0, -52);
    expect(up.throttle).toBeCloseTo(1);
    expect(Math.abs(up.steer)).toBe(0);
    expect(stickToDrive(-52, 0).steer).toBe(1);
    expect(stickToDrive(52, 0).steer).toBe(-1);
    expect(stickToDrive(0, 52).throttle).toBeCloseTo(-1);
  });
});
