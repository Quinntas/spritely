/** Pictures from elsewhere made into sprites: finds the true pixel size, cuts sheets into frames, matches the palette. */
import { blankFrame, type Clip, contentBox, isBlank, MAX_FRAMES, MAX_SIDE, newDoc, type SpriteDoc } from "./doc.ts";
import { dropBackground, quantize, type Rgba, shrink } from "./pixelize.ts";

export interface SheetInfo { cells: { x: number; y: number; w: number; h: number; ox: number; oy: number; ms: number; anchors: Record<string, { x: number; y: number; angle?: number }> }[]; w: number; h: number; clips: Clip[] }
export interface Source { name: string; image: Rgba; scale: number; ox: number; oy: number; sheet?: SheetInfo }
export interface CutOptions {
  /** Screen pixels per art pixel; without it, what was found in the picture. */
  pixel?: number;
  /** Makes a flat background transparent. */
  clear: boolean;
  /** Only these colours; without them, `limit` colours at most. */
  palette?: readonly string[];
  limit: number;
  /** Size of a frame; without it, the whole picture is one. */
  cell?: readonly [number, number];
  /** Every row becomes a clip. */
  rows: boolean;
  /** Every frame becomes a sprite of its own. */
  split: boolean;
}

/** Reads Aseprite's JSON, array or hash, including what this app exports. */
export const readSheet = (json: any): SheetInfo | undefined => {
  const list: any[] = Array.isArray(json?.frames) ? json.frames : Object.values(json?.frames ?? {});
  if (!list.length || !list.every((f) => f?.frame)) return undefined;
  const size = list[0].sourceSize ?? list[0].frame;
  return {
    w: size.w, h: size.h,
    cells: list.map((f) => ({ ...f.frame, ox: f.spriteSourceSize?.x ?? 0, oy: f.spriteSourceSize?.y ?? 0, ms: Number(f.duration) || 120, anchors: f.anchors ?? {} })),
    clips: (json.meta?.frameTags ?? []).map((t: any): Clip => ({ name: String(t.name), from: t.from, to: t.to, loop: t.direction === "pingpong" ? "pingpong" : t.repeat === "1" ? "once" : "loop" })),
  };
};

const cut = (px: Uint8Array, w: number, x: number, y: number, cw: number, ch: number, into: Uint8Array, dw: number, dh: number, ox = 0, oy = 0) => {
  const h = px.length / w;
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    if (x + i < w && y + j < h && i + ox < dw && j + oy < dh) into[(j + oy) * dw + i + ox] = px[(y + j) * w + x + i];
  }
};

export const cutSprites = (s: Source, o: CutOptions): { name: string; doc: SpriteDoc }[] => {
  let image = shrink(s.image, o.pixel ?? s.scale, o.pixel ? 0 : s.ox, o.pixel ? 0 : s.oy);
  if (o.clear) image = dropBackground(image);
  const { px, colors } = quantize(image, o.palette ? { palette: o.palette } : { limit: o.limit });
  if (s.sheet) {
    const { sheet } = s;
    const doc: SpriteDoc = { ...newDoc(sheet.w, sheet.h), colors, clips: sheet.clips };
    doc.frames = sheet.cells.slice(0, MAX_FRAMES).map((c) => {
      const frame = { ...blankFrame(doc, c.ms), anchors: c.anchors };
      cut(px, image.w, c.x, c.y, c.w, c.h, frame.cels[0], doc.w, doc.h, c.ox, c.oy);
      return frame;
    });
    return [{ name: s.name, doc }];
  }
  const [cw, ch] = o.cell ?? [image.w, image.h];
  if (cw > MAX_SIDE || ch > MAX_SIDE) return [];
  const doc: SpriteDoc = { ...newDoc(cw, ch), colors, frames: [] };
  for (let y = 0; y + ch <= image.h; y += ch) {
    const from = doc.frames.length;
    const row = [];
    for (let x = 0; x + cw <= image.w; x += cw) {
      const frame = blankFrame(doc);
      cut(px, image.w, x, y, cw, ch, frame.cels[0], cw, ch);
      row.push(frame);
    }
    while (row.length && row.at(-1)!.cels[0].every((v) => !v)) row.pop();
    doc.frames.push(...row);
    if (o.rows && row.length && !o.split && image.h >= ch * 2) doc.clips.push({ name: `row ${Math.round(y / ch) + 1}`, from, to: doc.frames.length - 1, loop: "loop" });
  }
  doc.frames = doc.frames.slice(0, MAX_FRAMES);
  if (!doc.frames.length) return [];
  /* the ground is where most pictures end */
  const feet = doc.frames.flatMap((f) => contentBox(f.cels[0], cw, ch)?.y1 ?? []).sort((a, b) => a - b);
  if (feet.length) doc.pivot.y = feet[Math.floor(feet.length / 2)] - 1;
  if (o.split && o.cell) return doc.frames.map((f, i) => ({ name: `${s.name} ${i + 1}`, doc: { ...doc, frames: [f], clips: [] } })).filter((d) => !isBlank(d.doc));
  return [{ name: s.name, doc }];
};
