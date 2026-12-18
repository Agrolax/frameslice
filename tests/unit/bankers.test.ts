import { describe, expect, it } from 'vitest';
import { requestSafe, safetyCheck } from '@frameslice/core';

// The textbook example (Silberschatz, Operating System Concepts, 7.5.3):
// five processes, resource types A (10 units), B (5) and C (7).
const max = [
  [7, 5, 3],
  [3, 2, 2],
  [9, 0, 2],
  [2, 2, 2],
  [4, 3, 3],
];
const alloc = [
  [0, 1, 0],
  [2, 0, 0],
  [3, 0, 2],
  [2, 1, 1],
  [0, 0, 2],
];
const available = [3, 3, 2];

describe("Banker's algorithm", () => {
  it('finds the safe sequence P1, P3, P4, P0, P2', () => {
    expect(safetyCheck(available, max, alloc)).toEqual({ safe: true, sequence: [1, 3, 4, 0, 2] });
  });

  it('grants P1 asking for (1, 0, 2): still safe', () => {
    const r = requestSafe(1, [1, 0, 2], available, max, alloc);
    expect(r.fits).toBe(true);
    expect(r.safe).toBe(true);
    expect(r.sequence).toEqual([1, 3, 4, 0, 2]);
  });

  it('turns down a request that would leave no safe order, and one that is not there', () => {
    // After P1's grant, P0 asking for (0, 2, 0) leaves Available (2, 1, 0): nobody can finish.
    const a1 = [2, 3, 0];
    const al1 = alloc.map((row, i) => (i === 1 ? [3, 0, 2] : row));
    const p0 = requestSafe(0, [0, 2, 0], a1, max, al1);
    expect(p0.fits).toBe(true);
    expect(p0.safe).toBe(false);
    // P4 asking for (3, 3, 0): only (2, 3, 0) is free, so it waits.
    expect(requestSafe(4, [3, 3, 0], a1, max, al1).fits).toBe(false);
  });

  it('calls a state unsafe when no job can finish', () => {
    expect(safetyCheck([0, 0], [[1, 1], [1, 1]], [[1, 0], [0, 1]]).safe).toBe(false);
  });
});
