/**
 * The helper's conversation, in a form that does not belong to any one AI
 * company. The browser keeps it; the server turns it into Gemini's or Grok's
 * format for each call and turns the answer back.
 */

export type ProviderName = 'gemini' | 'grok';

export interface ToolCall {
  /** Our id for the call, used to pair it with its result. */
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** True when the id came from the model (Gemini only sends some ids back if it made them). */
  modelId?: boolean;
  /** Gemini's thought signature for this call. It must be sent back unchanged. */
  signature?: string;
}

export type AgentMessage =
  | { role: 'user'; text: string }
  | {
      role: 'assistant';
      text?: string;
      textSignature?: string;
      calls?: ToolCall[];
      /** The model that wrote this turn. Its signatures are only sent back to that same model. */
      model?: string;
    }
  | { role: 'tool'; id: string; name: string; result: unknown };

/** What the server sends back for one model turn. */
export interface AgentTurn {
  text?: string;
  textSignature?: string;
  calls?: ToolCall[];
  /** Why the model stopped, as the provider put it. */
  stop?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema subset both providers accept: object, string, number, integer, boolean, array, enum. */
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}
