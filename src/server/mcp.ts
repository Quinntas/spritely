/**
 * What Spritely can do, as tools for other agents on this computer (Model Context Protocol). Every tool goes through the
 * same addresses as the page, so the same rules hold; `send` reaches them, inside the server or from another process.
 */
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { applyFix, runChecks, type SpriteKind } from "../shared/checks.ts";
import { blankFrame, cloneFrame, colorWords, type DocWire, fromWire, isBlank, MAX_FRAMES, MAX_SIDE, newDoc, type SpriteDoc, toWire } from "../shared/doc.ts";
import * as edit from "../shared/edit.ts";
import { FONT, isFont, makeFont, sampleText, writeText } from "../shared/font.ts";
import { cutSprites, readSheet, type Source } from "../shared/importing.ts";
import { effortsFor, MAX_PARALLEL } from "../shared/models.ts";
import { guideOf, isOutfit, refit } from "../shared/outfit.ts";
import { lookOf as lookedAt, NEW_LOOK, type OwnLook } from "../shared/look.ts";
import { colorByName, normalizeHex, paletteColors, type Ramp } from "../shared/palette.ts";
import { addPoses, MOTIONS, type MotionId, motionPoses, partsOf, type Pose } from "../shared/parts.ts";
import { detectScale } from "../shared/pixelize.ts";
import type { Remark } from "../shared/remarks.ts";
import { encodeFrames, encodeKeys, Painter } from "../shared/script.ts";
import { borderFits, staged } from "../shared/staging.ts";
import { CLIP_IDEAS, LAYERS, PLANS, STATE_IDEAS, planFrames, usualPlan, usualSize } from "../shared/templates.ts";
import { layTerrain, type Laid, makeTerrain, MASKS, sampleOf, TERRAIN } from "../shared/terrain.ts";
import { ACCENTS, BASIC, CAPITAL } from "../shared/typeface.ts";
import { type Credential, type FileList, type ForgeStatus, type Job, type JobKind, type JobParams, type ModelChoice, type Project, type Reference, type SpriteFull, type SpriteMeta, type Take, workedFor } from "../shared/types.ts";
import { blankPicture, contactSheet, decodePng, encodePng, paint } from "./png.ts";

export type Send = (path: string, init?: RequestInit) => Promise<Response>;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const say = (value: unknown): Content => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) });
const picture = (png: Uint8Array): Content => ({ type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" });

const GUIDE = `Spritely makes pixel art for games: it has models draw sprites, checks them, and exports them into the game.

The usual way:
1. list_projects, then get_project. Each game is a project. Its look (style, palette, block size, height of people, rules, references) goes into every drawing.
2. Nothing is drawn before the look is decided. When get_project says "configured": false, set it with configure_project: read the game or ask the person, don't guess.
3. generate_sprites starts drawings and returns at once. One drawing takes from a minute to a quarter of an hour and uses up the person's own allowance, so ask for what is needed and no more. The answer says how many pictures may be painted; before a large batch, tell the person what it may take.
4. wait_for_drawings, again and again until all are over. How many run at the same time is set with configure_generation.
5. view_sprite to look at the result. The first drawing of a sprite is put in place; later ones are takes that wait for decide_take.
6. request_drawings for changes and animations (several animations of one sprite can be drawn at the same time, one request each: their takes add up, so never copy the sprite for it), or draw_pixels and edit_sprite to do it yourself.
7. For a whole game: draw repeating tiles and cut every edge and corner from them with make_blocks, on request with slopes and half blocks; clothes and armour are kind "outfit" with the \`wearer\`; backgrounds that scroll in layers are kind "background"; huge creatures are kind "boss", drawn in parts that move_parts animates; panels, buttons and bars are kind "interface"; make_font makes the letters.
8. Something that should not look like the rest, such as an alien in a medieval game, gets a \`look\` of its own: what is different, its colours, its references. The project stays as it is.
9. export_sprites writes files into the game's folder and replaces those of the same name.

Drawings and their frames count from 0; x from the left, y from the top. Keys and sign-ins for models are only entered by the person, in Spritely itself.`;

/** Seconds a tool may take before the agent that called it might stop listening. */
const LONGEST_WAIT = 50;

const SCRIPT = `One command per line:
@key a oak3 (the sign "a" means tone 3 of the ramp "oak", 0 is darkest; "#rrggbb" works too)
@frame 2 ms=90 (go to a frame; one after the last is added)
@layer name (go to a layer; a new name adds one)
@rows 0 0 followed by rows such as "07|..aab.." (one character is one pixel, "." is clear, "~" keeps what is there)
@px a 3,4 5,4 / @line x0 y0 x1 y1 a / @rect x y w h a / @ellipse x y w h a
@copy 0 (fill this frame with frame 0) / @move x y w h dx dy / @swap a b / @flip h / @clear
@clip walk 2 5 loop (loop, once or pingpong) / @anchor hand 21 14 90
The signs read_pixels shows for this sprite are known already.`;

const KIND = z.enum(["character", "creature", "item", "prop", "tile", "effect", "outfit", "background", "boss", "interface"]);
const project = z.string().describe("Id or name of the project");
const sprite = z.string().describe("Id of the sprite");
const sprites = z.array(z.string()).min(1).max(200).describe("Ids of sprites");
const whole = (low: number, high: number) => z.number().int().min(low).max(high);
const clips = z.array(z.object({
  name: z.string(), loop: z.enum(["loop", "once", "pingpong"]).default("loop"), ms: whole(20, 5000).default(100).describe("How long each frame shows"),
  frames: z.array(z.string()).min(1).max(60).describe("What each frame shows, in order"),
}));
const models = z.array(z.object({
  connection: z.string().optional().describe("Id or label from list_models; left out, the default one"),
  model: z.string().optional().describe("Id from list_models; left out, the one that is set there"),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
})).max(6).optional().describe("Who draws. Left out, the default. With several, each makes its own drawing to compare");
const asked = {
  models,
  variants: whole(1, 8).default(1).describe("Drawings of each"),
  second_looks: whole(0, 4).default(1).describe("How often the model checks its own work and corrects it"),
  references: z.array(z.string()).max(6).optional().describe("Ids of reference pictures to show, besides those that always are"),
};
const OWN_LOOK = z.object({
  style: z.string().max(20_000).optional().describe("What is different about it, such as \"alien: chitin and glowing veins, nothing made by hand\". It counts before the project's style"),
  palette: z.string().max(100_000).optional().describe("Its own colours, written as in configure_project; \"project\" for the project's. Left out, the model chooses what fits"),
  references: z.array(z.string()).max(6).optional().describe("Ids of the only reference pictures to show. Left out, none: the project's belong to its usual look"),
}).optional().describe("Only for something that should look different from the rest of the game, such as an alien in a medieval one. Everything else follows the project");
/* which frames a change is for; one shape for all, since not every agent understands alternatives in a schema */
const change = z.object({
  do: z.enum([
    "add_frame", "duplicate_frames", "remove_frames", "move_frame", "set_duration", "in_between", "nudge", "turn",
    "set_clip", "remove_clip", "add_layer", "rename_layer", "show_layer", "hide_layer", "move_layer", "merge_layer_down", "remove_layer",
    "set_layer", "recolor", "outline", "resize_canvas", "set_pivot", "set_border", "set_anchor", "remove_anchor", "set_character", "fix",
  ]),
  from: whole(0, MAX_FRAMES - 1).optional().describe("First frame it is for; left out, all of them"),
  to: whole(0, MAX_FRAMES - 1).optional().describe("Last frame, included; left out, the same as `from`. For move_frame the new place, for in_between the frame it leads to"),
  count: whole(1, 8).optional().describe("in_between: how many frames to compute"),
  ms: whole(10, 10_000).optional().describe("set_duration"),
  name: z.string().max(60).optional().describe("set_clip, remove_clip, and the name of a point such as hand, shoulder or grip"),
  loop: z.enum(["loop", "once", "pingpong"]).optional().describe("set_clip"),
  layer: z.string().optional().describe("Name of the layer; left out, the top one"),
  new_name: z.string().max(60).optional().describe("add_layer, rename_layer"),
  shows: z.string().max(2000).optional().describe("set_layer: what belongs on it, for models"),
  scroll: z.number().min(0).max(4).optional().describe("set_layer, backgrounds: pixels it moves when the view moves one"),
  on: z.string().optional().describe("set_layer, things in parts: the part that carries it; x and y are the point it turns around"),
  border: whole(0, 256).optional().describe("set_border, interface: pixels at each side that stay when it is stretched; 0 for none"),
  character: z.string().max(8).optional().describe("set_character, fonts: the one the frame `from` shows; empty for none"),
  direction: z.enum(["up", "down"]).optional().describe("move_layer"),
  how: z.enum(["across", "down", "half", "left", "right"]).optional().describe("turn: mirror across or down, or turn"),
  color: z.string().optional().describe("outline, recolor: the colour to replace; #rrggbb or a tone such as oak3"),
  new_color: z.string().optional().describe("recolor: what it becomes, or \"clear\""),
  x: whole(-MAX_SIDE, MAX_SIDE).optional().describe("nudge: to the right. set_pivot, set_anchor, set_layer: the place"),
  y: whole(-MAX_SIDE, MAX_SIDE).optional().describe("nudge: down. set_pivot, set_anchor, set_layer: the place"),
  angle: whole(-360, 360).optional().describe("set_anchor: where a held thing points; 0 right, 90 down"),
  width: whole(1, MAX_SIDE).optional().describe("resize_canvas; the drawing stays at the bottom middle"),
  height: whole(1, MAX_SIDE).optional(),
  what: z.enum(["snap", "strays", "baseline", "duplicates"]).optional().describe("fix: only this; left out, everything the checks can repair"),
});
type Change = z.infer<typeof change>;

/** Something a program put together, enlarged. */
const laidPicture = (laid: Laid, doc: SpriteDoc): Content => {
  const scale = Math.max(1, Math.min(8, Math.floor(1200 / Math.max(laid.w, laid.h))));
  const out = blankPicture(laid.w * scale, laid.h * scale, 0xff767676);
  paint(out, laid.px, laid.w, laid.h, colorWords(doc.colors), 0, 0, scale);
  return picture(encodePng(out));
};

const need = <T>(value: T | undefined, what: string): T => { if (value === undefined) throw new Error(`Say ${what}`); return value; };
const colorOf = (text: string, ramps: readonly Ramp[]): string => {
  const hex = colorByName(ramps, text) ?? normalizeHex(text);
  if (!hex) throw new Error(`"${text}" is neither #rrggbb nor a tone of the palette`);
  return hex;
};

const changed = (doc: SpriteDoc, c: Change, p: Project, kind: SpriteKind): SpriteDoc => {
  const last = doc.frames.length - 1;
  const frame = (n: number): number => { if (n > last) throw new Error(`Frame ${n} does not exist; the last one is ${last}`); return n; };
  const [a, b] = c.from === undefined ? [0, last] : [frame(c.from), c.do === "move_frame" ? c.from : frame(c.to ?? c.from)];
  if (b < a && c.do !== "in_between") throw new Error("`to` comes before `from`");
  const layer = c.layer === undefined ? Math.max(0, doc.layers.findLastIndex((l) => !l.guide)) : doc.layers.findIndex((l) => l.name.toLowerCase() === c.layer!.toLowerCase());
  if (layer < 0) throw new Error(`There is no layer "${c.layer}"; there are: ${doc.layers.map((l) => l.name).join(", ")}`);
  if (doc.layers[layer].guide && c.layer !== undefined && doc.layers[layer].guide !== "design") throw new Error(`"${c.layer}" is the body under the outfit and belongs to another sprite`);
  const clip = () => { const found = doc.clips.find((x) => x.name === c.name); if (!found) throw new Error(`There is no clip "${c.name ?? ""}"; there are: ${doc.clips.map((x) => x.name).join(", ") || "none"}`); return found; };
  const withAnchor = (at?: { x: number; y: number; angle?: number }) => {
    const name = need(c.name, "the `name` of the point").toLowerCase();
    return { ...doc, frames: doc.frames.map((f, i) => { if (i < a || i > b) return f; const { [name]: _, ...rest } = f.anchors; return { ...f, anchors: at ? { ...rest, [name]: at } : rest }; }) };
  };
  switch (c.do) {
    case "add_frame": { const after = c.from ?? last; return edit.insertFrames(doc, after, [blankFrame(doc, doc.frames[after].ms)]); }
    case "duplicate_frames": return edit.insertFrames(doc, b, doc.frames.slice(a, b + 1).map((f) => cloneFrame(f)));
    case "remove_frames": need(c.from, "which frames, with `from`"); return edit.removeFrames(doc, a, b);
    case "move_frame": return edit.moveFrame(doc, need(c.from, "which frame, with `from`"), frame(need(c.to, "its new place, with `to`")));
    case "set_duration": return edit.setDuration(doc, a, b, need(c.ms, "how long, with `ms`"));
    case "in_between": return edit.addBetween(doc, frame(need(c.from, "after which frame, with `from`")), frame(c.to ?? c.from! + 1), c.count ?? 1);
    case "nudge": return edit.nudge(doc, a, b, c.x ?? 0, c.y ?? 0);
    case "turn": return edit.turnFrames(doc, a, b, need(c.how, "`how`"));
    case "set_clip": {
      const name = need(c.name, "the `name` of the clip").trim().replace(/\s+/g, "-");
      const old = doc.clips.find((x) => x.name === name);
      if (!old) need(c.from, "which frames, with `from` and `to`");
      const range = c.from === undefined ? { from: old!.from, to: old!.to } : { from: a, to: b };
      return edit.addClip({ ...doc, clips: doc.clips.filter((x) => x !== old) }, { name, ...range, loop: c.loop ?? old?.loop ?? "loop" });
    }
    case "remove_clip": { const old = clip(); return { ...doc, clips: doc.clips.filter((x) => x !== old) }; }
    case "add_layer": return edit.addLayer(doc, layer + 1, c.new_name);
    case "rename_layer": return edit.changeLayer(doc, layer, { name: need(c.new_name, "the `new_name`") });
    case "set_layer": {
      if (c.on && !doc.layers.some((l) => !l.guide && l.name.toLowerCase() === c.on!.toLowerCase())) throw new Error(`There is no part "${c.on}"`);
      return edit.changeLayer(doc, layer, {
        ...(c.shows === undefined ? {} : { shows: c.shows || undefined }), ...(c.scroll === undefined ? {} : { scroll: c.scroll }), ...(c.on === undefined ? {} : { on: c.on || undefined }),
        ...(c.x === undefined || c.y === undefined ? {} : { joint: { x: c.x, y: c.y } }),
      });
    }
    case "show_layer": case "hide_layer": return edit.changeLayer(doc, layer, { hidden: c.do === "hide_layer" });
    case "move_layer": {
      const other = layer + (need(c.direction, "the `direction`") === "up" ? 1 : -1);
      if (!doc.layers[other]) throw new Error("That layer is at the end already");
      return edit.swapLayers(doc, layer, other);
    }
    case "merge_layer_down": return edit.mergeDown(doc, layer);
    case "remove_layer": need(c.layer, "which `layer`"); return edit.removeLayer(doc, layer);
    case "recolor": {
      const old = colorOf(need(c.color, "which `color`"), p.palette);
      if (!doc.colors.includes(old)) throw new Error(`${old} is not used in this sprite; it has ${doc.colors.join(" ")}`);
      const to = need(c.new_color, "the `new_color`");
      return edit.recolor(doc, old, to === "clear" ? "" : colorOf(to, p.palette));
    }
    case "outline": return edit.outline(doc, a, b, layer, colorOf(need(c.color, "which `color`"), p.palette));
    case "resize_canvas": return edit.setCanvas(doc, c.width ?? doc.w, c.height ?? doc.h);
    case "set_pivot": return { ...doc, pivot: { x: Math.min(doc.w - 1, Math.max(0, c.x ?? doc.pivot.x)), y: Math.min(doc.h - 1, Math.max(0, c.y ?? doc.pivot.y)) } };
    case "set_border": {
      const n = need(c.border, "how many pixels, with `border`"), border = { left: n, top: n, right: n, bottom: n };
      if (n && !borderFits(border, doc.w, doc.h)) throw new Error(`A border of ${n} pixels leaves nothing in the middle of ${doc.w}x${doc.h}`);
      return { ...doc, border: n ? border : undefined };
    }
    case "set_anchor": return withAnchor({ x: need(c.x, "`x`"), y: need(c.y, "`y`"), ...(c.angle === undefined ? {} : { angle: c.angle }) });
    case "remove_anchor": return withAnchor();
    case "set_character": {
      if (!isFont(doc)) throw new Error("Only the frames of a font show characters");
      return edit.setChar(doc, need(c.from, "which frame, with `from`"), need(c.character, "the `character`"));
    }
    case "fix": {
      /* one repair moves frames or colours, so what is left is measured again */
      const next = fromWire(toWire(doc));
      const done = new Set<string>();
      for (;;) {
        const found = runChecks(next, { kind, ramps: p.palette, lock: p.lock, figure: p.figure }).find((f) => f.fix && (!c.what || f.fix === c.what) && !done.has(f.text));
        if (!found) return next;
        done.add(found.text);
        applyFix(next, found, p.palette);
      }
    }
  }
};

const LOOK = {
  style: z.string().max(20_000).optional().describe("How everything looks: view, light, outline, proportions, mood. Goes into every drawing"),
  rules: z.array(z.string().max(500)).max(60).optional().describe("Short standing remarks, such as \"hair is never pure black\". Replaces the list"),
  palette: z.string().max(100_000).optional().describe("A Lospec link or name, hex codes, or lines such as \"oak: #3b2417 #6b4526 #a87444\", dark to light. Replaces the palette"),
  only_palette: z.boolean().optional().describe("Move whatever is drawn to the nearest colour of the palette"),
  tile: whole(0, 256).optional().describe("Pixels per block of the world"),
  figure: whole(0, 256).optional().describe("Height of a person in pixels, outline included; 0 when there are none"),
  folder: z.string().max(500).optional().describe("Full path of the game's folder on this computer"),
  export_path: z.string().max(500).optional().describe("Where sprites are written: relative to the folder, or a full path"),
  folder_export_paths: z.array(z.object({ folder: z.string(), path: z.string().describe("Empty removes it") })).max(500).optional().describe("Folders of the library that are written somewhere else"),
};
type Look = { [K in keyof typeof LOOK]?: z.infer<(typeof LOOK)[K]> };

export const agentTools = (send: Send, version: string): McpServer => {
  const server = new McpServer({ name: "spritely", title: "Spritely", version }, { instructions: GUIDE });

  /* ---- asking the server ---- */

  const reach = async (method: string, path: string, body?: unknown): Promise<Response> => {
    const response = await send(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
    if (response.ok) return response;
    const why: any = await response.json().catch(() => undefined);
    throw new Error(why?.error ?? `Spritely answered ${response.status}`);
  };
  const ask = async <T>(method: string, path: string, body?: unknown): Promise<T> => (await reach(method, path, body)).json() as Promise<T>;
  const state = () => ask<{ projects: Project[]; credentials: Credential[] }>("GET", "/state");

  /** One of several by its id, or by its name when only one has it. */
  const pick = <T extends { id: string }>(list: readonly T[], wanted: string, name: (t: T) => string, what: string): T => {
    const same = list.filter((x) => x.id === wanted);
    const found = same.length ? same : list.filter((x) => name(x).toLowerCase() === wanted.trim().toLowerCase());
    if (found.length === 1) return found[0];
    throw new Error(`${found.length ? `Several ${what}s are` : `No ${what} is`} called "${wanted}". There are: ${list.map((x) => `${name(x)} (${x.id})`).join(", ") || "none"}`);
  };
  const projectOf = async (wanted: string): Promise<Project> => pick((await state()).projects, wanted, (p) => p.name, "project");
  interface Opened { project: Project; configured: boolean; sprites: SpriteMeta[]; jobs: Job[]; references: Reference[] }
  const open = async (id: string) => ask<Opened>("GET", `/projects/${id}`);
  const spriteOf = async (id: string): Promise<{ full: SpriteFull; doc: SpriteDoc; project: Project }> => {
    const full = await ask<SpriteFull>("GET", `/sprites/${encodeURIComponent(id)}`);
    return { full, doc: fromWire(full.doc), project: lookedAt((await open(full.projectId)).project, full.look) };
  };

  /** Drawing needs a look somebody decided on; the one a new project starts with fits no game. */
  const configured = async (id: string): Promise<Opened> => {
    const all = await open(id);
    if (!all.configured) throw new Error(`Nothing can be drawn for "${all.project.name}" yet: nobody has decided how it looks. Set at least the style or the palette with configure_project, better also tile, figure and rules. Take them from the game's own files or ask the person.`);
    return all;
  };
  const choicesOf = async (wanted: z.infer<typeof models>): Promise<ModelChoice[]> => {
    const { credentials } = await state();
    if (!credentials.length) throw new Error("No model is connected. connect_sprite_forge uses the agents of this computer; everything else the person connects in Spritely, under Model, Connected models.");
    return (wanted?.length ? wanted : [{} as NonNullable<typeof wanted>[number]]).map((w) => {
      const c = w.connection ? pick(credentials, w.connection, (x) => x.label, "connection") : (credentials.find((x) => x.isDefault) ?? credentials[0]);
      const model = w.model ?? c.model;
      if (!model) throw new Error(`Choose a model of ${c.label}`);
      if (c.models.length && !c.models.some((m) => m.id === model) && model !== c.model) throw new Error(`${c.label} has no model "${model}"; list_models shows them`);
      const effort = w.effort ?? c.effort;
      if (w.effort && !effortsFor(c.provider, model).includes(w.effort)) throw new Error(`${model} takes ${effortsFor(c.provider, model).join(", ") || "no effort"}, not ${w.effort}`);
      return { credentialId: c.id, model, ...(effort ? { effort } : {}) };
    });
  };

  const paletteOf = (text: string) => ask<Ramp[]>("POST", "/palette", { text });
  const lookFrom = async (l: NonNullable<z.infer<typeof OWN_LOOK>>): Promise<OwnLook> => {
    const palette = l.palette?.trim().toLowerCase() === "project" ? undefined : l.palette?.trim() ? await paletteOf(l.palette) : NEW_LOOK.palette;
    return { ...(l.style?.trim() ? { style: l.style } : {}), ...(palette ? { palette } : {}), references: l.references ?? NEW_LOOK.references };
  };

  /* ---- telling the agent ---- */

  const aboutProject = (p: Project) => ({ id: p.id, name: p.name, folder: p.folder, export_path: p.exportDir });
  const aboutSprite = (s: SpriteMeta) => ({ id: s.id, name: s.name, folder: s.folder, kind: s.kind, size: `${s.w}x${s.h}`, frames: s.frames, status: s.status, ...(s.example ? { example: true } : {}), ...(s.look ? { looks_different: true } : {}), ...(s.openTakes ? { open_takes: s.openTakes } : {}), ...(s.findings ? { findings: s.findings } : {}) });
  const aboutLook = (l: OwnLook) => ({ ...(l.style ? { style: l.style } : {}), palette: l.palette ? (l.palette.length ? l.palette.map((r) => `${r.name}: ${r.colors.join(" ")}`) : "left to the model") : "the project's", references: l.references ?? "the project's" });
  const aboutJob = (j: Job) => ({
    drawing: j.id, sprite: j.spriteId, name: j.spriteName, kind: j.kind, model: j.modelLabel, status: j.status, ...(j.error ? { error: j.error } : {}), ...(j.takeId ? { take: j.takeId } : {}),
    ...(j.retryAt ? { tries_again_in_seconds: Math.max(0, Math.round((j.retryAt - Date.now()) / 1000)) } : {}), ...(j.startedAt || j.worked ? { seconds: Math.round(workedFor(j) / 1000) } : {}),
  });
  /** Signs in a row; the place of each is its frame, and a frame without one is a space. */
  const aboutFont = (doc: SpriteDoc) => (doc.font ? { font: { between_letters: doc.font.gap, space: doc.font.space, line_height: doc.font.line, baseline: doc.pivot.y }, characters: doc.frames.map((f) => f.char ?? " ").join("") } : {});
  const aboutDoc = (doc: SpriteDoc) => ({
    size: `${doc.w}x${doc.h}`, frames: doc.frames.length, ...(doc.font ? aboutFont(doc) : { durations: doc.frames.map((f) => f.ms) }), clips: doc.clips, layers: doc.layers.map((l) => ({ name: l.name, ...(l.hidden ? { hidden: true } : {}), ...(l.guide ? { only_a_guide: true } : {}), ...(l.shows ? { shows: l.shows } : {}), ...(l.scroll === undefined ? {} : { scroll: l.scroll }), ...(l.on ? { on: l.on } : {}), ...(l.joint ? { joint: l.joint } : {}) })), pivot: doc.pivot, ...(doc.border ? { border: doc.border } : {}), colors: doc.colors.length,
    anchors: doc.frames.flatMap((f, frame) => Object.entries(f.anchors).map(([name, a]) => ({ frame, name, ...a }))),
  });
  const checked = (doc: SpriteDoc, kind: SpriteKind, p: Project) => runChecks(doc, { kind, ramps: p.palette, lock: p.lock, figure: p.figure }).map((f) => (f.fix ? `${f.text} (fix: ${f.fix})` : f.text));
  const MOST_SHOWN = 40;
  const shownFrames = (doc: SpriteDoc, wanted?: readonly number[]): number[] => (wanted?.length ? [...new Set(wanted)].filter((i) => doc.frames[i]) : doc.frames.map((_, i) => i)).slice(0, MOST_SHOWN);

  /* ---- the tools ---- */

  const READS = { readOnlyHint: true, openWorldHint: false };
  const WRITES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const DESTROYS = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
  type Hints = typeof READS | typeof WRITES;
  const tool = <S extends z.ZodRawShape>(name: string, hints: Hints, description: string, shape: S, run: (input: z.infer<z.ZodObject<S>>, signal: AbortSignal) => Promise<unknown>): void => {
    server.registerTool(name, { description, inputSchema: z.object(shape), annotations: hints }, async (input: any, context: any) => {
      const result = await run(input, context.mcpReq.signal);
      return { content: Array.isArray(result) && result[0]?.type ? (result as Content[]) : [say(result ?? "Done")] };
    });
  };

  /* projects */

  tool("list_projects", READS, "All projects. Each game is one.", {}, async () => (await state()).projects.map(aboutProject));
  tool("get_project", READS, "How a project looks (style, rules, palette, sizes), its folder, references, and how many sprites it has. `configured` says whether anything may be drawn yet.", { project }, async (i) => {
    const { project: p, configured: ready, sprites: all, references } = await open((await projectOf(i.project)).id);
    return {
      ...aboutProject(p), configured: ready, style: p.style, rules: p.rules, palette: p.palette, only_palette: p.lock, tile: p.tile, figure: p.figure,
      folder_export_paths: Object.entries(p.exportDirs).map(([folder, path]) => ({ folder, path })), references, sprites: all.length, library_folders: [...new Set(all.map((s) => s.folder).filter(Boolean))],
    };
  });
  const lookOf = async (i: Look, before?: Project) => ({
    ...(i.style !== undefined ? { style: i.style } : {}), ...(i.rules ? { rules: i.rules } : {}), ...(i.palette ? { palette: await paletteOf(i.palette) } : {}),
    ...(i.only_palette !== undefined ? { lock: i.only_palette } : {}), ...(i.tile !== undefined ? { tile: i.tile } : {}), ...(i.figure !== undefined ? { figure: i.figure } : {}),
    ...(i.folder !== undefined ? { folder: i.folder } : {}), ...(i.export_path !== undefined ? { exportDir: i.export_path } : {}),
    ...(i.folder_export_paths ? { exportDirs: { ...before?.exportDirs, ...Object.fromEntries(i.folder_export_paths.map((x) => [x.folder, x.path])) } } : {}),
  });
  tool("create_project", WRITES, "Makes a project for a game. Give its look here or later with configure_project; without one nothing can be drawn.", { name: z.string().min(1).max(80), ...LOOK }, async (i) => {
    const made = await ask<Project>("POST", "/projects", { name: i.name, ...(await lookOf(i)) });
    return { ...aboutProject(made), configured: (await open(made.id)).configured };
  });
  tool("configure_project", WRITES, "Changes how a project looks and where it is exported. Only what is given changes. The look goes into every drawing from then on.", { project, name: z.string().min(1).max(80).optional(), ...LOOK }, async (i) => {
    const p = await projectOf(i.project);
    const saved = await ask<Project>("PATCH", `/projects/${p.id}`, { ...(i.name ? { name: i.name } : {}), ...(await lookOf(i, p)) });
    return { ...aboutProject(saved), configured: (await open(p.id)).configured, style: saved.style, rules: saved.rules, ramps: saved.palette.map((r) => `${r.name} ${r.colors.length}`), only_palette: saved.lock, tile: saved.tile, figure: saved.figure };
  });
  tool("delete_project", DESTROYS, "Deletes a project with all its sprites, takes and references. This can't be undone. Only when the person asked for it.", { project_id: z.string().describe("The id, not the name") }, async (i) => {
    await ask("DELETE", `/projects/${pick((await state()).projects, i.project_id, (p) => p.id, "project").id}`);
  });

  /* the library */

  tool("list_sprites", READS, "Sprites of a project. `findings` counts what the checks found, `open_takes` what waits for a decision.", {
    project, folder: z.string().optional().describe("Only this folder and those in it"), search: z.string().optional().describe("Part of the name"), kind: KIND.optional(), status: z.enum(["draft", "approved"]).optional(),
    offset: whole(0, 100_000).default(0), limit: whole(1, 500).default(100),
  }, async (i) => {
    const all = (await open((await projectOf(i.project)).id)).sprites.filter((s) => (!i.folder || s.folder === i.folder || s.folder.startsWith(`${i.folder}/`)) && (!i.search || s.name.toLowerCase().includes(i.search.toLowerCase())) && (!i.kind || s.kind === i.kind) && (!i.status || s.status === i.status));
    return { total: all.length, sprites: all.slice(i.offset, i.offset + i.limit).map(aboutSprite) };
  });
  const thing = {
    name: z.string().min(1).max(80), description: z.string().max(20_000).optional().describe("What it is and what matters about it"), kind: KIND.default("item"), folder: z.string().max(120).optional().describe("Folder in the library, such as items/tools"),
    width: whole(4, MAX_SIDE).optional().describe("Canvas; left out, what fits the project's sizes"), height: whole(4, MAX_SIDE).optional(),
    wearer: z.string().optional().describe("outfit: id of the sprite that wears it. The outfit gets its canvas, frames and clips"),
    layers: z.array(z.object({
      name: z.string().min(1).max(40), shows: z.string().max(2000).default("").describe("What belongs on it"), scroll: z.number().min(0).max(4).optional().describe("background: pixels it moves when the view moves one; 0 stands still"),
      on: z.string().optional().describe("boss: the part that carries it"),
    })).max(12).optional().describe(`background, boss: layers or parts, back to front. Left out: ${LAYERS.background!.map((l) => l.name).join(", ")}; ${LAYERS.boss!.map((l) => l.name).join(", ")}`),
    border: whole(0, 128).optional().describe("interface: pixels at each side that stay when the game stretches it; what lies between repeats"), look: OWN_LOOK,
  };
  const things = z.array(z.object(thing)).min(1).max(200);
  const create = async (p: Project, items: z.infer<typeof things>) => ask<SpriteMeta[]>("POST", "/sprites/batch", {
    projectId: p.id, items: await Promise.all(items.map(async (t) => { const [w, h] = usualSize(t.kind, p); return { name: t.name, brief: t.description, kind: t.kind, folder: t.folder, w: t.width ?? w, h: t.height ?? h, ...(t.wearer ? { wearer: t.wearer } : {}), ...(t.layers ? { layers: t.layers } : {}), ...(t.border ? { border: t.border } : {}), ...(t.look ? { look: await lookFrom(t.look) } : {}) }; })),
  });
  tool("create_sprites", WRITES, "Makes empty sprites, to draw on yourself with draw_pixels. To have a model draw, use generate_sprites.", { project, items: things }, async (i) => (await create(await projectOf(i.project), i.items)).map(aboutSprite));
  tool("update_sprites", WRITES, "Changes name, folder, kind, description, status or look of sprites. `example` shows an approved sprite to models as a pattern for the look.", {
    sprites, name: z.string().min(1).max(80).optional(), folder: z.string().max(120).optional(), kind: KIND.optional(), description: z.string().max(20_000).optional(), status: z.enum(["draft", "approved"]).optional(), example: z.boolean().optional(),
    look: OWN_LOOK, like_the_project: z.boolean().default(false).describe("Takes a look of its own away again"),
  }, async ({ sprites: ids, description, look, like_the_project, ...patch }) => (await ask<SpriteMeta[]>("PATCH", "/sprites", { ids, patch: { ...patch, ...(description === undefined ? {} : { brief: description }), ...(like_the_project ? { look: null } : look ? { look: await lookFrom(look) } : {}) } })).map(aboutSprite));
  tool("duplicate_sprites", WRITES, "Copies sprites.", { sprites }, async (i) => (await ask<SpriteMeta[]>("POST", "/sprites/duplicate", { ids: i.sprites })).map(aboutSprite));
  tool("delete_sprites", DESTROYS, "Deletes sprites with their takes and versions. This can't be undone. Only when the person asked for it. Exported files stay.", { sprites }, async (i) => {
    /* an id that is wrong must not stop halfway */
    for (const id of i.sprites) await ask("GET", `/sprites/${encodeURIComponent(id)}`);
    await ask("POST", "/sprites/delete", { ids: i.sprites });
  });

  /* looking and drawing */

  tool("view_sprite", READS, "Shows a sprite, or one of its takes, enlarged with numbered frames and a line every 8 pixels, with its data and what the checks found.", {
    sprite, take: z.string().optional().describe("Id of a take to see instead"), frames: z.array(whole(0, MAX_FRAMES - 1)).optional().describe(`Only these; ${MOST_SHOWN} at most`),
    in_the_game: z.boolean().default(false).describe("Also as a game puts it together: ground out of blocks, the layers of a background, a panel at several sizes"),
  }, async (i) => {
    const { full, doc: own, project: p } = await spriteOf(i.sprite);
    const take = i.take ? pick(await ask<Take[]>("GET", `/sprites/${full.id}/takes`), i.take, (t) => t.id, "take") : undefined;
    const doc = take ? fromWire(take.doc) : own;
    const frames = shownFrames(doc, i.frames);
    if (!frames.length) throw new Error(`This has frames 0 to ${doc.frames.length - 1}`);
    const inGame = i.in_the_game ? staged(doc, frames[0]) : undefined;
    return [picture(contactSheet(doc, frames)), ...(inGame ? [laidPicture(inGame, doc)] : []), say({ ...aboutSprite(full), description: full.brief, ...(full.look ? { look: aboutLook(full.look) } : {}), ...aboutDoc(doc), shown: frames, findings: checked(doc, full.kind, p) })];
  });
  tool("read_pixels", READS, "The pixels of a sprite as text, in the language draw_pixels takes.", { sprite, frames: z.array(whole(0, MAX_FRAMES - 1)).max(MOST_SHOWN).optional().describe("Left out, the first 8") }, async (i) => {
    const { doc, project: p } = await spriteOf(i.sprite);
    return `${encodeKeys(doc, p.palette)}\n${encodeFrames(doc, i.frames ?? shownFrames(doc).slice(0, 8))}`;
  });

  /** Saves over the version that was read, and keeps that one. */
  const save = async (full: SpriteFull, doc: SpriteDoc, label: string) => {
    const wire: DocWire = toWire(doc);
    fromWire(wire);
    await ask("PUT", `/sprites/${full.id}/doc`, { doc: wire, rev: full.rev, ...(isBlank(fromWire(full.doc)) ? {} : { remember: label }) });
  };
  tool("draw_pixels", WRITES, `Draws on a sprite yourself, without a model. The version before is kept. Returns the frames as they look now.\n${SCRIPT}`, { sprite, script: z.string().min(1).max(400_000), layer: z.string().optional().describe("Layer to begin on; left out, the top one") }, async (i) => {
    const { full, doc, project: p } = await spriteOf(i.sprite);
    const painter = new Painter(doc, { ramps: p.palette, lock: p.lock, grow: true });
    painter.feed(`${encodeKeys(doc, p.palette)}\n${i.layer ? `@layer ${i.layer}\n` : ""}`);
    painter.feed(i.script);
    painter.end();
    /* clips, layers and times count too, without a pixel drawn */
    if (JSON.stringify(toWire(painter.doc)) === JSON.stringify(toWire(fromWire(full.doc)))) throw new Error(`Nothing changed: ${painter.warnings.join("; ") || "there was no command in it that draws something new"}`);
    await save(full, painter.doc, "Before an agent drew on it");
    const touched = [...painter.touched].sort((a, b) => a - b);
    return [picture(contactSheet(painter.doc, shownFrames(painter.doc, touched.length ? touched : undefined))), say({ frames_drawn: touched, ...(painter.warnings.length ? { warnings: painter.warnings } : {}), findings: checked(painter.doc, full.kind, p) })];
  });
  tool("edit_sprite", WRITES, "Changes frames, clips, layers, colours, canvas and points of a sprite, one step after the other, and repairs what the checks found. All steps are done or none; the version before is kept. Frame numbers are those after the steps before.", { sprite, steps: z.array(change).min(1).max(100) }, async (i) => {
    const { full, doc: before, project: p } = await spriteOf(i.sprite);
    let doc = before;
    i.steps.forEach((c, n) => { try { doc = changed(doc, c, p, full.kind); } catch (error) { throw new Error(`Step ${n + 1} (${c.do}): ${error instanceof Error ? error.message : error}. Nothing was changed.`); } });
    await save(full, doc, "Before an agent changed it");
    return [picture(contactSheet(doc, shownFrames(doc))), say({ ...aboutDoc(doc), findings: checked(doc, full.kind, p) })];
  });
  tool("make_blocks", WRITES, `Cuts every edge and corner a map can need from a finished tile that repeats, without a model: ${MASKS.corners.length} blocks that meet without seams, as a new sprite. The export says which frame is for which neighbours. Use it for ground, walls, ores, and earth that passes into stone.`, {
    fill: z.string().describe("Id of the tile that is the material"), edge: z.string().optional().describe("Id of a tile that grows on its edges, such as grass; left out, edges are lit and shaded"),
    beside: z.string().optional().describe("Id of a tile that lies beside it instead of nothing, such as stone beside earth"), grows: z.enum(["around", "top"]).default(TERRAIN.grows),
    depth: whole(0, 24).default(TERRAIN.depth).describe("Pixels the edge goes in"), rough: whole(0, 8).default(TERRAIN.rough).describe("How uneven the outline is; 0 is straight"), outline: z.boolean().default(TERRAIN.outline),
    inner_corners: z.boolean().default(TERRAIN.corners).describe(`Without them ${MASKS.sides.length} blocks`), slopes: z.boolean().default(TERRAIN.slopes).describe("Also slopes on the ground and under ceilings, half blocks, and what lies beside those; about three times as many blocks"), name: z.string().max(80).optional(), folder: z.string().max(120).optional(),
  }, async (i) => {
    const [fill, edge, under] = await Promise.all([i.fill, i.edge, i.beside].map((id) => (id ? spriteOf(id) : undefined)));
    const doc = makeTerrain({ fill: fill!.doc, edge: edge?.doc, under: under?.doc, grows: i.grows, depth: i.depth, rough: i.rough, outline: i.outline, corners: i.inner_corners, slopes: i.slopes, ramps: fill!.project.palette });
    const made = await ask<SpriteMeta>("POST", "/sprites", { projectId: fill!.full.projectId, name: i.name ?? `${fill!.full.name} blocks`, folder: i.folder ?? fill!.full.folder, kind: "tile", look: fill!.full.look, doc: toWire(doc) });
    return [laidPicture(layTerrain(doc, sampleOf(doc), under?.doc), doc), say(aboutSprite(made))];
  });
  tool("make_font", WRITES, `Makes a pixel font without a model: ${BASIC.length} characters of ASCII and ${ACCENTS.length} accented letters and signs, one frame each. The export adds a BMFont file (.fnt) that game engines read. A model can restyle it afterwards with request_drawings.`, {
    project, name: z.string().max(80).optional(), folder: z.string().max(120).optional(),
    size: whole(1, 3).default(FONT.size).describe("1, 2 or 3: capital letters 7, 14 or 21 pixels high"), bold: z.boolean().default(FONT.bold).describe("From size 2 on"), accents: z.boolean().default(FONT.accents),
    color: z.string().describe("#rrggbb or a tone of the palette such as gold3"), outline: z.string().optional().describe("Its colour; left out, none"), shadow: z.string().optional().describe("Its colour; left out, none"), shade: z.boolean().default(FONT.shade).describe("Lighter at the top, darker at the bottom"),
    sample: z.string().max(200).optional().describe("Text the returned picture shows"),
  }, async (i) => {
    const p = await projectOf(i.project), color = (c?: string) => (c ? colorOf(c, p.palette) : undefined);
    const doc = makeFont({ size: i.size, bold: i.bold, accents: i.accents, shade: i.shade, color: color(i.color)!, outline: color(i.outline), shadow: color(i.shadow), ramps: p.palette });
    const made = await ask<SpriteMeta>("POST", "/sprites", { projectId: p.id, name: i.name ?? `Font ${i.size * CAPITAL}`, folder: i.folder ?? "", kind: "interface", doc: toWire(doc) });
    return [laidPicture(writeText(doc, i.sample?.trim() ? i.sample : sampleText(doc)), doc), say({ ...aboutSprite(made), ...aboutFont(doc) })];
  });
  tool("refit_outfit", WRITES, "Puts an outfit on its wearer as that is drawn now, after the wearer was changed or got new animations. New frames get the outfit carried over from the first one.", { sprite }, async (i) => {
    const { full, doc, project: p } = await spriteOf(i.sprite);
    if (!isOutfit(doc)) throw new Error(`${full.name} is no outfit`);
    const next = refit(doc, (await spriteOf(doc.layers[guideOf(doc)].guide!)).doc);
    await save(full, next, "Before the body was fetched again");
    return [picture(contactSheet(next, shownFrames(next))), say({ ...aboutDoc(next), findings: checked(next, full.kind, p) })];
  });
  tool("move_parts", WRITES, "Adds an animation to a boss by moving its parts, without a model: a ready-made motion, or poses of your own. A part turns around its joint and takes along what hangs on it. A clip of the same name is replaced.", {
    sprite, motion: z.enum(MOTIONS.map((m) => m.id) as [MotionId, ...MotionId[]]).optional().describe(MOTIONS.map((m) => `${m.id}: ${m.label}`).join("; ")), part: z.string().optional().describe("strike: the part that strikes"),
    strength: z.number().min(0.2).max(3).default(1).describe("Of a ready-made motion"),
    poses: z.array(z.object({ parts: z.array(z.object({ part: z.string(), dx: whole(-MAX_SIDE, MAX_SIDE).default(0), dy: whole(-MAX_SIDE, MAX_SIDE).default(0), angle: z.number().min(-360).max(360).default(0).describe("Degrees clockwise") })) })).min(1).max(60).optional().describe("Instead of a motion: one per frame, against how the parts were drawn"),
    name: z.string().max(60).optional().describe("Of the clip; left out, the motion"), ms: whole(20, 5000).optional().describe("How long each frame shows"), loop: z.enum(["loop", "once", "pingpong"]).optional(),
  }, async (i) => {
    const { full, doc, project: p } = await spriteOf(i.sprite);
    if (partsOf(doc).length < 2) throw new Error(`${full.name} has no parts to move; draw it as kind "boss", or put its parts on layers`);
    const ready = MOTIONS.find((m) => m.id === i.motion);
    if (!ready && !i.poses?.length) throw new Error("Give a `motion` or `poses`");
    if (i.part && !partsOf(doc).some((l) => l.name.toLowerCase() === i.part!.toLowerCase())) throw new Error(`There is no part "${i.part}"; there are: ${partsOf(doc).map((l) => l.name).join(", ")}`);
    const poses = i.poses?.length ? i.poses.map((f): Pose => Object.fromEntries(f.parts.map(({ part, ...turn }) => [part, turn]))) : motionPoses(doc, ready!.id, i.strength, i.part);
    const name = i.name ?? ready?.id ?? "move";
    const next = addPoses(doc, { name, loop: i.loop ?? ready?.loop ?? "loop", ms: i.ms ?? ready?.ms ?? 100, poses });
    await save(full, next, "Before its parts were moved");
    const clip = next.clips.find((c) => c.name === name.trim().replace(/\s+/g, "-"))!;
    return [picture(contactSheet(next, shownFrames(next, Array.from({ length: clip.to - clip.from + 1 }, (_, n) => clip.from + n)))), say({ ...aboutDoc(next), findings: checked(next, full.kind, p) })];
  });
  tool("list_versions", READS, "Older versions of a sprite, newest first. One is kept whenever something replaces the drawing.", { sprite }, async (i) =>
    (await ask<{ id: string; label: string; createdAt: number; doc: DocWire }[]>("GET", `/sprites/${encodeURIComponent(i.sprite)}/history`)).map((v) => ({ version: v.id, label: v.label, at: new Date(v.createdAt).toISOString(), size: `${v.doc.w}x${v.doc.h}`, frames: v.doc.frames.length })));
  tool("restore_version", WRITES, "Brings an older version back; the drawing of now is kept as a version.", { version: z.string() }, async (i) => aboutSprite(await ask<SpriteFull>("POST", `/history/${encodeURIComponent(i.version)}/restore`)));

  /* having things drawn */

  const over = (j: Job) => ["done", "failed", "cancelled"].includes(j.status);
  /** What a batch may take of the allowance, together with what is in line before it. */
  const allowance = async (list: Job[]) => {
    const sum = (all: Job[]) => all.reduce((n, j) => n + (j.pictures ?? 0), 0), here = sum(list);
    if (!here) return {};
    const line = sum((await open(list[0].projectId)).jobs.filter((j) => !over(j)));
    return { allowance: { pictures_at_most: here, with_all_in_line: Math.max(line, here), note: "Each picture uses up the person's plan. Antigravity's may be used up after about five; with Codex on ChatGPT Plus one walking person took about a tenth of five hours' allowance. Tell the person when this is a lot. stop_drawings costs nothing for what has not begun." } };
  };
  const started = async (list: Job[]) => ({ started: list.length, ...(await allowance(list)), drawings: list.map((j) => ({ drawing: j.id, sprite: j.spriteId, name: j.spriteName, model: j.modelLabel, status: j.status })), next: "Call wait_for_drawings with these ids until all are over." });
  /** Kinds that are drawn in layers or on a body have no frames of their own to plan. */
  const planless = (kind: SpriteKind) => kind === "outfit" || kind === "background" || kind === "boss";
  const FIT = z.enum(["model", "program"]).default("model").describe("outfit: after the first frame a program carries it to the others; with \"model\" a model then corrects each of them, which costs more");
  const enqueue = (ids: string[], kind: JobKind, choices: ModelChoice[], variants: number, params: JobParams) => {
    const count = ids.length * choices.length * variants;
    if (count > 600) throw new Error(`That is ${count} drawings; 600 at once is the most`);
    return ask<Job[]>("POST", "/jobs", { ids, kind, choices, variants, params });
  };
  tool("generate_sprites", { ...WRITES, openWorldHint: true }, "Makes new sprites and has a model draw them in the look of the project, which has to be configured. Returns at once; drawings queue and several run at the same time. Each uses up the person's allowance or money.", {
    project, items: things,
    plan: z.enum(PLANS.map((p) => p.id) as [string, ...string[]]).optional().describe(`Which frames each gets; left out, what is usual for its kind. ${PLANS.map((p) => `${p.id}: ${p.label}, ${planFrames(p)} frame${planFrames(p) > 1 ? "s" : ""}`).join("; ")}`),
    clips: clips.max(20).optional().describe("Animations of your own instead of a plan"),
    instructions: z.string().max(20_000).optional().describe("For all of them, such as \"a matching set\""), outfit_frames: FIT, ...asked,
  }, async (i) => {
    const { project: p } = await configured((await projectOf(i.project)).id);
    const choices = await choicesOf(i.models);
    if (i.items.length * choices.length * i.variants > 600) throw new Error("600 drawings at once is the most");
    const made = await create(p, i.items);
    const groups = new Map<string, string[]>();
    made.forEach((s, n) => { const plan = planless(i.items[n].kind) ? "single" : i.clips?.length ? "" : (i.plan ?? usualPlan(i.items[n].kind)); groups.set(plan, [...(groups.get(plan) ?? []), s.id]); });
    const list: Job[] = [];
    for (const [plan, ids] of groups)
      list.push(...(await enqueue(ids, "draw", choices, i.variants, { instructions: i.instructions ?? "", clips: plan ? PLANS.find((x) => x.id === plan)!.clips : i.clips, ...(i.outfit_frames === "program" ? { fit: "program" as const } : {}), passes: i.second_looks, referenceIds: i.references })));
    return started(list);
  });
  tool("request_drawings", { ...WRITES, openWorldHint: true }, "Has a model work on sprites that exist: `change` them, `redraw` them from the description, `animate` (adds clips) or draw frames `in_between`. The result is a take; the sprite stays until decide_take. Animations of one sprite can be asked for one by one and drawn at the same time: each take only adds its own. The project has to be configured.", {
    sprites, what: z.enum(["change", "redraw", "animate", "in_between"]),
    instructions: z.string().max(20_000).optional().describe("What to change, or anything to add"),
    remarks: z.array(z.object({
      text: z.string().min(1).max(2000), frame: whole(0, MAX_FRAMES - 1).default(0).describe("The frame the place is on"), only_this_frame: z.boolean().default(false),
      x: whole(0, MAX_SIDE - 1).optional().describe("The place, as a box in pixels; left out, the whole picture"), y: whole(0, MAX_SIDE - 1).optional(), width: whole(1, MAX_SIDE).optional(), height: whole(1, MAX_SIDE).optional(),
    })).max(40).optional().describe("change: what is wrong, and where"),
    frames: z.array(whole(0, MAX_FRAMES - 1)).optional().describe("change: only these frames"),
    animations: z.array(z.string()).max(8).optional().describe(`animate: ready-made ones: ${CLIP_IDEAS.map((c) => c.name).join(", ")}; for interface pieces ${STATE_IDEAS.map((c) => c.name).join(", ")}`),
    clips: clips.max(20).optional().describe("animate, redraw: animations of your own"),
    from: whole(0, MAX_FRAMES - 1).optional().describe("in_between: after this frame"), to: whole(0, MAX_FRAMES - 1).optional().describe("in_between: before this one; left out, the next"), count: whole(1, 8).default(1).describe("in_between: how many"),
    layer: z.string().optional().describe("change, redraw: only this layer of a background or part of a boss"), outfit_frames: FIT,
    take: z.string().optional().describe("Start from this take instead of the sprite"), ...asked,
  }, async (i) => {
    if (i.what === "change" && !i.instructions?.trim() && !i.remarks?.length) throw new Error("Say what to change, with `instructions` or `remarks`");
    const ideas = (i.animations ?? []).map((name) => { const c = [...CLIP_IDEAS, ...STATE_IDEAS].find((x) => x.name === name); if (!c) throw new Error(`There is no ready-made animation "${name}"; describe it in \`clips\``); return c; });
    const plan = [...ideas, ...(i.clips ?? [])];
    if (i.what === "animate" && !plan.length) throw new Error("Say which animation, with `animations` or `clips`");
    if (i.take && i.sprites.length > 1) throw new Error("A take belongs to one sprite");
    const metas = await Promise.all(i.sprites.map((id) => ask<SpriteFull>("GET", `/sprites/${encodeURIComponent(id)}`)));
    for (const id of new Set(metas.map((s) => s.projectId))) await configured(id);
    if (i.what === "in_between") { const from = need(i.from, "after which frame, with `from`"); for (const s of metas) if (Math.max(from, i.to ?? from + 1) >= s.frames && !i.take) throw new Error(`${s.name} has frames 0 to ${s.frames - 1}`); }
    const remarks = i.remarks?.map((r, n): Remark => ({
      id: String(n + 1), text: r.text, at: r.frame, ...(r.only_this_frame ? { frames: [r.frame] } : {}), strokes: [],
      spans: r.x === undefined || r.y === undefined ? [] : Array.from({ length: Math.min(r.height ?? 1, MAX_SIDE - r.y) }, (_, k): [number, number, number] => [r.y! + k, r.x!, Math.min(MAX_SIDE, r.x! + (r.width ?? 1)) - 1]),
    }));
    const kind = ({ change: "edit", redraw: "draw", animate: "animate", in_between: "inbetween" } as const)[i.what];
    return started(await enqueue(i.sprites, kind, await choicesOf(i.models), i.variants, {
      instructions: i.instructions ?? "", passes: i.second_looks, referenceIds: i.references, ...(plan.length && (kind === "animate" || kind === "draw") ? { clips: plan } : {}), ...(i.frames?.length ? { frames: i.frames } : {}), ...(remarks ? { remarks } : {}),
      ...(i.layer ? { layer: i.layer } : {}), ...(i.outfit_frames === "program" ? { fit: "program" as const } : {}), ...(i.take ? { takeId: i.take } : {}), ...(kind === "inbetween" ? { between: { from: i.from!, to: i.to ?? i.from! + 1, count: i.count } } : {}),
    }));
  });
  const drawings = z.array(z.string()).min(1).max(600).describe("Ids of drawings");
  const jobsOf = async (ids: readonly string[]): Promise<Job[]> => ask<Job[]>("GET", `/jobs?ids=${ids.map(encodeURIComponent).join(",")}`);
  tool("wait_for_drawings", READS, "Waits until drawings are over, or until the time is up, and says how they stand. Call it again for those that go on. A drawing that is `waiting` has reached a limit and goes on by itself, or needs the person when it has no time; retry_drawings can give it to another model. `seconds` is the time it was worked on.", { drawings, seconds: whole(0, 600).default(45).describe(`Longest wait. After ${LONGEST_WAIT} it answers anyway, since many agents give up on a tool after a minute`) }, async (i, signal) => {
    const end = Date.now() + Math.min(i.seconds, LONGEST_WAIT) * 1000;
    let list = await jobsOf(i.drawings);
    while (Date.now() < end && !signal.aborted && list.some((j) => !over(j) && !(j.status === "waiting" && !j.retryAt))) {
      await new Promise((done) => setTimeout(done, Math.min(700, Math.max(1, end - Date.now()))));
      list = await jobsOf(i.drawings);
    }
    return { all_over: list.every(over), drawings: list.map(aboutJob) };
  });
  tool("list_drawings", READS, "The queue of a project, newest first.", { project, status: z.enum(["active", "done", "failed", "cancelled", "all"]).default("active"), limit: whole(1, 300).default(50) }, async (i) => {
    const list = (await open((await projectOf(i.project)).id)).jobs.filter((j) => i.status === "all" || (i.status === "active" ? !over(j) : j.status === i.status));
    return { total: list.length, drawings: list.slice(0, i.limit).map(aboutJob) };
  });
  tool("stop_drawings", DESTROYS, "Stops drawings. What they had so far is thrown away.", { drawings }, async (i) => (await ask<Job[]>("POST", "/jobs/cancel", { ids: i.drawings })).map(aboutJob));
  tool("retry_drawings", { ...WRITES, openWorldHint: true }, "Runs failed, stopped or waiting drawings again from where they stopped, with another model if one is given. What was delivered or painted by then is used. Claude Code goes on even when Codex and Antigravity have nothing left to paint with: it then writes the pixels itself.", { drawings, models: models.describe("One model; left out, the same as before") }, async (i) => {
    await ask("POST", "/jobs/retry", { ids: i.drawings, ...(i.models?.length ? { choice: (await choicesOf(i.models))[0] } : {}) });
    return (await jobsOf(i.drawings)).map(aboutJob);
  });
  tool("clear_drawings", WRITES, "Takes finished, failed and stopped drawings off the list. Sprites and takes stay.", { project }, async (i) => { await ask("POST", "/jobs/clear", { projectId: (await projectOf(i.project)).id }); });

  tool("list_takes", READS, "Results of drawings for a sprite, newest first. Look at one with view_sprite.", { sprite }, async (i) =>
    (await ask<Take[]>("GET", `/sprites/${encodeURIComponent(i.sprite)}/takes`)).map((t) => ({ take: t.id, model: t.label, status: t.status, note: t.note, ...(t.remark ? { remark: t.remark } : {}), size: `${t.doc.w}x${t.doc.h}`, frames: t.doc.frames.length, findings: t.findings.map((f) => f.text) })));
  tool("decide_take", WRITES, "Uses a take as the sprite (the version before is kept; new animations are added to what the sprite has by now), turns it down, or opens it again. A remark on a take turned down goes into the next drawings of that sprite.", {
    take: z.string(), decision: z.enum(["use", "turn_down", "reopen"]), remark: z.string().max(2000).optional().describe("turn_down: why"), keep_as_rule: z.boolean().default(false).describe("The remark also becomes a rule for the whole project"),
  }, async (i) => {
    const path = `/takes/${encodeURIComponent(i.take)}`;
    if (i.decision === "use") return aboutSprite(await ask<SpriteFull>("POST", `${path}/use`));
    const take = await ask<Take>("PATCH", path, { status: i.decision === "reopen" ? "open" : "rejected", ...(i.remark === undefined ? {} : { remark: i.remark }) });
    if (i.keep_as_rule && i.decision === "turn_down" && i.remark?.trim()) {
      const { full: _, project: p } = await spriteOf(take.spriteId);
      await ask("PATCH", `/projects/${p.id}`, { rules: [...p.rules, i.remark.trim()] });
    }
    return { take: take.id, status: take.status, remark: take.remark };
  });

  /* pictures from elsewhere */

  const from = { path: z.string().optional().describe("PNG inside the project's folder, relative to it"), png: z.string().max(12_000_000).optional().describe("Or the PNG itself, as base64") };
  const fileOf = (p: Project, path: string) => reach("GET", `/projects/${p.id}/file?path=${encodeURIComponent(path)}`);
  const bytesOf = async (p: Project, i: { path?: string; png?: string }): Promise<Uint8Array> => {
    if (i.path) return new Uint8Array(await (await fileOf(p, i.path)).arrayBuffer());
    if (i.png) return new Uint8Array(Buffer.from(i.png.replace(/^data:image\/png;base64,/, ""), "base64"));
    throw new Error("Give a `path` or a `png`");
  };
  const nameOf = (path?: string) => path?.split(/[\\/]/).at(-1)!.replace(/\.\w+$/, "");
  tool("add_reference", WRITES, "Adds a picture models look at while drawing.", { project, name: z.string().max(80).optional(), ...from, note: z.string().max(1000).optional().describe("What to learn from it"), always: z.boolean().default(false).describe("Show it with every drawing") }, async (i) => {
    const p = await projectOf(i.project);
    return ask<Reference>("POST", "/references", { projectId: p.id, name: i.name ?? nameOf(i.path), note: i.note, always: i.always, png: Buffer.from(await bytesOf(p, i)).toString("base64") });
  });
  const reference = z.string().describe("Id of the reference");
  tool("view_reference", READS, "Shows a reference picture.", { reference }, async (i) => [picture(new Uint8Array(await (await reach("GET", `/references/${encodeURIComponent(i.reference)}/png`)).arrayBuffer()))]);
  tool("update_reference", WRITES, "Changes the name or note of a reference, or whether it is always shown.", { reference, name: z.string().max(80).optional(), note: z.string().max(1000).optional(), always: z.boolean().optional() }, async ({ reference: id, ...patch }) => ask<Reference>("PATCH", `/references/${encodeURIComponent(id)}`, patch));
  tool("delete_reference", DESTROYS, "Deletes a reference picture from the project.", { reference }, async (i) => { await ask("DELETE", `/references/${encodeURIComponent(i.reference)}`); });

  tool("list_project_files", READS, "What lies in the game's folder.", { project, path: z.string().default("").describe("Folder inside it, relative") }, async (i) => ask<FileList>("GET", `/projects/${(await projectOf(i.project)).id}/files?path=${encodeURIComponent(i.path)}`));
  tool("read_project_file", READS, "Shows a picture of the game's folder, or the beginning of a text file.", { project, path: z.string() }, async (i) => {
    const p = await projectOf(i.project);
    const type = /\.(png|jpe?g|gif|webp)$/i.exec(i.path)?.[1].toLowerCase();
    if (type) return [{ type: "image", data: Buffer.from(await (await fileOf(p, i.path)).arrayBuffer()).toString("base64"), mimeType: `image/${type.replace("jpg", "jpeg")}` }];
    const { text, cut } = await ask<{ text?: string; cut: boolean }>("GET", `/projects/${p.id}/text?path=${encodeURIComponent(i.path)}`);
    if (text === undefined) throw new Error("That is not a text file");
    return cut ? `${text}\n[cut off here]` : text;
  });
  tool("import_picture", WRITES, "Makes a PNG into a sprite: finds its true pixel size, cuts a sheet into frames and matches the palette. Aseprite data of the same name beside it (.json) is used for the frames.", {
    project, ...from, name: z.string().max(80).optional(), kind: KIND.default("item"), folder: z.string().max(120).optional().describe("Folder in the library"),
    frame_width: whole(1, MAX_SIDE).optional().describe("Size of a frame, when it is a sheet"), frame_height: whole(1, MAX_SIDE).optional(),
    each_frame_a_sprite: z.boolean().default(false), rows_are_clips: z.boolean().default(true), pixel_size: whole(1, 64).optional().describe("Screen pixels per art pixel; left out, it is measured"),
    clear_background: z.boolean().default(true).describe("Makes a flat background transparent; never for tiles"), match_palette: z.boolean().optional().describe("Left out, as the project has it"), most_colors: whole(2, 255).default(48),
  }, async (i) => {
    const p = await projectOf(i.project);
    const png = decodePng(await bytesOf(p, i), 8192);
    const image = { w: png.w, h: png.h, data: png.rgba };
    const data = i.path && !i.frame_width ? await fileOf(p, i.path.replace(/\.\w+$/, ".json")).then((r) => r.json(), () => undefined) : undefined;
    const sheet = data ? readSheet(data) : undefined;
    const source: Source = { name: i.name ?? nameOf(i.path) ?? "Imported", image, ...(sheet ? { scale: 1, ox: 0, oy: 0, sheet } : detectScale(image)) };
    const cell = i.frame_width || i.frame_height ? ([i.frame_width ?? i.frame_height!, i.frame_height ?? i.frame_width!] as const) : undefined;
    const made = cutSprites(source, { pixel: i.pixel_size, clear: i.clear_background && i.kind !== "tile", palette: (i.match_palette ?? p.lock) ? paletteColors(p.palette) : undefined, limit: i.most_colors, cell, rows: i.rows_are_clips, split: i.each_frame_a_sprite });
    if (!made.length) throw new Error(`Nothing came out of it. A sprite is ${MAX_SIDE} pixels at most; give the size of a frame when this is a sheet.`);
    const saved: SpriteMeta[] = [];
    for (const m of made) saved.push(await ask<SpriteMeta>("POST", "/sprites", { projectId: p.id, name: m.name, folder: i.folder, kind: i.kind, doc: toWire(m.doc) }));
    return { pixel_size: i.pixel_size ?? source.scale, sprites: saved.map(aboutSprite) };
  });

  tool("export_sprites", DESTROYS, "Writes sprites into the game, at the project's export path. Files of the same name there are replaced.", {
    project, sprites: z.array(z.string()).max(5000).optional().describe("Ids; left out, all that fit the next two"), folder: z.string().optional().describe("Only this folder of the library and those in it"), only_approved: z.boolean().default(false),
    path: z.string().max(500).optional().describe("Somewhere else than the export path, this time"),
    sheet: z.boolean().default(true).describe("One picture with all frames"), data: z.boolean().default(true).describe("Aseprite's JSON: frames, times, clips, pivot, points"), frames: z.boolean().default(false).describe("One picture per frame"), gif: z.boolean().default(false), text: z.boolean().default(false), layers: z.boolean().default(false), atlas: z.boolean().default(false).describe("All sprites in one picture"),
    layout: z.enum(["clips", "strip", "grid"]).default("clips"), gap: whole(0, 16).default(0), scale: whole(1, 16).default(1), keep_folders: z.boolean().default(true),
  }, async (i) => {
    const p = await projectOf(i.project);
    const all = (await open(p.id)).sprites;
    const strange = i.sprites?.filter((id) => !all.some((s) => s.id === id)) ?? [];
    if (strange.length) throw new Error(`Not in this project: ${strange.join(", ")}`);
    const ids = all.filter((s) => (!i.sprites || i.sprites.includes(s.id)) && (!i.folder || s.folder === i.folder || s.folder.startsWith(`${i.folder}/`)) && (!i.only_approved || s.status === "approved")).map((s) => s.id);
    if (!ids.length) throw new Error("No sprite fits that");
    const written = await ask<{ files: number; dirs: string[] }>("POST", "/export", {
      projectId: p.id, ids, to: "folder", ...(i.path === undefined ? {} : { dir: i.path }),
      options: { sheet: i.sheet, data: i.data, frames: i.frames, gif: i.gif, text: i.text, layers: i.layers, atlas: i.atlas, layout: i.layout, gap: i.gap, scale: i.scale, folders: i.keep_folders },
    });
    return { sprites: ids.length, files_written: written.files, folders: written.dirs };
  });

  /* who draws, and how many at once */

  const MOST_LISTED = 60;
  const aboutConnection = (c: Credential) => ({
    connection: c.id, label: c.label, provider: c.provider, model: c.model, ...(c.effort ? { effort: c.effort } : {}), efforts: effortsFor(c.provider, c.model), parallel: c.parallel, default: c.isDefault, ...(c.needsReconnect ? { needs_the_person_to_sign_in: true } : {}),
    models: c.models.slice(0, MOST_LISTED), ...(c.models.length > MOST_LISTED ? { more_models: c.models.length - MOST_LISTED } : {}),
  });
  tool("list_models", READS, "The connections that can draw: their models, which is the default, and how many drawings each works on at the same time.", { check: z.boolean().default(false).describe("Also look which agents Sprite Forge finds on this computer; takes some seconds") }, async (i) => {
    const forge = i.check ? await ask<ForgeStatus>("GET", "/forge") : undefined;
    return { connections: (await state()).credentials.map(aboutConnection), ...(forge ? { sprite_forge: { ...forge, agents: forge.agents.map(({ outUntil, ...a }) => ({ ...a, ...(outUntil ? { allowance_used_up_for_seconds: Math.max(0, Math.round((outUntil - Date.now()) / 1000)) } : {}) })) } } : {}) };
  });
  tool("configure_generation", WRITES, "Sets how a connection draws: the model it uses by itself, its effort, and how many drawings run at the same time. More at once is quicker and uses up a plan's limit sooner; what is running when the number goes down is finished.", {
    connection: z.string().optional().describe("Id or label from list_models; left out, the default one"),
    parallel: whole(1, MAX_PARALLEL).optional().describe("Drawings at the same time. In Sprite Forge it counts for each agent (Codex, Antigravity, Claude Code)"),
    model: z.string().max(120).optional(), effort: z.enum(["auto", "low", "medium", "high", "xhigh", "max"]).optional(), make_default: z.boolean().optional(),
  }, async (i) => {
    const [{ credentialId, model }] = await choicesOf([{ connection: i.connection, model: i.model }]);
    const c = (await state()).credentials.find((x) => x.id === credentialId)!;
    if (i.effort && i.effort !== "auto" && !effortsFor(c.provider, model).includes(i.effort)) throw new Error(`${model} takes ${effortsFor(c.provider, model).join(", ") || "no effort"}, not ${i.effort}`);
    return aboutConnection(await ask<Credential>("PATCH", `/credentials/${credentialId}`, { ...(i.parallel ? { parallel: i.parallel } : {}), ...(i.model ? { model } : {}), ...(i.effort ? { effort: i.effort === "auto" ? null : i.effort } : {}), ...(i.make_default ? { isDefault: true } : {}) }));
  });
  tool("connect_sprite_forge", WRITES, "Connects Sprite Forge, which draws with the Codex, Antigravity or Claude Code of this computer, and makes it the default. Says what is missing.", {}, async () => aboutConnection(await ask<Credential>("POST", "/credentials", { provider: "forge" })));

  return server;
};
