/**
 * The coding agents Sprite Forge can work with: how each is started so that it stays in the folder of its drawing, and
 * how to follow what it does. Each is the program its maker published, unchanged, started through the interface it has
 * for that, and signed in by the person through its own sign-in: nothing here reads, keeps or passes on a sign-in.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentId, AgentState } from "../shared/types.ts";
import { waitFrom } from "./llm.ts";

const WINDOWS = process.platform === "win32";
export const slashed = (path: string): string => path.replaceAll("\\", "/");

/** What one learns while an agent works. */
export interface Hearing {
  thread: (id: string) => void;
  said: (text: string) => void;
  /** A picture was begun, or came back. */
  painting: () => void;
  painted: () => void;
  /** A command ended, so the folder may hold something new. */
  worked: () => void;
  failed: (message: string, waitMs?: number) => void;
  ended: () => void;
}

export interface Assignment {
  model: string;
  effort: string;
  /** An earlier conversation to go on with. */
  thread?: string;
  prompt: string;
  python: string;
  /** Folders it has to read: Sprite Forge's own first, then what Python is made of. */
  readable: string[];
  /** The shell its commands go through. */
  shell: "Bash" | "PowerShell";
  /** Where to write what it is permitted to do; it can't reach this file itself. */
  settings: string;
}

export interface Agent {
  id: AgentId;
  label: string;
  /** Has an image generator of its own. */
  paints: boolean;
  /** Where its installer puts it, when that isn't on the PATH. */
  folders: string[];
  signIn: string;
  ask: string[];
  read: (ok: boolean, text: string) => { state: AgentState; plan: boolean };
  start: (a: Assignment) => { args: string[]; stdin: string; env?: Record<string, string> };
  /** Makes a listener for one run, which gets each event as it is printed. */
  listen: (on: Hearing) => (event: any) => void;
}

/** Several drawings share the file: it is written only when it changes, so that none reads half of it. */
const permit = (file: string, content: string): void => { if (!existsSync(file) || readFileSync(file, "utf8") !== content) writeFileSync(file, content); };

const home = homedir();
const local = process.env.LOCALAPPDATA ?? join(home, "AppData/Local");
const text = (v: unknown): string => (typeof v === "string" ? v : "");

const codex: Agent = {
  id: "codex", label: "Codex", paints: true,
  folders: WINDOWS ? [join(local, "Programs/OpenAI/Codex/bin")] : ["/Applications/Codex.app/Contents/Resources"],
  signIn: "codex login",
  ask: ["login", "status"],
  read: (ok, said) => (ok && /logged in/i.test(said) ? { state: "ready", plan: /chatgpt/i.test(said) } : { state: "signed-out", plan: false }),
  start: ({ model, effort, thread, prompt }) => ({
    args: [
      "exec", ...(thread ? ["resume"] : []), "--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
      ...[
        "sandbox_mode=workspace-write", "sandbox_workspace_write.network_access=false", ...(WINDOWS ? ["windows.sandbox=unelevated"] : []),
        "approval_policy=never", "web_search=disabled", `model_reasoning_effort=${effort}`,
      ].flatMap((s) => ["-c", s]),
      "-m", model, ...(thread ? [thread] : []), "-",
    ],
    stdin: prompt,
  }),
  listen: (on) => (e) => {
    const item = e.item ?? {};
    if (e.type === "thread.started") on.thread(text(e.thread_id));
    else if (e.type === "error") on.failed(text(e.message));
    else if (e.type === "turn.failed") on.failed(text(e.error?.message));
    else if (e.type === "turn.completed") on.ended();
    else if (e.type === "item.started" && item.tool === "image_generation") on.painting();
    else if (e.type === "item.completed" && item.tool === "image_generation") on.painted();
    else if (e.type === "item.completed" && item.type === "agent_message") on.said(text(item.text));
    else if (e.type === "item.completed" && item.type === "command_execution") on.worked();
  },
};

/** Every way Claude Code is started here: nothing of the person's own set-up, and nobody there to ask. */
const CLAUDE = ["-p", "--output-format", "stream-json", "--verbose", "--restricted", "--strict-mcp-config", "--no-chrome", "--disable-slash-commands", "--permission-mode", "dontAsk", "--permission-prompts", "none"];
const claudeProblem = (e: any, on: Hearing): boolean => {
  if (e.type === "rate_limit_event" && e.rate_limit_info?.status === "rejected") {
    const until = Number(e.rate_limit_info.resetsAt) * 1000;
    on.failed("Claude Code has reached its usage limit.", until > Date.now() ? until - Date.now() : undefined);
    return true;
  }
  if (e.type !== "result") return false;
  if (e.is_error) on.failed(text(e.result) || (Array.isArray(e.errors) ? e.errors.join(" ") : "") || text(e.subtype));
  else on.ended();
  return true;
};

const claude: Agent = {
  id: "claude", label: "Claude Code", paints: false,
  folders: [join(home, ".local/bin"), join(home, ".claude/local")],
  signIn: "claude auth login",
  ask: ["auth", "status"],
  read: (_ok, said) => {
    try {
      const s = JSON.parse(said.slice(said.indexOf("{"), said.lastIndexOf("}") + 1));
      return { state: s.loggedIn ? "ready" : "signed-out", plan: !!s.loggedIn && s.authMethod === "claude.ai" };
    } catch { return { state: "signed-out", plan: false }; }
  },
  /* it has no sandbox of its own on every system: its file tools stay in this folder, and the one program it may run is Python */
  start: ({ model, effort, thread, prompt, python, readable, shell, settings }) => {
    /* in a file, since the quotes would not survive the .cmd that npm starts it through */
    permit(settings, JSON.stringify({ permissions: { allow: [shell === "Bash" ? `Bash("${python}" *)` : `PowerShell(& "${python}" *)`] } }));
    return {
      args: [
        ...CLAUDE, "--settings", settings, "--tools", `${shell},Read,Write,Edit,Glob,Grep`, "--allowedTools", "Read", "Glob", "Grep", "Edit(./**)", "Write(./**)",
        "--add-dir", ...readable.slice(0, 1), "--model", model, "--effort", effort, ...(thread ? ["--resume", thread] : []),
      ],
      stdin: prompt,
      env: { BASH_DEFAULT_TIMEOUT_MS: "600000", BASH_MAX_TIMEOUT_MS: "600000" },
    };
  },
  listen: (on) => (e) => {
    if (e.type === "system" && e.subtype === "init") return on.thread(text(e.session_id));
    if (claudeProblem(e, on)) return;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "assistant") for (const c of content) {
      if (c.type === "text") on.said(text(c.text));
      else if (c.type === "tool_use" && /cli_media\.py"?\s+image/.test(text(c.input?.command))) on.painting();
    }
    if (e.type === "user") for (const c of content) if (c.type === "tool_result") { on.painted(); on.worked(); }
  },
};

const agy: Agent = {
  id: "agy", label: "Antigravity", paints: true,
  folders: WINDOWS ? [join(local, "agy/bin")] : [join(home, ".local/bin")],
  signIn: "agy",
  /* it has no status command; it lists its models only to someone who is signed in */
  ask: ["models"],
  read: (ok, said) => (ok && /^[\w.-]+\t/m.test(said) ? { state: "ready", plan: true } : { state: "signed-out", plan: false }),
  start: ({ model, thread, prompt, readable, settings }) => {
    /* commands run in its sandbox, which sees this folder, and to read: these */
    permit(settings, JSON.stringify({ permissions: { allow: [...readable, BRAIN].map((r) => `read_file(${slashed(r)})`) } }));
    return {
      args: ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", "auto", "--sandbox", "--disable-slash-commands", "--settings", settings, "--model", model, ...(thread ? ["--conversation", thread] : [])],
      stdin: `${JSON.stringify({ event: "user", message: { role: "user", content: prompt } })}\n`,
    };
  },
  listen: (on) => {
    let spoken = { step: -1, words: "" };
    return (e) => {
      if (e.event === "init") return on.thread(text(e.conversation_id ?? e.init?.conversation_id));
      if (e.event === "result") {
        const r = e.result ?? {};
        if (r.status === "SUCCESS") { /* the response is all it said on the way, once more */ if (r.response && !spoken.words.trim()) on.said(text(r.response)); on.ended(); } else on.failed(text(r.error) || `Antigravity stopped (${text(r.finished_reason) || text(r.status)}).`);
        return;
      }
      const s = e.step_update;
      if (!s) return;
      const paints = s.step_type === "subagent" || s.tool_name === "invoke_subagent" || s.tool_name === "generate_image";
      if (paints && s.state === "ACTIVE") on.painting();
      else if (paints && s.state === "DONE") on.painted();
      else if (s.step_type === "tool" && s.state === "DONE") on.worked();
      else if (s.step_type === "agent_response") {
        if (spoken.step !== s.step_index) spoken = { step: s.step_index, words: "" };
        spoken.words += text(s.text_delta);
        if (s.state === "DONE" && spoken.words.trim()) on.said(spoken.words);
      }
    };
  },
};
const BRAIN = join(home, ".gemini/antigravity-cli/brain");

export const AGENTS: readonly Agent[] = [codex, agy, claude];
export const agentOf = (id: string): Agent => AGENTS.find((a) => a.id === id) ?? codex;

/* ---- Claude Code as a model that writes the pixels ---- */

/** The same requests other language models get, through the person's own Claude Code; no tools at all. */
export const writeArgs = (model: string, effort: string | undefined): string[] => [
  ...CLAUDE, "--input-format", "stream-json", "--include-partial-messages", "--no-session-persistence", "--tools", "", "--system-prompt-file", "system.txt", "--model", model, ...(effort ? ["--effort", effort] : []),
];
/** Text as it is written; undefined for everything else. */
export const writtenBy = (e: any, on: Pick<Hearing, "failed" | "ended">): string | undefined => {
  if (e.type === "stream_event" && e.event?.type === "content_block_delta" && e.event.delta?.type === "text_delta") return text(e.event.delta.text);
  claudeProblem(e, on as Hearing);
  return undefined;
};

/* ---- what they may know of the surroundings ---- */

const KEYS = /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY|CODEX_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|XAI_API_KEY|ARK_API_KEY|FAL_KEY)$/i;
const SESSION = /^(CLAUDECODE|CLAUDE_|CODEX_|AGY_|ANTIGRAVITY_|SPRITELY_|PORT$)/i;
const NEEDED = /^(CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_GIT_BASH_PATH|CLAUDE_CODE_USE_\w+|CODEX_HOME|AGY_HOME)$/i;
/**
 * Without API keys, so that the sign-in is used and nothing is billed by surprise, and without the marks of an agent this
 * program was itself started by. Claude Code keeps its own keys: Anthropic wants every way to sign in left as it is.
 */
export const cleanEnv = (PATH: string, agent?: AgentId): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !/^path$/i.test(e[0]) && (!KEYS.test(e[0]) || (agent === "claude" && /^ANTHROPIC_/i.test(e[0]))) && (!SESSION.test(e[0]) || NEEDED.test(e[0])))),
  PATH, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1",
});

/* ---- failures, in words that say what to do ---- */

export const sortFailure = (agent: Agent, message: string, waitMs?: number): { kind: "limit" | "auth" | "other"; text: string; wait?: number } => {
  const said = message.replace(/\s+/g, " ").trim().slice(0, 400);
  if (waitMs !== undefined || /usage limit|session limit|weekly limit|rate.?limit|quota|too many requests|resource.?exhausted|out of credits|\b429\b/i.test(said)) return { kind: "limit", text: said, wait: waitMs ?? waitFrom(said) };
  if (/not (logged|signed) in|(log|sign) ?in (again|required)|please (run|sign|log)|unauthori[sz]ed|unauthenticated|\b401\b|refresh token|token (has )?expired/i.test(said))
    return { kind: "auth", text: `${agent.label} is signed out. Run “${agent.signIn}” in a terminal, then try again.` };
  return { kind: "other", text: said || `${agent.label} stopped without saying why.` };
};
