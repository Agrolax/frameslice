/** Checks the conversation the page sends, like /api/agent does, against the island's own function names. */
import { LIMITS } from '../_agent/handler.js';
import type { AgentMessage } from '../_agent/types.js';
import { ISLAND_TOOL_NAMES as names } from './prompt.js';

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

export function validateIslandMessages(raw: unknown): { messages: AgentMessage[] } | { error: string } {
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

