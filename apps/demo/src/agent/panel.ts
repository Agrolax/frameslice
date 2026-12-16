/**
 * "Ask the helper": a small chat card inside the dashboard. It talks to
 * /api/agent, which holds the AI key; this page never sees the key.
 */
import type { DashboardHandle } from '@frameslice/dashboard';
import type { ProviderName } from '../../../../api/_agent/types';
import { AgentSession, type ProviderStatus } from './session';
import { makeTools, type AgentHost } from './tools';

const QUICK = [
  'What is happening right now?',
  'Which policy works best right now?',
  'Show me a bottleneck and explain it.',
  'Which jobs are real and which are made up?',
];

const NAMES: Record<ProviderName, string> = { gemini: 'Gemini', grok: 'Grok' };

const CSS = `
.fs-dash .fs-agent { display: grid; gap: 10px; }
.fs-dash .fs-agent-head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; justify-content: space-between; }
.fs-dash .fs-agent-head select { font: inherit; font-size: 13px; padding: 3px 6px; border-radius: 8px; border: 1px solid var(--fs-line); background: #fffaf1; }
.fs-dash .fs-agent-off { font-size: 14px; line-height: 1.5; color: var(--fs-ink-2); background: #fff4dc; border: 1px solid #f1d9a6; border-radius: 10px; padding: 10px 12px; }
.fs-dash .fs-agent-off code { font-size: 13px; background: #fffaf1; padding: 1px 4px; border-radius: 4px; }
.fs-dash .fs-agent-quick { display: flex; flex-wrap: wrap; gap: 6px; }
.fs-dash .fs-agent-quick button { font: inherit; font-size: 13px; padding: 5px 10px; border-radius: 999px; border: 1px solid var(--fs-line); background: #fffaf1; color: var(--fs-ink-2); cursor: pointer; }
.fs-dash .fs-agent-quick button:hover { border-color: var(--fs-accent); color: var(--fs-ink); }
.fs-dash .fs-agent-quick button:disabled { opacity: 0.45; cursor: default; }
.fs-dash .fs-agent-log { display: grid; gap: 8px; max-height: 420px; overflow-y: auto; padding-right: 4px; }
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
  const pick = el('select');
  pick.setAttribute('aria-label', 'AI service');
  pick.hidden = true;
  const aside = el('span', 'fs-h-aside', 'Checking which AI service is set up…');
  const headRight = el('div');
  headRight.style.display = 'flex';
  headRight.style.gap = '8px';
  headRight.style.alignItems = 'center';
  headRight.append(aside, pick);
  head.append(headRight);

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
  card.append(head, off, quick, log, form, foot);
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
    pick.disabled = b;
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
    } catch (err) {
      for (const line of running.values()) line.dataset.state = 'done';
      log.append(el('div', 'fs-agent-err', err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
      scroll();
    }
  }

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
  pick.addEventListener('change', () => {
    session.setProvider(pick.value as ProviderName);
    log.replaceChildren();
    showModel();
  });

  let statuses: Record<ProviderName, ProviderStatus> | null = null;
  const showModel = () => {
    const s = statuses?.[session.provider];
    aside.textContent = s ? `${NAMES[session.provider]} · ${session.model ?? s.model}` : '';
  };
  session.onModel = () => showModel();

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
      return;
    }
    ready = true;
    session.setProvider(usable[0]!);
    if (usable.length > 1) {
      pick.hidden = false;
      for (const p of usable) {
        const o = el('option', undefined, NAMES[p]);
        o.value = p;
        pick.append(o);
      }
      pick.value = session.provider;
    }
    showModel();
    setBusy(false);
  });

  return {
    destroy() {
      card.remove();
    },
  };
}
