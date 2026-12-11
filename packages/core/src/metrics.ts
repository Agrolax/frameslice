import type { FrameRecord, PCB } from './types';

/**
 * Fairness index from the plan: 1 - sum|share_i - 1/n| / (2 (1 - 1/n)).
 * 1 = every job got the same share of bursts, 0 = one job got everything.
 */
export function fairnessIndex(counts: readonly number[]): number {
  const n = counts.length;
  if (n <= 1) return 1;
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return 1;
  const deviation = counts.reduce((acc, c) => acc + Math.abs(c / total - 1 / n), 0);
  return 1 - deviation / (2 * (1 - 1 / n));
}

export interface JobMetrics {
  id: number;
  name: string;
  served: number;
  maxWaitFrames: number;
  meanCostMs: number;
  /** Frames since last submit at the end of the run (-1 = never served). */
  staleness: number;
}

export interface Metrics {
  frames: number;
  /** % of settled, non-deferred frames whose measured time went over budget. */
  missPct: number;
  /** % of frames skipped because too many were in flight. */
  deferredPct: number;
  /** Fairness of bursts across scheduled (non-mandatory) jobs. */
  fairness: number;
  /** Worst wait of any scheduled job, in frames. */
  maxWaitFrames: number;
  meanOverheadMs: number;
  jobs: JobMetrics[];
}

export function computeMetrics(trace: readonly FrameRecord[], jobs: readonly PCB[], nowFrame: number): Metrics {
  const settled = trace.filter(f => !f.deferred && f.actualMs !== null);
  const misses = settled.filter(f => (f.actualMs ?? 0) > f.budgetMs).length;
  const deferred = trace.filter(f => f.deferred).length;
  const scheduled = jobs.filter(j => !j.mandatory && j.state !== 'TERMINATED');
  const overhead = trace.reduce((a, f) => a + f.overheadMs, 0);

  return {
    frames: trace.length,
    missPct: settled.length ? (100 * misses) / settled.length : 0,
    deferredPct: trace.length ? (100 * deferred) / trace.length : 0,
    fairness: fairnessIndex(scheduled.map(j => j.served)),
    maxWaitFrames: scheduled.reduce((m, j) => Math.max(m, j.maxWaitFrames), 0),
    meanOverheadMs: trace.length ? overhead / trace.length : 0,
    jobs: jobs.map(j => ({
      id: j.id,
      name: j.name,
      served: j.served,
      maxWaitFrames: j.maxWaitFrames,
      meanCostMs: j.served ? j.totalMs / j.served : 0,
      staleness: j.lastServedFrame < 0 ? -1 : nowFrame - j.lastServedFrame,
    })),
  };
}
