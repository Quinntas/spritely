import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { waitFrom } from "../src/server/llm.ts";
import { decodePng, encodePng } from "../src/server/png.ts";
import { fromWire } from "../src/shared/doc.ts";
import type { Credential, Job, SpriteMeta, Take } from "../src/shared/types.ts";
import { drawAnswer, mockModel } from "./mock-model.ts";

/* a folder with a space, as many people's names give them */
const home = mkdtempSync(join(tmpdir(), "spritely forge-"));
const [data, notes] = [join(home, "data"), join(home, "notes")];
const windows = process.platform === "win32";
const program = (who: string) => join(home, windows ? `${who}.cmd` : who);
const model = mockModel((seen) => ({ text: drawAnswer(seen) }));
let child: ReturnType<typeof Bun.spawn>;
let base = "", project = "", forge: Credential;

const start = async (more: Record<string, string> = {}) => {
  child = Bun.spawn(["bun", "src/server/main.ts"], {
    env: {
      ...process.env, PORT: "0", SPRITELY_DATA: data, SPRITELY_CODEX: program("codex"), SPRITELY_AGY: program("agy"), SPRITELY_CLAUDE: program("claude"), SPRITELY_PYTHON: program("python"),
      FAKE_AGENT: notes, ANTHROPIC_API_KEY: "sk-not-for-agents", ...more,
    }, stdout: "pipe", stderr: "inherit",
  });
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  base = /http:\S+/.exec(new TextDecoder().decode((await reader.read()).value))![0];
  reader.releaseLock();
};
const api = async <T = any>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${base}/api${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error((value as any).error);
  return value as T;
};
const until = async (id: string, ...status: string[]): Promise<Job> => {
  let job: Job | undefined;
  for (let i = 0; i < 400; i++) {
    job = (await api("GET", `/projects/${project}`)).jobs.find((j: Job) => j.id === id);
    if (job && status.includes(job.status)) return job;
    await Bun.sleep(25);
  }
  throw new Error(`job stayed ${JSON.stringify(job)}`);
};
const mode = (what: string) => writeFileSync(join(notes, "mode"), what);
const calls = (): { who: string; args: string[]; prompt: string; resumed: boolean; cwd: string; env: string[] }[] => (existsSync(join(notes, "calls")) ? readFileSync(join(notes, "calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
const clips = [{ name: "idle", loop: "loop", ms: 400, frames: ["standing", "breathing"] }, { name: "walk", loop: "loop", ms: 90, frames: ["contact", "down", "passing", "up", "contact", "down", "passing", "up"] }];
const make = async (name: string, passes = 0, model = "codex/gpt-6.3-astra") => {
  const [sprite] = await api<SpriteMeta[]>("POST", "/sprites/batch", {
    projectId: project, items: [{ name, kind: "character", brief: "blue coat", w: 24, h: 32, folder: "" }],
    draw: { choices: [{ credentialId: forge.id, model }], variants: 1, params: { instructions: "Hat on.", passes, clips } },
  });
  return { sprite, job: (await api("GET", `/projects/${project}`)).jobs.find((j: Job) => j.spriteId === sprite.id) as Job };
};

beforeAll(async () => {
  mkdirSync(notes, { recursive: true });
  const script = resolve("tests/fake-agent.ts");
  for (const who of ["codex", "agy", "claude", "python"]) {
    writeFileSync(program(who), windows ? `@"${process.execPath}" "${script}" ${who} %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" ${who} "$@"\n`);
    chmodSync(program(who), 0o755);
  }
  await start();
  const other = await api<Credential>("POST", "/credentials", { provider: "openai-compatible", baseUrl: model.url, secret: "k", model: "mock-1" });
  for (let i = 0; i < 200 && !forge; i++) { forge = (await api("GET", "/state")).credentials.find((c: Credential) => c.provider === "forge"); await Bun.sleep(25); }
  expect(other.id).not.toBe(forge.id);
  project = (await api("GET", "/state")).projects[0].id;
  await api("PATCH", `/projects/${project}`, { figure: 26 });
});
beforeEach(() => { mode(""); rmSync(join(notes, "calls"), { force: true }); });
afterAll(async () => { child.kill(); await child.exited; model.stop(); rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

test("is what draws by default, with every agent that is signed in", async () => {
  const status = await api("GET", "/forge");
  expect(status.agents.map((a: any) => [a.id, a.state, a.plan])).toEqual([["codex", "ready", true], ["agy", "ready", true], ["claude", "ready", true]]);
  expect([status.python, status.ready, status.plan, status.off]).toEqual([true, true, true, false]);
  const { credentials } = await api("GET", "/state");
  expect(credentials.filter((c: Credential) => c.isDefault).map((c: Credential) => c.provider)).toEqual(["forge"]);
  const { model, models } = credentials.find((c: Credential) => c.provider === "forge");
  expect(model).toMatch(/^codex\//);
  const labels = models.map((m: any) => m.label);
  expect(labels).toEqual(expect.arrayContaining(["Antigravity, Gemini X (High)", "Claude Code, Opus 5.6"]));
  expect(labels.join()).not.toContain("Orchestrator");
});

const kinds = async (item: object, params: object = {}) => {
  const [sprite] = await api<SpriteMeta[]>("POST", "/sprites/batch", { projectId: project, items: [{ name: "Thing", w: 24, h: 32, brief: "", folder: "", ...item }], draw: { choices: [{ credentialId: forge.id, model: "codex/gpt-6.3-astra" }], variants: 1, params: { instructions: "", passes: 0, clips: [], ...params } } });
  const job = (await api("GET", `/projects/${project}`)).jobs.find((j: Job) => j.spriteId === sprite.id) as Job;
  const done = await until(job.id, "done", "failed");
  expect(done.error).toBeUndefined();
  return { sprite, doc: (await api("GET", `/sprites/${sprite.id}`)).doc };
};
test("a background is one run with a picture for every layer", async () => {
  const { doc } = await kinds({ kind: "background", layers: [{ name: "sky", shows: "dusk", scroll: 0 }, { name: "hills", shows: "blue hills", scroll: 0.4 }] });
  const [only, ...more] = calls();
  expect(more).toEqual([]);
  expect(only.prompt).toContain("Make 2 pictures, one for each layer");
  expect(only.prompt).toMatch(/000\.png: only “sky”: dusk.*fills every pixel/);
  expect(doc.layers.map((l: any) => [l.name, l.scroll])).toEqual([["sky", 0], ["hills", 0.4]]);
  const [sky, hills] = fromWire(doc).frames[0].cels;
  expect([sky.every(Boolean), hills.filter(Boolean).length]).toEqual([true, 30]);
});
test("a boss is designed whole and comes back in parts with their joints", async () => {
  const { doc } = await kinds({ kind: "boss", layers: [{ name: "body", shows: "" }, { name: "claw", shows: "three talons", on: "body" }] });
  expect(calls()).toHaveLength(1);
  expect(calls()[0].prompt).toMatch(/Paint 000\.png first[\s\S]*anchors\.json/);
  expect(doc.layers.map(({ id, ...l }: any) => l)).toEqual([{ name: "design", guide: "design", hidden: true }, { name: "body", joint: { x: 6, y: 6 } }, { name: "claw", shows: "three talons", on: "body", joint: { x: 7, y: 6 } }]);
});
test("an outfit is painted on the first frame and then, with what a program carried along, on the others", async () => {
  const { sprite: body } = await make("Wearer");
  await until((await api("GET", `/projects/${project}`)).jobs.find((j: Job) => j.spriteId === body.id).id, "done");
  rmSync(join(notes, "calls"), { force: true });
  const own = (await api("GET", `/sprites/${body.id}`)).doc;
  const { sprite, doc } = await kinds({ kind: "outfit", name: "Helmet", wearer: body.id });
  const [first, second, ...more] = calls();
  expect(more).toEqual([]);
  expect(first.prompt).toContain("Make frame 0. input/body/");
  expect(second.prompt).toContain("A program carried its outfit to frames 1 to 9");
  expect([doc.w, doc.h, doc.frames.length, doc.clips.length]).toEqual([own.w, own.h, 10, 2]);
  const dressed = fromWire(doc);
  expect(dressed.frames.every((f) => f.cels[1].filter(Boolean).length === 30)).toBe(true);
  /* the body under it is still the one of the other sprite */
  expect(dressed.frames.map((f) => f.cels[0].filter(Boolean).length)).toEqual(fromWire(own).frames.map((f) => f.cels[0].filter(Boolean).length));
  rmSync(join(notes, "calls"), { force: true });
  await kinds({ kind: "outfit", name: "Hat", wearer: body.id }, { fit: "program" });
  expect(calls()).toHaveLength(1);
  await expect(api("POST", "/jobs", { ids: [sprite.id], kind: "animate", choices: [{ credentialId: forge.id, model: "codex/gpt-6.3-astra" }], variants: 1, params: { clips } })).rejects.toThrow("is an outfit");
});

test("one run makes the whole sheet; the second look goes back to the same agent with what was measured", async () => {
  const { sprite, job } = await make("Guard", 2);
  const done = await until(job.id, "done", "failed");
  expect([done.error, done.modelLabel]).toEqual([undefined, "Sprite Forge (Codex, GPT-6.3 Astra)"]);
  const [first, second, ...more] = calls();
  expect(more).toEqual([]);
  expect(first.args.slice(0, 2)).toEqual(["exec", "--json"]);
  for (const s of ["sandbox_mode=workspace-write", "sandbox_workspace_write.network_access=false", "approval_policy=never", "--ignore-user-config"]) { expect(first.args).toContain(s); expect(second.args).toContain(s); }
  /* neither its own settings nor a key that would be billed */
  expect(first.env).toEqual([]);
  expect(first.prompt).toContain("blue coat");
  expect(first.prompt).toContain("Make frames 0 to 9.");
  expect(first.prompt).toContain("Hat on.");
  expect(first.prompt).not.toMatch(/\{(guide|skills|python|deliver|pictures|painter)\}/);
  expect(second.args.slice(0, 2)).toEqual(["exec", "resume"]);
  expect(second.args).toContain("11111111-2222-3333-4444-555555555555");
  expect(second.prompt).toContain("The program measured");
  const { doc } = await api("GET", `/sprites/${sprite.id}`);
  /* the canvas grew at the left, and everything on it moved along */
  expect([doc.w, doc.h, doc.pivot, doc.frames.length, doc.clips.length]).toEqual([26, 32, { x: 14, y: 29 }, 10, 2]);
  expect(doc.frames[4].anchors.hand).toEqual({ x: 14, y: 20, angle: 90 });
  const [take]: Take[] = await api("GET", `/sprites/${sprite.id}/takes`);
  expect([take.status, take.note]).toEqual(["used", "A guard in a blue coat. The face is small. Made him as tall as the others."]);
  expect(readdirSync(join(data, "forge/runs"))).toEqual([]);
});

test("Antigravity works in its sandbox, which may read the tools", async () => {
  const { job } = await make("Ferryman", 1, "agy/gemini-x-high");
  const done = await until(job.id, "done", "failed");
  expect([done.error, done.modelLabel]).toEqual([undefined, "Sprite Forge (Antigravity, Gemini X (High))"]);
  expect((await api("GET", `/sprites/${done.spriteId}/takes`)).at(-1).note).not.toContain("I look at the task");
  const [first, second] = calls();
  expect([first.who, first.args.includes("--sandbox"), first.args.some((a) => /dangerous/.test(a)), second.args.slice(-2)]).toEqual(["agy", true, false, ["--conversation", "11111111-2222-3333-4444-555555555555"]]);
  expect(JSON.parse(first.prompt).message.content).toContain("`image-generator` subagent");
});

test("Claude Code directs while another agent paints, and may run nothing but Python", async () => {
  const { job } = await make("Fisher", 1, "claude/claude-opus-5-6");
  expect((await until(job.id, "done", "failed")).error).toBeUndefined();
  const [first, second] = calls();
  expect(first.who).toBe("claude");
  /* Anthropic wants every way to sign in left as it is */
  expect(first.env).toEqual(["ANTHROPIC_API_KEY"]);
  expect(first.args).toEqual(expect.arrayContaining(["--restricted", "dontAsk", "--strict-mcp-config", "Edit(./**)"]));
  const { permissions } = JSON.parse(readFileSync(first.args[first.args.indexOf("--settings") + 1], "utf8"));
  expect(permissions.allow).toHaveLength(1);
  expect(permissions.allow[0]).toMatch(/^(Bash|PowerShell)\(.*python/);
  expect(first.prompt).toContain("image --route codex-cli");
  expect(first.prompt).toContain("`--route antigravity-cli` instead");
  expect(second.args.slice(-2)).toEqual(["--resume", "11111111-2222-3333-4444-555555555555"]);
});

test("asks once more when nothing was delivered", async () => {
  mode("nothing");
  const { job } = await make("Smith");
  expect((await until(job.id, "done", "failed")).status).toBe("done");
  expect(calls().map((c) => c.resumed)).toEqual([false, true]);
});

test("changes only the frames that were asked for", async () => {
  const { sprite, job } = await make("Miller");
  await until(job.id, "done");
  const before = (await api("GET", `/sprites/${sprite.id}`)).doc;
  const [edit] = await api<Job[]>("POST", "/jobs", { ids: [sprite.id], kind: "edit", choices: [{ credentialId: forge.id, model: "codex/gpt-6.3-astra" }], variants: 1, params: { instructions: "Taller hat", passes: 0, frames: [3] } });
  const done = await until(edit.id, "done", "failed");
  expect(calls()[1].prompt).toContain("Only frame 3 may change");
  const take = (await api<Take[]>("GET", `/sprites/${sprite.id}/takes`)).find((t) => t.id === done.takeId)!;
  expect([before.w, take.doc.w, take.doc.frames.length]).toEqual([26, 28, 10]);
});

test("a limit stops one agent and not the others", async () => {
  mode("limit");
  const { job } = await make("Tinker", 0, "claude/claude-opus-5-6");
  const waiting = await until(job.id, "waiting");
  expect(waiting.retryAt! - Date.now()).toBeLessThan(2500);
  mode("");
  expect((await until((await make("Tailor")).job.id, "done", "failed")).error).toBeUndefined();
  expect((await until(job.id, "done", "failed")).error).toBeUndefined();
});

const again = async () => { child.kill(); await child.exited; await start(); };
const noteOf = async (job: Job) => (await api<Take[]>("GET", `/sprites/${job.spriteId}/takes`)).find((t) => t.jobId === job.id)!.note;
const claude = () => ({ credentialId: forge.id, model: "claude/claude-opus-5-6" });
/** Runs that direct, not those that only write pixels. */
const directed = () => calls().filter((c) => !c.args.includes("--system-prompt-file"));

test("Claude Code writes the pixels when nobody has anything left to paint with, or uses what is painted", async () => {
  mode("painter-spent");
  const first = await until((await make("Weaver", 0, claude().model)).job.id, "done", "failed", "waiting");
  expect([first.status, first.error, await noteOf(first)]).toEqual(["done", undefined, expect.stringContaining("the pixels were written instead")]);
  expect(directed()).toHaveLength(1);
  const { agents } = await api("GET", "/forge");
  expect(agents.map((a: any) => a.outUntil && Math.round((a.outUntil - Date.now()) / 3_600_000))).toEqual([3, 3, undefined]);
  /* the next one doesn't ask in vain */
  const second = await until((await make("Dyer", 1, claude().model)).job.id, "done", "failed", "waiting");
  expect([second.status, second.pictures, directed().length]).toEqual(["done", undefined, 1]);
  /* Codex left a painting behind */
  mode("limit-painted");
  const { job } = await make("Potter");
  await until(job.id, "waiting");
  mode("");
  await api("POST", "/jobs/retry", { ids: [job.id], choice: claude() });
  expect((await until(job.id, "done", "failed", "waiting")).status).toBe("done");
  expect(directed().at(-1)).toMatchObject({ who: "claude", prompt: expect.stringContaining("Nobody can paint now") });
  await again();
});

test("what was delivered is kept when a limit comes after it", async () => {
  mode("limit-delivered");
  const { job } = await make("Baker");
  /* what it may cost is known before anything runs */
  expect(job.pictures).toBe(10);
  const done = await until(job.id, "done", "failed", "waiting");
  expect([done.status, await noteOf(done)]).toEqual(["done", expect.stringContaining("stopped after it had delivered")]);
  /* found in the folder by another agent, it is taken as it is */
  mode("limit-painted");
  const other = (await make("Brewer")).job;
  await until(other.id, "waiting");
  const [from, to] = [join(data, "forge/runs", other.id), join(home, "delivered")];
  mode("limit-delivered");
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, "task.json"), readFileSync(join(from, "task.json")));
  await Bun.spawn([process.execPath, resolve("tests/fake-agent.ts"), "codex", "exec"], { cwd: to, env: { ...process.env, FAKE_AGENT: notes }, stdin: new Blob([""]), stdout: "ignore" }).exited;
  cpSync(join(to, "out"), join(from, "out"), { recursive: true });
  const before = calls().length;
  await api("POST", "/jobs/retry", { ids: [other.id], choice: claude() });
  expect((await until(other.id, "done", "failed", "waiting")).status).toBe("done");
  expect(calls()).toHaveLength(before);
  /* and an agent that asks is told */
  await api("PATCH", `/projects/${project}`, { style: "plain" });
  const response = await fetch(`${base}/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "request_drawings", arguments: { sprites: [job.spriteId], what: "animate", clips: [{ name: "jump", loop: "once", ms: 90, frames: ["rising", "falling"] }], models: [{ model: "codex/gpt-6.3-astra" }], second_looks: 1 } } }), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" } });
  const reply = await response.text();
  expect(reply).toMatch(/pictures_at_most\\":8/);
  const asked = (await api("GET", `/projects/${project}`)).jobs.find((j: Job) => j.spriteId === job.spriteId && j.kind === "animate");
  await api("POST", "/jobs/cancel", { ids: [asked.id] });
  await again();
});

test("a limit in the second look keeps the drawing, and those that wait say for whom", async () => {
  mode("limit-second");
  const { job } = await make("Cooper", 1);
  const done = await until(job.id, "done", "failed", "waiting");
  expect([done.status, await noteOf(done)]).toEqual(["done", expect.stringContaining("The second look was skipped")]);
  const waiting = await until((await make("Glazier")).job.id, "waiting");
  expect([waiting.error, waiting.startedAt, waiting.worked]).toEqual(["Waits for Codex, which reached a limit while it drew “Cooper”.", undefined, undefined]);
  /* Antigravity still paints for Claude Code */
  mode("");
  await api("POST", "/jobs/retry", { ids: [waiting.id], choice: claude() });
  const other = await until(waiting.id, "done", "failed", "waiting");
  expect([other.status, other.startedAt, other.worked! > 0]).toEqual(["done", undefined, true]);
  expect(calls().at(-1)!.prompt).toContain("image --route antigravity-cli");
  await again();
});

test("a usage limit waits and goes on, and another model can take over", async () => {
  mode("limit");
  const { job } = await make("Cook");
  const waiting = await until(job.id, "waiting");
  expect(waiting.error).toContain("usage limit");
  expect(waiting.retryAt! - Date.now()).toBeLessThan(1500);
  const mock = (await api("GET", "/state")).credentials.find((c: Credential) => c.provider !== "forge");
  await api("POST", "/jobs/retry", { ids: [job.id], choice: { credentialId: mock.id, model: "mock-1" } });
  expect((await until(job.id, "done", "failed")).modelLabel).toBe("Mock One");
  /* cut into parts again, as a model that writes wants it */
  expect(model.requests.length).toBeGreaterThan(1);
});

test("stopping ends the agent, a restart goes on in the same folder, and disconnecting it lasts", async () => {
  mode("slow");
  const { job } = await make("Watchman");
  for (let i = 0; i < 200 && calls().length < 1; i++) await Bun.sleep(25);
  await Bun.sleep(200);
  expect((await api("GET", `/jobs/${job.id}/live`)).phase).toBe("Painting picture 1");
  child.kill();
  await child.exited;
  mode("");
  await start();
  expect((await until(job.id, "done", "failed")).error).toBeUndefined();
  expect(calls().at(-1)!.prompt).toContain("You were interrupted");
  mode("slow");
  const other = await make("Farmer");
  for (let i = 0; i < 200 && calls().length < 3; i++) await Bun.sleep(25);
  await api("POST", "/jobs/cancel", { ids: [other.job.id] });
  for (let i = 0; i < 100 && readdirSync(join(data, "forge/runs")).length; i++) await Bun.sleep(50);
  expect(readdirSync(join(data, "forge/runs"))).toEqual([]);
  await api("DELETE", `/credentials/${forge.id}`);
  await api("GET", "/forge");
  expect((await api("GET", "/state")).credentials.some((c: Credential) => c.provider === "forge")).toBe(false);
}, 20_000);

test("with nothing but Claude Code, without Python, it writes the pixels", async () => {
  child.kill();
  await child.exited;
  const nowhere = join(home, "nowhere");
  await start({ SPRITELY_CODEX: nowhere, SPRITELY_AGY: nowhere, SPRITELY_PYTHON: nowhere });
  const status = await api("GET", "/forge");
  expect([status.agents.map((a: any) => a.state), status.python, status.ready]).toEqual([["missing", "missing", "ready"], false, true]);
  forge = await api("POST", "/credentials", { provider: "forge" });
  expect(forge.models.every((m) => m.id.startsWith("claude/"))).toBe(true);
  const { sprite, job } = await make("Hermit", 0, forge.models[0].id);
  const done = await until(job.id, "done", "failed");
  expect([done.error, done.modelLabel]).toEqual([undefined, "Sprite Forge (Claude Code, Opus 5.6)"]);
  const [first, ...more] = calls();
  expect(more).toHaveLength(1);
  expect(first.args[first.args.indexOf("--tools") + 1]).toBe("");
  expect((await api("GET", `/sprites/${sprite.id}`)).frames).toBe(10);
  expect(readdirSync(join(data, "forge/runs"))).toEqual([]);
});

test("reads PNGs with every filter, and refuses what isn't one", () => {
  const rgba = Uint8Array.from({ length: 7 * 5 * 4 }, (_, i) => (i * 37) % 256);
  expect(decodePng(encodePng({ w: 7, h: 5, rgba }))).toEqual({ w: 7, h: 5, rgba });
  /* written by Pillow, whose encoder chooses filters itself */
  const pillow = decodePng(readFileSync("tests/filters.png"));
  expect([pillow.w, pillow.h, [...pillow.rgba.subarray(0, 4)], [...pillow.rgba.subarray(-4)]]).toEqual([32, 24, [0, 0, 0, 255], [217, 253, 201, 255]]);
  expect(() => decodePng(new TextEncoder().encode("not a picture at all, only words in a file"))).toThrow("not a PNG");
});

test("knows how long a limit lasts", () => {
  expect(waitFrom("Usage limit reached. Try again in 2 hours 5 minutes.")).toBe(7_500_000);
  expect(waitFrom("try again at 3:45 PM.", new Date(2026, 0, 1, 14, 45))).toBe(3_660_000);
  expect(waitFrom("try again at 8:17 PM.", new Date(2026, 0, 1, 20, 17, 3))).toBe(57_000);
  expect(waitFrom("try again at 8:17 PM.", new Date(2026, 0, 1, 20, 18, 30))).toBe(60_000);
  expect(waitFrom("try again at 12:10 AM", new Date(2026, 0, 1, 23, 10))).toBe(3_660_000);
  expect(waitFrom("Your quota will reset after 4h32m50s.")).toBe(16_370_000);
  expect(waitFrom("exhausted quota (HTTP 429, resetting in about 4 hours and 33 minutes)")).toBe(16_380_000);
  expect(waitFrom("You are out of credits")).toBeUndefined();
});
