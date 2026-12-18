/**
 * Banker's algorithm (Dijkstra): deadlock avoidance for resources with
 * several units each.
 *
 * Every job declares up front the most it will ever hold of each resource
 * (its Max). A request is granted only if, after granting it, there is still
 * an order in which every job can get the rest of what it declared, run and
 * give everything back (a safe sequence). If no such order exists the state
 * is unsafe: the request waits, even when the units are free right now.
 *
 *   Need[i][r]      = Max[i][r] - Allocation[i][r]
 *   Available[r]    = units of r nobody holds
 *   safe            = Work starts as Available; repeatedly find a job with
 *                     Need <= Work, pretend it finishes (Work += Allocation),
 *                     until all have finished (safe) or none can (unsafe).
 */
import type { JobId, PCB } from './types';

export interface SafetyResult {
  safe: boolean;
  /** Indices of the jobs in an order that lets each finish. Partial when unsafe. */
  sequence: number[];
}

/** The textbook safety check. Rows are jobs, columns are resource types. */
export function safetyCheck(available: readonly number[], max: readonly (readonly number[])[], alloc: readonly (readonly number[])[]): SafetyResult {
  const n = max.length;
  const work = [...available];
  const done = new Array<boolean>(n).fill(false);
  const sequence: number[] = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (let i = 0; i < n; i++) {
      if (done[i]) continue;
      const row = max[i]!;
      const fits = row.every((m, r) => m - alloc[i]![r]! <= work[r]!);
      if (!fits) continue;
      for (let r = 0; r < work.length; r++) work[r]! += alloc[i]![r]!;
      done[i] = true;
      sequence.push(i);
      progress = true;
    }
  }
  return { safe: sequence.length === n, sequence };
}

/** Grants `request` to job `i` on paper and checks the result is still safe. */
export function requestSafe(
  i: number,
  request: readonly number[],
  available: readonly number[],
  max: readonly (readonly number[])[],
  alloc: readonly (readonly number[])[],
): SafetyResult & { fits: boolean } {
  const need = max[i]!.map((m, r) => m - alloc[i]![r]!);
  if (request.some((q, r) => q > need[r]!)) return { fits: false, safe: false, sequence: [] };
  if (request.some((q, r) => q > available[r]!)) return { fits: false, safe: false, sequence: [] };
  const avail = available.map((a, r) => a - request[r]!);
  const after = alloc.map((row, k) => (k === i ? row.map((a, r) => a + request[r]!) : [...row]));
  return { fits: true, ...safetyCheck(avail, max, after) };
}

/** The resource tables of the jobs that use locks, as Banker's sees them. */
export interface ResourceTable {
  /** Resource types, in a fixed order (the columns). */
  types: string[];
  /** Units of each type. */
  total: number[];
  available: number[];
  /** Jobs that declare any lock (the rows). */
  jobs: JobId[];
  max: number[][];
  alloc: number[][];
  need: number[][];
}

const count = (list: readonly string[], type: string) => list.reduce((a, l) => a + (l === type ? 1 : 0), 0);

/**
 * Builds the tables from the jobs: a job's `locks` list is its Max (a type
 * listed twice means two units), `held` is its Allocation. A type with no
 * capacity given has one unit.
 */
export function resourceTable(jobs: readonly PCB[], capacity: Readonly<Record<string, number>>): ResourceTable {
  const users = jobs.filter(j => j.locks.length > 0 && j.state !== 'TERMINATED');
  const types = [...new Set(users.flatMap(j => j.locks))].sort();
  const total = types.map(t => Math.max(1, capacity[t] ?? 1));
  const max = users.map(j => types.map(t => count(j.locks, t)));
  const alloc = users.map(j => types.map(t => count(j.held, t)));
  const available = types.map((_, r) => total[r]! - alloc.reduce((a, row) => a + row[r]!, 0));
  const need = max.map((row, i) => row.map((m, r) => m - alloc[i]![r]!));
  return { types, total, available, jobs: users.map(j => j.id), max, alloc, need };
}
