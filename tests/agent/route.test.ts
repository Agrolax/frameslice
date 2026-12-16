import { describe, expect, it, vi } from 'vitest';
import { LIMITS, RateLimiter, handleGet, handlePost, validateMessages } from '../../api/_agent/handler';
import { fromChat, fromGemini, toChatMessages, toGeminiContents } from '../../api/_agent/providers';
import { TOOLS, TOOL_NAMES } from '../../api/_agent/tools';
import type { AgentMessage } from '../../api/_agent/types';

const KEY = 'test-key-1234567890';

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://frameslice.vercel.app/api/agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'frameslice.vercel.app', 'x-forwarded-for': '1.2.3.4', ...headers },
    body: JSON.stringify(body),
  });

const geminiReply = (parts: unknown[]) =>
  new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] }), { status: 200 });

describe('/api/agent', () => {
  it('says which services are set up, never the keys', async () => {
    const res = handleGet({ env: { GEMINI_API_KEY: KEY }, limiter: new RateLimiter() });
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const j = JSON.parse(text);
    expect(j.providers.gemini.ready).toBe(true);
    expect(j.providers.grok.ready).toBe(false);
  });

  it('answers plainly when no key is set', async () => {
    const res = await handlePost(post({ provider: 'gemini', messages: [{ role: 'user', text: 'hi' }] }), {
      env: {},
      limiter: new RateLimiter(),
    });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/GEMINI_API_KEY/);
  });

  it('calls Gemini with our prompt and tools, the key only in a header, and parses function calls', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      void init;
      return geminiReply([
        { functionCall: { name: 'get_state', args: {}, id: 'abc' }, thoughtSignature: 'SIG1' },
        { functionCall: { name: 'set_policy', args: { policy: 'SJF' } } },
      ]);
    });
    const res = await handlePost(post({ provider: 'gemini', messages: [{ role: 'user', text: 'What is happening?' }] }), {
      env: { GEMINI_API_KEY: KEY },
      limiter: new RateLimiter(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(res.status).toBe(200);
    const { turn } = await res.json();
    expect(turn.calls.map((c: { name: string }) => c.name)).toEqual(['get_state', 'set_policy']);
    expect(turn.calls[0]).toMatchObject({ id: 'abc', modelId: true, signature: 'SIG1' });
    expect(turn.calls[1].modelId).toBeUndefined();

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toContain('generativelanguage.googleapis.com');
    expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    const body = JSON.parse(String(init!.body));
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(body.systemInstruction.parts[0].text).toMatch(/Frameslice/);
    expect(body.tools[0].functionDeclarations.map((t: { name: string }) => t.name)).toEqual(TOOL_NAMES);
    expect(body.generationConfig.maxOutputTokens).toBe(LIMITS.maxOutputTokens);
  });

  it('turns a refused key into a plain message without the key', async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ error: { message: `API key not valid. Please pass a valid API key. ${KEY}` } }), { status: 400 });
    const res = await handlePost(post({ provider: 'gemini', messages: [{ role: 'user', text: 'hi' }] }), {
      env: { GEMINI_API_KEY: KEY },
      limiter: new RateLimiter(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).toMatch(/did not accept the API key/);
    expect(text).not.toContain(KEY);
  });

  it('rejects other sites, unknown tools, long questions and a conversation ending in an answer', async () => {
    const deps = { env: { GEMINI_API_KEY: KEY }, limiter: new RateLimiter() };
    const r1 = await handlePost(post({ provider: 'gemini', messages: [{ role: 'user', text: 'hi' }] }, { origin: 'https://evil.example' }), deps);
    expect(r1.status).toBe(403);
    expect('error' in validateMessages([{ role: 'user', text: 'x'.repeat(LIMITS.maxUserChars + 1) }])).toBe(true);
    expect(
      'error' in validateMessages([
        { role: 'user', text: 'hi' },
        { role: 'assistant', calls: [{ id: '1', name: 'rm_rf', args: {} }] },
        { role: 'tool', id: '1', name: 'rm_rf', result: {} },
      ]),
    ).toBe(true);
    expect('error' in validateMessages([{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }])).toBe(true);
    expect('messages' in validateMessages([{ role: 'user', text: 'hi' }])).toBe(true);
  });

  it('limits how often one address can ask', () => {
    let t = 0;
    const lim = new RateLimiter(() => t);
    for (let i = 0; i < LIMITS.perIpPerMinute; i++) expect(lim.take('a')).toBeNull();
    expect(lim.take('a')).toMatch(/last minute/);
    expect(lim.take('b')).toBeNull();
    t += 61_000;
    expect(lim.take('a')).toBeNull();
  });
});

describe('provider formats', () => {
  const history: AgentMessage[] = [
    { role: 'user', text: 'Pause it' },
    {
      role: 'assistant',
      text: 'Pausing.',
      textSignature: 'T',
      calls: [
        { id: 'm1', name: 'set_paused', args: { paused: true }, modelId: true, signature: 'S' },
        { id: 'ours', name: 'get_state', args: {} },
      ],
    },
    { role: 'tool', id: 'm1', name: 'set_paused', result: { paused: true } },
    { role: 'tool', id: 'ours', name: 'get_state', result: { policy: 'SJF' } },
  ];

  it('Gemini: signatures go back, answers to one turn share a turn, ids only when the model made them', () => {
    const c = toGeminiContents(history);
    expect(c.map(x => x.role)).toEqual(['user', 'model', 'user']);
    expect(c[1]!.parts[0]).toMatchObject({ text: 'Pausing.', thoughtSignature: 'T' });
    expect(c[1]!.parts[1]).toMatchObject({ functionCall: { name: 'set_paused', id: 'm1' }, thoughtSignature: 'S' });
    expect(c[1]!.parts[2]!.functionCall!.id).toBeUndefined();
    expect(c[2]!.parts).toHaveLength(2);
    expect(c[2]!.parts[0]!.functionResponse).toMatchObject({ name: 'set_paused', id: 'm1' });
    expect(c[2]!.parts[1]!.functionResponse!.id).toBeUndefined();
  });

  it('Gemini: skips thought text and keeps the answer', () => {
    const t = fromGemini({
      candidates: [{ content: { parts: [{ text: 'secret thinking', thought: true }, { text: 'SJF starves terrain.', thoughtSignature: 'X' }] } }],
    });
    expect(t.text).toBe('SJF starves terrain.');
    expect(t.textSignature).toBe('X');
    expect(t.calls).toBeUndefined();
  });

  it('Grok: OpenAI-style messages and tool calls', () => {
    const m = toChatMessages('SYS', history);
    expect(m[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(m[2]).toMatchObject({ role: 'assistant', tool_calls: [{ id: 'm1', function: { name: 'set_paused' } }, { id: 'ours' }] });
    expect(m[3]).toMatchObject({ role: 'tool', tool_call_id: 'm1' });
    const t = fromChat({
      choices: [{ message: { content: null, tool_calls: [{ id: 'c9', function: { name: 'inspect_frame', arguments: '{"frame":12}' } }] } }],
    });
    expect(t.calls).toEqual([{ id: 'c9', name: 'inspect_frame', args: { frame: 12 }, modelId: true }]);
  });

  it('every tool has a description and an object schema', () => {
    for (const t of TOOLS) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.parameters.type).toBe('object');
    }
  });
});
