/** Pixel fonts: every letter is its own, and a game that reads the exported file writes what the preview shows. */
import { expect, test } from "bun:test";
import { buildExport } from "../src/server/export.ts";
import { decodePng } from "../src/server/png.ts";
import { runChecks } from "../src/shared/checks.ts";
import { cloneDoc, cloneFrame, contentBox, colorIndex, colorWords, fromWire, newDoc, type SpriteDoc, toWire } from "../src/shared/doc.ts";
import { insertFrames, setChar } from "../src/shared/edit.ts";
import { FONT, type FontOptions, lettersOf, makeFont, sampleText, writeText } from "../src/shared/font.ts";
import { ACCENTS, BASIC } from "../src/shared/typeface.ts";
import { DEFAULT_EXPORT } from "../src/shared/types.ts";

const LOOKS: FontOptions[] = [
  { ...FONT, color: "#f4f4f4" },
  { ...FONT, color: "#f4f4f4", outline: "#101018" },
  { ...FONT, size: 2, shade: true, color: "#e0b040", shadow: "#3a1810" },
  { ...FONT, size: 3, bold: true, shade: true, color: "#e0b040", outline: "#101018", shadow: "#3a1810" },
];
const text = (file: Uint8Array) => new TextDecoder().decode(file);

/** Writes with nothing but the file and its picture, as an engine does. */
const written = (fnt: string, png: Uint8Array, lines: string[]) => {
  const values = (line: string) => Object.fromEntries([...line.matchAll(/(\w+)=(-?\d+)/g)].map((m) => [m[1], Number(m[2])]));
  const rows = fnt.split("\n"), common = values(rows.find((l) => l.startsWith("common "))!);
  const chars = new Map(rows.filter((l) => l.startsWith("char ")).map(values).map((c) => [c.id, c]));
  const from = decodePng(png), words = new Uint32Array(from.rgba.buffer, from.rgba.byteOffset, from.w * from.h);
  expect([from.w, from.h]).toEqual([common.scaleW, common.scaleH]);
  const out = new Map<string, number>();
  lines.forEach((line, n) => {
    let pen = 0;
    for (const sign of line) {
      const c = chars.get(sign.codePointAt(0)!)!;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const v = words[(c.y + y) * from.w + c.x + x];
        if (v >>> 24) out.set(`${pen + c.xoffset + x},${n * common.lineHeight + c.yoffset + y}`, v);
      }
      pen += c.xadvance;
    }
  });
  return out;
};
const shown = (doc: SpriteDoc, lines: string[], scale: number) => {
  const laid = writeText(doc, lines.join("\n")), words = colorWords(doc.colors), out = new Map<string, number>();
  for (let y = 0; y < laid.h * scale; y++) for (let x = 0; x < laid.w * scale; x++) { const v = laid.px[Math.floor(y / scale) * laid.w + Math.floor(x / scale)]; if (v) out.set(`${x},${y}`, words[v]); }
  return out;
};
const sorted = (m: Map<string, number>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1));

test("a font has all of ASCII and the accents, no two letters look alike, and numbers are equally wide", () => {
  for (const look of LOOKS) {
    const doc = makeFont(look), letters = lettersOf(doc);
    expect(letters.map((l) => l.char)).toEqual([...BASIC, ...ACCENTS]);
    for (let c = 33; c < 127; c++) expect(letters.some((l) => l.char === String.fromCharCode(c))).toBe(true);
    expect(runChecks(doc, { kind: "interface" })).toEqual([]);
    expect(new Set(letters.filter((l) => l.char >= "0" && l.char <= "9").map((l) => l.advance)).size).toBe(1);
    /* capitals stand on the baseline */
    const line = look.outline ? 1 : 0, fall = look.shadow ? Math.max(1, look.size - 1) : 0;
    const high = letters.find((l) => l.char === "H")!;
    expect(high.y + high.h - line - fall - 1).toBe(doc.pivot.y);
    expect(high.h).toBe(7 * look.size + line * 2 + fall);
  }
  /* large letters are round only where they bend */
  for (const size of [2, 3]) {
    const doc = makeFont({ ...FONT, size, color: "#ffffff" });
    const corner = (char: string) => { const f = doc.frames.findIndex((x) => x.char === char), b = contentBox(doc.frames[f].cels[0], doc.w, doc.h)!; return doc.frames[f].cels[0][b.y0 * doc.w + b.x0]; };
    expect(["D", "E", "O"].map((c) => !!corner(c))).toEqual([true, true, false]);
  }
  expect(makeFont({ ...FONT, accents: false, color: "#ffffff" }).frames.length).toBe(BASIC.length);
});

test("a game that reads the font file writes what the preview shows", () => {
  const lines = ["Jump! 0-9, Ação", "(gravy) & \"j\""];
  const other = newDoc(20, 9); other.frames[0].cels[0].fill(colorIndex(other, "#439136"));
  for (const look of LOOKS) for (const scale of [1, 2]) {
    const doc = makeFont(look), options = { ...DEFAULT_EXPORT, scale };
    const want = sorted(shown(doc, lines, scale));
    expect(want.length).toBeGreaterThan(200);
    const files = buildExport([{ name: "Big letters", folder: "ui", doc }], options);
    const fnt = text(files["ui/big-letters.fnt"]);
    expect(/file="(.+)"/.exec(fnt)![1]).toBe("big-letters.png");
    expect(sorted(written(fnt, files["ui/big-letters.png"], lines))).toEqual(want);
    const { letters, base, line } = JSON.parse(text(files["ui/big-letters.json"])).meta.fonts["big-letters"];
    expect([Object.keys(letters).length, line]).toEqual([doc.frames.length, doc.font!.line * scale]);
    expect(base).toBe((doc.pivot.y + 1) * scale);
    /* packed with others the letters lie elsewhere */
    const packed = buildExport([{ name: "Block", folder: "", doc: other }, { name: "Big letters", folder: "ui", doc }], { ...options, sheet: false, data: false, atlas: true });
    const name = Object.keys(packed).find((f) => f.endsWith(".fnt"))!;
    expect(sorted(written(text(packed[name]), packed[/file="(.+)"/.exec(text(packed[name]))![1]], lines))).toEqual(want);
  }
});

test("a letter of one's own joins the font, and the checks name what a game couldn't write", () => {
  const made = makeFont(LOOKS[0]), start = fromWire(JSON.parse(JSON.stringify(toWire(cloneDoc(made)))));
  expect(start).toEqual(made);
  const at = start.frames.findIndex((f) => f.char === "L");
  const more = insertFrames(start, at, [cloneFrame(start.frames[at])]);
  const codes = (doc: SpriteDoc) => runChecks(doc, { kind: "interface" }).map((f) => f.code);
  expect(codes(more)).toEqual(["twice"]);
  const own = setChar(more, at + 1, " Ł ");
  expect(own.frames[at + 1].char).toBe("Ł");
  expect(codes(own)).toEqual(["alike"]);
  own.frames[at + 1].cels[0][own.w * 6 + 1] = 1;
  own.frames[at + 1].cels[0][own.w * 6 + 2] = 1;
  expect(codes(cloneDoc(own))).toEqual([]);
  expect(lettersOf(own).some((l) => l.char === "Ł")).toBe(true);
  expect(codes(setChar(own, at + 1, ""))).toEqual(["nameless"]);
  /* what the font lacks leaves a gap, and nothing breaks without any letter */
  expect(writeText(own, "a漢a").w).toBe(writeText(own, "a a").w);
  expect(writeText(own, "")).toMatchObject({ w: 1, h: 1 });
  expect(sampleText(makeFont({ ...FONT, accents: false, color: "#ffffff" }))).not.toContain("ç");
});
