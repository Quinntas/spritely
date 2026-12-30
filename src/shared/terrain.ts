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

/** Two more, for a neighbour that is only half as high: the lower half of a side is filled, the upper isn't. */
export const LOWER = { e: 256, w: 512 } as const;
const { e: EL, w: WL } = LOWER;

/** What a block can be. A slope is called after the corner that is solid: "se" is ground that rises to the right. */
export type Shape = "full" | "half" | "se" | "sw" | "ne" | "nw";
/** Which sides and corners of itself a block fills, and its sign on a map. Two blocks join where both fill. */
export const SHAPES: Record<Shape, { fills: number; sign: string }> = {
  full: { fills: 1023, sign: "#" }, half: { fills: S | SE | SW | EL | WL, sign: "_" },
  se: { fills: E | EL | S | SE, sign: "/" }, sw: { fills: W | WL | S | SW, sign: "\\" }, ne: { fills: N | NE | E | EL, sign: "7" }, nw: { fills: N | NW | W | WL, sign: "F" },
};
export const isShape = (v: unknown): v is Shape => typeof v === "string" && Object.hasOwn(SHAPES, v);
const BY_SIGN = new Map(Object.entries(SHAPES).map(([shape, { sign }]) => [sign, shape as Shape]));

/** The number of a block of this shape among these neighbours. A side that is filled whole has no need of its lower half. */
export const joinAt = (shape: Shape, at: (dx: number, dy: number) => Shape | undefined): number => {
  const mine = SHAPES[shape].fills;
  const fills = (dx: number, dy: number) => { const s = at(dx, dy); return s ? SHAPES[s].fills : 0; };
  const [n, e, s, w] = [fills(0, -1), fills(1, 0), fills(0, 1), fills(-1, 0)];
  let m = 0;
  if (mine & N && n & S) m |= N;
  if (mine & S && s & N) m |= S;
  if (mine & E && e & W) m |= E; else if (mine & EL && e & WL) m |= EL;
  if (mine & W && w & E) m |= W; else if (mine & WL && w & EL) m |= WL;
  /* a corner is whole when all four blocks that touch it fill it */
  if (mine & NE && n & SE && e & NW && fills(1, -1) & SW) m |= NE;
  if (mine & SE && s & NE && e & SW && fills(1, 1) & NW) m |= SE;
  if (mine & SW && s & NW && w & SE && fills(-1, 1) & NE) m |= SW;
  if (mine & NW && n & SW && w & NE && fills(-1, -1) & SE) m |= NW;
  return m;
};
/** Corners a block with these sides could have. */
const cornersOf = (shape: Shape, m: number): number =>
  SHAPES[shape].fills & ((m & N && m & E ? NE : 0) | (m & S && m & (E | EL) ? SE : 0) | (m & S && m & (W | WL) ? SW : 0) | (m & N && m & W ? NW : 0));
/** Every way a block of this shape can have neighbours, those of plain ground first. */
export const joinsOf = (shape: Shape, corners: boolean): number[] => {
  const found = new Set<number>(shape === "full" ? (corners ? MASKS.corners : MASKS.sides) : []);
  for (let m = 0; m < 1024; m++) {
    if (m & ~SHAPES[shape].fills || (m & E && m & EL) || (m & W && m & WL)) continue;
    const could = cornersOf(shape, m), has = m & (NE | SE | SW | NW);
    if (corners ? !(has & ~could) : has === could) found.add(m);
  }
  return [...found];
};

const ones = (n: number): number => { let c = 0; for (let v = n; v; v &= v - 1) c++; return c; };
export const isTerrain = (doc: SpriteDoc): boolean => doc.frames.some((f) => f.mask !== undefined);
/** Whether there are slopes and half blocks too. */
export const isShaped = (doc: SpriteDoc): boolean => doc.frames.some((f) => f.shape !== undefined);
/** The frame for a block of a shape among its neighbours (see `joinAt`); the nearest one where the exact block is missing. */
export const blockFinder = (doc: SpriteDoc): ((shape: Shape, mask: number) => number) => {
  const have = new Map<Shape, Map<number, number>>();
  doc.frames.forEach((f, i) => {
    if (f.mask === undefined) return;
    const shape = f.shape ?? "full", list = have.get(shape) ?? new Map<number, number>();
    if (!list.has(f.mask)) list.set(f.mask, i);
    have.set(shape, list);
  });
  const known = new Map<string, number>();
  return (wanted, mask) => {
    const key = `${wanted} ${mask}`;
    let frame = known.get(key);
    if (frame === undefined) {
      const list = have.get(wanted) ?? have.get("full") ?? new Map([[0, 0]]);
      const sides = mask & (N | E | S | W | EL | WL);
      /* a wrong side is seen more than a wrong corner */
      const off = (k: number) => ones((k ^ mask) & (N | E | S | W | EL | WL)) * 4 + ones((k ^ mask) & (NE | SE | SW | NW));
      frame = list.get(mask) ?? list.get(sides | cornersOf(wanted, sides)) ?? list.get([...list.keys()].sort((a, b) => off(a) - off(b))[0])!;
      known.set(key, frame);
    }
    return frame;
  };
};
/** The same for plain ground: one frame for each of the 256 ways to have whole neighbours. */
export const terrainLookup = (doc: SpriteDoc): number[] => { const find = blockFinder(doc); return ALL.map((m) => find("full", cleanMask(m))); };
/**
 * What a game needs to place shapes: for each one the sides and corners it fills, and its frame by number. The number adds
 * up every side, lower half and corner that both the block and its neighbour fill.
 */
export const shapeTable = (doc: SpriteDoc): Partial<Record<Shape, { fills: number; frames: Record<string, number> }>> => {
  if (!isShaped(doc)) return {};
  const find = blockFinder(doc);
  /* a game adds without leaving anything out, so a whole side counts with its lower half */
  const said = (m: number) => m | (m & E ? EL : 0) | (m & W ? WL : 0);
  return Object.fromEntries((Object.keys(SHAPES) as Shape[]).map((shape) => [shape, { fills: SHAPES[shape].fills, frames: Object.fromEntries(joinsOf(shape, true).map((m) => [said(m), find(shape, m)])) }]));
};
/** Other pictures of the block with neighbours all around, to vary large areas. */
export const fullBlocks = (doc: SpriteDoc): number[] => doc.frames.flatMap((f, i) => (f.mask === 255 && !f.shape ? [i] : []));

export const maskAt = (has: (x: number, y: number) => boolean, x: number, y: number): number => AROUND.reduce((m, [bit, dx, dy]) => (has(x + dx, y + dy) ? m | bit : m), 0);

export interface Laid { w: number; h: number; px: Uint8Array }
/** A piece of world out of the blocks; the signs are those of SHAPES. Beyond the edge the map goes on as it ends. `beside` fills the rest, in colours the blocks have too. */
export const layTerrain = (doc: SpriteDoc, map: readonly string[], beside?: SpriteDoc): Laid => {
  const [rows, columns] = [map.length, Math.max(...map.map((r) => r.length))];
  const shapeAt = (x: number, y: number) => BY_SIGN.get(map[Math.min(rows - 1, Math.max(0, y))][Math.min(columns - 1, Math.max(0, x))]);
  const find = blockFinder(doc), full = fullBlocks(doc);
  const out = { w: columns * doc.w, h: rows * doc.h, px: new Uint8Array(columns * doc.w * rows * doc.h) };
  const known = new Map<number, Uint8Array>();
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const shape = shapeAt(x, y);
    if (!shape) {
      if (beside) flatten(beside, 0).forEach((v, i) => { const at = v ? doc.colors.indexOf(beside.colors[v - 1]) + 1 : 0; if (at) out.px[(y * doc.h + Math.floor(i / doc.w)) * out.w + x * doc.w + (i % doc.w)] = at; });
      continue;
    }
    let frame = find(shape, joinAt(shape, (dx, dy) => shapeAt(x + dx, y + dy)));
    if (full.length > 1 && full.includes(frame)) frame = full[(x * 7 + y * 13) % full.length];
    let px = known.get(frame);
    if (!px) { px = flatten(doc, frame); known.set(frame, px); }
    for (let j = 0; j < doc.h; j++) out.px.set(px.subarray(j * doc.w, (j + 1) * doc.w), (y * doc.h + j) * out.w + x * doc.w);
  }
  return out;
};
/** Shows every kind of edge and corner at least once. */
export const SAMPLE_MAP = ["........#.", ".###...###", ".#.##..##.", "##########", "#####.####", "##..######", "##########"];
/** The same for ground with slopes and half blocks. */
export const SHAPED_MAP = ["..../\\....", "__./##\\.__", "##########", "##F....7##", "##......##", "##\\_##_/##", "##########"];
export const sampleOf = (doc: SpriteDoc): readonly string[] => (isShaped(doc) ? SHAPED_MAP : SAMPLE_MAP);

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
  /** Slopes and half blocks too, and the blocks beside those. */
  slopes: boolean;
  /** Tones to shade with. */
  ramps?: readonly Ramp[];
}
export const TERRAIN: Omit<TerrainOptions, "fill"> = { grows: "around", depth: 3, rough: 1, outline: true, corners: true, slopes: false };

/** The next lighter or darker tone of a colour: of its ramp, or else of what the tile itself has. */
export const toner = (ramps: readonly Ramp[], own: readonly string[]) => (hex: string, step: number): string => {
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
  const { fill, edge, under, grows, outline, corners, slopes } = given;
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
  /** The row a half block begins with. */
  const middle = Math.floor(h / 2);

  const shades = flatten(fill, 0);
  if (shades.includes(0)) throw new Error("The tile has clear pixels; the material of a block fills it to every edge");
  const doc = newDoc(w, h, 1);
  doc.frames = [];
  const tone = toner(given.ramps ?? [], fill.colors);
  const hexOf = (tile: SpriteDoc, px: Uint8Array, i: number) => (px[i] ? tile.colors[px[i] - 1] : "");
  const edgePx = edge && flatten(edge, 0), underPx = under && flatten(under, 0);
  const darkest = [...fill.colors, ...(edge?.colors ?? [])].filter((c) => (edgePx ? hexIn(edge!, edgePx, c) : false) || hexIn(fill, shades, c)).sort((a, b) => labOf(a)[0] - labOf(b)[0])[0];
  const lineColor = darker(darkest, tone(darkest, -1), given.ramps ?? []);

  const round = (cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < radius && cy < radius && (radius - cx - 0.5) ** 2 + (radius - cy - 0.5) ** 2 > radius ** 2;
  /** Whether the world is solid at a pixel, for a block with these neighbours; farther ones don't matter here. */
  const world = (shape: Shape, mask: number) => {
    const has = (bx: number, by: number) => {
      if (!bx && !by) return true;
      if (!by && Math.abs(bx) === 1) return (mask & (bx > 0 ? E | EL : W | WL)) !== 0;
      const side = AROUND.find(([, dx, dy]) => dx === bx && dy === by);
      return side ? (mask & side[0]) !== 0 : true;
    };
    const shapeOf = (bx: number, by: number): Shape => (!bx && !by ? shape : !by && ((bx === 1 && mask & EL) || (bx === -1 && mask & WL)) ? "half" : "full");
    return (X: number, Y: number): boolean => {
      const bx = Math.floor(X / w), by = Math.floor(Y / h);
      if (!has(bx, by)) return false;
      const x = mod(X, w), y = mod(Y, h), kind = shapeOf(bx, by);
      const [n, s] = [has(bx, by - 1), has(bx, by + 1)];
      /* how much of a side is covered: nothing, the lower half, or all of it */
      const cover = (dx: number) => (!has(bx + dx, by) ? 0 : shapeOf(bx + dx, by) === "half" ? 1 : 2);
      const [e, o] = [cover(1), cover(-1)];
      const [over, beside, below, before] = [y < top[x], x >= w - right[y], y >= h - bottom[x], x < left[y]];
      if (kind !== "full" && kind !== "half") {
        /* counted from the thin end, and up from the side that is flat */
        const [toRight, down] = [kind === "se" || kind === "ne", kind === "se" || kind === "sw"];
        const along = toRight ? x : w - 1 - x, up = down ? h - 1 - y : y;
        const [base, side] = [down ? s : n, toRight ? e : o];
        const thin = toRight ? left[down ? h - 1 : 0] : right[down ? h - 1 : 0];
        /* the thin end lies on the block it stands on, which has a corner cut there */
        if (up >= Math.ceil(((along + 1) * h) / w) - (down ? top[x] : bottom[x]) && !(base && !up && along >= thin)) return false;
        if ((!base && (down ? below : over)) || ((toRight ? beside : before) && (side === 0 || (side === 1 && y < middle + top[x])))) return false;
        const [cx, cy] = [toRight ? w - 1 - x : x, down ? h - 1 - y : y];
        if (!base && (down ? side === 0 : side < 2) && round(cx, cy)) return false;
        return !(base && (down ? side > 0 : side === 2) && (down ? below : over) && (toRight ? beside : before) && !has(bx + (toRight ? 1 : -1), by + (down ? 1 : -1)));
      }
      if (kind === "half") {
        const row = y - middle;
        if (row < top[x] || (!s && below) || (!e && beside) || (!o && before)) return false;
        if ((!e && round(w - 1 - x, row)) || (!o && round(x, row))) return false;
      } else {
        const covered = (side: number) => side === 2 || (side === 1 && y >= middle + top[x]);
        if ((!n && over) || (!s && below) || (beside && !covered(e)) || (before && !covered(o))) return false;
        if (!n && ((o < 2 && round(x, y)) || (e < 2 && round(w - 1 - x, y)))) return false;
        if (n && ((e === 2 && over && beside && !has(bx + 1, by - 1)) || (o === 2 && over && before && !has(bx - 1, by - 1)))) return false;
      }
      if (!s && ((!o && round(x, h - 1 - y)) || (!e && round(w - 1 - x, h - 1 - y)))) return false;
      /* an inner corner is cut as deep as the two edges that run into it */
      return !(s && below && ((e && beside && !has(bx + 1, by + 1)) || (o && before && !has(bx - 1, by + 1))));
    };
  };
  const near = depth + 1;
  const offsets = Array.from({ length: (near * 2 + 1) ** 2 }, (_, i) => [(i % (near * 2 + 1)) - near, Math.floor(i / (near * 2 + 1)) - near] as const)
    .filter(([x, y]) => x || y).map(([x, y]) => [x, y, Math.hypot(x, y)] as const).filter(([, , d]) => d <= near + 0.5).sort((a, b) => a[2] - b[2]);

  const block = (shape: Shape, mask: number, picture: Uint8Array): Uint8Array => {
    const solid = world(shape, mask);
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
  const add = (shape: Shape, mask: number, px: Uint8Array) => { if (doc.frames.length < MAX_FRAMES) doc.frames.push({ id: `block${doc.frames.length}`, ms: 100, cels: [px], anchors: {}, mask, ...(shape === "full" ? {} : { shape }) }); };
  for (const mask of corners ? MASKS.corners : MASKS.sides) add("full", mask, block("full", mask, shades));
  for (let i = 1; i < fill.frames.length; i++) { const px = flatten(fill, i); if (!px.includes(0)) add("full", 255, block("full", 255, px)); }
  if (slopes) for (const shape of Object.keys(SHAPES) as Shape[]) for (const mask of joinsOf(shape, corners)) if (shape !== "full" || mask > 255) add(shape, mask, block(shape, mask, shades));
  doc.pivot = { x: Math.floor(w / 2), y: h - 1 };
  return doc;
};
const hexIn = (doc: SpriteDoc, px: Uint8Array, hex: string): boolean => px.includes(doc.colors.indexOf(hex) + 1);
