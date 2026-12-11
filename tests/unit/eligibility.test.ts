import { describe, expect, it } from 'vitest';
import { assertAcyclic, DependencyCycleError, depsSatisfied, topoSort } from '@frameslice/core';
import { job } from '../helpers/pcb';

describe('dependencies', () => {
  it('blocks a job until its dependency has produced output', () => {
    const sky = job(0, { name: 'sky' });
    const clouds = job(1, { name: 'clouds', deps: [0] });
    const byId = new Map([[0, sky], [1, clouds]]);
    expect(depsSatisfied(clouds, byId, [])).toBe(false);
    expect(depsSatisfied(clouds, byId, [sky])).toBe(true); // earlier in this batch
    sky.lastServedFrame = 5;
    expect(depsSatisfied(clouds, byId, [])).toBe(true); // old output is fine
  });

  it('orders a batch so dependencies run first, keeping pick order otherwise', () => {
    const sky = job(0, { name: 'sky' });
    const clouds = job(1, { name: 'clouds', deps: [0] });
    const grass = job(2, { name: 'grass' });
    expect(topoSort([clouds, grass, sky]).map(j => j.name)).toEqual(['grass', 'sky', 'clouds']);
  });

  it('ignores dependencies outside the batch', () => {
    const clouds = job(1, { name: 'clouds', deps: [0] });
    expect(topoSort([clouds]).map(j => j.name)).toEqual(['clouds']);
  });

  it('detects a cycle', () => {
    const a = job(0, { name: 'a', deps: [1] });
    const b = job(1, { name: 'b', deps: [0] });
    expect(() => assertAcyclic([a, b])).toThrow(DependencyCycleError);
  });
});
