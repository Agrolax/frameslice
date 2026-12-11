/**
 * A stand-in for the Scheduler on the page while the real one runs in the
 * worker. It holds the latest snapshot (sent about 10 times a second) and
 * forwards the dashboard's changes (policy, budget, reset) to the worker.
 */
import { Emitter, type FrameRecord, type Metrics, type PCB, type Policy, type SchedulerEvents } from '@frameslice/core';
import type { SchedulerView } from '@frameslice/dashboard';
import type { PcbData, Snapshot, ToWorker } from './protocol';

/** A policy known only by name: the dashboard reads .name, the worker does the picking. */
function namedPolicy(name: string): Policy {
  return { name, blocksOnMiss: false, pick: () => null };
}

export class SchedulerMirror implements SchedulerView {
  private jobs: PcbData[] = [];
  private trace: FrameRecord[] = [];
  private lastMetrics: Metrics | null = null;
  private budget: number;
  private currentPolicy: Policy;
  private readonly events = new Emitter<SchedulerEvents>();

  constructor(
    private readonly post: (m: ToWorker) => void,
    budgetMs: number,
    policyName: string,
  ) {
    this.budget = budgetMs;
    this.currentPolicy = namedPolicy(policyName);
  }

  apply(s: Snapshot): void {
    this.jobs = s.jobs;
    this.trace = s.trace;
    this.lastMetrics = s.metrics;
    this.budget = s.budgetMs;
    if (s.policyName !== this.currentPolicy.name) this.currentPolicy = namedPolicy(s.policyName);
    for (const t of s.transitions) this.events.emit('transition', t);
    const last = s.trace.at(-1);
    if (last) this.events.emit('frame', last);
  }

  get policy(): Policy {
    return this.currentPolicy;
  }

  set policy(p: Policy) {
    this.currentPolicy = p;
    this.post({ type: 'policy', name: p.name });
  }

  get frameBudgetMs(): number {
    return this.budget;
  }

  set frameBudgetMs(ms: number) {
    this.budget = ms;
    this.post({ type: 'budget', ms });
  }

  resetStats(): void {
    this.post({ type: 'resetStats' });
  }

  getJobs(): readonly PCB[] {
    return this.jobs;
  }

  getTrace(): readonly FrameRecord[] {
    return this.trace;
  }

  metrics(): Metrics {
    if (!this.lastMetrics) throw new Error('No snapshot from the worker yet');
    return this.lastMetrics;
  }

  on<K extends keyof SchedulerEvents>(event: K, handler: (p: SchedulerEvents[K]) => void): () => void {
    return this.events.on(event, handler);
  }
}
