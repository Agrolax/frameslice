import type { Policy, Scheduler } from '@frameslice/core';

/**
 * What the dashboard needs from a scheduler. A Scheduler fits; so does a
 * mirror of one that runs in a Web Worker.
 */
export type SchedulerView = Pick<Scheduler, 'policy' | 'frameBudgetMs' | 'resetStats' | 'getJobs' | 'getTrace' | 'metrics' | 'on'>;
import { drawGantt, ganttLayout } from './gantt';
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
}

export interface DashboardHandle {
  /** Main-thread time the dashboard spent redrawing, in ms per second, over the last 2 seconds. */
  workMsPerSecond(): number;
  destroy(): void;
}

export const BUDGET_MIN_MS = 4;
export const BUDGET_MAX_MS = 20;
export const PRESSURE_MIN = 0.5;
export const PRESSURE_MAX = 3;
/** Frames shown in the Gantt chart. */
export const GANTT_WINDOW = 120;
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

  const top = el('div', 'fs-top');
  const title = el('h2', 'fs-title', 'Scheduler');
  const frameInfo = el('div', 'fs-frame');
  top.append(title, frameInfo);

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
    b.addEventListener('click', () => {
      const make = policies[key];
      if (!make) return;
      sched.policy = make();
      sched.resetStats(); // metrics now describe the new policy only
      seenPolicy = sched.policy;
      activePolicy = key;
      syncPolicyButtons();
      domDirty = true;
    });
    policyButtons.set(key, b);
    seg.append(b);
  }
  policyBox.append(seg);

  const budget = slider('Frame budget', BUDGET_MIN_MS, BUDGET_MAX_MS, 0.5);
  budget.input.value = String(clamp(sched.frameBudgetMs, BUDGET_MIN_MS, BUDGET_MAX_MS));
  budget.output.value = `${fmtMs(sched.frameBudgetMs)} ms`;
  budget.input.addEventListener('input', () => {
    const v = clamp(Number(budget.input.value), BUDGET_MIN_MS, BUDGET_MAX_MS);
    sched.frameBudgetMs = v;
    budget.output.value = `${fmtMs(v)} ms`;
  });

  const pressure = slider('GPU pressure', PRESSURE_MIN, PRESSURE_MAX, 0.05);
  const p0 = opts.pressure ?? 1;
  pressure.input.value = String(clamp(p0, PRESSURE_MIN, PRESSURE_MAX));
  pressure.output.value = `×${p0.toFixed(2)}`;
  if (!opts.onPressure) {
    pressure.input.disabled = true;
    pressure.input.title = 'No pressure handler was passed to mount()';
  }
  pressure.input.addEventListener('input', () => {
    const v = clamp(Number(pressure.input.value), PRESSURE_MIN, PRESSURE_MAX);
    pressure.output.value = `×${v.toFixed(2)}`;
    opts.onPressure?.(v);
  });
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
  ganttHead.append(document_text('Gantt chart'), el('span', 'fs-h-aside', `last ${GANTT_WINDOW} frames`));
  const ganttWrap = el('div', 'fs-gantt-wrap');
  const canvas = el('canvas', 'fs-gantt');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Gantt chart of which jobs ran in each recent frame');
  ganttWrap.append(canvas);
  const legend = el('div', 'fs-legend');
  for (const [cls, text] of [
    ['ran', 'ran'],
    ['inflight', 'in flight'],
    ['blocked', 'blocked'],
    ['deferred', 'deferred frame'],
    ['actual', 'actual ms'],
    ['miss', 'over budget'],
    ['pred', 'predicted'],
    ['budget', 'budget'],
  ] as const) {
    const s = el('span');
    s.append(el('i', `fs-sw fs-sw-${cls}`), document_text(text));
    legend.append(s);
  }
  ganttCard.append(ganttHead, ganttWrap, legend);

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

  root.append(top, controls, metricsCard, ganttCard, tableCard);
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
    const trace = sched.getTrace();
    const model = buildGanttModel(trace, sched.getJobs(), GANTT_WINDOW, log);
    if (model.columns.length > 0) log.prune(model.columns[0]!.frame);
    const L = ganttLayout(width, model.rows.length, model.window);
    const dpr = Math.max(1, Math.min(3, win.devicePixelRatio || 1));
    const pw = Math.round(L.width * dpr);
    const ph = Math.round(L.height * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.height = `${L.height}px`;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawGantt(ctx, model, L);
  }

  function requestDraw(): void {
    if (rafId !== null || waitId !== null) return;
    const wait = lastDraw + GANTT_INTERVAL_MS - now();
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
    sched.on('frame', () => {
      domDirty = true;
      requestDraw();
    }),
    sched.on('settled', () => {
      domDirty = true;
      requestDraw();
    }),
  );

  const timer = win.setInterval(() => {
    if (!domDirty) return;
    domDirty = false;
    timed(updateDom);
  }, DOM_INTERVAL_MS);
  cleanups.push(() => win.clearInterval(timer));

  updateDom();
  domDirty = false;
  requestDraw();

  let destroyed = false;
  return {
    workMsPerSecond(): number {
      const t = now();
      return work.filter(w => w.t >= t - 2000).reduce((a, w) => a + w.ms, 0) / 2;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const c of cleanups.splice(0)) c();
      if (rafId !== null) caf(rafId);
      if (waitId !== null) win.clearTimeout(waitId);
      rafId = null;
      root.remove();
      releaseStyles();
    },
  };
}
