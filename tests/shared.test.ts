import { describe, expect, test } from "bun:test";
import { applyFix, runChecks, strayPixels } from "../src/shared/checks.ts";
import { addClips, blankFrame, cloneDoc, cloneFrame, colorIndex, compactColors, flatten, fromWire, newDoc, playOrder, resizeDoc, shiftClips, type SpriteDoc, toWire, uid } from "../src/shared/doc.ts";
import { colorByName, DEFAULT_PALETTE, formatPalette, paletteColors, parsePalette } from "../src/shared/palette.ts";
import { detectScale, dropBackground, quantize, shrink } from "../src/shared/pixelize.ts";
import { encodeFrames, encodeKeys, Painter } from "../src/shared/script.ts";
import { packRects, planSheet, sheetData } from "../src/shared/sheet.ts";
import { tweenFrames } from "../src/shared/tween.ts";

const show = (doc: SpriteDoc, frame = 0) => {
  const px = flatten(doc, frame);
  return Array.from({ length: doc.h }, (_, y) => Array.from(px.subarray(y * doc.w, (y + 1) * doc.w), (v) => (v ? String.fromCharCode(96 + v) : ".")).join(""));
};
const paint = (doc: SpriteDoc, text: string, options = {}) => { const p = new Painter(doc, { ramps: DEFAULT_PALETTE, lock: true, ...options }); p.feed(text); p.end(); return p; };

describe("drawing language", () => {
  test("rows, keys, points and copies", () => {
    const doc = newDoc(4, 3, 2);
    const p = paint(doc, "@key a wood1 b wood5\n@frame 0 ms=90\n@rows 0 0\n00|.aa.\n01|abba\n@px a 0,2 3,2\n@frame 1\n@copy 0\n@move 0 0 4 3 0 1\n@done\n");
    expect(show(doc, 0)).toEqual([".aa.", "abba", "a..a"]);
    expect(show(doc, 1)).toEqual(["....", ".aa.", "abba"]);
    expect(doc.colors).toEqual([colorByName(DEFAULT_PALETTE, "wood1")!, colorByName(DEFAULT_PALETTE, "wood5")!]);
    expect(doc.frames[0].ms).toBe(90);
    expect(p.finished).toBe(true);
    expect(p.warnings).toEqual([]);
  });
  test("any split of the stream gives the same picture", () => {
    const text = "@key a wood1\n@key b red3\n@rows 1 1\nab\n~b\n@line 0 0 3 3 a\n@done";
    const whole = newDoc(5, 5);
    paint(whole, text);
    const pieces = newDoc(5, 5);
    const p = new Painter(pieces, { ramps: DEFAULT_PALETTE });
    for (const c of text) p.feed(c);
    p.end();
    expect(show(pieces)).toEqual(show(whole));
  });
  test("finished frames can't be changed, and rows replace what a copy left behind", () => {
    const doc = newDoc(3, 1, 2);
    paint(doc, "@key a wood1 b wood3\n@frame 0\n@rows 0 0\naaa\n@frame 1\n@copy 0\n");
    const p = paint(doc, "@key a wood1 b wood3\n@frame 0\n@rows 0 0\nbbb\n@frame 1\n@rows 0 0\nb\n", { editable: new Set([1]) });
    expect(show(doc, 0)).toEqual(["aaa"]);
    expect(show(doc, 1)).toEqual(["b.."]);
    expect(p.warnings[0]).toContain("left alone");
  });
  test("strange answers do not break it", () => {
    const doc = newDoc(3, 3);
    const p = paint(doc, "Sure! Here it is\n```\n@key a #ff0000\n@frame 9\n@rows 0 0\naaaaaaa\n@frame 0\n@px q 1,1\n@rect 0 0 zero 1 a\n@px a 99,99 x,y 1,1\n@teleport\n@rows 0 7\naaa\n");
    expect(show(doc)).toEqual(["...", ".a.", "..."]);
    expect(p.warnings.length).toBeGreaterThan(3);
    expect(paletteColors(DEFAULT_PALETTE)).toContain(doc.colors[0]);
  });
  test("a written sprite reads back the same", () => {
    const doc = newDoc(6, 4, 2);
    paint(doc, "@key a wood1 b red5\n@rows 0 0\nabab\nbb\n@anchor hand 2 3 -45\n@frame 1\n@rect 1 1 4 2 b\n");
    const again = newDoc(6, 4, 2);
    paint(again, `${encodeKeys(doc, DEFAULT_PALETTE)}\n${encodeFrames(doc, [0, 1])}`);
    expect([show(again, 0), show(again, 1)]).toEqual([show(doc, 0), show(doc, 1)]);
    expect(again.frames[0].anchors.hand).toEqual({ x: 2, y: 3, angle: -45 });
  });
});

describe("document", () => {
  test("wire round trip and refusal of broken input", () => {
    const doc = newDoc(300 - 60, 3, 2);
    colorIndex(doc, "#112233");
    doc.frames[1].cels[0].fill(1, 5, 700);
    expect(fromWire(JSON.parse(JSON.stringify(toWire(doc))))).toEqual(doc);
    expect(() => fromWire({ ...toWire(doc), w: 9999 })).toThrow();
    expect(() => fromWire({ ...toWire(doc), colors: ["red"] })).toThrow();
  });
  test("clips follow inserted and removed frames", () => {
    const clips = [{ name: "a", from: 0, to: 1, loop: "loop" as const }, { name: "b", from: 2, to: 5, loop: "loop" as const }];
    expect(shiftClips(clips, 1, 2).map((c) => [c.from, c.to])).toEqual([[0, 3], [4, 7]]);
    expect(shiftClips(clips, 0, -3).map((c) => [c.name, c.from, c.to])).toEqual([["b", 0, 2]]);
    expect(shiftClips(clips, 5, -1).map((c) => [c.from, c.to])).toEqual([[0, 1], [2, 4]]);
    expect(playOrder({ from: 0, to: 3, loop: "pingpong" })).toEqual([0, 1, 2, 3, 2, 1]);
  });
  test("unused colours go", () => {
    const doc = newDoc(2, 1);
    colorIndex(doc, "#000001"); colorIndex(doc, "#000002");
    doc.frames[0].cels[0][0] = 2;
    compactColors(doc);
    expect(doc.colors).toEqual(["#000002"]);
    expect(doc.frames[0].cels[0][0]).toBe(1);
  });
});

/** A small person: hair, head, body, legs. */
const person = (frames = 1) => {
  const doc = newDoc(24, 32, frames);
  const text = Array.from({ length: frames }, (_, f) => `@frame ${f}\n@rect 9 4 6 3 a\n@rect 9 7 6 5 b\n@rect 13 9 1 1 c\n@rect 8 12 8 9 d\n@rect 8 12 2 9 e\n@rect 9 21 2 9 f\n@rect 13 21 2 9 g\n`).join("");
  paint(doc, `@key a wood1 b skin4 c ink0 d blue3 e blue1 f wood2 g wood4\n${text}`);
  return doc;
};
const codes = (doc: SpriteDoc, figure = 0) => runChecks(doc, { kind: "character", ramps: DEFAULT_PALETTE, lock: true, figure }).map((f) => f.code);

test("animations drawn at the same time all stay; anything else takes the sprite's place", () => {
  const now = person(2);
  now.clips = [{ name: "idle", from: 0, to: 1, loop: "loop" }];
  /** A take that began from a sprite, with a clip in a colour of its own. */
  const take = (from: SpriteDoc, name: string, count: number, color: string, wider = 0): SpriteDoc => {
    const doc = resizeDoc(from, from.w + wider, from.h, wider, 0), at = doc.frames.length;
    const more = Array.from({ length: count }, () => { const f = { ...cloneFrame(doc.frames[0]), id: uid() }; f.cels[0].fill(colorIndex(doc, color), 0, 3); return f; });
    return { ...doc, frames: [...doc.frames, ...more], clips: [...doc.clips, { name, from: at, to: at + count - 1, loop: "once" }] };
  };
  const [jab, kick] = [take(now, "jab", 3, "#ff0000"), take(now, "kick", 2, "#00ff00", 4)];
  const both = addClips(addClips(now, jab, true)!, kick, true)!;
  expect(both.clips.map((c) => [c.name, c.from, c.to])).toEqual([["idle", 0, 1], ["jab", 2, 4], ["kick", 5, 6]]);
  /* the canvas grew at the left for one of them, and all stand where they stood */
  expect([both.w, both.pivot.x - now.pivot.x]).toEqual([now.w + 4, 4]);
  const at = (frame: number, x: number) => both.colors[both.frames[frame].cels[0][x] - 1];
  expect([at(2, 4), at(5, 0), at(0, 4)]).toEqual(["#ff0000", "#00ff00", undefined as unknown as string]);
  /* drawn again, an animation takes the place of the old one */
  const better = addClips(both, take(now, "jab", 2, "#0000ff"), true)!;
  expect(better.clips.map((c) => [c.name, c.from, c.to])).toEqual([["idle", 0, 1], ["kick", 2, 3], ["jab", 4, 5]]);
  /* one that began from a changed take brings the change with it, and one without new frames is a change */
  const changed = cloneDoc(now);
  changed.frames[0].cels[0].fill(0, 0, now.w * 8);
  expect(addClips(now, take(changed, "jab", 2, "#ff0000"), false)).toBeUndefined();
  expect(addClips(now, take(now, "jab", 2, "#ff0000"), false)?.frames.length).toBe(4);
  expect(addClips(now, changed, true)).toBeUndefined();
});

describe("checks", () => {
  test("a clean figure passes", () => expect(codes(person(), 26)).toEqual([]));
  test("a garment that changes colour for some steps is found; an arm that passes is not", () => {
    const doc = person(6);
    doc.clips = [{ name: "walk", from: 0, to: 5, loop: "loop" }];
    const red = colorIndex(doc, "#b03028"), blue = doc.colors.indexOf(colorByName(DEFAULT_PALETTE, "blue3")!) + 1;
    const dye = (frame: number, count: number) => { const px = doc.frames[frame].cels[0]; for (let i = 0, n = 0; i < px.length && n < count; i++) if (px[i] === blue) { px[i] = red; n++; } };
    dye(1, 6);
    expect(codes(doc)).not.toContain("recolour");
    dye(2, 40); dye(4, 40);
    expect(runChecks(doc, { kind: "character" }).find((f) => f.code === "recolour")).toMatchObject({ frames: [2, 4], text: expect.stringContaining("walk: something has another colour in ") });
  });
  test("wrong height, loose pixels and foreign colours are found and repaired", () => {
    const doc = person();
    expect(codes(doc, 24)).toContain("figure");
    doc.colors.push("#ff00fe");
    doc.frames[0].cels[0][2 * 24 + 2] = doc.colors.length;
    const found = runChecks(doc, { kind: "character", ramps: DEFAULT_PALETTE, lock: true });
    expect(found.map((f) => f.code).sort()).toEqual(["palette", "strays"]);
    for (const f of found) applyFix(doc, f, DEFAULT_PALETTE);
    expect(codes(doc)).toEqual([]);
    expect(strayPixels(flatten(doc, 0), 24, 32)).toEqual([]);
  });
  test("a hand that goes too far, and feet that leave the ground", () => {
    const doc = person(6);
    doc.clips = [{ name: "walk", from: 0, to: 5, loop: "loop" }];
    for (let f = 1; f < 6; f++) paint(doc, `@frame ${f}\n@key g wood4 x blue5\n@rect 11 ${13 + f} 2 2 x\n`);
    expect(codes(doc)).not.toContain("reach");
    paint(doc, "@frame 5\n@key b skin4\n@rect 16 14 6 2 b\n");
    paint(doc, "@frame 3\n@move 0 0 24 32 0 -1\n");
    const found = runChecks(doc, { kind: "character", ramps: DEFAULT_PALETTE, lock: true });
    expect(found.find((f) => f.code === "reach")?.frames).toEqual([5]);
    const floor = found.find((f) => f.code === "baseline")!;
    expect(floor.frames).toEqual([3]);
    applyFix(doc, floor, []);
    expect(codes(doc)).not.toContain("baseline");
  });
  test("mixed pixel sizes", () => {
    const doc = newDoc(32, 32);
    paint(doc, "@key a wood1 b wood4 c red3\n@rect 4 4 8 8 a\n@rect 6 6 4 4 b\n@rect 12 8 6 4 c\n");
    expect(runChecks(doc, { kind: "item" }).map((f) => f.code)).toContain("pixel-size");
  });
  test("a tile that does not repeat", () => {
    const doc = newDoc(16, 16);
    paint(doc, `@key a green1 b green5\n${Array.from({ length: 16 }, (_, x) => `@rect ${x} 0 1 16 ${x < 8 ? "a" : "b"}`).join("\n")}\n`);
    expect(runChecks(doc, { kind: "tile" }).map((f) => f.code)).toContain("seam");
  });
});

test("in-betweens move whole pixels and add no colours", () => {
  const doc = newDoc(24, 12, 2);
  paint(doc, "@key a wood1 b red3\n@frame 0\n@rect 2 3 6 6 a\n@rect 3 4 4 4 b\n@anchor hand 2 3 0\n@frame 1\n@rect 6 3 6 6 a\n@rect 7 4 4 4 b\n@anchor hand 6 3 90\n");
  const [mid] = tweenFrames(doc, 0, 1, 1);
  doc.frames.push(mid);
  const want = newDoc(24, 12);
  paint(want, "@key a wood1 b red3\n@rect 4 3 6 6 a\n@rect 5 4 4 4 b\n");
  expect(show(doc, 2)).toEqual(show(want));
  expect(mid.anchors.hand).toEqual({ x: 4, y: 3, angle: 45 });
});

describe("import", () => {
  const picture = (scale: number, w = 12, h = 10) => {
    const data = new Uint8ClampedArray(w * h * scale * scale * 4);
    for (let y = 0; y < h * scale; y++) for (let x = 0; x < w * scale; x++) {
      const cx = Math.floor(x / scale), cy = Math.floor(y / scale);
      const inside = cx > 1 && cx < 10 && cy > 1 && cy < 8;
      data.set(inside ? [(cx * 53) % 200, (cy * 91) % 200, 40, 255] : [255, 255, 255, 255], (y * w * scale + x) * 4);
    }
    return { w: w * scale, h: h * scale, data };
  };
  test("finds the true pixel size", () => {
    expect(detectScale(picture(7)).scale).toBe(7);
    expect(detectScale(picture(1, 40, 40)).scale).toBe(1);
  });
  test("shrinks, clears the background and limits colours", () => {
    const small = dropBackground(shrink(picture(6), 6));
    expect([small.w, small.h, small.data[3], small.data[(4 * 12 + 4) * 4 + 3]]).toEqual([12, 10, 0, 255]);
    const { px, colors } = quantize(small, { palette: paletteColors(DEFAULT_PALETTE) });
    expect(px[0]).toBe(0);
    expect(colors.every((c) => paletteColors(DEFAULT_PALETTE).includes(c))).toBe(true);
    expect(quantize(small, { limit: 4 }).colors.length).toBeLessThanOrEqual(4);
  });
});

test("palettes from other tools", () => {
  expect(parsePalette(formatPalette(DEFAULT_PALETTE)).map((r) => r.colors)).toEqual(DEFAULT_PALETTE.map((r) => r.colors));
  expect(paletteColors(parsePalette('{"name":"x","colors":["ff0000","00ff00"]}')).sort()).toEqual(["#00ff00", "#ff0000"]);
  expect(paletteColors(parsePalette("GIMP Palette\nName: x\n#\n255 0 0 red\n0 0 255 blue")).sort()).toEqual(["#0000ff", "#ff0000"]);
  expect(paletteColors(parsePalette("1a1c2c\n5d275d"))).toHaveLength(2);
});

test("sheet layouts and packing", () => {
  const doc = newDoc(10, 8, 5);
  doc.frames.push(blankFrame(doc));
  doc.clips = [{ name: "idle", from: 0, to: 1, loop: "loop" }, { name: "walk", from: 2, to: 5, loop: "pingpong" }];
  const plan = planSheet(doc, { layout: "clips", gap: 1 });
  expect([plan.w, plan.h]).toEqual([43, 17]);
  expect(plan.cells[2]).toEqual({ frame: 2, x: 0, y: 9 });
  const data = sheetData([{ name: "a", doc, place: () => ({ x: 0, y: 0, w: 20, h: 16, ox: 0, oy: 0 }) }], "a.png", plan, 2) as any;
  expect(data.meta.frameTags[1]).toEqual({ name: "walk", from: 2, to: 5, direction: "pingpong" });
  expect(data.meta.size).toEqual({ w: 86, h: 34 });
  const items = Array.from({ length: 40 }, (_, i) => ({ w: 3 + (i % 9), h: 2 + ((i * 7) % 13) }));
  const pack = packRects(items, 1);
  items.forEach((a, i) => items.forEach((b, j) => {
    if (i >= j) return;
    const [p, q] = [pack.at[i], pack.at[j]];
    expect(p.x + a.w <= q.x || q.x + b.w <= p.x || p.y + a.h <= q.y || q.y + b.h <= p.y).toBe(true);
  }));
});
