/**
 * Sprite Forge: a coding agent of the person's own (Codex, Antigravity or Claude Code, as signed in on this computer)
 * directs, an image model paints, and the tools of Agent Sprite Forge read the paintings back into pixels. Claude Code
 * has no image model: Codex or Antigravity paints for it, and where neither can it writes the pixels itself.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { effortsFor, type ModelInfo, PROVIDER_MODELS } from "../shared/models.ts";
import type { AgentId, AgentState, ForgeStatus, ModelChoice } from "../shared/types.ts";
import { type Agent, agentOf, AGENTS, cleanEnv, type Hearing, slashed, sortFailure, writeArgs, writtenBy } from "./agents.ts";
import { DATA_DIR } from "./db.ts";
import { type Ask, LlmError } from "./llm.ts";

const WINDOWS = process.platform === "win32";
/** The skills, their tools, and the director's brief; the desktop app brings them along. */
const HOME = resolve(process.env.SPRITELY_FORGE ?? join(import.meta.dir, "../../forge"));
const BASE = join(DATA_DIR, "forge");
const RUNS = join(BASE, "runs");
/** Which agents may be used, such as "codex,claude"; "none" switches Sprite Forge off. */
const ALLOWED = process.env.SPRITELY_AGENTS?.split(",").map((a) => a.trim());
const OFF = !!ALLOWED && !AGENTS.some((a) => ALLOWED.includes(a.id));
/** A drawing that takes longer than this hangs. */
const LONGEST = 60 * 60_000;

/* ---- finding the agents and Python ---- */

/* an app started from the Finder or a menu doesn't have the PATH of the terminal */
let widened: Promise<string> | undefined;
const searchPath = (): Promise<string> => (widened ??= (async () => {
  const own = (process.env.PATH ?? process.env.Path ?? "").split(WINDOWS ? ";" : ":");
  let shell: string[] = [];
  if (!WINDOWS && process.env.SPRITELY_DESKTOP && process.env.SHELL) {
    const said = await quick([process.env.SHELL, "-ilc", 'printf "\\n%s\\n" "PATH=$PATH"'], process.env.PATH ?? "", 5000);
    shell = /^PATH=(.+)$/m.exec(said.text)?.[1].split(":") ?? [];
  }
  const usual = WINDOWS ? [join(process.env.APPDATA ?? "", "npm")] : [join(homedir(), ".local/bin"), join(homedir(), ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  return [...new Set([...own, ...shell, ...AGENTS.flatMap((a) => a.folders), ...usual])].filter(Boolean).join(WINDOWS ? ";" : ":");
})());

const quick = async (cmd: string[], PATH: string, timeout = 20_000, agent?: AgentId): Promise<{ ok: boolean; text: string }> => {
  try {
    const child = Bun.spawn(cmd, { env: cleanEnv(PATH, agent), cwd: DATA_DIR, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout, windowsHide: true });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { ok: (await child.exited) === 0, text: `${out}\n${err}`.trim() };
  } catch (error) { return { ok: false, text: String(error) }; }
};

const PROBE = "import sys, venv, ensurepip; print('python', *sys.version_info[:2])";
const findPythons = async (PATH: string): Promise<string[][]> => {
  const own = process.env.SPRITELY_PYTHON;
  const names = own ? [[own]] : [["python3"], ["python"], ...(WINDOWS ? [["py", "-3"]] : [])];
  const found = await Promise.all(names.map(async ([program, ...more]) => {
    const path = own ?? Bun.which(program, { PATH });
    if (!path) return [];
    const said = /python (\d+) (\d+)/.exec((await quick([path, ...more, "-c", PROBE], PATH)).text);
    return said && Number(said[1]) === 3 && Number(said[2]) >= 10 ? [[path, ...more]] : [];
  }));
  return found.flat();
};

interface Found { agent: Agent; program: string; state: AgentState; plan: boolean; said: string }
interface Tools { found: Found[]; pythons: string[][]; PATH: string }
let tools: Tools | undefined;
let checking: Promise<ForgeStatus> | undefined;

const look = async (): Promise<ForgeStatus> => {
  if (OFF || !existsSync(join(HOME, "DIRECTOR.md"))) return { agents: [], python: false, ready: false, plan: false, off: true };
  const PATH = await searchPath();
  const wanted = AGENTS.filter((a) => !ALLOWED || ALLOWED.includes(a.id));
  const [found, pythons] = await Promise.all([
    Promise.all(wanted.map(async (agent): Promise<Found> => {
      const own = process.env[`SPRITELY_${agent.id.toUpperCase()}`];
      const program = own ? (existsSync(own) ? own : "") : (Bun.which(agent.id, { PATH }) ?? "");
      if (!program) return { agent, program, state: "missing", plan: false, said: "" };
      const { ok, text } = await quick([program, ...agent.ask], PATH, undefined, agent.id);
      return { agent, program, said: text, ...agent.read(ok, text) };
    })),
    findPythons(PATH),
  ]);
  tools = { found, pythons, PATH };
  const able = found.filter((f) => f.state === "ready" && (pythons.length > 0 || f.agent.id === "claude"));
  return {
    agents: found.map(({ agent, state, plan }) => ({ id: agent.id, label: agent.label, state, plan, signIn: agent.signIn, ...(isOut(agent.id) ? { outUntil: out.get(agent.id) } : {}) })),
    python: pythons.length > 0, off: false,
    ready: able.length > 0, plan: able.some((f) => f.plan),
  };
};
/** What is there and what is missing; asked anew each time, but only once at a time. */
export const forgeStatus = (): Promise<ForgeStatus> => (checking ??= look().finally(() => { checking = undefined; }));

/** What to do about what is missing. */
export const whatIsMissing = (s: ForgeStatus): string =>
  s.ready ? "" : s.off ? "Sprite Forge is switched off here."
    : s.agents.some((a) => a.state === "ready") ? "Install Python 3.10 or later first."
    : s.agents.some((a) => a.state === "signed-out") ? s.agents.filter((a) => a.state === "signed-out").map((a) => `${a.label} is signed out: run “${a.signIn}” in a terminal.`).join(" ")
    : "Install Codex, Antigravity or Claude Code first.";

/** "codex/gpt-6.3-astra" is a model and the agent it works in. */
export const partsOf = (model: string): { agent: Agent; model: string } => {
  const at = model.indexOf("/");
  return { agent: agentOf(model.slice(0, Math.max(0, at))), model: model.slice(at + 1) };
};

const codexModels = (): ModelInfo[] => {
  try {
    /* the list Codex itself last read for this account */
    const { models } = JSON.parse(readFileSync(join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "models_cache.json"), "utf8"));
    const list = (models as any[]).filter((m) => m.visibility === "list" && m.input_modalities?.includes("image")).map((m) => ({ id: String(m.slug), label: String(m.display_name).replace(/^GPT-([\d.]+)-/, "GPT-$1 ") }));
    if (list.length) return list;
  } catch { /* never read, or written differently by now */ }
  return PROVIDER_MODELS.openai;
};
/** The models of every agent that can work now, the best way to draw first. */
export const forgeModels = (): ModelInfo[] => {
  const able = (tools?.found ?? []).filter((f) => f.state === "ready" && (tools!.pythons.length || f.agent.id === "claude"));
  /* one that is billed by use comes last, so that it is never what is taken by default */
  const list = able.sort((a, b) => Number(b.plan) - Number(a.plan)).flatMap(({ agent, said }) => {
    const models = agent.id === "codex" ? codexModels()
      : agent.id === "claude" ? PROVIDER_MODELS.anthropic
      : [...said.matchAll(/^([\w.-]+)\t(.+)$/gm)].map(([, id, label]) => ({ id, label: label.trim() })).filter((m) => !/orchestrator/.test(m.id));
    return models.map((m) => ({ id: `${agent.id}/${m.id}`, label: `${agent.label}, ${agent.id === "claude" ? m.label.replace(/^Claude /, "") : m.label}` }));
  });
  return list.length ? list : PROVIDER_MODELS.forge;
};

const known = async (): Promise<Tools> => { if (!tools) await forgeStatus(); return tools ?? { found: [], pythons: [], PATH: "" }; };

/** Painters whose allowance is used up, and until when. */
const out = new Map<AgentId, number>();
const isOut = (id: AgentId): boolean => (out.get(id) ?? 0) > Date.now();
/** How long to leave a painter alone that didn't say when its allowance comes back. */
const UNSAID = 30 * 60_000;
/** Nobody who paints for this choice has anything left. */
export const usedUp = (choice: ModelChoice, wait = UNSAID): void => { const { agent } = partsOf(choice.model); for (const p of tools ? paintersFor(tools, agent) : []) out.set(p.id, Date.now() + wait); };
/** Somebody wants it tried again: with one painter, or with all. */
export const tryPainters = (choice?: ModelChoice): void => { if (choice) out.delete(partsOf(choice.model).agent.id); else out.clear(); };

/** Who paints when this agent directs. Its own painter is always asked: the limit is its own, too. */
const paintersFor = (t: Tools, agent: Agent): Agent[] => (t.pythons.length ? (agent.paints ? [agent] : t.found.filter((f) => f.agent.paints && f.state === "ready" && !isOut(f.agent.id)).map((f) => f.agent)) : []);
/** What a choice can do now: have it painted, make something of what is painted already, or only write the pixels like any other language model. */
export type Way = "paint" | "read" | "write";
const wayIn = (t: Tools, { model }: ModelChoice): Way => {
  const { agent } = partsOf(model);
  return agent.paints || paintersFor(t, agent).length ? "paint" : t.pythons.length ? "read" : "write";
};
export const wayOf = async (choice: ModelChoice): Promise<Way> => wayIn(await known(), choice);
/** The same as far as it is known by now, without asking the agents. */
export const paintsNow = (choice: ModelChoice): boolean => partsOf(choice.model).agent.paints || (!!tools && wayIn(tools, choice) === "paint");

/** The program of an agent that can work now, or why there is none. */
const ready = async (agent: Agent): Promise<{ t: Tools; program: string }> => {
  let t = await known();
  if (t.found.find((f) => f.agent === agent)?.state !== "ready") { await forgeStatus(); t = await known(); }
  const f = t.found.find((x) => x.agent === agent);
  if (f?.state === "ready") return { t, program: f.program };
  throw new LlmError("auth", f?.state === "signed-out" ? `${agent.label} is signed out. Run “${agent.signIn}” in a terminal, then try again.` : `${agent.label} isn't on this computer any more. Pick another model.`);
};

/* ---- the Python tools, once ---- */

interface Python { python: string; /** What it was made from, which has to be readable too. */ base: string }
let preparing: Promise<Python> | undefined;
/** Python with what the skills need, in a folder of its own. */
const preparePython = (t: Tools, say: (phase: string) => void): Promise<Python> => {
  if (process.env.SPRITELY_PYTHON) return Promise.resolve({ python: process.env.SPRITELY_PYTHON, base: join(process.env.SPRITELY_PYTHON, "../..") });
  const wanted = readFileSync(join(HOME, "requirements.txt"), "utf8");
  const dir = join(BASE, "python");
  const python = join(dir, WINDOWS ? "Scripts/python.exe" : "bin/python");
  const mark = join(dir, "ready.txt");
  const stamp = createHash("sha256").update(wanted.replace(/\r/g, "")).digest("hex");
  const [made, from] = existsSync(python) && existsSync(mark) ? readFileSync(mark, "utf8").split("\n") : [];
  if (made === stamp && from) return Promise.resolve({ python, base: from });
  say("Getting the painting tools ready, only this once");
  return (preparing ??= (async () => {
    let wrong = "";
    for (const base of t.pythons) {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(BASE, { recursive: true });
      const made = await quick([...base, "-m", "venv", dir], t.PATH, 180_000);
      const got = made.ok ? await quick([python, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary", ":all:", "-r", join(HOME, "requirements.txt")], t.PATH, 600_000) : made;
      if (got.ok) {
        const from = (await quick([python, "-c", "import sys; print(sys.base_prefix)"], t.PATH)).text.split(/\r?\n/)[0];
        writeFileSync(mark, `${stamp}\n${from}`);
        return { python, base: from };
      }
      wrong = got.text;
    }
    throw new LlmError("other", `The painting tools (numpy, Pillow, scipy) could not be installed: ${wrong.split("\n").filter((l) => l.trim()).at(-1)?.slice(0, 300) ?? "no Python was found"}`);
  })().finally(() => { preparing = undefined; }));
};

/* ---- a run ---- */

export const folderOf = (jobId: string): string => join(RUNS, jobId.replace(/[^\w-]/g, ""));
export const clearFolder = (jobId: string): void => { try { rmSync(folderOf(jobId), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still in use; swept at the next start */ } };
/** Removes what drawings left behind that nobody waits for any more. */
export const sweepFolders = (keep: ReadonlySet<string>): void => {
  if (existsSync(RUNS)) for (const id of readdirSync(RUNS)) if (!keep.has(id)) clearFolder(id);
};

const children = new Set<number>();
const stop = (pid: number): void => {
  children.delete(pid);
  /* the agent has helpers of its own, which Windows would leave running */
  if (WINDOWS) Bun.spawnSync(["taskkill", "/pid", String(pid), "/t", "/f"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
  else try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
};
process.on("exit", () => { for (const pid of [...children]) stop(pid); });
if (!WINDOWS) for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => process.exit(0));

/** An agent that outlived a server which was killed would write into the same folder as the next one. */
const stopLeftover = (file: string): void => {
  if (!existsSync(file)) return;
  const pid = Number(readFileSync(file, "utf8"));
  rmSync(file, { force: true });
  if (!Number.isInteger(pid) || pid < 2 || children.has(pid)) return;
  if (WINDOWS) {
    /* an agent installed with npm starts through cmd, which may be gone while what it started goes on */
    const query = `Get-CimInstance Win32_Process -Filter 'ProcessId=${pid} or ParentProcessId=${pid}' | Where-Object CommandLine -match 'codex|claude|agy' | ForEach-Object ProcessId`;
    const asked = Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", query], { windowsHide: true });
    for (const found of asked.stdout.toString().match(/\d+/g) ?? []) stop(Number(found));
  } else if (/codex|claude|agy/i.test(Bun.spawnSync(["ps", "-p", String(pid), "-o", "args="]).stdout.toString())) stop(pid);
};

const PAINT: Record<AgentId, (painters: Agent[], python: string) => string> = {
  codex: () => "Your own image tool (`image_gen`) paints, and it is the only painter here. It saves outside this folder; copy each picture into `work/` before you use it. Attach the reference pictures an ASF order lists, in its order, and give it the words of its `prompt.txt` as they are. No subagents.",
  agy: () => "Your own image generator (the `image-generator` subagent, or `generate_image`) paints, and it is the only painter and the only subagent here. One call makes one picture: give it the words of the order's `prompt.txt` as they are and the numbered reference pictures as files, in their order. It saves a JPEG in the folder of the conversation; copy it into `work/` before you use it. A flat key colour comes back a little off, so key it with a tolerance. Pictures have a small allowance of their own: look hard at each before you ask for the next, and when it is used up finish with the best you have.",
  claude: (painters, python) => {
    const rules = "Python is the only program you may run. Each command starts with its quoted path exactly as above and is one plain call: no `cd`, no `&&`, no pipes, no redirection. Anything else is refused; write a small script into `work/` instead. No subagents.";
    if (!painters.length) return `Nobody can paint now: the allowance of the image models is used up, and you can't paint yourself. An earlier run may have left paintings in \`work/\`. Read, place and repair those with the tools and deliver them, when they give every frame of the task. When they don't, stop at once and end with “The painter's quota is used up.”\n- ${rules}`;
    const routes = painters.map((p) => (p.id === "codex" ? "codex-cli" : "antigravity-cli"));
    return `You can't paint. ${painters.map((p) => p.label).join(" or ")} on this computer paints for you, one picture a call, about a minute each:\n\n    "${python}" "${slashed(join(HOME, "skills/generate2dmedia/scripts/cli_media.py"))}" image --route ${routes[0]} --prompt-file work/order/prompt.txt --reference work/order/1.png --reference work/order/2.png --output-dir work/paint-1 --execute\n\n  The picture is then \`work/paint-1/generated.png\`; take a new output folder every time, and add \`--allow-duplicate\` to ask for the same once more. Attach the reference pictures an ASF order lists, in its order, and give the words of its \`prompt.txt\` as they are.${routes[1] ? ` When it answers RATE_LIMIT or AUTH_REQUIRED, use \`--route ${routes[1]}\` instead.` : ""} Use no other route, and no \`route_media.py\`.\n- ${rules}`;
  },
};

export interface Order {
  jobId: string;
  choice: ModelChoice;
  /** The whole brief, for an agent that knows nothing yet. */
  prompt: (guide: string) => string;
  /** What to say to the agent that already works in this folder; without one, a new agent starts. */
  followUp?: string;
  signal: AbortSignal;
  /** Called with what it is doing now. */
  say: (phase: string) => void;
  /** Called after each command it ran, when the folder may hold something new. */
  worked: () => void;
}

/** Starts a program in a folder, hands on what it prints line by line, and makes sure that it ends. */
const follow = async (o: { program: string; args: string[]; dir: string; stdin: string; env: Record<string, string>; signal: AbortSignal; line: (event: any) => void }): Promise<{ code: number; complaint: string }> => {
  const pidFile = join(o.dir, "pid.txt");
  stopLeftover(pidFile);
  o.signal.throwIfAborted();
  const child = Bun.spawn([o.program, ...o.args], { cwd: o.dir, env: o.env, stdin: new Blob([o.stdin]), stdout: "pipe", stderr: "pipe", windowsHide: true });
  children.add(child.pid);
  writeFileSync(pidFile, String(child.pid));
  let late = false;
  const end = () => stop(child.pid);
  const clock = setTimeout(() => { late = true; end(); }, LONGEST);
  o.signal.addEventListener("abort", end, { once: true });
  const reading = (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    const hear = (line: string) => { let event: unknown; try { event = JSON.parse(line); } catch { return; } if (event && typeof event === "object") o.line(event); };
    for await (const bytes of child.stdout) {
      const lines = (rest + decoder.decode(bytes, { stream: true })).split("\n");
      rest = lines.pop()!;
      lines.forEach(hear);
    }
    hear(rest);
  })();
  try {
    const [complaint, code] = await Promise.all([new Response(child.stderr).text(), child.exited, reading]);
    o.signal.throwIfAborted();
    if (late) throw new LlmError("other", "This took longer than an hour and was stopped.");
    return { code, complaint: complaint.split("\n").filter((l) => l.trim() && !/^(warning|reading prompt)/i.test(l.trim())).slice(-3).join(" ") };
  } finally {
    clearTimeout(clock);
    o.signal.removeEventListener("abort", end);
    children.delete(child.pid);
    rmSync(pidFile, { force: true });
  }
};

const failure = (agent: Agent, message: string, wait?: number): LlmError => {
  const f = sortFailure(agent, message, wait);
  return new LlmError(f.kind, f.text, f.wait);
};

/** Sends the agent to work and returns the last thing it said. */
export const direct = async (order: Order): Promise<string> => {
  const { signal, choice } = order;
  const { agent, model } = partsOf(choice.model);
  if (!/^[\w.:-]+$/.test(model)) throw new LlmError("other", "That is not the name of a model");
  const { t, program } = await ready(agent);
  if (!t.pythons.length) { tools = undefined; throw new LlmError("auth", "Sprite Forge needs Python 3.10 or later. Install it, then try again."); }
  const { python, base } = await preparePython(t, order.say);
  signal.throwIfAborted();

  const dir = folderOf(order.jobId);
  /* a conversation belongs to the agent that had it */
  const threadFile = join(dir, `thread-${agent.id}.txt`);
  const guide = readFileSync(join(HOME, "DIRECTOR.md"), "utf8")
    .replaceAll("{painter}", () => PAINT[agent.id](paintersFor(t, agent), slashed(python)))
    .replaceAll("{skills}", slashed(join(HOME, "skills"))).replaceAll("{python}", slashed(python)).replaceAll("{deliver}", slashed(join(HOME, "deliver.py")));
  const thread = existsSync(threadFile) ? readFileSync(threadFile, "utf8").trim() : "";
  const again = !!thread && order.followUp !== undefined;
  const efforts = effortsFor("forge", choice.model);
  const job = agent.start({
    model, effort: choice.effort && efforts.includes(choice.effort) ? choice.effort : "medium", ...(again ? { thread } : {}),
    prompt: again ? order.followUp! : [order.prompt(guide), order.followUp].filter(Boolean).join("\n\n"),
    python: slashed(python), readable: [slashed(HOME), slashed(join(BASE, "python")), slashed(base)],
    shell: WINDOWS && !Bun.which("git", { PATH: t.PATH }) ? "PowerShell" : "Bash", settings: join(BASE, `${agent.id}.json`),
  });

  let last = "", pictures = 0, painting = false, remark = "Getting ready", heard = false;
  let wrong: { message: string; wait?: number } | undefined;
  const on: Hearing = {
    thread: (id) => { if (/^[\w-]{8,80}$/.test(id)) { heard = true; writeFileSync(threadFile, id); } },
    said: (words) => { if (words.trim()) { last = words.trim(); remark = short(last); order.say(remark); } },
    painting: () => { if (!painting) { painting = true; order.say(`Painting picture ${pictures + 1}`); } },
    painted: () => { if (painting) { painting = false; pictures++; order.say(remark); } },
    worked: order.worked,
    failed: (message, wait) => { wrong = { message, wait: wait ?? wrong?.wait }; },
    ended: () => { wrong = undefined; },
  };
  const { code, complaint } = await follow({ program, args: job.args, dir, stdin: job.stdin, env: { ...cleanEnv(t.PATH, agent.id), ...job.env }, signal, line: agent.listen(on) });
  if (code !== 0 || wrong) {
    /* a conversation the agent no longer has: start over with the whole brief */
    if (again && !heard && !wrong?.wait && /no rollout|not found|no (saved |previous )?(session|conversation)/i.test(`${wrong?.message ?? ""} ${complaint}`)) { rmSync(threadFile, { force: true }); return await direct(order); }
    const failed = failure(agent, wrong?.message || complaint, wrong?.wait);
    if (failed.kind === "limit" && agent.paints) usedUp(choice, failed.retryAfterMs);
    throw failed;
  }
  return last;
};
/** Whether the agent of a choice already works on this drawing and can be asked to go on. */
export const hasThread = (jobId: string, choice: ModelChoice): boolean => existsSync(join(folderOf(jobId), `thread-${partsOf(choice.model).agent.id}.txt`));

/** Text from Claude Code as it writes it, for where nothing can paint. */
export async function* writeWith(jobId: string, choice: ModelChoice, ask: Ask): AsyncGenerator<string> {
  const { agent, model } = partsOf(choice.model);
  if (!/^[\w.:-]+$/.test(model)) throw new LlmError("other", "That is not the name of a model");
  const { t, program } = await ready(agent);
  const dir = folderOf(jobId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "system.txt"), ask.system);
  const content = ask.parts.map((p) => (p.type === "text" ? p : { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from(p.png).toString("base64") } }));
  const queue: string[] = [];
  let wake = () => {};
  let wrong: { message: string; wait?: number } | undefined;
  let done = false;
  const gone = new AbortController();
  const running = follow({
    program, args: writeArgs(model, choice.effort), dir, stdin: `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`, env: cleanEnv(t.PATH, agent.id), signal: AbortSignal.any([ask.signal, gone.signal]),
    line: (e) => {
      const words = writtenBy(e, { failed: (message, wait) => { wrong = { message, wait }; }, ended: () => { wrong = undefined; } });
      if (words) { queue.push(words); wake(); }
    },
  }).finally(() => { done = true; wake(); });
  running.catch(() => {});
  try {
    while (true) {
      while (queue.length) yield queue.shift()!;
      if (done) break;
      await new Promise<void>((next) => { wake = next; if (queue.length || done) next(); });
    }
    const { code, complaint } = await running;
    if (code !== 0 || wrong) throw failure(agent, wrong?.message || complaint, wrong?.wait);
  } finally { if (!done) gone.abort(new Error("Enough was written")); }
}

/** The first sentences of a message, as long as a status line may be. */
const short = (words: string): string => {
  const plain = words.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`#]+/g, "").replace(/\s+/g, " ");
  if (plain.length <= 160) return plain;
  const cut = plain.slice(0, 160);
  const stopAt = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "));
  return stopAt > 40 ? cut.slice(0, stopAt + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
};
