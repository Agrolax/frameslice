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
  waitingFor: 'deps' | 'work' | null;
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
}

export interface TransitionEvent {
  frame: number;
  id: JobId;
  name: string;
  from: State;
  to: State;
}
