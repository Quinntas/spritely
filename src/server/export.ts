/** Everything a game needs, for one sprite or for hundreds. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { zipSync } from "fflate";
import { GIFEncoder } from "gifenc";
import { artOf, colorWords, contentBox, flatten, playOrder, type SpriteDoc } from "../shared/doc.ts";
import { fontFile, isFont } from "../shared/font.ts";
import { hexToRgb, type Ramp } from "../shared/palette.ts";
import { encodeFrames, encodeKeys } from "../shared/script.ts";
import { packRects, planSheet, sheetData } from "../shared/sheet.ts";
import type { ExportOptions } from "../shared/types.ts";
import { blankPicture, encodePng, paint } from "./png.ts";

export interface Entry { name: string; folder: string; doc: SpriteDoc; /** Whose names the text uses for colours. */ ramps?: readonly Ramp[] }

/** Safe in file names on every system. */
export const fileName = (text: string): string =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "") || "sprite";

const sheet = (doc: SpriteDoc, options: ExportOptions, layer?: number): Uint8Array => {
  const plan = planSheet(doc, options);
  const out = blankPicture(plan.w * options.scale, plan.h * options.scale);
  const words = colorWords(doc.colors);
  for (const cell of plan.cells) paint(out, flatten(doc, cell.frame, layer), doc.w, doc.h, words, cell.x * options.scale, cell.y * options.scale, options.scale);
  return encodePng(out);
};

const gif = (doc: SpriteDoc, frames: readonly number[], scale: number): Uint8Array => {
  const encoder = GIFEncoder();
  const palette = [[0, 0, 0], ...doc.colors.map((c) => hexToRgb(c))];
  while (palette.length < 4) palette.push([0, 0, 0]);
  const w = doc.w * scale;
  const h = doc.h * scale;
  for (const i of frames) {
    const px = flatten(doc, i);
    const big = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) big[y * w + x] = px[Math.floor(y / scale) * doc.w + Math.floor(x / scale)];
    encoder.writeFrame(big, w, h, { palette, delay: doc.frames[i].ms, transparent: true, transparentIndex: 0, dispose: 2 });
  }
  encoder.finish();
  return encoder.bytes();
};

const text = (value: string) => new TextEncoder().encode(value);
const json = (value: unknown) => text(`${JSON.stringify(value, null, 2)}\n`);

export const buildExport = (entries: readonly Entry[], options: ExportOptions, atlasName = "atlas"): Record<string, Uint8Array> => {
  const files: Record<string, Uint8Array> = {};
  const taken = new Set<string>();
  const named = entries.map((e) => {
    const folder = options.folders ? e.folder.split(/[\\/]+/).filter((p) => p.trim()).map(fileName).join("/") : "";
    const stem = `${folder ? `${folder}/` : ""}${fileName(e.name)}`;
    let path = stem;
    for (let n = 2; taken.has(path); n++) path = `${stem}-${n}`;
    taken.add(path);
    return { ...e, doc: artOf(e.doc), path, name: path.slice(path.lastIndexOf("/") + 1) };
  });
  const { scale } = options;

  for (const { doc, path, name, ramps = [] } of named) {
    const plan = planSheet(doc, options);
    /* a background or a thing in parts is put together by the game, so its layers always come apart */
    const apart = (options.sheet || options.data) && doc.layers.some((l) => l.scroll !== undefined || l.joint);
    const layerFile = (i: number) => `${path}.${i}-${fileName(doc.layers[i].name)}.png`;
    if (options.sheet) files[`${path}.png`] = sheet(doc, options);
    if (options.data) {
      const place = (i: number) => {
        const cell = plan.cells.find((c) => c.frame === i)!;
        return { x: cell.x * scale, y: cell.y * scale, w: doc.w * scale, h: doc.h * scale, ox: 0, oy: 0 };
      };
      files[`${path}.json`] = json(sheetData([{ name, doc, place }], `${name}.png`, plan, scale, apart ? doc.layers.map((l, i) => ({
        name: l.name, image: layerFile(i).slice(path.length - name.length), ...(l.scroll === undefined ? {} : { scroll: l.scroll }), ...(l.joint ? { joint: { x: l.joint.x * scale, y: l.joint.y * scale } } : {}), ...(l.on ? { on: l.on } : {}),
      })) : undefined));
    }
    if (isFont(doc) && options.sheet && options.data) {
      const at = new Map(plan.cells.map((c) => [c.frame, { x: c.x * scale, y: c.y * scale, ox: 0, oy: 0 }]));
      files[`${path}.fnt`] = text(fontFile(doc, name, `${name}.png`, plan, scale, (i) => at.get(i)!));
    }
    if (apart || (options.layers && doc.layers.length > 1)) doc.layers.forEach((_, i) => { files[layerFile(i)] = sheet(doc, options, i); });
    if (options.frames)
      doc.frames.forEach((_, i) => {
        const clip = doc.clips.find((c) => i >= c.from && i <= c.to);
        const picture = blankPicture(doc.w * scale, doc.h * scale);
        paint(picture, flatten(doc, i), doc.w, doc.h, colorWords(doc.colors), 0, 0, scale);
        const label = clip ? `${fileName(clip.name)}-${i - clip.from}` : String(i);
        files[doc.frames.length > 1 ? `${path}/${label}.png` : options.sheet ? `${path}/0.png` : `${path}.png`] = encodePng(picture);
      });
    if (options.gif && doc.frames.length > 1) {
      if (doc.clips.length) for (const clip of doc.clips) files[`${path}.${fileName(clip.name)}.gif`] = gif(doc, playOrder(clip), scale);
      else files[`${path}.gif`] = gif(doc, doc.frames.map((_, i) => i), scale);
    }
    if (options.text)
      files[`${path}.txt`] = text(`${encodeKeys(doc, ramps)}\n${doc.clips.map((c) => `@clip ${c.name} ${c.from} ${c.to} ${c.loop}\n`).join("")}${encodeFrames(doc, doc.frames.map((_, i) => i))}\n`);
  }

  if (options.atlas && named.length) {
    /* every frame trimmed to its pixels, equal pictures stored once */
    const cells: { px: Uint8Array; w: number; h: number; words: Uint32Array }[] = [];
    const known = new Map<string, number>();
    const placed = named.map(({ doc }) => {
      const words = colorWords(doc.colors);
      return doc.frames.map((_, i) => {
        const flat = flatten(doc, i);
        const box = contentBox(flat, doc.w, doc.h) ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
        const w = box.x1 - box.x0;
        const h = box.y1 - box.y0;
        const px = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) px.set(flat.subarray((box.y0 + y) * doc.w + box.x0, (box.y0 + y) * doc.w + box.x1), y * w);
        const key = `${w},${h},${Array.from(px, (v) => words[v]).join()}`;
        let cell = known.get(key);
        if (cell === undefined) { cell = cells.push({ px, w, h, words }) - 1; known.set(key, cell); }
        return { cell, ox: box.x0, oy: box.y0 };
      });
    });
    const gap = Math.max(1, options.gap);
    const pack = packRects(cells, gap);
    const picture = blankPicture(pack.w * scale, pack.h * scale);
    cells.forEach((c, i) => paint(picture, c.px, c.w, c.h, c.words, pack.at[i].x * scale, pack.at[i].y * scale, scale));
    files[`${atlasName}.png`] = encodePng(picture);
    const placeOf = (n: number) => (i: number) => {
      const { cell, ox, oy } = placed[n][i];
      const { w, h } = cells[cell];
      return { x: pack.at[cell].x * scale, y: pack.at[cell].y * scale, w: w * scale, h: h * scale, ox: ox * scale, oy: oy * scale };
    };
    named.forEach(({ path, name, doc }, n) => { if (isFont(doc)) files[`${atlasName}.${path.replaceAll("/", "-")}.fnt`] = text(fontFile(doc, name, `${atlasName}.png`, pack, scale, placeOf(n))); });
    files[`${atlasName}.json`] = json(sheetData(
      named.map(({ path, doc }, n) => ({ name: path, doc, place: placeOf(n) })),
      `${atlasName}.png`, pack, scale,
    ));
  }
  return files;
};

export const zip = (files: Record<string, Uint8Array>): Uint8Array =>
  zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [v, { level: k.endsWith(".png") || k.endsWith(".gif") ? 0 : 6 }] as const])) as never);

/** Writes to several folders. Nothing is written when two of them would claim the same file. */
export const writePlaces = async (places: readonly { dir: string; files: Record<string, Uint8Array> }[]): Promise<void> => {
  const targets = new Map<string, { path: string; bytes: Uint8Array }>();
  for (const { dir, files } of places) {
    if (!isAbsolute(dir)) throw new Error("Give the export path in full, such as C:\\games\\mine\\assets");
    for (const [name, bytes] of Object.entries(files)) {
      const path = join(dir, name);
      if (targets.has(path.toLowerCase())) throw new Error(`Two sprites would be written to ${path}. Give one of the folders another export path.`);
      targets.set(path.toLowerCase(), { path, bytes });
    }
  }
  for (const { path, bytes } of targets.values()) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
};
