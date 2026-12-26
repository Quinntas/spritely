import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { fromWire, newDoc, type SpriteDoc, toWire } from "../src/shared/doc.ts";
import { DEFAULT_PALETTE } from "../src/shared/palette.ts";
import { areaOf, describeRemark, partAt, readRemarks, type Remark } from "../src/shared/remarks.ts";
import { Painter } from "../src/shared/script.ts";
import { markedSheet } from "../src/server/png.ts";
import { alike, cropped, holds, joinTo, lassoed, spread } from "../src/web/ui/selection.ts";

const paint = (doc: SpriteDoc, text: string) => { const p = new Painter(doc, { ramps: DEFAULT_PALETTE, lock: true }); p.feed(text); p.end(); return doc; };
/* a coat in two tones of blue, a red scarf over it, and a second coat apart from it */
const coat = () => paint(newDoc(12, 8, 2), "@key a blue2 b blue4 c red3\n@frame 0\n@rect 1 1 4 6 a\n@rect 2 2 2 2 b\n@rect 1 4 4 1 c\n@rect 8 1 3 3 a\n@frame 1\n@rect 0 0 2 2 c\n@done\n");
const remark = (more: Partial<Remark>): Remark => ({ id: "1", text: "Too dark", at: 0, strokes: [], spans: [], ...more });

describe("remarks", () => {
  test("a part is what touches and is made of the same material", () => {
    const part = partAt(coat(), 0, 1, 1, DEFAULT_PALETTE)!;
    expect(part.name).toBe("blue");
    expect(part.layer).toBeUndefined();
    expect(part.spans).toEqual([[1, 1, 4], [2, 1, 4], [3, 1, 4]]);
    expect(partAt(coat(), 0, 9, 2, DEFAULT_PALETTE)!.spans.length).toBe(3);
    expect(partAt(coat(), 0, 6, 0, DEFAULT_PALETTE)).toBeUndefined();
    expect(partAt(coat(), 0, 40, 0, DEFAULT_PALETTE)).toBeUndefined();
  });
  test("the layer one sees is the one that is meant", () => {
    const doc = coat();
    doc.layers.push({ id: "hat", name: "hat" });
    for (const f of doc.frames) f.cels.push(new Uint8Array(doc.w * doc.h));
    doc.frames[0].cels[1][doc.w + 1] = 3;
    expect(partAt(doc, 0, 1, 1, DEFAULT_PALETTE)).toEqual({ name: "red", layer: "hat", spans: [[1, 1, 1]] });
    doc.layers[1].hidden = true;
    expect(partAt(doc, 0, 1, 1, DEFAULT_PALETTE)!.name).toBe("blue");
  });
  test("a remark in words says where, what is there and for which frames", () => {
    const doc = coat();
    const spans = partAt(doc, 0, 1, 1, DEFAULT_PALETTE)!.spans;
    expect(describeRemark(remark({ spans }), 1, doc, DEFAULT_PALETTE)).toBe("1. marked on frame 0; x 1-4, y 1-3; colours there: blue2 blue4: Too dark Counts for every frame in which that part shows.");
    expect(describeRemark(remark({ strokes: [[[7.5, 0.5], [30, 3.2]]], frames: [0] }), 2, doc, DEFAULT_PALETTE)).toContain("x 7-11, y 0-3; colours there: blue2: Too dark Counts for this frame only.");
    expect(describeRemark(remark({}), 3, doc, DEFAULT_PALETTE)).toContain("about the whole picture");
  });
  test("remarks from outside are cut to size", () => {
    expect(readRemarks("x")).toEqual([]);
    expect(readRemarks([{ text: "  " }, null])).toEqual([]);
    const [r] = readRemarks([{ text: "a", at: "2", frames: [3, 3, -4], strokes: [[[1, "x"], [99999, 2]], 7], spans: [[1, 2]] }]);
    expect(r).toEqual({ id: "", text: "a", at: 2, frames: [0, 3], strokes: [[[1, -64], [1100, 2]], []], spans: [[1, 2, 0]] });
  });
  test("very many rows are no problem", () => {
    const spans = Array.from({ length: 200_000 }, (_, i): [number, number, number] => [i % 500, i % 1000, i % 1000]);
    expect(areaOf({ strokes: [], spans }, { w: 1024, h: 512 })).toEqual({ x0: 0, y0: 0, x1: 999, y1: 499 });
  });
  test("the picture for the model has the mark on it", () => {
    const png = Buffer.from(markedSheet(coat(), [remark({ spans: [[1, 1, 4]] })]));
    let data = Buffer.alloc(0);
    for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString("latin1", at + 4, at + 8) === "IDAT") data = Buffer.concat([data, png.subarray(at + 8, at + 8 + png.readUInt32BE(at))]);
    expect(inflateSync(data).toString("hex")).toContain("ff00ffffff00ff");
  });
});

test("equal cels are written once and read back whole", () => {
  const doc = paint(newDoc(16, 16, 3), "@key a blue2\n@frame 0\n@rect 1 1 9 9 a\n@frame 1\n@copy 0\n@frame 2\n@rect 3 3 2 2 a\n@done\n");
  const wire = toWire(doc);
  expect(wire.frames[1].cels[0]).toBe("=0.0");
  const back = fromWire(JSON.parse(JSON.stringify(wire)));
  expect(back.frames.map((f) => [...f.cels[0]])).toEqual(doc.frames.map((f) => [...f.cels[0]]));
  /* a reference to something later would never end */
  wire.frames[0].cels[0] = "=2.0";
  expect(fromWire(wire).frames[0].cels[0].every((v) => v === 0)).toBe(true);
});

describe("selection", () => {
  const [w, h] = [6, 5];
  const box = (x: number, y: number, bw: number, bh: number) => spread({ x, y, w: bw, h: bh }, w, h);
  test("adding, taking away and what both have", () => {
    const left = cropped(box(0, 0, 3, 3), w, h);
    expect(left).toEqual({ x: 0, y: 0, w: 3, h: 3 });
    const both = joinTo(left, box(2, 2, 3, 3), "add", w, h)!;
    expect([both.w, both.h, holds(both, 4, 4), holds(both, 4, 0)]).toEqual([5, 5, true, false]);
    expect(joinTo(left, box(0, 0, 3, 2), "take", w, h)).toEqual({ x: 0, y: 2, w: 3, h: 1 });
    expect(joinTo(left, box(2, 2, 3, 3), "both", w, h)).toEqual({ x: 2, y: 2, w: 1, h: 1 });
    expect(joinTo(left, box(0, 0, 3, 3), "take", w, h)).toBeUndefined();
  });
  test("lasso and wand", () => {
    expect(cropped(lassoed([[1, 1], [4, 1], [4, 3], [1, 3]], w, h), w, h)).toEqual({ x: 1, y: 1, w: 4, h: 3 });
    const px = Uint8Array.from([1, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, ...Array(18).fill(0)]);
    expect(alike(px, w, h, 0, 0, true).reduce((a, b) => a + b, 0)).toBe(3);
    expect(alike(px, w, h, 0, 0, false).reduce((a, b) => a + b, 0)).toBe(5);
  });
});
