/** Pixel fonts: one frame for each character, set by a program, and what a game needs to write with them. */
import { colorIndex, contentBox, flatten, newDoc, type SpriteDoc } from "./doc.ts";
import type { Ramp } from "./palette.ts";
import { type Laid, toner } from "./terrain.ts";
import { ACCENTS, BASIC, CAPITAL, enlarge, glyphOf, OVER, UNDER } from "./typeface.ts";

export interface FontOptions {
  /** 1, 2 or 3: capitals of 7, 14 or 21 pixels. */
  size: number;
  /** Thicker strokes; the smallest size has no room for them. */
  bold: boolean;
  /** Accented letters and signs besides the 94 of ASCII. */
  accents: boolean;
  color: string;
  /** Lighter at the top and darker at the bottom. */
  shade: boolean;
  outline?: string;
  shadow?: string;
  ramps?: readonly Ramp[];
}
export const FONT: Pick<FontOptions, "size" | "bold" | "accents" | "shade"> = { size: 1, bold: false, accents: true, shade: false };

export const isFont = (doc: SpriteDoc): boolean => !!doc.font;

const mixed = (hex: string, to: number): string => `#${[1, 3, 5].map((i) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * 0.72 + to * 0.28).toString(16).padStart(2, "0")).join("")}`;

export const makeFont = (o: FontOptions): SpriteDoc => {
  const size = Math.min(3, Math.max(1, Math.round(o.size)));
  const thick = o.bold && size > 1 ? size - 1 : 0;
  const line = o.outline ? 1 : 0, fall = o.shadow ? Math.max(1, size - 1) : 0;
  const glyphs = [...BASIC, ...(o.accents ? ACCENTS : [])].map((char) => ({ char, ...enlarge(glyphOf(char)!, size) }));
  const w = Math.max(...glyphs.map((g) => g.w)) + thick + line * 2 + fall, h = (OVER + CAPITAL + UNDER) * size + line * 2 + fall;
  const doc = newDoc(w, h, 1);
  const known = o.ramps?.some((r) => r.colors.includes(o.color));
  const tone = (step: number) => (known ? toner(o.ramps!, [])(o.color, step) : mixed(o.color, step > 0 ? 255 : 0));
  const [plain, light, dark] = [o.color, o.shade ? tone(1) : o.color, o.shade ? tone(-1) : o.color].map((c) => colorIndex(doc, c));
  const [edge, under] = [o.outline ? colorIndex(doc, o.outline) : 0, o.shadow ? colorIndex(doc, o.shadow) : 0];
  doc.frames = glyphs.map((g, n) => {
    const px = new Uint8Array(w * h), body = new Uint8Array(w * h);
    for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) if (g.on[y * g.w + x]) for (let t = 0; t <= thick; t++) {
      const i = (y + line) * w + x + t + line, row = Math.floor(y / size) - OVER;
      body[i] = 1; px[i] = row < 2 ? light : row > 4 ? dark : plain;
    }
    const grow = (from: Uint8Array, value: number, reach: (at: (x: number, y: number) => number, x: number, y: number) => boolean) => {
      const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? from[y * w + x] : 0);
      const add: number[] = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!from[y * w + x] && reach(at, x, y)) add.push(y * w + x);
      for (const i of add) { px[i] = value; body[i] = 1; }
    };
    if (edge) grow(body, edge, (at, x, y) => { for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (at(x + i, y + j)) return true; return false; });
    if (under) grow(body, under, (at, x, y) => at(x - fall, y - fall) !== 0);
    return { id: `char${n}`, ms: 100, cels: [px], anchors: {}, char: g.char };
  });
  doc.pivot = { x: line, y: line + (OVER + CAPITAL) * size - 1 };
  /* outlines of neighbours share one line: what stands around a letter takes no room of its own */
  doc.font = { gap: size - line * 2 - fall, space: 3 * size, line: (OVER + CAPITAL + UNDER + 1) * size };
  return doc;
};

export interface Letter { frame: number; char: string; /** Its pixels within the frame. */ x: number; y: number; w: number; h: number; /** From the pen to its first pixel, and on to the next letter. */ left: number; advance: number }
/** How every character is set. Numbers are all as wide as the widest, so that a counter doesn't tremble. */
export const lettersOf = (doc: SpriteDoc): Letter[] => {
  const seen = new Set<string>();
  const found = doc.frames.flatMap((f, frame) => {
    if (!f.char || seen.has(f.char)) return [];
    seen.add(f.char);
    const b = contentBox(flatten(doc, frame), doc.w, doc.h);
    return b ? [{ frame, char: f.char, x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 }] : [];
  });
  const digit = (c: string) => c >= "0" && c <= "9";
  const widest = Math.max(0, ...found.filter((l) => digit(l.char)).map((l) => l.w));
  return found.map((l) => { const wide = digit(l.char) ? widest : l.w; return { ...l, left: Math.floor((wide - l.w) / 2), advance: Math.max(1, wide + doc.font!.gap) }; });
};

/** A text as the game would write it. What the font doesn't have leaves a space. */
export const writeText = (doc: SpriteDoc, text: string): Laid => {
  const font = doc.font!, letters = new Map(lettersOf(doc).map((l) => [l.char, l]));
  const lines = text.split("\n");
  const widths = lines.map((l) => [...l].reduce((n, c) => n + (letters.get(c)?.advance ?? font.space), 0));
  const w = Math.max(1, ...widths) + doc.w, h = (lines.length - 1) * Math.max(1, font.line) + doc.h;
  const px = new Uint8Array(w * h);
  lines.forEach((text, n) => {
    let pen = 0;
    for (const c of text) {
      const l = letters.get(c);
      if (l) {
        const picture = flatten(doc, l.frame), top = n * Math.max(1, font.line);
        for (let y = l.y; y < l.y + l.h; y++) for (let x = 0; x < l.w; x++) { const v = picture[y * doc.w + l.x + x]; if (v) px[(top + y) * w + pen + l.left + x] = v; }
      }
      pen += l?.advance ?? font.space;
    }
  });
  const box = contentBox(px, w, h);
  if (!box) return { w: 1, h: 1, px: new Uint8Array(1) };
  /* only the right side is cut: the height says how lines stand */
  const out = new Uint8Array(box.x1 * h);
  for (let y = 0; y < h; y++) out.set(px.subarray(y * w, y * w + box.x1), y * box.x1);
  return { w: box.x1, h, px: out };
};
export const sampleText = (doc: SpriteDoc): string => `The quick brown fox jumps\nover 13 lazy dogs! 0-9: 247${doc.frames.some((f) => f.char === "ç") ? "\nAção, Übermut, ¿señor?" : ""}`;

/** The same for programs that read fonts, in the text form of AngelCode's BMFont. `place` says where a frame lies on the picture. */
export const fontFile = (doc: SpriteDoc, face: string, image: string, size: { w: number; h: number }, scale: number, place: (frame: number) => { x: number; y: number; ox: number; oy: number }): string => {
  const letters = lettersOf(doc), font = doc.font!;
  const high = letters.find((l) => l.char === "H")?.h ?? doc.pivot.y + 1;
  return [
    `info face="${face.replaceAll('"', "")}" size=${high * scale} bold=0 italic=0 charset="" unicode=1 stretchH=100 smooth=0 aa=1 padding=0,0,0,0 spacing=0,0 outline=0`,
    `common lineHeight=${font.line * scale} base=${(doc.pivot.y + 1) * scale} scaleW=${size.w * scale} scaleH=${size.h * scale} pages=1 packed=0 alphaChnl=0 redChnl=0 greenChnl=0 blueChnl=0`,
    `page id=0 file="${image}"`,
    `chars count=${letters.length + 1}`,
    `char id=32 x=0 y=0 width=0 height=0 xoffset=0 yoffset=0 xadvance=${font.space * scale} page=0 chnl=15`,
    ...letters.map((l) => {
      const p = place(l.frame);
      return `char id=${l.char.codePointAt(0)} x=${p.x + l.x * scale - p.ox} y=${p.y + l.y * scale - p.oy} width=${l.w * scale} height=${l.h * scale} xoffset=${l.left * scale} yoffset=${l.y * scale} xadvance=${l.advance * scale} page=0 chnl=15`;
    }),
    "",
  ].join("\n");
};
