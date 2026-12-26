/** What a person marks on a picture, and how a model hears about it. Places are pixels of the sprite, so marks fit at any zoom. */
import { clipAt, flatten, type SpriteDoc } from "./doc.ts";
import { nameOfColor, type Ramp } from "./palette.ts";

export interface Remark {
  id: string;
  text: string;
  /** The frame it was marked on. */
  at: number;
  /** Frames it counts for; without it, all of them. */
  frames?: number[];
  layer?: string;
  /** Lines drawn by hand. */
  strokes: [number, number][][];
  /** The parts that were pointed at, as rows of pixels: y, first x, last x. */
  spans: [number, number, number][];
}

export interface Part { spans: [number, number, number][]; layer?: string; name: string }

/** The connected part under a point: neighbouring pixels of the same material, on the layer one sees there. */
export const partAt = (doc: SpriteDoc, frame: number, x: number, y: number, ramps: readonly Ramp[]): Part | undefined => {
  const { w, h } = doc;
  if (x < 0 || y < 0 || x >= w || y >= h || !doc.frames[frame]) return undefined;
  const at = y * w + x;
  let layer = doc.layers.length - 1;
  while (layer >= 0 && (doc.layers[layer].hidden || !doc.frames[frame].cels[layer][at])) layer--;
  if (layer < 0) return undefined;
  const px = doc.frames[frame].cels[layer];
  const material = doc.colors.map((hex) => nameOfColor(ramps, hex)?.replace(/\d+$/, "") ?? hex);
  const wanted = material[px[at] - 1];
  const fits = Uint8Array.from([0, ...material.map((m) => (m === wanted ? 1 : 0))]);
  const inside = new Uint8Array(w * h);
  const stack = [at];
  inside[at] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const cx = i % w;
    for (const n of [cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, i - w, i + w])
      if (n >= 0 && n < inside.length && !inside[n] && fits[px[n]]) { inside[n] = 1; stack.push(n); }
  }
  return { spans: spansOf(inside, w, h), ...(doc.layers.length > 1 ? { layer: doc.layers[layer].name } : {}), name: wanted };
};

export const spansOf = (mask: Uint8Array, w: number, h: number): [number, number, number][] => {
  const out: [number, number, number][] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const from = x;
      while (x + 1 < w && mask[y * w + x + 1]) x++;
      out.push([y, from, x]);
    }
  return out;
};

export interface Area { x0: number; y0: number; x1: number; y1: number }
/** The pixels a remark is about, last ones included. */
export const areaOf = (r: Pick<Remark, "strokes" | "spans">, doc: Pick<SpriteDoc, "w" | "h">): Area | undefined => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const see = (x: number, y: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  for (const stroke of r.strokes) for (const [x, y] of stroke) see(Math.floor(x), Math.floor(y));
  for (const [y, a, b] of r.spans) { see(a, y); see(b, y); }
  if (x0 === Infinity) return undefined;
  const clamp = (v: number, most: number) => Math.min(most - 1, Math.max(0, v));
  return { x0: clamp(x0, doc.w), y0: clamp(y0, doc.h), x1: clamp(x1, doc.w), y1: clamp(y1, doc.h) };
};

/** A remark in words, with its place, for a model that may not see pictures. */
export const describeRemark = (r: Remark, number: number, doc: SpriteDoc, ramps: readonly Ramp[]): string => {
  const area = areaOf(r, doc);
  const clip = clipAt(doc, r.at);
  const where = [`marked on frame ${r.at}${clip ? ` (${clip.name})` : ""}`];
  if (area) {
    where.push(`x ${area.x0}-${area.x1}, y ${area.y0}-${area.y1}`);
    const px = flatten(doc, r.at);
    const count = new Map<number, number>();
    const see = (x: number, y: number) => { const v = px[y * doc.w + x]; if (v) count.set(v, (count.get(v) ?? 0) + 1); };
    if (r.spans.length) for (const [y, a, b] of r.spans) for (let x = a; x <= b; x++) see(x, y);
    else for (let y = area.y0; y <= area.y1; y++) for (let x = area.x0; x <= area.x1; x++) see(x, y);
    const names = [...count].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([v]) => nameOfColor(ramps, doc.colors[v - 1]) ?? doc.colors[v - 1]);
    if (names.length) where.push(`colours there: ${names.join(" ")}`);
  } else where.push("about the whole picture");
  if (r.layer) where.push(`layer "${r.layer}"`);
  const scope = !r.frames ? (doc.frames.length > 1 ? " Counts for every frame in which that part shows." : "") : r.frames.length === 1 && r.frames[0] === r.at ? " Counts for this frame only." : ` Counts for frames ${r.frames.join(", ")}.`;
  return `${number}. ${where.join("; ")}: ${r.text}${scope}`;
};

const num = (v: unknown, low: number, high: number) => Math.min(high, Math.max(low, Number.isFinite(Number(v)) ? Number(v) : low));
/** Remarks from outside, cut to what is sensible. */
export const readRemarks = (value: unknown): Remark[] =>
  (Array.isArray(value) ? value : []).slice(0, 40).flatMap((r: any): Remark[] => {
    const text = String(r?.text ?? "").trim().slice(0, 2000);
    if (!text) return [];
    return [{
      id: String(r.id ?? "").slice(0, 40), text, at: Math.round(num(r.at, 0, 1000)),
      ...(Array.isArray(r.frames) ? { frames: [...new Set<number>(r.frames.map((f: unknown) => Math.round(num(f, 0, 1000))))].sort((a, b) => a - b) } : {}),
      ...(r.layer ? { layer: String(r.layer).slice(0, 60) } : {}),
      strokes: (Array.isArray(r.strokes) ? r.strokes : []).slice(0, 40).map((s: any) => (Array.isArray(s) ? s : []).slice(0, 400).map((p: any): [number, number] => [num(p?.[0], -64, 1100), num(p?.[1], -64, 1100)])),
      spans: (Array.isArray(r.spans) ? r.spans : []).slice(0, 60000).map((s: any): [number, number, number] => [Math.round(num(s?.[0], 0, 1023)), Math.round(num(s?.[1], 0, 1023)), Math.round(num(s?.[2], 0, 1023))]),
    }];
  });
