/**
 * A floating lil-gui panel for any game that uses @frameslice/kit:
 * policy, budget, pressure, live numbers per job, a bench and an AI helper.
 *
 *   import { createPanel } from '@frameslice/kit/panel';
 *   createPanel(fs, { title: 'Frameslice', assistant: { endpoint: '/api/island' } });
 */
import GUI from 'lil-gui';
import { POLICIES, type BenchRow, type Kit, type Mode, type PolicyName } from './index';

export interface AssistantOptions {
  /** POST endpoint that takes { messages } and answers { turn } (see api/island.ts). */
  endpoint: string;
  /** Extra page data the helper sees in get_state (for example the quest log). */
  context?: () => Record<string, unknown>;
}

export interface PanelOptions {
  title?: string;
  container?: HTMLElement;
  /** Start folded. Default false. */
  closed?: boolean;
  assistant?: AssistantOptions;
  /** Facts about the device and settings, saved with the bench JSON (backend, quality, screen size...). */
  info?: () => Record<string, unknown>;
}

export interface Panel {
  gui: GUI;
  dispose(): void;
}

const STYLE_ID = 'frameslice-panel-style';
const CSS = `
.fs-panel.lil-gui { --background-color:#1D1D1D; --widget-color:#2B2B2B; --hover-color:#363636; --focus-color:#404040;
  --text-color:#E6E6E6; --title-background-color:#2B2B2B; --title-text-color:#E6E6E6; --number-color:#E8833A;
  --string-color:#E6E6E6; --font-size:12px; --input-font-size:12px; --widget-height:22px; --padding:6px; --spacing:6px;
  --font-family: ui-sans-serif, system-ui, sans-serif; border:1px solid #3A3A3A; border-radius:4px; }
.fs-panel .fs-box { padding:6px 8px 8px; color:#E6E6E6; font:12px/1.45 ui-sans-serif, system-ui, sans-serif; }
.fs-panel .fs-row { display:grid; grid-template-columns:1fr 48px 52px 40px; gap:4px; padding:1px 0; }
.fs-panel .fs-row span:not(:first-child) { text-align:right; font-variant-numeric:tabular-nums; }
.fs-panel .fs-head { color:#9A9A9A; }
.fs-panel .fs-bar { height:3px; background:#2B2B2B; margin:0 0 3px; }
.fs-panel .fs-bar i { display:block; height:3px; background:#E8833A; }
.fs-panel .fs-muted { color:#9A9A9A; }
.fs-panel table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.fs-panel td, .fs-panel th { padding:2px 3px; text-align:right; border-bottom:1px solid #2B2B2B; font-weight:400; }
.fs-panel td:first-child, .fs-panel th:first-child { text-align:left; }
.fs-panel th { color:#9A9A9A; }
.fs-panel .fs-answer { white-space:pre-wrap; max-height:220px; overflow:auto; }
.fs-panel .fs-q { color:#E8833A; margin-top:6px; }
`;

/**
 * One line under the bench table when the scheduler cannot be what limits the frame:
 * the frame takes far longer than all the scheduled work, so the rest is the GPU
 * (or the browser) drawing, and no choice of jobs can win that time back.
 */
export function verdict(rows: BenchRow[], budgetMs: number): string {
  const base = rows.find(r => r.mode === 'baseline' && r.pressure === 1);
  if (!base) return '';
  const outside = base.avgMs - base.workMs;
  if (base.avgMs > Math.max(25, budgetMs * 2.5) && outside > base.workMs * 2)
    return `<div class="fs-muted" style="margin-top:6px"><b>GPU-bound here.</b> A frame takes ${base.avgMs.toFixed(0)} ms but the scheduled work is only ${base.workMs.toFixed(0)} ms, so drawing is the limit and the scheduler cannot help. Try a lower quality or WebGL 2.</div>`;
  return '';
}

export function createPanel(kit: Kit, opts: PanelOptions = {}): Panel {
  if (!document.getElementById(STYLE_ID)) {
    const s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
  }
  const gui = new GUI({ title: opts.title ?? 'Frameslice', ...(opts.container ? { container: opts.container } : {}), width: 300 });
  gui.domElement.classList.add('fs-panel');

  // Scheduler controls.
  const s = gui.addFolder('Scheduler');
  const policyOptions = Object.fromEntries(Object.entries(POLICIES).map(([k, v]) => [v, k]));
  const ctl = {
    mode: kit.mode as Mode,
    policy: kit.policy as PolicyName,
    governor: kit.governor,
    budget: kit.budgetMs,
    paused: kit.paused,
    pressure: 1,
    heavyJob: '',
    heavyTimes: 1,
  };
  s.add(ctl, 'mode', { Scheduled: 'scheduled', 'No scheduler': 'baseline' }).name('Mode').onChange((v: Mode) => (kit.mode = v)).listen();
  s.add(ctl, 'policy', policyOptions).name('Policy').onChange((v: PolicyName) => {
    // Picking a policy by hand turns the governor off, or it would switch straight back.
    kit.governor = false;
    kit.policy = v;
    kit.resetStats();
  }).listen();
  s.add(ctl, 'governor').name('Auto policy (governor)').onChange((v: boolean) => (kit.governor = v)).listen();
  s.add(ctl, 'budget', 1, 20, 0.5).name('Budget (ms)').onChange((v: number) => (kit.budgetMs = v)).listen();
  s.add(ctl, 'paused').name('Pause optional jobs').onChange((v: boolean) => (kit.paused = v)).listen();
  s.add(ctl, 'pressure', 1, 12, 1).name('Pressure (all jobs)').onChange((v: number) => {
    for (const j of kit.jobs()) if (!j.mandatory) kit.job(j.name)!.heavy = v;
  });
  const optional = kit.jobs().filter(j => !j.mandatory).map(j => j.name);
  ctl.heavyJob = optional[0] ?? '';
  s.add(ctl, 'heavyJob', optional).name('Make heavy');
  s.add(ctl, 'heavyTimes', 1, 12, 1).name('Times').onChange((v: number) => {
    const h = kit.job(ctl.heavyJob);
    if (h) h.heavy = v;
  });

  // Live numbers.
  const live = gui.addFolder('Live');
  const liveBox = box(live);
  const render = () => {
    const st = kit.stats();
    ctl.mode = kit.mode;
    ctl.policy = kit.policy;
    ctl.governor = kit.governor;
    ctl.budget = kit.budgetMs;
    ctl.paused = kit.paused;
    const rows = st.jobs
      .map(j => {
        const pct = st.window ? Math.round((100 * j.ran) / Math.max(1, j.ran + j.idle + j.waited)) : 0;
        const heavy = j.heavy > 1 ? ` x${j.heavy}` : '';
        return `<div class="fs-row"><span>${esc(j.name)}${heavy}${j.mandatory ? ' <span class="fs-muted">always</span>' : ''}</span><span>${pct}%</span><span>${j.costMs.toFixed(2)}</span><span>${j.waited}</span></div><div class="fs-bar"><i style="width:${pct}%"></i></div>`;
      })
      .join('');
    liveBox.innerHTML =
      `<div>${st.fps.toFixed(0)} fps · p95 ${st.p95Ms.toFixed(1)} ms · ${st.missesPerMin} late/min</div>` +
      `<div class="fs-muted">Jobs ${st.workMs.toFixed(2)} ms per frame of ${kit.budgetMs} ms budget${kit.isBenching ? ' · bench running' : ''}</div>` +
      (kit.governor ? `<div class="fs-muted">Governor: ${esc(kit.governorState.reason)}</div>` : '') +
      `<div class="fs-row fs-head" style="margin-top:6px"><span>Job</span><span>Ran</span><span>ms</span><span>Wait</span></div>${rows}` +
      `<div class="fs-muted" style="margin-top:4px">Ran: share of the last ${st.window} frames. Wait: frames it had work but was not picked.</div>`;
  };
  const timer = window.setInterval(render, 250);
  render();

  // Bench.
  const b = gui.addFolder('Bench');
  b.close();
  const benchCtl = { seconds: 3, run: () => void runBench(), copy: () => void copyJson() };
  b.add(benchCtl, 'seconds', 2, 8, 1).name('Seconds per row');
  const runBtn = b.add(benchCtl, 'run').name('Run bench (no scheduler vs scheduled)');
  b.add(benchCtl, 'copy').name('Copy results as JSON');
  const benchBox = box(b);
  benchBox.innerHTML = '<span class="fs-muted">Runs the game with no scheduler and then scheduled, at pressure x1, x4 and x8. Keep the tab in front.</span>';
  let lastRows: BenchRow[] = [];
  async function runBench() {
    if (kit.isBenching) return;
    runBtn.disable();
    try {
      lastRows = await kit.bench({
        seconds: benchCtl.seconds,
        onProgress: (t, d, n) => (benchBox.innerHTML = `<span class="fs-muted">${esc(t)} (${d}/${n})</span>`),
      });
      benchBox.innerHTML =
        '<table><tr><th>Run</th><th>fps</th><th>p95</th><th>late/min</th></tr>' +
        lastRows
          .map(r => `<tr><td>${r.mode === 'baseline' ? 'No sched' : 'Sched'} x${r.pressure}</td><td>${r.fps.toFixed(0)}</td><td>${r.p95Ms.toFixed(1)}</td><td>${r.missesPerMin.toFixed(0)}</td></tr>`)
          .join('') +
        '</table>' +
        verdict(lastRows, kit.budgetMs);
    } finally {
      runBtn.enable();
    }
  }
  async function copyJson() {
    const data = {
      when: new Date().toISOString(),
      userAgent: navigator.userAgent,
      device: opts.info?.() ?? null,
      policy: kit.policy,
      governor: kit.governorState,
      budgetMs: kit.budgetMs,
      rows: lastRows.map(r => ({ ...r, outsideMs: Math.max(0, r.avgMs - r.workMs) })),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
      benchBox.insertAdjacentHTML('beforeend', '<div class="fs-muted">Copied.</div>');
    } catch {
      benchBox.insertAdjacentHTML('beforeend', `<pre style="white-space:pre-wrap">${esc(JSON.stringify(data))}</pre>`);
    }
  }

  // AI helper.
  if (opts.assistant) addAssistant(gui, kit, opts.assistant);

  if (opts.closed) gui.close();
  return {
    gui,
    dispose() {
      window.clearInterval(timer);
      gui.destroy();
    },
  };
}

function box(folder: GUI): HTMLDivElement {
  const d = document.createElement('div');
  d.className = 'fs-box';
  folder.$children.appendChild(d);
  return d;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

type Msg =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text?: string; textSignature?: string; calls?: { id: string; name: string; args: Record<string, unknown> }[]; model?: string }
  | { role: 'tool'; id: string; name: string; result: unknown };

function addAssistant(gui: GUI, kit: Kit, a: AssistantOptions) {
  const f = gui.addFolder('Ask the helper');
  f.close();
  const ctl = { question: '', ask: () => void ask(), clear: () => clear() };
  const q = f.add(ctl, 'question').name('Question');
  const askBtn = f.add(ctl, 'ask').name('Ask');
  f.add(ctl, 'clear').name('New conversation');
  const out = box(f);
  out.classList.add('fs-answer');
  out.innerHTML = '<span class="fs-muted">Try: "Which job is waiting the most?" or "What does SJF do here?"</span>';
  let history: Msg[] = [];
  // Enter in the text box asks.
  q.domElement.querySelector('input')?.addEventListener('keydown', e => {
    if ((e as KeyboardEvent).key === 'Enter') void ask();
  });

  function clear() {
    history = [];
    out.innerHTML = '';
  }

  function runTool(name: string, args: Record<string, unknown>): unknown {
    switch (name) {
      case 'get_state':
        return { ...kit.stats(), ...(a.context ? { game: a.context() } : {}) };
      case 'set_policy': {
        const p = String(args.policy) as PolicyName;
        if (!(p in POLICIES)) return { error: 'unknown policy' };
        kit.governor = false;
        kit.policy = p;
        kit.resetStats();
        return { ok: true, policy: POLICIES[p] };
      }
      case 'set_budget': {
        const ms = Math.min(20, Math.max(1, Number(args.ms) || 10));
        kit.budgetMs = ms;
        return { ok: true, budgetMs: ms };
      }
      case 'set_heavy': {
        const h = kit.job(String(args.job));
        if (!h) return { error: 'no such job', jobs: kit.jobs().map(j => j.name) };
        h.heavy = Math.min(12, Math.max(1, Math.round(Number(args.times) || 1)));
        return { ok: true, job: h.name, times: h.heavy };
      }
      case 'set_mode':
        kit.mode = args.mode === 'baseline' ? 'baseline' : 'scheduled';
        return { ok: true, mode: kit.mode };
      default:
        return { error: 'unknown function' };
    }
  }

  async function ask() {
    const text = ctl.question.trim();
    if (!text) return;
    ctl.question = '';
    q.updateDisplay();
    askBtn.disable();
    out.insertAdjacentHTML('beforeend', `<div class="fs-q">${esc(text)}</div>`);
    const wait = document.createElement('div');
    wait.className = 'fs-muted';
    wait.textContent = 'Thinking...';
    out.appendChild(wait);
    const before = history.length;
    history.push({ role: 'user', text });
    try {
      for (let round = 0; round < 5; round++) {
        const res = await fetch(a.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ messages: history.slice(-40) }),
        });
        const data = (await res.json().catch(() => ({}))) as { turn?: { text?: string; textSignature?: string; calls?: { id: string; name: string; args: Record<string, unknown> }[] }; model?: string; error?: string };
        if (!res.ok || !data.turn) throw new Error(data.error ?? `The helper is not available (${res.status}).`);
        const turn = data.turn;
        history.push({ role: 'assistant', ...(turn.text ? { text: turn.text } : {}), ...(turn.textSignature ? { textSignature: turn.textSignature } : {}), ...(turn.calls?.length ? { calls: turn.calls } : {}), ...(data.model ? { model: data.model } : {}) });
        if (turn.calls?.length) {
          for (const c of turn.calls) history.push({ role: 'tool', id: c.id, name: c.name, result: runTool(c.name, c.args ?? {}) });
          continue;
        }
        const ans = document.createElement('div');
        ans.textContent = turn.text ?? '(no answer)';
        out.appendChild(ans);
        break;
      }
    } catch (err) {
      const e = document.createElement('div');
      e.className = 'fs-muted';
      e.textContent = err instanceof Error ? err.message : String(err);
      out.appendChild(e);
      history.length = before;
    } finally {
      wait.remove();
      askBtn.enable();
      out.scrollTop = out.scrollHeight;
    }
  }
}
