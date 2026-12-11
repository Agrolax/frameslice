import type { Adapter, BatchResult, PCB } from '@frameslice/core';
import { mulberry32 } from './rng';

/** What a fake job costs. Put this in JobSpec.handle. */
export interface FakeJob {
  /** Mean GPU time per burst, in ms. */
  meanMs: number;
  /** Relative jitter, 0 to 1. 0.1 = +/-10% uniform noise. Default 0.1. */
  jitter?: number;
}

export interface FakeAdapterOptions {
  seed?: number;
  /** Multiplies every job's cost. 1 = normal, 2 = GPU twice as busy. */
  pressure?: number;
  /** Fixed cost per job for pass setup, in ms. Default 0.05. */
  perJobOverheadMs?: number;
  /** When false, perJobMs is null, like a GPU without timestamp queries. */
  perJobTiming?: boolean;
}

/**
 * A GPU stand-in with seeded random costs. It lets the core run in Node, so
 * tests and benchmark sweeps are repeatable and need no graphics card.
 */
export class FakeAdapter implements Adapter {
  pressure: number;
  readonly perJobOverheadMs: number;
  readonly perJobTiming: boolean;
  private rand: () => number;
  /** Every batch in submit order, for assertions. */
  readonly log: { frame: number; jobs: string[]; totalMs: number }[] = [];

  constructor(opts: FakeAdapterOptions = {}) {
    this.rand = mulberry32(opts.seed ?? 1);
    this.pressure = opts.pressure ?? 1;
    this.perJobOverheadMs = opts.perJobOverheadMs ?? 0.05;
    this.perJobTiming = opts.perJobTiming ?? true;
  }

  sample(job: FakeJob): number {
    const jitter = job.jitter ?? 0.1;
    const noise = 1 + jitter * (2 * this.rand() - 1);
    return Math.max(0, job.meanMs * this.pressure * noise);
  }

  async runBatch(batch: readonly PCB[], frame: number): Promise<BatchResult> {
    const perJob = new Map<number, number>();
    let total = 0;
    for (const j of batch) {
      const ms = this.sample(j.handle as FakeJob) + this.perJobOverheadMs;
      perJob.set(j.id, ms);
      total += ms;
    }
    this.log.push({ frame, jobs: batch.map(j => j.name), totalMs: total });
    return { frame, perJobMs: this.perJobTiming ? perJob : null, totalMs: total };
  }
}
