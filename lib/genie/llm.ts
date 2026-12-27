/**
 * A minimal streaming client for the OpenAI-compatible chat-completions API.
 * Gemini, Groq, OpenRouter, OpenAI and Anthropic all expose that shape, so one
 * 100-line client covers every provider and there is no SDK to keep in step.
 */
export interface LlmConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** USD per million tokens [input, output]. Only used for the cost figure in evals. */
  price: [number, number];
}

// Default model per provider. Providers retire model names (Groq's llama-3.3-70b-versatile started
// returning 404 on the live site), so GENIE_MODEL overrides the default without a code change.
// Prices are approximate USD per 1M tokens for the eval's cost column; set LLM_PRICE_IN / LLM_PRICE_OUT to be exact.
const PROVIDERS: { env: string[]; provider: string; baseUrl: string; model: string; price: [number, number] }[] = [
  { env: ["ANTHROPIC_API_KEY"], provider: "anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-5-6", price: [3, 15] },
  { env: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"], provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite", price: [0.3, 2.5] },
  { env: ["GROQ_API_KEY"], provider: "groq", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", price: [0.15, 0.6] },
  { env: ["OPENROUTER_API_KEY"], provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash", price: [0.3, 2.5] },
  { env: ["OPENAI_API_KEY"], provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini", price: [0.4, 1.6] },
];

export function llmConfig(): LlmConfig | null {
  const env = process.env;
  if (env.GENIE_ENGINE === "planner") return null;
  const priceOverride: [number, number] | null =
    env.LLM_PRICE_IN && env.LLM_PRICE_OUT ? [Number(env.LLM_PRICE_IN), Number(env.LLM_PRICE_OUT)] : null;
  if (env.LLM_API_KEY && env.LLM_BASE_URL && env.GENIE_MODEL) {
    return { provider: "custom", baseUrl: env.LLM_BASE_URL.replace(/\/$/, ""), apiKey: env.LLM_API_KEY, model: env.GENIE_MODEL, price: priceOverride ?? [0, 0] };
  }
  for (const p of PROVIDERS) {
    const key = p.env.map((k) => env[k]).find(Boolean);
    if (key) return { provider: p.provider, baseUrl: p.baseUrl, apiKey: key, model: env.GENIE_MODEL || p.model, price: priceOverride ?? p.price };
  }
  return null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface ChatTool {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}

export interface ChatResult {
  content: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  usage: { input: number; output: number };
}

/** Some providers reject JSON-Schema keywords they do not know. Keep the portable subset. */
export function portableSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(portableSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: any = {};
  for (const [k, v] of Object.entries(schema)) {
    if (["$schema", "additionalProperties", "exclusiveMinimum", "exclusiveMaximum", "default", "propertyNames"].includes(k)) continue;
    out[k] = k === "properties" ? Object.fromEntries(Object.entries(v as object).map(([n, s]) => [n, portableSchema(s)])) : portableSchema(v);
  }
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

export async function streamChat(
  cfg: LlmConfig,
  messages: ChatMessage[],
  tools: ChatTool[],
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const request = (withUsage: boolean) =>
    fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      // A stalled provider must not hold the request open: the planner takes over after 25 s.
      signal: signal ?? AbortSignal.timeout(25_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        tools: tools.length ? tools : undefined,
        tool_choice: tools.length ? "auto" : undefined,
        temperature: 0.2,
        stream: true,
        ...(withUsage ? { stream_options: { include_usage: true } } : {}),
      }),
    });

  let res = await request(true);
  if (res.status === 400) res = await request(false); // a provider that does not know stream_options
  if (res.status === 429) {
    // Free tiers throttle per minute. A short wait is worth one retry; a long one is the planner's job.
    const wait = Number(res.headers.get("retry-after"));
    if (Number.isFinite(wait) && wait > 0 && wait <= 6) {
      await new Promise((r) => setTimeout(r, wait * 1000 + 250));
      res = await request(true);
    }
  }
  if (!res.ok || !res.body) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`LLM ${cfg.provider} responded ${res.status}: ${detail}`);
  }

  const out: ChatResult = { content: "", toolCalls: [], usage: { input: 0, output: 0 } };
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let chunk: any;
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue;
      }
      if (chunk.usage) out.usage = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        out.content += delta.content;
        onText(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? calls.size;
        const cur = calls.get(i) ?? { id: "", name: "", arguments: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.arguments += tc.function.arguments;
        calls.set(i, cur);
      }
    }
  }
  out.toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => ({ ...c, id: c.id || `call_${i}` }));
  return out;
}
