import type { Deadlock, JobId, PCB } from './types';

/** Who holds each lock, read from the jobs' `held` lists. */
export function lockOwners(jobs: readonly PCB[]): Map<string, JobId> {
  const owners = new Map<string, JobId>();
  for (const j of jobs) for (const l of j.held) owners.set(l, j.id);
  return owners;
}

/** Units of each resource held, across all jobs. */
function heldCounts(jobs: readonly PCB[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const j of jobs) for (const l of j.held) n.set(l, (n.get(l) ?? 0) + 1);
  return n;
}

/**
 * Deadlock detection for resources with one or more units each (the
 * textbook detection algorithm). Jobs that are not waiting for a resource
 * will run and give back what they hold, and so will any waiting job whose
 * unit is free once those have given theirs back. Whoever is left can never
 * get what it waits for: those jobs are deadlocked. The cycle returned
 * follows each stuck job to a stuck job holding a unit of what it wants.
 * With one unit per lock this is the plain wait-for-graph cycle. Returns
 * null when nobody is stuck.
 */
export function findDeadlock(jobs: readonly PCB[], capacity: Readonly<Record<string, number>> = {}): Deadlock | null {
  const cap = (t: string) => Math.max(1, capacity[t] ?? 1);
  const held = heldCounts(jobs);
  const waiting = (j: PCB) => j.state === 'BLOCKED' && j.waitingFor === 'lock' && !!j.wantsLock;
  const work = new Map<string, number>();
  const types = new Set<string>([...held.keys(), ...jobs.flatMap(j => (j.wantsLock ? [j.wantsLock] : []))]);
  for (const t of types) work.set(t, cap(t) - (held.get(t) ?? 0));
  const giveBack = (j: PCB) => {
    for (const l of j.held) work.set(l, (work.get(l) ?? 0) + 1);
  };
  let left = jobs.filter(waiting);
  for (const j of jobs) if (!waiting(j)) giveBack(j);
  let progress = true;
  while (progress && left.length) {
    progress = false;
    const still: PCB[] = [];
    for (const j of left) {
      if ((work.get(j.wantsLock!) ?? 0) > 0) {
        giveBack(j);
        progress = true;
      } else still.push(j);
    }
    left = still;
  }
  if (!left.length) return null;
  const stuck = new Set(left.map(j => j.id));
  const next = (j: PCB): PCB | null => left.find(k => k.id !== j.id && k.held.includes(j.wantsLock!)) ?? null;
  const path: PCB[] = [];
  const onPath = new Map<JobId, number>();
  let j: PCB | null = [...left].sort((a, b) => a.id - b.id)[0]!;
  while (j && !onPath.has(j.id)) {
    onPath.set(j.id, path.length);
    path.push(j);
    j = next(j);
  }
  const cycle = j ? path.slice(onPath.get(j.id)) : path.slice(-1);
  return { cycle: cycle.map(c => c.id), locks: cycle.map(c => c.wantsLock!), stuck: [...stuck].sort((a, b) => a - b) };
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
