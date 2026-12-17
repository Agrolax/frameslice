import { describe, expect, it } from 'vitest';
import { frameGpuTime, unionLength } from '../../packages/adapter-three/src/gpu-time';

describe('unionLength', () => {
  it('merges overlapping intervals and skips empty ones', () => {
    expect(unionLength([[0, 4], [2, 6], [10, 11], [5, 5]])).toBe(7);
  });
});

describe('frameGpuTime', () => {
  it('uses the plain sum when only durations are known (WebGL timers)', () => {
    const t = frameGpuTime([{ id: 1, ms: 2 }, { id: 2, ms: 3 }], null);
    expect(t.totalMs).toBe(5);
    expect(t.perJob.get(2)).toBe(3);
  });

  it('counts overlapping passes once and shares the time by pass length', () => {
    // Three passes that overlap on a tile-based GPU: each looks 4 ms long, the frame took 6 ms.
    const t = frameGpuTime(
      [
        { id: 1, ms: 4, start: 100, end: 104 },
        { id: 2, ms: 4, start: 101, end: 105 },
        { id: 2, ms: 4, start: 102, end: 106 },
      ],
      null,
    );
    expect(t.summedMs).toBe(12);
    expect(t.totalMs).toBe(6);
    expect(t.perJob.get(1)).toBeCloseTo(2);
    expect(t.perJob.get(2)).toBeCloseTo(4);
  });

  it('does not count time the previous frame was still on the GPU', () => {
    const t = frameGpuTime([{ id: 1, ms: 10, start: 0, end: 10 }], 7);
    expect(t.totalMs).toBe(3);
    expect(t.end).toBe(10);
  });

  it('keeps the durations when the clock is too coarse to tell passes apart', () => {
    const t = frameGpuTime([{ id: 1, ms: 1.5, start: 5, end: 5 }], null);
    expect(t.totalMs).toBe(1.5);
  });
});
