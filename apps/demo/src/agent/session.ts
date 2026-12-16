/**
 * The helper's loop, run in the browser: send the conversation to
 * /api/agent, run any functions the model asks for, send their results back,
 * and repeat until the model answers in words.
 */
import type { AgentMessage, AgentTurn, ProviderName } from '../../../../api/_agent/types';
import type { ToolName } from '../../../../api/_agent/tools';
import type { ToolImpl } from './tools';

export const MAX_ROUNDS = 8;
/** Keep the conversation under the server's limit by dropping the oldest questions. */
export const KEEP_MESSAGES = 50;

export interface ProviderStatus {
  ready: boolean;
  model: string;
  fallbacks?: string[];
  keyVar: string;
}

export interface SessionEvents {
  /** A function is about to run. */
  onToolStart?(name: string, args: Record<string, unknown>): void;
  /** A function the model called, with a short description, and how it went. */
  onTool?(name: string, args: Record<string, unknown>, result: unknown): void;
  /** Text the model wrote alongside function calls. */
  onThought?(text: string): void;
}

export class AgentSession {
  history: AgentMessage[] = [];
  provider: ProviderName = 'gemini';
  /** The model that answered last; sent back so a conversation stays on one model. */
  model: string | null = null;
  /** Called when a different model starts answering (the main one was busy). */
  onModel?: (model: string) => void;

  constructor(
    private readonly tools: Record<ToolName, ToolImpl>,
    private readonly endpoint = '/api/agent',
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  async status(): Promise<Record<ProviderName, ProviderStatus> | null> {
    try {
      const res = await this.fetchImpl(this.endpoint, { method: 'GET' });
      if (!res.ok) return null;
      const j = (await res.json()) as { providers?: Record<ProviderName, ProviderStatus> };
      return j.providers ?? null;
    } catch {
      return null;
    }
  }

  setProvider(p: ProviderName): void {
    if (p !== this.provider) {
      this.history = []; // each company's ids and signatures only make sense to itself
      this.model = null;
    }
    this.provider = p;
  }

  reset(): void {
    this.history = [];
    this.model = null;
  }

  private trimmed(): AgentMessage[] {
    let h = this.history;
    while (h.length > KEEP_MESSAGES) {
      const next = h.findIndex((m, i) => i > 0 && m.role === 'user');
      if (next < 0) break;
      h = h.slice(next);
    }
    this.history = h;
    return h;
  }

  /** Asks one question; resolves with the model's answer in words. Throws with a readable message. */
  async ask(question: string, ev: SessionEvents = {}): Promise<string> {
    const start = this.history.length;
    try {
      return await this.run(question, ev);
    } catch (err) {
      // Forget the failed exchange, so the next question starts clean.
      this.history.length = Math.min(this.history.length, start);
      throw err;
    }
  }

  private async run(question: string, ev: SessionEvents): Promise<string> {
    this.history.push({ role: 'user', text: question });
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const turn = await this.call();
      this.history.push({ role: 'assistant', ...turn });
      if (!turn.calls?.length) return turn.text ?? '(The helper had nothing to say.)';
      if (turn.text) ev.onThought?.(turn.text);
      for (const c of turn.calls) {
        const impl = this.tools[c.name as ToolName];
        let result: unknown;
        ev.onToolStart?.(c.name, c.args ?? {});
        try {
          result = impl ? await impl(c.args ?? {}) : { error: `No function called ${c.name}.` };
        } catch (err) {
          result = { error: err instanceof Error ? err.message : String(err) };
        }
        ev.onTool?.(c.name, c.args ?? {}, result);
        this.history.push({ role: 'tool', id: c.id, name: c.name, result });
      }
    }
    // Out of rounds: ask once more for words only.
    this.history.push({ role: 'user', text: 'Please answer now with what you have found, without calling more functions.' });
    const last = await this.call();
    this.history.push({ role: 'assistant', ...(last.text ? { text: last.text } : {}) });
    return last.text ?? '(The helper ran out of steps before answering.)';
  }

  private async call(): Promise<AgentTurn> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: this.provider,
          messages: this.trimmed(),
          ...(this.model ? { model: this.model } : {}),
        }),
      });
    } catch {
      throw new Error('Could not reach the helper. Check the connection and try again.');
    }
    let body: { turn?: AgentTurn; model?: string; error?: string } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      /* not JSON */
    }
    if (!res.ok || !body.turn) throw new Error(body.error ?? `The helper failed (${res.status}).`);
    if (body.model && body.model !== this.model) {
      this.model = body.model;
      this.onModel?.(body.model);
    }
    return body.turn;
  }
}
