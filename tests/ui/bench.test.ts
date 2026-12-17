import { describe, expect, it } from 'vitest';
import { BenchControl, helperQuestion, summary, toCsv, type BenchDevice, type BenchRowData } from '../../apps/demo/src/bench';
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
    expect(q).toContain('Scheduler at pressure x3: 51 fps');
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
