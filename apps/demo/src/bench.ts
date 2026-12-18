/**
 * The benchmark as a thing the dashboard owns: start it, follow its progress,
 * keep past runs on this device (localStorage), export them, and turn one run
 * into a question for the AI helper. The measuring itself is runBench in
 * live.ts; this file only holds state, so it runs the same whether the scene
 * is on the main thread or in the worker.
 *
 * It is a benchmark in the Cinebench sense: it measures this device. The same
 * scene runs with and without the scheduler while the GPU load climbs, so the
 * numbers say where this phone or computer runs out of time per frame and what
 * the scheduler does about it.
 */
import type { BenchKind, BenchOptions } from './live';
import type { QualityName } from './scene/quality';

/** Steps one quality takes in a Full run: five pressures, with and without the scheduler. */
export const BENCH_FULL_STEPS_PER_QUALITY = 10;

/** One display refresh at 60 Hz (ms): the time a frame has. */
export const FRAME_MS = 1000 / 60;

/** One measured run: one mode at one pressure (same shape as live.ts's BenchRow). */
export interface BenchRowData {
  mode: 'baseline' | 'scheduled';
  pressure: number;
  /** Display frames per second, capped by the screen. */
  fps: number;
  p95Ms: number;
  cpuMs: number;
  /** The rest is missing in runs saved before Dec 17, 2026. */
  quality?: string;
  budgetMs?: number;
  /** New pictures per second. */
  drawnFps?: number;
  gpuMs?: number | null;
  /** Why gpuMs is null, in plain words. */
  gpuNote?: string;
  /** Timestamp readbacks during the row (for working out a missing GPU time). */
  gpuReadback?: Record<string, number>;
  /** On the last row of a quality whose heavier steps were not run: why. */
  stoppedHere?: string;
  /** Scheduler only: share of display frames that showed the old picture again. */
  heldBack?: number | null;
  /** Scheduler only: share of the steady optional GPU jobs the budget left out, in frames that drew. */
  leftOut?: number | null;
  /** Old runs only: held-back frames and left-out jobs counted together. */
  skipped?: number | null;
  /** 99th percentile frame time (runs from Dec 17 evening on). */
  p99Ms?: number;
  /** Frames more than half a frame late, or with no new picture, per minute. */
  missesPerMin?: number;
  /** Scheduler only: longest time the minimap went without an update (ms). */
  minimapWaitMs?: number | null;
  /** Governor runs: manual pick, governor, or governor with dynamic resolution. */
  setup?: 'manual' | 'auto' | 'auto-res';
  /** Governor runs: policy and resolution changes while measuring. */
  switches?: number;
  /** Governor runs: mean share of pixels drawn. */
  scale?: number;
  /** Pixels drawn per frame (canvas drawing buffer); runs from Dec 17 night on. */
  pixels?: number;
  /** Scheduler rows: each job's learned GPU cost in ms at the end of the row (runs from Dec 18 on). */
  jobMs?: Record<string, number>;
  /** Governor runs: the policies that ran, in order. */
  policies?: string[];
  /** The frame time misses were counted against, for both modes (runs from Dec 17 night on). */
  missTargetMs?: number;
  /** GPU time with every pass simply added up, the way it was counted before Dec 17 night. */
  gpuSummedMs?: number | null;
  /** Governor runs: the scene's own load, or heavy (pressure ×8). */
  load?: 'light' | 'medium' | 'heavy';
  /**
   * Scheduler rows: mean stretch of the budget from pacing feedback (1 = as
   * set). Rows that have it also count misses over the whole window
   * (refreshes minus new pictures), not gap by gap.
   */
  budgetScale?: number | null;
}

/** What each governor-run row measured, in plain words. */
export const SETUP_WORD: Record<NonNullable<BenchRowData['setup']>, string> = {
  manual: 'Picked by hand',
  auto: 'Governor',
  'auto-res': 'Governor and dynamic resolution',
};

/** New pictures per second, or the display rate for old runs that did not count them. */
export const drawn = (x: BenchRowData): number => x.drawnFps ?? x.fps;

/** Time left in a 60 Hz frame after the busier of the CPU and the GPU (ms); negative means over. */
export function headroom(x: BenchRowData): number {
  return FRAME_MS - Math.max(x.cpuMs, x.gpuMs ?? 0);
}

export interface BenchDevice {
  /** "WebGPU" or "WebGL 2". */
  backend: string;
  /** GPU timer queries, or the wall clock. */
  timed: string;
  quality: string;
  thread: 'main thread' | 'worker';
  browser: string;
  screen: string;
  cores: number | null;
  touch: boolean;
  /** Graphics chip the browser reports, or null when it hides it (runs from Dec 17 night on). */
  gpu?: string | null;
  /** True when the browser draws on the CPU (SwiftShader, llvmpipe and the like). */
  software?: boolean;
  /** Why the page moved from WebGPU to WebGL 2 on its own, or null (runs from Dec 18 on). */
  fallback?: string | null;
  /** Grass the bench draws (runs from Dec 18 evening on): always the near field, same as earlier runs, though the live scene now reaches further. */
  grass?: string;
}

export interface BenchResult {
  id: string;
  /** ISO time it finished. */
  at: string;
  device: BenchDevice;
  /** Quick or full; missing in old runs (they were quick). */
  kind?: BenchKind;
  rows: BenchRowData[];
}

export interface BenchState {
  status: 'idle' | 'running' | 'error';
  done: number;
  total: number;
  label: string;
  error: string | null;
  /** The run on screen: the newest, or one picked from the history. */
  current: BenchResult | null;
  /** Newest first. */
  history: BenchResult[];
}

const KEY = 'frameslice.bench.v1';
const KEEP = 12;
const SWEEP_KEY = 'frameslice.bench.sweep';
/** A Full run that has not come back to the next quality within this long is dropped. */
const SWEEP_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * How a Full run reaches each quality. The grass field, shadow map size,
 * edge smoothing and plant density are built once when the page opens, so a
 * quality switch on a running page only changes view distance and resolution.
 * A Full run therefore opens the page once per quality and carries its rows
 * across in sessionStorage.
 */
export interface BenchTiers {
  /** The quality this page was opened at. */
  current: QualityName;
  /** Every quality, in the order a Full run measures them. */
  order: readonly QualityName[];
  /** Opens this page again at quality q. */
  open(q: QualityName): void;
  store?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

interface Sweep {
  opts: BenchOptions;
  plan: QualityName[];
  /** Index in plan of the quality being measured now. */
  at: number;
  rows: BenchRowData[];
  startQuality: string;
  /** Steps of one quality, for the progress bar. */
  perTier: number;
  savedAt: number;
}

/** Short browser name from the user agent, without the version noise. */
export function browserName(ua: string, brave = false): string {
  const os = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'unknown OS';
  const b = brave
    ? 'Brave'
    : /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /CriOS|Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'browser';
  return `${b} on ${os}`;
}

/** The parts of a run a person compares: average new frames a second with and without the scheduler. */
export function summary(r: BenchResult): { base: number; sched: number; gain: number } {
  const avg = (mode: BenchRowData['mode']) => {
    const xs = r.rows.filter(x => x.mode === mode).map(drawn);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  };
  const base = avg('baseline');
  const sched = avg('scheduled');
  return { base, sched, gain: base > 0 ? sched / base - 1 : 0 };
}

export interface Pair {
  quality: string;
  pressure: number;
  base: BenchRowData;
  sched: BenchRowData;
}

/** Baseline and scheduler rows side by side, per quality and pressure, in run order. */
export function pairs(r: BenchResult): Pair[] {
  const out: Pair[] = [];
  const fallback = r.device.quality;
  for (const b of r.rows) {
    if (b.mode !== 'baseline') continue;
    const q = b.quality ?? fallback;
    const s = r.rows.find(x => x.mode === 'scheduled' && x.pressure === b.pressure && (x.quality ?? fallback) === q);
    if (s) out.push({ quality: q, pressure: b.pressure, base: b, sched: s });
  }
  return out;
}

/** A difference in new frames a second smaller than this is noise. */
const NOISE_FPS = 3;
/** The bench stops a quality's pressure steps once the baseline draws fewer new frames a second than this. */
const STOP_FPS = 40;

/**
 * Plain sentences on what a run shows, one per quality: where the baseline
 * runs out of time, and whether the scheduler helps there.
 */
/** Lines that come before the usual findings when the device itself is the problem. */
function deviceFindings(r: BenchResult): string[] {
  if (r.device.software)
    return [
      `The browser drew this on the CPU (${r.device.gpu ?? 'a software renderer'}), not on the graphics card, so these numbers measure software rendering, not the scheduler. Check chrome://gpu, then run it again.`,
    ];
  const base = r.rows.find(x => x.mode === 'baseline' && x.pressure === 1 && x.gpuMs != null) ?? r.rows.find(x => x.gpuMs != null);
  if (base?.gpuMs != null && base.gpuMs > 100)
    return [
      `The GPU took ${base.gpuMs.toFixed(0)} ms for one frame at pressure ×1, against 16.7 ms that a frame has. That is far more than this scene costs on a working graphics card, so the browser is probably not using the card properly. The scheduler can leave work out, but it cannot make that fit.`,
    ];
  return [];
}

/**
 * One sentence that answers "did the scheduler help here?", shown above the
 * detailed findings. Compares the heaviest step the plain loop struggled at.
 */
export function verdict(r: BenchResult): string {
  if (r.device.software) return 'Not a scheduler result: the browser drew this on the CPU, not the graphics card.';
  if (r.kind === 'governor') {
    const loads = ['heavy', 'medium', 'light', undefined] as const;
    for (const load of loads) {
      const man = r.rows.find(x => x.load === load && x.setup === 'manual');
      const auto = r.rows.find(x => x.load === load && x.setup === 'auto');
      if (!man || !auto) continue;
      const at = load ? `at ${load} load` : 'under load';
      const m = man.missesPerMin ?? 0;
      const a = auto.missesPerMin ?? 0;
      if (a < m * 0.8 && m - a >= 30)
        return `The governor beat the hand-picked policy ${at}: ${a.toFixed(0)} missed frames a minute against ${m.toFixed(0)}.`;
      if (a > m * 1.25 && a - m >= 30)
        return `The governor did worse than the hand-picked policy ${at}: ${a.toFixed(0)} missed frames a minute against ${m.toFixed(0)}.`;
      return `The governor and the hand-picked policy did about the same ${at}.`;
    }
    return 'This run is missing a row, so there is nothing to compare.';
  }
  const ps = pairs(r);
  const strained = ps.filter(p => drawn(p.base) < 57);
  if (!strained.length) return 'This device kept 60 fps without the scheduler at every load tried, so it had nothing to leave out.';
  const best = strained.reduce((a, b) => (drawn(b.sched) - drawn(b.base) > drawn(a.sched) - drawn(a.base) ? b : a));
  const gain = drawn(best.sched) - drawn(best.base);
  const easy = ps.filter(p => drawn(p.base) >= 57 && drawn(p.base) - drawn(p.sched) >= NOISE_FPS);
  const where = `${best.quality} ×${best.pressure}`;
  if (gain >= NOISE_FPS)
    return (
      `The scheduler helped once the frame ran out of time: ${drawn(best.sched).toFixed(0)} fps against ${drawn(best.base).toFixed(0)} at ${where}` +
      (easy.length
        ? ', but it cost a little where there was time to spare.'
        : ps.length > strained.length
          ? ', and matched the plain loop where there was time to spare.'
          : '.')
    );
  if (gain <= -NOISE_FPS) return `The scheduler did not help on this device: ${drawn(best.sched).toFixed(0)} fps against ${drawn(best.base).toFixed(0)} at ${where}.`;
  return 'The scheduler did no better than the plain loop on this device.';
}

export function findings(r: BenchResult): string[] {
  return [...deviceFindings(r), ...budgetFindings(r), ...sceneFindings(r)];
}

/** A run that gave the scheduler less time than a frame is a stress test, not a like-for-like comparison. */
function budgetFindings(r: BenchResult): string[] {
  if (r.kind === 'governor') return [];
  const sched = r.rows.find(x => x.mode === 'scheduled');
  const target = sched?.missTargetMs ?? FRAME_MS;
  if (!sched?.budgetMs || sched.budgetMs >= target * 0.75) return [];
  return [
    `The scheduler had ${sched.budgetMs} ms a frame here while the no-scheduler rows drew everything, so the scheduler rows draw less on purpose. Misses are counted against ${target.toFixed(1)} ms for both. For a like-for-like comparison, run it with the 8 ms switch off.`,
  ];
}

function sceneFindings(r: BenchResult): string[] {
  if (r.kind === 'governor') return governorFindings(r);
  const byQuality = new Map<string, Pair[]>();
  for (const p of pairs(r)) byQuality.set(p.quality, [...(byQuality.get(p.quality) ?? []), p]);
  const out: string[] = [];
  for (const [q, ps] of byQuality) {
    const Q = q[0]!.toUpperCase() + q.slice(1);
    const strained = ps.find(p => drawn(p.base) < 57);
    const helps = ps.find(p => drawn(p.sched) - drawn(p.base) >= NOISE_FPS);
    const hurts = ps.find(p => drawn(p.base) - drawn(p.sched) >= NOISE_FPS);
    const last = ps.at(-1)!;
    if (!strained) {
      const room = headroom(last.base);
      out.push(
        `${Q}: the baseline kept 60 fps up to pressure ×${last.pressure}` +
          (last.base.gpuMs != null || last.base.cpuMs > 0 ? `, with ${room.toFixed(1)} ms of the frame to spare` : '') +
          '. Nothing to schedule away here.',
      );
      continue;
    }
    let s = `${Q}: the baseline fell to ${drawn(strained.base).toFixed(0)} fps at pressure ×${strained.pressure}`;
    if (helps) s += `; from ×${helps.pressure} the scheduler kept ${drawn(helps.sched).toFixed(0)} fps against ${drawn(helps.base).toFixed(0)}`;
    else if (hurts) s += `; the scheduler was slower there (${drawn(hurts.sched).toFixed(0)} against ${drawn(hurts.base).toFixed(0)} fps at ×${hurts.pressure})`;
    else s += '; the scheduler did no better';
    s += '.';
    if (last.sched.stoppedHere) s += ` Heavier steps were not run, because the baseline was already under ${STOP_FPS} fps.`;
    out.push(s);
  }
  return out;
}

const pct = (x: number | null | undefined) => (x == null ? '' : (x * 100).toFixed(0) + '%');

export function toCsv(results: readonly BenchResult[]): string {
  const head =
    'finished,backend,timed,quality,thread,browser,screen,cores,run,pressure,budget_ms,display_fps,new_frames_per_s,slowest_frames_ms,slowest_1pct_ms,missed_per_min,minimap_wait_ms,scene_thread_ms,gpu_ms,headroom_ms,frames_held_back,optional_work_left_out,old_work_left_out,setup,policies,switches,pixel_share,gpu,software,pixels,miss_target_ms,gpu_ms_passes_added_up,load,budget_stretch';
  const lines = results.flatMap(r =>
    r.rows.map(x =>
      [
        r.at,
        r.device.backend,
        r.device.timed,
        x.quality ?? r.device.quality,
        r.device.thread,
        r.device.browser,
        r.device.screen,
        r.device.cores ?? '',
        x.setup ? SETUP_WORD[x.setup] : x.mode === 'baseline' ? 'no scheduler' : 'scheduler',
        x.pressure,
        x.budgetMs ?? '',
        x.fps.toFixed(1),
        x.drawnFps === undefined ? '' : x.drawnFps.toFixed(1),
        x.p95Ms.toFixed(1),
        x.p99Ms === undefined ? '' : x.p99Ms.toFixed(1),
        x.missesPerMin === undefined ? '' : x.missesPerMin.toFixed(0),
        x.minimapWaitMs == null ? '' : x.minimapWaitMs.toFixed(0),
        x.cpuMs.toFixed(2),
        x.gpuMs == null ? '' : x.gpuMs.toFixed(2),
        headroom(x).toFixed(1),
        pct(x.heldBack),
        pct(x.leftOut),
        pct(x.skipped),
        x.setup ?? '',
        x.policies?.join(' then ') ?? '',
        x.switches ?? '',
        x.scale === undefined ? '' : x.scale.toFixed(2),
        r.device.gpu ?? '',
        r.device.software === undefined ? '' : r.device.software ? 'yes' : 'no',
        x.pixels ?? '',
        x.missTargetMs === undefined ? '' : x.missTargetMs.toFixed(1),
        x.gpuSummedMs == null ? '' : x.gpuSummedMs.toFixed(2),
        x.load ?? '',
        x.budgetScale == null ? '' : x.budgetScale.toFixed(2),
      ]
        .map(v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v)))
        .join(','),
    ),
  );
  return [head, ...lines].join('\n');
}

/** One run as a question for the helper, under the server's 2000-character limit. */
export function helperQuestion(r: BenchResult): string {
  const d = r.device;
  const lines = r.rows.map(
    x =>
      `${x.quality ?? d.quality}, ${x.load ? `${x.load} load, ` : ''}${x.setup ? `${SETUP_WORD[x.setup]} (${x.policies?.join(' then ') ?? ''}${x.scale !== undefined && x.scale < 1 ? `, ${Math.round(x.scale * 100)}% pixels` : ''})` : `${x.mode === 'baseline' ? 'no scheduler' : 'scheduler'}, x${x.pressure}`}: ${drawn(x).toFixed(0)} new fps, slowest ${x.p95Ms.toFixed(0)} ms` +
      (x.p99Ms !== undefined ? `, slowest 1% ${x.p99Ms.toFixed(0)} ms` : '') +
      (x.missesPerMin !== undefined ? `, ${x.missesPerMin.toFixed(0)} missed a minute` : '') +
      (x.minimapWaitMs != null ? `, minimap waited up to ${(x.minimapWaitMs / 1000).toFixed(1)} s` : '') +
      `, CPU ${x.cpuMs.toFixed(1)} ms` +
      (x.gpuMs != null ? `, GPU ${x.gpuMs.toFixed(1)} ms` : '') +
      (x.heldBack != null ? `, ${Math.round(x.heldBack * 100)}% frames held back` : '') +
      (x.leftOut != null ? `, ${Math.round(x.leftOut * 100)}% optional work left out` : '') +
      (x.skipped != null ? `, ${Math.round(x.skipped * 100)}% work left out (old count)` : ''),
  );
  return [
    'Here are my benchmark results from this page. Explain in plain words what they show about the scheduler on my device, point out anything odd, and suggest one or two things to try next.',
    `Device: ${d.browser}, ${d.backend} (${d.timed}), scene on the ${d.thread}, screen ${d.screen}${d.cores ? `, ${d.cores} CPU threads` : ''}${d.touch ? ', touch screen' : ''}${d.gpu ? `, graphics: ${d.gpu}` : ''}${d.software ? ' (software renderer: the browser draws on the CPU, not the graphics card)' : ''}${r.rows[0]?.pixels ? `, ${(r.rows[0].pixels / 1e6).toFixed(2)} million pixels a frame` : ''}.`,
    r.kind === 'governor'
      ? 'This run kept an artificial load on (real CPU busy work and extra GPU passes) and compared the policy picked by hand, the automatic governor, and the governor with dynamic resolution, first at the scene\'s own load and then with every GPU layer drawn 8 times over. Each setup settles for 2 s, then measures for 5 s.'
      : `Each step settles, then measures for a few seconds; the scheduler's budget is ${r.rows.find(x => x.mode === 'scheduled')?.budgetMs ?? 16} ms. Pressure makes every GPU layer draw that many times over.`,
    ...lines,
  ]
    .join('\n')
    .slice(0, 1900);
}

/** Plain sentences for a governor run: how the governor compares with the policy picked by hand. */
export function governorFindings(r: BenchResult): string[] {
  const loads: Array<BenchRowData['load']> = r.rows.some(x => x.load) ? ['light', 'medium', 'heavy'] : [undefined];
  const out: string[] = [];
  const miss = (x: BenchRowData) => x.missesPerMin ?? 0;
  const wait = (x: BenchRowData) => (x.minimapWaitMs ?? 0) / 1000;
  const slow = (x: BenchRowData) => (x.p99Ms ?? x.p95Ms).toFixed(0);
  for (const load of loads) {
    const rows = r.rows.filter(x => x.load === load);
    const row = (k: BenchRowData['setup']) => rows.find(x => x.setup === k);
    const man = row('manual');
    const auto = row('auto');
    const res = row('auto-res');
    if (!man || !auto) continue;
    const at = load === 'light' ? 'Light load' : load === 'medium' ? `Medium load (×${man.pressure})` : load === 'heavy' ? `Heavy load (×${man.pressure})` : 'Under load';
    const hand = man.policies?.[0] ?? 'the hand-picked policy';
    out.push(
      `${at}, ${hand} by hand: ${drawn(man).toFixed(0)} new frames a second, ${miss(man).toFixed(0)} missed a minute, slowest 1% at ${slow(man)} ms, minimap waited up to ${wait(man).toFixed(1)} s.`,
    );
    const went = auto.policies?.length ? auto.policies.join(', then ') : 'its pick';
    out.push(
      `${at}, governor (${went}${auto.switches ? `, ${auto.switches} switch${auto.switches === 1 ? '' : 'es'}` : ', no switch'}): ${drawn(auto).toFixed(0)} new frames a second, ${miss(auto).toFixed(0)} missed a minute, slowest 1% at ${slow(auto)} ms, minimap waited up to ${wait(auto).toFixed(1)} s.`,
    );
    if (res) {
      out.push(
        `${at}, with dynamic resolution: ${Math.round((res.scale ?? 1) * 100)}% of the pixels on average, ${drawn(res).toFixed(0)} new frames a second, ${miss(res).toFixed(0)} missed a minute.`,
      );
    }
  }
  return out.length ? out : ['This run is missing a row, so there is nothing to compare.'];
}

export class BenchControl {
  state: BenchState = { status: 'idle', done: 0, total: 6, label: '', error: null, current: null, history: [] };
  private kind: BenchKind = 'quick';
  private listeners = new Set<() => void>();
  private device: BenchDevice | null = null;
  private tiers: BenchTiers | null = null;
  private sweep: Sweep | null = null;

  constructor(
    private readonly runner: (opts: BenchOptions) => void,
    private readonly store: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage,
  ) {
    this.state.history = this.load();
    this.state.current = this.state.history[0] ?? null;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<BenchState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  /** What this page runs on; read again at the start of each run (quality can drop). */
  setDevice(d: BenchDevice): void {
    this.device = d;
  }

  get canRun(): boolean {
    return this.device !== null && this.state.status !== 'running';
  }

  /**
   * Lets a Full run reopen the page at each quality. Call after setDevice;
   * returns true when this page was opened by a Full run and has taken it up.
   */
  useTiers(t: BenchTiers): boolean {
    this.tiers = t;
    const s = this.readSweep();
    if (!s) return false;
    if (Date.now() - s.savedAt > SWEEP_MAX_AGE_MS || s.plan[s.at] !== t.current) {
      this.clearSweep();
      return false;
    }
    this.sweep = s;
    this.kind = 'full';
    this.emit({ status: 'running', done: s.at * s.perTier, total: s.plan.length * s.perTier, label: `Measuring ${t.current}`, error: null });
    this.runner({ ...s.opts, qualities: [t.current] });
    return true;
  }

  start(opts: BenchOptions = { kind: 'quick' }): boolean {
    if (!this.canRun) return false;
    this.kind = opts.kind;
    const t = this.tiers;
    if (opts.kind === 'full' && t && t.order.length > 1) {
      const plan = [...t.order];
      const perTier = BENCH_FULL_STEPS_PER_QUALITY;
      this.sweep = { opts, plan, at: 0, rows: [], startQuality: t.current, perTier, savedAt: Date.now() };
      this.emit({ status: 'running', done: 0, total: plan.length * perTier, label: 'Starting', error: null });
      if (t.current !== plan[0]) {
        this.saveSweep();
        this.emit({ label: `Opening the page at ${plan[0]} quality` });
        t.open(plan[0]!);
      } else {
        this.runner({ ...opts, qualities: [t.current] });
      }
      return true;
    }
    this.emit({ status: 'running', done: 0, label: 'Starting', error: null });
    this.runner(opts);
    return true;
  }

  progress(done: number, label: string, total?: number): void {
    if (this.state.status !== 'running') return;
    const s = this.sweep;
    if (s) {
      this.emit({ done: s.at * s.perTier + Math.min(done, s.perTier), label });
      return;
    }
    this.emit(total === undefined ? { done, label } : { done, label, total });
  }

  finish(rows: BenchRowData[], device?: Partial<BenchDevice>): BenchResult | null {
    if (!this.device) return null;
    const s = this.sweep;
    if (s) {
      s.rows.push(...rows);
      const next = s.plan[s.at + 1];
      if (next !== undefined && this.tiers) {
        s.at += 1;
        this.saveSweep();
        this.emit({ done: s.at * s.perTier, label: `Opening the page at ${next} quality` });
        this.tiers.open(next);
        return null;
      }
      rows = s.rows;
      device = { ...device, quality: s.startQuality };
      this.sweep = null;
      this.clearSweep();
    }
    const result: BenchResult = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      device: { ...this.device, ...device },
      kind: this.kind,
      rows,
    };
    const history = [result, ...this.state.history].slice(0, KEEP);
    this.save(history);
    this.emit({ status: 'idle', done: this.state.total, label: 'Done', current: result, history });
    return result;
  }

  fail(message: string): void {
    if (this.sweep) {
      this.sweep = null;
      this.clearSweep();
    }
    this.emit({ status: 'error', error: message, label: '' });
  }

  private sweepStore() {
    return this.tiers?.store ?? (typeof sessionStorage === 'undefined' ? null : sessionStorage);
  }

  private readSweep(): Sweep | null {
    try {
      const raw = this.sweepStore()?.getItem(SWEEP_KEY);
      const s = raw ? (JSON.parse(raw) as Sweep) : null;
      return s && Array.isArray(s.plan) && Array.isArray(s.rows) && typeof s.at === 'number' ? s : null;
    } catch {
      return null;
    }
  }

  private saveSweep(): void {
    if (!this.sweep) return;
    this.sweep.savedAt = Date.now();
    try {
      this.sweepStore()?.setItem(SWEEP_KEY, JSON.stringify(this.sweep));
    } catch {
      /* private mode: the run stops at this quality */
    }
  }

  private clearSweep(): void {
    try {
      this.sweepStore()?.removeItem(SWEEP_KEY);
    } catch {
      /* nothing kept */
    }
  }

  show(id: string): void {
    const r = this.state.history.find(h => h.id === id);
    if (r) this.emit({ current: r });
  }

  forget(id: string): void {
    const history = this.state.history.filter(h => h.id !== id);
    this.save(history);
    this.emit({ history, current: this.state.current?.id === id ? (history[0] ?? null) : this.state.current });
  }

  private load(): BenchResult[] {
    try {
      const raw = this.store?.getItem(KEY);
      const xs = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(xs) ? (xs.filter(x => x && typeof x === 'object' && Array.isArray((x as BenchResult).rows)) as BenchResult[]).slice(0, KEEP) : [];
    } catch {
      return [];
    }
  }

  private save(history: BenchResult[]): void {
    try {
      this.store?.setItem(KEY, JSON.stringify(history));
    } catch {
      // Private mode or a full store: the runs stay for this visit only.
    }
  }
}
