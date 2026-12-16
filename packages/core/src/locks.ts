import type { Deadlock, JobId, PCB } from './types';

/** Who holds each lock, read from the jobs' `held` lists. */
export function lockOwners(jobs: readonly PCB[]): Map<string, JobId> {
  const owners = new Map<string, JobId>();
  for (const j of jobs) for (const l of j.held) owners.set(l, j.id);
  return owners;
}

/**
 * Deadlock detection on the wait-for graph. Each job that waits for a lock
 * has one edge, to the job that holds it, so following the edges from every
 * waiting job either ends (someone free will finish) or loops back. A loop
 * is a deadlock: nobody in it can ever run, because each holds what the next
 * one needs. Returns the first cycle found, or null.
 */
export function findDeadlock(jobs: readonly PCB[]): Deadlock | null {
  const owners = lockOwners(jobs);
  const byId = new Map(jobs.map(j => [j.id, j]));
  const waitsFor = (j: PCB): PCB | null => {
    if (j.state !== 'BLOCKED' || j.waitingFor !== 'lock' || !j.wantsLock) return null;
    const owner = owners.get(j.wantsLock);
    return owner === undefined || owner === j.id ? null : (byId.get(owner) ?? null);
  };
  const done = new Set<JobId>();
  for (const start of jobs) {
    if (done.has(start.id)) continue;
    const path: PCB[] = [];
    const onPath = new Map<JobId, number>();
    let j: PCB | null = start;
    while (j && !done.has(j.id)) {
      if (onPath.has(j.id)) {
        const cycle = path.slice(onPath.get(j.id));
        return { cycle: cycle.map(c => c.id), locks: cycle.map(c => c.wantsLock!) };
      }
      onPath.set(j.id, path.length);
      path.push(j);
      j = waitsFor(j);
    }
    for (const p of path) done.add(p.id);
  }
  return null;
}

/**
 * The job to take locks back from: the one whose loss costs least. Lowest
 * priority first, then the one holding fewest locks (least work thrown
 * away), then the newest.
 */
export function pickVictim(cycle: readonly PCB[]): PCB {
  return [...cycle].sort(
    (a, b) => a.effectivePriority - b.effectivePriority || a.held.length - b.held.length || b.id - a.id,
  )[0]!;
}
