import type { PCB, Policy } from '../types';

/** First come, first served: the job that has been READY longest goes first.
 * blocksOnMiss = true, so a heavy job at the head stalls the queue (convoy effect). */
export class FCFS implements Policy {
  readonly name = 'FCFS';
  readonly blocksOnMiss = true;

  pick(eligible: readonly PCB[]): PCB | null {
    let best: PCB | null = null;
    for (const j of eligible) {
      if (!best || j.readySince < best.readySince || (j.readySince === best.readySince && j.id < best.id)) best = j;
    }
    return best;
  }
}
