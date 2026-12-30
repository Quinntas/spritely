/** The sprite itself: indexed pixels in frames and layers, with clips and attachment points. */

import { isShape, type Shape } from "./terrain.ts";

export type LoopMode = "loop" | "once" | "pingpong";

export interface Layer {
  id: string;
  name: string;
  hidden?: boolean;
  /** Shown to draw on, but no part of the drawing: the id of the sprite it is a copy of, or "design" for a sketch of the whole. */
  guide?: string;
  /** What belongs on it, for whoever draws it. */
  shows?: string;
  /** Backgrounds: how many pixels it moves when the view moves one; 0 stands still. */
  scroll?: number;
  /** Things in parts: the point it turns around, and the name of the part that carries it. */
  joint?: { x: number; y: number };
  on?: string;
}

/** A named point that code attaches things to, such as the hand that holds a tool. */
export interface Anchor {
  x: number;
  y: number;
  /** Degrees clockwise; where a held thing points. */
  angle?: number;
}

export interface Frame {
  id: string;
  ms: number;
  /** One picture per layer, bottom first. 0 is transparent, n is `colors[n - 1]`. */
  cels: Uint8Array[];
  anchors: Record<string, Anchor>;
  /** Blocks of a terrain: which neighbours it is for, see terrain.ts. */
  mask?: number;
  /** And what it is, when that is no whole block. */
  shape?: Shape;
  /** Fonts: the character it shows. */
  char?: string;
}

export interface Clip {
  name: string;
  from: number;
  to: number;
  loop: LoopMode;
}

export interface SpriteDoc {
  w: number;
  h: number;
  colors: string[];
  layers: Layer[];
  frames: Frame[];
  clips: Clip[];
  /** The point that stands on the ground. */
  pivot: { x: number; y: number };
  /** Panels and buttons: what stays as it is at each side when it is stretched. */
  border?: { left: number; top: number; right: number; bottom: number };
  /** Fonts: pixels between two letters (outlines may share a line, so it can be below 0), how wide a space is, and from one line to the next. The pivot's row is the last above the line letters stand on. */
  font?: { gap: number; space: number; line: number };
}

export interface DocWire extends Omit<SpriteDoc, "frames"> {
  frames: (Omit<Frame, "cels"> & { cels: string[] })[];
}

export const MAX_SIDE = 1024;
export const MAX_FRAMES = 240;
export const MAX_COLORS = 255;

let counter = 0;
export const uid = (): string =>
  `${Date.now().toString(36)}${(counter++ % 1296).toString(36).padStart(2, "0")}${Math.random().toString(36).slice(2, 8)}`;

export const blankFrame = (doc: Pick<SpriteDoc, "w" | "h" | "layers">, ms = 120): Frame => ({
  id: uid(),
  ms,
  cels: doc.layers.map(() => new Uint8Array(doc.w * doc.h)),
  anchors: {},
});

export const newDoc = (w: number, h: number, frames = 1): SpriteDoc => {
  const doc: SpriteDoc = {
    w,
    h,
    colors: [],
    layers: [{ id: uid(), name: "main" }],
    frames: [],
    clips: [],
    pivot: { x: Math.floor(w / 2), y: h - 1 },
  };
  for (let i = 0; i < frames; i++) doc.frames.push(blankFrame(doc));
  return doc;
};

export const cloneFrame = (frame: Frame, id = uid()): Frame => ({
  id,
  ms: frame.ms,
  cels: frame.cels.map((c) => c.slice()),
  anchors: Object.fromEntries(Object.entries(frame.anchors).map(([k, a]) => [k, { ...a }])),
  ...(frame.mask === undefined ? {} : { mask: frame.mask }),
  ...(frame.shape ? { shape: frame.shape } : {}),
  ...(frame.char ? { char: frame.char } : {}),
});

export const cloneDoc = (doc: SpriteDoc): SpriteDoc => ({
  ...doc,
  colors: [...doc.colors],
  layers: doc.layers.map((l) => ({ ...l })),
  frames: doc.frames.map((f) => cloneFrame(f, f.id)),
  clips: doc.clips.map((c) => ({ ...c })),
  pivot: { ...doc.pivot },
  ...(doc.border ? { border: { ...doc.border } } : {}),
  ...(doc.font ? { font: { ...doc.font } } : {}),
});

/** All visible layers of a frame as one indexed picture. */
export const flatten = (doc: SpriteDoc, index: number, only?: number): Uint8Array => {
  const out = new Uint8Array(doc.w * doc.h);
  const frame = doc.frames[index];
  if (!frame) return out;
  frame.cels.forEach((cel, layer) => {
    if (only === undefined ? doc.layers[layer]?.hidden : layer !== only) return;
    for (let i = 0; i < out.length; i++) if (cel[i]) out[i] = cel[i];
  });
  return out;
};

/** The drawing without what only helps to draw it; what checks look at and what is exported. */
export const artOf = (doc: SpriteDoc): SpriteDoc => {
  if (!doc.layers.some((l) => l.guide) || doc.layers.every((l) => l.guide)) return doc;
  return { ...doc, layers: doc.layers.filter((l) => !l.guide), frames: doc.frames.map((f) => ({ ...f, cels: f.cels.filter((_, i) => !doc.layers[i].guide) })) };
};

/** Little-endian ABGR words, ready for `ImageData`. */
export const colorWords = (colors: readonly string[]): Uint32Array => {
  const words = new Uint32Array(256);
  colors.forEach((hex, i) => {
    const n = Number.parseInt(hex.slice(1), 16);
    words[i + 1] = (0xff000000 | ((n & 255) << 16) | (n & 0xff00) | ((n >> 16) & 255)) >>> 0;
  });
  return words;
};

/** Index of a colour, adding it when the sprite does not have it yet. */
export const colorIndex = (doc: SpriteDoc, hex: string): number => {
  const found = doc.colors.indexOf(hex);
  if (found >= 0) return found + 1;
  if (doc.colors.length >= MAX_COLORS) return doc.colors.length;
  doc.colors.push(hex);
  return doc.colors.length;
};

/** Drops colours no pixel uses and closes the gaps. */
export const compactColors = (doc: SpriteDoc): void => {
  const used = new Uint8Array(256);
  for (const f of doc.frames) for (const c of f.cels) for (const v of c) used[v] = 1;
  const map = new Uint8Array(256);
  const colors: string[] = [];
  doc.colors.forEach((hex, i) => {
    if (used[i + 1]) {
      colors.push(hex);
      map[i + 1] = colors.length;
    }
  });
  if (colors.length === doc.colors.length) return;
  for (const f of doc.frames) for (const c of f.cels) for (let i = 0; i < c.length; i++) c[i] = map[c[i]];
  doc.colors = colors;
};

export const isBlank = (doc: SpriteDoc): boolean =>
  doc.frames.every((f) => f.cels.every((c, i) => !!doc.layers[i]?.guide || c.every((v) => v === 0)));

export interface Box {
  x0: number;
  y0: number;
  /** Exclusive. */
  x1: number;
  y1: number;
}

export const contentBox = (px: Uint8Array, w: number, h: number): Box | undefined => {
  let x0 = w;
  let y0 = h;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (px[y * w + x]) {
        if (x < x0) x0 = x;
        if (x >= x1) x1 = x + 1;
        if (y < y0) y0 = y;
        y1 = y + 1;
      }
  return x1 > 0 ? { x0, y0, x1, y1 } : undefined;
};

/** Changes the canvas, keeping the drawing at an offset. */
export const resizeDoc = (doc: SpriteDoc, w: number, h: number, dx: number, dy: number): SpriteDoc => ({
  ...cloneDoc(doc),
  w,
  h,
  pivot: { x: doc.pivot.x + dx, y: doc.pivot.y + dy },
  layers: doc.layers.map((l) => (l.joint ? { ...l, joint: { x: l.joint.x + dx, y: l.joint.y + dy } } : { ...l })),
  frames: doc.frames.map((f) => ({
    ...f,
    anchors: Object.fromEntries(
      Object.entries(f.anchors).map(([k, a]) => [k, { ...a, x: a.x + dx, y: a.y + dy }]),
    ),
    cels: f.cels.map((c) => shifted(c, doc.w, doc.h, w, h, dx, dy)),
  })),
});

export const shifted = (
  px: Uint8Array, sw: number, sh: number, w: number, h: number, dx: number, dy: number,
): Uint8Array => {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < sh; y++) {
    const ty = y + dy;
    if (ty < 0 || ty >= h) continue;
    for (let x = 0; x < sw; x++) {
      const tx = x + dx;
      if (tx >= 0 && tx < w) out[ty * w + tx] = px[y * sw + x];
    }
  }
  return out;
};

export const clipAt = (doc: SpriteDoc, frame: number): Clip | undefined =>
  doc.clips.find((c) => frame >= c.from && frame <= c.to);

/** Keeps clips pointing at the same drawings after frames were inserted or removed. */
export const shiftClips = (clips: readonly Clip[], at: number, count: number): Clip[] =>
  clips.flatMap((c) => {
    if (count >= 0) {
      const inside = at > c.from && at <= c.to;
      if (at <= c.from) return [{ ...c, from: c.from + count, to: c.to + count }];
      return [inside ? { ...c, to: c.to + count } : { ...c }];
    }
    const end = at - count; // exclusive end of what is removed
    const gone = (i: number) => (i < at ? i : i < end ? at : i + count);
    const from = gone(c.from);
    const to = c.to < at ? c.to : c.to < end ? at - 1 : c.to + count;
    return to < from ? [] : [{ ...c, from, to }];
  });

/**
 * The sprite as it is now with the animations a take adds to it, so that several drawn at the same time all stay.
 * An animation of the same name makes way. Undefined when the take is something else: then it takes the sprite's place.
 * `begun` says that it began from the sprite itself; otherwise the frames both have must look the same, or a change would be lost.
 */
export const addClips = (now: SpriteDoc, take: SpriteDoc, begun: boolean): SpriteDoc | undefined => {
  const mine = new Set(now.frames.map((f) => f.id));
  const from = take.frames.findLastIndex((f) => mine.has(f.id)) + 1;
  const clips = take.clips.filter((c) => c.to >= from);
  /* a new frame between old ones belongs to an animation that is there already */
  if (!begun && take.frames.slice(0, from).some((f) => !mine.has(f.id))) return undefined;
  if (!from || from === take.frames.length || clips.some((c) => c.from < from) || now.layers.length !== take.layers.length || now.layers.some((l, i) => l.id !== take.layers[i].id)) return undefined;
  /* a canvas grows around its pivot; one of the same size has not grown */
  const same = now.w === take.w && now.h === take.h, [a, b] = [now.pivot, same ? now.pivot : take.pivot];
  const [left, top] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const [w, h] = [left + Math.max(now.w - a.x, take.w - b.x), top + Math.max(now.h - a.y, take.h - b.y)];
  if (w > MAX_SIDE || h > MAX_SIDE) return undefined;
  let doc = resizeDoc(now, w, h, left - a.x, top - a.y);
  const grown = resizeDoc(take, w, h, left - b.x, top - b.y);
  const look = (d: SpriteDoc, f: Frame) => f.cels.map((cel) => Array.from(cel, (v) => (v ? d.colors[v - 1] : "")).join()).join("|");
  if (!begun && grown.frames.slice(0, from).some((f) => look(grown, f) !== look(doc, doc.frames.find((o) => o.id === f.id)!))) return undefined;
  for (const name of clips.map((c) => c.name)) {
    const old = doc.clips.find((c) => c.name === name);
    if (!old) continue;
    const others = doc.clips.filter((c) => c !== old);
    if (others.some((c) => c.to >= old.from && c.from <= old.to)) { doc.clips = others; continue; }
    const count = old.to - old.from + 1;
    if (count === doc.frames.length) return undefined;
    doc = { ...doc, frames: doc.frames.filter((_, i) => i < old.from || i > old.to), clips: shiftClips(others, old.from, -count) };
  }
  const added = { ...grown, frames: grown.frames.slice(from) };
  compactColors(doc);
  compactColors(added);
  if (new Set([...doc.colors, ...added.colors]).size > MAX_COLORS || doc.frames.length + added.frames.length > MAX_FRAMES) return undefined;
  const signs = [0, ...added.colors.map((c) => colorIndex(doc, c))];
  for (const f of added.frames) f.cels = f.cels.map((cel) => cel.map((v) => signs[v]));
  const at = doc.frames.length;
  return { ...doc, frames: [...doc.frames, ...added.frames], clips: [...doc.clips, ...clips.map((c) => ({ ...c, from: c.from - from + at, to: c.to - from + at }))] };
};

/** The order in which the frames of a clip are shown once through. */
export const playOrder = (clip: Pick<Clip, "from" | "to" | "loop">): number[] => {
  const order = Array.from({ length: Math.max(0, clip.to - clip.from + 1) }, (_, i) => clip.from + i);
  return clip.loop === "pingpong" && order.length > 2 ? [...order, ...order.slice(1, -1).reverse()] : order;
};

/* ---- storage: run lengths, then base64 ---- */

const toBase64 = (bytes: Uint8Array): string => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

export const packCel = (px: Uint8Array): string => {
  const out: number[] = [];
  for (let i = 0; i < px.length; ) {
    let run = 1;
    while (run < 255 && i + run < px.length && px[i + run] === px[i]) run++;
    out.push(run, px[i]);
    i += run;
  }
  return toBase64(Uint8Array.from(out));
};

export const unpackCel = (text: string, size: number): Uint8Array => {
  const raw = atob(text);
  const out = new Uint8Array(size);
  let at = 0;
  for (let i = 0; i + 1 < raw.length && at < size; i += 2) {
    const run = raw.charCodeAt(i);
    out.fill(raw.charCodeAt(i + 1), at, at + run);
    at += run;
  }
  return out;
};

/** A picture that was already written, in an earlier frame or layer, is only named: "=3.0" is frame 3, layer 0. */
export const toWire = (doc: SpriteDoc): DocWire => {
  const known = new Map<string, string>();
  const packed = new WeakMap<Uint8Array, string>();
  return {
    ...doc,
    frames: doc.frames.map((f, i) => ({
      ...f,
      cels: f.cels.map((cel, layer) => {
        let text = packed.get(cel);
        if (text === undefined) { text = packCel(cel); packed.set(cel, text); }
        const before = known.get(text);
        if (before && before.length < text.length) return before;
        if (!before) known.set(text, `=${i}.${layer}`);
        return text;
      }),
    })),
  };
};

/** Reads a stored or received document, refusing shapes that would break the editor. */
export const fromWire = (wire: DocWire): SpriteDoc => {
  const { w, h } = wire;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE)
    throw new Error(`A sprite is 1 to ${MAX_SIDE} pixels wide and high`);
  if (!Array.isArray(wire.frames) || wire.frames.length < 1 || wire.frames.length > MAX_FRAMES)
    throw new Error(`A sprite has 1 to ${MAX_FRAMES} frames`);
  if (!Array.isArray(wire.layers) || wire.layers.length < 1) throw new Error("A sprite needs a layer");
  if (!Array.isArray(wire.colors) || wire.colors.length > MAX_COLORS || wire.colors.some((c) => !/^#[0-9a-f]{6}$/.test(c)))
    throw new Error("A sprite's colours are written #rrggbb, 255 at most");
  const whole = (...n: unknown[]) => n.every((v) => Number.isInteger(v));
  const b = wire.border, letters = wire.font;
  return {
    w,
    h,
    colors: [...wire.colors],
    layers: wire.layers.map((l) => ({
      id: String(l.id), name: String(l.name), ...(l.hidden ? { hidden: true } : {}), ...(l.guide ? { guide: String(l.guide) } : {}), ...(l.shows ? { shows: String(l.shows).slice(0, 2000) } : {}),
      ...(Number.isFinite(l.scroll) ? { scroll: Math.min(4, Math.max(0, l.scroll!)) } : {}), ...(l.joint && whole(l.joint.x, l.joint.y) ? { joint: { x: l.joint.x, y: l.joint.y } } : {}), ...(l.on ? { on: String(l.on) } : {}),
    })),
    ...(b && whole(b.left, b.top, b.right, b.bottom) && Math.min(b.left, b.top, b.right, b.bottom) >= 0 && b.left + b.right < w && b.top + b.bottom < h ? { border: { left: b.left, top: b.top, right: b.right, bottom: b.bottom } } : {}),
    ...(letters && whole(letters.gap, letters.space, letters.line) && Math.abs(letters.gap) <= MAX_SIDE && letters.space >= 0 && letters.space <= MAX_SIDE && letters.line >= 1 && letters.line <= MAX_SIDE * 2 ? { font: { gap: letters.gap, space: letters.space, line: letters.line } } : {}),
    clips: (wire.clips ?? []).filter((c) => c.from >= 0 && c.to >= c.from && c.to < wire.frames.length).map((c) => ({ ...c })),
    pivot: wire.pivot ?? { x: Math.floor(w / 2), y: h - 1 },
    frames: wire.frames.map((f, index) => ({
      id: String(f.id),
      ms: Math.min(10000, Math.max(10, Number(f.ms) || 120)),
      anchors: f.anchors ?? {},
      ...(whole(f.mask) && f.mask! >= 0 && f.mask! < 1024 ? { mask: f.mask, ...(isShape(f.shape) && f.shape !== "full" ? { shape: f.shape } : {}) } : {}),
      ...(typeof f.char === "string" && [...f.char].length === 1 && f.char.trim() ? { char: f.char } : {}),
      cels: wire.layers.map((_, i) => {
        let text = f.cels[i] ?? "";
        const same = /^=(\d+)\.(\d+)$/.exec(text);
        if (same) text = Number(same[1]) <= index ? (wire.frames[Number(same[1])].cels[Number(same[2])] ?? "") : "";
        const cel = unpackCel(text.startsWith("=") ? "" : text, w * h);
        for (let p = 0; p < cel.length; p++) if (cel[p] > wire.colors.length) cel[p] = 0;
        return cel;
      }),
    })),
  };
};
