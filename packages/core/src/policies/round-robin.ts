import type { PCB, Policy, SchedContext } from '../types';

/**
 * Round Robin. The quantum is one burst per frame, and jobs are visited in a
 * fixed cyclic order (by id). Each frame starts at the first job that missed
 * its turn last frame, so every job reaches the front of the line in turn.
 * Without that rotation the same few jobs fill every frame and the rest starve.
 */
export class RoundRobin implements Policy {
  readonly name = 'Round Robin';
  readonly blocksOnMiss = false;
  /** Id of the job this frame's turn starts at. */
  private start = 0;

  pick(eligible: readonly PCB[], ctx: SchedContext): PCB | null {
    if (eligible.length === 0) return null;
    const scheduled = ctx.batch.filter(j => !j.mandatory);
    const after = scheduled.length > 0 ? scheduled[scheduled.length - 1]!.id : this.start - 1;
    const sorted = [...eligible].sort((a, b) => a.id - b.id);
    return sorted.find(j => j.id > after) ?? sorted[0]!;
  }

  onFrameEnd(all: readonly PCB[], frame: number): void {
    const ring = all.filter(j => !j.mandatory && j.state !== 'TERMINATED').sort((a, b) => a.id - b.id);
    if (ring.length === 0) return;
    const from = Math.max(0, ring.findIndex(j => j.id >= this.start));
    const order = [...ring.slice(from), ...ring.slice(0, from)];
    const missed = order.find(j => j.lastServedFrame !== frame);
    // Everyone got a turn: just move the start one step along.
    this.start = missed ? missed.id : order[1 % order.length]!.id;
  }
}
