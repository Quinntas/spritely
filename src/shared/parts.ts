/**
 * Large things out of parts: each part is a layer with the place it turns around and the part that carries it. A program
 * moves them, or the game does it with the exported parts.
 */
import { blankFrame, type Clip, type Layer, type LoopMode, MAX_FRAMES, type SpriteDoc } from "./doc.ts";
import { addClip } from "./edit.ts";

/** How a part stands in one frame, against how it was drawn. */
export interface Turn { dx?: number; dy?: number; angle?: number }
export type Pose = Record<string, Turn>;

export const isParts = (doc: SpriteDoc): boolean => doc.layers.some((l) => l.joint);
export const partsOf = (doc: SpriteDoc): Layer[] => doc.layers.filter((l) => !l.guide);
const byName = (doc: SpriteDoc, name?: string): Layer | undefined => (name ? doc.layers.find((l) => !l.guide && l.name.toLowerCase() === name.toLowerCase()) : undefined);
/** How many parts carry this one, one after the other. */
export const depthOf = (doc: SpriteDoc, layer: Layer): number => {
  let n = 0;
  for (let at = byName(doc, layer.on); at && at !== layer && n < 12; at = byName(doc, at.on)) n++;
  return n;
};
const carries = (doc: SpriteDoc, carrier: Layer, layer: Layer): boolean => {
  let at: Layer | undefined = layer;
  for (let n = 0; at && n < 12; n++) { if (at === carrier) return true; at = byName(doc, at.on); }
  return false;
};

/** Where a part hangs on the one that carries it: the middle of what they share, or the nearest place. */
export const guessJoint = (doc: SpriteDoc, layer: number): { x: number; y: number } => {
  const { w } = doc;
  const cel = doc.frames[0].cels[layer];
  const on = byName(doc, doc.layers[layer].on);
  const other = on && on !== doc.layers[layer] ? doc.frames[0].cels[doc.layers.indexOf(on)] : undefined;
  const middle = (test: (i: number) => boolean) => {
    let [n, x, y] = [0, 0, 0];
    for (let i = 0; i < cel.length; i++) if (test(i)) { n++; x += i % w; y += Math.floor(i / w); }
    return n ? { x: Math.round(x / n), y: Math.round(y / n) } : undefined;
  };
  const own = middle((i) => !!cel[i]) ?? { ...doc.pivot };
  if (!other) return own;
  const shared = middle((i) => !!cel[i] && !!other[i]);
  if (shared) return shared;
  const to = middle((i) => !!other[i]) ?? own;
  let best = own, least = Infinity;
  for (let i = 0; i < cel.length; i++) if (cel[i]) { const x = i % w, y = Math.floor(i / w), d = Math.hypot(x - to.x, y - to.y); if (d < least) { least = d; best = { x, y }; } }
  return best;
};
/** Every part gets the joint it still lacks. */
export const withJoints = (doc: SpriteDoc): SpriteDoc => ({ ...doc, layers: doc.layers.map((l, i) => (l.guide || l.joint ? l : { ...l, joint: guessJoint(doc, i) })) });

/** Twice as large with smooth slants (Scale2x), so that turning leaves cleaner lines. */
const doubled = (px: Uint8Array, w: number, h: number): Uint8Array => {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = px[y * w + x];
    const [a, b, c, d] = [y ? px[(y - 1) * w + x] : 0, x < w - 1 ? px[y * w + x + 1] : 0, x ? px[y * w + x - 1] : 0, y < h - 1 ? px[(y + 1) * w + x] : 0];
    const at = y * 2 * w * 2 + x * 2;
    out[at] = c === a && c !== d && a !== b ? a : p;
    out[at + 1] = a === b && a !== c && b !== d ? b : p;
    out[at + w * 2] = d === c && d !== b && c !== a ? c : p;
    out[at + w * 2 + 1] = b === d && b !== a && d !== c ? d : p;
  }
  return out;
};
const large = new WeakMap<Uint8Array, Uint8Array>();

/** The layers of the rest frame with every part where a pose puts it. */
export const posed = (doc: SpriteDoc, pose: Pose, rest = 0): Uint8Array[] => {
  const { w, h } = doc;
  const turns = new Map(Object.entries(pose).map(([name, t]) => [name.toLowerCase(), t]));
  interface Place { angle: number; from: { x: number; y: number }; to: { x: number; y: number } }
  const known = new Map<Layer, Place>();
  const spin = (p: Place, x: number, y: number) => {
    const c = Math.cos((p.angle * Math.PI) / 180), s = Math.sin((p.angle * Math.PI) / 180);
    return { x: p.to.x + c * (x - p.from.x) - s * (y - p.from.y), y: p.to.y + s * (x - p.from.x) + c * (y - p.from.y) };
  };
  const placeOf = (l: Layer, deep = 0): Place => {
    const found = known.get(l);
    if (found) return found;
    const joint = l.joint ?? doc.pivot;
    const on = byName(doc, l.on);
    const t = turns.get(l.name.toLowerCase()) ?? {};
    const carrier = on && on !== l && deep < 12 ? placeOf(on, deep + 1) : undefined;
    const at = carrier ? spin(carrier, joint.x, joint.y) : joint;
    const place = { angle: (carrier?.angle ?? 0) + (t.angle ?? 0), from: joint, to: { x: Math.round(at.x) + (t.dx ?? 0), y: Math.round(at.y) + (t.dy ?? 0) } };
    known.set(l, place);
    return place;
  };
  return doc.frames[rest].cels.map((cel, i) => {
    const layer = doc.layers[i];
    if (layer.guide) return new Uint8Array(w * h);
    const p = placeOf(layer);
    const out = new Uint8Array(w * h);
    const c = Math.cos((p.angle * Math.PI) / 180), s = Math.sin((p.angle * Math.PI) / 180);
    const straight = p.angle % 360 === 0;
    let big = large.get(cel);
    if (!straight && !big) { big = doubled(doubled(cel, w, h), w * 2, h * 2); large.set(cel, big); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = x - p.to.x, dy = y - p.to.y;
      if (straight) { const X = p.from.x + dx, Y = p.from.y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) out[y * w + x] = cel[Y * w + X]; continue; }
      const X = Math.floor((p.from.x + 0.5 + c * dx + s * dy) * 4), Y = Math.floor((p.from.y + 0.5 - s * dx + c * dy) * 4);
      if (X >= 0 && Y >= 0 && X < w * 4 && Y < h * 4) out[y * w + x] = big![Y * w * 4 + X];
    }
    return out;
  });
};

/** Adds a clip in which the parts move; the rest frame stays the first. */
export const addPoses = (doc: SpriteDoc, clip: { name: string; loop: LoopMode; ms: number; poses: readonly Pose[] }): SpriteDoc => {
  for (const name of new Set(clip.poses.flatMap((p) => Object.keys(p)))) if (!byName(doc, name)) throw new Error(`There is no part "${name}"; there are: ${partsOf(doc).map((l) => l.name).join(", ")}`);
  const name = clip.name.trim().replace(/\s+/g, "-") || "move";
  const old = doc.clips.find((c) => c.name === name);
  /* made again, it takes the place of the one before */
  const base = old && old.from > 0 ? { ...doc, frames: doc.frames.filter((_, i) => i < old.from || i > old.to), clips: doc.clips.filter((c) => c !== old).map((c) => (c.from > old.to ? { ...c, from: c.from - (old.to - old.from + 1), to: c.to - (old.to - old.from + 1) } : c)) } : doc;
  if (base.frames.length + clip.poses.length > MAX_FRAMES) throw new Error(`A sprite has ${MAX_FRAMES} frames at most`);
  const from = base.frames.length;
  const made: Clip = { name, from, to: from + clip.poses.length - 1, loop: clip.loop };
  return addClip({ ...base, frames: [...base.frames, ...clip.poses.map((pose) => ({ ...blankFrame(doc, clip.ms), cels: posed(doc, pose) }))] }, made);
};

export type MotionId = "breathe" | "hover" | "strike" | "hurt";
export const MOTIONS: { id: MotionId; label: string; loop: LoopMode; ms: number; needsPart?: boolean }[] = [
  { id: "breathe", label: "Breathing", loop: "loop", ms: 140 }, { id: "hover", label: "Hovering", loop: "loop", ms: 110 },
  { id: "strike", label: "Strike with one part", loop: "once", ms: 80, needsPart: true }, { id: "hurt", label: "Hit by something", loop: "once", ms: 70 },
];
/** Ready-made movement for any set of parts. `strength` 1 is usual. */
export const motionPoses = (doc: SpriteDoc, id: MotionId, strength = 1, part?: string): Pose[] => {
  const parts = partsOf(doc);
  const all = (turn: (l: Layer, depth: number, i: number) => Turn | undefined): Pose => Object.fromEntries(parts.flatMap((l, i) => { const t = turn(l, depthOf(doc, l), i); return t ? [[l.name, t]] : []; }));
  const wave = (f: number, of: number, late: number) => Math.sin(2 * Math.PI * (f / of - late));
  if (id === "breathe" || id === "hover") {
    const of = 8, lift = (id === "hover" ? 2.4 : 0.8) * strength;
    /* what hangs on others follows a little later */
    return Array.from({ length: of }, (_, f) => all((_l, d, i) => (d ? { angle: Math.round(wave(f, of, d * 0.12 + i * 0.05) * (id === "hover" ? 5 : 3) * strength) } : { dy: Math.round(wave(f, of, 0) * lift) })));
  }
  if (id === "hurt") return [-1, 0.7, -0.4, 0].map((k) => all((_l, d, i) => (d ? { angle: Math.round(k * (i % 2 ? 9 : -9) * strength) } : { dx: Math.round(k * 3 * strength) })));
  const chosen = byName(doc, part) ?? parts.find((l) => l.on) ?? parts[0];
  /* it swings towards the ground on the side it reaches out to */
  const cel = doc.frames[0].cels[doc.layers.indexOf(chosen)];
  let [sum, n] = [0, 0];
  cel.forEach((v, i) => { if (v) { sum += i % doc.w; n++; } });
  const way = n && sum / n < (chosen.joint?.x ?? doc.pivot.x) ? -1 : 1;
  return [-14, -34, -40, 30, 38, 16, 0].map((a, f) => all((l, d) => {
    if (l === chosen) return { angle: Math.round(a * way * strength) };
    if (carries(doc, chosen, l) || d) return undefined;
    return { dx: Math.round([0, -1, -1, 2, 2, 1, 0][f] * way * strength) };
  }));
};
