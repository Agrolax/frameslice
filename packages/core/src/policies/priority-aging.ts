import type { PCB, Policy } from '../types';

export interface PriorityAgingOptions {
  /** Priority gained per frame of waiting. 0 = plain priority (can starve). */
  k?: number;
}

/** Highest effective priority first, where
 *   effective = base + k * waitFrames.
 * With k = 0 low-priority jobs can starve; any k > 0 lets them catch up. */
export class PriorityAging implements Policy {
  readonly name: string;
  readonly blocksOnMiss = false;
  readonly k: number;

  constructor(opts: PriorityAgingOptions = {}) {
    this.k = opts.k ?? 0.2;
    this.name = this.k > 0 ? `Priority + aging (k=${this.k})` : 'Priority';
  }

  effective(j: PCB): number {
    return j.basePriority + this.k * j.waitFrames;
  }

  pick(eligible: readonly PCB[]): PCB | null {
    let best: PCB | null = null;
    let bestScore = -Infinity;
    for (const j of eligible) {
      const s = this.effective(j);
      if (s > bestScore || (s === bestScore && best && (j.readySince < best.readySince || (j.readySince === best.readySince && j.id < best.id)))) {
        best = j;
        bestScore = s;
      }
    }
    return best;
  }

  onFrameEnd(all: readonly PCB[]): void {
    for (const j of all) j.effectivePriority = this.effective(j);
  }
}
