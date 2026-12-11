import type { PCB } from './types';

/** A job may run when every dependency has produced output at least once,
 * or is already earlier in this frame's batch. */
export function depsSatisfied(job: PCB, byId: ReadonlyMap<number, PCB>, batch: readonly PCB[]): boolean {
  return job.deps.every(depId => {
    if (batch.some(b => b.id === depId)) return true;
    const dep = byId.get(depId);
    return dep !== undefined && dep.state !== 'TERMINATED' && dep.lastServedFrame >= 0;
  });
}

export class DependencyCycleError extends Error {
  constructor(names: string[]) {
    super(`Dependency cycle between jobs: ${names.join(', ')}`);
    this.name = 'DependencyCycleError';
  }
}

/**
 * Kahn's algorithm over the batch only. Ties keep pick order, so the policy's
 * choice is respected wherever dependencies allow. Deps outside the batch are
 * ignored: their old output is already in place.
 */
export function topoSort<T extends PCB>(batch: readonly T[]): T[] {
  const inBatch = new Set(batch.map(j => j.id));
  const indegree = new Map<number, number>();
  for (const j of batch) indegree.set(j.id, j.deps.filter(d => inBatch.has(d)).length);

  const out: T[] = [];
  const remaining = [...batch];
  while (remaining.length > 0) {
    const idx = remaining.findIndex(j => indegree.get(j.id) === 0);
    if (idx === -1) throw new DependencyCycleError(remaining.map(j => j.name));
    const [next] = remaining.splice(idx, 1) as [T];
    out.push(next);
    for (const j of remaining) {
      if (j.deps.includes(next.id)) indegree.set(j.id, (indegree.get(j.id) ?? 0) - 1);
    }
  }
  return out;
}

/** Throws if the dependency graph over all jobs has a cycle. */
export function assertAcyclic(jobs: readonly PCB[]): void {
  topoSort(jobs);
}
