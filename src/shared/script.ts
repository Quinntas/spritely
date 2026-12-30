/**
 * The drawing language models write. It is plain text, one command per line, so
 * every provider can speak it and each line shows on the canvas as it arrives.
 * Server and browser run the same `Painter` over the same text.
 */
import {
  type Anchor, blankFrame, cloneFrame, colorIndex, type LoopMode, MAX_FRAMES, type SpriteDoc, uid,
} from "./doc.ts";
import { colorByName, nameOfColor, nearestColor, normalizeHex, paletteColors, type Ramp } from "./palette.ts";

/** Signs a picture row may use, in the order they are handed out. */
export const SIGNS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&*+=?<>^/:;";
export const CLEAR = ".";
export const KEEP = "~";

export interface PainterOptions {
  ramps?: readonly Ramp[];
  /** Every colour is moved to the nearest one of the palette. */
  lock?: boolean;
  /** Frames the script may change; others are left alone. */
  editable?: ReadonlySet<number>;
  /** The script may add frames after the last one. */
  grow?: boolean;
  /** Only this layer is drawn on, whatever the script says. */
  layer?: number;
}

export class Painter {
  readonly doc: SpriteDoc;
  readonly warnings: string[] = [];
  readonly notes: string[] = [];
  readonly touched = new Set<number>();
  frame = 0;
  layer: number;
  finished = false;
  private keys = new Map<string, number>();
  private pending = "";
  private rows: { x: number; y: number; next: number } | undefined;
  private refused = false;
  private readonly all: string[];

  constructor(doc: SpriteDoc, private readonly options: PainterOptions = {}) {
    this.doc = doc;
    this.layer = options.layer ?? Math.max(0, doc.layers.findLastIndex((l) => !l.guide));
    this.all = paletteColors(options.ramps ?? []);
    if (options.editable?.size) this.frame = Math.min(...options.editable);
  }

  /** Takes the next piece of the stream. Returns the frames that changed. */
  feed(text: string): Set<number> {
    const before = new Set(this.touched);
    this.touched.clear();
    this.pending += text;
    let end = this.pending.indexOf("\n");
    while (end >= 0) {
      this.line(this.pending.slice(0, end).replace(/\r$/, ""));
      this.pending = this.pending.slice(end + 1);
      end = this.pending.indexOf("\n");
    }
    const changed = new Set(this.touched);
    for (const f of before) this.touched.add(f);
    return changed;
  }

  end(): void {
    if (this.pending) this.line(this.pending);
    this.pending = "";
    this.rows = undefined;
  }

  private warn(message: string): void {
    if (this.warnings.length < 60 && !this.warnings.includes(message)) this.warnings.push(message);
  }

  private line(raw: string): void {
    const text = raw.trim();
    if (text.startsWith("```")) return;
    if (text.startsWith("@")) {
      this.rows = undefined;
      const [name, ...args] = text.slice(1).split(/\s+/);
      this.command(name.toLowerCase(), args, text);
      return;
    }
    if (this.rows && text) this.row(text);
  }

  private row(text: string): void {
    const at = this.rows!;
    const numbered = /^(\d+)\|(.*)$/.exec(text);
    const cells = (numbered ? numbered[2] : text).replace(/\|$/, "").trimEnd();
    const y = numbered ? Number(numbered[1]) : at.next;
    at.next = y + 1;
    if (this.refused) return;
    const { w, h } = this.doc;
    if (y >= h) return this.warn(`frame ${this.frame}: row ${y} is below the canvas (${h} rows, 0 to ${h - 1})`);
    const used = cells.replace(/[.~]+$/, "").length;
    if (at.x + used > w)
      this.warn(`frame ${this.frame}: row ${y} is ${at.x + used} wide, the canvas is ${w}; the rest was cut off`);
    const cel = this.cel();
    for (let i = 0; i < cells.length && at.x + i < w; i++) {
      const sign = cells[i];
      if (sign === KEEP) continue;
      const value = sign === CLEAR || sign === " " ? 0 : this.keys.get(sign);
      if (value === undefined) {
        this.warn(`the sign "${sign}" has no colour; define it with @key`);
        continue;
      }
      cel[y * w + at.x + i] = value;
    }
    /* a row written from the left edge is the whole row, so nothing of a copied frame shines through */
    if (at.x === 0 && !cells.endsWith(KEEP)) cel.fill(0, y * w + Math.min(w, cells.length), (y + 1) * w);
    this.touched.add(this.frame);
  }

  private cel(): Uint8Array {
    return this.doc.frames[this.frame].cels[this.layer];
  }

  private color(text: string | undefined): number | undefined {
    if (text === undefined) return undefined;
    if (text === CLEAR) return 0;
    if (text.length === 1) {
      const value = this.keys.get(text);
      if (value === undefined) this.warn(`the sign "${text}" has no colour; define it with @key`);
      return value;
    }
    const hex = this.resolve(text);
    return hex ? colorIndex(this.doc, hex) : undefined;
  }

  private resolve(text: string): string | undefined {
    const named = colorByName(this.options.ramps ?? [], text);
    if (named) return named;
    const hex = normalizeHex(text);
    if (!hex) {
      this.warn(`"${text}" is not a colour of the palette`);
      return undefined;
    }
    return this.options.lock && this.all.length && !this.doc.colors.includes(hex) ? nearestColor(hex, this.all) : hex;
  }

  private set(x: number, y: number, value: number): void {
    if (x >= 0 && y >= 0 && x < this.doc.w && y < this.doc.h) this.cel()[y * this.doc.w + x] = value;
  }

  private command(name: string, args: string[], text: string): void {
    const n = args.map(Number);
    const numbers = (count: number) => n.length >= count && n.slice(0, count).every(Number.isFinite);
    const ints = n.map((v) => Math.round(v));
    const { doc } = this;
    switch (name) {
      case "key": {
        // `@key a oak3 b oak4` as well as one per line; `=` is forgiven.
        const parts = text.slice(4).trim().split(/[\s=]+/);
        for (let i = 0; i + 1 < parts.length; i += 2) {
          const hex = this.resolve(parts[i + 1]);
          if (parts[i].length !== 1 || parts[i] === CLEAR || parts[i] === KEEP) this.warn(`"${parts[i]}" can't be a sign`);
          else if (hex) this.keys.set(parts[i], colorIndex(doc, hex));
        }
        return;
      }
      case "frame": {
        if (!numbers(1)) return this.warn(`"${text}" needs a frame number`);
        const index = ints[0];
        if (index >= doc.frames.length) {
          if (!this.options.grow || index > doc.frames.length || index >= MAX_FRAMES) {
            this.refused = true;
            return this.warn(`frame ${index} does not exist; the last one is ${doc.frames.length - 1}`);
          }
          doc.frames.push(blankFrame(doc, doc.frames.at(-1)?.ms));
        }
        this.frame = Math.max(0, index);
        this.refused = !this.allowed(this.frame);
        if (this.refused) this.warn(`frame ${index} is finished and was left alone`);
        const ms = /(?:ms\s*=?\s*)?(\d+)/.exec(args.slice(1).join(" "))?.[1];
        if (ms && !this.refused) doc.frames[this.frame].ms = Math.min(5000, Math.max(20, Number(ms)));
        return;
      }
      case "layer": {
        const wanted = args.join(" ").toLowerCase();
        if (this.options.layer !== undefined) return;
        const found = doc.layers.findIndex((l) => l.name.toLowerCase() === wanted);
        if (doc.layers[found]?.guide) this.warn(`the layer "${wanted}" only shows what is drawn on and stays as it is`);
        else if (found >= 0) this.layer = found;
        else if (wanted && doc.layers.length < 12) {
          doc.layers.push({ id: uid(), name: wanted });
          for (const f of doc.frames) f.cels.push(new Uint8Array(doc.w * doc.h));
          this.layer = doc.layers.length - 1;
        }
        return;
      }
      case "clip": {
        if (args.length < 3 || !Number.isInteger(n[1]) || !Number.isInteger(n[2])) return;
        const from = Math.max(0, n[1]);
        const to = Math.min(doc.frames.length - 1, n[2]);
        const loop: LoopMode = args[3] === "once" || args[3] === "pingpong" ? args[3] : "loop";
        if (to < from) return;
        const clip = { name: args[0], from, to, loop };
        const known = doc.clips.findIndex((c) => c.name === clip.name);
        if (known >= 0) doc.clips[known] = clip;
        else doc.clips.push(clip);
        return;
      }
      case "note":
        this.notes.push(args.join(" "));
        return;
      case "done":
        this.finished = true;
        return;
    }
    if (this.refused) return;
    this.touched.add(this.frame);
    switch (name) {
      case "rows":
        this.rows = numbers(2) ? { x: Math.max(0, ints[0]), y: ints[1], next: Math.max(0, ints[1]) } : { x: 0, y: 0, next: 0 };
        return;
      case "clear": {
        const [x, y, w, h] = numbers(4) ? ints : [0, 0, doc.w, doc.h];
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.set(i, j, 0);
        return;
      }
      case "copy": {
        const source = doc.frames[ints[0]];
        if (!source) return this.warn(`"${text}": there is no such frame to copy`);
        const target = doc.frames[this.frame];
        /* the body under an outfit is another one in every frame */
        const cels = source.cels.map((c, i) => (doc.layers[i].guide || (this.options.layer !== undefined && i !== this.options.layer) ? target.cels[i] : c.slice()));
        doc.frames[this.frame] = { ...cloneFrame(source, target.id), cels, ms: target.ms, ...(doc.layers.some((l) => l.guide) ? { anchors: target.anchors } : {}) };
        return;
      }
      case "move": {
        if (!numbers(6)) return this.warn(`"${text}" needs x y w h dx dy`);
        const [x, y, w, h, dx, dy] = ints;
        const cel = this.cel();
        const lifted: [number, number, number][] = [];
        for (let j = Math.max(0, y); j < Math.min(doc.h, y + h); j++)
          for (let i = Math.max(0, x); i < Math.min(doc.w, x + w); i++) {
            const v = cel[j * doc.w + i];
            if (v) lifted.push([i + dx, j + dy, v]);
            cel[j * doc.w + i] = 0;
          }
        for (const [i, j, v] of lifted) this.set(i, j, v);
        return;
      }
      case "flip": {
        const cel = this.cel();
        const copy = cel.slice();
        const vertical = args[0] === "v";
        for (let y = 0; y < doc.h; y++)
          for (let x = 0; x < doc.w; x++)
            cel[y * doc.w + x] = vertical ? copy[(doc.h - 1 - y) * doc.w + x] : copy[y * doc.w + doc.w - 1 - x];
        return;
      }
      case "px": {
        const value = this.color(args[0]);
        if (value === undefined) return;
        for (const point of args.slice(1)) {
          const [x, y] = point.split(",").map(Number);
          if (Number.isInteger(x) && Number.isInteger(y)) this.set(x, y, value);
        }
        return;
      }
      case "rect":
      case "ellipse": {
        const value = this.color(args[4]);
        if (!numbers(4) || value === undefined) return this.warn(`"${text}" needs x y w h and a colour`);
        const [x, y, w, h] = ints;
        for (let j = Math.max(0, y); j < Math.min(doc.h, y + h); j++)
          for (let i = Math.max(0, x); i < Math.min(doc.w, x + w); i++) {
            if (name === "ellipse" && ((i + 0.5 - x - w / 2) / (w / 2)) ** 2 + ((j + 0.5 - y - h / 2) / (h / 2)) ** 2 > 1) continue;
            this.set(i, j, value);
          }
        return;
      }
      case "line": {
        const value = this.color(args[4]);
        if (!numbers(4) || value === undefined) return this.warn(`"${text}" needs x0 y0 x1 y1 and a colour`);
        for (const [x, y] of linePoints(ints[0], ints[1], ints[2], ints[3])) this.set(x, y, value);
        return;
      }
      case "swap": {
        const from = this.color(args[0]);
        const to = this.color(args[1]);
        if (from === undefined || to === undefined) return;
        const cel = this.cel();
        for (let i = 0; i < cel.length; i++) if (cel[i] === from) cel[i] = to;
        return;
      }
      case "anchor": {
        if (args.length < 3 || !Number.isFinite(n[1]) || !Number.isFinite(n[2])) return;
        const anchor: Anchor = { x: ints[1], y: ints[2] };
        if (Number.isFinite(n[3])) anchor.angle = ints[3];
        doc.frames[this.frame].anchors[args[0].toLowerCase()] = anchor;
        return;
      }
      default:
        this.touched.delete(this.frame);
        this.warn(`"@${name}" is not a command`);
    }
  }

  private allowed(index: number): boolean {
    return !this.options.editable || this.options.editable.has(index) || (!!this.options.grow && index === this.doc.frames.length - 1);
  }
}

export const linePoints = (x0: number, y0: number, x1: number, y1: number): [number, number][] => {
  const points: [number, number][] = [];
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (let guard = 0; guard < 4096; guard++) {
    points.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * error;
    if (e2 >= dy) { error += dy; x0 += sx; }
    if (e2 <= dx) { error += dx; y0 += sy; }
  }
  return points;
};

/** Gives every colour of a sprite a sign, so a model can read and change it. */
export const signsFor = (doc: SpriteDoc): Record<string, string> =>
  Object.fromEntries(doc.colors.slice(0, SIGNS.length).map((hex, i) => [SIGNS[i], hex]));

export const encodeKeys = (doc: SpriteDoc, ramps: readonly Ramp[]): string =>
  Object.entries(signsFor(doc)).map(([sign, hex]) => `@key ${sign} ${nameOfColor(ramps, hex) ?? hex}`).join("\n");

/** Writes frames in the drawing language. */
export const encodeFrames = (doc: SpriteDoc, frames: readonly number[], only?: number): string => {
  /* more colours than signs: the rest is read as the nearest one that has a sign */
  const signed = doc.colors.slice(0, SIGNS.length);
  const sign = doc.colors.map((hex, i) => SIGNS[i] ?? SIGNS[signed.indexOf(nearestColor(hex, signed))]);
  return frames.flatMap((index) => {
    const frame = doc.frames[index];
    if (!frame) return [];
    const out = [`@frame ${index} ms=${frame.ms}`];
    frame.cels.forEach((cel, layer) => {
      if (only !== undefined && layer !== only) return;
      if (doc.layers.length > 1) {
        if (cel.every((v) => v === 0)) return;
        out.push(`@layer ${doc.layers[layer].name}`);
      }
      out.push("@rows 0 0");
      for (let y = 0; y < doc.h; y++) {
        let row = "";
        for (let x = 0; x < doc.w; x++) {
          const v = cel[y * doc.w + x];
          row += v === 0 ? CLEAR : sign[v - 1];
        }
        out.push(`${String(y).padStart(2, "0")}|${row}`);
      }
    });
    for (const [name, a] of Object.entries(frame.anchors))
      out.push(`@anchor ${name} ${a.x} ${a.y}${a.angle === undefined ? "" : ` ${a.angle}`}`);
    return out;
  }).join("\n");
};
