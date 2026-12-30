/**
 * What draws. Sprite Forge has an image model paint and reads the paintings back
 * into pixels, with the Codex, Antigravity or Claude Code of this computer; its
 * models are named with their agent, such as "codex/gpt-6.3-astra". All others
 * are language models that write the pixels themselves: your own API key, a local
 * model, or a ChatGPT Plus/Pro plan through "Sign in with ChatGPT".
 */
export const PROVIDERS = [
  "forge",
  "chatgpt", "openai", "anthropic", "gemini", "openrouter", "opencode-go", "ollama", "openai-compatible",
] as const;
export type ProviderId = (typeof PROVIDERS)[number];
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  forge: "Sprite Forge",
  chatgpt: "ChatGPT plan",
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  "opencode-go": "OpenCode Go",
  ollama: "Ollama",
  "openai-compatible": "OpenAI-compatible",
};

export const PROVIDER_NOTES: Record<ProviderId, string> = {
  forge: "Works with the Codex, Antigravity or Claude Code on this computer",
  chatgpt: "Uses your Plus or Pro subscription. No key needed.",
  openai: "API key from platform.openai.com",
  anthropic: "API key from platform.claude.com",
  gemini: "API key from Google AI Studio",
  openrouter: "Sign in, or paste a key",
  "opencode-go": "Uses your OpenCode Go subscription key",
  ollama: "Runs on this computer, free",
  "openai-compatible": "Any server that speaks the chat completions API",
};

export const DEFAULT_URLS: Partial<Record<ProviderId, string>> = {
  chatgpt: "https://api.openai.com/v1",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
  "opencode-go": "https://opencode.ai/inference/go/openai/v1",
  ollama: "http://127.0.0.1:11434/v1",
};

export interface ModelInfo { id: string; label: string }
const m = (id: string, label: string): ModelInfo => ({ id, label });

/** Suggestions; the live list of the account replaces them once it was read. */
export const PROVIDER_MODELS: Record<ProviderId, ModelInfo[]> = {
  forge: [m("codex/gpt-6.3-astra", "Codex, GPT-6.3 Astra")],
  chatgpt: [m("gpt-6.3-astra", "GPT-6.3 Astra"), m("gpt-6.2-astra", "GPT-6.2 Astra"), m("gpt-6.2-sol", "GPT-6.2 Sol"), m("gpt-6.1-sol", "GPT-6.1 Sol"), m("gpt-6.1-terra", "GPT-6.1 Terra")],
  openai: [m("gpt-6.3-astra", "GPT-6.3 Astra"), m("gpt-6.2-astra", "GPT-6.2 Astra"), m("gpt-6.2-sol", "GPT-6.2 Sol"), m("gpt-6.1-sol", "GPT-6.1 Sol"), m("gpt-6.1-terra", "GPT-6.1 Terra")],
  anthropic: [m("claude-opus-5-6", "Claude Opus 5.6"), m("claude-fable-5-2", "Claude Fable 5.2"), m("claude-sonnet-5-6", "Claude Sonnet 5.6"), m("claude-haiku-5-5", "Claude Haiku 5.5")],
  gemini: [m("gemini-4-carbon", "Gemini 4 Carbon"), m("gemini-4-neon", "Gemini 4 Neon"), m("gemini-4-hydrogen", "Gemini 4 Hydrogen"), m("gemini-3.8-flash", "Gemini 3.8 Flash")],
  openrouter: [
    m("openai/gpt-6.3-astra", "GPT-6.3 Astra"), m("anthropic/claude-opus-5.6", "Claude Opus 5.6"), m("google/gemini-4-neon", "Gemini 4 Neon"),
    m("google/gemini-4-carbon", "Gemini 4 Carbon"), m("moonshotai/kimi-k3.1-pro", "Kimi K3.1 Pro"), m("x-ai/grok-4.7", "Grok 4.7"),
  ],
  "opencode-go": [m("kimi-k3.1-pro", "Kimi K3.1 Pro"), m("kimi-k3", "Kimi K3"), m("grok-4.7", "Grok 4.7"), m("glm-5.3", "GLM-5.3"), m("gemini-4-argon", "Gemini 4 Argon")],
  ollama: [m("gemma4:31b", "Gemma 4 31B"), m("qwen3.8:27b", "Qwen3.8 27B"), m("gemma4:12b", "Gemma 4 12B")],
  "openai-compatible": [],
};

/* Antigravity has the level in the name of the model */
const AGENT_PROVIDER: Record<string, ProviderId> = { codex: "openai", claude: "anthropic" };

/** Reasoning levels a model takes; empty hides the control. */
export const effortsFor = (provider: ProviderId, model: string): Effort[] => {
  const bare = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  const claude = /^claude-([a-z]+)-(\d+)(?:[-.](\d)(?!\d))?/.exec(bare);
  const version = claude ? Number(claude[2]) + Number(claude[3] ?? 0) / 10 : 0;
  const openai = /^(gpt-([5-9]|\d{2,})|o\d)/.test(bare);
  const gemini = /^gemini-([3-9]|\d{2,})/.test(bare);
  switch (provider === "forge" ? AGENT_PROVIDER[model.slice(0, model.indexOf("/"))] : provider) {
    case "anthropic":
      if (version >= 4.7 || (claude?.[1] === "haiku" && version >= 5)) return ["low", "medium", "high", "xhigh", "max"];
      return version >= 4.6 ? ["low", "medium", "high", "max"] : [];
    case "openai":
    case "chatgpt":
      return openai ? ["low", "medium", "high", "xhigh"] : [];
    case "gemini":
      return gemini ? ["low", "medium", "high"] : [];
    case "openrouter":
      return claude || openai || gemini ? ["low", "medium", "high"] : [];
    case "ollama":
      return bare.startsWith("gpt-oss") ? ["low", "medium", "high"] : [];
    default:
      return [];
  }
};

/** Drawings that may run at the same time through one connection. */
export const MAX_PARALLEL = 10;
/** A model on this computer has one graphics card to itself. */
export const usualParallel = (provider: ProviderId): number => (provider === "ollama" ? 1 : 3);

/** How a drawing is signed: with the model, and with Sprite Forge when that painted it. */
export const signature = (provider: ProviderId, model: string): string => (provider === "forge" ? `${PROVIDER_LABELS.forge} (${model})` : model);

export const modelLabel = (provider: ProviderId, id: string): string =>
  PROVIDER_MODELS[provider]?.find((x) => x.id === id)?.label ?? id;
