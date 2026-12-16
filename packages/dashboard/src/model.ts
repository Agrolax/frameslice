/**
 * Pure data shaping for the dashboard. Nothing in this file touches the DOM,
 * so it runs (and is tested) in Node.
 */
import { FCFS, PriorityAging, RoundRobin, SJF } from '@frameslice/core';
import type { Decision, DecisionOutcome, FrameRecord, JobId, Metrics, PCB, Policy, State, TransitionEvent } from '@frameslice/core';

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

/** The five policies the switcher offers, in display order. */
export function defaultPolicies(): Record<string, () => Policy> {
  return {
    FCFS: () => new FCFS(),
    SJF: () => new SJF(),
    'Round Robin': () => new RoundRobin(),
    Priority: () => new PriorityAging({ k: 0 }),
    'Priority + aging': () => new PriorityAging(),
  };
}

/** Which switcher entry the running policy came from, matched by Policy.name. */
export function matchPolicyKey(current: Policy, factories: Record<string, () => Policy>): string | null {
  for (const [key, make] of Object.entries(factories)) {
    if (make().name === current.name) return key;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** Last `n` items without copying the whole array (trace grows without bound). */
export function tail<T>(arr: readonly T[], n: number): T[] {
  if (n <= 0) return [];
  return arr.slice(Math.max(0, arr.length - n));
}

/** The frame the scheduler most recently ticked, or 0 before the first tick. */
export function currentFrame(trace: readonly FrameRecord[]): number {
  return trace.length > 0 ? trace[trace.length - 1]!.frame : 0;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
  return ms < 10 ? ms.toFixed(2) : ms.toFixed(1);
}

export function fmtNum(x: number): string {
  if (!Number.isFinite(x)) return '–';
  return Number.isInteger(x) ? String(x) : x.toFixed(1);
}

// ---------------------------------------------------------------------------
// Transition log: per-job state over recent frames, from transition events
// ---------------------------------------------------------------------------

interface LoggedTransition {
  frame: number;
  to: State;
}

/**
 * Remembers state changes per job so the Gantt chart can tell "waiting",
 * "blocked" and "in flight" apart for past frames.
 *
 * COMPLETED is dropped: the scheduler emits it at settle time but stamps it
 * with the batch's (older) frame, and the job moves on to READY in the same
 * step, so it would only blur the in-flight span. With it gone, each job's
 * entries are in non-decreasing frame order.
 */
export class TransitionLog {
  private readonly byJob = new Map<JobId, LoggedTransition[]>();

  record(ev: TransitionEvent): void {
    if (ev.to === 'COMPLETED') return;
    let list = this.byJob.get(ev.id);
    if (!list) this.byJob.set(ev.id, (list = []));
    list.push({ frame: ev.frame, to: ev.to });
  }

  /** Seed a job's state as known from frame `frame` on (e.g. at mount time). */
  seed(id: JobId, state: State, frame: number): void {
    if (state === 'COMPLETED') return;
    if (!this.byJob.has(id)) this.byJob.set(id, [{ frame, to: state }]);
  }

  /**
   * State of job `id` at the end of each frame in `frames` (ascending), or
   * undefined where nothing is known yet. One pass: O(events + frames).
   */
  statesOver(id: JobId, frames: readonly number[]): (State | undefined)[] {
    const list = this.byJob.get(id) ?? [];
    const out: (State | undefined)[] = new Array(frames.length);
    let i = 0;
    let cur: State | undefined;
    for (let c = 0; c < frames.length; c++) {
      const f = frames[c]!;
      while (i < list.length && list[i]!.frame <= f) cur = list[i++]!.to;
      out[c] = cur;
    }
    return out;
  }

  /** Drop entries older than `minFrame`, keeping the last one before it. */
  prune(minFrame: number): void {
    for (const list of this.byJob.values()) {
      let cut = 0;
      while (cut + 1 < list.length && list[cut + 1]!.frame <= minFrame) cut++;
      if (cut > 0) list.splice(0, cut);
    }
  }

  forget(id: JobId): void {
    this.byJob.delete(id);
  }

  size(id: JobId): number {
    return this.byJob.get(id)?.length ?? 0;
  }
}

// ---------------------------------------------------------------------------
// Gantt model
// ---------------------------------------------------------------------------

/**
 * One cell of the chart.
 * - ran: the job was in that frame's batch
 * - inflight: submitted earlier, GPU not done yet
 * - blocked: waiting on a dependency
 * - waiting: READY but not picked
 * - skipped: ready, but its cost estimate did not fit the budget left
 * - idle: had nothing to do
 * - absent: not registered yet, or terminated
 */
export type CellKind = 'ran' | 'inflight' | 'blocked' | 'waiting' | 'skipped' | 'idle' | 'absent';

export interface GanttRow {
  id: JobId;
  name: string;
  mandatory: boolean;
  /** The job's own display color (JobSpec.color) or one from the palette. */
  color: string;
  cells: CellKind[];
  /** The scheduler's own reason per cell, when the trace carries decisions. */
  outcomes: (Decision | null)[];
  /** Frames in the window where the job ran. */
  ranCount: number;
  /** A plain name for the lane, when the host gave one. */
  label?: string;
}

export interface GanttColumn {
  frame: number;
  deferred: boolean;
  budgetMs: number;
  predictedMs: number;
  actualMs: number | null;
  /** actualMs > budgetMs. */
  miss: boolean;
  /** When the frame was ticked (ms), if the scheduler stamped it. */
  timeMs: number | null;
}

export interface GanttModel {
  /** Columns oldest first; length <= window. */
  columns: GanttColumn[];
  rows: GanttRow[];
  /** Number of columns the chart is laid out for (the window size). */
  window: number;
  /** Top of the ms scale for the predicted/actual strip. */
  scaleMs: number;
}

export interface GanttOptions {
  /** Leave out mandatory jobs (they run every frame; the strip shows their time). */
  hideMandatory?: boolean;
  /** Plain lane names by job name. */
  labels?: Readonly<Record<string, string>>;
}

export function buildGanttModel(
  trace: readonly FrameRecord[],
  jobs: readonly PCB[],
  window = 120,
  log?: TransitionLog,
  opts: GanttOptions = {},
): GanttModel {
  const recs = tail(trace, window);
  const frames = recs.map(r => r.frame);
  const firstFrame = frames.length > 0 ? frames[0]! : 0;

  const columns: GanttColumn[] = recs.map(r => ({
    frame: r.frame,
    deferred: r.deferred,
    budgetMs: r.budgetMs,
    predictedMs: r.predictedMs,
    actualMs: r.actualMs,
    miss: r.actualMs !== null && r.actualMs > r.budgetMs,
    timeMs: r.timeMs ?? null,
  }));
  // The scheduler's reasons, per column and job.
  const why: (Map<JobId, Decision> | null)[] = recs.map(r =>
    r.decisions ? new Map(r.decisions.map(d => [d.id, d])) : null,
  );

  // Which column each job ran in.
  const ranAt = new Map<JobId, Set<number>>();
  recs.forEach((r, c) => {
    for (const id of r.batch) {
      let s = ranAt.get(id);
      if (!s) ranAt.set(id, (s = new Set()));
      s.add(c);
    }
  });

  const rows: GanttRow[] = [];
  for (const j of [...jobs].sort((a, b) => a.id - b.id)) {
    if (opts.hideMandatory && j.mandatory) continue;
    const ran = ranAt.get(j.id);
    // Terminated jobs drop off once they have scrolled out of the window.
    if (j.state === 'TERMINATED' && !ran) {
      const states = log?.statesOver(j.id, [firstFrame]);
      if (!states || states[0] === 'TERMINATED' || states[0] === undefined) continue;
    }
    const states = log ? log.statesOver(j.id, frames) : null;
    const cells: CellKind[] = new Array(frames.length);
    const outcomes: (Decision | null)[] = new Array(frames.length).fill(null);
    let ranCount = 0;
    for (let c = 0; c < frames.length; c++) {
      const d = why[c]?.get(j.id) ?? null;
      outcomes[c] = d;
      if (ran?.has(c)) {
        cells[c] = 'ran';
        ranCount++;
        continue;
      }
      if (d) {
        cells[c] = cellForOutcome(d.outcome);
        continue;
      }
      const f = frames[c]!;
      if (f < j.arrivalFrame) {
        cells[c] = 'absent';
        continue;
      }
      cells[c] = cellFor(states ? states[c] : undefined);
    }
    const label = opts.labels?.[j.name];
    rows.push({
      id: j.id,
      name: j.name,
      mandatory: j.mandatory,
      color: j.color ?? jobColor(j.id),
      cells,
      outcomes,
      ranCount,
      ...(label ? { label } : {}),
    });
  }

  let peak = 0;
  for (const col of columns) {
    peak = Math.max(peak, col.budgetMs, col.predictedMs, col.actualMs ?? 0);
  }
  const scaleMs = niceCeil(Math.max(1, peak * 1.1));

  return { columns, rows, window: Math.max(1, Math.floor(window)), scaleMs };
}

export function cellForOutcome(o: DecisionOutcome): CellKind {
  switch (o) {
    case 'ran':
      return 'ran';
    case 'too-big':
      return 'skipped';
    case 'no-work':
      return 'idle';
    case 'waiting-deps':
    case 'waiting-lock':
      return 'blocked';
    case 'in-flight':
      return 'inflight';
    default:
      return 'waiting';
  }
}

function cellFor(state: State | undefined): CellKind {
  switch (state) {
    case 'BLOCKED':
      return 'blocked';
    case 'SUBMITTED':
      return 'inflight';
    case 'NEW':
    case 'TERMINATED':
      return 'absent';
    default:
      return 'waiting';
  }
}

/** Rounds up to 1, 2, 2.5 or 5 times a power of ten, for a tidy axis. */
export function niceCeil(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x - 1e-9) return m * p;
  return 10 * p;
}

// ---------------------------------------------------------------------------
// PCB table
// ---------------------------------------------------------------------------

export interface PcbRow {
  id: JobId;
  name: string;
  state: State;
  mandatory: boolean;
  basePriority: number;
  effectivePriority: number;
  costEstMs: number;
  waitFrames: number;
  maxWaitFrames: number;
  served: number;
  /** frame - lastServedFrame, or null if never served. */
  staleness: number | null;
}

export function buildPcbRows(jobs: readonly PCB[], frame: number): PcbRow[] {
  return [...jobs]
    .sort((a, b) => a.id - b.id)
    .map(j => ({
      id: j.id,
      name: j.name,
      state: j.state,
      mandatory: j.mandatory,
      basePriority: j.basePriority,
      effectivePriority: j.effectivePriority,
      costEstMs: j.costEstMs,
      waitFrames: j.waitFrames,
      maxWaitFrames: j.maxWaitFrames,
      served: j.served,
      staleness: j.lastServedFrame < 0 ? null : Math.max(0, frame - j.lastServedFrame),
    }));
}

/** Table cell text for each column, in display order. */
export const PCB_COLUMNS = [
  { key: 'id', label: 'ID', title: 'Job id' },
  { key: 'name', label: 'Name', title: 'Job name' },
  { key: 'state', label: 'State', title: 'Process state' },
  { key: 'prio', label: 'Prio', title: 'Base priority' },
  { key: 'eff', label: 'Eff', title: 'Effective priority (base + aging)' },
  { key: 'cost', label: 'Est ms', title: 'Estimated cost per burst (EMA), ms' },
  { key: 'wait', label: 'Wait', title: 'Frames since last picked' },
  { key: 'maxWait', label: 'Max wait', title: 'Longest wait seen, frames' },
  { key: 'served', label: 'Served', title: 'Bursts completed' },
  { key: 'stale', label: 'Stale', title: 'Frames since last submit (frame - lastServedFrame)' },
] as const;

export type PcbColumnKey = (typeof PCB_COLUMNS)[number]['key'];

export function pcbCellText(row: PcbRow): Record<PcbColumnKey, string> {
  return {
    id: String(row.id),
    name: row.name,
    state: row.state,
    prio: row.mandatory ? '–' : fmtNum(row.basePriority),
    eff: row.mandatory ? '–' : fmtNum(row.effectivePriority),
    cost: fmtMs(row.costEstMs),
    wait: String(row.waitFrames),
    maxWait: String(row.maxWaitFrames),
    served: String(row.served),
    stale: row.staleness === null ? '–' : String(row.staleness),
  };
}

// ---------------------------------------------------------------------------
// Metrics panel
// ---------------------------------------------------------------------------

export type Tone = 'good' | 'warn' | 'bad';

export interface MetricTile {
  key: 'miss' | 'deferred' | 'fairness' | 'maxWait' | 'overhead';
  label: string;
  value: string;
  unit: string;
  tone: Tone;
}

export function buildMetricTiles(m: Metrics): MetricTile[] {
  const tone = (bad: boolean, warn: boolean): Tone => (bad ? 'bad' : warn ? 'warn' : 'good');
  return [
    {
      key: 'miss',
      label: 'Budget miss',
      value: m.missPct.toFixed(1),
      unit: '%',
      tone: tone(m.missPct > 10, m.missPct > 2),
    },
    {
      key: 'deferred',
      label: 'Deferred',
      value: m.deferredPct.toFixed(1),
      unit: '%',
      tone: tone(m.deferredPct > 20, m.deferredPct > 5),
    },
    {
      key: 'fairness',
      label: 'Fairness',
      value: m.fairness.toFixed(2),
      unit: '',
      tone: tone(m.fairness < 0.5, m.fairness < 0.8),
    },
    {
      key: 'maxWait',
      label: 'Max wait',
      value: String(m.maxWaitFrames),
      unit: 'frames',
      tone: tone(m.maxWaitFrames > 60, m.maxWaitFrames > 15),
    },
    {
      key: 'overhead',
      label: 'Overhead',
      value: m.meanOverheadMs < 1 ? (m.meanOverheadMs * 1000).toFixed(0) : m.meanOverheadMs.toFixed(2),
      unit: m.meanOverheadMs < 1 ? 'µs' : 'ms',
      tone: tone(m.meanOverheadMs > 1, m.meanOverheadMs > 0.25),
    },
  ];
}

// ---------------------------------------------------------------------------
// Colors
// ---------------------------------------------------------------------------

/** Distinct mid-saturation hues that read on a light background and a projector. */
export const JOB_PALETTE = [
  '#2f6fdf', // blue
  '#e0782b', // orange
  '#1f9d74', // green
  '#c2408f', // magenta
  '#7a55d6', // violet
  '#c9a21a', // mustard
  '#1b98b5', // teal
  '#d44b4b', // red
  '#5e8a2a', // olive
  '#8a6146', // brown
] as const;

/** Palette color by id; used when a job has no JobSpec.color of its own. */
export function jobColor(id: JobId): string {
  const n = JOB_PALETTE.length;
  return JOB_PALETTE[((id % n) + n) % n]!;
}
