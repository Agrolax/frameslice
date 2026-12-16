/**
 * Plain-language explanations of what the scheduler did, built from the
 * decisions it records each frame (FrameRecord.decisions). Pure: no DOM.
 */
import type { Decision, FrameRecord, PCB } from '@frameslice/core';
import { fmtMs, jobColor } from './model';

export type Verdict = 'ran' | 'skipped' | 'waited' | 'idle' | 'busy' | 'deferred';

export interface Explained {
  verdict: Verdict;
  /** One or two words: "Ran", "Skipped", ... */
  word: string;
  /** Why, in a sentence. */
  reason: string;
}

const ms = (x: number) => `${fmtMs(Math.max(0, x))} ms`;

export function explainDecision(d: Decision, policyName: string, budgetMs: number): Explained {
  const fcfs = /^FCFS/i.test(policyName);
  switch (d.outcome) {
    case 'ran':
      return d.mandatory
        ? { verdict: 'ran', word: 'Ran', reason: 'It runs every frame, before anything else.' }
        : {
            verdict: 'ran',
            word: 'Ran',
            reason:
              d.costEstMs > d.budgetLeftMs
                ? `Needs about ${ms(d.costEstMs)}, more than the ${ms(d.budgetLeftMs)} left, but it was the first optional job picked, so it ran anyway (a job is never stuck only for its size).`
                : `Needs about ${ms(d.costEstMs)}; ${ms(d.budgetLeftMs)} of the budget was left.`,
          };
    case 'too-big':
      return {
        verdict: 'skipped',
        word: 'Skipped',
        reason:
          `Needs about ${ms(d.costEstMs)}, but only ${ms(d.budgetLeftMs)} of the ${ms(budgetMs)} budget was left.` +
          (fcfs ? ' FCFS stops at this job, so every job behind it waits too.' : ''),
      };
    case 'behind-miss':
      return {
        verdict: 'waited',
        word: 'Waited',
        reason: 'FCFS takes jobs strictly in order and stopped at an earlier job that did not fit.',
      };
    case 'not-picked':
      return { verdict: 'waited', word: 'Waited', reason: 'Ready, but the policy picked nothing more this frame.' };
    case 'no-work':
      return {
        verdict: 'idle',
        word: 'Idle',
        reason: 'Nothing to do this frame, so it waits without aging, like a process waiting on I/O.',
      };
    case 'waiting-deps':
      return { verdict: 'waited', word: 'Waited', reason: 'A job it depends on has not finished yet.' };
    case 'waiting-lock':
      return {
        verdict: 'waited',
        word: 'Stuck on a lock',
        reason: 'It needs a lock another job holds, so it waits and keeps the locks it already has.',
      };
    case 'in-flight':
      return { verdict: 'busy', word: 'On the GPU', reason: 'Its batch from an earlier frame is still on the GPU.' };
    case 'deferred':
      return {
        verdict: 'deferred',
        word: 'Frame skipped',
        reason: 'Two earlier batches were still on the GPU, so the scheduler sent nothing new this frame.',
      };
  }
}

export interface InspectRow {
  id: number;
  name: string;
  label: string;
  color: string;
  mandatory: boolean;
  /** Pick order among jobs that ran (1 = first), or null. */
  order: number | null;
  costEstMs: number;
  budgetLeftMs: number;
  explained: Explained;
}

export interface FrameInspection {
  frame: number;
  budgetMs: number;
  /** Sum of the cost estimates of the jobs that ran. */
  plannedMs: number;
  /** Measured time of the batch, once the GPU reported it. */
  actualMs: number | null;
  deferred: boolean;
  /** One sentence for the whole frame. */
  headline: string;
  rows: InspectRow[];
  /** The jobs that ran, in order, with their estimates: for a budget bar. */
  segments: { label: string; color: string; ms: number }[];
}

const RANK: Record<Verdict, number> = { ran: 0, skipped: 1, waited: 2, busy: 3, deferred: 4, idle: 5 };

export function inspectFrame(
  rec: FrameRecord,
  jobs: readonly PCB[],
  policyName: string,
  labels: Readonly<Record<string, string>> = {},
): FrameInspection {
  const byId = new Map(jobs.map(j => [j.id, j]));
  const decisions = rec.decisions ?? [];
  const ranOrder = new Map(rec.batch.map((id, i) => [id, i + 1]));
  const rows: InspectRow[] = decisions.map(d => {
    const j = byId.get(d.id);
    return {
      id: d.id,
      name: d.name,
      label: labels[d.name] ?? d.name,
      color: j?.color ?? jobColor(d.id),
      mandatory: !!d.mandatory,
      order: ranOrder.get(d.id) ?? null,
      costEstMs: d.costEstMs,
      budgetLeftMs: d.budgetLeftMs,
      explained: explainDecision(d, policyName, rec.budgetMs),
    };
  });
  rows.sort((a, b) => RANK[a.explained.verdict] - RANK[b.explained.verdict] || (a.order ?? 99) - (b.order ?? 99) || a.id - b.id);
  const segments = rows
    .filter(r => r.explained.verdict === 'ran')
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map(r => ({ label: r.label, color: r.color, ms: r.costEstMs }));

  const ran = rows.filter(r => r.explained.verdict === 'ran' && !r.mandatory).length;
  const skipped = rows.filter(r => r.explained.verdict === 'skipped').length;
  const waited = rows.filter(r => r.explained.verdict === 'waited').length;
  const idle = rows.filter(r => r.explained.verdict === 'idle').length;
  let headline: string;
  if (rec.deferred) headline = 'Nothing was sent this frame: two earlier batches were still on the GPU.';
  else {
    const parts = [`${ran} optional ${ran === 1 ? 'job' : 'jobs'} ran`];
    if (skipped) parts.push(`${skipped} did not fit the budget`);
    if (waited) parts.push(`${waited} waited`);
    if (idle) parts.push(`${idle} had nothing to do`);
    headline = parts.join(', ') + '.';
  }
  return {
    frame: rec.frame,
    budgetMs: rec.budgetMs,
    plannedMs: rec.predictedMs,
    actualMs: rec.actualMs,
    deferred: rec.deferred,
    headline,
    rows,
    segments,
  };
}

export interface NowOptions {
  labels?: Readonly<Record<string, string>>;
  /** What a viewer sees when the job does not run. */
  effects?: Readonly<Record<string, string>>;
  /** Frames to look back over. Default 120. */
  window?: number;
}

/** Frames per second over the records, from their timestamps; null without them. */
export function framesPerSecond(recs: readonly FrameRecord[]): number | null {
  const a = recs.find(r => r.timeMs !== undefined);
  const b = [...recs].reverse().find(r => r.timeMs !== undefined);
  if (!a || !b || b.frame <= a.frame || b.timeMs! <= a.timeMs!) return null;
  return ((b.frame - a.frame) * 1000) / (b.timeMs! - a.timeMs!);
}

/**
 * A few sentences on what is going on right now: which jobs are starved and
 * why, whether frames fit the budget, whether the GPU is behind.
 */
export function summarizeNow(trace: readonly FrameRecord[], jobs: readonly PCB[], opts: NowOptions = {}): string[] {
  const window = opts.window ?? 120;
  const recs = trace.slice(Math.max(0, trace.length - window));
  if (recs.length < 10) return ['Collecting frames…'];
  const last = recs[recs.length - 1]!;
  const fps = framesPerSecond(recs);
  const secs = (frames: number) => (fps ? ` (about ${(frames / fps).toFixed(1)} s)` : '');
  const out: string[] = [];

  for (const j of jobs) {
    if (j.mandatory || j.state === 'TERMINATED') continue;
    let lastRan = -1;
    let skipped = 0;
    let withWork = 0;
    let lastSkip: Decision | null = null;
    for (const r of recs) {
      const d = r.decisions?.find(x => x.id === j.id);
      if (!d) continue;
      if (d.outcome === 'ran') lastRan = r.frame;
      if (d.outcome !== 'no-work' && d.outcome !== 'deferred') withWork++;
      if (d.outcome === 'too-big' || d.outcome === 'behind-miss') {
        skipped++;
        lastSkip = d;
      }
    }
    const since = lastRan < 0 ? recs.length : last.frame - lastRan;
    if (since >= 30 && withWork > 0 && skipped >= withWork * 0.5) {
      const label = opts.labels?.[j.name] ?? j.name;
      const effect = opts.effects?.[j.name];
      const why =
        lastSkip?.outcome === 'behind-miss'
          ? 'it is stuck behind a job that does not fit (FCFS stops at the first miss)'
          : `it needs about ${fmtMs(lastSkip?.costEstMs ?? j.costEstMs)} ms and never finds that much budget left after the jobs ahead of it`;
      out.push(
        `${label} is starved: it has had work but has not run for ${lastRan < 0 ? `the last ${since}` : since} frames${secs(since)}, because ${why}.` +
          (effect ? ` In the scene: ${effect}.` : ''),
      );
    }
  }

  const timed = recs.filter(r => r.actualMs !== null && !r.deferred);
  if (timed.length >= 10) {
    const over = timed.filter(r => r.actualMs! > r.budgetMs).length;
    if (over > timed.length * 0.4) {
      const avg = timed.reduce((a, r) => a + r.actualMs!, 0) / timed.length;
      // The biggest optional job that keeps running is the likely cause.
      const runs = new Map<number, number>();
      for (const r of recs) for (const id of r.batch) runs.set(id, (runs.get(id) ?? 0) + 1);
      const heavy = jobs
        .filter(j => !j.mandatory && (runs.get(j.id) ?? 0) > recs.length * 0.3)
        .sort((a, b) => b.costEstMs - a.costEstMs)[0];
      out.push(
        `Frames run over budget: ${Math.round((over / timed.length) * 100)}% of recent frames, ${fmtMs(avg)} ms on average against ${fmtMs(last.budgetMs)} ms, so the scene stutters.` +
          (heavy && heavy.costEstMs > last.budgetMs * 0.4
            ? ` ${opts.labels?.[heavy.name] ?? heavy.name} keeps running and takes about ${fmtMs(heavy.costEstMs)} ms of it.`
            : ''),
      );
    }
  }

  const deferred = recs.filter(r => r.deferred).length;
  if (deferred > recs.length * 0.15) {
    out.push(
      `The GPU is behind: ${Math.round((deferred / recs.length) * 100)}% of recent frames sent nothing, because two batches were still on the GPU.`,
    );
  }

  if (out.length === 0) out.push('Everything is keeping up: every job with work got a turn recently, and frames fit the budget.');
  return out;
}
