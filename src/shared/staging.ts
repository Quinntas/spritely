/** Drawings as a game puts them together: backgrounds that scroll in layers, frames of any size, ground out of blocks. */
import { flatten, type SpriteDoc } from "./doc.ts";
import { isFont, sampleText, writeText } from "./font.ts";
import { isTerrain, type Laid, layTerrain, sampleOf } from "./terrain.ts";

/** Sizes that stay as they are at each side when a panel is stretched; what lies between repeats. */
export interface Border { left: number; top: number; right: number; bottom: number }
export const borderFits = (b: Border, w: number, h: number): boolean => [b.left, b.top, b.right, b.bottom].every((v) => Number.isInteger(v) && v >= 0) && b.left + b.right < w && b.top + b.bottom < h;
/** An even border that suits a size. */
export const usualBorder = (w: number, h: number): Border => { const n = Math.max(1, Math.min(8, Math.floor(Math.min(w, h) / 4))); return { left: n, top: n, right: n, bottom: n }; };

/** A panel or button at another size: corners stay, edges and the middle repeat. */
export const stretched = (doc: SpriteDoc, frame: number, w: number, h: number): Laid => {
  const b = doc.border;
  const px = flatten(doc, frame);
  if (!b) return { w: doc.w, h: doc.h, px };
  const [W, H] = [Math.max(w, b.left + b.right + 1), Math.max(h, b.top + b.bottom + 1)];
  const from = (at: number, size: number, own: number, low: number, high: number) => (at < low ? at : at >= size - high ? own - (size - at) : low + ((at - low) % (own - low - high)));
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) { const Y = from(y, H, doc.h, b.top, b.bottom); for (let x = 0; x < W; x++) out[y * W + x] = px[Y * doc.w + from(x, W, doc.w, b.left, b.right)]; }
  return { w: W, h: H, px: out };
};

export const isBackground = (doc: SpriteDoc): boolean => doc.layers.some((l) => l.scroll !== undefined);
/** A background as seen when the view has moved `x` pixels through the world. Every layer repeats across. */
export const scrolled = (doc: SpriteDoc, frame: number, x: number, w = doc.w): Laid => {
  const out = new Uint8Array(w * doc.h);
  doc.layers.forEach((l, i) => {
    const cel = doc.frames[frame]?.cels[i];
    if (l.hidden || l.guide || !cel) return;
    const by = Math.round(x * (l.scroll ?? 1));
    for (let X = 0; X < w; X++) { const from = (((X + by) % doc.w) + doc.w) % doc.w; for (let y = 0; y < doc.h; y++) { const v = cel[y * doc.w + from]; if (v) out[y * w + X] = v; } }
  });
  return { w, h: doc.h, px: out };
};

/** How a game would show this, where that is more than its frames; `at` is what the view has moved. */
export const staged = (doc: SpriteDoc, frame: number, at = 0): Laid | undefined => {
  if (isTerrain(doc)) return layTerrain(doc, sampleOf(doc));
  if (isFont(doc)) return writeText(doc, sampleText(doc));
  if (isBackground(doc)) return scrolled(doc, Math.min(frame, doc.frames.length - 1), at);
  if (!doc.border) return undefined;
  /* the drawing itself, wide, high and large, side by side */
  const gap = 4;
  const all = [[doc.w, doc.h], [doc.w * 2, doc.h], [doc.w, doc.h * 2], [Math.round(doc.w * 2.5), doc.h * 2]].map(([w, h]) => stretched(doc, frame, w, h));
  const w = all.reduce((n, p) => n + p.w + gap, -gap), h = Math.max(...all.map((p) => p.h));
  const px = new Uint8Array(w * h);
  let ox = 0;
  for (const p of all) { for (let y = 0; y < p.h; y++) px.set(p.px.subarray(y * p.w, (y + 1) * p.w), y * w + ox); ox += p.w + gap; }
  return { w, h, px };
};
