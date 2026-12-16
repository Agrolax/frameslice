/**
 * Adapters from our neutral conversation to each AI company's REST format.
 * Plain fetch, no SDKs: the route stays small and has no extra dependencies.
 *  - Gemini: generateContent with function declarations.
 *  - Grok (xAI): the OpenAI-style chat completions format, so any
 *    OpenAI-compatible service could reuse this adapter.
 */
import type { AgentMessage, AgentTurn, ProviderName, ToolCall, ToolSpec } from './types.js';

export interface CallOptions {
  apiKey: string;
  model: string;
  system: string;
  tools: readonly ToolSpec[];
  messages: readonly AgentMessage[];
  maxOutputTokens: number;
  fetchImpl?: typeof fetch;
  /** Abort after this long (ms). */
  timeoutMs?: number;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    /** HTTP status we answer the browser with. */
    readonly status: number,
    /** The model is overloaded or out of quota: another model may still answer. */
    readonly busy = false,
    /** It gave no answer in time (no quick retry on the same model). */
    readonly timedOut = false,
  ) {
    super(message);
  }
}

export const DEFAULT_MODELS: Record<ProviderName, string> = {
  gemini: 'gemini-3.5-flash-lite',
  grok: 'grok-4.7',
};

/** Tried in order when the main model is busy (overloaded or over quota). */
export const DEFAULT_FALLBACKS: Record<ProviderName, readonly string[]> = {
  gemini: ['gemini-3.8-flash', 'gemini-3.6-flash'],
  grok: [],
};

/** A tool result as text for the model, cut down to a size that keeps calls cheap. */
export function resultText(result: unknown, max = 12_000): string {
  let s: string;
  try {
    s = typeof result === 'string' ? result : JSON.stringify(result);
  } catch {
    s = String(result);
  }
  return s.length > max ? `${s.slice(0, max)}… (cut, ${s.length - max} more characters)` : s;
}

let idCounter = 0;
const newId = () => `call_${Date.now().toString(36)}_${(idCounter++).toString(36)}`;

async function post(url: string, headers: Record<string, string>, body: unknown, o: CallOptions): Promise<unknown> {
  const f = o.fetchImpl ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 25_000);
  let res: Response;
  try {
    res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch (err) {
    // A slow answer is treated like a busy model: another model may be quicker.
    if (ctl.signal.aborted) throw new ProviderError('The AI service took too long to answer.', 504, true, true);
    throw new ProviderError('Could not reach the AI service.', 502);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = (json as { error?: { message?: string } } | null)?.error?.message ?? text.slice(0, 200);
    if (res.status === 401 || res.status === 403 || /api key/i.test(msg))
      throw new ProviderError('The AI service did not accept the API key set on the server.', 502);
    if (res.status === 429)
      throw new ProviderError('The AI service says the key is over its quota or rate limit right now.', 429, true);
    if (res.status === 503 || res.status === 529 || /overloaded|high demand|unavailable/i.test(msg))
      throw new ProviderError('The AI service is too busy to answer right now. Try again in a minute.', 503, true);
    if (res.status === 404) throw new ProviderError(`The AI service does not know the model "${o.model}".`, 502);
    throw new ProviderError(`The AI service returned an error (${res.status}): ${msg.slice(0, 200)}`, 502);
  }
  return json;
}

// ---------------------------------------------------------------- Gemini

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; id?: string; response: Record<string, unknown> };
}
interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

/**
 * Gemini's documented placeholder for a function call that has no signature
 * from this model (for example, one another model made earlier in the chat).
 */
export const NO_SIGNATURE = 'skip_thought_signature_validator';

/**
 * Thought signatures belong to the model that made them. When the chat moves
 * to another model (the person picked one, or a backup stepped in), signatures
 * from a different model are left out, and Gemini 3 function calls without one
 * get the placeholder, so the switch does not break the conversation.
 */
export function toGeminiContents(messages: readonly AgentMessage[], model?: string): GeminiContent[] {
  const needsSig = !!model && /^gemini-3/.test(model);
  const modelIds = new Set<string>();
  const out: GeminiContent[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', parts: [{ text: m.text }] });
    else if (m.role === 'assistant') {
      const parts: GeminiPart[] = [];
      const own = !model || !m.model || m.model === model;
      if (m.text || (own && m.textSignature)) {
        const p: GeminiPart = { text: m.text ?? '' };
        if (own && m.textSignature) p.thoughtSignature = m.textSignature;
        parts.push(p);
      }
      for (const c of m.calls ?? []) {
        const fc: GeminiPart['functionCall'] = { name: c.name, args: c.args };
        if (c.modelId) {
          fc.id = c.id;
          modelIds.add(c.id);
        }
        const p: GeminiPart = { functionCall: fc };
        if (own && c.signature) p.thoughtSignature = c.signature;
        else if (needsSig) p.thoughtSignature = NO_SIGNATURE;
        parts.push(p);
      }
      if (parts.length) out.push({ role: 'model', parts });
    } else {
      const part: GeminiPart = {
        functionResponse: {
          name: m.name,
          response: { result: resultText(m.result) },
          ...(modelIds.has(m.id) ? { id: m.id } : {}),
        },
      };
      // Answers to calls made in one turn go back together, in one turn.
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && prev.parts.every(p => p.functionResponse)) prev.parts.push(part);
      else out.push({ role: 'user', parts: [part] });
    }
  }
  return out;
}

export function fromGemini(json: unknown): AgentTurn {
  const j = json as {
    candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  const cand = j.candidates?.[0];
  if (!cand) {
    const why = j.promptFeedback?.blockReason;
    throw new ProviderError(why ? `The AI service refused the question (${why}).` : 'The AI service sent an empty answer.', 502);
  }
  const turn: AgentTurn = {};
  const texts: string[] = [];
  const calls: ToolCall[] = [];
  for (const p of cand.content?.parts ?? []) {
    if (p.functionCall) {
      const call: ToolCall = {
        id: p.functionCall.id ?? newId(),
        name: p.functionCall.name,
        args: p.functionCall.args ?? {},
      };
      if (p.functionCall.id) call.modelId = true;
      if (p.thoughtSignature) call.signature = p.thoughtSignature;
      calls.push(call);
    } else if (p.thought) {
      continue;
    } else if (typeof p.text === 'string') {
      texts.push(p.text);
      if (p.thoughtSignature && !turn.textSignature) turn.textSignature = p.thoughtSignature;
    } else if (p.thoughtSignature && !turn.textSignature) {
      turn.textSignature = p.thoughtSignature;
    }
  }
  const text = texts.join('').trim();
  if (text) turn.text = text;
  if (calls.length) turn.calls = calls;
  if (cand.finishReason) turn.stop = cand.finishReason;
  return turn;
}

async function callGemini(o: CallOptions): Promise<AgentTurn> {
  const thinking = /gemini-2/.test(o.model) ? { thinkingBudget: 512 } : { thinkingLevel: 'low' };
  const body = {
    systemInstruction: { parts: [{ text: o.system }] },
    contents: toGeminiContents(o.messages, o.model),
    tools: [{ functionDeclarations: o.tools }],
    toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    generationConfig: { maxOutputTokens: o.maxOutputTokens, temperature: 0.4, thinkingConfig: thinking },
  };
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(o.model)}:generateContent`;
  return fromGemini(await post(url, { 'x-goog-api-key': o.apiKey }, body, o));
}

// ---------------------------------------------------------------- OpenAI-style (Grok)

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export function toChatMessages(system: string, messages: readonly AgentMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      const msg: ChatMessage = { role: 'assistant', content: m.text ?? null };
      if (m.calls?.length)
        msg.tool_calls = m.calls.map(c => ({
          id: c.id,
          type: 'function' as const,
          function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
        }));
      if (msg.content !== null || msg.tool_calls) out.push(msg);
    } else out.push({ role: 'tool', tool_call_id: m.id, content: resultText(m.result) });
  }
  return out;
}

export function fromChat(json: unknown): AgentTurn {
  const j = json as {
    choices?: {
      message?: {
        content?: string | null;
        tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
      };
      finish_reason?: string;
    }[];
  };
  const choice = j.choices?.[0];
  if (!choice?.message) throw new ProviderError('The AI service sent an empty answer.', 502);
  const turn: AgentTurn = {};
  const text = choice.message.content?.trim();
  if (text) turn.text = text;
  const calls: ToolCall[] = [];
  for (const tc of choice.message.tool_calls ?? []) {
    if (!tc.function?.name) continue;
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(tc.function.arguments || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
    } catch {
      /* leave empty */
    }
    calls.push({ id: tc.id ?? newId(), name: tc.function.name, args, modelId: !!tc.id });
  }
  if (calls.length) turn.calls = calls;
  if (choice.finish_reason) turn.stop = choice.finish_reason;
  return turn;
}

async function callGrok(o: CallOptions): Promise<AgentTurn> {
  const body = {
    model: o.model,
    messages: toChatMessages(o.system, o.messages),
    tools: o.tools.map(t => ({ type: 'function', function: t })),
    tool_choice: 'auto',
    max_tokens: o.maxOutputTokens,
    temperature: 0.4,
  };
  return fromChat(await post('https://api.x.ai/v1/chat/completions', { authorization: `Bearer ${o.apiKey}` }, body, o));
}

export const PROVIDERS: Record<ProviderName, (o: CallOptions) => Promise<AgentTurn>> = {
  gemini: callGemini,
  grok: callGrok,
};
