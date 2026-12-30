/** Where every frame lies on an exported picture, and the data file that says so. */
import { type SpriteDoc } from "./doc.ts";
import { isFont, lettersOf } from "./font.ts";
import { fullBlocks, isShaped, isTerrain, LOWER, shapeTable, SIDES, terrainLookup } from "./terrain.ts";

export type SheetLayout = "clips" | "strip" | "grid";

export interface SheetOptions {
  layout: SheetLayout;
  /** Empty pixels between cells. */
  gap: number;
  scale: number;
}

export interface Cell { frame: number; x: number; y: number }
export interface SheetPlan { w: number; h: number; cells: Cell[] }

/** Rows of frames: one row per clip, everything in one row, or a square-ish grid. Unscaled. */
export const planSheet = (doc: SpriteDoc, options: Pick<SheetOptions, "layout" | "gap">): SheetPlan => {
  const rows: number[][] = [];
  const all = doc.frames.map((_, i) => i);
  if (options.layout === "strip") rows.push(all);
  else if (options.layout === "clips" && doc.clips.length) {
    const seen = new Set<number>();
    for (const clip of [...doc.clips].sort((a, b) => a.from - b.from)) {
      const row = all.slice(clip.from, clip.to + 1).filter((i) => !seen.has(i));
      for (const i of row) seen.add(i);
      if (row.length) rows.push(row);
    }
    const rest = all.filter((i) => !seen.has(i));
    if (rest.length) rows.push(rest);
  } else {
    const columns = Math.ceil(Math.sqrt((all.length * doc.h) / doc.w));
    for (let i = 0; i < all.length; i += columns) rows.push(all.slice(i, i + columns));
  }
  const stepX = doc.w + options.gap;
  const stepY = doc.h + options.gap;
  return {
    w: Math.max(...rows.map((r) => r.length)) * stepX - options.gap,
    h: rows.length * stepY - options.gap,
    cells: rows.flatMap((row, y) => row.map((frame, x) => ({ frame, x: x * stepX, y: y * stepY }))),
  };
};

export interface Placed { x: number; y: number; w: number; h: number; ox: number; oy: number }

/**
 * The data file: Aseprite's JSON (hash), which most engines and importers read,
 * with the attachment points added to each frame.
 */
export const sheetData = (
  entries: readonly { name: string; doc: SpriteDoc; place: (frame: number) => Placed }[],
  image: string,
  size: { w: number; h: number },
  scale: number,
  /** Pictures of single layers that were written too, for a game that moves them itself. */
  layers?: readonly { name: string; image: string; scroll?: number; joint?: { x: number; y: number }; on?: string }[],
): object => {
  const frames: Record<string, object> = {};
  const tags: object[] = [];
  const many = entries.length > 1;
  const terrains: Record<string, object> = {};
  const slices: object[] = [];
  const fonts: Record<string, object> = {};
  let base = 0;
  for (const { name, doc, place } of entries) {
    doc.frames.forEach((frame, i) => {
      const p = place(i);
      frames[`${name} ${i}`] = {
        frame: { x: p.x, y: p.y, w: p.w, h: p.h },
        rotated: false,
        trimmed: p.w !== doc.w * scale || p.h !== doc.h * scale,
        spriteSourceSize: { x: p.ox, y: p.oy, w: p.w, h: p.h },
        sourceSize: { w: doc.w * scale, h: doc.h * scale },
        duration: frame.ms,
        ...(frame.mask === undefined ? {} : { mask: frame.mask }),
        ...(frame.shape ? { shape: frame.shape } : {}),
        ...(frame.char ? { char: frame.char } : {}),
        ...(Object.keys(frame.anchors).length
          ? { anchors: Object.fromEntries(Object.entries(frame.anchors).map(([k, a]) => [k, { ...a, x: a.x * scale, y: a.y * scale }])) }
          : {}),
      };
    });
    for (const clip of doc.clips)
      tags.push({
        name: many ? `${name}/${clip.name}` : clip.name,
        from: base + clip.from,
        to: base + clip.to,
        direction: clip.loop === "pingpong" ? "pingpong" : "forward",
        ...(clip.loop === "once" ? { repeat: "1" } : {}),
      });
    if (isTerrain(doc))
      terrains[name] = {
        tile: { w: doc.w * scale, h: doc.h * scale }, sides: SIDES, frames: terrainLookup(doc).map((i) => base + i), full: fullBlocks(doc).map((i) => base + i),
        ...(isShaped(doc) ? { lower: LOWER, shapes: Object.fromEntries(Object.entries(shapeTable(doc)).map(([shape, { fills, frames }]) => [shape, { fills, frames: Object.fromEntries(Object.entries(frames).map(([m, i]) => [m, base + i])) }])) } : {}),
      };
    if (isFont(doc)) {
      const { space, line } = doc.font!;
      fonts[name] = {
        line: line * scale, base: (doc.pivot.y + 1) * scale, space: space * scale,
        /* x, y, w and h are within the frame; `left` is from the pen to them, `advance` to the next letter */
        letters: Object.fromEntries(lettersOf(doc).map((l) => [l.char, { frame: base + l.frame, x: l.x * scale, y: l.y * scale, w: l.w * scale, h: l.h * scale, left: l.left * scale, advance: l.advance * scale }])),
      };
    }
    if (doc.border) {
      const { left, top, right, bottom } = doc.border;
      slices.push({
        name: many ? name : "border", color: "#0000ffff",
        keys: [{ frame: base, bounds: { x: 0, y: 0, w: doc.w * scale, h: doc.h * scale }, center: { x: left * scale, y: top * scale, w: (doc.w - left - right) * scale, h: (doc.h - top - bottom) * scale } }],
      });
    }
    base += doc.frames.length;
  }
  return {
    frames,
    meta: {
      app: "spritely",
      version: "1",
      image,
      format: "RGBA8888",
      size: { w: size.w * scale, h: size.h * scale },
      scale: String(scale),
      frameTags: tags,
      ...(slices.length ? { slices } : {}),
      ...(Object.keys(terrains).length ? { terrains } : {}),
      ...(Object.keys(fonts).length ? { fonts } : {}),
      ...(layers?.length ? { layers } : {}),
      pivots: Object.fromEntries(entries.map(({ name, doc }) => [name, { x: doc.pivot.x * scale, y: doc.pivot.y * scale }])),
    },
  };
};

export interface PackItem { w: number; h: number }

/** Shelf packing, tallest first; power-of-two width that keeps the page close to square. */
export const packRects = (items: readonly PackItem[], gap: number): { w: number; h: number; at: { x: number; y: number }[] } => {
  const area = items.reduce((n, r) => n + (r.w + gap) * (r.h + gap), 0);
  let width = 16;
  while (width * width < area * 1.1 || items.some((r) => r.w + gap > width)) width *= 2;
  const at: { x: number; y: number }[] = items.map(() => ({ x: 0, y: 0 }));
  const order = items.map((_, i) => i).sort((a, b) => items[b].h - items[a].h || items[b].w - items[a].w);
  let x = 0;
  let y = 0;
  let shelf = 0;
  for (const i of order) {
    const { w, h } = items[i];
    if (x + w > width) { x = 0; y += shelf + gap; shelf = 0; }
    at[i] = { x, y };
    x += w + gap;
    shelf = Math.max(shelf, h);
  }
  return { w: width, h: y + shelf, at };
};
