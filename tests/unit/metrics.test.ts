import { describe, expect, it } from 'vitest';
import { ema, fairnessIndex } from '@frameslice/core';

describe('fairness index', () => {
  it('is 1 when every job gets the same share', () => {
    expect(fairnessIndex([10, 10, 10, 10])).toBeCloseTo(1);
  });
  it('is 0 when one job gets everything', () => {
    expect(fairnessIndex([40, 0, 0, 0])).toBeCloseTo(0);
  });
  it('is in between for uneven shares', () => {
    const f = fairnessIndex([20, 10, 5, 5]);
    expect(f).toBeGreaterThan(0);
    expect(f).toBeLessThan(1);
  });
});

describe('EMA estimator', () => {
  it('moves toward the measurement by alpha', () => {
    expect(ema(10, 20, 0.5)).toBe(15);
  });
  it('converges to a steady cost', () => {
    let est = 1;
    for (let i = 0; i < 50; i++) est = ema(est, 6, 0.3);
    expect(est).toBeCloseTo(6, 3);
  });
  it('rejects a bad alpha', () => {
    expect(() => ema(1, 2, 0)).toThrow(RangeError);
  });
});
