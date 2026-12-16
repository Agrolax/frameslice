/**
 * The /api/agent route, written against web-standard Request and Response so
 * it can be tested without a server. The API keys live only here, in server
 * environment variables; the browser never sees them.
 *
 *   GET  /api/agent  -> which AI services have a key set (never the keys)
 *   POST /api/agent  -> { provider, model?, messages } in, one model turn out.
 *                       model must be one of that provider's choices from GET;
 *                       anything else falls back to the main model.
 */
import { SYSTEM_PROMPT } from './prompt.js';
import { DEFAULT_FALLBACKS, DEFAULT_MODELS, PROVIDERS, ProviderError, type CallOptions } from './providers.js';
import { TOOLS, TOOL_NAMES } from './tools.js';
import type { AgentMessage, AgentTurn, ProviderName } from './types.js';

export const LIMITS = {
  /** Largest request body we read. */
  maxBodyBytes: 256 * 1024,
  maxMessages: 60,
  maxUserChars: 2000,
  maxAssistantChars: 6000,
  maxCallsPerTurn: 8,
  /** Answer length cap sent to the model (thinking included, for Gemini). */
  maxOutputTokens: 1200,
  perIpPerMinute: 30,
  perIpPerDay: 300,
  /** Across everyone, per server instance. */
  globalPerDay: 3000,
} as const;

export interface Env {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  XAI_API_KEY?: string;
  XAI_MODEL?: string;
  /** Comma-separated models to try when the main one is busy; "none" turns this off. */
  GEMINI_FALLBACK_MODELS?: string;
  XAI_FALLBACK_MODELS?: string;
}

const KEY_VAR: Record<ProviderName, keyof Env> = { gemini: 'GEMINI_API_KEY', grok: 'XAI_API_KEY' };
const MODEL_VAR: Record<ProviderName, keyof Env> = { gemini: 'GEMINI_MODEL', grok: 'XAI_MODEL' };
const FALLBACK_VAR: Record<ProviderName, keyof Env> = { gemini: 'GEMINI_FALLBACK_MODELS', grok: 'XAI_FALLBACK_MODELS' };

export function providerInfo(env: Env) {
  const info = (p: ProviderName) => {
    const model = env[MODEL_VAR[p]]?.trim() || DEFAULT_MODELS[p];
    const raw = env[FALLBACK_VAR[p]]?.trim();
    const list = raw === undefined || raw === '' ? DEFAULT_FALLBACKS[p] : raw.toLowerCase() === 'none' ? [] : raw.split(',');
    const fallbacks = [...new Set(list.map(m => m.trim()).filter(m => m && m !== model))].slice(0, 3);
    const choices = [model, ...fallbacks];
    return { ready: !!env[KEY_VAR[p]]?.trim(), model, fallbacks, choices, keyVar: KEY_VAR[p] };
  };
  return { gemini: info('gemini'), grok: info('grok') };
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Sliding-window counters per caller. In memory, so per server instance: a speed bump, not a wall. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private global: number[] = [];
  constructor(private readonly now: () => number = Date.now) {}

  /** Null when allowed (and counted), otherwise a reason. */
  take(key: string): string | null {
    const t = this.now();
    const day = 86_400_000;
    this.global = this.global.filter(x => x > t - day);
    if (this.global.length >= LIMITS.globalPerDay) return 'The helper has answered too many questions today. Try again tomorrow.';
    const mine = (this.hits.get(key) ?? []).filter(x => x > t - day);
    if (mine.filter(x => x > t - 60_000).length >= LIMITS.perIpPerMinute)
      return 'Too many questions in the last minute. Wait a moment and ask again.';
    if (mine.length >= LIMITS.perIpPerDay) return 'You have reached today\'s limit for the helper. Try again tomorrow.';
    mine.push(t);
    this.hits.set(key, mine);
    this.global.push(t);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (!v.some(x => x > t - day)) this.hits.delete(k);
    return null;
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const names = new Set<string>(TOOL_NAMES);

/** Checks the browser's conversation; returns a reason when it is not acceptable. */
export function validateMessages(raw: unknown): { messages: AgentMessage[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'messages must be a non-empty list' };
  if (raw.length > LIMITS.maxMessages) return { error: 'The conversation is too long. Start a new one.' };
  const out: AgentMessage[] = [];
  for (const m of raw) {
    if (!isObj(m)) return { error: 'bad message' };
    if (m.role === 'user') {
      if (typeof m.text !== 'string' || !m.text.trim()) return { error: 'empty question' };
      if (m.text.length > LIMITS.maxUserChars) return { error: `Questions can be at most ${LIMITS.maxUserChars} characters.` };
      out.push({ role: 'user', text: m.text });
    } else if (m.role === 'assistant') {
      if (m.text !== undefined && (typeof m.text !== 'string' || m.text.length > LIMITS.maxAssistantChars))
        return { error: 'bad assistant text' };
      const calls = m.calls ?? [];
      if (!Array.isArray(calls) || calls.length > LIMITS.maxCallsPerTurn) return { error: 'bad calls' };
      const msg: AgentMessage = { role: 'assistant' };
      if (typeof m.text === 'string') msg.text = m.text;
      if (typeof m.textSignature === 'string') msg.textSignature = m.textSignature;
      if (typeof m.model === 'string' && m.model.length <= 80) msg.model = m.model;
      if (calls.length) {
        msg.calls = [];
        for (const c of calls) {
          if (!isObj(c) || typeof c.id !== 'string' || typeof c.name !== 'string' || !names.has(c.name) || !isObj(c.args))
            return { error: 'bad call' };
          msg.calls.push({
            id: c.id.slice(0, 100),
            name: c.name,
            args: c.args,
            ...(c.modelId === true ? { modelId: true } : {}),
            ...(typeof c.signature === 'string' ? { signature: c.signature } : {}),
          });
        }
      }
      out.push(msg);
    } else if (m.role === 'tool') {
      if (typeof m.id !== 'string' || typeof m.name !== 'string' || !names.has(m.name)) return { error: 'bad tool result' };
      out.push({ role: 'tool', id: m.id.slice(0, 100), name: m.name, result: m.result ?? null });
    } else return { error: 'bad role' };
  }
  const last = out[out.length - 1]!;
  if (last.role === 'assistant') return { error: 'nothing to answer' };
  return { messages: out };
}

function sameSite(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    const o = new URL(origin);
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
    return o.host === host || o.hostname === 'localhost' || o.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export interface Deps {
  env: Env;
  limiter: RateLimiter;
  fetchImpl?: typeof fetch;
  /** Wait before retrying a busy model (tests set 0). */
  retryDelayMs?: number;
}

export function handleGet(deps: Deps): Response {
  return json({ providers: providerInfo(deps.env), limits: { perMinute: LIMITS.perIpPerMinute, perDay: LIMITS.perIpPerDay } });
}

export async function handlePost(req: Request, deps: Deps): Promise<Response> {
  if (!sameSite(req)) return json({ error: 'This helper only answers its own page.' }, 403);
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > LIMITS.maxBodyBytes) return json({ error: 'Request too large.' }, 413);
  const text = await req.text();
  if (text.length > LIMITS.maxBodyBytes) return json({ error: 'Request too large.' }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Request body must be JSON.' }, 400);
  }
  if (!isObj(body)) return json({ error: 'bad request' }, 400);
  const provider = body.provider;
  if (provider !== 'gemini' && provider !== 'grok') return json({ error: 'provider must be "gemini" or "grok"' }, 400);
  const info = providerInfo(deps.env)[provider];
  const key = deps.env[KEY_VAR[provider]]?.trim();
  if (!key) return json({ error: `No ${info.keyVar} is set on the server, so ${provider === 'gemini' ? 'Gemini' : 'Grok'} is off.` }, 503);
  const v = validateMessages(body.messages);
  if ('error' in v) return json({ error: v.error }, 400);

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || req.headers.get('x-real-ip') || 'unknown';
  const limited = deps.limiter.take(ip);
  if (limited) return json({ error: limited }, 429);

  // The page may pick a model, but only from the server's own fixed list; any other name is ignored.
  const chain = info.choices;
  const picked = typeof body.model === 'string' && chain.includes(body.model) ? body.model : chain[0]!;
  const order = [picked, ...chain.filter(m => m !== picked)];

  const opts: CallOptions = {
    apiKey: key,
    model: order[0]!,
    system: SYSTEM_PROMPT,
    tools: TOOLS,
    messages: v.messages,
    maxOutputTokens: LIMITS.maxOutputTokens,
  };
  if (deps.fetchImpl) opts.fetchImpl = deps.fetchImpl;
  let last: ProviderError | null = null;
  for (let i = 0; i < order.length; i++) {
    // The first model gets one quick second try: "busy" often clears in a second.
    for (let attempt = 0; attempt < (i === 0 ? 2 : 1); attempt++) {
      if (attempt > 0) await sleep(deps.retryDelayMs ?? 1200);
      try {
        const turn: AgentTurn = await PROVIDERS[provider]({ ...opts, model: order[i]! });
        if (turn.calls) turn.calls = turn.calls.filter(c => names.has(c.name)).slice(0, LIMITS.maxCallsPerTurn);
        return json({ turn, model: order[i], picked });
      } catch (err) {
        if (!(err instanceof ProviderError)) return json({ error: 'The helper hit an unexpected error on the server.' }, 500);
        if (!err.busy) return json({ error: err.message }, err.status);
        last = err;
        if (err.timedOut) break; // a second wait on a slow model costs too much; try the next one
      }
    }
  }
  const tried = order.length > 1 ? ` (tried ${order.join(', ')})` : '';
  return json({ error: `${last!.message}${tried}` }, last!.status);
}
