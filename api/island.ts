/**
 * Vercel serverless function at /api/island: the AI helper of the island demo
 * (/demo-game). Same keys, models and limits as /api/agent; its own
 * instructions and functions. The keys never leave the server.
 */
import { LIMITS, RateLimiter, providerInfo, type Env } from './_agent/handler.js';
import { validateIslandMessages as validateMessages } from './_island/validate.js';
import { PROVIDERS, ProviderError, type CallOptions } from './_agent/providers.js';
import { ISLAND_PROMPT, ISLAND_TOOLS, ISLAND_TOOL_NAMES } from './_island/prompt.js';

export const maxDuration = 120;

const limiter = new RateLimiter();
const env = (): Env => ({
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL,
  XAI_API_KEY: process.env.XAI_API_KEY,
  XAI_MODEL: process.env.XAI_MODEL,
  GEMINI_FALLBACK_MODELS: process.env.GEMINI_FALLBACK_MODELS,
  XAI_FALLBACK_MODELS: process.env.XAI_FALLBACK_MODELS,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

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

export function GET(): Response {
  const info = providerInfo(env());
  return json({ ready: info.gemini.ready || info.grok.ready, gemini: info.gemini.ready, grok: info.grok.ready });
}

export async function POST(req: Request): Promise<Response> {
  if (!sameSite(req)) return json({ error: 'This helper only answers its own page.' }, 403);
  const text = await req.text();
  if (text.length > LIMITS.maxBodyBytes) return json({ error: 'Request too large.' }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return json({ error: 'Request body must be JSON.' }, 400);
  }
  const e = env();
  const info = providerInfo(e);
  const provider = info.gemini.ready ? 'gemini' : info.grok.ready ? 'grok' : null;
  if (!provider) return json({ error: 'No AI key is set on the server, so the helper is off.' }, 503);
  const key = (provider === 'gemini' ? e.GEMINI_API_KEY : e.XAI_API_KEY)!.trim();
  const v = validateMessages(body.messages);
  if ('error' in v) return json({ error: v.error }, 400);
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0]!.trim() || req.headers.get('x-real-ip') || 'unknown';
  const limited = limiter.take(ip);
  if (limited) return json({ error: limited }, 429);

  const order = info[provider].choices;
  const opts: CallOptions = {
    apiKey: key,
    model: order[0]!,
    system: ISLAND_PROMPT,
    tools: ISLAND_TOOLS,
    messages: v.messages,
    maxOutputTokens: LIMITS.maxOutputTokens,
  };
  let last: ProviderError | null = null;
  for (const model of order) {
    try {
      const turn = await PROVIDERS[provider]({ ...opts, model });
      if (turn.calls) turn.calls = turn.calls.filter(c => ISLAND_TOOL_NAMES.has(c.name)).slice(0, LIMITS.maxCallsPerTurn);
      return json({ turn, model });
    } catch (err) {
      if (!(err instanceof ProviderError)) return json({ error: 'The helper hit an unexpected error on the server.' }, 500);
      if (!err.busy) return json({ error: err.message }, err.status);
      last = err;
    }
  }
  return json({ error: last?.message ?? 'The helper is busy.' }, last?.status ?? 503);
}
