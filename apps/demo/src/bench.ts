/**
 * The benchmark as a thing the dashboard owns: start it, follow its progress,
 * keep past runs on this device (localStorage), export them, and turn one run
 * into a question for the AI helper. The measuring itself is runBench in
 * live.ts; this file only holds state, so it runs the same whether the scene
 * is on the main thread or in the worker.
 *
 * It is a benchmark in the Cinebench sense: it measures this device. The same
 * scene runs with and without the scheduler at three GPU pressures, so the
 * numbers say what the scheduler buys on this phone or computer.
 */

/** One measured run: one mode at one pressure (same shape as live.ts's BenchRow). */
export interface BenchRowData {
  mode: 'baseline' | 'scheduled';
  pressure: number;
  fps: number;
  p95Ms: number;
  cpuMs: number;
  skipped: number | null;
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
}

export interface BenchResult {
  id: string;
  /** ISO time it finished. */
  at: string;
  device: BenchDevice;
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

/** Short browser name from the user agent, without the version noise. */
export function browserName(ua: string): string {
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
  const b = /Edg\//.test(ua)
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

/** The parts of a run a person compares: average fps with and without the scheduler. */
export function summary(r: BenchResult): { base: number; sched: number; gain: number } {
  const avg = (mode: BenchRowData['mode']) => {
    const xs = r.rows.filter(x => x.mode === mode).map(x => x.fps);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
  };
  const base = avg('baseline');
  const sched = avg('scheduled');
  return { base, sched, gain: base > 0 ? sched / base - 1 : 0 };
}

export function toCsv(results: readonly BenchResult[]): string {
  const head = 'finished,backend,timed,quality,thread,browser,screen,cores,run,pressure,fps,slowest_frames_ms,scene_thread_ms,work_left_out';
  const lines = results.flatMap(r =>
    r.rows.map(x =>
      [
        r.at,
        r.device.backend,
        r.device.timed,
        r.device.quality,
        r.device.thread,
        r.device.browser,
        r.device.screen,
        r.device.cores ?? '',
        x.mode === 'baseline' ? 'no scheduler' : 'scheduler',
        x.pressure,
        x.fps.toFixed(1),
        x.p95Ms.toFixed(1),
        x.cpuMs.toFixed(2),
        x.skipped === null ? '' : (x.skipped * 100).toFixed(0) + '%',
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
      `${x.mode === 'baseline' ? 'No scheduler' : 'Scheduler'} at pressure x${x.pressure}: ${x.fps.toFixed(0)} fps, slowest frames ${x.p95Ms.toFixed(0)} ms, scene thread ${x.cpuMs.toFixed(1)} ms per frame` +
      (x.skipped === null ? '' : `, ${Math.round(x.skipped * 100)}% of the optional GPU work left out`),
  );
  return [
    'Here are my benchmark results from this page. Explain in plain words what they show about the scheduler on my device, point out anything odd, and suggest one or two things to try next.',
    `Device: ${d.browser}, ${d.backend} (${d.timed}), ${d.quality} quality, scene on the ${d.thread}, screen ${d.screen}${d.cores ? `, ${d.cores} CPU threads` : ''}${d.touch ? ', touch screen' : ''}.`,
    'Each run is 4 seconds after 1.5 seconds to settle, with a 16 ms budget.',
    ...lines,
  ]
    .join('\n')
    .slice(0, 1900);
}

export class BenchControl {
  state: BenchState = { status: 'idle', done: 0, total: 6, label: '', error: null, current: null, history: [] };
  private listeners = new Set<() => void>();
  private device: BenchDevice | null = null;

  constructor(
    private readonly runner: () => void,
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

  start(): boolean {
    if (!this.canRun) return false;
    this.emit({ status: 'running', done: 0, label: 'Starting', error: null });
    this.runner();
    return true;
  }

  progress(done: number, label: string): void {
    if (this.state.status !== 'running') return;
    this.emit({ done, label });
  }

  finish(rows: BenchRowData[], device?: Partial<BenchDevice>): BenchResult | null {
    if (!this.device) return null;
    const result: BenchResult = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      device: { ...this.device, ...device },
      rows,
    };
    const history = [result, ...this.state.history].slice(0, KEEP);
    this.save(history);
    this.emit({ status: 'idle', done: this.state.total, label: 'Done', current: result, history });
    return result;
  }

  fail(message: string): void {
    this.emit({ status: 'error', error: message, label: '' });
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
