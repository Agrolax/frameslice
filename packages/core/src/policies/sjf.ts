import type { PCB, Policy } from '../types';

/** Shortest job first, by the EMA cost estimate. Non-preemptive by nature.
 * Long jobs can starve when short ones keep filling the budget. */
export class SJF implements Policy {
  readonly name = 'SJF';
  readonly blocksOnMiss = false;

  pick(eligible: readonly PCB[]): PCB | null {
    let best: PCB | null = null;
    for (const j of eligible) {
      if (!best || j.costEstMs < best.costEstMs || (j.costEstMs === best.costEstMs && j.id < best.id)) best = j;
    }
    return best;
  }
}
