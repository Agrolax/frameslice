/**
 * "Ask the helper": a small chat card inside the dashboard. It talks to
 * /api/agent, which holds the AI key; this page never sees the key.
 */
import type { DashboardHandle } from '@frameslice/dashboard';
import type { ProviderName } from '../../../../api/_agent/types';
import { AgentSession, type ProviderStatus } from './session';
import { makeTools, type AgentHost } from './tools';

/** Same name as the Bench tab's (dash/views/BenchView.tsx): it hands a question to the helper. */
const ASK_EVENT = 'frameslice:ask';

const QUICK = [
  'What is happening right now?',
  'Which policy works best right now?',
  'Show me a bottleneck and explain it.',
  'Which jobs are real and which are made up?',
];

const NAMES: Record<ProviderName, string> = { gemini: 'Gemini', grok: 'Grok' };

/** Short words under each model's name, for the models the page knows. */
const HINTS: Record<string, string> = {
  'gemini-3.5-flash-lite': 'fastest',
  'gemini-3.8-flash': 'newest',
  'gemini-3.6-flash': 'backup',
};

/** "gemini-3.5-flash-lite" -> "3.5 Flash-Lite", "grok-4.7" -> "Grok 4.7". */
export function modelName(id: string): string {
  const words = id.replace(/^gemini-/, '').split('-');
  const cap = (w: string) => (/^\d/.test(w) ? w : w[0]!.toUpperCase() + w.slice(1));
  const out: string[] = [];
  for (const w of words) {
    if (w === 'lite' && out.length) out[out.length - 1] += '-Lite';
    else out.push(cap(w));
  }
  return out.join(' ');
}

/** One line under an answer: which model wrote it, and whether a backup stepped in. */
export function answeredLine(picked: string, by: readonly string[]): string {
  const last = by.at(-1);
  if (!last) return '';
  if (by.every(m => m === picked)) return `Answered by ${modelName(last)}`;
  if (!by.includes(picked)) return `Answered by ${modelName(last)}: ${modelName(picked)} was busy, so a backup stepped in`;
  return `Answered by ${by.map(modelName).join(', then ')}: ${modelName(picked)} was busy for part of it`;
}

const CSS = `
.fs-dash .fs-agent { display: grid; gap: 10px; }
.fs-dash .fs-agent-head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; justify-content: space-between; }
.fs-dash .fs-agent-models { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px; border-radius: 14px; background: #fff4dc; border: 1px solid #f1dfb8; }
.fs-dash .fs-agent-models[hidden] { display: none; }
.fs-dash .fs-agent-models button { flex: 1 1 0; min-width: 96px; display: grid; gap: 1px; justify-items: center; font: inherit; padding: 6px 10px; border-radius: 10px; border: 1px solid transparent; background: transparent; color: var(--fs-ink-2); cursor: pointer; transition: background .15s, border-color .15s, box-shadow .15s; }
.fs-dash .fs-agent-models button b { font-size: 13.5px; font-weight: 600; }
.fs-dash .fs-agent-models button small { font-size: 11.5px; color: var(--fs-ink-3); }
.fs-dash .fs-agent-models button:hover:not(:disabled) { background: #fffaf1; }
.fs-dash .fs-agent-models button[aria-checked="true"] { background: #fff; border-color: var(--fs-accent); color: var(--fs-ink); box-shadow: 0 1px 2px rgba(150, 90, 20, .08); }
.fs-dash .fs-agent-models button[aria-checked="true"] small { color: var(--fs-accent); }
.fs-dash .fs-agent-models button:disabled { opacity: .55; cursor: default; }
.fs-dash .fs-agent-models button:focus-visible { outline: 2px solid var(--fs-accent); outline-offset: 1px; }
.fs-dash .fs-agent-by { font-size: 12px; color: var(--fs-ink-3); padding-left: 4px; margin-top: -4px; }
.fs-dash .fs-agent-by[data-backup] { color: #a8620b; }
.fs-dash .fs-agent-switch { justify-self: center; font-size: 12px; color: var(--fs-ink-3); background: #fffaf1; border: 1px solid var(--fs-line); border-radius: 999px; padding: 2px 10px; }
.fs-dash .fs-agent-off { font-size: 14px; line-height: 1.5; color: var(--fs-ink-2); background: #fff4dc; border: 1px solid #f1d9a6; border-radius: 10px; padding: 10px 12px; }
.fs-dash .fs-agent-off code { font-size: 13px; background: #fffaf1; padding: 1px 4px; border-radius: 4px; }
.fs-dash .fs-agent-quick { display: flex; flex-wrap: wrap; gap: 6px; }
.fs-dash .fs-agent-quick button { font: inherit; font-size: 13px; padding: 5px 10px; border-radius: 999px; border: 1px solid var(--fs-line); background: #fffaf1; color: var(--fs-ink-2); cursor: pointer; }
.fs-dash .fs-agent-quick button:hover { border-color: var(--fs-accent); color: var(--fs-ink); }
.fs-dash .fs-agent-quick button:disabled { opacity: 0.45; cursor: default; }
.fs-dash .fs-agent-log { display: grid; gap: 8px; max-height: 420px; overflow-y: auto; scrollbar-gutter: stable; padding-right: 4px; }
.fs-dash .fs-agent-log:empty { display: none; }
.fs-dash .fs-agent-you { justify-self: end; max-width: 85%; background: #ffefcc; border-radius: 12px 12px 2px 12px; padding: 7px 11px; font-size: 14px; line-height: 1.45; }
.fs-dash .fs-agent-say { max-width: 95%; background: #fff; border: 1px solid var(--fs-line); border-radius: 12px 12px 12px 2px; padding: 8px 12px; font-size: 14px; line-height: 1.5; }
.fs-dash .fs-agent-say p { margin: 0 0 6px; }
.fs-dash .fs-agent-say p:last-child, .fs-dash .fs-agent-say ul:last-child { margin-bottom: 0; }
.fs-dash .fs-agent-say ul { margin: 0 0 6px; padding-left: 18px; }
.fs-dash .fs-agent-did { font-size: 12.5px; color: var(--fs-ink-3); padding-left: 4px; }
.fs-dash .fs-agent-did[data-state="running"]::after { content: " …"; }
.fs-dash .fs-agent-err { font-size: 13.5px; color: var(--fs-bad); padding-left: 4px; }
.fs-dash .fs-agent-form { display: flex; gap: 8px; align-items: flex-end; }
.fs-dash .fs-agent-form textarea { flex: 1; min-width: 0; font: inherit; font-size: 14px; line-height: 1.4; resize: vertical; min-height: 40px; max-height: 160px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--fs-line); background: #fff; color: var(--fs-ink); }
.fs-dash .fs-agent-form textarea:focus-visible { outline: 2px solid var(--fs-accent); outline-offset: 1px; }
.fs-dash .fs-agent-foot { font-size: 12.5px; color: var(--fs-ink-3); }
`;

/** One line for each function the helper ran, so the person sees what it did to the page. */
export function describeTool(name: string, args: Record<string, unknown>, result: unknown, labels: Readonly<Record<string, string>>): string {
  const r = (result ?? {}) as Record<string, unknown>;
  const failed = typeof r.error === 'string' ? ` (did not work: ${r.error})` : '';
  const job = (x: unknown) => labels[String(x)] ?? String(x);
  switch (name) {
    case 'get_state':
      return 'Read the live state' + failed;
    case 'list_jobs':
      return 'Read the job list' + failed;
    case 'inspect_frame':
      return (r.frame !== undefined ? `Inspected frame ${String(r.frame)}` : 'Inspected the newest frame') + failed;
    case 'recent_frames':
      return `Read the last ${String(args.count ?? 20)} frames` + failed;
    case 'set_paused':
      return (args.paused === true || args.paused === 'true' ? 'Paused the scene' : 'Resumed the scene') + failed;
    case 'step_frames':
      return `Stepped ${String(r.stepped ?? args.count ?? 1)} frame${r.stepped === 1 ? '' : 's'}` + failed;
    case 'set_policy':
      return `Switched the policy to ${String(args.policy)}` + failed;
    case 'set_budget':
      return `Set the frame budget to ${String(r.frameBudgetMs ?? args.ms)} ms` + failed;
    case 'set_pressure':
      return `Set GPU pressure to ×${String(r.gpuPressure ?? args.x)}` + failed;
    case 'make_job_heavy':
      return `Made ${job(args.job)} ×${String(r.times ?? args.times)} heavy` + failed;
    case 'reset_heavy':
      return 'Put every job back to normal' + failed;
    case 'set_time_of_day':
      return `Switched the scene to ${String(args.time)}` + failed;
    case 'compare_policies': {
      const n = Array.isArray(r.results) ? r.results.length : null;
      return (n === null ? 'Comparing policies' : `Compared ${n} policies live, then put ${String(r.restoredPolicy ?? 'the old one')} back`) + failed;
    }
    default:
      return `Ran ${name}` + failed;
  }
}

/** Plain text with **bold** and "- " bullets, built as DOM nodes (never as HTML). */
export function renderText(doc: Document, text: string): HTMLElement {
  const box = doc.createElement('div');
  const inline = (parent: HTMLElement, s: string) => {
    s.split(/(\*\*[^*]+\*\*)/g).forEach(part => {
      if (/^\*\*[^*]+\*\*$/.test(part)) {
        const b = doc.createElement('b');
        b.textContent = part.slice(2, -2);
        parent.append(b);
      } else if (part) parent.append(doc.createTextNode(part));
    });
  };
  let list: HTMLUListElement | null = null;
  let para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const p = doc.createElement('p');
    inline(p, para.join(' '));
    box.append(p);
    para = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const bullet = /^([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      if (!list) box.append((list = doc.createElement('ul')));
      const li = doc.createElement('li');
      inline(li, bullet[2]!);
      list.append(li);
    } else if (!line) {
      flush();
      list = null;
    } else {
      list = null;
      para.push(line.replace(/^#+\s*/, ''));
    }
  }
  flush();
  return box;
}

export interface AgentPanel {
  destroy(): void;
}

export function mountAgent(dash: DashboardHandle, host: Omit<AgentHost, 'control'>, fetchImpl?: typeof fetch): AgentPanel {
  const slot = dash.slot;
  const doc = slot.ownerDocument;
  if (!doc.getElementById('fs-agent-css')) {
    const style = doc.createElement('style');
    style.id = 'fs-agent-css';
    style.textContent = CSS;
    doc.head.append(style);
  }
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  const fullHost: AgentHost = { ...host, control: dash.control };
  const session = new AgentSession(makeTools(fullHost), '/api/agent', fetchImpl);

  const card = el('section', 'fs-card fs-agent');
  const head = el('div', 'fs-agent-head');
  head.append(el('h3', 'fs-h', 'Ask the helper'));
  const aside = el('span', 'fs-h-aside', 'Checking which AI service is set up…');
  head.append(aside);
  const models = el('div', 'fs-agent-models');
  models.setAttribute('role', 'radiogroup');
  models.setAttribute('aria-label', 'Model that answers');
  models.hidden = true;

  const off = el('div', 'fs-agent-off');
  off.hidden = true;
  const quick = el('div', 'fs-agent-quick');
  const log = el('div', 'fs-agent-log');
  log.setAttribute('aria-live', 'polite');
  const form = el('form', 'fs-agent-form');
  const input = el('textarea');
  input.rows = 2;
  input.maxLength = 2000;
  input.placeholder = 'Ask about the scheduler, or ask it to try something';
  input.setAttribute('aria-label', 'Question for the helper');
  const askBtn = el('button', 'fs-btn', 'Ask');
  askBtn.type = 'submit';
  const newBtn = el('button', 'fs-btn', 'New chat');
  newBtn.type = 'button';
  form.append(input, askBtn, newBtn);
  const foot = el(
    'div',
    'fs-agent-foot',
    'It can pause, step, switch policy and make jobs heavy on this page, and it tells you each thing it did. It sees numbers from the scheduler, not the picture.',
  );
  card.append(head, models, off, quick, log, form, foot);
  slot.append(card);

  let busy = false;
  let ready = false;
  const setBusy = (b: boolean) => {
    busy = b;
    askBtn.disabled = b || !ready;
    askBtn.textContent = b ? 'Thinking…' : 'Ask';
    input.disabled = !ready;
    newBtn.disabled = b;
    for (const q of quick.querySelectorAll('button')) q.disabled = b || !ready;
    for (const m of models.querySelectorAll('button')) m.disabled = b;
  };
  for (const q of QUICK) {
    const b = el('button', undefined, q);
    b.type = 'button';
    b.addEventListener('click', () => void ask(q));
    quick.append(b);
  }
  const scroll = () => (log.scrollTop = log.scrollHeight);

  async function ask(q: string): Promise<void> {
    q = q.trim();
    if (!q || busy || !ready) return;
    setBusy(true);
    input.value = '';
    log.append(el('div', 'fs-agent-you', q));
    scroll();
    const running = new Map<string, HTMLElement>();
    try {
      const answer = await session.ask(q, {
        onToolStart: (name, args) => {
          const line = el('div', 'fs-agent-did', describeTool(name, args, undefined, host.labels).replace(/^Comparing policies$/, `Comparing policies live (${Array.isArray(args.policies) ? args.policies.length : 5} of them)`));
          line.dataset.state = 'running';
          running.set(name, line);
          log.append(line);
          scroll();
        },
        onTool: (name, args, result) => {
          const line = running.get(name) ?? log.appendChild(el('div', 'fs-agent-did'));
          running.delete(name);
          line.dataset.state = 'done';
          line.textContent = describeTool(name, args, result, host.labels);
          scroll();
        },
        onThought: text => {
          const say = el('div', 'fs-agent-say');
          say.append(renderText(doc, text));
          log.append(say);
          scroll();
        },
      });
      const say = el('div', 'fs-agent-say');
      say.append(renderText(doc, answer));
      log.append(say);
      const pickedNow = session.picked ?? statuses?.[session.provider]?.model ?? '';
      const by = el('div', 'fs-agent-by', answeredLine(pickedNow, session.answeredBy));
      if (session.answeredBy.some(m => m !== pickedNow)) by.dataset.backup = '';
      if (by.textContent) log.append(by);
    } catch (err) {
      for (const line of running.values()) line.dataset.state = 'done';
      log.append(el('div', 'fs-agent-err', err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
      scroll();
    }
  }

  // The Bench tab sends its results here ("Ask the helper about this").
  let waiting: string | null = null;
  const fromPage = (e: Event) => {
    const q = (e as CustomEvent<string>).detail;
    if (typeof q !== 'string' || !q.trim()) return;
    if (ready && !busy) void ask(q);
    else if (!ready && statuses === null) waiting = q;
    else input.value = q;
  };
  doc.defaultView?.addEventListener(ASK_EVENT, fromPage);

  form.addEventListener('submit', e => {
    e.preventDefault();
    void ask(input.value);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void ask(input.value);
    }
  });
  newBtn.addEventListener('click', () => {
    session.reset();
    log.replaceChildren();
  });
  let statuses: Record<ProviderName, ProviderStatus> | null = null;
  const showModel = () => {
    aside.textContent = statuses ? NAMES[session.provider] : '';
    const current = session.picked ?? statuses?.[session.provider]?.model;
    for (const b of models.querySelectorAll<HTMLButtonElement>('button')) {
      const on = b.dataset.provider === session.provider && b.dataset.model === current;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };

  const choose = (provider: ProviderName, model: string) => {
    const s = statuses?.[provider];
    if (!s || busy) return;
    const before = session.picked ?? statuses?.[session.provider]?.model;
    if (provider !== session.provider) {
      session.setProvider(provider); // another company: a fresh chat
      log.replaceChildren();
    } else if (model === before) return;
    session.pick(model === s.model ? null : model);
    if (log.childElementCount) log.append(el('div', 'fs-agent-switch', `Now asking ${modelName(model)}`));
    showModel();
    scroll();
  };

  /** One button per model the server allows, for every service that has a key. */
  const buildPicker = (usable: ProviderName[]) => {
    const both = usable.length > 1;
    for (const p of usable) {
      const s = statuses![p];
      for (const m of s.choices ?? [s.model]) {
        const b = el('button');
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.dataset.provider = p;
        b.dataset.model = m;
        b.title = m;
        const name = (both && p === 'gemini' ? 'Gemini ' : '') + modelName(m);
        b.append(el('b', undefined, name), el('small', undefined, HINTS[m] ?? (m === s.model ? 'main' : 'backup')));
        b.addEventListener('click', () => choose(p, m));
        models.append(b);
      }
    }
    // Arrow keys move between the choices, like any radio group.
    models.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      const all = [...models.querySelectorAll<HTMLButtonElement>('button')];
      const i = all.indexOf(doc.activeElement as HTMLButtonElement);
      if (i < 0) return;
      e.preventDefault();
      const next = all[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? all.length - 1 : 1)) % all.length]!;
      next.focus();
      next.click();
    });
    models.hidden = models.childElementCount < 2;
  };

  setBusy(false);
  void session.status().then(st => {
    statuses = st;
    if (!st) {
      aside.textContent = '';
      off.hidden = false;
      off.textContent = 'The helper could not reach its server route (/api/agent). It works on the deployed site, not on a plain local build.';
      return;
    }
    const usable = (Object.keys(st) as ProviderName[]).filter(p => st[p].ready);
    if (usable.length === 0) {
      aside.textContent = '';
      off.hidden = false;
      off.replaceChildren(
        doc.createTextNode('The helper is off: no AI key is set on the server. Add '),
        Object.assign(el('code'), { textContent: 'GEMINI_API_KEY' }),
        doc.createTextNode(' (or '),
        Object.assign(el('code'), { textContent: 'XAI_API_KEY' }),
        doc.createTextNode(' for Grok) to the Vercel project\'s environment variables, then redeploy.'),
      );
      if (waiting) input.value = waiting;
      waiting = null;
      return;
    }
    ready = true;
    session.setProvider(usable[0]!);
    buildPicker(usable);
    showModel();
    setBusy(false);
    if (waiting) void ask(waiting);
    waiting = null;
  });

  return {
    destroy() {
      doc.defaultView?.removeEventListener(ASK_EVENT, fromPage);
      card.remove();
    },
  };
}
