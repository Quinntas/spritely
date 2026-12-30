/**
 * Blocks that fit together. From one finished tile a program cuts every edge and corner a map can need, so that any two
 * neighbours meet without a seam: each pixel is decided by its place in the world and the blocks around, never by one
 * tile alone.
 */
import { colorIndex, flatten, MAX_FRAMES, newDoc, type SpriteDoc } from "./doc.ts";
import { labOf, type Ramp } from "./palette.ts";

/** What a neighbour adds to the number of a block. A game adds up those that are there and looks the frame up. */
export const SIDES = { n: 1, ne: 2, e: 4, se: 8, s: 16, sw: 32, w: 64, nw: 128 } as const;
const { n: N, ne: NE, e: E, se: SE, s: S, sw: SW, w: W, nw: NW } = SIDES;
const AROUND: [number, number, number][] = [[N, 0, -1], [NE, 1, -1], [E, 1, 0], [SE, 1, 1], [S, 0, 1], [SW, -1, 1], [W, -1, 0], [NW, -1, -1]];
const CORNERS: [number, number, number][] = [[NE, N, E], [SE, S, E], [SW, S, W], [NW, N, W]];

/** A corner shows only where both sides beside it are there. */
export const cleanMask = (mask: number): number => CORNERS.reduce((m, [corner, a, b]) => (m & a && m & b ? m : m & ~corner), mask & 255);
/** The same, as if no inner corner were ever missing. */
const roundMask = (mask: number): number => CORNERS.reduce((m, [corner, a, b]) => (m & a && m & b ? m | corner : m & ~corner), mask & 255);
const ALL = Array.from({ length: 256 }, (_, m) => m);
/** Every different block there is, or only those that differ by their sides. */
export const MASKS = { corners: [...new Set(ALL.map(cleanMask))], sides: [...new Set(ALL.map(roundMask))].sort((a, b) => a - b) };

const ones = (n: number): number => { let c = 0; for (let v = n; v; v &= v - 1) c++; return c; };
export const isTerrain = (doc: SpriteDoc): boolean => doc.frames.some((f) => f.mask !== undefined);
/** The frame for each of the 256 ways a block can have neighbours; the nearest one where the exact block is missing. */
export const terrainLookup = (doc: SpriteDoc): number[] => {
  const have = new Map<number, number>();
  doc.frames.forEach((f, i) => { if (f.mask !== undefined && !have.has(f.mask)) have.set(f.mask, i); });
  if (!have.size) return ALL.map(() => 0);
  return ALL.map((m) => {
    const exact = have.get(cleanMask(m)) ?? have.get(roundMask(m));
    if (exact !== undefined) return exact;
    /* a wrong side is seen more than a wrong corner */
    const off = (k: number) => ones((k ^ m) & (N | E | S | W)) * 4 + ones((k ^ m) & (NE | SE | SW | NW));
    return have.get([...have.keys()].sort((a, b) => off(a) - off(b))[0])!;
  });
};
/** Other pictures of the block with neighbours all around, to vary large areas. */
export const fullBlocks = (doc: SpriteDoc): number[] => doc.frames.flatMap((f, i) => (f.mask === 255 ? [i] : []));

export const maskAt = (has: (x: number, y: number) => boolean, x: number, y: number): number => AROUND.reduce((m, [bit, dx, dy]) => (has(x + dx, y + dy) ? m | bit : m), 0);

export interface Laid { w: number; h: number; px: Uint8Array }
/** A piece of world out of the blocks: "#" is ground. Beyond the edge the map goes on as it ends. `beside` fills the rest, in colours the blocks have too. */
export const layTerrain = (doc: SpriteDoc, map: readonly string[], beside?: SpriteDoc): Laid => {
  const [rows, columns] = [map.length, Math.max(...map.map((r) => r.length))];
  const has = (x: number, y: number) => map[Math.min(rows - 1, Math.max(0, y))][Math.min(columns - 1, Math.max(0, x))] === "#";
  const lookup = terrainLookup(doc), full = fullBlocks(doc);
  const out = { w: columns * doc.w, h: rows * doc.h, px: new Uint8Array(columns * doc.w * rows * doc.h) };
  const known = new Map<number, Uint8Array>();
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    if (!has(x, y)) {
      if (beside) flatten(beside, 0).forEach((v, i) => { const at = v ? doc.colors.indexOf(beside.colors[v - 1]) + 1 : 0; if (at) out.px[(y * doc.h + Math.floor(i / doc.w)) * out.w + x * doc.w + (i % doc.w)] = at; });
      continue;
    }
    let frame = lookup[maskAt(has, x, y)];
    if (full.length > 1 && doc.frames[frame].mask === 255) frame = full[(x * 7 + y * 13) % full.length];
    let px = known.get(frame);
    if (!px) { px = flatten(doc, frame); known.set(frame, px); }
    for (let j = 0; j < doc.h; j++) out.px.set(px.subarray(j * doc.w, (j + 1) * doc.w), (y * doc.h + j) * out.w + x * doc.w);
  }
  return out;
};
/** Shows every kind of edge and corner at least once. */
export const SAMPLE_MAP = ["........#.", ".###...###", ".#.##..##.", "##########", "#####.####", "##..######", "##########"];

export interface TerrainOptions {
  /** The material itself, a tile that repeats. Its further frames become other pictures of the full block. */
  fill: SpriteDoc;
  /** What grows on its edges, such as grass on earth; a tile of the same size. Without it the edges are lit and shaded. */
  edge?: SpriteDoc;
  /** What lies beside it, instead of nothing: earth that passes into stone. */
  under?: SpriteDoc;
  /** Where `edge` grows. */
  grows: "around" | "top";
  /** How many pixels the edge goes in. */
  depth: number;
  /** How uneven the outline is, in pixels; 0 is straight. */
  rough: number;
  /** A dark line around the outside. */
  outline: boolean;
  /** Inner corners too: 47 blocks instead of 16. */
  corners: boolean;
  /** Tones to shade with. */
  ramps?: readonly Ramp[];
}
export const TERRAIN: Omit<TerrainOptions, "fill"> = { grows: "around", depth: 3, rough: 1, outline: true, corners: true };

/** The next lighter or darker tone of a colour: of its ramp, or else of what the tile itself has. */
const toner = (ramps: readonly Ramp[], own: readonly string[]) => (hex: string, step: number): string => {
  const ramp = ramps.find((r) => r.colors.includes(hex));
  if (ramp) return ramp.colors[Math.min(ramp.colors.length - 1, Math.max(0, ramp.colors.indexOf(hex) + step))];
  const [l, a, b] = labOf(hex);
  const wanted = l + step * 0.09;
  let best = hex, least = Math.abs(wanted - l);
  for (const other of own) {
    const [L, A, B] = labOf(other);
    if (step > 0 ? L <= l : L >= l) continue;
    const far = Math.abs(wanted - L) + Math.hypot(A - a, B - b);
    if (far < least) { least = far; best = other; }
  }
  return best;
};

/** A tone for the outline that shows on the darkest one there is: the next of its ramp, one of the palette, or a mix of its own. */
const darker = (hex: string, next: string, ramps: readonly Ramp[]): string => {
  const [l, a, b] = labOf(hex);
  if (labOf(next)[0] < l - 0.03) return next;
  const far = (c: string) => { const [L, A, B] = labOf(c); return Math.abs(l - 0.14 - L) + Math.hypot(A - a, B - b); };
  const found = ramps.flatMap((r) => r.colors).filter((c) => labOf(c)[0] < l - 0.03).sort((x, y) => far(x) - far(y))[0];
  return found ?? (ramps.length ? next : `#${[1, 3, 5].map((i) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * 0.6).toString(16).padStart(2, "0")).join("")}`);
};

export const makeTerrain = (given: TerrainOptions): SpriteDoc => {
  const { fill, edge, under, grows, outline, corners } = given;
  const { w, h } = fill;
  if (w < 4 || h < 4) throw new Error("A block needs at least 4 pixels to have edges");
  if (w > 128 || h > 128) throw new Error("A block is 128 pixels at most");
  for (const other of [edge, under]) if (other && (other.w !== w || other.h !== h)) throw new Error(`All tiles need one size: this one is ${w}x${h}, the other ${other.w}x${other.h}`);
  /* the edge of one block must never reach what only the block after the next would know */
  const half = Math.floor(Math.min(w, h) / 2) - 1;
  const rough = Math.min(Math.max(0, Math.round(given.rough)), Math.max(0, Math.floor(half / 3)));
  const depth = Math.min(Math.max(0, Math.round(given.depth)), half - rough - 1);
  const mod = (v: number, n: number) => ((v % n) + n) % n;
  /** How far the outline comes in here; it repeats with the block, so neighbours agree. */
  const wave = (at: number, length: number, phase: number) =>
    rough && Math.round(rough * (0.5 + 0.32 * Math.sin((2 * Math.PI * at) / length + phase) + 0.24 * Math.sin((4 * Math.PI * at) / length + phase * 2.3) + 0.12 * Math.sin((6 * Math.PI * at) / length + phase * 3.7)));
  const line = (length: number, phase: number) => Array.from({ length }, (_, i) => Math.min(rough, Math.max(0, wave(i, length, phase))));
  const [top, right, bottom, left] = [line(w, 0.6), line(h, 2.1), line(w, 3.9), line(h, 5.2)];
  const radius = Math.min(half, rough + 1);

  const shades = flatten(fill, 0);
  if (shades.includes(0)) throw new Error("The tile has clear pixels; the material of a block fills it to every edge");
  const doc = newDoc(w, h, 1);
  doc.frames = [];
  const tone = toner(given.ramps ?? [], fill.colors);
  const hexOf = (tile: SpriteDoc, px: Uint8Array, i: number) => (px[i] ? tile.colors[px[i] - 1] : "");
  const edgePx = edge && flatten(edge, 0), underPx = under && flatten(under, 0);
  const darkest = [...fill.colors, ...(edge?.colors ?? [])].filter((c) => (edgePx ? hexIn(edge!, edgePx, c) : false) || hexIn(fill, shades, c)).sort((a, b) => labOf(a)[0] - labOf(b)[0])[0];
  const lineColor = darker(darkest, tone(darkest, -1), given.ramps ?? []);

  /** Whether the world is solid at a pixel, for a block with these neighbours; farther ones don't matter here. */
  const world = (mask: number) => {
    const has = (bx: number, by: number) => { if (!bx && !by) return true; const side = AROUND.find(([, dx, dy]) => dx === bx && dy === by); return side ? (mask & side[0]) !== 0 : true; };
    return (X: number, Y: number): boolean => {
      const bx = Math.floor(X / w), by = Math.floor(Y / h);
      if (!has(bx, by)) return false;
      const x = mod(X, w), y = mod(Y, h);
      const [n, e, s, o] = [has(bx, by - 1), has(bx + 1, by), has(bx, by + 1), has(bx - 1, by)];
      const [over, beside, below, before] = [y < top[x], x >= w - right[y], y >= h - bottom[x], x < left[y]];
      if ((!n && over) || (!e && beside) || (!s && below) || (!o && before)) return false;
      const round = (cx: number, cy: number) => cx < radius && cy < radius && (radius - cx - 0.5) ** 2 + (radius - cy - 0.5) ** 2 > radius ** 2;
      if ((!n && !o && round(x, y)) || (!n && !e && round(w - 1 - x, y)) || (!s && !o && round(x, h - 1 - y)) || (!s && !e && round(w - 1 - x, h - 1 - y))) return false;
      /* an inner corner is cut as deep as the two edges that run into it */
      return !((n && e && over && beside && !has(bx + 1, by - 1)) || (s && e && below && beside && !has(bx + 1, by + 1)) || (s && o && below && before && !has(bx - 1, by + 1)) || (n && o && over && before && !has(bx - 1, by - 1)));
    };
  };
  const near = depth + 1;
  const offsets = Array.from({ length: (near * 2 + 1) ** 2 }, (_, i) => [(i % (near * 2 + 1)) - near, Math.floor(i / (near * 2 + 1)) - near] as const)
    .filter(([x, y]) => x || y).map(([x, y]) => [x, y, Math.hypot(x, y)] as const).filter(([, , d]) => d <= near + 0.5).sort((a, b) => a[2] - b[2]);

  const block = (mask: number, picture: Uint8Array): Uint8Array => {
    const solid = world(mask);
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let hex: string;
      if (!solid(x, y)) hex = under && underPx ? hexOf(under, underPx, i) : "";
      else {
        const air = offsets.find(([dx, dy]) => !solid(x + dx, y + dy));
        /* the inside of the edge is uneven too, the same in every block */
        const uneven = rough && (x * 5 + y * 3 + ((x * y) % 3)) % 4 === 0 ? 1 : 0;
        const own = hexOf(fill, picture, i);
        if (!air) hex = own;
        else if (outline && air[2] === 1) hex = lineColor;
        else if (edge && edgePx) {
          const reach = depth - uneven;
          let grown = air[2] <= reach + 0.5;
          if (grows === "top") { grown = false; for (let k = 1; k <= reach && !grown; k++) grown = !solid(x, y - k); }
          hex = grown ? hexOf(edge, edgePx, i) || own : own;
        } else {
          /* light from the upper left */
          const toLight = -(air[0] * 0.6 + air[1]);
          const reach = Math.max(1, Math.ceil(depth / 2)) + (outline ? 1 : 0) - uneven;
          hex = air[2] <= reach + 0.5 ? tone(own, toLight > 0 ? 1 : -1) : own;
        }
      }
      out[i] = hex ? colorIndex(doc, hex) : 0;
    }
    return out;
  };
  const add = (mask: number, px: Uint8Array) => { if (doc.frames.length < MAX_FRAMES) doc.frames.push({ id: `block${doc.frames.length}`, ms: 100, cels: [px], anchors: {}, mask }); };
  for (const mask of corners ? MASKS.corners : MASKS.sides) add(mask, block(mask, shades));
  for (let i = 1; i < fill.frames.length; i++) { const px = flatten(fill, i); if (!px.includes(0)) add(255, block(255, px)); }
  doc.pivot = { x: Math.floor(w / 2), y: h - 1 };
  return doc;
};
const hexIn = (doc: SpriteDoc, px: Uint8Array, hex: string): boolean => px.includes(doc.colors.indexOf(hex) + 1);
