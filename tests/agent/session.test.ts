import { describe, expect, it } from 'vitest';
import { PriorityAging, type Policy } from '@frameslice/core';
import { defaultPolicies, type DashboardControl } from '@frameslice/dashboard';
import { buildScene, runFrames } from '../../bench/scene';
import { AgentSession } from '../../apps/demo/src/agent/session';
import { makeTools, type AgentHost } from '../../apps/demo/src/agent/tools';
import { answeredLine, describeTool, modelName, renderText } from '../../apps/demo/src/agent/panel';
import { TOOL_NAMES } from '../../api/_agent/tools';
import type { AgentTurn } from '../../api/_agent/types';

/** A dashboard control backed by a real scheduler, without the DOM. */
function fakeControl(sched: ReturnType<typeof buildScene>['sched']): DashboardControl & { log: string[] } {
  const policies = defaultPolicies();
  let key: string | null = 'Priority + aging';
  let paused = false;
  const loads: Record<string, number> = {};
  const log: string[] = [];
  return {
    log,
    policies: () => Object.keys(policies),
    policy: () => key,
    setPolicy: k => {
      const make = policies[k];
      if (!make) return false;
      sched.policy = make() as Policy;
      sched.resetStats();
      key = k;
      log.push(`policy ${k}`);
      return true;
    },
    paused: () => paused,
    setPaused: p => {
      paused = p;
      log.push(p ? 'pause' : 'resume');
    },
    step: () => {
      if (!paused) return false;
      void sched.tick();
      return true;
    },
    budgetMs: () => sched.frameBudgetMs,
    setBudget: ms => (sched.frameBudgetMs = ms),
    pressure: () => 1,
    setPressure: x => x,
    heavyJobs: () => ({ sea: 'N times' }),
    loads: () => ({ ...loads }),
    setLoad: (job, n) => ((loads[job] = n), true),
    clearLoads: () => {
      for (const k of Object.keys(loads)) delete loads[k];
    },
    selectFrame: () => true,
  };
}

function host(): { h: AgentHost; control: ReturnType<typeof fakeControl>; sched: ReturnType<typeof buildScene>['sched'] } {
  const { sched } = buildScene(new PriorityAging(), 8);
  const control = fakeControl(sched);
  const h: AgentHost = {
    control,
    sched,
    labels: { sea: 'Sea' },
    effects: {},
    kinds: {},
    simulated: true,
    mode: () => 'test',
    // Instead of waiting, run frames.
    sleep: async ms => {
      await runFrames(sched, Math.max(1, Math.round(ms / 16)));
    },
  };
  return { h, control, sched };
}

describe('the helper\'s functions', () => {
  it('has an implementation for every function the server offers', () => {
    const tools = makeTools(host().h);
    expect(Object.keys(tools).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('reads the live state and explains a frame', async () => {
    const { h, sched } = host();
    await runFrames(sched, 60);
    const t = makeTools(h);
    const st = (await t.get_state({})) as Record<string, unknown>;
    expect(st.policy).toBe('Priority + aging');
    expect(Array.isArray(st.whatIsHappening)).toBe(true);
    const f = (await t.inspect_frame({})) as { jobs: { job: string; why: string }[] };
    expect(f.jobs.length).toBe(sched.getJobs().length);
    expect(f.jobs.every(j => j.why.length > 0)).toBe(true);
  });

  it('spells out per job how often it ran, idled or was held back, matching the trace', async () => {
    const { h, sched } = host();
    await runFrames(sched, 120);
    const t = makeTools(h);
    const st = (await t.get_state({})) as {
      jobsLast120Frames: {
        job: string; framesLooked: number; ran: number; nothingToDo: number; skippedDidNotFit: number;
        waitedTurn: number; waitedOnOtherJob: number; busyOnGpu: number; frameSkipped: number;
        ranEveryFrame: boolean; summary: string;
      }[];
    };
    const recent = sched.getTrace().slice(-120);
    expect(st.jobsLast120Frames.length).toBe(sched.getJobs().length);
    for (const j of st.jobsLast120Frames) {
      const parts = j.ran + j.nothingToDo + j.skippedDidNotFit + j.waitedTurn + j.waitedOnOtherJob + j.busyOnGpu + j.frameSkipped;
      expect(parts).toBe(j.framesLooked);
      const name = sched.getJobs().find(x => (h.labels[x.name] ?? x.name) === j.job)!.name;
      const ranInTrace = recent.filter(r => r.decisions?.some(d => d.name === name && d.outcome === 'ran')).length;
      expect(j.ran).toBe(ranInTrace);
      expect(j.ranEveryFrame).toBe(j.ran === j.framesLooked);
      expect(j.summary).toContain(`ran in ${j.ran} of ${j.framesLooked} frames`);
    }
    const frames = (await t.recent_frames({ count: 5 })) as { ran: string[]; nothingToDo: string[]; hadWorkButDidNotRun: { job: string; why: string }[] }[];
    expect(frames.length).toBe(5);
    expect(frames.every(f => Array.isArray(f.nothingToDo) && Array.isArray(f.hadWorkButDidNotRun))).toBe(true);
  });

  it('compares policies live and puts the old policy back', async () => {
    const { h, control } = host();
    const t = makeTools(h);
    const r = (await t.compare_policies({ policies: ['SJF', 'FCFS'], seconds: 2 })) as {
      restoredPolicy: string;
      results: { policy: string; frames: number }[];
    };
    expect(r.results.map(x => x.policy)).toEqual(['SJF', 'FCFS']);
    expect(r.results.every(x => x.frames > 50)).toBe(true);
    expect(control.policy()).toBe('Priority + aging');
    expect(r.restoredPolicy).toBe('Priority + aging');
  });

  it('refuses to step while live, and steps while paused', async () => {
    const { h, sched } = host();
    await runFrames(sched, 5);
    const t = makeTools(h);
    expect(await t.step_frames({ count: 2 })).toHaveProperty('error');
    await t.set_paused({ paused: true });
    const r = (await t.step_frames({ count: 2 })) as { stepped: number };
    expect(r.stepped).toBe(2);
  });
});

describe('the helper\'s loop', () => {
  it('runs the functions the model asks for and returns its answer', async () => {
    const { h, sched } = host();
    await runFrames(sched, 30);
    const turns: AgentTurn[] = [
      { calls: [{ id: 'a', name: 'get_state', args: {} }, { id: 'b', name: 'set_policy', args: { policy: 'SJF' } }] },
      { text: 'Switched to **SJF**.' },
    ];
    const sent: unknown[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ turn: turns.shift() }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = new AgentSession(makeTools(h), '/api/agent', fetchImpl);
    const did: string[] = [];
    const answer = await s.ask('Try SJF', { onTool: (n, a, r) => did.push(describeTool(n, a, r, {})) });
    expect(answer).toBe('Switched to **SJF**.');
    expect(did).toEqual(['Read the live state', 'Switched the policy to SJF']);
    expect(h.control.policy()).toBe('SJF');
    const second = sent[1] as { messages: { role: string }[] };
    expect(second.messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'tool']);
  });

  it('sends the picked model, tags each turn with the model that wrote it, and notes backups', async () => {
    const { h, sched } = host();
    await runFrames(sched, 10);
    const replies = [
      { turn: { calls: [{ id: 'a', name: 'get_state', args: {} }] }, model: 'gemini-3.8-flash' },
      { turn: { text: 'Done.' }, model: 'gemini-3.6-flash' },
    ];
    const sent: { model?: string; messages: { role: string; model?: string }[] }[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(replies.shift()), { status: 200 });
    }) as unknown as typeof fetch;
    const s = new AgentSession(makeTools(h), '/api/agent', fetchImpl);
    s.pick('gemini-3.8-flash');
    await s.ask('What now?');
    expect(sent.map(b => b.model)).toEqual(['gemini-3.8-flash', 'gemini-3.8-flash']);
    expect(sent[1]!.messages.find(m => m.role === 'assistant')!.model).toBe('gemini-3.8-flash');
    expect(s.answeredBy).toEqual(['gemini-3.8-flash', 'gemini-3.6-flash']);
    expect(answeredLine('gemini-3.8-flash', s.answeredBy)).toBe('Answered by 3.8 Flash, then 3.6 Flash: 3.8 Flash was busy for part of it');
    expect(answeredLine('gemini-3.5-flash-lite', ['gemini-3.5-flash-lite'])).toBe('Answered by 3.5 Flash-Lite');
    expect(answeredLine('gemini-3.5-flash-lite', ['gemini-3.8-flash'])).toBe('Answered by 3.8 Flash: 3.5 Flash-Lite was busy, so a backup stepped in');
    expect(modelName('grok-4.7')).toBe('Grok 4.7');
  });

  it('stays on the backup for the rest of a question once the pick was busy, then tries the pick again', async () => {
    const { h, sched } = host();
    await runFrames(sched, 10);
    const replies = [
      { turn: { calls: [{ id: 'a', name: 'get_state', args: {} }] }, model: 'gemini-3.5-flash-lite' },
      { turn: { text: 'Done.' }, model: 'gemini-3.5-flash-lite' },
      { turn: { text: 'Again.' }, model: 'gemini-3.8-flash' },
    ];
    const sent: { model?: string }[] = [];
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(replies.shift()), { status: 200 });
    }) as unknown as typeof fetch;
    const s = new AgentSession(makeTools(h), '/api/agent', fetchImpl);
    s.pick('gemini-3.8-flash');
    await s.ask('What now?');
    await s.ask('And now?');
    expect(sent.map(b => b.model)).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    expect(s.answeredBy).toEqual(['gemini-3.8-flash']);
  });

  it('forgets a failed exchange and shows the server\'s reason', async () => {
    const { h } = host();
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: 'No GEMINI_API_KEY is set on the server, so Gemini is off.' }), { status: 503 })) as unknown as typeof fetch;
    const s = new AgentSession(makeTools(h), '/api/agent', fetchImpl);
    await expect(s.ask('hi')).rejects.toThrow(/GEMINI_API_KEY/);
    expect(s.history).toEqual([]);
  });

  it('stops after a fixed number of rounds', async () => {
    const { h } = host();
    let calls = 0;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      calls++;
      const body = JSON.parse(String(init?.body)) as { messages: { role: string; text?: string }[] };
      const last = body.messages.at(-1)!;
      const turn: AgentTurn = last.role === 'user' && /answer now/.test(last.text ?? '')
        ? { text: 'Done.' }
        : { calls: [{ id: String(calls), name: 'get_state', args: {} }] };
      return new Response(JSON.stringify({ turn }), { status: 200 });
    }) as unknown as typeof fetch;
    const s = new AgentSession(makeTools(h), '/api/agent', fetchImpl);
    expect(await s.ask('loop forever')).toBe('Done.');
    expect(calls).toBe(9);
  });
});

describe('the helper\'s text', () => {
  it('never builds HTML from the model\'s words', () => {
    // No DOM in these tests: check the parser through a tiny stand-in document.
    const made: { tag: string; text?: string }[] = [];
    const doc = {
      createElement: (tag: string) => {
        const e = { tag, children: [] as unknown[], textContent: '', append: (...c: unknown[]) => e.children.push(...c) };
        made.push(e as never);
        return e;
      },
      createTextNode: (text: string) => ({ tag: '#text', text }),
    } as unknown as Document;
    const box = renderText(doc, '**Bold** <img src=x onerror=alert(1)>\n- one\n- two') as unknown as { children: { tag: string }[] };
    expect(box.children.map(c => c.tag)).toEqual(['p', 'ul']);
    expect(made.some(e => e.tag === 'img')).toBe(false);
  });
});
