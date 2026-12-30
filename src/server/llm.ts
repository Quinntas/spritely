/** One streaming call for every provider. Text in, pictures in, text out as it is written. */
import Anthropic from "@anthropic-ai/sdk";
import type { Effort, ModelInfo } from "../shared/models.ts";
import { effortsFor } from "../shared/models.ts";
import type { Access } from "./credentials.ts";

export type Part = { type: "text"; text: string } | { type: "image"; png: Uint8Array };

export interface Ask {
  model: string;
  effort?: Effort;
  system: string;
  parts: Part[];
  signal: AbortSignal;
}

export type FailureKind = "limit" | "auth" | "busy" | "images" | "other";

export class LlmError extends Error {
  constructor(readonly kind: FailureKind, message: string, readonly retryAfterMs?: number) {
    super(message);
  }
}

const base64 = (png: Uint8Array) => Buffer.from(png).toString("base64");

const UNITS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
/** "Try again in 2 hours 5 minutes", or "at 3:45 PM". */
export const waitFrom = (text: string, now = new Date()): number | undefined => {
  const after = /(?:again|reset(?:s|ting)?)\s+(?:in|at|after)\s+(.{1,60})/i.exec(text);
  if (!after) return undefined;
  const parts = [...after[1].matchAll(/(\d+)\s*(d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)(?![a-z])/gi)];
  if (parts.length) return parts.reduce((n, [, count, unit]) => n + Number(count) * UNITS[unit[0].toLowerCase()], 0);
  const clock = /^(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(after[1]);
  if (!clock) return undefined;
  const at = new Date(now);
  at.setHours((Number(clock[1]) % (clock[3] ? 12 : 24)) + (/pm/i.test(clock[3] ?? "") ? 12 : 0), Number(clock[2]), 0, 0);
  /* only the minute is named: it is over before one asks again, and just after it the service may still be a moment late */
  const wait = at.getTime() + 60_000 - now.getTime();
  return wait > 0 ? wait : wait > -30 * 60_000 ? 60_000 : wait + 86_400_000;
};

/** Seconds, or a date. */
export const retryAfter = (value: string | null | undefined): number | undefined => {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
};

export const classify = (status: number | undefined, code: string, message: string, wait?: number): LlmError => {
  const text = message || code || (status ? `HTTP ${status}` : "The provider stopped answering");
  if (code === "subscription_sharing_usage_limit_exceeded")
    return new LlmError("limit", "Your ChatGPT plan's usage limit is reached. See ChatGPT → Settings → Usage.", wait);
  if (code === "subscription_sharing_user_not_eligible") return new LlmError("auth", "This ChatGPT account can't share its plan. Plus or Pro is needed.");
  if (code === "subscription_sharing_invalid_user") return new LlmError("auth", "ChatGPT rejected the connection. Connect it again under Models.");
  if (code === "insufficient_quota" || status === 402 || /credit balance|insufficient (credits|balance)/i.test(text)) return new LlmError("other", text);
  if (status === 429 || code === "rate_limit_error" || code === "rate_limit_exceeded") return new LlmError("limit", text, wait);
  if (status === 401 || status === 403) return new LlmError("auth", `The provider refused the key: ${text}`);
  if (status === 529 || (status !== undefined && status >= 500) || code === "overloaded_error" || code === "server_error" || code === "subscription_sharing_usage_unavailable")
    return new LlmError("busy", text, wait);
  if (status !== undefined && status >= 400 && status < 500 && /image|vision|multimodal|modalit/i.test(text)) return new LlmError("images", text);
  return new LlmError("other", text);
};

/** Reads server-sent events; yields the `data` of each. */
export async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let rest = "";
  const parse = (block: string): any => {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return undefined;
    try { return JSON.parse(data); } catch { return undefined; }
  };
  for await (const chunk of body) {
    rest += decoder.decode(chunk, { stream: true });
    let end = /\r?\n\r?\n/.exec(rest);
    while (end) {
      const event = parse(rest.slice(0, end.index));
      rest = rest.slice(end.index + end[0].length);
      if (event) yield event;
      end = /\r?\n\r?\n/.exec(rest);
    }
  }
  const last = parse(rest);
  if (last) yield last;
}

const request = async (url: string, access: Access, body: unknown, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> => {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...(access.token ? { authorization: `Bearer ${access.token}` } : {}) },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new LlmError(
      access.provider === "ollama" ? "other" : "busy",
      access.provider === "ollama" ? "Ollama isn't running on this computer. Start it and try again." : `Could not reach ${new URL(url).host}`,
    );
  }
  if (response.ok && response.body) return response.body;
  const text = await response.text();
  let code = "";
  let message = text.slice(0, 400);
  try {
    const parsed = JSON.parse(text);
    const error = Array.isArray(parsed) ? parsed[0]?.error : (parsed.error ?? parsed);
    code = String(error?.code ?? error?.type ?? "");
    message = String(typeof error === "string" ? error : (error?.message ?? parsed.detail ?? message));
  } catch { /* keep the raw text */ }
  throw classify(response.status, code, message, retryAfter(response.headers.get("retry-after")));
};

async function* viaAnthropic(access: Access, ask: Ask): AsyncGenerator<string> {
  const client = new Anthropic({ apiKey: access.token ?? "", baseURL: access.url, maxRetries: 0 });
  const effort = ask.effort && effortsFor("anthropic", ask.model).includes(ask.effort) ? ask.effort : undefined;
  try {
    const stream = client.messages.stream(
      {
        model: ask.model,
        max_tokens: 64000,
        ...(effortsFor("anthropic", ask.model).length ? { thinking: { type: "adaptive" as const } } : {}),
        ...(effort ? { output_config: { effort } } : {}),
        system: [{ type: "text", text: ask.system, cache_control: { type: "ephemeral" } }],
        messages: [{
          role: "user",
          content: ask.parts.map((p) =>
            p.type === "text"
              ? { type: "text" as const, text: p.text }
              : { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: base64(p.png) } }),
        }],
      },
      { signal: ask.signal },
    );
    for await (const event of stream)
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") yield event.delta.text;
    const message = await stream.finalMessage();
    if (message.stop_reason === "refusal") throw new LlmError("other", "Claude declined this request.");
    if (message.stop_reason === "max_tokens") throw new LlmError("other", "The drawing was too long for one answer. Ask for fewer frames at a time.");
  } catch (error) {
    if (error instanceof LlmError || ask.signal.aborted) throw error;
    if (error instanceof Anthropic.APIConnectionError) throw new LlmError("busy", "Could not reach Anthropic");
    if (error instanceof Anthropic.APIError) {
      const inner = (error.error as { error?: { type?: string; message?: string } } | undefined)?.error;
      throw classify(error.status, inner?.type ?? "", inner?.message ?? error.message, retryAfter(error.headers?.get("retry-after")));
    }
    throw error;
  }
}

/** ChatGPT plan tokens go to the Responses API with `store: false`, streamed, without sampling or token limits. */
async function* viaResponses(access: Access, ask: Ask): AsyncGenerator<string> {
  const body = await request(`${access.url}/responses`, access, {
    model: ask.model,
    instructions: ask.system,
    input: [{
      role: "user",
      content: ask.parts.map((p) => (p.type === "text" ? { type: "input_text", text: p.text } : { type: "input_image", image_url: `data:image/png;base64,${base64(p.png)}` })),
    }],
    ...(ask.effort ? { reasoning: { effort: ask.effort } } : {}),
    store: false,
    stream: true,
  }, ask.signal);
  for await (const event of events(body)) {
    switch (event.type) {
      case "response.output_text.delta":
        yield String(event.delta ?? "");
        break;
      case "response.completed":
        return;
      case "response.incomplete":
        throw new LlmError("other", `The answer was cut off (${event.response?.incomplete_details?.reason ?? "unknown reason"})`);
      case "response.failed":
      case "error": {
        const e = event.response?.error ?? event.error ?? event;
        throw classify(undefined, String(e?.code ?? ""), String(e?.message ?? ""));
      }
    }
  }
  throw new LlmError("busy", "The connection ended before the drawing was finished");
}

async function* viaChat(access: Access, ask: Ask): AsyncGenerator<string> {
  const pictures = ask.parts.some((p) => p.type === "image");
  const body = await request(`${access.url}/chat/completions`, access, {
    model: ask.model,
    stream: true,
    messages: [
      { role: "system", content: ask.system },
      {
        role: "user",
        content: pictures
          ? ask.parts.map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: `data:image/png;base64,${base64(p.png)}` } }))
          : ask.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n\n"),
      },
    ],
    ...(ask.effort ? (access.provider === "openrouter" ? { reasoning: { effort: ask.effort } } : { reasoning_effort: ask.effort }) : {}),
  }, ask.signal);
  let finished = false;
  for await (const event of events(body)) {
    if (event.error) throw classify(Number(event.error.code) || undefined, String(event.error.type ?? event.error.code ?? ""), String(event.error.message ?? event.error));
    const choice = event.choices?.[0];
    if (typeof choice?.delta?.content === "string" && choice.delta.content) yield choice.delta.content;
    if (choice?.finish_reason) finished = true;
    if (choice?.finish_reason === "length") throw new LlmError("other", "The drawing was too long for one answer. Ask for fewer frames at a time.");
  }
  if (!finished) throw new LlmError("busy", "The connection ended before the drawing was finished");
}

export const streamText = (access: Access, ask: Ask): AsyncGenerator<string> => {
  const clean = ask.effort && !effortsFor(access.provider, ask.model).includes(ask.effort) ? { ...ask, effort: undefined } : ask;
  if (access.provider === "anthropic") return viaAnthropic(access, clean);
  if (access.provider === "chatgpt") return viaResponses(access, clean);
  return viaChat(access, clean);
};

/** The models this account can use. */
export const readModels = async (access: Access): Promise<ModelInfo[]> => {
  if (access.provider === "anthropic") {
    const client = new Anthropic({ apiKey: access.token ?? "", baseURL: access.url, maxRetries: 0, timeout: 20_000 });
    try {
      const out: ModelInfo[] = [];
      for await (const model of client.models.list()) out.push({ id: model.id, label: model.display_name });
      return out;
    } catch (error) {
      if (error instanceof Anthropic.APIError) throw classify(error.status, "", error.message);
      throw error;
    }
  }
  let response: Response;
  try {
    response = await fetch(`${access.url}/models`, { headers: access.token ? { authorization: `Bearer ${access.token}` } : {}, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new LlmError("busy", access.provider === "ollama" ? "Ollama isn't running on this computer. Start it and try again." : `Could not reach ${new URL(access.url).host}`);
  }
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) throw classify(response.status, String(body?.error?.code ?? ""), String(body?.error?.message ?? body?.detail ?? ""));
  /* ChatGPT plan tokens list `models` with slugs, everybody else `data` with ids. */
  if (Array.isArray(body.models))
    return body.models.filter((x: any) => !x.visibility || x.visibility === "list").map((x: any) => ({ id: String(x.slug ?? x.id ?? x.name), label: String(x.display_name ?? x.slug ?? x.id ?? x.name) }));
  return (body.data ?? [])
    .map((x: any) => ({ id: String(x.id).replace(/^models\//, ""), label: String(x.name ?? x.display_name ?? x.id).replace(/^models\//, "") }))
    .filter((x: ModelInfo) => !/embed|whisper|tts|dall|image|audio|moderation|realtime|transcri|rerank|sora|veo|imagen/i.test(x.id));
};
