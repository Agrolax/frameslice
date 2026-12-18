import type { FrameRecord, Policy, Scheduler } from '@frameslice/core';

/**
 * What the dashboard needs from a scheduler. A Scheduler fits; so does a
 * mirror of one that runs in a Web Worker.
 */
export type SchedulerView = Pick<Scheduler, 'policy' | 'frameBudgetMs' | 'resetStats' | 'getJobs' | 'getTrace' | 'metrics' | 'on'>;
import { drawGantt, ganttLayout, hitTest, type GanttLayout } from './gantt';
import { explainDecision, inspectFrame, summarizeNow } from './explain';
import {
  PCB_COLUMNS,
  TransitionLog,
  buildGanttModel,
  buildMetricTiles,
  buildPcbRows,
  clamp,
  currentFrame,
  defaultPolicies,
  fmtMs,
  jobColor,
  matchPolicyKey,
  type GanttModel,
  type MetricTile,
  type PcbColumnKey,
  pcbCellText,
} from './model';
import { injectStyles } from './styles';

export interface MountOptions {
  /** Called when the GPU pressure slider moves. Without it the slider is disabled. */
  onPressure?(x: number): void;
  /** Initial pressure shown on the slider. Default 1. */
  pressure?: number;
  /** Policies offered by the switcher. Default: FCFS, SJF, Round Robin, Priority, Priority + aging. */
  policies?: Record<string, () => Policy>;
  /** Stops or restarts the scheduler (and so the scene). Without it, Pause only freezes the dashboard. */
  onPause?(paused: boolean): void;
  /** Runs exactly one scheduler frame while paused. */
  onStep?(): void;
  /** Plain names for the jobs, by job name. */
  labels?: Readonly<Record<string, string>>;
  /** What a viewer sees in the scene when a job does not run, by job name. */
  effects?: Readonly<Record<string, string>>;
  /** A control that makes one job do its real work N times over. */
  heavy?: {
    /** Job name to what "heavier" means for it. */
    jobs: Readonly<Record<string, string>>;
    onLoad(job: string, times: number): void;
  };
  /** The deadlock demo: jobs made to share resources. */
  deadlock?: {
    /** The jobs that share the resources; the first two take the single-unit ones in the order picked. */
    jobs: readonly string[];
    /** Resource id to plain name. */
    locks: Readonly<Record<string, string>>;
    /** Units of each resource (a resource not listed has one). */
    resources?: Readonly<Record<string, number>>;
    /** off: no resources; same: one order; opposite: opposite orders. Banker's turns on deadlock avoidance. */
    onMode(order: 'off' | 'same' | 'opposite', recovery: 'preempt' | 'wait', avoidance?: 'none' | 'bankers'): void;
    /** Takes the locks back from one job in the cycle, now. */
    onBreak(): void;
  };
  /** A short note shown at the bottom, folded. */
  about?: { title: string; items: readonly string[] };
}

/**
 * The dashboard's controls, driven by code instead of clicks (the AI helper
 * uses these). Each call updates the panel exactly as the matching click would.
 */
export interface DashboardControl {
  policies(): string[];
  /** Key of the active policy, or null if it matches none of the offered ones. */
  policy(): string | null;
  /** Switches policy (and resets the metrics, like the buttons). False for an unknown key. */
  setPolicy(key: string): boolean;
  paused(): boolean;
  setPaused(p: boolean): void;
  /** Runs one frame while paused. False when not paused or stepping is not wired. */
  step(): boolean;
  budgetMs(): number;
  /** Clamped to the slider's range; returns the value used. */
  setBudget(ms: number): number;
  /** Null when there is no pressure control. */
  pressure(): number | null;
  setPressure(x: number): number | null;
  /** Jobs the heavy control can load, with what "heavier" means for each. */
  heavyJobs(): Readonly<Record<string, string>>;
  /** Current extra loads, job name to times (only jobs above ×1). */
  loads(): Record<string, number>;
  /** Times is clamped to 1..32. False when the job cannot be made heavy. */
  setLoad(job: string, times: number): boolean;
  clearLoads(): void;
  /** Shows one frame in the inspector (pausing first if needed). */
  selectFrame(frame: number): boolean;
}

export interface DashboardHandle {
  /** Main-thread time the dashboard spent redrawing, in ms per second, over the last 2 seconds. */
  workMsPerSecond(): number;
  control: DashboardControl;
  /** Where extra panels (the AI helper) can be added, above the timeline. */
  slot: HTMLElement;
  destroy(): void;
}

export const LOAD_MAX = 32;

export const BUDGET_MIN_MS = 4;
export const BUDGET_MAX_MS = 20;
export const PRESSURE_MIN = 0.5;
export const PRESSURE_MAX = 3;
/** Frames shown in the Gantt chart by default. */
export const GANTT_WINDOW = 120;
/** Zoom choices for the timeline, in frames. */
export const GANTT_WINDOWS = [30, 60, 120, 240, 480] as const;
const MAX_WINDOW = 480;
/** Timeline redraw interval in calm mode (about 3 per second). */
export const CALM_INTERVAL_MS = 330;
/** DOM refresh interval (about 5 per second). */
export const DOM_INTERVAL_MS = 200;
/** Gantt redraw interval (about 15 per second). Redrawing on every display
 * frame cost main-thread time the scene needs, for no visible gain. */
export const GANTT_INTERVAL_MS = 66;

type Cells = Record<PcbColumnKey, HTMLTableCellElement>;

export function mount(container: HTMLElement, sched: SchedulerView, opts: MountOptions = {}): DashboardHandle {
  const doc = container.ownerDocument;
  const maybeWin = doc.defaultView;
  if (!maybeWin) throw new Error('mount(): the container must belong to a document with a window');
  const win: Window = maybeWin;
  const releaseStyles = injectStyles(doc);
  const policies = opts.policies ?? defaultPolicies();
  const log = new TransitionLog();
  const cleanups: (() => void)[] = [];

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  // ---- skeleton ----
  const root = el('div', 'fs-dash');
  const slot = el('div', 'fs-slot');

  const top = el('div', 'fs-top');
  const title = el('h2', 'fs-title', 'Scheduler');
  const frameInfo = el('div', 'fs-frame');
  top.append(title, frameInfo);

  // Time bar: pause the moment, step one frame, zoom, calm view.
  const timebar = el('section', 'fs-card fs-timebar');
  const liveTag = el('span', 'fs-live', '● Live');
  const pauseBtn = el('button', 'fs-btn', 'Pause');
  pauseBtn.type = 'button';
  pauseBtn.setAttribute('aria-pressed', 'false');
  const stepBtn = el('button', 'fs-btn', 'Step one frame');
  stepBtn.type = 'button';
  stepBtn.disabled = true;
  const followBtn = el('button', 'fs-btn', 'Show newest');
  followBtn.type = 'button';
  followBtn.hidden = true;
  const zoomSeg = el('div', 'fs-seg');
  zoomSeg.setAttribute('role', 'group');
  zoomSeg.setAttribute('aria-label', 'Frames shown in the timeline');
  const zoomButtons = new Map<number, HTMLButtonElement>();
  for (const w of GANTT_WINDOWS) {
    const b = el('button', undefined, `${w}`);
    b.type = 'button';
    b.title = `Show the last ${w} frames`;
    b.addEventListener('click', () => {
      ganttWindow = w;
      syncZoom();
      requestDraw(true);
    });
    zoomButtons.set(w, b);
    zoomSeg.append(b);
  }
  const zoomBox = el('div');
  zoomBox.append(el('span', 'fs-timebar-zoom-label', 'Frames shown: '), zoomSeg);
  zoomBox.style.display = 'flex';
  zoomBox.style.alignItems = 'center';
  zoomBox.style.gap = '8px';
  const calmBtn = el('button', 'fs-btn', 'Calm view');
  calmBtn.type = 'button';
  calmBtn.title = 'Redraw the timeline about 3 times a second instead of 15';
  calmBtn.setAttribute('aria-pressed', 'true');
  const timeNote = el(
    'div',
    'fs-timebar-note',
    opts.onPause
      ? 'Pause stops the scheduler, so the scene freezes too. Then click any column of the timeline, or use the arrow keys on it, to see what happened in that frame.'
      : 'Pause freezes this panel; the scene keeps running. Click a column of the timeline to see that frame.',
  );
  timebar.append(liveTag, pauseBtn, stepBtn, followBtn, zoomBox, calmBtn, timeNote);

  // Right now: plain sentences about what is going on.
  const nowCard = el('section', 'fs-card');
  nowCard.append(el('h3', 'fs-h', 'What is happening'));
  const nowList = el('ul', 'fs-now');
  nowCard.append(nowList);

  // Heavy job.
  let heavyCard: HTMLElement | null = null;
  const loads = new Map<string, number>();
  let applyLoad = (_job: string, _n: number): boolean => false;
  let clearLoads = (): void => {};
  if (opts.heavy) {
    const h = opts.heavy;
    heavyCard = el('section', 'fs-card fs-heavy');
    heavyCard.append(el('h3', 'fs-h', 'Make a job heavy'));
    const row = el('div', 'fs-heavy-row');
    const pick = el('select');
    pick.setAttribute('aria-label', 'Job to make heavy');
    for (const name of Object.keys(h.jobs)) {
      const o = el('option', undefined, opts.labels?.[name] ? `${opts.labels[name]} (${name})` : name);
      o.value = name;
      pick.append(o);
    }
    const times = slider('Work it does', 1, LOAD_MAX, 1);
    times.input.value = '1';
    times.output.value = '×1';
    const resetBtn = el('button', 'fs-btn', 'Back to normal');
    resetBtn.type = 'button';
    const what = el('div', 'fs-heavy-what');
    const describe = () => {
      const job = pick.value;
      const n = loads.get(job) ?? 1;
      const effect = opts.effects?.[job];
      what.textContent =
        `×${n}: ${h.jobs[job]?.replace(/\bN\b/g, String(n)) ?? ''}.` +
        (effect ? ` If the scheduler stops giving it turns, you will see this: ${effect}.` : '') +
        ' Try it under SJF (the heavy job starves) and under Priority (it runs first and every frame gets slow).';
    };
    pick.addEventListener('change', () => {
      const n = loads.get(pick.value) ?? 1;
      times.input.value = String(n);
      times.output.value = `×${n}`;
      describe();
    });
    applyLoad = (job, n) => {
      if (!(job in h.jobs)) return false;
      n = clamp(Math.round(n), 1, LOAD_MAX);
      if (n === 1) loads.delete(job);
      else loads.set(job, n);
      pick.value = job;
      times.input.value = String(n);
      times.output.value = `×${n}`;
      h.onLoad(job, n);
      describe();
      return true;
    };
    clearLoads = () => {
      for (const job of loads.keys()) h.onLoad(job, 1);
      loads.clear();
      times.input.value = '1';
      times.output.value = '×1';
      describe();
    };
    times.input.addEventListener('input', () => applyLoad(pick.value, Number(times.input.value)));
    resetBtn.addEventListener('click', () => clearLoads());
    row.append(pick, resetBtn);
    heavyCard.append(row, times.wrap, what);
    describe();
  }

  // Controls
  const controls = el('section', 'fs-card fs-controls');
  const policyBox = el('div');
  policyBox.append(el('h3', 'fs-h', 'Policy'));
  const seg = el('div', 'fs-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Scheduling policy');
  const policyButtons = new Map<string, HTMLButtonElement>();
  for (const key of Object.keys(policies)) {
    const b = el('button', undefined, key);
    b.type = 'button';
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => applyPolicy(key));
    policyButtons.set(key, b);
    seg.append(b);
  }
  policyBox.append(seg);
  function applyPolicy(key: string): boolean {
    const make = policies[key];
    if (!make) return false;
    sched.policy = make();
    sched.resetStats(); // metrics now describe the new policy only
    seenPolicy = sched.policy;
    activePolicy = key;
    syncPolicyButtons();
    domDirty = true;
    return true;
  }

  const budget = slider('Frame budget', BUDGET_MIN_MS, BUDGET_MAX_MS, 0.5);
  budget.input.value = String(clamp(sched.frameBudgetMs, BUDGET_MIN_MS, BUDGET_MAX_MS));
  budget.output.value = `${fmtMs(sched.frameBudgetMs)} ms`;
  const applyBudget = (x: number): number => {
    const v = clamp(Math.round(x * 2) / 2, BUDGET_MIN_MS, BUDGET_MAX_MS);
    sched.frameBudgetMs = v;
    budget.input.value = String(v);
    budget.output.value = `${fmtMs(v)} ms`;
    return v;
  };
  budget.input.addEventListener('input', () => applyBudget(Number(budget.input.value)));

  const pressure = slider('GPU pressure', PRESSURE_MIN, PRESSURE_MAX, 0.05);
  const p0 = opts.pressure ?? 1;
  pressure.input.value = String(clamp(p0, PRESSURE_MIN, PRESSURE_MAX));
  pressure.output.value = `×${p0.toFixed(2)}`;
  if (!opts.onPressure) {
    pressure.input.disabled = true;
    pressure.input.title = 'No pressure handler was passed to mount()';
  }
  let pressureNow = clamp(p0, PRESSURE_MIN, PRESSURE_MAX);
  const applyPressure = (x: number): number | null => {
    if (!opts.onPressure) return null;
    const v = clamp(x, PRESSURE_MIN, PRESSURE_MAX);
    pressureNow = v;
    pressure.input.value = String(v);
    pressure.output.value = `×${v.toFixed(2)}`;
    opts.onPressure(v);
    return v;
  };
  pressure.input.addEventListener('input', () => applyPressure(Number(pressure.input.value)));
  controls.append(policyBox, budget.wrap, pressure.wrap);

  // Metrics
  const metricsCard = el('section', 'fs-card');
  const metricsHead = el('h3', 'fs-h', 'Metrics');
  const metricsGrid = el('div', 'fs-metrics');
  const tileEls = new Map<MetricTile['key'], { tile: HTMLElement; value: HTMLElement; unit: HTMLElement }>();
  for (const t of buildMetricTiles(sched.metrics())) {
    const tile = el('div', 'fs-tile');
    const value = el('span', 'fs-tile-value');
    const unit = el('span', 'fs-tile-unit');
    const v = el('div');
    v.append(value, unit);
    tile.append(el('div', 'fs-tile-label', t.label), v);
    tileEls.set(t.key, { tile, value, unit });
    metricsGrid.append(tile);
  }
  metricsCard.append(metricsHead, metricsGrid);

  // Gantt
  const ganttCard = el('section', 'fs-card');
  const ganttHead = el('h3', 'fs-h');
  const ganttAside = el('span', 'fs-h-aside');
  ganttHead.append(document_text('Timeline (Gantt chart)'), ganttAside);
  const ganttWrap = el('div', 'fs-gantt-wrap');
  const canvas = el('canvas', 'fs-gantt');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Timeline of which jobs ran in each recent frame. Click a column to inspect that frame.');
  canvas.tabIndex = 0;
  const tip = el('div', 'fs-tip');
  tip.hidden = true;
  ganttWrap.append(canvas, tip);
  const legend = el('div', 'fs-legend');
  for (const [cls, text] of [
    ['ran', 'ran'],
    ['skipped', 'did not fit the budget'],
    ['waiting', 'waited its turn'],
    ['idle', 'nothing to do'],
    ['inflight', 'still on the GPU'],
    ['blocked', 'waiting on another job'],
    ['deferred', 'frame sent nothing'],
    ['actual', 'measured frame time'],
    ['miss', 'over budget'],
    ['pred', 'planned (estimates)'],
    ['budget', 'budget'],
  ] as const) {
    const s = el('span');
    s.append(el('i', `fs-sw fs-sw-${cls}`), document_text(text));
    legend.append(s);
  }
  ganttCard.append(ganttHead, ganttWrap, legend);

  // Frame inspector.
  const inspCard = el('section', 'fs-card');
  const inspTitle = el('h3', 'fs-h');
  const inspHead = el('p', 'fs-insp-head');
  const budgetBar = el('div', 'fs-budgetbar');
  const budgetCap = el('div', 'fs-budgetbar-cap');
  const inspWrap = el('div', 'fs-table-wrap');
  const inspTable = el('table', 'fs-table fs-insp');
  const inspThead = el('thead');
  const inspHeadRow = el('tr');
  for (const [label, l] of [
    ['Job', true],
    ['What happened', true],
    ['Why', true],
    ['Needs', false],
    ['Budget left', false],
  ] as const) {
    const th = el('th', l ? 'fs-l' : undefined, label);
    th.scope = 'col';
    inspHeadRow.append(th);
  }
  inspThead.append(inspHeadRow);
  const inspBody = el('tbody');
  inspTable.append(inspThead, inspBody);
  inspWrap.append(inspTable);
  inspCard.append(inspTitle, inspHead, budgetBar, budgetCap, inspWrap);

  let aboutCard: HTMLElement | null = null;
  if (opts.about) {
    aboutCard = el('section', 'fs-card');
    const det = el('details', 'fs-about');
    det.append(el('summary', undefined, opts.about.title));
    const ul = el('ul');
    for (const item of opts.about.items) ul.append(el('li', undefined, item));
    det.append(ul);
    aboutCard.append(det);
  }

  // PCB table
  const tableCard = el('section', 'fs-card');
  tableCard.append(el('h3', 'fs-h', 'Process control blocks'));
  const tableWrap = el('div', 'fs-table-wrap');
  const table = el('table', 'fs-table');
  const thead = el('thead');
  const headRow = el('tr');
  for (const c of PCB_COLUMNS) {
    const th = el('th', c.key === 'name' || c.key === 'state' ? 'fs-l' : undefined, c.label);
    th.title = c.title;
    th.scope = 'col';
    headRow.append(th);
  }
  thead.append(headRow);
  const tbody = el('tbody');
  table.append(thead, tbody);
  tableWrap.append(table);
  tableCard.append(tableWrap);

  root.append(top, timebar, nowCard, controls);
  if (heavyCard) root.append(heavyCard);
  root.append(slot);
  root.append(ganttCard, inspCard, metricsCard, tableCard);
  if (aboutCard) root.append(aboutCard);
  container.append(root);

  function document_text(t: string): Text {
    return doc.createTextNode(t);
  }

  function slider(label: string, min: number, max: number, step: number) {
    const wrap = el('div', 'fs-slider');
    const id = `fs-${label.toLowerCase().replace(/\W+/g, '-')}-${Math.random().toString(36).slice(2, 8)}`;
    const lab = el('label', undefined, label);
    lab.htmlFor = id;
    const output = el('output');
    output.htmlFor.add(id);
    const input = el('input');
    input.type = 'range';
    input.id = id;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    wrap.append(lab, output, input);
    return { wrap, input, output };
  }

  // ---- view state: zoom, pause, selection ----
  let ganttWindow: number = GANTT_WINDOW;
  let calm = true;
  let paused = false;
  /** While paused, the trace as it stood (plus any stepped frames). */
  let frozen: readonly FrameRecord[] | null = null;
  /** Frame number picked for the inspector; null follows the newest. */
  let selectedFrame: number | null = null;
  let hoverCol: number | null = null;
  let lastModel: GanttModel | null = null;
  let lastLayout: GanttLayout | null = null;
  let stepPending = false;

  const viewTrace = (): readonly FrameRecord[] => frozen ?? sched.getTrace();

  function syncZoom(): void {
    for (const [w, b] of zoomButtons) b.setAttribute('aria-pressed', String(w === ganttWindow));
    ganttAside.textContent = `last ${ganttWindow} frames · hover for details, click to inspect`;
  }
  syncZoom();

  function setPaused(p: boolean): void {
    paused = p;
    frozen = p ? sched.getTrace().slice(-MAX_WINDOW) : null;
    if (!p) selectedFrame = null;
    else if (selectedFrame === null) selectedFrame = frozen?.at(-1)?.frame ?? null;
    opts.onPause?.(p);
    pauseBtn.textContent = p ? 'Resume' : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(p));
    stepBtn.disabled = !p || !opts.onStep;
    liveTag.textContent = p ? (opts.onPause ? '❚❚ Paused' : '❚❚ Panel paused') : '● Live';
    liveTag.dataset.paused = String(p);
    followBtn.hidden = true;
    requestDraw(true);
    renderInspector();
    renderNow();
  }
  pauseBtn.addEventListener('click', () => setPaused(!paused));
  stepBtn.addEventListener('click', () => {
    if (!paused || !opts.onStep) return;
    stepPending = true;
    opts.onStep();
  });
  followBtn.addEventListener('click', () => {
    selectedFrame = paused ? (viewTrace().at(-1)?.frame ?? null) : null;
    followBtn.hidden = true;
    requestDraw(true);
    renderInspector();
  });
  calmBtn.addEventListener('click', () => {
    calm = !calm;
    calmBtn.setAttribute('aria-pressed', String(calm));
  });

  function select(frame: number | null): void {
    selectedFrame = frame;
    followBtn.hidden = frame === null;
    requestDraw(true);
    renderInspector();
  }

  // Hover and click on the timeline.
  const pointAt = (e: MouseEvent) => {
    if (!lastModel || !lastLayout) return null;
    const r = canvas.getBoundingClientRect();
    return hitTest(lastLayout, lastModel, e.clientX - r.left, e.clientY - r.top);
  };
  canvas.addEventListener('mousemove', e => {
    const hit = pointAt(e);
    const col = hit?.column ?? null;
    if (col !== hoverCol) {
      hoverCol = col;
      requestDraw(true);
    }
    showTip(hit, e);
  });
  canvas.addEventListener('mouseleave', () => {
    hoverCol = null;
    tip.hidden = true;
    requestDraw(true);
  });
  canvas.addEventListener('click', e => {
    const hit = pointAt(e);
    if (!hit || !lastModel) return;
    const f = lastModel.columns[hit.column]?.frame;
    if (f === undefined) return;
    if (!paused) setPaused(true);
    select(f);
  });
  canvas.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const t = viewTrace();
    if (t.length === 0) return;
    e.preventDefault();
    if (!paused) setPaused(true);
    const cur = selectedFrame ?? t[t.length - 1]!.frame;
    let i = t.findIndex(r => r.frame === cur);
    if (i < 0) i = t.length - 1;
    i = clamp(i + (e.key === 'ArrowLeft' ? -1 : 1), Math.max(0, t.length - ganttWindow), t.length - 1);
    select(t[i]!.frame);
  });

  function showTip(hit: { column: number; row: number | null } | null, e: MouseEvent): void {
    if (!hit || !lastModel) {
      tip.hidden = true;
      return;
    }
    const col = lastModel.columns[hit.column]!;
    const parts: string[] = [];
    const head = `<b>Frame ${col.frame}</b> <span class="fs-tip-sub">· budget ${fmtMs(col.budgetMs)} ms · planned ${fmtMs(col.predictedMs)} ms · measured ${fmtMs(col.actualMs)} ms</span>`;
    parts.push(head);
    if (col.deferred) parts.push('Nothing was sent: two batches were still on the GPU.');
    if (hit.row !== null) {
      const row = lastModel.rows[hit.row]!;
      const d = row.outcomes[hit.column];
      const name = row.label ? `${escapeText(row.label)} <span class="fs-tip-sub">(${escapeText(row.name)})</span>` : escapeText(row.name);
      if (d) {
        const ex = explainDecision(d, sched.policy.name, col.budgetMs);
        parts.push(`${name}: <b>${ex.word}</b>. ${escapeText(ex.reason)}`);
      } else {
        parts.push(`${name}: ${row.cells[hit.column]}`);
      }
    }
    parts.push('<span class="fs-tip-sub">Click to inspect this frame.</span>');
    tip.innerHTML = parts.join('<br>');
    tip.hidden = false;
    const wr = ganttWrap.getBoundingClientRect();
    const x = e.clientX - wr.left;
    const y = e.clientY - wr.top;
    const tw = tip.offsetWidth || 260;
    tip.style.left = `${Math.max(0, Math.min(wr.width - tw, x + 14))}px`;
    tip.style.top = `${y + 16}px`;
  }

  function escapeText(t: string): string {
    return t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  }

  function renderInspector(): void {
    const t = viewTrace();
    const rec = selectedFrame === null ? t.at(-1) : t.find(r => r.frame === selectedFrame);
    if (!rec) {
      inspTitle.textContent = 'Inspect a frame';
      inspHead.textContent = 'No frames yet.';
      inspBody.replaceChildren();
      return;
    }
    const ins = inspectFrame(rec, sched.getJobs(), sched.policy.name, opts.labels);
    inspTitle.replaceChildren(
      document_text(`Frame ${ins.frame}`),
      el('span', 'fs-h-aside', selectedFrame === null ? 'newest (pause to hold one still)' : 'picked'),
    );
    inspHead.textContent =
      `${ins.headline} Budget ${fmtMs(ins.budgetMs)} ms; the jobs that ran were estimated at ${fmtMs(ins.plannedMs)} ms` +
      (ins.actualMs !== null ? ` and took ${fmtMs(ins.actualMs)} ms as measured.` : ', not measured yet.');
    // Budget bar: estimates of the jobs that ran, in order, against the budget.
    const scale = Math.max(ins.budgetMs, ins.plannedMs, ins.actualMs ?? 0) * 1.05 || 1;
    budgetBar.replaceChildren();
    let x = 0;
    for (const seg of ins.segments) {
      const i = el('i');
      i.style.left = `${(x / scale) * 100}%`;
      i.style.width = `${(seg.ms / scale) * 100}%`;
      i.style.background = seg.color;
      i.title = `${seg.label}: about ${fmtMs(seg.ms)} ms`;
      budgetBar.append(i);
      x += seg.ms;
    }
    const line = el('span', 'fs-bline');
    line.style.left = `${(ins.budgetMs / scale) * 100}%`;
    line.title = `budget ${fmtMs(ins.budgetMs)} ms`;
    budgetBar.append(line);
    budgetCap.replaceChildren(
      el('span', undefined, 'jobs that ran, by their estimates, in pick order'),
      el('span', undefined, `dashed line: ${fmtMs(ins.budgetMs)} ms budget`),
    );
    inspBody.replaceChildren(
      ...ins.rows.map(r => {
        const tr = el('tr');
        const name = el('td', 'fs-l fs-name');
        const dot = el('span', 'fs-dot');
        dot.style.background = r.color;
        name.append(dot, document_text(r.label));
        name.title = r.name;
        const v = el('td', 'fs-l');
        const vs = el('span', 'fs-verdict', r.order !== null && r.explained.verdict === 'ran' ? `${r.explained.word} (#${r.order})` : r.explained.word);
        vs.dataset.v = r.explained.verdict;
        v.append(vs);
        const why = el('td', 'fs-why', r.explained.reason);
        const need = el('td', undefined, `${fmtMs(r.costEstMs)} ms`);
        const left = el('td', undefined, r.explained.verdict === 'idle' || r.explained.verdict === 'busy' ? '–' : `${fmtMs(r.budgetLeftMs)} ms`);
        tr.append(name, v, why, need, left);
        return tr;
      }),
    );
  }

  function renderNow(): void {
    const lines = summarizeNow(viewTrace(), sched.getJobs(), {
      ...(opts.labels ? { labels: opts.labels } : {}),
      ...(opts.effects ? { effects: opts.effects } : {}),
    });
    const key = lines.join('\n');
    if (nowList.dataset.key === key) return;
    nowList.dataset.key = key;
    nowList.replaceChildren(...lines.map(l => el('li', undefined, l)));
  }

  // ---- policy state ----
  let activePolicy = matchPolicyKey(sched.policy, policies);
  let seenPolicy: Policy = sched.policy;
  function syncPolicyButtons(): void {
    for (const [key, b] of policyButtons) b.setAttribute('aria-pressed', String(key === activePolicy));
  }
  syncPolicyButtons();

  // ---- transition log ----
  const f0 = currentFrame(sched.getTrace());
  for (const j of sched.getJobs()) log.seed(j.id, j.state, f0);

  // ---- DOM updates (throttled) ----
  type RowEntry = ReturnType<typeof makeRow>;
  let rowEls = new Map<number, RowEntry>();
  let rowOrder = '';

  function updateDom(): void {
    const trace = sched.getTrace();
    const frame = currentFrame(trace);
    const m = sched.metrics();

    // Header. The policy may also be swapped from outside the dashboard.
    if (sched.policy !== seenPolicy) {
      seenPolicy = sched.policy;
      const key = matchPolicyKey(sched.policy, policies);
      if (key !== activePolicy) {
        activePolicy = key;
        syncPolicyButtons();
      }
    }
    frameInfo.replaceChildren(
      document_text('Frame '),
      el('b', undefined, String(trace.length ? frame : '–')),
      document_text(` · ${sched.policy.name}`),
    );

    // Budget slider follows external changes (unless the user is dragging it).
    if (doc.activeElement !== budget.input) {
      const want = clamp(sched.frameBudgetMs, BUDGET_MIN_MS, BUDGET_MAX_MS);
      if (Number(budget.input.value) !== want) budget.input.value = String(want);
      budget.output.value = `${fmtMs(sched.frameBudgetMs)} ms`;
    }

    // Metrics
    for (const t of buildMetricTiles(m)) {
      const e = tileEls.get(t.key);
      if (!e) continue;
      if (e.value.textContent !== t.value) e.value.textContent = t.value;
      if (e.unit.textContent !== t.unit) e.unit.textContent = t.unit;
      if (e.tile.dataset.tone !== t.tone) e.tile.dataset.tone = t.tone;
    }

    // Table: rebuild rows only when the job set changes, then patch text.
    const rows = buildPcbRows(sched.getJobs(), frame);
    const order = rows.map(r => r.id).join(',');
    if (order !== rowOrder) {
      rowOrder = order;
      const next = new Map<number, RowEntry>();
      tbody.replaceChildren();
      for (const r of rows) {
        const existing = rowEls.get(r.id);
        const entry = existing ?? makeRow(r.id);
        next.set(r.id, entry);
        tbody.append(entry.tr);
      }
      rowEls = next;
    }
    for (const r of rows) {
      const entry = rowEls.get(r.id);
      if (!entry) continue;
      const text = pcbCellText(r);
      for (const c of PCB_COLUMNS) {
        const v = text[c.key];
        if (entry.last[c.key] === v) continue;
        entry.last[c.key] = v;
        const td = entry.cells[c.key];
        if (c.key === 'state') {
          const state = td.firstElementChild as HTMLElement;
          state.textContent = v.charAt(0) + v.slice(1).toLowerCase();
          state.dataset.state = v;
        } else if (c.key === 'name') {
          td.title = v;
          entry.name.data = v;
          entry.mand.hidden = !r.mandatory;
        } else {
          td.textContent = v;
        }
      }
      // Highlight long waits.
      entry.cells.wait.classList.toggle('fs-hot', r.waitFrames > 30);
      entry.cells.stale.classList.toggle('fs-dim', r.staleness === null);
    }
  }

  function makeRow(id: number) {
    const tr = el('tr');
    const cells = {} as Cells;
    const name = document_text('');
    const mand = el('span', 'fs-mand', 'every frame');
    mand.title = 'Mandatory: runs every frame, not scheduled';
    mand.hidden = true;
    for (const c of PCB_COLUMNS) {
      const td = el('td', c.key === 'name' || c.key === 'state' ? 'fs-l' : undefined);
      if (c.key === 'name') {
        td.classList.add('fs-name');
        const dot = el('span', 'fs-dot');
        dot.style.background = sched.getJobs().find(j => j.id === id)?.color ?? jobColor(id);
        td.append(dot, name, mand);
      } else if (c.key === 'state') {
        td.append(el('span', 'fs-state'));
      }
      cells[c.key] = td;
      tr.append(td);
    }
    return { tr, cells, name, mand, last: {} as Record<string, string> };
  }

  // ---- canvas (throttled to GANTT_INTERVAL_MS, drawn in an animation frame) ----
  let cssW = 0;
  let rafId: number | null = null;
  let waitId: number | null = null;
  let lastDraw = -Infinity;
  const now = () => win.performance?.now() ?? Date.now();
  const raf: (cb: () => void) => number =
    typeof win.requestAnimationFrame === 'function'
      ? cb => win.requestAnimationFrame(cb)
      : cb => win.setTimeout(cb, 16);
  const caf: (id: number) => void =
    typeof win.cancelAnimationFrame === 'function' ? id => win.cancelAnimationFrame(id) : id => win.clearTimeout(id);

  /** When each redraw finished and how long it took, for workMsPerSecond(). */
  const work: { t: number; ms: number }[] = [];
  function timed(f: () => void): void {
    const t0 = now();
    f();
    const t1 = now();
    work.push({ t: t1, ms: t1 - t0 });
    while (work.length > 0 && work[0]!.t < t1 - 2000) work.shift();
  }

  function drawNow(): void {
    rafId = null;
    lastDraw = now();
    timed(drawGanttNow);
  }

  function drawGanttNow(): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const width = cssW || ganttWrap.clientWidth || 480;
    const trace = viewTrace();
    const model = buildGanttModel(trace, sched.getJobs(), ganttWindow, log, {
      hideMandatory: true,
      ...(opts.labels ? { labels: opts.labels } : {}),
    });
    if (model.columns.length > 0 && !paused) log.prune(model.columns[0]!.frame - MAX_WINDOW);
    const L = ganttLayout(width, model.rows.length, model.window);
    lastModel = model;
    lastLayout = L;
    const dpr = Math.max(1, Math.min(3, win.devicePixelRatio || 1));
    const pw = Math.round(L.width * dpr);
    const ph = Math.round(L.height * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.height = `${L.height}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sel = selectedFrame === null ? null : model.columns.findIndex(c => c.frame === selectedFrame);
    drawGantt(ctx, model, L, { hover: hoverCol, selected: sel === -1 ? null : sel });
  }

  function requestDraw(force = false): void {
    if (force) {
      if (waitId !== null) {
        win.clearTimeout(waitId);
        waitId = null;
      }
      if (rafId === null) rafId = raf(drawNow);
      return;
    }
    if (paused) return;
    if (rafId !== null || waitId !== null) return;
    const wait = lastDraw + (calm ? CALM_INTERVAL_MS : GANTT_INTERVAL_MS) - now();
    if (wait <= 0) {
      rafId = raf(drawNow);
      return;
    }
    waitId = win.setTimeout(() => {
      waitId = null;
      rafId = raf(drawNow);
    }, wait);
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(entries => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0 && w !== cssW) {
        cssW = w;
        requestDraw();
      }
    });
    ro.observe(ganttWrap);
    cleanups.push(() => ro.disconnect());
  } else {
    const onResize = () => {
      cssW = ganttWrap.clientWidth;
      requestDraw();
    };
    win.addEventListener('resize', onResize);
    cleanups.push(() => win.removeEventListener('resize', onResize));
  }

  // ---- scheduler events ----
  let domDirty = true;
  cleanups.push(
    sched.on('transition', ev => {
      log.record(ev);
      domDirty = true;
    }),
    sched.on('frame', rec => {
      domDirty = true;
      if (paused && stepPending && rec.frame > (frozen?.at(-1)?.frame ?? -1)) {
        stepPending = false;
        frozen = sched.getTrace().slice(-MAX_WINDOW);
        selectedFrame = rec.frame;
        requestDraw(true);
        renderInspector();
        renderNow();
        return;
      }
      requestDraw();
    }),
    sched.on('settled', () => {
      domDirty = true;
      if (paused && frozen) {
        // A stepped batch came back from the GPU: show its measured time.
        frozen = sched.getTrace().slice(-MAX_WINDOW);
        requestDraw(true);
        renderInspector();
        return;
      }
      requestDraw();
    }),
  );

  let slowTick = 0;
  const timer = win.setInterval(() => {
    // Sentences and the inspector change slowly enough to read: about once a second.
    if (!paused && ++slowTick % 5 === 0) {
      timed(renderNow);
      if (selectedFrame === null) timed(renderInspector);
    }
    if (!domDirty) return;
    domDirty = false;
    timed(updateDom);
  }, DOM_INTERVAL_MS);
  cleanups.push(() => win.clearInterval(timer));

  updateDom();
  domDirty = false;
  renderNow();
  renderInspector();
  requestDraw();

  let destroyed = false;
  const control: DashboardControl = {
    policies: () => Object.keys(policies),
    policy: () => activePolicy,
    setPolicy: key => applyPolicy(key),
    paused: () => paused,
    setPaused: p => {
      if (p !== paused) setPaused(p);
    },
    step: () => {
      if (!paused || !opts.onStep) return false;
      stepPending = true;
      opts.onStep();
      return true;
    },
    budgetMs: () => sched.frameBudgetMs,
    setBudget: ms => applyBudget(ms),
    pressure: () => (opts.onPressure ? pressureNow : null),
    setPressure: x => applyPressure(x),
    heavyJobs: () => opts.heavy?.jobs ?? {},
    loads: () => Object.fromEntries(loads),
    setLoad: (job, n) => applyLoad(job, n),
    clearLoads: () => clearLoads(),
    selectFrame: f => {
      if (!paused) setPaused(true);
      if (!viewTrace().some(r => r.frame === f)) return false;
      select(f);
      return true;
    },
  };
  return {
    control,
    slot,
    workMsPerSecond(): number {
      const t = now();
      return work.filter(w => w.t >= t - 2000).reduce((a, w) => a + w.ms, 0) / 2;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (paused) opts.onPause?.(false);
      for (const c of cleanups.splice(0)) c();
      if (rafId !== null) caf(rafId);
      if (waitId !== null) win.clearTimeout(waitId);
      rafId = null;
      root.remove();
      releaseStyles();
    },
  };
}
