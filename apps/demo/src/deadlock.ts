/**
 * The deadlock demo. Three scene jobs, the minimap, the glow and the wheel
 * tracks, are made to share scheduler resources: two staging buffers, one
 * render target and one depth copy. The resources are real scheduler
 * resources (a job cannot run until it holds every unit it declared, and
 * keeps what it took while it waits), but which jobs need them is a setup
 * for the demo: in the renderer these jobs do not share these buffers.
 *
 * With the minimap and glow taking the target and the depth copy in the same
 * order nothing goes wrong. In opposite orders they deadlock: the minimap
 * freezes, the glow stops updating, and the wheel tracks stop too because
 * both staging buffers are held by the stuck pair. Banker's algorithm avoids
 * it: every job declares its maximum up front, and a unit is granted only if
 * the jobs can still all finish in some order afterwards.
 */
import type { DeadlockAvoidance, DeadlockRecovery } from '@frameslice/core';

export type LockOrder = 'off' | 'same' | 'opposite';

export interface DeadlockMode {
  order: LockOrder;
  recovery: DeadlockRecovery;
  avoidance?: DeadlockAvoidance;
}

export const DEADLOCK_JOBS = ['minimap', 'bloom', 'tracks'] as const;

/** Resource ids as the scheduler knows them, to plain names. */
export const LOCK_LABELS: Readonly<Record<string, string>> = {
  staging: 'Staging buffer',
  'render-target': 'Render target',
  'depth-copy': 'Depth copy',
};

/** Units of each resource. */
export const DEADLOCK_RESOURCES: Readonly<Record<string, number>> = {
  staging: 2,
  'render-target': 1,
  'depth-copy': 1,
};

export const DEFAULT_DEADLOCK: DeadlockMode = { order: 'off', recovery: 'preempt', avoidance: 'none' };

interface Lockable {
  setLocks(name: string, locks: readonly string[]): void;
  deadlockRecovery: DeadlockRecovery;
  avoidance: DeadlockAvoidance;
  resources: Record<string, number>;
}

export function applyDeadlockMode(s: Lockable, m: DeadlockMode): void {
  s.deadlockRecovery = m.recovery;
  s.avoidance = m.avoidance ?? 'none';
  s.resources = { ...DEADLOCK_RESOURCES };
  const [a, b, c] = DEADLOCK_JOBS;
  const pair = ['render-target', 'depth-copy'];
  if (m.order === 'off') {
    s.setLocks(a, []);
    s.setLocks(b, []);
    s.setLocks(c, []);
  } else {
    s.setLocks(a, ['staging', ...pair]);
    s.setLocks(b, ['staging', ...(m.order === 'same' ? pair : [...pair].reverse())]);
    s.setLocks(c, ['staging', 'staging']);
  }
}
