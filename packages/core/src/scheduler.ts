import { ema } from './estimator';
import { assertAcyclic, depsSatisfied, topoSort } from './eligibility';
import { Emitter } from './events';
import { computeMetrics, type Metrics } from './metrics';
import { createPCB, transition } from './pcb';
import type {
  Adapter,
  BatchResult,
  Decision,
  DecisionOutcome,
  FrameRecord,
  JobSpec,
  PCB,
  Policy,
  SchedContext,
  State,
  TransitionEvent,
} from './types';

export interface SchedulerOptions {
  policy: Policy;
  adapter: Adapter;
  /** Frame-time budget in ms that the batch is planned against. */
  frameBudgetMs: number;
  /** Max batches submitted but not finished. Default 2. */
  maxInFlight?: number;
  /** EMA weight for new measurements. Default 0.3. */
  emaAlpha?: number;
  /** Cost guess for jobs with no costHintMs. Default 1 ms. */
  defaultCostMs?: number;
  /** Clock for overhead measurement; injectable for tests. */
  now?: () => number;
  /** Frame records kept for metrics and the dashboard. Default 5000. */
  traceLimit?: number;
  /** A batch that has not finished after this many ms counts as failed: its
   * jobs go back to READY and an 'error' is emitted, so one lost batch (a
   * lost GPU device, a fence that never signals) cannot hold a slot of
   * maxInFlight forever and freeze the frame loop. 0 turns it off. Default 3000. */
  batchTimeoutMs?: number;
}

/** Emitted on 'error' when a batch took longer than batchTimeoutMs. */
export class BatchTimeoutError extends Error {
  constructor(
    readonly frame: number,
    ms: number,
  ) {
    super(`Batch of frame ${frame} did not finish within ${ms} ms`);
    this.name = 'BatchTimeoutError';
  }
}

export type SchedulerEvents = {
  transition: TransitionEvent;
  frame: FrameRecord;
  settled: FrameRecord;
  error: unknown;
};

/**
 * Cooperative frame scheduler. Call tick() once per animation frame.
 * Decisions happen only here, between batches: nothing is ever preempted.
 */
export class Scheduler {
  readonly events = new Emitter<SchedulerEvents>();
  policy: Policy;
  frameBudgetMs: number;

  private readonly adapter: Adapter;
  private readonly maxInFlight: number;
  private readonly alpha: number;
  private readonly defaultCostMs: number;
  private readonly now: () => number;
  private readonly traceLimit: number;
  private readonly batchTimeoutMs: number;

  private readonly jobs: PCB[] = [];
  private readonly byId = new Map<number, PCB>();
  private readonly byName = new Map<string, PCB>();
  private readonly pendingDeps = new Map<number, string[]>();
  private readonly trace: FrameRecord[] = [];
  private readonly completed: BatchResult[] = [];
  /** Job ids of every batch still on the GPU, by frame. Kept apart from the
   * trace so resetStats() or trace trimming can never strand jobs in SUBMITTED. */
  private readonly pending = new Map<number, number[]>();
  private readonly inFlight = new Set<Promise<void>>();
  private graphDirty = false;
  private nextId = 0;
  private frame = 0;

  constructor(opts: SchedulerOptions) {
    this.policy = opts.policy;
    this.adapter = opts.adapter;
    this.frameBudgetMs = opts.frameBudgetMs;
    this.maxInFlight = opts.maxInFlight ?? 2;
    this.alpha = opts.emaAlpha ?? 0.3;
    this.defaultCostMs = opts.defaultCostMs ?? 1;
    this.now = opts.now ?? (() => globalThis.performance.now());
    this.traceLimit = opts.traceLimit ?? 5000;
    this.batchTimeoutMs = opts.batchTimeoutMs ?? 3000;
  }

  /** Zero the counters and trace (e.g. after switching policy in the demo),
   * so metrics describe only what happened since. Jobs and states are kept. */
  resetStats(): void {
    this.trace.length = 0;
    for (const j of this.jobs) {
      j.served = 0;
      j.totalMs = 0;
      j.maxWaitFrames = j.waitFrames;
    }
  }

  private record(r: FrameRecord): void {
    this.trace.push(r);
    // Drop the oldest quarter in one go so a long-running demo stays bounded.
    if (this.trace.length > this.traceLimit) this.trace.splice(0, Math.ceil(this.traceLimit / 4));
  }

  /** Adds a job in state NEW. It is admitted to READY at the next tick. */
  register<H>(spec: JobSpec<H>): PCB<H> {
    if (this.byName.has(spec.name)) throw new Error(`Job "${spec.name}" is already registered`);
    const pcb = createPCB(this.nextId++, spec, this.frame, this.defaultCostMs);
    this.jobs.push(pcb);
    this.byId.set(pcb.id, pcb);
    this.byName.set(pcb.name, pcb);
    this.pendingDeps.set(pcb.id, spec.deps ?? []);
    this.graphDirty = true;
    return pcb;
  }

  terminate(name: string): void {
    const pcb = this.byName.get(name);
    if (!pcb || pcb.state === 'TERMINATED') return;
    this.move(pcb, 'TERMINATED');
  }

  /** Runs one scheduling decision. Returns the frame record. */
  tick(): FrameRecord {
    const frame = this.frame++;
    const t0 = this.now();
    if (this.graphDirty) this.resolveGraph();

    this.settle(frame);
    this.admit(frame);
    this.parkIdle(frame);

    const record: FrameRecord = {
      frame,
      budgetMs: this.frameBudgetMs,
      deferred: false,
      batch: [],
      predictedMs: 0,
      actualMs: null,
      overheadMs: 0,
      timeMs: t0,
    };

    if (this.inFlight.size >= this.maxInFlight) {
      record.deferred = true;
      record.decisions = this.jobs
        .filter(j => j.state !== 'TERMINATED')
        .map(j => this.decision(j, j.state === 'SUBMITTED' ? 'in-flight' : 'deferred', this.frameBudgetMs));
      this.ageWaiting(new Set());
      record.overheadMs = this.now() - t0;
      this.record(record);
      this.events.emit('frame', record);
      return record;
    }

    const decided = new Map<number, Decision>();
    const batch = this.pickBatch(frame, decided);
    const picked = new Set(batch.map(j => j.id));

    // Unpicked READY jobs whose deps are missing become BLOCKED; everyone
    // left waiting ages by one frame.
    for (const j of this.jobs) {
      if (j.state === 'READY' && !picked.has(j.id) && !depsSatisfied(j, this.byId, batch)) {
        j.waitingFor = 'deps';
        this.move(j, 'BLOCKED', frame);
      }
    }
    this.ageWaiting(picked);

    const ordered = topoSort(batch);
    for (const j of ordered) {
      j.waitFrames = 0;
      j.lastServedFrame = frame;
      this.move(j, 'SUBMITTED', frame);
    }
    record.batch = ordered.map(j => j.id);
    record.decisions = this.collectDecisions(decided);
    record.predictedMs = ordered.reduce((a, j) => a + j.costEstMs, 0);

    this.policy.onFrameEnd?.(this.jobs, frame);

    if (ordered.length > 0) this.submit(ordered, frame);
    record.overheadMs = this.now() - t0;
    this.record(record);
    this.events.emit('frame', record);
    return record;
  }

  /** Resolves when every submitted batch has finished. Then call tick() or settleNow(). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all([...this.inFlight]);
  }

  /** Applies finished batches without scheduling a new frame (useful at the end of a run). */
  settleNow(): void {
    this.settle(this.frame);
  }

  getJobs(): readonly PCB[] {
    return this.jobs;
  }

  getJob(name: string): PCB | undefined {
    return this.byName.get(name);
  }

  getTrace(): readonly FrameRecord[] {
    return this.trace;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  metrics(): Metrics {
    return computeMetrics(this.trace, this.jobs, this.frame);
  }

  on<K extends keyof SchedulerEvents>(event: K, handler: (p: SchedulerEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }

  // ---- internals ----

  private resolveGraph(): void {
    for (const j of this.jobs) {
      const names = this.pendingDeps.get(j.id) ?? [];
      j.deps = names.map(n => {
        const dep = this.byName.get(n);
        if (!dep) throw new Error(`Job "${j.name}" depends on unknown job "${n}"`);
        return dep.id;
      });
    }
    assertAcyclic(this.jobs);
    this.graphDirty = false;
  }

  private admit(frame: number): void {
    for (const j of this.jobs) {
      if (j.state === 'NEW') this.move(j, 'READY', frame);
      else if (j.state === 'BLOCKED' && depsSatisfied(j, this.byId, []) && this.hasWork(j)) {
        j.waitingFor = null;
        this.move(j, 'READY', frame);
      }
    }
  }

  private hasWork(j: PCB): boolean {
    if (!j.hasWork) return true;
    try {
      return j.hasWork();
    } catch {
      return true;
    }
  }

  /** READY jobs with nothing to do wait in BLOCKED until they have work. */
  private parkIdle(frame: number): void {
    for (const j of this.jobs) {
      if (j.state === 'READY' && j.hasWork && !this.hasWork(j)) {
        j.waitingFor = 'work';
        this.move(j, 'BLOCKED', frame);
      }
    }
  }

  private decision(j: PCB, outcome: DecisionOutcome, budgetLeftMs: number): Decision {
    return {
      id: j.id,
      name: j.name,
      outcome,
      costEstMs: j.costEstMs,
      budgetLeftMs,
      ...(j.mandatory ? { mandatory: true } : {}),
    };
  }

  /** Decisions made while picking, then one for every job the picker never looked at. */
  private collectDecisions(decided: Map<number, Decision>): Decision[] {
    const out = [...decided.values()];
    for (const j of this.jobs) {
      if (decided.has(j.id) || j.state === 'TERMINATED') continue;
      let outcome: DecisionOutcome;
      if (j.state === 'SUBMITTED') outcome = 'in-flight';
      else if (j.state === 'BLOCKED') outcome = j.waitingFor === 'work' ? 'no-work' : 'waiting-deps';
      else outcome = 'not-picked';
      out.push(this.decision(j, outcome, 0));
    }
    return out;
  }

  private pickBatch(frame: number, decided: Map<number, Decision>): PCB[] {
    const batch: PCB[] = [];
    let budget = this.frameBudgetMs;

    // Mandatory jobs always run and come off the budget first.
    for (const j of this.jobs) {
      if (j.mandatory && j.state === 'READY' && depsSatisfied(j, this.byId, batch)) {
        decided.set(j.id, this.decision(j, 'ran', budget));
        batch.push(j);
        budget -= j.costEstMs;
      }
    }

    const skipped = new Set<number>();
    let scheduledCount = 0;
    for (;;) {
      const eligible = this.jobs.filter(
        j =>
          j.state === 'READY' &&
          !j.mandatory &&
          !skipped.has(j.id) &&
          !batch.includes(j) &&
          depsSatisfied(j, this.byId, batch),
      );
      if (eligible.length === 0) break;

      const ctx: SchedContext = { frame, budgetLeftMs: budget, batch };
      const pick = this.policy.pick(eligible, ctx);
      if (!pick) break;

      // A job larger than the whole budget may still run when nothing else
      // has been scheduled, so it is never stuck forever just for its size.
      const fits = pick.costEstMs <= budget || scheduledCount === 0;
      if (!fits) {
        decided.set(pick.id, this.decision(pick, 'too-big', budget));
        if (this.policy.blocksOnMiss) {
          for (const j of eligible) if (!decided.has(j.id)) decided.set(j.id, this.decision(j, 'behind-miss', budget));
          break;
        }
        skipped.add(pick.id);
        continue;
      }
      decided.set(pick.id, this.decision(pick, 'ran', budget));
      batch.push(pick);
      budget -= pick.costEstMs;
      scheduledCount++;
    }
    return batch;
  }

  private ageWaiting(picked: ReadonlySet<number>): void {
    for (const j of this.jobs) {
      if ((j.state === 'READY' || j.state === 'BLOCKED') && !picked.has(j.id) && j.waitingFor !== 'work') {
        j.waitFrames++;
        if (j.waitFrames > j.maxWaitFrames) j.maxWaitFrames = j.waitFrames;
      }
    }
  }

  private submit(batch: readonly PCB[], frame: number): void {
    this.pending.set(frame, batch.map(j => j.id));
    let run: Promise<BatchResult>;
    try {
      run = this.adapter.runBatch(batch, frame);
    } catch (err) {
      run = Promise.reject(err);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = this.batchTimeoutMs;
    const guarded =
      limit > 0
        ? Promise.race([
            run,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new BatchTimeoutError(frame, limit)), limit);
            }),
          ])
        : run;
    // A batch that times out and then finishes late is simply ignored.
    run.catch(() => {});
    const p: Promise<void> = guarded
      .then(result => {
        this.completed.push(result);
      })
      .catch(err => {
        // Return the jobs to the pool so the scheduler keeps going.
        this.completed.push({ frame, perJobMs: null, totalMs: Number.NaN });
        this.events.emit('error', err);
      })
      .finally(() => {
        if (timer !== undefined) clearTimeout(timer);
        this.inFlight.delete(p);
      });
    this.inFlight.add(p);
  }

  private settle(now: number): void {
    while (this.completed.length > 0) {
      const result = this.completed.shift()!;
      const ids = this.pending.get(result.frame) ?? [];
      this.pending.delete(result.frame);
      // The record may be gone if stats were reset while this batch ran.
      const record = this.trace.find(r => r.frame === result.frame);
      const failed = Number.isNaN(result.totalMs);
      if (record) record.actualMs = failed ? null : result.totalMs;

      const jobs = ids.map(id => this.byId.get(id)).filter((j): j is PCB => j !== undefined);
      const predicted = jobs.reduce((a, j) => a + j.costEstMs, 0);
      for (const j of jobs) {
        if (!failed) {
          // Without per-job timing, split the batch time in proportion to estimates.
          const measured =
            result.perJobMs?.get(j.id) ??
            (predicted > 0 ? (result.totalMs * j.costEstMs) / predicted : result.totalMs / jobs.length);
          j.costEstMs = ema(j.costEstMs, measured, this.alpha);
          j.totalMs += measured;
          j.served++;
        }
        if (j.state === 'SUBMITTED') {
          this.move(j, 'COMPLETED', result.frame);
          this.move(j, 'READY', now);
        }
      }
      if (record) this.events.emit('settled', record);
    }
  }

  private move(pcb: PCB, to: State, frame = this.frame): void {
    const from = transition(pcb, to);
    if (to === 'READY') pcb.readySince = frame;
    this.events.emit('transition', { frame, id: pcb.id, name: pcb.name, from, to });
  }
}
