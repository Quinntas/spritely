import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { fromWire } from "../src/shared/doc.ts";
import type { Job, Project, SpriteMeta, Take } from "../src/shared/types.ts";
import { encodePng } from "../src/server/png.ts";
import { drawAnswer, mockModel, type Reply, type Seen } from "./mock-model.ts";

const data = mkdtempSync(join(tmpdir(), "spritely-"));
let answer: (seen: Seen, count: number) => Reply = (seen) => ({ text: drawAnswer(seen) });
const model = mockModel((seen, count) => answer(seen, count));
let child: ReturnType<typeof Bun.spawn>;
let base = "";

const start = async () => {
  child = Bun.spawn(["bun", "src/server/main.ts"], { env: { ...process.env, PORT: "0", SPRITELY_DATA: data, SPRITELY_RETRY_MS: "30", SPRITELY_AGENTS: "none" }, stdout: "pipe", stderr: "inherit" });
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
let project = "";
let credential = "";
const job = async (id: string) => (await api(`GET`, `/projects/${project}`)).jobs.find((j: Job) => j.id === id) as Job;
const until = async (id: string, ...status: string[]): Promise<Job> => {
  for (let i = 0; i < 250; i++) {
    const j = await job(id);
    if (status.includes(j?.status)) return j;
    await Bun.sleep(20);
  }
  throw new Error(`job stayed ${JSON.stringify(await job(id))}`);
};
const choice = () => ({ credentialId: credential, model: "mock-1" });
const clips = [{ name: "idle", loop: "loop", ms: 400, frames: ["standing", "breathing"] }, { name: "walk", loop: "loop", ms: 90, frames: ["contact", "down", "passing", "up"] }];
const make = async (name: string, params: object = {}, more: object = {}) => {
  const [sprite] = await api<SpriteMeta[]>("POST", "/sprites/batch", {
    projectId: project, items: [{ name, kind: "character", w: 24, h: 32, folder: "people" }],
    draw: { choices: [choice()], variants: 1, params: { instructions: "", passes: 0, clips, ...params }, ...more },
  });
  const jobs: Job[] = (await api("GET", `/projects/${project}`)).jobs.filter((j: Job) => j.spriteId === sprite.id);
  return { sprite, jobs };
};

beforeAll(async () => {
  await start();
  project = (await api("GET", "/state")).projects[0].id;
  credential = (await api("POST", "/credentials", { provider: "openai-compatible", baseUrl: model.url, secret: "k", model: "mock-1" })).id;
});
afterAll(async () => { child.kill(); await child.exited; model.stop(); rmSync(data, { recursive: true, force: true }); });

test("the key is not readable on disk or over the API", async () => {
  const state = JSON.stringify(await api("GET", "/state"));
  expect(state).toContain("Mock One");
  expect(state).not.toContain("embedding");
  await api("PATCH", `/credentials/${credential}`, { secret: "sk-very-secret" });
  expect(JSON.stringify(await api("GET", "/state"))).not.toContain("very-secret");
  for (const file of ["spritely.db", "spritely.db-wal"]) expect(readFileSync(join(data, file)).includes("very-secret")).toBe(false);
});

test("other sites can't use the API", async () => {
  expect((await fetch(`${base}/api/state`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
  expect((await fetch(`${base}/api/state`, { headers: { host: "evil.example" } })).status).toBe(403);
  expect((await fetch(`${base}/api/jobs`, { method: "POST", body: "{}", headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
});

test("draws a sheet clip by clip, checks it, and puts it in place", async () => {
  model.requests.length = 0;
  const { sprite, jobs } = await make("Guard", { passes: 1 });
  const done = await until(jobs[0].id, "done", "failed");
  expect(done.error).toBeUndefined();
  expect(model.requests.map((r) => /strict art director/.test(r.text))).toEqual([false, false, true]);
  expect(model.requests[1].images).toBe(1);
  expect(model.requests[1].text).toContain("copies of frame 0");
  const full = await api("GET", `/sprites/${sprite.id}`);
  expect([full.frames, full.doc.clips.map((c: any) => c.name), full.doc.frames[3].ms]).toEqual([6, ["idle", "walk"], 90]);
  const takes: Take[] = await api("GET", `/sprites/${sprite.id}/takes`);
  expect(takes.map((t) => [t.status, t.note])).toEqual([["used", "Looks right."]]);
});

test("a usage limit costs one step, and the queue waits and goes on", async () => {
  model.requests.length = 0;
  let refused = 0;
  answer = (seen, count) => (count === 2 && !refused++ ? { status: 429, headers: { "retry-after": "1" }, error: { message: "Limit reached", code: "rate_limit_exceeded" } } : { text: drawAnswer(seen) });
  const { jobs } = await make("Smith");
  const waiting = await until(jobs[0].id, "waiting");
  expect(waiting.error).toBe("Limit reached");
  expect(waiting.retryAt).toBeGreaterThan(Date.now());
  await until(jobs[0].id, "done");
  expect(model.requests.length).toBe(3); // idle, walk refused, walk
  expect(model.requests[2].text).toContain("frames 2 to 5");
});

test("a job that waits for a key can go on with another model", async () => {
  answer = () => ({ status: 401, error: { message: "bad key" } });
  const { jobs } = await make("Miller");
  const waiting = await until(jobs[0].id, "waiting");
  expect(waiting.retryAt).toBeUndefined();
  answer = (seen) => (seen.body.model === "mock-2" ? { text: drawAnswer(seen) } : { status: 500, error: { message: "wrong model" } });
  await api("POST", "/jobs/retry", { ids: [jobs[0].id], choice: { ...choice(), model: "mock-2" } });
  expect((await until(jobs[0].id, "done", "failed")).modelLabel).toBe("mock-2");
});

test("models without eyes still draw; busy providers are asked again; chatter fails clearly", async () => {
  let busy = 0;
  model.requests.length = 0;
  answer = (seen) => {
    if (seen.images) return { status: 400, error: { message: "This model does not support image input" } };
    if (busy++ === 0) return { status: 503, error: { message: "overloaded" } };
    if (busy === 2) return { text: "@frame 0\n@px", cut: true };
    return { text: drawAnswer(seen) };
  };
  const { jobs } = await make("Baker");
  expect((await until(jobs[0].id, "done", "failed")).error).toBeUndefined();
  answer = () => ({ text: "I'm sorry, I can only write text." });
  const second = await make("Cook");
  expect((await until(second.jobs[0].id, "failed", "done")).error).toContain("without drawing: “I'm sorry");
});

test("a restart picks the queue up again", async () => {
  model.requests.length = 0;
  answer = (seen) => ({ text: drawAnswer(seen), delay: seen.text.includes("frames 2 to 5") ? 40 : 0 });
  const { jobs } = await make("Watchman");
  while (model.requests.length < 2) await Bun.sleep(10);
  const live = await api("GET", `/jobs/${jobs[0].id}/live`);
  expect([live.editable, live.phase]).toEqual([[2, 3, 4, 5], "Drawing part 2 of 2"]);
  child.kill();
  await child.exited;
  answer = (seen) => ({ text: drawAnswer(seen) });
  await start();
  await until(jobs[0].id, "done");
  expect(model.requests.filter((r) => r.text.includes("frames 2 to 5")).length).toBe(2);
  expect(model.requests.filter((r) => r.text.includes("Draw frames 0, 1.")).length).toBe(1);
});

test("variants become takes to choose from, remarks reach the next one, in-betweens and new clips are added", async () => {
  const { sprite, jobs } = await make("Farmer", {}, { variants: 2 });
  await Promise.all(jobs.map((j) => until(j.id, "done")));
  let takes: Take[] = await api("GET", `/sprites/${sprite.id}/takes`);
  expect(takes.map((t) => t.status).sort()).toEqual(["open", "used"]);
  const open = takes.find((t) => t.status === "open")!;
  await api("PATCH", `/takes/${open.id}`, { status: "rejected", remark: "the hat is too tall" });
  model.requests.length = 0;
  const [between] = await api<Job[]>("POST", "/jobs", { ids: [sprite.id], kind: "inbetween", choices: [choice()], variants: 1, params: { instructions: "", passes: 0, between: { from: 2, to: 3, count: 1 } } });
  const done = await until(between.id, "done", "failed");
  expect(model.requests[0].text).toContain("the hat is too tall");
  const [animate] = await api<Job[]>("POST", "/jobs", { ids: [sprite.id], kind: "animate", choices: [choice()], variants: 1, params: { instructions: "", passes: 0, takeId: done.takeId, clips: [{ name: "jump", loop: "once", ms: 120, frames: ["rising"] }] } });
  const last = await until(animate.id, "done", "failed");
  const full = await api("POST", `/takes/${last.takeId}/use`);
  expect(full.doc.clips.map((c: any) => [c.name, c.from, c.to])).toEqual([["idle", 0, 1], ["walk", 2, 6], ["jump", 7, 7]]);
  takes = await api("GET", `/sprites/${sprite.id}/takes`);
  expect(takes.filter((t) => t.status === "used").length).toBe(1);
  expect((await api("GET", `/sprites/${sprite.id}/history`)).length).toBe(1);
});

test("animations of one sprite drawn at the same time are all kept", async () => {
  const { sprite, jobs } = await make("Boxer");
  await until(jobs[0].id, "done");
  const asked = await Promise.all(["jab", "kick"].map(async (name) => (await api<Job[]>("POST", "/jobs", { ids: [sprite.id], kind: "animate", choices: [choice()], variants: 1, params: { instructions: "", passes: 0, clips: [{ name, loop: "once", ms: 90, frames: ["out", "back"] }] } }))[0]));
  for (const { id } of asked) await api("POST", `/takes/${(await until(id, "done", "failed")).takeId}/use`);
  expect((await api("GET", `/sprites/${sprite.id}`)).doc.clips.map((c: any) => [c.name, c.from, c.to])).toEqual([["idle", 0, 1], ["walk", 2, 5], ["jab", 6, 7], ["kick", 8, 9]]);
  expect((await api<Take[]>("GET", `/sprites/${sprite.id}/takes`)).map((t) => t.status)).toEqual(["used", "used", "used"]);
});

test("marks on a picture reach the model as words and as a picture, step by step", async () => {
  const { sprite, jobs } = await make("Marked");
  await until(jobs[0].id, "done");
  model.requests.length = 0;
  const remarks = [
    { id: "a", text: "The hat is too tall", at: 2, frames: [2], strokes: [[[8, 3], [14, 3], [14, 6]]], spans: [] },
    { id: "b", text: "  ", at: 0, strokes: [], spans: [] },
    { id: "c", text: "Show the belt", at: 90, frames: [4], strokes: [], spans: [[14, 7, 14]] },
  ];
  const [edit] = await api<Job[]>("POST", "/jobs", { ids: [sprite.id], kind: "edit", choices: [choice()], variants: 1, params: { instructions: "", passes: 0, remarks } });
  const done = await until(edit.id, "done", "failed");
  expect(done.status).toBe("done");
  const [seen] = model.requests;
  expect(seen.images).toBeGreaterThan(0);
  expect(seen.text).toContain("Marked by the person");
  expect(seen.text).toContain("1. marked on frame 2 (walk); x 8-14, y 3-6");
  expect(seen.text).toContain("The hat is too tall");
  expect(seen.text).toContain("Show the belt");
  /* only the frames the remarks are about may change */
  expect(seen.text).toMatch(/only frames 2, 4\./);
  /* the sprite itself waits for the person */
  expect((await api<Take[]>("GET", `/sprites/${sprite.id}/takes`)).find((t) => t.id === done.takeId)!.status).toBe("open");
});

test("two servers can't use the same folder", async () => {
  const second = Bun.spawn(["bun", "src/server/main.ts"], { env: { ...process.env, PORT: "0", SPRITELY_DATA: data, SPRITELY_AGENTS: "none" }, stdout: "pipe", stderr: "pipe" });
  expect(await second.exited).toBe(75);
  expect(await new Response(second.stderr).text()).toContain("Another Spritely is using");
});

test("exports many sprites at once, as a download and into a folder", async () => {
  const sprites: SpriteMeta[] = (await api("GET", `/projects/${project}`)).sprites.filter((s: SpriteMeta) => s.frames > 1);
  const options = { sheet: true, data: true, frames: true, gif: true, text: true, atlas: true, scale: 2 };
  const ids = sprites.map((s) => s.id);
  const response = await fetch(`${base}/api/export`, { method: "POST", body: JSON.stringify({ projectId: project, ids, options }) });
  if (!response.ok) throw new Error(await response.text());
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["people/guard.png", "people/guard.json", "people/guard/walk-3.png", "people/guard.walk.gif", "people/guard.txt", "my-game-atlas.png"]));
  const sheet = Buffer.from(files["people/guard.png"]);
  expect([sheet.readUInt32BE(16), sheet.readUInt32BE(20)]).toEqual([24 * 4 * 2, 32 * 2 * 2]);
  expect(new TextDecoder().decode(files["people/guard.walk.gif"].slice(0, 6))).toBe("GIF89a");
  const info = JSON.parse(new TextDecoder().decode(files["people/guard.json"]));
  expect(info.frames["guard 0"].anchors.hand).toEqual({ x: 28, y: 38, angle: 0 });
  const dir = join(data, "out");
  const wrote = await api("POST", "/export", { projectId: project, ids, options: { ...options, frames: false }, to: "folder", dir });
  expect(readFileSync(join(dir, "people/guard.json"), "utf8")).toContain("frameTags");
  expect(wrote.dirs).toEqual([dir]);
  expect(api("POST", "/export", { projectId: project, ids, to: "folder", dir: "relative" })).rejects.toThrow("in full");
});

test("a project knows its game's folder: exports go into it, folder by folder", async () => {
  const game = join(data, "game");
  mkdirSync(join(game, "assets"), { recursive: true });
  const { id }: Project = await api("POST", "/projects", { name: "Harbour", folder: game, exportDir: join(game, "assets", "sprites") });
  const set = (what: object) => api<Project>("PATCH", `/projects/${id}`, what);
  expect((await api("GET", `/projects/${id}`)).project).toMatchObject({ folder: game, exportDir: "assets/sprites", exportDirs: {} });
  await expect(set({ folder: join(game, "nowhere") })).rejects.toThrow("There is no folder at");
  const doc = { ...(await api("GET", `/sprites/${(await api("GET", `/projects/${project}`)).sprites[0].id}`)).doc };
  const put = (name: string, folder: string) => api<SpriteMeta>("POST", "/sprites", { projectId: id, name, folder, kind: "item", doc });
  const ids = (await Promise.all([put("Lamp", "items/light/hung"), put("Pot", "items"), put("Boat", "")])).map((s) => s.id);
  expect((await set({ exportDirs: { "items/light": join(game, "art"), "items/": " ", gone: "" } })).exportDirs).toEqual({ "items/light": "art" });
  const write = (what: object = {}) => api("POST", "/export", { projectId: id, ids, options: { data: false }, to: "folder", ...what });
  expect(await write()).toEqual({ files: 3, dirs: [join(game, "art"), join(game, "assets", "sprites")] });
  expect(["art/hung/lamp.png", "assets/sprites/items/pot.png", "assets/sprites/boat.png"].map((f) => existsSync(join(game, f)))).toEqual([true, true, true]);
  /* two that would be the same file: neither is written */
  await set({ exportDirs: { items: "out/x" } });
  await api("PATCH", "/sprites", { ids: [ids[2]], patch: { name: "Pot", folder: "x" } });
  await expect(write({ dir: "out" })).rejects.toThrow(/pot\.png/);
  expect(existsSync(join(game, "out"))).toBe(false);
  /* without the folder, what was relative to it is kept in full */
  expect(await set({ folder: "" })).toMatchObject({ exportDir: join(game, "assets", "sprites"), exportDirs: { items: join(game, "out", "x") } });
  await api("DELETE", `/projects/${id}`);
  expect(existsSync(join(game, "assets/sprites/boat.png"))).toBe(true);
});

test("the files of a project can be seen, and nothing outside its folder", async () => {
  const game = join(data, "seen");
  mkdirSync(join(game, "art"), { recursive: true });
  for (const [name, text] of [["art/a.png", "png"], ["readme.txt", "Hello"], [".env", "SECRET"], ["sound.ogg", "\0\0"]]) writeFileSync(join(game, name), text);
  writeFileSync(join(data, "outside.txt"), "private");
  symlinkSync(data, join(game, "link"), "junction");
  const { id }: Project = await api("POST", "/projects", { name: "Seen", folder: game });
  const list = await api("GET", `/projects/${id}/files`);
  expect([list.folders.map((f: any) => f.name), list.files.map((f: any) => [f.name, f.picture]), list.hidden]).toEqual([["art", "link"], [["readme.txt", false], ["sound.ogg", false]], 1]);
  expect((await api("GET", `/projects/${id}/files?path=art`)).files[0]).toMatchObject({ name: "a.png", size: 3, picture: true });
  expect([await api("GET", `/projects/${id}/text?path=readme.txt`), await api("GET", `/projects/${id}/text?path=sound.ogg`)]).toEqual([{ text: "Hello", cut: false }, { cut: false }]);
  for (const path of ["../outside.txt", "art/../../outside.txt", "link/outside.txt", join(data, "outside.txt"), "\\\\server\\share"])
    for (const kind of ["files", "file", "text"]) await expect(api("GET", `/projects/${id}/${kind}?path=${encodeURIComponent(path)}`)).rejects.toThrow("outside the project's folder");
  await expect(api("GET", `/projects/${id}/file?path=readme.txt`)).rejects.toThrow("neither a picture");
  /* a page of somebody else may show pictures from anywhere, but not from here */
  expect((await fetch(`${base}/api/projects/${id}/file?path=art/a.png`)).status).toBe(200);
  expect((await fetch(`${base}/api/projects/${id}/file?path=art/a.png`, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(400);
  const above = await api("POST", "/folders", { path: join(game, "art", "not-there-yet") });
  expect([above.path, above.parent]).toEqual([join(game, "art"), game]);
  await api("DELETE", `/projects/${id}`);
});

test("an older drawing can't overwrite a newer one", async () => {
  const [s]: SpriteMeta[] = (await api("GET", `/projects/${project}`)).sprites;
  const { doc, rev } = await api("GET", `/sprites/${s.id}`);
  await api("PUT", `/sprites/${s.id}/doc`, { doc, rev });
  expect(api("PUT", `/sprites/${s.id}/doc`, { doc, rev })).rejects.toThrow("changed somewhere else");
});

const drawn = async (item: object, params: object = {}) => {
  const [sprite] = await api<SpriteMeta[]>("POST", "/sprites/batch", { projectId: project, items: [{ name: "Thing", w: 24, h: 32, folder: "", ...item }], draw: { choices: [choice()], variants: 1, params: { instructions: "", passes: 0, clips: [], ...params } } });
  const [{ id }]: Job[] = (await api("GET", `/projects/${project}`)).jobs.filter((j: Job) => j.spriteId === sprite.id);
  const done = await until(id, "done", "failed");
  expect(done.error).toBeUndefined();
  return { sprite, doc: fromWire((await api("GET", `/sprites/${sprite.id}`)).doc) };
};
test("a writing model draws backgrounds and bosses one layer after the other, each only on its own", async () => {
  model.requests.length = 0;
  const { sprite, doc } = await drawn({ kind: "background", layers: [{ name: "sky", shows: "dusk", scroll: 0 }, { name: "hills", shows: "blue hills", scroll: 0.4 }] });
  expect(model.requests.length).toBe(2);
  expect(model.requests.map((r) => /You draw on the layer “(\w+)”/.exec(r.text)?.[1])).toEqual(["sky", "hills"]);
  expect(doc.frames[0].cels.every((c) => c.some(Boolean))).toBe(true);
  /* what is wrong with a layer is measured: this sky has holes */
  expect((await api("GET", `/sprites/${sprite.id}`)).findings).toBeGreaterThan(0);
  model.requests.length = 0;
  const before = doc.frames[0].cels[0];
  const [again] = await api<Job[]>("POST", "/jobs", { ids: [sprite.id], kind: "edit", choices: [choice()], variants: 1, params: { instructions: "darker", passes: 0, layer: "hills" } });
  await until(again.id, "done", "failed");
  const [take]: Take[] = await api("GET", `/sprites/${sprite.id}/takes`);
  expect(model.requests[0].text).toContain("You draw on the layer “hills”");
  expect(fromWire(take.doc).frames[0].cels[0]).toEqual(before);
  await expect(api("POST", "/jobs", { ids: [sprite.id], kind: "edit", choices: [choice()], variants: 1, params: { instructions: "x", layer: "sea" } })).rejects.toThrow("no layer “sea”");

  model.requests.length = 0;
  const boss = await drawn({ kind: "boss", layers: [{ name: "body" }, { name: "arm", on: "body" }] });
  expect(model.requests.length).toBe(3);
  expect(boss.doc.layers.map((l) => [l.name, l.hidden, !!l.joint])).toEqual([["design", true, false], ["body", undefined, true], ["arm", undefined, true]]);
  await expect(drawn({ kind: "boss", layers: [{ name: "arm", on: "neck" }] })).rejects.toThrow("no such part");
});
test("an outfit is drawn once, carried to every frame, and its body never changes", async () => {
  const { sprite: body, jobs } = await make("Wearer");
  await until(jobs[0].id, "done");
  model.requests.length = 0;
  answer = (seen) => ({ text: `@key a blue1\n${(/Draw frame 0\./.test(seen.text) ? [0] : [1, 2, 3, 4, 5]).map((f) => (f ? `@frame ${f}\n@px a 0,0 1,0` : "@frame 0\n@layer main\n@rect 7 2 8 4 a")).join("\n")}\n@done\n` });
  const { sprite, doc } = await drawn({ kind: "outfit", wearer: body.id });
  const own = fromWire((await api("GET", `/sprites/${body.id}`)).doc);
  expect(model.requests.length).toBe(2);
  expect(model.requests[1].text).toContain("A program carried the outfit over from frame 0");
  expect(doc.frames.map((f) => f.cels[0].filter(Boolean).length)).toEqual(own.frames.map((f) => f.cels[0].filter(Boolean).length));
  expect(doc.frames.map((f) => f.cels[1].filter(Boolean).length)).toEqual([32, 34, 34, 34, 34, 34]);
  expect([doc.clips.map((c) => c.name), doc.frames[3].anchors.hand]).toEqual([["idle", "walk"], own.frames[3].anchors.hand]);
  model.requests.length = 0;
  await drawn({ kind: "outfit", wearer: body.id }, { fit: "program" });
  expect(model.requests.length).toBe(1);
  answer = (seen) => ({ text: drawAnswer(seen) });
  await expect(drawn({ kind: "outfit" })).rejects.toThrow("Say who wears");
  await expect(drawn({ kind: "outfit", wearer: sprite.id })).rejects.toThrow("an outfit itself");
});
test("loose pixels and feet off the ground are put right before anybody sees them, and jumps get one more look", async () => {
  model.requests.length = 0;
  let looks = 0;
  answer = (seen) => {
    if (seen.text.includes("strict art director")) { looks++; return { text: "@note Fine.\n@done\n" }; }
    /* a crumb in every frame, frame 3 floats and frame 4 is somewhere else entirely */
    return { text: drawAnswer(seen).replace("@done", "@frame 1\n@px a 22,2\n@frame 3\n@move 0 0 24 31 0 -1\n@frame 4\n@move 0 0 24 32 7 0\n@done") };
  };
  const { jobs, sprite } = await make("Jumper", { passes: 1, clips: [{ name: "walk", loop: "loop", ms: 90, frames: ["a", "b", "c", "d", "e", "f", "g", "h"] }] });
  const done = await until(jobs[0].id, "done", "failed");
  answer = (seen) => ({ text: drawAnswer(seen) });
  expect(done.error).toBeUndefined();
  const [take]: Take[] = await api("GET", `/sprites/${sprite.id}/takes`);
  expect(take.note).toContain("Repaired by itself: loose pixels taken away, feet put on the ground line.");
  expect(take.findings.map((f) => f.code)).not.toContain("strays");
  expect(take.findings.map((f) => f.code)).not.toContain("baseline");
  expect(looks).toBe(2);
  expect(model.requests.at(-1)!.text).toMatch(/Correct what is wrong in frames? /);
});
test("one sprite may look different: its own words, colours and pictures, and nobody else sees them", async () => {
  const png = Buffer.from(encodePng({ w: 2, h: 2, rgba: new Uint8Array(16).fill(255) })).toString("base64");
  const [castle, hive] = [await api("POST", "/references", { projectId: project, name: "Castle", always: true, png }), await api("POST", "/references", { projectId: project, name: "Hive", png })];
  const asked = async (item: object, params: object = {}) => {
    model.requests.length = 0;
    const [sprite] = await api<SpriteMeta[]>("POST", "/sprites/batch", { projectId: project, items: [{ name: "Look", kind: "creature", w: 24, h: 32, ...item }], draw: { choices: [choice()], variants: 1, params: { instructions: "", passes: 0, clips: [], ...params } } });
    const { jobs } = await api("GET", `/projects/${project}`);
    expect((await until(jobs.find((j: Job) => j.spriteId === sprite.id).id, "done", "failed")).error).toBeUndefined();
    return { sprite: (await api("GET", `/sprites/${sprite.id}`)) as SpriteMeta, text: model.requests[0].text };
  };
  const all: Project = (await api("GET", `/projects/${project}`)).project;
  answer = () => ({ text: "@key a #12f07a\n@key b #0a3018\n@frame 0\n@rect 6 8 10 20 a\n@rect 8 12 4 9 b\n@done\n" });

  /* free colours: nothing is moved to the palette, and that is no fault */
  const alien = await asked({ look: { style: "Alien, glowing chitin", palette: [], references: [hive.id] } });
  expect(alien.text).toContain("# This sprite looks different\nAlien, glowing chitin");
  expect(alien.text).toContain(all.style);
  expect(alien.text).toContain("No palette is given");
  expect(alien.text).not.toContain("# Palette");
  expect([alien.text.includes('Reference "Hive"'), alien.text.includes('Reference "Castle"')]).toEqual([true, false]);
  const { doc } = await api("GET", `/sprites/${alien.sprite.id}`);
  expect(doc.colors).toEqual(expect.arrayContaining(["#12f07a", "#0a3018"]));
  expect((await api("GET", `/sprites/${alien.sprite.id}/takes`))[0].findings.map((f: any) => f.code)).not.toContain("palette");

  /* its own palette is kept as strictly as the project's */
  const slime = await asked({ look: { palette: [{ name: "slime", colors: ["#103010", "#20f080"] }] } });
  expect(slime.text).toContain("slime0-slime1: #103010 #20f080");
  expect(slime.text).toContain('Reference "Castle"');
  expect((await api("GET", `/sprites/${slime.sprite.id}`)).doc.colors.toSorted()).toEqual(["#103010", "#20f080"]);

  /* the others follow the project, and an example that looks different is not shown to them */
  await api("PATCH", "/sprites", { ids: [alien.sprite.id], patch: { example: true } });
  const guard = await asked({});
  expect(guard.text).toContain("# Palette (only these colours exist)");
  expect([guard.text.includes("looks different"), guard.text.includes('Approved sprite "Look"'), guard.text.includes('Reference "Castle"')]).toEqual([false, false, true]);
  const second = await asked({ look: { style: "Alien, glowing chitin", palette: [], references: [] } });
  expect([second.text.includes('Approved sprite "Look"'), second.text.includes("# Reference")]).toEqual([true, false]);
  expect((await api("GET", `/projects/${project}`)).project).toEqual(all);

  /* clothes look like who wears them, a copy like its original; giving it up measures again */
  const [suit] = await api<SpriteMeta[]>("POST", "/sprites/batch", { projectId: project, items: [{ name: "Suit", kind: "outfit", wearer: alien.sprite.id }] });
  const [copy] = await api<SpriteMeta[]>("POST", "/sprites/duplicate", { ids: [alien.sprite.id] });
  expect([suit.look, copy.look]).toEqual([alien.sprite.look, alien.sprite.look]);
  const [plain] = await api<SpriteMeta[]>("PATCH", "/sprites", { ids: [copy.id], patch: { look: null } });
  expect([plain.look, plain.findings > copy.findings]).toEqual([undefined, true]);
  await expect(api("PATCH", "/sprites", { ids: [copy.id], patch: { look: { references: ["gone"] } } })).rejects.toThrow("does not exist any more");
  answer = (seen) => ({ text: drawAnswer(seen) });
  for (const r of [castle, hive]) await api("DELETE", `/references/${r.id}`);
});
