/**
 * Vercel serverless function at /api/agent. The AI keys are read here from
 * the project's environment variables (GEMINI_API_KEY, XAI_API_KEY) and never
 * leave the server.
 */
import { RateLimiter, handleGet, handlePost, type Env } from './_agent/handler.js';

/** Room for a retry and two backup models (each call stops after 25 s). */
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

export function GET(): Response {
  return handleGet({ env: env(), limiter });
}

export function POST(request: Request): Promise<Response> {
  return handlePost(request, { env: env(), limiter });
}
