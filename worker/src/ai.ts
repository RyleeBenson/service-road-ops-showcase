// Model access on Azure AI Foundry (billed to Azure credits).
//   sr-haiku  claude-haiku-5-5  — retrieval / tool calling      ($0.10 in / $0.50 out per M, <100k ctx)
//   sr-opus   claude-opus-5-5   — synthesis of the dispatch report ($4 / $20 per M)
//   sr-terra  gpt-6.1-terra     — fallback if Anthropic deployments are throttled ($1 / $5 per M)
import type { Env } from './env';

export const PRICES: Record<string, { in: number; out: number }> = {
  'sr-haiku': { in: 0.10, out: 0.50 }, 'sr-opus': { in: 4, out: 20 }, 'sr-terra': { in: 1, out: 5 },
};

export interface Usage { input_tokens: number; output_tokens: number }
export interface Meter { usd: number; calls: { model: string; in: number; out: number }[] }
export const newMeter = (): Meter => ({ usd: 0, calls: [] });
function charge(m: Meter, model: string, u: Usage) {
  const p = PRICES[model];
  m.usd += (u.input_tokens * p.in + u.output_tokens * p.out) / 1e6;
  m.calls.push({ model, in: u.input_tokens, out: u.output_tokens });
}

export async function claude(env: Env, meter: Meter, model: 'sr-haiku' | 'sr-opus', body: Record<string, unknown>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`${env.AI_ENDPOINT}/anthropic/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.AI_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, ...body }),
    });
    if (r.status === 429 || r.status >= 500) { await new Promise(res => setTimeout(res, 1500 * (attempt + 1))); continue; }
    const j = await r.json() as any;
    if (!r.ok) throw new Error(`${model} ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
    charge(meter, model, j.usage);
    return j as { content: any[]; stop_reason: string; usage: Usage };
  }
  throw new Error(`${model} is busy right now (rate limited). Try again in a minute.`);
}

/** Plain-text completion on gpt-6.1-terra; used for the short daily brief and as a fallback. */
export async function terra(env: Env, meter: Meter, instructions: string, input: string, maxTokens = 800) {
  const r = await fetch(`${env.AI_OPENAI_ENDPOINT}/openai/v1/responses`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'api-key': env.AI_KEY },
    body: JSON.stringify({ model: 'sr-terra', instructions, input, max_output_tokens: maxTokens }),
  });
  const j = await r.json() as any;
  if (!r.ok) throw new Error(`terra ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  charge(meter, 'sr-terra', { input_tokens: j.usage?.input_tokens ?? 0, output_tokens: j.usage?.output_tokens ?? 0 });
  return (j.output ?? []).flatMap((o: any) => o.content ?? []).filter((c: any) => c.type === 'output_text').map((c: any) => c.text).join('');
}
