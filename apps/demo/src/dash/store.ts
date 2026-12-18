/**
 * The React dashboard's state, outside React: it listens to the scheduler,
 * keeps the transition history for job traces, holds the controls (pause,
 * policy, budget, loads...) and implements the DashboardControl the AI helper
 * drives. Views read a version number through useSyncExternalStore.
 */
import type { Room } from '../room';
import type { LabStore } from '../lab';
import type { Policy, TransitionEvent } from '@frameslice/core';
import {
  BUDGET_MAX_MS,
  BUDGET_MIN_MS,
  LOAD_MAX,
  PRESSURE_MAX,
  PRESSURE_MIN,
  TransitionLog,
  clamp,
  currentFrame,
  defaultPolicies,
  matchPolicyKey,
  type DashboardControl,
  type MountOptions,
  type SchedulerView,
} from '@frameslice/dashboard';
import type { Kind } from './model';
import type { BenchControl } from '../bench';

export type Tab = 'control' | 'sim' | 'monitor' | 'timeline' | 'graph' | 'deadlock' | 'bench' | 'helper' | 'about';
/** Blender-style workspaces: each one lays the same panels out for one job. */
export type Workspace = 'live' | 'bench' | 'learn' | 'ask';
export type InspectorTab = 'scheduler' | 'load' | 'scene';
export type DockTab = 'monitor' | 'timeline' | 'graph' | 'deadlock';
/** The one pane a phone shows under the game. */
export type Focus = DockTab | InspectorTab | 'bench' | 'learn' | 'ask';
export type LockOrder = 'off' | 'same' | 'opposite';
export type Recovery = 'preempt' | 'wait';
export type Avoidance = 'none' | 'bankers';

export interface DashOptions extends MountOptions {
  /** CPU or GPU, by job name, for the Monitor and the graph. */
  kinds?: Readonly<Record<string, Kind>>;
  /** Batches allowed on the GPU at once. */
  slots?: number;
  /** The device benchmark (real scene only). */
  bench?: BenchControl;
  /** Scene settings and live numbers (real scene and simulation alike). */
  room?: Room;
  /** The Simulation tab: governor, dynamic resolution and artificial load (real scene only). */
  lab?: LabStore;
  /** Tab to open first (?bench opens the Bench tab). */
  startTab?: Tab;
}

/** Transitions kept for the job traces (about 30 s of a busy scheduler). */
const EVENT_CAP = 6000;

function loadStatsPref(): boolean {
  try {
    return localStorage.getItem('fs-stats') === '1';
  } catch {
    return false;
  }
}
const REFRESH_MS = 200;

export class DashStore {
  readonly policies: Record<string, () => Policy>;
  readonly log = new TransitionLog();
  readonly events: TransitionEvent[] = [];
  version = 0;

  // UI state.
  tab: Tab = 'control';
  workspace: Workspace = 'live';
  inspector: InspectorTab = 'scheduler';
  dock: DockTab = 'monitor';
  /** The stats overlay on the game (I toggles it). */
  statsOn = loadStatsPref();
  focus: Focus = 'monitor';
  paused = false;
  selectedFrame: number | null = null;
  selectedJob: number | null = null;
  window = 120;
  calm = false;
  pressure: number;
  loads: Record<string, number> = {};
  heavyPick: string | null = null;
  lockOrder: LockOrder = 'off';
  recovery: Recovery = 'preempt';
  avoidance: Avoidance = 'none';
  /** Kept outside React so tabs can come and go while the helper keeps its chat. */
  readonly slot: HTMLElement;

  private listeners = new Set<() => void>();
  private offs: (() => void)[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private work: { t: number; ms: number }[] = [];
  private notifyStart = 0;

  constructor(
    readonly sched: SchedulerView,
    readonly opts: DashOptions,
    doc: Document,
  ) {
    this.policies = opts.policies ?? defaultPolicies();
    this.pressure = opts.pressure ?? 1;
    if (opts.startTab) this.go(opts.startTab);
    if (opts.bench) this.offs.push(opts.bench.subscribe(() => this.bump()));
    this.slot = doc.createElement('div');
    this.slot.className = 'fs-dash fsx-helper fs-chat-host';
    const f0 = currentFrame(sched.getTrace());
    for (const j of sched.getJobs()) this.log.seed(j.id, j.state, f0);
    this.offs.push(
      sched.on('transition', (e: TransitionEvent) => {
        this.log.record(e);
        this.events.push(e);
        if (this.events.length > EVENT_CAP + 500) this.events.splice(0, this.events.length - EVENT_CAP);
      }),
      // While paused, a step is the only thing that moves: show it at once.
      sched.on('settled', () => {
        if (this.paused) this.bump();
      }),
    );
    this.timer = setInterval(() => {
      if (this.paused) return;
      this.log.prune(this.frame() - 600);
      this.bump();
    }, REFRESH_MS);
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  bump(): void {
    this.version++;
    this.notifyStart = performance.now();
    for (const fn of this.listeners) fn();
  }

  /** Called by the root after each commit: what the redraw cost. */
  committed(): void {
    if (this.notifyStart) this.addWork(performance.now() - this.notifyStart);
    this.notifyStart = 0;
  }

  addWork(ms: number): void {
    const t = performance.now();
    this.work.push({ t, ms });
    while (this.work.length && this.work[0]!.t < t - 2000) this.work.shift();
  }

  workMsPerSecond(): number {
    const t = performance.now();
    return this.work.filter(w => w.t >= t - 2000).reduce((a, w) => a + w.ms, 0) / 2;
  }

  /**
   * Opens an old tab id in the new layout: control and sim are inspector tabs,
   * monitor to deadlock are dock tabs, bench, about and helper are
   * workspaces. Links and ?tab= still use the old ids.
   */
  go(tab: Tab): void {
    this.tab = tab;
    if (tab === 'control') this.show('scheduler');
    else if (tab === 'sim') this.show('load');
    else if (tab === 'monitor' || tab === 'timeline' || tab === 'graph' || tab === 'deadlock') this.show(tab);
    else if (tab === 'bench') this.show('bench');
    else if (tab === 'about') this.show('learn');
    else if (tab === 'helper') this.show('ask');
  }

  /** Shows one pane: on the phone it is the pane under the game; on desktop it opens its workspace and tab. */
  show(f: Focus): void {
    this.focus = f;
    if (f === 'bench') this.workspace = 'bench';
    else if (f === 'learn') this.workspace = 'learn';
    else if (f === 'ask') this.workspace = 'ask';
    else if (f === 'scheduler' || f === 'load' || f === 'scene') this.inspector = f;
    else (this.workspace = 'live'), (this.dock = f);
    this.bump();
  }

  set<K extends 'tab' | 'selectedJob' | 'window' | 'calm' | 'workspace' | 'inspector' | 'dock'>(key: K, value: DashStore[K]): void {
    (this as DashStore)[key] = value;
    this.bump();
  }

  /** Sets up the deadlock demo: which lock order the two jobs use, and what the scheduler does about a cycle. */
  setLockMode(order: LockOrder, recovery: Recovery, avoidance: Avoidance = this.avoidance): void {
    this.lockOrder = order;
    this.recovery = recovery;
    this.avoidance = avoidance;
    this.opts.deadlock?.onMode(order, recovery, avoidance);
    this.bump();
  }

  breakDeadlock(): void {
    this.opts.deadlock?.onBreak();
    this.bump();
  }

  frame(): number {
    return currentFrame(this.sched.getTrace());
  }

  readonly control: DashboardControl = {
    policies: () => Object.keys(this.policies),
    policy: () => matchPolicyKey(this.sched.policy, this.policies),
    setPolicy: key => {
      const make = this.policies[key];
      if (!make) return false;
      // Picking by hand takes over from the governor.
      if (this.opts.lab?.settings.auto) this.opts.lab.set({ auto: false });
      this.sched.policy = make();
      this.sched.resetStats();
      this.bump();
      return true;
    },
    paused: () => this.paused,
    setPaused: p => {
      if (p === this.paused) return;
      this.paused = p;
      if (!p) this.selectedFrame = null;
      this.opts.onPause?.(p);
      this.bump();
    },
    step: () => {
      if (!this.paused || !this.opts.onStep) return false;
      this.opts.onStep();
      this.selectedFrame = null;
      this.bump();
      return true;
    },
    budgetMs: () => this.sched.frameBudgetMs,
    setBudget: ms => {
      const v = Math.round(clamp(ms, BUDGET_MIN_MS, BUDGET_MAX_MS) * 2) / 2;
      this.sched.frameBudgetMs = v;
      this.bump();
      return v;
    },
    pressure: () => (this.opts.onPressure ? this.pressure : null),
    setPressure: x => {
      if (!this.opts.onPressure) return null;
      const v = Math.round(clamp(x, PRESSURE_MIN, PRESSURE_MAX) * 20) / 20;
      this.pressure = v;
      this.opts.onPressure(v);
      this.bump();
      return v;
    },
    heavyJobs: () => this.opts.heavy?.jobs ?? {},
    loads: () => ({ ...this.loads }),
    setLoad: (job, times) => {
      const heavy = this.opts.heavy;
      if (!heavy || !(job in heavy.jobs)) return false;
      const n = Math.round(clamp(times, 1, LOAD_MAX));
      if (n <= 1) delete this.loads[job];
      else this.loads[job] = n;
      heavy.onLoad(job, n);
      this.bump();
      return true;
    },
    clearLoads: () => {
      const heavy = this.opts.heavy;
      for (const job of Object.keys(this.loads)) heavy?.onLoad(job, 1);
      this.loads = {};
      this.bump();
    },
    selectFrame: frame => {
      const rec = this.sched.getTrace().find(r => r.frame === frame);
      if (!rec) return false;
      this.control.setPaused(true);
      this.selectedFrame = frame;
      this.bump();
      return true;
    },
  };

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    for (const off of this.offs) off();
    this.listeners.clear();
  }
}
