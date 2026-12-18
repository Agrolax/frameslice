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
.fs-chat-host { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.fs-chat { display: flex; flex-direction: column; flex: 1; min-height: 0; color: #e6e6e6; font-size: 14px; line-height: 1.55; }
.fs-chat-head { display: flex; align-items: center; gap: 8px; height: 40px; flex-shrink: 0; padding: 0 8px 0 16px; border-bottom: 1px solid #3f3f3f; }
.fs-chat-head h3 { margin: 0; font-size: 13px; font-weight: 600; }
.fs-chat-head span { font-size: 12px; color: #a6a6a6; }
.fs-chat-icon { margin-left: auto; display: inline-grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 6px; background: transparent; color: #a6a6a6; cursor: pointer; }
.fs-chat-icon:hover:not(:disabled) { background: #3a3a3a; color: #e6e6e6; }
.fs-chat-icon:disabled { opacity: .4; cursor: default; }
.fs-chat-icon svg, .fs-chat-send svg { width: 16px; height: 16px; }
.fs-chat button:focus-visible, .fs-chat select:focus-visible { outline: 2px solid #e8833a; outline-offset: 1px; }
.fs-chat-thread { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 16px; display: flex; flex-direction: column; gap: 16px; }
.fs-chat-empty { margin: auto 0; display: grid; gap: 8px; }
.fs-chat-empty h4 { margin: 0; font-size: 17px; font-weight: 600; }
.fs-chat-empty p { margin: 0 0 8px; font-size: 13px; color: #a6a6a6; }
.fs-chat-starters { display: grid; gap: 8px; }
.fs-chat-starters button { text-align: left; font: inherit; font-size: 13px; padding: 8px 12px; border: 1px solid #3f3f3f; border-radius: 8px; background: transparent; color: #c4c4c4; cursor: pointer; }
.fs-chat-starters button:hover:not(:disabled) { background: #333; color: #e6e6e6; }
.fs-chat-starters button:disabled { opacity: .45; cursor: default; }
.fs-chat-off { font-size: 13px; color: #c4c4c4; border: 1px solid #3f3f3f; border-radius: 8px; padding: 12px; }
.fs-chat-off code { font-size: 12px; background: #1d1d1d; padding: 1px 4px; border-radius: 4px; }
.fs-msg-you { align-self: flex-end; max-width: 85%; background: #3a3a3a; border-radius: 16px; padding: 8px 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.fs-msg-ai { overflow-wrap: anywhere; }
.fs-msg-ai p { margin: 0 0 8px; }
.fs-msg-ai ul { margin: 0 0 8px; padding-left: 20px; }
.fs-msg-ai p:last-child, .fs-msg-ai ul:last-child { margin-bottom: 0; }
.fs-msg-ai b { font-weight: 600; }
.fs-msg-did { margin-top: -8px; font-size: 12px; color: #a6a6a6; border-left: 2px solid #3f3f3f; padding-left: 8px; }
.fs-msg-did[data-state="running"] { color: #c4c4c4; border-left-color: #e8833a; }
.fs-msg-did[data-state="running"]::after { content: " …"; }
.fs-msg-wait { font-size: 13px; color: #a6a6a6; }
.fs-msg-by { margin-top: -10px; font-size: 12px; color: #8c8c8c; }
.fs-msg-by[data-backup] { color: #e8833a; }
.fs-msg-err { font-size: 13px; color: #e8833a; }
.fs-msg-switch { align-self: center; font-size: 12px; color: #a6a6a6; }
.fs-chat-composer { margin: 0 12px; flex-shrink: 0; border: 1px solid #3f3f3f; border-radius: 12px; background: #1d1d1d; transition: border-color .15s; }
.fs-chat-composer:focus-within { border-color: #6a6a6a; }
.fs-chat-composer textarea { display: block; width: 100%; box-sizing: border-box; font: inherit; font-size: 14px; line-height: 1.45; resize: none; min-height: 44px; max-height: 160px; padding: 12px 14px 4px; border: 0; background: transparent; color: #e6e6e6; outline: none; }
.fs-chat-composer textarea::placeholder { color: #8c8c8c; }
.fs-chat-bar { display: flex; align-items: center; gap: 8px; padding: 4px 8px 8px; }
.fs-chat-model { font: inherit; font-size: 12px; color: #a6a6a6; background: transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 24 24' fill='none' stroke='%23a6a6a6' stroke-width='2.5'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 8px center; border: 0; border-radius: 6px; padding: 4px 24px 4px 8px; appearance: none; -webkit-appearance: none; cursor: pointer; max-width: 70%; }
.fs-chat-model:hover:not(:disabled) { background-color: #2b2b2b; color: #e6e6e6; }
.fs-chat-model option { background: #2b2b2b; color: #e6e6e6; }
.fs-chat-model[hidden] { display: none; }
.fs-chat-send { margin-left: auto; display: inline-grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 8px; background: #e8833a; color: #1d1d1d; cursor: pointer; }
.fs-chat-send:disabled { background: #3a3a3a; color: #8c8c8c; cursor: default; }
.fs-chat-foot { flex-shrink: 0; padding: 8px 16px 12px; font-size: 11.5px; color: #8c8c8c; text-align: center; }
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

const SVG_NS = 'http://www.w3.org/2000/svg';
/** A small line icon (lucide shapes), built as DOM. */
function icon(doc: Document, paths: string[]): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
const ICON_SEND = ['m5 12 7-7 7 7', 'M12 19V5'];
const ICON_NEW = ['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7', 'M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4Z'];

/**
 * "Ask": a chat laid out like Claude's. A thread of turns, a composer at the
 * bottom with the model picker inside it, and starter questions while the
 * chat is empty. It lives in a node the dashboard store owns, so the chat
 * survives moving between the Ask workspace and the phone's Ask tab.
 */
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

  const root = el('section', 'fs-chat');
  root.setAttribute('aria-label', 'Ask the helper');

  const head = el('div', 'fs-chat-head');
  const service = el('span', undefined, '');
  const newBtn = el('button', 'fs-chat-icon');
  newBtn.type = 'button';
  newBtn.title = 'New chat';
  newBtn.setAttribute('aria-label', 'New chat');
  newBtn.append(icon(doc, ICON_NEW));
  head.append(el('h3', undefined, 'Ask the helper'), service, newBtn);

  const thread = el('div', 'fs-chat-thread');
  thread.setAttribute('aria-live', 'polite');
  const empty = el('div', 'fs-chat-empty');
  const off = el('div', 'fs-chat-off');
  off.hidden = true;
  const starters = el('div', 'fs-chat-starters');
  empty.append(
    el('h4', undefined, 'What should we look at?'),
    el('p', undefined, 'It reads the scheduler and can pause, step, switch policy and make jobs heavy. It tells you each thing it did.'),
    off,
    starters,
  );
  thread.append(empty);

  const form = el('form', 'fs-chat-composer');
  const input = el('textarea');
  input.rows = 1;
  input.maxLength = 2000;
  input.placeholder = 'Ask about the scheduler, or ask it to try something';
  input.setAttribute('aria-label', 'Question for the helper');
  const bar = el('div', 'fs-chat-bar');
  const model = el('select', 'fs-chat-model');
  model.setAttribute('aria-label', 'Model that answers');
  model.hidden = true;
  const send = el('button', 'fs-chat-send');
  send.type = 'submit';
  send.setAttribute('aria-label', 'Send');
  send.title = 'Send';
  send.append(icon(doc, ICON_SEND));
  bar.append(model, send);
  form.append(input, bar);
  const foot = el('div', 'fs-chat-foot', 'It sees numbers from the scheduler, not the picture.');
  root.append(head, thread, form, foot);
  slot.append(root);

  let busy = false;
  let ready = false;
  const sync = () => {
    send.disabled = busy || !ready || !input.value.trim();
    input.disabled = !ready;
    newBtn.disabled = busy || thread.childElementCount <= 1;
    model.disabled = busy;
    for (const q of starters.querySelectorAll('button')) q.disabled = busy || !ready;
  };
  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(160, input.scrollHeight)}px`;
  };
  for (const q of QUICK) {
    const b = el('button', undefined, q);
    b.type = 'button';
    b.addEventListener('click', () => void ask(q));
    starters.append(b);
  }
  const scroll = () => (thread.scrollTop = thread.scrollHeight);
  const add = (node: HTMLElement) => {
    empty.hidden = true;
    thread.append(node);
    scroll();
    return node;
  };
  const clear = () => {
    thread.replaceChildren(empty);
    empty.hidden = false;
  };

  async function ask(q: string): Promise<void> {
    q = q.trim();
    if (!q || busy || !ready) return;
    busy = true;
    input.value = '';
    grow();
    sync();
    add(el('div', 'fs-msg-you', q));
    const wait = add(el('div', 'fs-msg-wait', 'Thinking…'));
    const running = new Map<string, HTMLElement>();
    const before = (node: HTMLElement) => {
      thread.insertBefore(node, wait);
      scroll();
      return node;
    };
    try {
      const answer = await session.ask(q, {
        onToolStart: (name, args) => {
          const line = el('div', 'fs-msg-did', describeTool(name, args, undefined, host.labels).replace(/^Comparing policies$/, `Comparing policies live (${Array.isArray(args.policies) ? args.policies.length : 5} of them)`));
          line.dataset.state = 'running';
          running.set(name, line);
          before(line);
        },
        onTool: (name, args, result) => {
          const line = running.get(name) ?? before(el('div', 'fs-msg-did'));
          running.delete(name);
          line.dataset.state = 'done';
          line.textContent = describeTool(name, args, result, host.labels);
          scroll();
        },
        onThought: text => {
          const say = el('div', 'fs-msg-ai');
          say.append(renderText(doc, text));
          before(say);
        },
      });
      wait.remove();
      const say = el('div', 'fs-msg-ai');
      say.append(renderText(doc, answer));
      add(say);
      const pickedNow = session.picked ?? statuses?.[session.provider]?.model ?? '';
      const by = el('div', 'fs-msg-by', answeredLine(pickedNow, session.answeredBy));
      if (session.answeredBy.some(m => m !== pickedNow)) by.dataset.backup = '';
      if (by.textContent) add(by);
    } catch (err) {
      wait.remove();
      for (const line of running.values()) line.dataset.state = 'done';
      add(el('div', 'fs-msg-err', err instanceof Error ? err.message : String(err)));
    } finally {
      busy = false;
      sync();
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
    else {
      input.value = q;
      grow();
      sync();
    }
  };
  doc.defaultView?.addEventListener(ASK_EVENT, fromPage);

  form.addEventListener('submit', e => {
    e.preventDefault();
    void ask(input.value);
  });
  input.addEventListener('input', () => {
    grow();
    sync();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void ask(input.value);
    }
  });
  newBtn.addEventListener('click', () => {
    session.reset();
    clear();
    sync();
    input.focus();
  });

  let statuses: Record<ProviderName, ProviderStatus> | null = null;
  const current = () => `${session.provider}|${session.picked ?? statuses?.[session.provider]?.model ?? ''}`;
  const showModel = () => {
    service.textContent = statuses ? NAMES[session.provider] : '';
    model.value = current();
  };
  model.addEventListener('change', () => {
    const [p, m] = model.value.split('|') as [ProviderName, string];
    const s = statuses?.[p];
    if (!s || busy) return showModel();
    if (p !== session.provider) {
      session.setProvider(p); // another company: a fresh chat
      clear();
    }
    session.pick(m === s.model ? null : m);
    // Mid-chat, say who answers from here on.
    if (empty.hidden) add(el('div', 'fs-msg-switch', `Now asking ${modelName(m)}`));
    showModel();
    sync();
  });

  /** One choice per model the server allows, for every service that has a key. */
  const buildPicker = (usable: ProviderName[]) => {
    const both = usable.length > 1;
    for (const p of usable) {
      const s = statuses![p];
      const group = both ? Object.assign(el('optgroup'), { label: NAMES[p] }) : null;
      for (const m of s.choices ?? [s.model]) {
        const o = el('option');
        o.value = `${p}|${m}`;
        const hint = HINTS[m] ?? (m === s.model ? 'main' : 'backup');
        o.textContent = `${both && p === 'gemini' ? 'Gemini ' : ''}${modelName(m)} (${hint})`;
        (group ?? model).append(o);
      }
      if (group) model.append(group);
    }
    model.hidden = model.querySelectorAll('option').length < 2;
  };

  sync();
  void session.status().then(st => {
    statuses = st;
    if (!st) {
      off.hidden = false;
      starters.hidden = true;
      off.textContent = 'The helper could not reach its server route (/api/agent). It works on the deployed site, not on a plain local build.';
      return;
    }
    const usable = (Object.keys(st) as ProviderName[]).filter(p => st[p].ready);
    if (usable.length === 0) {
      off.hidden = false;
      starters.hidden = true;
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
    sync();
    if (waiting) void ask(waiting);
    waiting = null;
  });

  return {
    destroy() {
      doc.defaultView?.removeEventListener(ASK_EVENT, fromPage);
      root.remove();
    },
  };
}
