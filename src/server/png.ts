import { crc32, deflateSync } from "node:zlib";
import { colorWords, flatten, type SpriteDoc } from "../shared/doc.ts";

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
export const contactSheet = (doc: SpriteDoc, frames: readonly number[], side = 1536): Uint8Array => {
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
  });
  return encodePng(out);
};
