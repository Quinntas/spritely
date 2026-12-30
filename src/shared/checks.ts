/**
 * What the eye catches too late, measured: limbs flung out in one frame, feet
 * that slide, people of different heights, torn rows, stray pixels, colours off
 * the palette, pictures drawn at two pixel sizes.
 */
import { artOf, contentBox, type Box, flatten, playOrder, shiftClips, type SpriteDoc } from "./doc.ts";
import { chromaOf, labOf, nameOfColor, nearestColor, paletteColors, type Ramp } from "./palette.ts";
import { borderFits } from "./staging.ts";
import { isTerrain, layTerrain, sampleOf } from "./terrain.ts";

export type SpriteKind = "character" | "creature" | "item" | "prop" | "tile" | "effect" | "outfit" | "background" | "boss" | "interface";

export interface Finding {
  code: string;
  severity: "error" | "warn";
  text: string;
  /** Frames it is about. */
  frames?: number[];
  /** Pixels to point at in the first of those frames. */
  pixels?: [number, number][];
  fix?: "snap" | "strays" | "baseline" | "duplicates";
}

export interface CheckContext {
  kind: SpriteKind;
  ramps?: readonly Ramp[];
  lock?: boolean;
  /** How tall people are, outline included. */
  figure?: number;
}

export const strayPixels = (px: Uint8Array, w: number, h: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!px[i]) continue;
      const l = x > 0, r = x < w - 1;
      if ((l && px[i - 1]) || (r && px[i + 1])) continue;
      if (y > 0 && (px[i - w] || (l && px[i - w - 1]) || (r && px[i - w + 1]))) continue;
      if (y < h - 1 && (px[i + w] || (l && px[i + w - 1]) || (r && px[i + w + 1]))) continue;
      out.push([x, y]);
    }
  return out;
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

const solidIn = (px: Uint8Array): number => { let n = 0; for (let i = 0; i < px.length; i++) if (px[i]) n++; return n; };

const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);

/** Largest n for which the whole picture is made of n × n squares. */
export const pixelSize = (frames: readonly Uint8Array[], w: number, h: number): number => {
  for (const n of [4, 3, 2]) {
    for (let oy = 0; oy < n; oy++)
      for (let ox = 0; ox < n; ox++) {
        let same = true;
        let cells = 0;
        for (const px of frames) {
          for (let y = 0; same && y < h; y++)
            for (let x = 0; x < w; x++) {
              const bx = x - ((((x - ox) % n) + n) % n);
              const by = y - ((((y - oy) % n) + n) % n);
              if (px[y * w + x] !== (bx < 0 || by < 0 ? 0 : px[by * w + bx])) { same = false; break; }
              if (px[y * w + x]) cells++;
            }
          if (!same) break;
        }
        if (same && cells > n * n * 6) return n;
      }
  }
  return 1;
};

/** For each row the sideways shift that best maps it on the next frame, or undefined for an empty or changed row. */
const SHIFTS = [0, 1, -1, 2, -2, 3, -3];
const rowShifts = (a: Uint8Array, b: Uint8Array, w: number, h: number): (number | undefined)[] => {
  const out = new Array<number | undefined>(h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let solid = 0;
    let same = true;
    for (let i = row; i < row + w; i++) { if (a[i]) solid++; if (a[i] !== b[i]) same = false; }
    if (solid < 4) continue;
    if (same) { out[y] = 0; continue; }
    let bestMiss = Math.max(1, solid * 0.12);
    for (const d of SHIFTS) {
      let miss = 0;
      for (let x = -3; x < w + 3 && miss < bestMiss; x++) {
        const from = x >= 0 && x < w ? a[row + x] : 0;
        const to = x + d >= 0 && x + d < w ? b[row + x + d] : 0;
        if (from !== to) miss++;
      }
      if (miss < bestMiss) { bestMiss = miss; out[y] = d; }
    }
  }
  return out;
};

/** Frames in which an outfit no longer sits on its body as it does in the first. */
const looseFrames = (doc: SpriteDoc): number[] => {
  const g = doc.layers.findIndex((l) => l.guide);
  if (g < 0) return [];
  const art = artOf(doc);
  const share = (i: number) => {
    const worn = flatten(art, i), body = doc.frames[i].cels[g];
    let [all, on] = [0, 0];
    for (let p = 0; p < worn.length; p++) if (worn[p]) { all++; if (body[p]) on++; }
    return { all, on: all ? on / all : 0 };
  };
  const first = share(0);
  if (!first.all) return [];
  return doc.frames.flatMap((_, i) => { const now = share(i); return i && now.all && (now.on < first.on * 0.75 || now.all < first.all * 0.5) ? [i] : []; });
};

export const runChecks = (whole: SpriteDoc, context: CheckContext): Finding[] => {
  const doc = artOf(whole);
  const { w, h } = doc;
  const out: Finding[] = [];
  const pictures = doc.frames.map((f, i) => (f.cels.length === 1 && !doc.layers[0].hidden ? f.cels[0] : flatten(doc, i)));
  const boxes = pictures.map((px) => contentBox(px, w, h));
  const empty = boxes.flatMap((b, i) => (b ? [] : [i]));
  if (empty.length === doc.frames.length) return [{ code: "empty", severity: "error", text: "Nothing is drawn yet." }];
  /* an effect may fade to nothing */
  if (empty.length && context.kind !== "effect")
    out.push({ code: "empty-frame", severity: "error", text: `${list(empty)} ${empty.length > 1 ? "are" : "is"} empty.`, frames: empty });

  /* colour */
  const used = new Uint8Array(256);
  for (const px of pictures) for (let i = 0; i < px.length; i++) used[px[i]] = 1;
  const colors = doc.colors.filter((_, i) => used[i + 1]);
  const ramps = context.ramps ?? [];
  if (context.lock && ramps.length) {
    const off = colors.filter((c) => !nameOfColor(ramps, c));
    if (off.length)
      out.push({ code: "palette", severity: "error", text: `${off.length} colour${off.length > 1 ? "s are" : " is"} not in the palette.`, fix: "snap" });
  }
  if (!["effect", "outfit", "background", "interface"].includes(context.kind) && colors.length) {
    const light = colors.map((c) => labOf(c)[0]);
    const pixels = pictures.reduce((sum, px) => sum + solidIn(px), 0) / pictures.length;
    if (pixels > 90 && spread(light) < 0.35)
      out.push({ code: "flat", severity: "warn", text: "The lightest and darkest tones are close together, so it reads as washed out." });
    else if (pixels > 90 && colors.length < 5)
      out.push({ code: "few-tones", severity: "warn", text: `Only ${colors.length} colours: shapes this size need shading to have volume.` });
    if (pixels > 90 && colors.length >= 5 && Math.max(...colors.map(chromaOf)) < 0.03)
      out.push({ code: "grey", severity: "warn", text: "Every colour is nearly grey." });
  }

  if (doc.font) {
    /* dots are single pixels here, and no letter moves */
    const seen = new Map<string, number>(), again: number[] = [], alike: string[] = [], pictureOf = new Map<string, string>();
    doc.frames.forEach((f, i) => {
      if (!f.char) return;
      if (seen.has(f.char)) again.push(i);
      seen.set(f.char, i);
      const b = boxes[i];
      if (!b || !/[\p{L}\p{N}]/u.test(f.char)) return;
      const key = `${b.y0} ${Array.from({ length: b.y1 - b.y0 }, (_, y) => pictures[i].subarray((b.y0 + y) * w + b.x0, (b.y0 + y) * w + b.x1).join()).join(";")}`;
      const twin = pictureOf.get(key);
      if (twin && twin !== f.char) alike.push(`${twin} and ${f.char}`);
      pictureOf.set(key, f.char);
    });
    const nameless = doc.frames.flatMap((f, i) => (f.char || !boxes[i] ? [] : [i]));
    if (alike.length) out.push({ code: "alike", severity: "error", text: `These look exactly the same: ${alike.slice(0, 6).join(", ")}.` });
    if (again.length) out.push({ code: "twice", severity: "warn", frames: again, text: `${list(again)} show${again.length > 1 ? "" : "s"} a character the font has already; the first one is used.` });
    if (nameless.length) out.push({ code: "nameless", severity: "warn", frames: nameless, text: `${list(nameless)}: say which character it is, or no game can write it.` });
    return out;
  }

  /* pixels */
  const size = pixelSize(pictures, w, h);
  if (size > 1)
    out.push({ code: "pixel-size", severity: "error", text: `Drawn with ${size}×${size} blocks instead of single pixels. Next to other sprites the pixels won't match.` });
  /* stars are single pixels */
  if (context.kind !== "effect" && context.kind !== "background") {
    const strays = pictures.flatMap((px, i) => { const p = strayPixels(px, w, h); return p.length ? [{ i, p }] : []; });
    if (strays.length)
      out.push({
        code: "strays", severity: "warn", fix: "strays", frames: strays.map((s) => s.i), pixels: strays[0].p,
        text: `${strays.reduce((n, s) => n + s.p.length, 0)} loose pixel${strays.reduce((n, s) => n + s.p.length, 0) > 1 ? "s" : ""} in ${list(strays.map((s) => s.i)).toLowerCase()}.`,
      });
  }

  if (context.kind === "background") {
    doc.layers.forEach((l, i) => {
      const cel = doc.frames[0].cels[i];
      if (l.hidden) return;
      const solid = solidIn(cel);
      if (!solid) out.push({ code: "empty-layer", severity: "error", text: `The layer “${l.name}” is empty.` });
      else if (i === 0 && solid < cel.length) out.push({ code: "open-sky", severity: "error", text: `The furthest layer, “${l.name}”, has clear pixels; it has to fill the whole picture.` });
      else if (i > 0 && solid === cel.length) out.push({ code: "covered", severity: "error", text: `The layer “${l.name}” is solid and hides everything behind it.` });
      if (solid && l.scroll !== 0 && seamAcross(cel, doc) > 2.2) out.push({ code: "seam", severity: "warn", text: `The layer “${l.name}” shows a seam where its right edge meets its left one.` });
    });
    return out;
  }
  if (context.kind === "interface") {
    if (doc.border && !borderFits(doc.border, w, h)) out.push({ code: "border", severity: "error", text: "The border leaves nothing in the middle to repeat." });
    else if (doc.border) {
      const b = doc.border;
      const uneven = pictures.flatMap((px, i) => (Math.max(bandSeam(px, doc, b.left, w - b.right, true), bandSeam(px, doc, b.top, h - b.bottom, false)) > 2.2 ? [i] : []));
      if (uneven.length) out.push({ code: "stretch", severity: "warn", frames: uneven, text: `${list(uneven)}: what lies between the borders doesn't repeat, so seams show when it is stretched.` });
    }
    return out;
  }
  if (context.kind === "outfit") {
    const loose = looseFrames(whole);
    if (loose.length) out.push({ code: "loose", severity: "warn", frames: loose, text: `The outfit doesn't sit on the body in ${list(loose).toLowerCase()} as it does in frame 0.` });
    return out;
  }
  if (context.kind === "tile" && isTerrain(doc)) {
    if (terrainSeam(doc) > 1.9) out.push({ code: "seam", severity: "warn", text: "Neighbouring blocks don't continue into each other, so seams show in the ground." });
    return out;
  }
  if (context.kind === "tile") {
    const seam = seamScore(pictures[0], doc);
    if (seam > 1.9) out.push({ code: "seam", severity: "warn", text: "The edges don't continue on the other side, so a seam shows when it repeats.", frames: [0] });
    return out;
  }

  const clipped = boxes.flatMap((b, i) => (b && (b.x0 === 0 || b.x1 === w) && w > 8 && context.kind !== "effect" && fills(b, w, h) ? [i] : []));
  if (clipped.length)
    out.push({ code: "clipped", severity: "warn", text: `${list(clipped)} touch${clipped.length > 1 ? "" : "es"} the side of the canvas; something may be cut off.`, frames: clipped });

  /* figure */
  const body = context.kind === "character";
  const upright = boxes.flatMap((b, i) => (b && standing(doc, i) ? [{ b, i }] : []));
  if (body && upright.length) {
    const heights = upright.map(({ b }) => b.y1 - b.y0);
    if (context.figure) {
      const first = heights[0];
      if (first !== context.figure)
        out.push({ code: "figure", severity: "error", text: `Stands ${first} pixels tall. People in this project are ${context.figure}.`, frames: [upright[0].i] });
    }
    const { b, i } = upright[0];
    const lean = leanOf(pictures[i], b, w);
    if (Math.abs(lean) > Math.max(1.5, (b.x1 - b.x0) * 0.16))
      out.push({ code: "lean", severity: "warn", text: `The head sits ${Math.abs(lean).toFixed(0)} pixels ${lean > 0 ? "right" : "left"} of the feet, so it looks like falling over.`, frames: [i] });
  }

  /* motion, clip by clip */
  const alive = context.kind === "character" || context.kind === "creature" || context.kind === "boss";
  /* many frames without clips are a sheet of poses, not one movement */
  const clips = doc.clips.length ? doc.clips : doc.frames.length > 1 && doc.frames.length <= 16 ? [{ name: "all", from: 0, to: doc.frames.length - 1, loop: "loop" as const }] : [];
  const hues = doc.colors.map(hueOf);
  for (const clip of clips) {
    const order = playOrder({ ...clip, loop: "once" }).filter((i) => boxes[i]);
    if (order.length < 2) continue;
    const grounded = alive && (doc.clips.length ? /walk|run|idle|stand|step|breathe|blink|talk|sneak|crouch|use/i.test(clip.name) : true);
    if (grounded) {
      const feet = order.map((i) => boxes[i]!.y1);
      const floor = median(feet);
      const off = order.filter((i) => Math.abs(boxes[i]!.y1 - floor) >= (order.length > 2 ? 1 : 2));
      if (off.length && off.length < order.length)
        out.push({ code: "baseline", severity: "warn", fix: "baseline", frames: off, text: `${clip.name}: the feet leave the ground line in ${list(off).toLowerCase()}.` });
    }
    if (grounded && order.length >= 4 && order.length <= 16) {
      const other = recoloured(order.map((i) => pictures[i]), hues);
      if (other.length) {
        const frames = other.map((n) => order[n]);
        out.push({ code: "recolour", severity: "warn", frames, text: `${clip.name}: something has another colour in ${list(frames).toLowerCase()} than in the rest.` });
      }
    }
    /* reach: how far anything goes beyond the usual outline */
    if (order.length >= 3 && alive) {
      const left = median(order.map((i) => boxes[i]!.x0));
      const right = median(order.map((i) => boxes[i]!.x1));
      /* a swing is meant to reach */
      const swing = /use|attack|swing|slash|stab|thrust|punch|chop|mine|dig|throw|cast|shoot|hit/i.test(clip.name);
      const limit = Math.max(2, Math.round((right - left) * 0.22)) * (swing ? 2 : 1);
      const far = order.filter((i) => left - boxes[i]!.x0 > limit || boxes[i]!.x1 - right > limit);
      if (far.length && far.length <= order.length / 2)
        out.push({
          code: "reach", severity: "warn", frames: far,
          text: `${clip.name}: in ${list(far).toLowerCase()} a limb reaches ${Math.max(...far.map((i) => Math.max(left - boxes[i]!.x0, boxes[i]!.x1 - right)))} pixels further than in the rest.`,
        });
    }
    /* change from one frame to the next */
    const pairs = order.map((i, n) => [i, order[(n + 1) % order.length]] as const).slice(0, clip.loop === "loop" ? undefined : -1);
    const change = pairs.map(([a, b]) => {
      let diff = 0;
      let area = 0;
      const pa = pictures[a];
      const pb = pictures[b];
      for (let p = 0; p < pa.length; p++) {
        if (pa[p] || pb[p]) area++;
        if (pa[p] !== pb[p]) diff++;
      }
      return area ? diff / area : 0;
    });
    const same = pairs.flatMap(([, b], n) => (change[n] === 0 ? [b] : []));
    if (same.length && order.length > 1)
      out.push({ code: "duplicate", severity: "warn", fix: "duplicates", frames: same, text: `${clip.name}: ${list(same).toLowerCase()} repeat${same.length > 1 ? "" : "s"} the frame before.` });
    if (order.length >= 4 && alive) {
      const usual = median(change);
      const jumps = pairs.flatMap(([, b], n) => (change[n] > Math.max(0.3, usual * 2.1) ? [b] : []));
      if (jumps.length && jumps.length < order.length / 2)
        out.push({ code: "pop", severity: "warn", frames: jumps, text: `${clip.name}: a jump into ${list(jumps).toLowerCase()}. An in-between would smooth it.` });
    }
    /* tearing: neighbouring rows sliding by different amounts */
    for (const [a, b] of pairs) {
      const shifts = rowShifts(pictures[a], pictures[b], w, h);
      let tears = 0;
      let known = 0;
      for (let y = 1; y < h; y++) {
        if (shifts[y] === undefined || shifts[y - 1] === undefined) continue;
        known++;
        if (shifts[y] !== shifts[y - 1]) tears++;
      }
      if (known > 8 && tears >= 3 && tears / known > 0.12) {
        out.push({ code: "tear", severity: "warn", frames: [b], text: `${clip.name}: rows slide apart between frames ${a} and ${b}. Move whole parts by whole pixels.` });
        break;
      }
    }
  }
  return out;
};

/** Direction of a colour in degrees; what is nearly grey or black has none. */
const hueOf = (hex: string): number | undefined => {
  const [light, a, b] = labOf(hex);
  return light > 0.25 && Math.hypot(a, b) >= 0.04 ? (Math.atan2(b, a) * 180) / Math.PI : undefined;
};
/** Pictures of one movement with far more of some hue than the others: limbs that pass hide up to 0.06 of a figure, a garment is more. */
const recoloured = (pictures: readonly Uint8Array[], hues: readonly (number | undefined)[]): number[] => {
  const found = new Set<number>();
  for (let hue = 0; hue < 360; hue += 15) {
    const near = hues.map((h) => h !== undefined && Math.abs(((h - hue + 540) % 360) - 180) <= 25);
    const share = pictures.map((px) => { let n = 0; for (const v of px) if (v && near[v - 1]) n++; return n / solidIn(px); });
    const usual = median(share);
    share.forEach((s, i) => { if (s - usual > 0.08) found.add(i); });
  }
  return [...found].sort((a, b) => a - b);
};

const fills = (b: Box, w: number, h: number) => !(b.x0 === 0 && b.x1 === w && b.y1 - b.y0 >= h * 0.9);

const standing = (doc: SpriteDoc, index: number): boolean => {
  const clip = doc.clips.find((c) => index >= c.from && index <= c.to);
  return !clip || /idle|stand|breathe|blink/i.test(clip.name);
};

/** Middle of the head minus middle of the feet. */
const leanOf = (px: Uint8Array, b: Box, w: number): number => {
  const middle = (y0: number, y1: number) => {
    let sum = 0;
    let count = 0;
    for (let y = y0; y < y1; y++) for (let x = b.x0; x < b.x1; x++) if (px[y * w + x]) { sum += x; count++; }
    return count ? sum / count : 0;
  };
  const height = b.y1 - b.y0;
  return middle(b.y0, b.y0 + Math.ceil(height * 0.3)) - middle(b.y1 - Math.ceil(height * 0.15), b.y1);
};

const gapsOf = (doc: SpriteDoc) => {
  const labs = doc.colors.map((c) => labOf(c));
  return (a: number, b: number) => {
    if (a === b) return 0;
    if (!a || !b) return 0.5;
    const [p, q] = [labs[a - 1], labs[b - 1]];
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  };
};
/** The step from the end of a band back to its beginning, against the steps inside; about 1 when it repeats well. */
const bandSeam = (px: Uint8Array, doc: SpriteDoc, from: number, to: number, across: boolean): number => {
  const { w, h } = doc;
  const gap = gapsOf(doc);
  const other = across ? h : w;
  const at = (along: number, side: number) => (across ? px[side * w + along] : px[along * w + side]);
  let [seam, inside] = [0, 0];
  for (let s = 0; s < other; s++) {
    seam += gap(at(to - 1, s), at(from, s)) / other;
    for (let a = from + 1; a < to; a++) inside += gap(at(a - 1, s), at(a, s)) / (other * Math.max(1, to - from - 1));
  }
  return seam < 0.012 ? 0 : seam / Math.max(inside, 0.01);
};
const seamAcross = (px: Uint8Array, doc: SpriteDoc) => bandSeam(px, doc, 0, doc.w, true);
/** Steps between neighbouring blocks of a piece of ground, against those inside of blocks. */
const terrainSeam = (doc: SpriteDoc): number => {
  const map = layTerrain(doc, sampleOf(doc));
  const gap = gapsOf(doc);
  let [seam, seams, inside, insides] = [0, 0, 0, 0];
  for (let y = 0; y < map.h; y++) for (let x = 0; x < map.w; x++) {
    const v = map.px[y * map.w + x];
    for (const [X, Y, border] of [[x + 1, y, (x + 1) % doc.w === 0], [x, y + 1, (y + 1) % doc.h === 0]] as const) {
      if (X >= map.w || Y >= map.h) continue;
      const u = map.px[Y * map.w + X];
      /* where ground ends there is a step anyway */
      if (!v || !u) continue;
      if (border) { seam += gap(v, u); seams++; } else { inside += gap(v, u); insides++; }
    }
  }
  return seam / Math.max(1, seams) / Math.max(inside / Math.max(1, insides), 0.01);
};

/** Difference across the seam compared with the difference inside; about 1 when it repeats well. */
export const seamScore = (px: Uint8Array, doc: SpriteDoc): number => {
  const { w, h } = doc;
  const labs = doc.colors.map((c) => labOf(c));
  const gap = (a: number, b: number) => {
    if (a === b) return 0;
    if (!a || !b) return 0.5;
    const [p, q] = [labs[a - 1], labs[b - 1]];
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  };
  let seam = 0;
  let inside = 0;
  for (let y = 0; y < h; y++) {
    seam += gap(px[y * w + w - 1], px[y * w]) / h;
    for (let x = 1; x < w; x++) inside += gap(px[y * w + x - 1], px[y * w + x]) / (h * (w - 1));
  }
  let seamV = 0;
  let insideV = 0;
  for (let x = 0; x < w; x++) {
    seamV += gap(px[(h - 1) * w + x], px[x]) / w;
    for (let y = 1; y < h; y++) insideV += gap(px[(y - 1) * w + x], px[y * w + x]) / (w * (h - 1));
  }
  return Math.max(seam / Math.max(inside, 0.01), seamV / Math.max(insideV, 0.01));
};

export const list = (frames: readonly number[]): string => {
  const parts: string[] = [];
  for (let i = 0; i < frames.length; i++) {
    let j = i;
    while (frames[j + 1] === frames[j] + 1) j++;
    parts.push(j > i + 1 ? `${frames[i]}–${frames[j]}` : frames.slice(i, j + 1).join(", "));
    i = j;
  }
  return `Frame${frames.length > 1 ? "s" : ""} ${parts.join(", ")}`;
};

/** Repairs what has one right answer. Changes the document in place. */
export const applyFix = (doc: SpriteDoc, finding: Finding, ramps: readonly Ramp[]): void => {
  const { w, h } = doc;
  switch (finding.fix) {
    case "snap":
      snapToPalette(doc, paletteColors(ramps));
      return;
    case "strays":
      for (const i of finding.frames ?? [])
        for (const [x, y] of strayPixels(flatten(artOf(doc), i), w, h)) doc.frames[i].cels.forEach((cel, l) => { if (!doc.layers[l].guide) cel[y * w + x] = 0; });
      return;
    case "baseline": {
      const clip = doc.clips.find((c) => (finding.frames ?? []).every((f) => f >= c.from && f <= c.to)) ?? { from: 0, to: doc.frames.length - 1 };
      const foot = (i: number) => contentBox(flatten(doc, i), w, h)?.y1;
      const feet = Array.from({ length: clip.to - clip.from + 1 }, (_, n) => foot(clip.from + n)).filter((v) => v !== undefined);
      const floor = median(feet);
      for (const i of finding.frames ?? []) {
        const at = foot(i);
        if (at === undefined || at === floor) continue;
        const dy = floor - at;
        const frame = doc.frames[i];
        frame.cels = frame.cels.map((cel) => {
          const moved = new Uint8Array(cel.length);
          for (let y = 0; y < h; y++) if (y - dy >= 0 && y - dy < h) moved.set(cel.subarray((y - dy) * w, (y - dy + 1) * w), y * w);
          return moved;
        });
        for (const a of Object.values(frame.anchors)) a.y += dy;
      }
      return;
    }
    case "duplicates":
      for (const i of [...(finding.frames ?? [])].sort((a, b) => b - a)) {
        if (i === 0 || doc.frames.length < 2) continue;
        doc.frames[i - 1].ms += doc.frames[i].ms;
        doc.frames.splice(i, 1);
        doc.clips = shiftClips(doc.clips, i, -1);
      }
      return;
  }
};

export const snapToPalette = (doc: SpriteDoc, options: readonly string[]): void => {
  if (!options.length) return;
  const target: string[] = [];
  const map = new Uint8Array(256);
  doc.colors.forEach((hex, i) => {
    const near = options.includes(hex) ? hex : nearestColor(hex, options);
    let at = target.indexOf(near);
    if (at < 0) at = target.push(near) - 1;
    map[i + 1] = at + 1;
  });
  for (const f of doc.frames) for (const c of f.cels) for (let i = 0; i < c.length; i++) c[i] = map[c[i]];
  doc.colors = target;
};
