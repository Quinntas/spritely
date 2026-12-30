import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { newDoc } from "../src/shared/doc.ts";
import * as edit from "../src/shared/edit.ts";
import { decodePng, encodePng } from "../src/server/png.ts";
import { drawAnswer, mockModel, type Reply, type Seen } from "./mock-model.ts";

const data = mkdtempSync(join(tmpdir(), "spritely-mcp-"));
const game = join(data, "game");
let answer: (seen: Seen) => Reply = (seen) => ({ text: drawAnswer(seen) });
const model = mockModel((seen) => answer(seen));
let server: ReturnType<typeof Bun.spawn>;
let base = "";
let agent: Client;

const api = async (method: string, path: string, body?: unknown): Promise<any> => (await fetch(`${base}/api${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const raw = async (name: string, input: object = {}, who = agent): Promise<any> => who.callTool({ name, arguments: input as Record<string, unknown> });
const use = async (name: string, input: object = {}, who = agent): Promise<any> => {
  const result = await raw(name, input, who);
  const text = result.content.find((c: any) => c.type === "text")?.text ?? "";
  if (result.isError) throw new Error(text);
  try { return JSON.parse(text); } catch { return text; }
};
const wait = (ids: string[], seconds = 10) => use("wait_for_drawings", { drawings: ids, seconds });

beforeAll(async () => {
  mkdirSync(game, { recursive: true });
  server = Bun.spawn(["bun", "src/server/main.ts"], { env: { ...process.env, PORT: "0", SPRITELY_DATA: join(data, "data"), SPRITELY_RETRY_MS: "30", SPRITELY_AGENTS: "none" }, stdout: "pipe", stderr: "inherit" });
  const reader = (server.stdout as ReadableStream<Uint8Array>).getReader();
  base = /http:\S+/.exec(new TextDecoder().decode((await reader.read()).value))![0];
  reader.releaseLock();
  agent = new Client({ name: "test", version: "1" });
  await agent.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
});
afterAll(async () => { await agent.close(); server.kill(); await server.exited; model.stop(); rmSync(data, { recursive: true, force: true }); });

test("every tool says what it does, in a schema any agent can read", async () => {
  const { tools } = await agent.listTools();
  expect(tools.length).toBeGreaterThan(30);
  for (const t of tools) {
    expect([t.name, (t.description ?? "").length > 10, t.annotations?.readOnlyHint !== undefined]).toEqual([t.name, true, true]);
    expect([t.name, /"(anyOf|oneOf|allOf|\$ref|prefixItems|propertyNames)"/.exec(JSON.stringify(t.inputSchema))?.[1]]).toEqual([t.name, undefined]);
  }
  expect(agent.getInstructions()).toContain("configure_project");
  for (const name of ["delete_project", "delete_sprites", "delete_reference", "export_sprites", "stop_drawings"]) expect([name, tools.find((t) => t.name === name)?.annotations?.destructiveHint]).toEqual([name, true]);
});

test("other sites can't reach the tools", async () => {
  const post = (headers: Record<string, string>) => fetch(`${base}/mcp`, { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } });
  expect([(await post({ origin: "https://evil.example" })).status, (await post({ host: "evil.example" })).status, (await post({ "sec-fetch-site": "cross-site" })).status]).toEqual([403, 403, 403]);
});

test("agents that speak the protocol of 2025 are served too", async () => {
  const post = async (method: string, params: object) => {
    const response = await fetch(`${base}/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" } });
    const text = await response.text();
    return JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text).result;
  };
  expect(await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } })).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "spritely" } });
  expect((await post("tools/call", { name: "list_projects", arguments: {} })).content[0].text).toContain("My game");
});

test("nothing is drawn before the project has a look, and nothing is left behind", async () => {
  await expect(use("generate_sprites", { project: "My game", items: [{ name: "Lamp" }] })).rejects.toThrow("configure_project");
  /* sizes alone are no look */
  expect((await use("configure_project", { project: "My game", tile: 16 })).configured).toBe(false);
  expect((await use("get_project", { project: "My game" })).configured).toBe(false);
  expect((await use("list_sprites", { project: "My game" })).total).toBe(0);
  const [empty] = await use("create_sprites", { project: "My game", items: [{ name: "Mine" }] });
  await expect(use("request_drawings", { sprites: [empty.id], what: "redraw" })).rejects.toThrow("configure_project");
  expect(model.requests.length).toBe(0);
});

const swatch = async (name: string, colors: string[]) => {
  const [{ id }] = await use("create_sprites", { project: "Ground", items: [{ name, kind: "tile", width: 16, height: 16, folder: "ground" }] });
  await use("draw_pixels", { sprite: id, script: `@key a ${colors[0]} b ${colors[1]}\n@rect 0 0 16 16 a\n@px b 2,3 3,3 9,10 10,10 13,5 13,6 5,12\n` });
  return id as string;
};
test("an agent makes ground, clothes, a panel and a boss without a model", async () => {
  await use("create_project", { name: "Ground", folder: game, export_path: "world", style: "Bright caves" });
  const [earth, grass] = [await swatch("Earth", ["#7a5230", "#5a3a22"]), await swatch("Grass", ["#439136", "#66b84a"])];
  const made = await raw("make_blocks", { fill: earth, edge: grass, name: "Earth with grass" });
  expect(made.content.map((c: any) => c.type)).toEqual(["image", "text"]);
  const blocks = JSON.parse(made.content[1].text);
  expect(blocks).toMatchObject({ frames: 47, kind: "tile", folder: "ground", size: "16x16" });
  expect((await raw("view_sprite", { sprite: blocks.id, frames: [0], in_the_game: true })).content.map((c: any) => c.type)).toEqual(["image", "image", "text"]);
  await expect(use("make_blocks", { fill: "nothing" })).rejects.toThrow();
  const hills = await raw("make_blocks", { fill: earth, edge: grass, name: "Hills", slopes: true });
  expect(JSON.parse(hills.content[1].text)).toMatchObject({ frames: 142, kind: "tile" });

  const font = await raw("make_font", { project: "Ground", name: "Letters", size: 2, bold: true, color: "#f4f4f4", outline: "#101018", sample: "Dig!" });
  expect(font.content.map((c: any) => c.type)).toEqual(["image", "text"]);
  const letters = JSON.parse(font.content[1].text);
  expect(letters).toMatchObject({ kind: "interface", frames: letters.characters.length });
  const a = letters.characters.indexOf("A");
  expect(a).toBe(32);
  await expect(use("make_font", { project: "Ground", color: "gold9" })).rejects.toThrow("neither");
  const seen = await use("edit_sprite", { sprite: letters.id, steps: [{ do: "duplicate_frames", from: a }, { do: "set_character", from: a + 1, character: "Ą" }] });
  expect(seen.characters).toContain("@AĄBC");
  expect(seen.findings.join(" ")).toContain("A and Ą");
  await expect(use("edit_sprite", { sprite: earth, steps: [{ do: "set_character", from: 0, character: "A" }] })).rejects.toThrow("Only the frames of a font");

  const [person] = await use("create_sprites", { project: "Ground", items: [{ name: "Miner", kind: "character", width: 24, height: 32 }] });
  await use("draw_pixels", { sprite: person.id, script: "@key s #e0a070 c #3060a0\n@rect 8 4 7 7 s\n@rect 7 11 9 18 c\n" });
  const [helmet] = await use("create_sprites", { project: "Ground", items: [{ name: "Helmet", kind: "outfit", wearer: person.id }] });
  await use("draw_pixels", { sprite: helmet.id, script: "@key m #c0c8d0\n@rect 7 3 9 4 m\n" });
  /* the miner learns to nod; the helmet goes along */
  await use("edit_sprite", { sprite: person.id, steps: [{ do: "duplicate_frames", from: 0 }, { do: "nudge", from: 1, y: 1 }, { do: "set_clip", name: "nod", from: 0, to: 1 }] });
  expect(await use("refit_outfit", { sprite: helmet.id })).toMatchObject({ frames: 2, findings: [], clips: [{ name: "nod", from: 0, to: 1 }] });
  await expect(use("edit_sprite", { sprite: helmet.id, steps: [{ do: "remove_layer", layer: "body" }] })).rejects.toThrow("belongs to another sprite");
  await expect(use("refit_outfit", { sprite: person.id })).rejects.toThrow("is no outfit");

  const [boss] = await use("create_sprites", { project: "Ground", items: [{ name: "Golem", kind: "boss", width: 64, height: 64, layers: [{ name: "body", shows: "stone" }, { name: "arm", on: "body" }] }] });
  await use("draw_pixels", { sprite: boss.id, script: "@key a #808080 b #a06040\n@layer body\n@rect 22 20 20 40 a\n@layer arm\n@rect 38 26 16 6 b\n" });
  const moved = await use("edit_sprite", { sprite: boss.id, steps: [{ do: "set_layer", layer: "arm", x: 40, y: 29, shows: "long" }] });
  expect(moved.layers[2]).toEqual({ name: "arm", shows: "long", on: "body", joint: { x: 40, y: 29 } });
  expect(await use("move_parts", { sprite: boss.id, motion: "strike", part: "arm" })).toMatchObject({ frames: 8, clips: [{ name: "strike", from: 1, to: 7, loop: "once" }] });
  expect((await use("move_parts", { sprite: boss.id, name: "wave", poses: [{ parts: [{ part: "arm", angle: -30 }] }, { parts: [{ part: "arm", angle: 10 }] }] })).clips).toHaveLength(2);
  await expect(use("move_parts", { sprite: boss.id, motion: "strike", part: "tail" })).rejects.toThrow('no part "tail"');

  const [panel] = await use("create_sprites", { project: "Ground", items: [{ name: "Panel", kind: "interface", width: 24, height: 24, border: 6 }] });
  expect((await use("edit_sprite", { sprite: panel.id, steps: [{ do: "set_border", border: 8 }] })).border).toEqual({ left: 8, top: 8, right: 8, bottom: 8 });
  await expect(use("edit_sprite", { sprite: panel.id, steps: [{ do: "set_border", border: 12 }] })).rejects.toThrow("leaves nothing");

  await use("export_sprites", { project: "Ground" });
  const read = async (path: string) => JSON.parse(await use("read_project_file", { project: "Ground", path }).then((t) => (typeof t === "string" ? t : JSON.stringify(t))));
  expect((await read("world/ground/earth-with-grass.json")).meta.terrains["earth-with-grass"].frames).toHaveLength(256);
  expect((await read("world/golem.json")).meta.layers.map((l: any) => l.image)).toEqual(["golem.0-body.png", "golem.1-arm.png"]);
  expect(Object.keys(JSON.parse(readFileSync(join(game, "world/letters.json"), "utf8")).meta.fonts.letters.letters).length).toBe(seen.frames);
  for (const file of ["world/letters.fnt", "world/golem.1-arm.png", "world/helmet.png"]) expect(existsSync(join(game, file))).toBe(true);
  await use("delete_project", { project_id: (await use("list_projects")).find((p: any) => p.name === "Ground").id });
}, 20_000);

test("a configured project draws; its look reaches the model, and so does the number at the same time", async () => {
  const made = await use("create_project", { name: "Harbour", folder: game, export_path: "art", style: "Foggy harbour at night", palette: "wood: #2a1a10 #5a3a20 #8a6030\nskin: #402010 #805030 #b07850 #d0a070 #f0d0a0\nblue: #101830 #203060 #3050a0 #6090e0", figure: 26, rules: ["No pure black"] });
  expect(made.configured).toBe(true);
  await expect(use("generate_sprites", { project: "harbour", items: [{ name: "Lamp" }] })).rejects.toThrow("No model is connected");
  await api("POST", "/credentials", { provider: "openai-compatible", baseUrl: model.url, secret: "k", model: "mock-1" });
  expect((await use("list_models")).connections[0]).toMatchObject({ parallel: 3, default: true, model: "mock-1" });

  let now = 0, most = 0;
  const seen: string[] = [];
  const counted = async (parallel: number) => {
    expect((await use("configure_generation", { parallel })).parallel).toBe(parallel);
    [now, most] = [0, 0];
    const { drawings } = await use("generate_sprites", { project: "Harbour", items: Array.from({ length: 5 }, (_, n) => ({ name: `Crate ${parallel}-${n}`, folder: "props" })), second_looks: 0 });
    const ids = drawings.map((d: any) => d.drawing);
    for (;;) {
      const { drawings: list, all_over } = await wait(ids, 0);
      now = list.filter((d: any) => d.status === "running").length;
      most = Math.max(most, now);
      if (all_over) { expect(list.map((d: any) => d.status)).toEqual(Array(5).fill("done")); return most; }
      await Bun.sleep(5);
    }
  };
  answer = (s) => { seen.push(s.text); return { text: drawAnswer(s), delay: 15 }; };
  expect(await counted(1)).toBe(1);
  expect(await counted(4)).toBe(4);
  answer = (s) => ({ text: drawAnswer(s) });
  expect(seen[0]).toContain("Foggy harbour at night");
  expect(seen[0]).toContain("No pure black");
  /* one of them may look different, and the project stays as it is */
  const strange = await use("create_sprites", { project: "Harbour", items: [{ name: "Visitor", kind: "creature", look: { style: "Alien", palette: "acid: #103010 #40ff80" } }, { name: "Ghost", look: { style: "Pale" } }, { name: "Net" }] });
  expect(strange.map((s: any) => !!s.looks_different)).toEqual([true, true, false]);
  const seenLook = async (id: string) => JSON.parse((await raw("view_sprite", { sprite: id })).content.at(-1).text).look;
  expect(await seenLook(strange[0].id)).toEqual({ style: "Alien", palette: ["acid: #103010 #40ff80"], references: [] });
  expect((await seenLook(strange[1].id)).palette).toBe("left to the model");
  expect((await use("update_sprites", { sprites: [strange[0].id], like_the_project: true }))[0].looks_different).toBeUndefined();
  expect((await use("get_project", { project: "Harbour" })).style).toBe("Foggy harbour at night");
  await expect(use("configure_generation", { parallel: 99 })).rejects.toThrow();
  await expect(use("generate_sprites", { project: "Harbour", items: [{ name: "X" }], models: [{ model: "nothing" }] })).rejects.toThrow('no model "nothing"');
});

test("the number is kept, raised while drawings wait, and gone with its connection", async () => {
  await use("configure_generation", { parallel: 1 });
  answer = (s) => ({ text: drawAnswer(s), delay: 60 });
  const { drawings } = await use("generate_sprites", { project: "Harbour", items: [1, 2, 3].map((n) => ({ name: `Rope ${n}` })), second_looks: 0 });
  const running = async () => (await wait(drawings.map((d: any) => d.drawing), 0)).drawings.filter((d: any) => d.status === "running").length;
  expect(await running()).toBe(1);
  await use("configure_generation", { parallel: 3 });
  expect(await running()).toBe(3);
  await wait(drawings.map((d: any) => d.drawing));
  answer = (s) => ({ text: drawAnswer(s) });
  expect((await api("GET", "/state")).credentials[0].parallel).toBe(3);
});

test("a drawing becomes a take, is decided on, and the remark is heard", async () => {
  const { drawings } = await use("generate_sprites", { project: "Harbour", items: [{ name: "Guard", kind: "character" }], second_looks: 0 });
  const { sprite } = drawings[0];
  await wait([drawings[0].drawing]);
  const shown = await raw("view_sprite", { sprite });
  expect(shown.content.map((c: any) => c.type)).toEqual(["image", "text"]);
  expect(decodePng(Buffer.from(shown.content[0].data, "base64"), 4096).w).toBeGreaterThan(100);
  expect(JSON.parse(shown.content[1].text)).toMatchObject({ size: "40x40", clips: [{ name: "idle" }, { name: "walk" }] });
  await expect(use("request_drawings", { sprites: [sprite], what: "change" })).rejects.toThrow("Say what to change");
  model.requests.length = 0;
  const change = await use("request_drawings", { sprites: [sprite], what: "change", second_looks: 0, remarks: [{ text: "The hat is too tall", frame: 1, x: 8, y: 3, width: 6, height: 3, only_this_frame: true }] });
  const [done] = (await wait([change.drawings[0].drawing])).drawings;
  expect(model.requests[0].text).toContain("x 8-13, y 3-5");
  await use("decide_take", { take: done.take, decision: "turn_down", remark: "Hats are flat", keep_as_rule: true });
  expect((await use("get_project", { project: "Harbour" })).rules).toEqual(["No pure black", "Hats are flat"]);
  await use("decide_take", { take: done.take, decision: "use" });
  expect((await use("list_versions", { sprite })).length).toBe(1);
  const more = await use("request_drawings", { sprites: [sprite], what: "animate", animations: ["jump"], second_looks: 0 });
  await wait([more.drawings[0].drawing]);
  expect((await use("list_takes", { sprite }))[0]).toMatchObject({ status: "open", frames: 11 });
});

test("an agent draws and changes a sprite itself, all steps or none", async () => {
  const [{ id: sprite }] = await use("create_sprites", { project: "Harbour", items: [{ name: "Oar", width: 8, height: 8, folder: "items" }] });
  expect(await use("draw_pixels", { sprite, script: "@key a wood1\n@rect 1 1 3 6 a\n@anchor hand 2 6 90\n@frame 1\n@copy 0\n@move 0 0 8 8 1 0" })).toMatchObject({ frames_drawn: [0, 1] });
  expect(await use("read_pixels", { sprite, frames: [1] })).toContain("01|..aaa...");
  await expect(use("draw_pixels", { sprite, script: "I would rather not" })).rejects.toThrow("Nothing changed");
  expect(await use("draw_pixels", { sprite, script: "@clip row 0 1 once" })).toMatchObject({ frames_drawn: [] });
  await expect(use("edit_sprite", { sprite, steps: [{ do: "nudge", x: 1 }, { do: "remove_frames", from: 7 }] })).rejects.toThrow("Step 2 (remove_frames): Frame 7 does not exist");
  expect(await use("read_pixels", { sprite, frames: [1] })).toContain("01|..aaa...");
  const after = await use("edit_sprite", { sprite, steps: [
    { do: "set_clip", name: "row", from: 0, to: 1, loop: "pingpong" }, { do: "in_between", from: 0 }, { do: "resize_canvas", width: 12, height: 10 }, { do: "recolor", color: "wood1", new_color: "blue2" }, { do: "add_layer", new_name: "light" }, { do: "set_pivot", x: 5 },
  ] });
  expect(after).toMatchObject({ size: "12x10", frames: 3, clips: [{ name: "row", from: 0, to: 2, loop: "pingpong" }], layers: [{ name: "main" }, { name: "light" }], pivot: { x: 5, y: 9 } });
  expect(await use("read_pixels", { sprite })).toContain("@key a blue2");
  const versions = await use("list_versions", { sprite });
  await use("restore_version", { version: versions[0].version });
  expect(await use("read_pixels", { sprite, frames: [0] })).toContain("@key a wood1");
});

test("pictures come from the game's folder, and sprites go into it", async () => {
  const rgba = new Uint8Array(16 * 8 * 4);
  for (let y = 2; y < 8; y++) for (let x = 0; x < 16; x++) if (x % 8 > 1) rgba.set([90, 58, 32, 255], (y * 16 + x) * 4);
  writeFileSync(join(game, "ropes.png"), encodePng({ w: 16, h: 8, rgba }));
  writeFileSync(join(data, "secret.png"), encodePng({ w: 16, h: 8, rgba }));
  const { sprites } = await use("import_picture", { project: "Harbour", path: "ropes.png", frame_width: 8, frame_height: 8, pixel_size: 1, folder: "items" });
  expect(sprites[0]).toMatchObject({ name: "ropes", size: "8x8", frames: 2 });
  await expect(use("import_picture", { project: "Harbour", path: "../secret.png" })).rejects.toThrow("outside the project's folder");
  const reference = await use("add_reference", { project: "Harbour", path: "ropes.png", note: "The knots" });
  expect((await raw("view_reference", { reference: reference.id })).content[0].mimeType).toBe("image/png");
  await use("update_sprites", { sprites: [sprites[0].id], status: "approved" });
  expect(await use("export_sprites", { project: "Harbour", folder: "items", only_approved: true })).toMatchObject({ sprites: 1, files_written: 2 });
  expect([existsSync(join(game, "art/items/ropes.png")), existsSync(join(game, "art/items/oar.png"))]).toEqual([true, false]);
  await expect(use("export_sprites", { project: "Harbour", sprites: ["nobody"] })).rejects.toThrow("Not in this project: nobody");
});

test("agents that only start programs get the same tools", async () => {
  const other = new Client({ name: "stdio", version: "1" });
  await other.connect(new StdioClientTransport({ command: "bun", args: ["scripts/mcp.ts"], env: { ...(process.env as Record<string, string>), SPRITELY_URL: base } }));
  expect((await other.listTools()).tools.map((t) => t.name)).toEqual((await agent.listTools()).tools.map((t) => t.name));
  expect((await use("list_projects", {}, other)).map((p: any) => p.name)).toEqual(["My game", "Harbour"]);
  await expect(use("generate_sprites", { project: "My game", items: [{ name: "Lamp" }] }, other)).rejects.toThrow("configure_project");
  await other.close();
  const alone = new Client({ name: "stdio", version: "1" });
  await alone.connect(new StdioClientTransport({ command: "bun", args: ["scripts/mcp.ts"], env: { ...(process.env as Record<string, string>), SPRITELY_URL: "http://127.0.0.1:9" } }));
  await expect(use("list_projects", {}, alone)).rejects.toThrow("Spritely isn't running");
  await alone.close();
});

test("deleting takes the id, and says what is not there", async () => {
  await expect(use("delete_project", { project_id: "Harbour" })).rejects.toThrow("No project");
  const list = await use("list_projects");
  await use("delete_project", { project_id: list.find((p: any) => p.name === "Harbour").id });
  expect((await use("list_projects")).map((p: any) => p.name)).toEqual(["My game"]);
  expect(existsSync(join(game, "art/items/ropes.png"))).toBe(true);
});

/* ---- what is behind it ---- */

test("reads every kind of PNG that isn't interlaced", () => {
  const crc = (type: string, body: Uint8Array) => { const out = Buffer.alloc(12 + body.length); out.writeUInt32BE(body.length); out.write(type, 4); out.set(body, 8); return out; };
  const png = (w: number, h: number, depth: number, type: number, rows: number[][], more: Buffer[] = []) => {
    const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([depth, type, 0, 0, 0], 8);
    return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), crc("IHDR", head), ...more, crc("IDAT", deflateSync(Buffer.from(rows.flatMap((r) => [0, ...r])))), crc("IEND", new Uint8Array())]));
  };
  const read = (file: Uint8Array) => [...decodePng(file).rgba];
  expect(read(png(2, 1, 8, 2, [[1, 2, 3, 4, 5, 6]], [crc("tRNS", new Uint8Array([0, 4, 0, 5, 0, 6]))]))).toEqual([1, 2, 3, 255, 4, 5, 6, 0]);
  expect(read(png(3, 1, 2, 3, [[0b00011000]], [crc("PLTE", new Uint8Array([9, 9, 9, 1, 2, 3, 7, 8, 9])), crc("tRNS", new Uint8Array([0]))]))).toEqual([9, 9, 9, 0, 1, 2, 3, 255, 7, 8, 9, 255]);
  expect(read(png(2, 1, 1, 0, [[0b01000000]]))).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  expect(read(png(1, 1, 8, 4, [[50, 60]]))).toEqual([50, 50, 50, 60]);
  expect(read(png(1, 1, 16, 6, [[255, 255, 0, 0, 128, 128, 255, 255]]))).toEqual([255, 0, 128, 255]);
});

test("whole frames turn with their points, and four quarter turns are none", () => {
  let doc = newDoc(6, 6);
  doc.colors = ["#112233"];
  doc.frames[0].cels[0][1 * 6 + 4] = 1;
  doc.frames[0].anchors.hand = { x: 4, y: 1, angle: 0 };
  const start = doc;
  const right = edit.turnFrames(doc, 0, 0, "right");
  expect([right.frames[0].cels[0][4 * 6 + 4], right.frames[0].anchors.hand]).toEqual([1, { x: 4, y: 4, angle: 90 }]);
  for (let i = 0; i < 4; i++) doc = edit.turnFrames(doc, 0, 0, "right");
  expect([doc.frames[0].cels, { ...doc.frames[0].anchors.hand }]).toEqual([start.frames[0].cels, { x: 4, y: 1, angle: 0 }]);
  const mirrored = edit.turnFrames(start, 0, 0, "across").frames[0];
  expect([mirrored.cels[0][1 * 6 + 1], mirrored.anchors.hand.x, Math.abs(mirrored.anchors.hand.angle!)]).toEqual([1, 1, 180]);
  expect(start.frames[0].cels[0][1 * 6 + 4]).toBe(1);
});
