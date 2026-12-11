import { describe, expect, it } from 'vitest';
import { canTransition, createPCB, IllegalTransitionError, transition, TRANSITIONS } from '@frameslice/core';

describe('PCB state machine', () => {
  it('starts in NEW with the spec values', () => {
    const p = createPCB(3, { name: 'sea', priority: 4, costHintMs: 6, handle: null }, 10, 1);
    expect(p).toMatchObject({ id: 3, name: 'sea', state: 'NEW', basePriority: 4, costEstMs: 6, arrivalFrame: 10, lastServedFrame: -1 });
  });

  it('allows the normal life cycle', () => {
    const p = createPCB(0, { name: 'sky', handle: null }, 0, 1);
    for (const s of ['READY', 'SUBMITTED', 'COMPLETED', 'READY', 'BLOCKED', 'READY', 'TERMINATED'] as const) {
      transition(p, s);
      expect(p.state).toBe(s);
    }
  });

  it('rejects illegal moves', () => {
    const p = createPCB(0, { name: 'sky', handle: null }, 0, 1);
    expect(() => transition(p, 'SUBMITTED')).toThrow(IllegalTransitionError);
    expect(p.state).toBe('NEW');
    expect(canTransition('BLOCKED', 'SUBMITTED')).toBe(false);
    expect(canTransition('SUBMITTED', 'READY')).toBe(false);
  });

  it('never leaves TERMINATED', () => {
    expect(TRANSITIONS.TERMINATED).toHaveLength(0);
  });
});
