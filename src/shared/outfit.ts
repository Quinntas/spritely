/**
 * Clothes and armour for somebody who is drawn already. The body lies under the outfit as a guide in every frame; a
 * program carries the outfit from one frame to the others along the way the body moves.
 */
import { cloneDoc, flatten, resizeDoc, type SpriteDoc, uid } from "./doc.ts";
import { strayPixels } from "./checks.ts";
import { flow } from "./tween.ts";

export const guideOf = (doc: SpriteDoc): number => doc.layers.findIndex((l) => l.guide);
/** An outfit has the body of a sprite under it. */
export const isOutfit = (doc: SpriteDoc): boolean => doc.layers.some((l) => l.guide && l.guide !== "design");

/** An empty outfit for a body: same canvas, frames, times, clips and points. */
export const outfitFor = (body: SpriteDoc, bodyId: string, name = "outfit"): SpriteDoc => {
  const doc = cloneDoc(body);
  return {
    w: body.w, h: body.h, colors: doc.colors, clips: doc.clips, pivot: doc.pivot,
    layers: [{ id: uid(), name: "body", guide: bodyId }, { id: uid(), name }],
    frames: doc.frames.map((f, i) => ({ id: f.id, ms: f.ms, anchors: f.anchors, cels: [flatten(body, i), new Uint8Array(body.w * body.h)] })),
  };
};

/** Where each pixel around the body `to` comes from in the body `from`. */
const origins = (to: Uint8Array, from: Uint8Array, w: number, h: number): Int8Array => {
  const field = flow(to, from, w, h);
  /* what sticks out goes with the part of the body it is nearest to */
  const known = new Uint8Array(w * h);
  let edge: number[] = [];
  for (let i = 0; i < known.length; i++) if (to[i]) { known[i] = 1; edge.push(i); }
  while (edge.length) {
    const next: number[] = [];
    for (const i of edge) {
      const x = i % w, y = (i - x) / w;
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
        const X = x + dx, Y = y + dy, k = Y * w + X;
        if (X < 0 || Y < 0 || X >= w || Y >= h || known[k]) continue;
        known[k] = 1;
        field[k * 2] = field[i * 2];
        field[k * 2 + 1] = field[i * 2 + 1];
        next.push(k);
      }
    }
    edge = next;
  }
  return field;
};

/** What is worn in one frame, moved to where the body is in another. */
export const carried = (worn: readonly Uint8Array[], from: Uint8Array, to: Uint8Array, w: number, h: number): Uint8Array[] => {
  if (from.every((v, i) => v === to[i])) return worn.map((c) => c.slice());
  const field = origins(to, from, w, h);
  return worn.map((cel) => {
    const out = new Uint8Array(w * h);
    if (cel.every((v) => !v)) return out;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, X = x + field[i * 2], Y = y + field[i * 2 + 1];
      if (X >= 0 && Y >= 0 && X < w && Y < h) out[i] = cel[Y * w + X];
    }
    /* a tear of one pixel where two parts of the body go different ways */
    const at = (px: Uint8Array, x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : px[y * w + x]);
    const around = (px: Uint8Array, x: number, y: number) => [at(px, x - 1, y), at(px, x + 1, y), at(px, x, y - 1), at(px, x, y + 1)].filter(Boolean);
    let holes = false;
    for (let i = 0; i < cel.length && !holes; i++) holes = !cel[i] && around(cel, i % w, Math.floor(i / w)).length === 4;
    if (!holes) {
      const torn = out.slice();
      for (let i = 0; i < out.length; i++) if (!torn[i]) { const n = around(torn, i % w, Math.floor(i / w)); if (n.length === 4) out[i] = n[0]; }
    }
    if (!strayPixels(cel, w, h).length) for (const [x, y] of strayPixels(out, w, h)) out[y * w + x] = 0;
    return out;
  });
};

/** Puts the outfit of one frame on others. */
export const carryOutfit = (doc: SpriteDoc, from: number, to: readonly number[]): SpriteDoc => {
  const g = guideOf(doc);
  if (g < 0) throw new Error("This has no body under it to follow");
  const source = doc.frames[from];
  const worn = source.cels.filter((_, i) => !doc.layers[i].guide);
  return {
    ...doc,
    frames: doc.frames.map((f, i) => {
      if (i === from || !to.includes(i)) return f;
      const moved = carried(worn, source.cels[g], f.cels[g], doc.w, doc.h);
      let n = 0;
      return { ...f, cels: f.cels.map((c, l) => (doc.layers[l].guide ? c : moved[n++])) };
    }),
  };
};

/** The outfit on its body as that is drawn now. Frames that are new get the outfit of the first one. */
export const refit = (doc: SpriteDoc, body: SpriteDoc): SpriteDoc => {
  const g = guideOf(doc);
  if (g < 0) throw new Error("This has no body under it to follow");
  const placed = resizeDoc(doc, body.w, body.h, body.pivot.x - doc.pivot.x, body.pivot.y - doc.pivot.y);
  /* the body brings its own colours */
  const colors = [...placed.colors];
  const map = new Uint8Array(256);
  const plain = body.frames.map((_, i) => flatten(body, i));
  for (const px of plain) for (const v of px) if (v && !map[v]) {
    let at = colors.indexOf(body.colors[v - 1]);
    if (at < 0) { if (colors.length >= 255) throw new Error("The outfit and its body have more than 255 colours together"); at = colors.push(body.colors[v - 1]) - 1; }
    map[v] = at + 1;
  }
  const first = placed.frames[0];
  const worn = first.cels.filter((_, i) => !doc.layers[i].guide);
  const old = new Map(placed.frames.map((f) => [f.id, f]));
  return {
    ...placed, colors, clips: body.clips.map((c) => ({ ...c })), pivot: { ...body.pivot },
    frames: body.frames.map((f, i) => {
      const now = plain[i].map((v) => map[v]);
      const same = old.get(f.id);
      /* a pose that was drawn anew needs its outfit carried too */
      const kept = same && same.cels[g].every((v, p) => (v === 0) === (now[p] === 0));
      const moved = kept ? undefined : same ? carried(same.cels.filter((_, l) => !doc.layers[l].guide), same.cels[g], now, body.w, body.h) : carried(worn, first.cels[g], now, body.w, body.h);
      let n = 0;
      return { id: f.id, ms: f.ms, anchors: Object.fromEntries(Object.entries(f.anchors).map(([k, a]) => [k, { ...a }])), cels: doc.layers.map((l, at) => (l.guide ? now : moved ? moved[n++] : same!.cels[at])) };
    }),
  };
};
