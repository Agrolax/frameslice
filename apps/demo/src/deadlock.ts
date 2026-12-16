/**
 * The deadlock demo. Two scene jobs, the minimap and the glow, are made to
 * share two locks. The locks are real scheduler locks (a job cannot run
 * until it holds both, and keeps what it took while it waits), but which
 * jobs need them is a setup for the demo: in the renderer these two jobs do
 * not share a texture. With both jobs taking the locks in the same order
 * nothing goes wrong; in opposite orders they deadlock, the minimap freezes
 * and the glow stops updating until the scheduler takes one job's locks back.
 */
import type { DeadlockRecovery } from '@frameslice/core';

export type LockOrder = 'off' | 'same' | 'opposite';

export interface DeadlockMode {
  order: LockOrder;
  recovery: DeadlockRecovery;
}

export const DEADLOCK_JOBS = ['minimap', 'bloom'] as const;

/** Lock ids as the scheduler knows them, to plain names. */
export const LOCK_LABELS: Readonly<Record<string, string>> = {
  'render-target': 'Shared render target',
  'depth-copy': 'Depth copy',
};

export const DEFAULT_DEADLOCK: DeadlockMode = { order: 'off', recovery: 'preempt' };

interface Lockable {
  setLocks(name: string, locks: readonly string[]): void;
  deadlockRecovery: DeadlockRecovery;
}

export function applyDeadlockMode(s: Lockable, m: DeadlockMode): void {
  s.deadlockRecovery = m.recovery;
  const [a, b] = DEADLOCK_JOBS;
  const order = ['render-target', 'depth-copy'];
  if (m.order === 'off') {
    s.setLocks(a, []);
    s.setLocks(b, []);
  } else {
    s.setLocks(a, order);
    s.setLocks(b, m.order === 'same' ? order : [...order].reverse());
  }
}
