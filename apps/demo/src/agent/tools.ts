/**
 * What the helper's functions do on this page. The server lists them for the
 * model; the model asks for one; this file runs it against the live
 * dashboard and scheduler and returns plain data.
 */
import type { FrameRecord } from '@frameslice/core';
import {
  framesPerSecond,
  inspectFrame,
  summarizeNow,
  type DashboardControl,
  type SchedulerView,
} from '@frameslice/dashboard';
import type { ToolName } from '../../../../api/_agent/tools';

export interface AgentHost {
  control: DashboardControl;
  sched: SchedulerView;
  labels: Readonly<Record<string, string>>;
  effects: Readonly<Record<string, string>>;
  /** CPU or GPU, by job name. */
  kinds: Readonly<Record<string, string>>;
  /** True when every job is a timer with a made-up cost (no GPU). */
  simulated: boolean;
  /** One line: which GPU path the page is on. */
  mode(): string;
  timeOfDay?(): string | null;
  setTimeOfDay?(t: 'day' | 'dusk' | 'night' | 'dawn'): void;
  /** Waits; replaceable in tests. */
  sleep?(ms: number): Promise<void>;
}

export type ToolImpl = (args: Record<string, unknown>) => Promise<unknown>;

const round = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? null : Number(x.toFixed(d)));
const int = (x: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof x === 'number' ? x : typeof x === 'string' ? Number(x) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
};
const num = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' ? Number(x) : NaN);

/** How each job fared over some frames: counts by outcome. */
function outcomeCounts(recs: readonly FrameRecord[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const r of recs)
    for (const d of r.decisions ?? []) {
      const c = (out[d.name] ??= {});
      c[d.outcome] = (c[d.outcome] ?? 0) + 1;
    }
  return out;
}

/** Numbers for a stretch of frames: what a person would call "how did it go". */
export function measure(recs: readonly FrameRecord[], host: AgentHost) {
  const fps = framesPerSecond(recs);
  const sent = recs.filter(r => !r.deferred);
  const timed = sent.filter(r => r.actualMs !== null);
  const over = timed.filter(r => r.actualMs! > r.budgetMs).length;
  const span = recs.length > 1 && recs[0]!.timeMs !== undefined && recs.at(-1)!.timeMs !== undefined
    ? (recs.at(-1)!.timeMs! - recs[0]!.timeMs!) / 1000
    : null;
  const jobs = host.sched.getJobs();
  const starved = summarizeNow(recs, jobs, { labels: host.labels, window: recs.length })
    .filter(s => /starved/.test(s))
    .map(s => s.split(':')[0]!.replace(/ is starved$/, ''));
  return {
    frames: recs.length,
    loopFramesPerSecond: round(fps, 1),
    batchesPerSecond: span && span > 0 ? round(sent.length / span, 1) : null,
    deferredPct: recs.length ? round((100 * (recs.length - sent.length)) / recs.length, 0) : null,
    overBudgetPct: timed.length ? round((100 * over) / timed.length, 0) : null,
    avgBatchMs: timed.length ? round(timed.reduce((a, r) => a + r.actualMs!, 0) / timed.length) : null,
    starved,
    turns: Object.fromEntries(
      Object.entries(outcomeCounts(recs)).map(([name, c]) => [host.labels[name] ?? name, c]),
    ),
  };
}

export function makeTools(host: AgentHost): Record<ToolName, ToolImpl> {
  const { control, sched } = host;
  const sleep = host.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const trace = () => sched.getTrace();
  const policyName = () => control.policy() ?? sched.policy.name;

  const tools: Record<ToolName, ToolImpl> = {
    async get_state() {
      const t = trace();
      const recent = t.slice(-120);
      const m = sched.metrics();
      return {
        mode: host.mode(),
        simulated: host.simulated,
        policy: policyName(),
        policiesOffered: control.policies(),
        paused: control.paused(),
        newestFrame: t.at(-1)?.frame ?? null,
        frameBudgetMs: control.budgetMs(),
        gpuPressure: control.pressure(),
        heavyJobs: Object.fromEntries(Object.entries(control.loads()).map(([k, v]) => [host.labels[k] ?? k, `×${v}`])),
        timeOfDay: host.timeOfDay?.() ?? null,
        whatIsHappening: summarizeNow(t, sched.getJobs(), { labels: host.labels, effects: host.effects }),
        last120Frames: measure(recent, host),
        sincePolicyChosen: {
          frames: m.frames,
          overBudgetPct: round(m.missPct, 0),
          deferredPct: round(m.deferredPct, 0),
          fairness: round(m.fairness),
          worstWaitFrames: m.maxWaitFrames,
        },
      };
    },

    async list_jobs() {
      return sched.getJobs().map(j => ({
        name: j.name,
        label: host.labels[j.name] ?? j.name,
        where: host.kinds[j.name] ?? null,
        work: host.simulated ? 'made up: a timer with an invented cost (simulated mode)' : 'real',
        whenStarved: host.effects[j.name] ?? null,
        mandatory: j.mandatory,
        costEstimateMs: round(j.costEstMs),
        state: j.state,
        turnsServed: j.served,
        worstWaitFrames: j.maxWaitFrames,
        heavy: control.loads()[j.name] ?? 1,
      }));
    },

    async inspect_frame(args) {
      const t = trace();
      if (t.length === 0) return { error: 'No frames yet.' };
      const want = args.frame === undefined ? t.at(-1)!.frame : int(args.frame, 0, Number.MAX_SAFE_INTEGER, -1);
      const rec = t.find(r => r.frame === want);
      if (!rec) return { error: `Frame ${want} is no longer kept. Frames ${t[0]!.frame} to ${t.at(-1)!.frame} are available.` };
      if (control.paused()) control.selectFrame(rec.frame);
      const ins = inspectFrame(rec, sched.getJobs(), policyName(), host.labels);
      return {
        frame: ins.frame,
        headline: ins.headline,
        budgetMs: ins.budgetMs,
        plannedMs: round(ins.plannedMs),
        measuredMs: round(ins.actualMs),
        jobs: ins.rows.map(r => ({
          job: r.label,
          result: r.explained.word,
          why: r.explained.reason,
          costEstimateMs: round(r.costEstMs),
          budgetLeftMs: round(r.budgetLeftMs),
          order: r.order,
        })),
      };
    },

    async recent_frames(args) {
      const n = int(args.count, 1, 40, 20);
      return trace()
        .slice(-n)
        .map(r => ({
          frame: r.frame,
          skippedGpuBehind: r.deferred,
          ran: r.batch.map(id => {
            const name = sched.getJobs().find(j => j.id === id)?.name ?? String(id);
            return host.labels[name] ?? name;
          }),
          plannedMs: round(r.predictedMs),
          measuredMs: round(r.actualMs),
        }));
    },

    async set_paused(args) {
      control.setPaused(args.paused === true || args.paused === 'true');
      return { paused: control.paused() };
    },

    async step_frames(args) {
      if (!control.paused()) return { error: 'Pause first: stepping only works while paused.' };
      const n = int(args.count, 1, 10, 1);
      let stepped = 0;
      for (let i = 0; i < n; i++) {
        const before = trace().at(-1)?.frame ?? -1;
        if (!control.step()) break;
        // Wait until the frame shows up (worker mode answers asynchronously).
        for (let k = 0; k < 40 && (trace().at(-1)?.frame ?? -1) <= before; k++) await sleep(25);
        stepped++;
      }
      const newest = trace().at(-1)?.frame ?? null;
      if (newest !== null) control.selectFrame(newest);
      return { stepped, newestFrame: newest };
    },

    async set_policy(args) {
      const key = String(args.policy ?? '');
      if (!control.setPolicy(key)) return { error: `Unknown policy "${key}". Offered: ${control.policies().join(', ')}` };
      return { policy: control.policy(), note: 'Metrics were reset for the new policy.' };
    },

    async set_budget(args) {
      const ms = num(args.ms);
      if (!Number.isFinite(ms)) return { error: 'ms must be a number' };
      return { frameBudgetMs: control.setBudget(ms) };
    },

    async set_pressure(args) {
      const x = num(args.x);
      if (!Number.isFinite(x)) return { error: 'x must be a number' };
      const v = control.setPressure(x);
      return v === null ? { error: 'This page has no pressure control.' } : { gpuPressure: v };
    },

    async make_job_heavy(args) {
      const job = String(args.job ?? '');
      const times = int(args.times, 1, 32, 1);
      if (!control.setLoad(job, times)) return { error: `"${job}" cannot be made heavy here.` };
      return {
        job: host.labels[job] ?? job,
        times,
        meaning: control.heavyJobs()[job]?.replace(/\bN\b/g, String(times)) ?? null,
        whenStarved: host.effects[job] ?? null,
      };
    },

    async reset_heavy() {
      control.clearLoads();
      return { heavyJobs: {} };
    },

    async set_time_of_day(args) {
      const t = String(args.time ?? '');
      if (!host.setTimeOfDay) return { error: 'There is no scene to change in simulated mode.' };
      if (t !== 'day' && t !== 'dusk' && t !== 'night' && t !== 'dawn') return { error: 'time must be day, dusk, night or dawn' };
      host.setTimeOfDay(t);
      return { timeOfDay: t };
    },

    async compare_policies(args) {
      const offered = control.policies();
      const asked = Array.isArray(args.policies) ? args.policies.map(String).filter(p => offered.includes(p)) : [];
      const list = asked.length ? asked : offered;
      const seconds = Math.min(6, Math.max(2, Number.isFinite(num(args.seconds)) ? num(args.seconds) : 3));
      const before = control.policy();
      const wasPaused = control.paused();
      if (wasPaused) control.setPaused(false);
      const results: Record<string, unknown>[] = [];
      try {
        for (const p of list) {
          control.setPolicy(p);
          // Give the policy a moment to settle, then measure.
          await sleep(400);
          const from = trace().at(-1)?.frame ?? -1;
          await sleep(seconds * 1000);
          const recs = trace().filter(r => r.frame > from);
          const m = measure(recs, host);
          results.push({ policy: p, ...m, turns: undefined });
        }
      } finally {
        if (before) control.setPolicy(before);
        if (wasPaused) control.setPaused(true);
      }
      return {
        secondsEach: seconds,
        restoredPolicy: before,
        note: host.simulated ? 'Simulated mode: costs are made up.' : null,
        results,
      };
    },
  };
  return tools;
}
