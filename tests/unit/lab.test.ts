import { describe, expect, it } from 'vitest';
import { Meter, busyWork } from '../../apps/demo/src/live';
import { findings, governorFindings, toCsv, helperQuestion, type BenchResult } from '../../apps/demo/src/bench';
import { LabStore } from '../../apps/demo/src/lab';
import { shortPolicy, LAB_DEFAULTS, type LabReport } from '../../apps/demo/src/tuner';

describe('meter tails', () => {
  it('reads p99 and missed frames a minute from real intervals', () => {
    const m = new Meter();
    let t = 0;
    // 98 frames on time, 2 frames 50 ms late.
    for (let i = 0; i < 100; i++) {
      t += i === 40 || i === 80 ? 50 : 1000 / 60;
      m.frame(t, 2);
    }
    expect(m.p95Ms).toBeCloseTo(1000 / 60, 3);
    expect(m.p99Ms).toBe(50);
    // Each 50 ms gap is three refreshes, so two missed; 4 in about 1.7 s is about 140 a minute.
    expect(m.missesPerMin).toBeGreaterThan(120);
    expect(m.missesPerMin).toBeLessThan(160);
  });

  it('counts frames with no new picture as missed, and uses the target', () => {
    const m = new Meter();
    m.targetMs = 1000 / 30;
    let t = 0;
    for (let i = 0; i < 60; i++) {
      t += 1000 / 30;
      m.frame(t, 1, i % 10 !== 0);
    }
    // Frames 10, 20 ... 50 drew nothing, so 5 gaps of two refreshes: 5 missed over 58 refreshes.
    expect(m.missesPerMin).toBeCloseTo(5 / ((58 * 1000) / 30 / 60000), 0);
    // The held-back frames stretch the slow-frame figure too.
    expect(m.p99Ms).toBeCloseTo(2000 / 30, 3);
  });

  it('reads a stretch with no new picture as slow, not as no data', () => {
    const m = new Meter();
    let t = 0;
    for (let i = 0; i < 61; i++) {
      m.frame(t, 1, false);
      t += 1000 / 60;
    }
    expect(m.p95Ms).toBeCloseTo(1000, 0);
    expect(m.missesPerMin).toBeGreaterThan(3000);
  });

  it('counts evenly slow frames as missed refreshes', () => {
    const m = new Meter();
    let t = 0;
    // 21 ms frames: 47 pictures a second on a 60 Hz target, so about 13 refreshes a second missed.
    for (let i = 0; i < 100; i++) m.frame((t += 21), 2);
    expect(m.missesPerMin / 60).toBeGreaterThan(11);
    expect(m.missesPerMin / 60).toBeLessThan(14);
  });

  it('busyWork spends about the time asked', () => {
    const t0 = performance.now();
    busyWork(5);
    const dt = performance.now() - t0;
    expect(dt).toBeGreaterThanOrEqual(5);
    expect(dt).toBeLessThan(40);
  });
});

describe('governor bench', () => {
  const r: BenchResult = {
    id: 'g',
    at: '2026-12-17T16:00:00.000Z',
    kind: 'governor',
    device: {
      backend: 'WebGPU',
      timed: 'GPU timer queries',
      quality: 'low',
      thread: 'worker',
      browser: 'Chrome on Windows',
      screen: '1920×1080 at 1x',
      cores: 8,
      touch: false,
    },
    rows: [
      { mode: 'scheduled', pressure: 1, fps: 60, drawnFps: 48, p95Ms: 24, p99Ms: 40, missesPerMin: 720, minimapWaitMs: 4200, cpuMs: 6, setup: 'manual', policies: ['SJF'], switches: 0, scale: 1 },
      { mode: 'scheduled', pressure: 1, fps: 60, drawnFps: 52, p95Ms: 20, p99Ms: 30, missesPerMin: 400, minimapWaitMs: 900, cpuMs: 6, setup: 'auto', policies: ['SJF', 'Priority + aging'], switches: 1, scale: 1 },
      { mode: 'scheduled', pressure: 1, fps: 60, drawnFps: 58, p95Ms: 18, p99Ms: 22, missesPerMin: 90, minimapWaitMs: 600, cpuMs: 6, setup: 'auto-res', policies: ['Round Robin'], switches: 3, scale: 0.72 },
    ],
  };

  it('says what each setup did, with the policies that ran', () => {
    const f = governorFindings(r);
    expect(f).toHaveLength(3);
    expect(f[0]).toContain('SJF by hand: 48 new frames a second, 720 missed a minute');
    expect(f[1]).toContain('SJF, then Priority + aging');
    expect(f[1]).toContain('0.9 s');
    expect(f[2]).toContain('72% of the pixels');
  });

  it('compares the setups at a light and a heavy load', () => {
    const two: BenchResult = {
      ...r,
      rows: [
        ...r.rows.map(x => ({ ...x, load: 'light' as const })),
        ...r.rows.map(x => ({ ...x, pressure: 8, load: 'heavy' as const })),
      ],
    };
    const f = governorFindings(two);
    expect(f).toHaveLength(6);
    expect(f[0]).toMatch(/^Light load, SJF by hand/);
    expect(f[3]).toMatch(/^Heavy load \(×8\), SJF by hand/);
    expect(f[4]).toContain('1 switch)');
  });

  it('flags a run that gave the scheduler less time than a frame', () => {
    const tight: BenchResult = {
      ...r,
      kind: 'full',
      rows: [
        { mode: 'baseline', quality: 'low', pressure: 1, budgetMs: 16, missTargetMs: 16.7, fps: 60, drawnFps: 60, p95Ms: 17, cpuMs: 3, gpuMs: 1, heldBack: null, leftOut: null },
        { mode: 'scheduled', quality: 'low', pressure: 1, budgetMs: 8, missTargetMs: 16.7, fps: 60, drawnFps: 60, p95Ms: 17, cpuMs: 3, gpuMs: 1, heldBack: 0, leftOut: 0.3 },
      ],
    };
    expect(findings(tight)[0]).toContain('like-for-like');
    expect(findings(tight)[0]).toContain('8 ms a frame');
    expect(findings({ ...tight, rows: tight.rows.map(x => ({ ...x, budgetMs: 16 })) }).join(' ')).not.toContain('8 ms a frame');
  });

  it('puts the new columns in the CSV and the helper question', () => {
    const csv = toCsv([r]).split('\n');
    expect(csv[0]).toContain('slowest_1pct_ms,missed_per_min,minimap_wait_ms');
    expect(csv[0]).toContain('setup,policies,switches,pixel_share');
    expect(csv[1]).toContain('Picked by hand');
    expect(csv[3]).toContain('Round Robin');
    expect(csv[3]).toContain('0.72');
    const q = helperQuestion(r);
    expect(q).toContain('artificial load');
    expect(q).toContain('Governor and dynamic resolution (Round Robin, 72% pixels)');
    expect(q).toContain('slowest 1% 22 ms');
  });
});

describe('lab store', () => {
  it('sends settings and shows them before the next report', () => {
    const lab = new LabStore();
    const sent: unknown[] = [];
    expect(lab.live).toBe(false);
    lab.connect(p => sent.push(p));
    const report = { settings: { ...LAB_DEFAULTS } } as LabReport;
    lab.update(report);
    lab.set({ auto: true, cpuMs: 4 });
    expect(sent).toEqual([{ auto: true, cpuMs: 4 }]);
    expect(lab.settings.auto).toBe(true);
    expect(lab.settings.cpuMs).toBe(4);
    lab.disconnect();
    expect(lab.live).toBe(false);
    lab.set({ auto: false });
    expect(sent).toHaveLength(1);
  });

  it('shortens the aging policy name', () => {
    expect(shortPolicy('Priority + aging (k=0.2)')).toBe('Priority + aging');
    expect(shortPolicy('SJF')).toBe('SJF');
  });
});
