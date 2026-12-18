/**
 * Pure data shaping for the React dashboard: the Monitor table, one job's
 * trace, and the resource graph. No DOM and no React, so it runs in Node tests.
 */
import { findDeadlock, type DecisionOutcome, type FrameRecord, type JobId, type PCB, type State, type TransitionEvent } from '@frameslice/core';
import { jobColor, tail } from '@frameslice/dashboard';

/** A job that is ready, or had work, but has not run for this many frames reads as starving. */
export const STARVE_FRAMES = 60;
/** Frames the Monitor looks back over for "share" and the activity strip. */
export const MONITOR_WINDOW = 120;
/** Cells in the small activity strip on each Monitor row. */
export const SPARK_CELLS = 48;

export type Kind = 'CPU' | 'GPU';

/** One frame of one job, collapsed to what a person cares about. */
export type Beat = 'ran' | 'held' | 'waited' | 'locked' | 'idle' | 'busy' | 'none';

/** How each scheduler outcome reads in the strips: held = had work but the budget or policy said no. */
export function beatOf(o: DecisionOutcome | null | undefined): Beat {
  switch (o) {
    case 'ran':
      return 'ran';
    case 'too-big':
    case 'behind-miss':
    case 'not-picked':
      return 'held';
    case 'waiting-deps':
      return 'waited';
    case 'waiting-lock':
      return 'locked';
    case 'no-work':
      return 'idle';
    case 'in-flight':
    case 'deferred':
      return 'busy';
    default:
      return 'none';
  }
}

export type Health = 'running' | 'ok' | 'idle' | 'slow' | 'starving' | 'locked' | 'done';

export interface MonitorRow {
  id: JobId;
  name: string;
  label: string;
  color: string;
  kind: Kind | null;
  state: State;
  waitingFor: PCB['waitingFor'];
  mandatory: boolean;
  basePriority: number;
  effectivePriority: number;
  /** Cost estimate (EMA of measured bursts), ms. */
  estMs: number;
  /** Mean measured burst, ms; null before the first. */
  avgMs: number | null;
  /** Total measured GPU ms across all bursts. */
  totalMs: number;
  served: number;
  /** Frames in the window where it ran. */
  runs: number;
  /** Its share of the runs among scheduled jobs in the window, 0..100. */
  sharePct: number;
  /** Frames in the window where it had work but was held back (budget or policy). */
  held: number;
  waitNow: number;
  worstWait: number;
  /** Frames since it last ran, or null if it never has. */
  lastRanAgo: number | null;
  /** Estimate as a share of the frame budget, 0..100+. */
  budgetPct: number;
  health: Health;
  /** Oldest first, SPARK_CELLS long (padded with 'none'). */
  spark: Beat[];
}

export interface MonitorOptions {
  labels?: Readonly<Record<string, string>>;
  kinds?: Readonly<Record<string, Kind>>;
  window?: number;
  budgetMs?: number;
}

/** Rows for the task-manager table, in registration order. */
export function buildMonitorRows(jobs: readonly PCB[], trace: readonly FrameRecord[], opts: MonitorOptions = {}): MonitorRow[] {
  const window = opts.window ?? MONITOR_WINDOW;
  const recs = tail(trace, window);
  const now = recs.length ? recs[recs.length - 1]!.frame : 0;
  const budget = opts.budgetMs ?? (recs.length ? recs[recs.length - 1]!.budgetMs : 16);
  const beats = new Map<JobId, Beat[]>();
  for (const j of jobs) beats.set(j.id, []);
  for (const r of recs) {
    const seen = new Set<JobId>();
    for (const d of r.decisions ?? []) {
      beats.get(d.id)?.push(beatOf(d.outcome));
      seen.add(d.id);
    }
    // Older traces without decisions still know who ran.
    if (!r.decisions) for (const id of r.batch) (beats.get(id)?.push('ran'), seen.add(id));
    for (const [id, list] of beats) if (!seen.has(id)) list.push(r.deferred ? 'busy' : 'none');
  }
  const scheduledRuns = jobs
    .filter(j => !j.mandatory)
    .reduce((a, j) => a + (beats.get(j.id) ?? []).filter(b => b === 'ran').length, 0);

  return jobs.map(j => {
    const list = beats.get(j.id) ?? [];
    const runs = list.filter(b => b === 'ran').length;
    const held = list.filter(b => b === 'held').length;
    const lastRanAgo = j.lastServedFrame < 0 ? null : Math.max(0, now - j.lastServedFrame);
    const spark = tail(list, SPARK_CELLS);
    while (spark.length < SPARK_CELLS) spark.unshift('none');
    return {
      id: j.id,
      name: j.name,
      label: opts.labels?.[j.name] ?? j.name,
      color: j.color ?? jobColor(j.id),
      kind: opts.kinds?.[j.name] ?? null,
      state: j.state,
      waitingFor: j.waitingFor,
      mandatory: j.mandatory,
      basePriority: j.basePriority,
      effectivePriority: j.effectivePriority,
      estMs: j.costEstMs,
      avgMs: j.served ? j.totalMs / j.served : null,
      totalMs: j.totalMs,
      served: j.served,
      runs,
      sharePct: j.mandatory || scheduledRuns === 0 ? 0 : (100 * runs) / scheduledRuns,
      held,
      waitNow: j.waitFrames,
      worstWait: j.maxWaitFrames,
      lastRanAgo,
      budgetPct: budget > 0 ? (100 * j.costEstMs) / budget : 0,
      health: healthOf(j, held, list),
      spark,
    };
  });
}

function healthOf(j: PCB, held: number, list: readonly Beat[]): Health {
  if (j.state === 'TERMINATED') return 'done';
  if (j.state === 'SUBMITTED') return 'running';
  if (!j.mandatory && j.state === 'READY' && j.waitFrames >= STARVE_FRAMES) return 'starving';
  if (j.state === 'BLOCKED' && j.waitingFor === 'work') return 'idle';
  if (j.state === 'BLOCKED' && j.waitingFor === 'lock') return 'locked';
  // Held back in more than a third of the frames where it wanted to run.
  const wanted = list.filter(b => b === 'ran' || b === 'held').length;
  if (wanted > 6 && held / wanted > 0.34) return 'slow';
  return 'ok';
}

export type SortKey = 'job' | 'state' | 'priority' | 'est' | 'avg' | 'share' | 'held' | 'wait' | 'worst' | 'last';

export function sortRows(rows: readonly MonitorRow[], key: SortKey, desc: boolean): MonitorRow[] {
  const v = (r: MonitorRow): number | string => {
    switch (key) {
      case 'job':
        return r.label.toLowerCase();
      case 'state':
        return HEALTH_RANK[r.health];
      case 'priority':
        return r.effectivePriority;
      case 'est':
        return r.estMs;
      case 'avg':
        return r.avgMs ?? -1;
      case 'share':
        return r.sharePct;
      case 'held':
        return r.held;
      case 'wait':
        return r.waitNow;
      case 'worst':
        return r.worstWait;
      case 'last':
        return r.lastRanAgo ?? Number.MAX_SAFE_INTEGER;
    }
  };
  return [...rows].sort((a, b) => {
    const x = v(a);
    const y = v(b);
    const c = x < y ? -1 : x > y ? 1 : 0;
    return (desc ? -c : c) || a.id - b.id;
  });
}

const HEALTH_RANK: Record<Health, number> = { locked: 0, starving: 1, slow: 2, running: 3, ok: 4, idle: 5, done: 6 };

// ---------------------------------------------------------------------------
// One job's trace
// ---------------------------------------------------------------------------

export interface TraceEntry {
  frame: number;
  /** A state change, or a run of the same outcome collapsed into one line. */
  kind: 'state' | 'outcome';
  from?: State;
  to?: State;
  outcome?: DecisionOutcome;
  /** For an outcome run: how many frames in a row. */
  count: number;
  /** Last frame of the run. */
  until: number;
}

/**
 * The story of one job: its state changes and runs of the same scheduler
 * outcome, newest first. Runs are collapsed so "held back 40 frames in a
 * row" is one line, not forty.
 */
export function buildJobStory(
  id: JobId,
  trace: readonly FrameRecord[],
  events: readonly TransitionEvent[],
  window = 480,
  limit = 60,
): TraceEntry[] {
  const recs = tail(trace, window);
  const first = recs.length ? recs[0]!.frame : 0;
  const out: TraceEntry[] = [];
  let run: TraceEntry | null = null;
  for (const r of recs) {
    const d = r.decisions?.find(x => x.id === id);
    if (!d) continue;
    if (run && run.outcome === d.outcome && run.until === r.frame - 1) {
      run.count++;
      run.until = r.frame;
    } else {
      run = { frame: r.frame, kind: 'outcome', outcome: d.outcome, count: 1, until: r.frame };
      out.push(run);
    }
  }
  for (const e of events) {
    if (e.id !== id || e.frame < first) continue;
    if (e.to === 'COMPLETED') continue; // stamped with the batch's frame; READY follows at once
    out.push({ frame: e.frame, kind: 'state', from: e.from, to: e.to, count: 1, until: e.frame });
  }
  // Newest first; at the same frame the state change reads before the outcome.
  out.sort((a, b) => b.until - a.until || (a.kind === 'state' ? -1 : 1));
  return out.slice(0, limit);
}

/** Per-frame beats for one job, oldest first, for its lifeline strip. */
export function jobBeats(id: JobId, trace: readonly FrameRecord[], window: number): { frame: number; beat: Beat }[] {
  return tail(trace, window).map(r => {
    const d = r.decisions?.find(x => x.id === id);
    return { frame: r.frame, beat: d ? beatOf(d.outcome) : r.batch.includes(id) ? 'ran' : r.deferred ? 'busy' : 'none' };
  });
}

// ---------------------------------------------------------------------------
// Resource graph
// ---------------------------------------------------------------------------

export type NodeKind = 'job' | 'resource';
export type EdgeKind = 'holds' | 'wants' | 'waits-work' | 'waits-dep' | 'dep';

export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  sub: string;
  x: number;
  y: number;
  color: string;
  /** Jobs: health. Resources: how busy, 0..1. */
  health?: Health;
  load?: number;
  jobId?: JobId;
  state?: State;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  label?: string;
  /** Part of a deadlock cycle right now. */
  hot?: boolean;
}

export interface Graph {
  width: number;
  height: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  labels?: Readonly<Record<string, string>>;
  kinds?: Readonly<Record<string, Kind>>;
  /** Batches allowed on the GPU at once (the scheduler's maxInFlight). */
  slots?: number;
  /** Lock id to plain name. */
  lockLabels?: Readonly<Record<string, string>>;
  /** Units of each resource (one if not listed). */
  capacity?: Readonly<Record<string, number>>;
}

export const GRAPH_W = 960;
export const GRAPH_H = 620;

/**
 * A resource-allocation graph of the newest frame, drawn the way OS texts
 * draw them: a solid arrow from a resource to a job means the job holds it,
 * a dashed arrow from a job to a resource means the job is asking for it.
 *
 * Resources: the frame budget (what every optional job asks for each frame),
 * the GPU queue (a batch holds a slot until the GPU reports back) and
 * "new work" (the world producing chunks or tiles, like an I/O device).
 */
export function buildGraph(jobs: readonly PCB[], trace: readonly FrameRecord[], opts: GraphOptions = {}): Graph {
  const rec = trace.length ? trace[trace.length - 1]! : null;
  const rows = buildMonitorRows(jobs, trace, { ...opts, window: MONITOR_WINDOW });
  const byName = new Map(jobs.map(j => [j.id, j]));
  const decision = new Map((rec?.decisions ?? []).map(d => [d.id, d]));
  const live = rows.filter(r => r.state !== 'TERMINATED');
  const optional = live.filter(r => !r.mandatory);
  const mandatory = live.filter(r => r.mandatory);
  const cpu = optional.filter(r => (r.kind ?? 'GPU') === 'CPU');
  const gpu = optional.filter(r => (r.kind ?? 'GPU') !== 'CPU');

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const cx = GRAPH_W / 2;
  const inFlight = live.filter(r => r.state === 'SUBMITTED').length;
  const slots = opts.slots ?? 2;
  const budget = rec?.budgetMs ?? 16;
  const used = rec ? rec.predictedMs : 0;

  nodes.push({ id: 'r:budget', kind: 'resource', label: 'Frame budget', sub: `${used.toFixed(1)} of ${budget.toFixed(1)} ms`, x: cx, y: 100, color: '#e8833a', load: Math.min(1, used / budget) });
  nodes.push({ id: 'r:gpu', kind: 'resource', label: 'GPU queue', sub: `${inFlight ? 'busy' : 'free'}, ${slots} batches max`, x: cx, y: 270, color: '#8a8a8a', load: inFlight ? 1 : 0 });
  nodes.push({ id: 'r:work', kind: 'resource', label: 'New work', sub: 'world sends chunks', x: cx, y: 560, color: '#6e6e6e', load: 0 });

  const column = (list: MonitorRow[], x: number) => {
    const top = 70;
    const span = GRAPH_H - 140;
    list.forEach((r, i) => {
      const y = list.length === 1 ? top + span / 2 : top + (span * i) / (list.length - 1);
      nodes.push(jobNode(r, x, y));
    });
  };
  column(cpu.length ? cpu : gpu.slice(0, Math.ceil(gpu.length / 2)), 150);
  column(cpu.length ? gpu : gpu.slice(Math.ceil(gpu.length / 2)), GRAPH_W - 150);
  mandatory.forEach((r, i) => nodes.push(jobNode(r, cx + (i - (mandatory.length - 1) / 2) * 200, 415)));

  let blockedWork = 0;
  for (const r of live) {
    const id = `j:${r.id}`;
    const d = decision.get(r.id);
    // A job that ran holds a share of the budget and, until the GPU reports back, the queue.
    // One arrow says both; the budget box shows how much of it is taken.
    if (r.state === 'SUBMITTED') edges.push({ id: `${id}:gpu`, from: 'r:gpu', to: id, kind: 'holds' });
    if (d && (d.outcome === 'too-big' || d.outcome === 'behind-miss' || d.outcome === 'not-picked'))
      edges.push({ id: `${id}:want`, from: id, to: 'r:budget', kind: 'wants', label: d.outcome === 'too-big' ? 'does not fit' : 'not picked' });
    if (r.state === 'BLOCKED' && r.waitingFor === 'work') {
      edges.push({ id: `${id}:work`, from: id, to: 'r:work', kind: 'waits-work' });
      blockedWork++;
    }
    const job = byName.get(r.id);
    for (const dep of job?.deps ?? []) {
      const waiting = r.state === 'BLOCKED' && r.waitingFor === 'deps';
      edges.push({ id: `${id}:dep:${dep}`, from: id, to: `j:${dep}`, kind: waiting ? 'waits-dep' : 'dep', label: 'reads' });
    }
  }
  addLocks(jobs, nodes, edges, opts, at => {
    // Locks sit between the centre column and the jobs that use them.
    const near = at.map(id => nodes.find(n => n.id === `j:${id}`)).filter((n): n is GraphNode => !!n);
    const x = (near.reduce((a, n) => a + n.x, 0) / Math.max(1, near.length) + cx) / 2;
    const mid = near.reduce((a, n) => a + n.y, 0) / Math.max(1, near.length);
    return (i, n) => ({ x, y: Math.min(GRAPH_H - 50, Math.max(50, mid + (i - (n - 1) / 2) * 110)) });
  });
  const work = nodes.find(n => n.id === 'r:work')!;
  work.load = optional.length ? blockedWork / optional.length : 0;
  work.sub = blockedWork ? `${blockedWork} waiting for it` : 'nothing waiting';
  return { width: GRAPH_W, height: GRAPH_H, nodes, edges };
}

/** Lock boxes and their holds/asks arrows, red where they form a deadlock. */
function addLocks(
  jobs: readonly PCB[],
  nodes: GraphNode[],
  edges: GraphEdge[],
  opts: GraphOptions,
  place: (users: JobId[]) => (i: number, n: number) => { x: number; y: number },
): void {
  const users = jobs.filter(j => j.locks.length > 0 && j.state !== 'TERMINATED');
  if (!users.length) return;
  const locks = [...new Set(users.flatMap(j => j.locks))].sort();
  const dl = findDeadlock(jobs, opts.capacity);
  const inCycle = new Set(dl?.stuck ?? dl?.cycle ?? []);
  const pos = place(users.map(j => j.id));
  const name = (j: PCB) => opts.labels?.[j.name] ?? j.name;
  locks.forEach((l, i) => {
    const units = Math.max(1, opts.capacity?.[l] ?? 1);
    const holders = users.filter(j => j.held.includes(l));
    const used = users.reduce((n, j) => n + j.held.filter(h => h === l).length, 0);
    const waiters = users.filter(j => j.wantsLock === l && j.state === 'BLOCKED').length;
    const who = holders.length ? `held by ${holders.map(name).join(', ')}` : 'free';
    nodes.push({
      id: `l:${l}`,
      kind: 'resource',
      label: (opts.lockLabels?.[l] ?? l) + (units > 1 ? ` ×${units}` : ''),
      sub: (units > 1 ? `${used} of ${units} in use, ` : '') + who + (waiters ? `, ${waiters} waiting` : ''),
      ...pos(i, locks.length),
      color: dl && dl.locks.includes(l) ? '#e8833a' : '#8a8a8a',
      load: used / units,
    });
  });
  for (const j of users) {
    const held = new Map<string, number>();
    for (const l of j.held) held.set(l, (held.get(l) ?? 0) + 1);
    for (const [l, n] of held)
      edges.push({ id: `l:${l}:j:${j.id}`, from: `l:${l}`, to: `j:${j.id}`, kind: 'holds', hot: inCycle.has(j.id), ...(n > 1 ? { label: `${n} held` } : {}) });
    if (j.wantsLock && j.state === 'BLOCKED' && j.waitingFor === 'lock')
      edges.push({ id: `j:${j.id}:l:${j.wantsLock}`, from: `j:${j.id}`, to: `l:${j.wantsLock}`, kind: 'wants', label: 'waits', hot: inCycle.has(j.id) });
  }
}

export const LOCK_W = 640;
export const LOCK_H = 400;

/**
 * Just the jobs that use locks and the locks, as a small square: the textbook
 * picture of a two-job deadlock when the arrows go all the way round.
 */
export function buildLockGraph(jobs: readonly PCB[], trace: readonly FrameRecord[], opts: GraphOptions = {}): Graph {
  const rows = buildMonitorRows(jobs, trace, { ...opts, window: MONITOR_WINDOW });
  const byId = new Map(jobs.map(j => [j.id, j]));
  const users = rows.filter(r => (byId.get(r.id)?.locks.length ?? 0) > 0 && r.state !== 'TERMINATED');
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  // Corners: job, lock, job, lock, going round, so a cycle reads as a loop.
  const corners = [
    { x: 150, y: 80 },
    { x: LOCK_W - 150, y: 80 },
    { x: LOCK_W - 150, y: LOCK_H - 80 },
    { x: 150, y: LOCK_H - 80 },
  ];
  const lockCount = new Set(users.flatMap(r => byId.get(r.id)!.locks)).size;
  if (users.length <= 2 && lockCount <= 2) {
    users.forEach((r, i) => nodes.push(jobNode(r, corners[i * 2]!.x, corners[i * 2]!.y)));
    addLocks(jobs, nodes, edges, opts, () => i => corners[i * 2 + 1]!);
  } else {
    // Jobs down the left, resources down the right.
    const col = (i: number, n: number) => 60 + (n === 1 ? (LOCK_H - 120) / 2 : (i * (LOCK_H - 120)) / (n - 1));
    users.forEach((r, i) => nodes.push(jobNode(r, 150, col(i, users.length))));
    addLocks(jobs, nodes, edges, opts, () => (i, n) => ({ x: LOCK_W - 150, y: col(i, n) }));
  }
  return { width: LOCK_W, height: LOCK_H, nodes, edges };
}

function jobNode(r: MonitorRow, x: number, y: number): GraphNode {
  return {
    id: `j:${r.id}`,
    kind: 'job',
    label: r.label,
    sub: subFor(r),
    x,
    y,
    color: r.color,
    health: r.health,
    jobId: r.id,
    state: r.state,
  };
}

function subFor(r: MonitorRow): string {
  if (r.mandatory) return 'runs every frame';
  switch (r.health) {
    case 'running':
      return 'on the GPU now';
    case 'starving':
      return `waiting ${r.waitNow} frames`;
    case 'idle':
      return 'nothing to do';
    case 'locked':
      return `stuck ${r.waitNow} frames`;
    case 'slow':
      return `held back ${r.held}×`;
    case 'done':
      return 'finished';
    default:
      return r.lastRanAgo === null ? 'not run yet' : r.lastRanAgo === 0 ? 'ran this frame' : `ran ${r.lastRanAgo} frames ago`;
  }
}
