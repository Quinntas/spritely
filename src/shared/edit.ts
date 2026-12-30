/** Changes to a whole sprite, each a new document; what did not change is shared with the old one. The editor and the agents use the same. */
import {
  type Clip, cloneDoc, compactColors, type Frame, type Layer, MAX_COLORS, MAX_FRAMES, resizeDoc, shiftClips, type SpriteDoc, uid,
} from "./doc.ts";
import { tweenFrames } from "./tween.ts";

export const withFrame = (doc: SpriteDoc, index: number, change: (frame: Frame) => Frame): SpriteDoc =>
  ({ ...doc, frames: doc.frames.map((f, i) => (i === index ? change(f) : f)) });
export const withCel = (doc: SpriteDoc, frame: number, layer: number, cel: Uint8Array): SpriteDoc =>
  withFrame(doc, frame, (f) => ({ ...f, cels: f.cels.map((c, i) => (i === layer ? cel : c)) }));
/** The document with a colour in it, and its number; clear is 0. */
export const withColor = (doc: SpriteDoc, hex: string): [SpriteDoc, number] => {
  if (!hex) return [doc, 0];
  const at = doc.colors.indexOf(hex);
  if (at >= 0) return [doc, at + 1];
  if (doc.colors.length >= MAX_COLORS) {
    /* unused colours make room */
    const copy = cloneDoc(doc);
    compactColors(copy);
    if (copy.colors.length >= MAX_COLORS) return [doc, 1];
    return withColor(copy, hex);
  }
  return [{ ...doc, colors: [...doc.colors, hex] }, doc.colors.length + 1];
};

const inRange = (doc: SpriteDoc, a: number, b: number, change: (frame: Frame) => Frame): SpriteDoc =>
  ({ ...doc, frames: doc.frames.map((f, i) => (i < a || i > b ? f : change(f))) });

/* ---- frames ---- */

/** Puts frames behind frame `after`; the clip they follow takes them in. */
export const insertFrames = (doc: SpriteDoc, after: number, frames: readonly Frame[]): SpriteDoc => {
  const count = frames.length;
  if (doc.frames.length + count > MAX_FRAMES) throw new Error(`A sprite has ${MAX_FRAMES} frames at most`);
  return {
    ...doc, frames: [...doc.frames.slice(0, after + 1), ...frames, ...doc.frames.slice(after + 1)],
    clips: shiftClips(doc.clips, after + 1, count).map((c) => (c.to === after ? { ...c, to: c.to + count } : c)),
  };
};
export const removeFrames = (doc: SpriteDoc, a: number, b: number): SpriteDoc => {
  if (b - a + 1 >= doc.frames.length) throw new Error("A sprite keeps at least one frame");
  return { ...doc, frames: doc.frames.filter((_, i) => i < a || i > b), clips: shiftClips(doc.clips, a, a - b - 1) };
};
/** Clips stay where they are; the frames in between move up. */
export const moveFrame = (doc: SpriteDoc, from: number, to: number): SpriteDoc => {
  const frames = [...doc.frames];
  frames.splice(to, 0, ...frames.splice(from, 1));
  return { ...doc, frames };
};
export const setDuration = (doc: SpriteDoc, a: number, b: number, ms: number): SpriteDoc => inRange(doc, a, b, (f) => ({ ...f, ms }));
/** Puts `count` computed drawings behind `from`. Time is shared, so the clip keeps its pace. */
export const addBetween = (doc: SpriteDoc, from: number, to: number, count: number): SpriteDoc => {
  const ms = Math.max(20, Math.round(doc.frames[from].ms / (count + 1)));
  return insertFrames(setDuration(doc, from, from, ms), from, tweenFrames(doc, from, to, count).map((f) => ({ ...f, ms })));
};

export const movedCel = (cel: Uint8Array, w: number, h: number, dx: number, dy: number): Uint8Array => {
  const out = new Uint8Array(cel.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = x - dx, Y = y - dy;
    if (X >= 0 && Y >= 0 && X < w && Y < h) out[y * w + x] = cel[Y * w + X];
  }
  return out;
};
/** Moves whole frames, all layers and points with them. */
export const nudge = (doc: SpriteDoc, a: number, b: number, dx: number, dy: number): SpriteDoc =>
  inRange(doc, a, b, (f) => ({ ...f, cels: f.cels.map((c, i) => (doc.layers[i].guide ? c : movedCel(c, doc.w, doc.h, dx, dy))), anchors: Object.fromEntries(Object.entries(f.anchors).map(([k, v]) => [k, { ...v, x: v.x + dx, y: v.y + dy }])) }));

export interface Piece { px: Uint8Array; mask: Uint8Array; w: number; h: number }
/** Every pixel of a piece from another place in it. */
const turned = (p: Piece, w: number, h: number, from: (x: number, y: number) => number): Piece => {
  const px = new Uint8Array(w * h), mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = from(x, y); px[y * w + x] = p.px[i]; mask[y * w + x] = p.mask[i]; }
  return { px, mask, w, h };
};
export const TURNS = {
  across: (p: Piece) => turned(p, p.w, p.h, (x, y) => y * p.w + p.w - 1 - x),
  down: (p: Piece) => turned(p, p.w, p.h, (x, y) => (p.h - 1 - y) * p.w + x),
  half: (p: Piece) => turned(p, p.w, p.h, (x, y) => p.w * p.h - 1 - (y * p.w + x)),
  right: (p: Piece) => turned(p, p.h, p.w, (x, y) => (p.h - 1 - x) * p.w + y),
  left: (p: Piece) => turned(p, p.h, p.w, (x, y) => x * p.w + p.w - 1 - y),
};
export type Turn = keyof typeof TURNS;
/** Where a point and the direction it shows go in the same turn. */
const POINTS: Record<Turn, (x: number, y: number, angle: number, w: number, h: number) => [number, number, number]> = {
  across: (x, y, a, w) => [w - 1 - x, y, 180 - a],
  down: (x, y, a, _w, h) => [x, h - 1 - y, -a],
  half: (x, y, a, w, h) => [w - 1 - x, h - 1 - y, a + 180],
  right: (x, y, a, _w, h) => [h - 1 - y, x, a + 90],
  left: (x, y, a, w) => [y, w - 1 - x, a - 90],
};
/** Turns or mirrors whole frames, all layers and points with them. The canvas stays, so what no longer fits is cut off. */
export const turnFrames = (doc: SpriteDoc, a: number, b: number, how: Turn): SpriteDoc => {
  const { w, h } = doc;
  const mask = new Uint8Array(w * h);
  return inRange(doc, a, b, (f) => {
    let [ox, oy] = [0, 0];
    const cels = f.cels.map((cel, i) => {
      if (doc.layers[i].guide) return cel;
      const p = TURNS[how]({ px: cel, mask, w, h });
      [ox, oy] = [Math.floor((w - p.w) / 2), Math.floor((h - p.h) / 2)];
      const out = new Uint8Array(w * h);
      p.px.forEach((v, i) => { const x = ox + (i % p.w), y = oy + Math.floor(i / p.w); if (v && x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = v; });
      return out;
    });
    const anchors = Object.fromEntries(Object.entries(f.anchors).map(([k, v]) => {
      const [x, y, angle] = POINTS[how](v.x, v.y, v.angle ?? 0, w, h);
      return [k, { x: x + ox, y: y + oy, ...(v.angle === undefined ? {} : { angle: ((((angle + 180) % 360) + 360) % 360) - 180 }) }];
    }));
    return { ...f, cels, anchors };
  });
};

/** Says which character a frame of a font shows; an empty text takes it away. */
export const setChar = (doc: SpriteDoc, frame: number, char: string): SpriteDoc =>
  withFrame(doc, frame, ({ char: _, ...f }) => (char.trim() ? { ...f, char: [...char.trim().normalize("NFC")][0] } : f));
/** Another canvas; the drawing stays on its ground line and in the middle. */
export const setCanvas = (doc: SpriteDoc, w: number, h: number): SpriteDoc =>
  w === doc.w && h === doc.h ? doc : resizeDoc(doc, w, h, Math.floor((w - doc.w) / 2), h - doc.h);

/* ---- clips ---- */

/** Adds a clip. A frame is in one clip: those in the way give way. */
export const addClip = (doc: SpriteDoc, made: Clip): SpriteDoc => {
  const { from: a, to: b } = made;
  const others = doc.clips.flatMap((c) => (c.to < a || c.from > b ? [c] : c.from < a ? [{ ...c, to: a - 1 }] : c.to > b ? [{ ...c, from: b + 1 }] : []));
  return { ...doc, clips: [...others, made].sort((x, y) => x.from - y.from) };
};

/* ---- layers ---- */

export const addLayer = (doc: SpriteDoc, at: number, name = `layer ${doc.layers.length + 1}`): SpriteDoc => ({
  ...doc, layers: [...doc.layers.slice(0, at), { id: uid(), name }, ...doc.layers.slice(at)],
  frames: doc.frames.map((f) => ({ ...f, cels: [...f.cels.slice(0, at), new Uint8Array(doc.w * doc.h), ...f.cels.slice(at)] })),
});
/** What a layer is called, shows, and how it moves. A part that gets another name keeps what hangs on it. */
export const changeLayer = (doc: SpriteDoc, at: number, what: Partial<Omit<Layer, "id" | "guide">>): SpriteDoc => {
  const old = doc.layers[at].name;
  return { ...doc, layers: doc.layers.map((l, i) => (i === at ? { ...l, ...what } : what.name && l.on === old ? { ...l, on: what.name } : l)) };
};
export const removeLayer = (doc: SpriteDoc, at: number): SpriteDoc => {
  if (doc.layers.length < 2) throw new Error("A sprite keeps at least one layer");
  return { ...doc, layers: doc.layers.filter((_, i) => i !== at), frames: doc.frames.map((f) => ({ ...f, cels: f.cels.filter((_, i) => i !== at) })) };
};
export const swapLayers = (doc: SpriteDoc, a: number, b: number): SpriteDoc => {
  const swap = <T>(list: T[]) => { const l = [...list]; [l[a], l[b]] = [l[b], l[a]]; return l; };
  return { ...doc, layers: swap(doc.layers), frames: doc.frames.map((f) => ({ ...f, cels: swap(f.cels) })) };
};
export const mergeDown = (doc: SpriteDoc, at: number): SpriteDoc => {
  if (at < 1) throw new Error("There is no layer below this one");
  if (doc.layers[at].guide || doc.layers[at - 1].guide) throw new Error("One of these only shows what is drawn on; it can't be merged");
  return {
    ...doc, layers: doc.layers.filter((_, i) => i !== at),
    frames: doc.frames.map((f) => ({ ...f, cels: f.cels.flatMap((c, i) => (i === at ? [] : i === at - 1 ? [c.map((v, p) => f.cels[at][p] || v)] : [c])) })),
  };
};

/* ---- colours ---- */

/** One colour for another in every frame; "" is clear. */
export const recolor = (doc: SpriteDoc, from: string, to: string): SpriteDoc => {
  const a = doc.colors.indexOf(from);
  if (a < 0 || from === to) return doc;
  const [next, b] = withColor(doc, to);
  if (next !== doc && b) return { ...doc, colors: doc.colors.map((c) => (c === from ? to : c)) };
  return { ...doc, frames: doc.frames.map((f) => ({ ...f, cels: f.cels.map((c) => (c.includes(a + 1) ? c.map((v) => (v === a + 1 ? b : v)) : c)) })) };
};
/** A line of a colour around what is on a layer. */
export const outline = (doc: SpriteDoc, a: number, b: number, layer: number, hex: string): SpriteDoc => {
  const [d, value] = withColor(doc, hex);
  if (!value) return doc;
  const around = (c: Uint8Array) => c.map((v, i) => {
    if (v) return v;
    const x = i % d.w;
    return (x > 0 && c[i - 1]) || (x < d.w - 1 && c[i + 1]) || c[i - d.w] || c[i + d.w] ? value : 0;
  });
  return inRange(d, a, b, (f) => ({ ...f, cels: f.cels.map((c, l) => (l === layer ? around(c) : c)) }));
};
