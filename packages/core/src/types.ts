/**
 * Core types. Nothing here knows about WebGPU or Three.js: adapters own the
 * GPU side, and `JobSpec.handle` carries whatever an adapter needs.
 */

/** Process states. ENCODING is left out on purpose: encoding and submitting
 * happen in one synchronous JS tick, so nobody could ever observe it. */
export type State = 'NEW' | 'READY' | 'BLOCKED' | 'SUBMITTED' | 'COMPLETED' | 'TERMINATED';

export type JobId = number;

export interface JobSpec<H = unknown> {
  name: string;
  /** Base priority. Higher runs first under priority policies. */
  priority?: number;
  /** Always runs every frame and is not scheduled (e.g. the final composite). */
  mandatory?: boolean;
  /** Names of jobs whose output this job reads. */
  deps?: string[];
  /** First cost guess in ms, before any measurement. */
  costHintMs?: number;
  /** Display color shared by the dashboard Gantt and the scene (any CSS color). */
  color?: string;
  /** Adapter-specific data: a Three.js scene + target, or fake cost params. */
  handle: H;
  /** Optional: false when the job has nothing to do right now (e.g. no
   * terrain chunk is waiting to be built). The job then waits in BLOCKED,
   * like a process waiting for I/O: it is not picked and does not age, and
   * it goes back to READY on the first frame this returns true again.
   * Ignored for mandatory jobs. Default: always has work. */
  hasWork?: () => boolean;
  /** Named exclusive resources (locks) the job must hold to run, taken in
   * this order, one per frame, and all given back when its batch finishes.
   * A job keeps what it has taken while it waits for the next one (hold and
   * wait), so two jobs that take the same locks in opposite orders can
   * deadlock. The scheduler finds that cycle every frame. Default: none. */
  locks?: string[];
}

/** Process control block. One per job, owned by the Scheduler. */
export interface PCB<H = unknown> {
  id: JobId;
  name: string;
  state: State;
  basePriority: number;
  /** base + aging bonus; kept up to date by priority policies for display. */
  effectivePriority: number;
  mandatory: boolean;
  deps: JobId[];
  /** EMA of measured burst time (ms). */
  costEstMs: number;
  /** Frame the job was registered. */
  arrivalFrame: number;
  /** Frame the job last entered READY. FCFS orders by this. */
  readySince: number;
  /** Frames since the job was last picked. Drives aging and starvation stats. */
  waitFrames: number;
  /** Largest waitFrames ever seen. */
  maxWaitFrames: number;
  /** Frame of the last submit, -1 if never. Staleness = now - lastServedFrame. */
  lastServedFrame: number;
  /** Bursts completed. */
  served: number;
  /** Total measured GPU ms across all bursts. */
  totalMs: number;
  /** Display color from JobSpec.color, if any. */
  color?: string;
  /** Why a BLOCKED job waits: 'deps' (an input has never been produced) or
   * 'work' (JobSpec.hasWork returned false). null when not BLOCKED. */
  waitingFor: 'deps' | 'work' | 'lock' | null;
  /** Locks this job needs to run, in the order it takes them. */
  locks: string[];
  /** Locks it holds right now, in the order it took them. */
  held: string[];
  /** The lock it is waiting for, when BLOCKED on a lock. */
  wantsLock: string | null;
  hasWork?: () => boolean;
  handle: H;
}

export interface SchedContext {
  frame: number;
  budgetLeftMs: number;
  /** Jobs already picked this frame, in pick order. */
  batch: readonly PCB[];
}

export interface Policy {
  readonly name: string;
  /** When the picked job does not fit the budget: true = stop filling the
   * batch (FCFS, shows the convoy effect), false = skip it and keep picking. */
  readonly blocksOnMiss: boolean;
  /** Pick the next job from the eligible list, or null to stop. Must not mutate. */
  pick(eligible: readonly PCB[], ctx: SchedContext): PCB | null;
  /** Called once per frame after the batch is chosen (aging, MLFQ demotion...). */
  onFrameEnd?(all: readonly PCB[], frame: number): void;
}

export interface BatchResult {
  frame: number;
  /** Per-job GPU time, or null when the adapter cannot time jobs separately. */
  perJobMs: Map<JobId, number> | null;
  /** Time for the whole batch. Always present. */
  totalMs: number;
}

export interface Adapter {
  /** Run the batch, already in dependency order. Resolves when the GPU is done. */
  runBatch(batch: readonly PCB[], frame: number): Promise<BatchResult>;
  /**
   * Optional back-pressure: true while the GPU still has as many frames of
   * work queued as it should hold. The scheduler then submits nothing that
   * frame, the same rule a plain render loop uses, so a batch can resolve as
   * soon as it is submitted and its jobs are free again next frame.
   */
  busy?(): boolean;
}

export interface FrameRecord {
  frame: number;
  budgetMs: number;
  /** True when maxInFlight was reached and nothing was submitted. */
  deferred: boolean;
  /** Job ids in submit order. */
  batch: JobId[];
  /** Sum of cost estimates at pick time. */
  predictedMs: number;
  /** Measured batch time; null until the batch settles. */
  actualMs: number | null;
  /** Wall time the scheduler spent deciding, in ms. */
  overheadMs: number;
  /** Clock time when the frame was ticked (the scheduler's clock, ms). */
  timeMs?: number;
  /** Why each job did or did not run this frame, in the order the scheduler looked at them. */
  decisions?: Decision[];
  /** Set when the wait-for graph had a cycle this frame. */
  deadlock?: Deadlock;
  /** Banker's algorithm this frame, when it is on. */
  banker?: BankerFrame;
}

/** What Banker's algorithm did in one frame. */
export interface BankerFrame {
  /** Requests turned down because granting them would leave no safe order. */
  denied: { id: JobId; lock: string }[];
  /** Requests granted (each left a safe order). */
  granted: { id: JobId; lock: string }[];
  /** A safe order for the jobs that use resources, after this frame's grants; null if none exists. */
  safeSequence: JobId[] | null;
}

/** A cycle of jobs, each waiting for a lock the next one holds. */
export interface Deadlock {
  /** Jobs in the cycle, in wait order: cycle[i] waits for cycle[i + 1]. */
  cycle: JobId[];
  /** locks[i] is the lock cycle[i] waits for (held by cycle[i + 1]). */
  locks: string[];
  /** The job the scheduler took locks back from to break it, if it did. */
  broken?: JobId;
  /** Every job that can never get what it waits for (the cycle and any job stuck behind it). */
  stuck?: JobId[];
}

/**
 * What happened to one job in one frame.
 *  - ran: picked and submitted.
 *  - too-big: its cost estimate was more than the budget left.
 *  - behind-miss: never considered, because a job ahead of it did not fit and
 *    this policy stops at the first miss (FCFS).
 *  - not-picked: ready, but the policy chose to pick nothing more.
 *  - no-work: nothing to do (waiting, like a process on I/O).
 *  - waiting-deps: a job it depends on has not finished.
 *  - waiting-lock: it needs a lock another job holds.
 *  - in-flight: its last batch is still on the GPU.
 *  - deferred: the whole frame was skipped, two batches already in flight.
 */
export type DecisionOutcome =
  | 'ran'
  | 'too-big'
  | 'behind-miss'
  | 'not-picked'
  | 'no-work'
  | 'waiting-deps'
  | 'waiting-lock'
  | 'in-flight'
  | 'deferred';

export interface Decision {
  id: JobId;
  name: string;
  outcome: DecisionOutcome;
  /** The job's cost estimate when the scheduler looked at it (ms). */
  costEstMs: number;
  /** Frame budget left at that moment (ms). */
  budgetLeftMs: number;
  mandatory?: boolean;
}

export interface TransitionEvent {
  frame: number;
  id: JobId;
  name: string;
  from: State;
  to: State;
}
