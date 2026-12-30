import { crc32, deflateSync, inflateSync } from "node:zlib";
import { colorWords, flatten, type SpriteDoc } from "../shared/doc.ts";
import { areaOf, type Remark } from "../shared/remarks.ts";

export interface Picture { w: number; h: number; rgba: Uint8Array }

const chunk = (type: string, data: Uint8Array): Buffer => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
};

export const encodePng = ({ w, h, rgba }: Picture): Uint8Array => {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", new Uint8Array(0)),
  ]));
};

/** Values a pixel has in each colour type of PNG: grey, colour, palette, grey with alpha, colour with alpha. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Reads a PNG of any colour type, unless it is interlaced. */
export const decodePng = (file: Uint8Array, most = 1024): Picture => {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.length);
  if (bytes.length < 33 || bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("That is not a PNG");
  const [w, h] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  const [depth, type] = [bytes[24], bytes[25]];
  const channels = CHANNELS[type];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw new Error("That PNG can't be read");
  if (bytes[28] !== 0) throw new Error("That PNG is interlaced; save it without");
  if (w < 1 || h < 1 || w > most || h > most) throw new Error(`That picture is ${w}x${h}; ${most} is the most`);
  const data: Buffer[] = [];
  let colors = bytes.subarray(0, 0), clear = bytes.subarray(0, 0);
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const name = bytes.toString("latin1", at + 4, at + 8), body = bytes.subarray(at + 8, at + 8 + length);
    if (name === "IDAT") data.push(body);
    else if (name === "PLTE") colors = body;
    else if (name === "tRNS") clear = body;
    at += 12 + length;
  }
  const step = Math.max(1, (channels * depth) >> 3);
  const row = Math.ceil((w * channels * depth) / 8);
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (row + 1) * h });
  if (raw.length !== (row + 1) * h) throw new Error("That PNG is cut off");
  const lines = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (row + 1)];
    for (let i = 0; i < row; i++) {
      const left = i >= step ? lines[y * row + i - step] : 0;
      const up = y ? lines[(y - 1) * row + i] : 0;
      const corner = y && i >= step ? lines[(y - 1) * row + i - step] : 0;
      const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
      const guess = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? (a <= b && a <= c ? left : b <= c ? up : corner) : 0;
      lines[y * row + i] = raw[y * (row + 1) + 1 + i] + guess;
    }
  }
  if (type === 6 && depth === 8) return { w, h, rgba: lines };
  const rgba = new Uint8Array(w * h * 4);
  const full = 2 ** depth - 1;
  const value = (x: number, y: number, c: number): number => {
    const n = x * channels + c;
    if (depth === 16) return (lines[y * row + n * 2] << 8) | lines[y * row + n * 2 + 1];
    if (depth === 8) return lines[y * row + n];
    return (lines[y * row + ((n * depth) >> 3)] >> (8 - depth - ((n * depth) & 7))) & full;
  };
  const eight = (v: number) => Math.round((v * 255) / full);
  /* without an alpha channel, one colour may be named as the clear one */
  const hidden = type !== 3 && clear.length >= channels * 2 ? Array.from({ length: channels }, (_, c) => clear.readUInt16BE(c * 2)) : undefined;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = Array.from({ length: channels }, (_, c) => value(x, y, c));
    const at = (y * w + x) * 4;
    if (type === 3) rgba.set([colors[v[0] * 3] ?? 0, colors[v[0] * 3 + 1] ?? 0, colors[v[0] * 3 + 2] ?? 0, clear[v[0]] ?? 255], at);
    else {
      const [r, g, b] = channels < 3 ? [v[0], v[0], v[0]] : v;
      rgba.set([eight(r), eight(g), eight(b), channels % 2 ? (hidden?.every((k, c) => k === v[c]) ? 0 : 255) : eight(v[channels - 1])], at);
    }
  }
  return { w, h, rgba };
};

export const blankPicture = (w: number, h: number, color = 0): Picture => {
  const rgba = new Uint8Array(w * h * 4);
  if (color) new Uint32Array(rgba.buffer).fill(color);
  return { w, h, rgba };
};

/** Paints indexed pixels, enlarged by whole numbers, clear ones left out. */
export const paint = (target: Picture, px: Uint8Array, w: number, h: number, words: Uint32Array, ox: number, oy: number, scale = 1): void => {
  const out = new Uint32Array(target.rgba.buffer, target.rgba.byteOffset, target.w * target.h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = px[y * w + x];
      if (!v) continue;
      for (let j = 0; j < scale; j++) {
        const at = (oy + y * scale + j) * target.w + ox + x * scale;
        out.fill(words[v], at, at + scale);
      }
    }
};

/** One frame alone, on clear ground. */
export const framePicture = (doc: SpriteDoc, frame: number, scale = 1, layer?: number): Uint8Array => {
  const out = blankPicture(doc.w * scale, doc.h * scale);
  paint(out, flatten(doc, frame, layer), doc.w, doc.h, colorWords(doc.colors), 0, 0, scale);
  return encodePng(out);
};

/* 3 × 5 digits, one row of bits per number */
const DIGITS = [
  [7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 1, 1], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7],
];

const number = (target: Picture, n: number, ox: number, oy: number, scale: number): void => {
  const word = new Uint32Array([0, 0xffffffff]);
  [...String(n)].forEach((digit, i) => {
    const px = new Uint8Array(15);
    DIGITS[Number(digit)].forEach((bits, y) => { for (let x = 0; x < 3; x++) px[y * 3 + x] = (bits >> (2 - x)) & 1; });
    paint(target, px, 3, 5, word, ox + i * 4 * scale, oy, scale);
  });
};

/**
 * What a model is shown of a drawing: frames enlarged side by side on a neutral
 * ground with their numbers, and a line every eight pixels to count by.
 */
export const contactSheet = (doc: SpriteDoc, frames: readonly number[], side = 1536, over?: (out: Picture, frame: number, ox: number, oy: number, scale: number) => void): Uint8Array => {
  const gap = 14;
  let best = { columns: 1, scale: 1 };
  for (let columns = 1; columns <= frames.length; columns++) {
    const rows = Math.ceil(frames.length / columns);
    const scale = Math.floor(Math.min((side - gap * (columns + 1)) / (columns * doc.w), (side - (gap + 14) * (rows + 1)) / (rows * doc.h), 24));
    if (scale > best.scale) best = { columns, scale };
  }
  const { columns, scale } = best;
  const rows = Math.ceil(frames.length / columns);
  const cw = doc.w * scale;
  const ch = doc.h * scale;
  const out = blankPicture(columns * (cw + gap) + gap, rows * (ch + gap + 14) + gap, 0xff3b3b3b);
  const flat = new Uint32Array(out.rgba.buffer);
  const words = colorWords(doc.colors);
  frames.forEach((frame, i) => {
    const ox = gap + (i % columns) * (cw + gap);
    const oy = gap + 14 + Math.floor(i / columns) * (ch + gap + 14);
    number(out, frame, ox, oy - 13, 2);
    for (let y = 0; y < ch; y++) flat.fill(0xff767676, (oy + y) * out.w + ox, (oy + y) * out.w + ox + cw);
    for (let g = 8; g < Math.max(doc.w, doc.h); g += 8) {
      if (g < doc.w) for (let y = 0; y < ch; y++) flat[(oy + y) * out.w + ox + g * scale] = 0xff888888;
      if (g < doc.h) flat.fill(0xff888888, (oy + g * scale) * out.w + ox, (oy + g * scale) * out.w + ox + cw);
    }
    paint(out, flatten(doc, frame), doc.w, doc.h, words, ox, oy, scale);
    over?.(out, frame, ox, oy, scale);
  });
  return encodePng(out);
};

const MARK = 0xffff00ff;
/** The frames remarks were made on, with their lines, the outlines of the parts and their numbers. */
export const markedSheet = (doc: SpriteDoc, remarks: readonly Remark[]): Uint8Array => {
  const frames = [...new Set(remarks.map((r) => r.at))].sort((a, b) => a - b);
  return contactSheet(doc, frames, 1536, (out, frame, ox, oy, scale) => {
    const flat = new Uint32Array(out.rgba.buffer);
    const thick = Math.max(2, Math.round(scale / 5));
    const dot = (x: number, y: number, size = thick, color = MARK) => {
      for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
        const X = Math.round(x - size / 2) + i, Y = Math.round(y - size / 2) + j;
        if (X >= 0 && Y >= 0 && X < out.w && Y < out.h) flat[Y * out.w + X] = color;
      }
    };
    const line = (x0: number, y0: number, x1: number, y1: number) => {
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
      for (let i = 0; i <= n; i++) dot(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
    };
    remarks.forEach((r, i) => {
      if (r.at !== frame) return;
      const place = (x: number, y: number) => [ox + x * scale, oy + y * scale] as const;
      for (const stroke of r.strokes) stroke.forEach((p, n) => { const [a, b] = place(...stroke[Math.max(0, n - 1)]); line(a, b, ...place(...p)); });
      /* only the edge of a part, so that what is in it stays visible */
      const inside = new Set(r.spans.flatMap(([y, a, b]) => Array.from({ length: b - a + 1 }, (_, k) => y * doc.w + a + k)));
      for (const p of inside) {
        const x = p % doc.w, y = (p - x) / doc.w;
        if (x === 0 || !inside.has(p - 1)) line(...place(x, y), ...place(x, y + 1));
        if (x === doc.w - 1 || !inside.has(p + 1)) line(...place(x + 1, y), ...place(x + 1, y + 1));
        if (!inside.has(p - doc.w)) line(...place(x, y), ...place(x + 1, y));
        if (!inside.has(p + doc.w)) line(...place(x, y + 1), ...place(x + 1, y + 1));
      }
      const area = areaOf(r, doc) ?? { x0: 0, y0: 0, x1: 0, y1: 0 };
      const [x, y] = place(area.x0, area.y0);
      const size = 4;
      const wide = (String(i + 1).length * 4 + 1) * size;
      const [px, py] = [Math.max(0, x - wide - 2), Math.max(0, y - 4)];
      for (let Y = py; Y < Math.min(out.h, py + 7 * size); Y++) flat.fill(MARK, Y * out.w + px, Y * out.w + Math.min(out.w, px + wide));
      number(out, i + 1, px + size, py + size, size);
    });
  });
};
