/** What a program makes out of finished drawings: blocks, outfits, parts, layers and panels. */
import { expect, test } from "bun:test";
import { buildExport } from "../src/server/export.ts";
import { decodePng } from "../src/server/png.ts";
import { runChecks } from "../src/shared/checks.ts";
import { artOf, blankFrame, cloneDoc, colorIndex, flatten, fromWire, isBlank, newDoc, type SpriteDoc, toWire } from "../src/shared/doc.ts";
import { nudge } from "../src/shared/edit.ts";
import { carryOutfit, outfitFor, refit } from "../src/shared/outfit.ts";
import { addPoses, guessJoint, motionPoses, MOTIONS, posed, withJoints } from "../src/shared/parts.ts";
import { Painter } from "../src/shared/script.ts";
import { scrolled, stretched } from "../src/shared/staging.ts";
import { layerLines, LAYERS, parseLayers } from "../src/shared/templates.ts";
import { cleanMask, layTerrain, makeTerrain, maskAt, MASKS, SAMPLE_MAP, sampleOf, type Shape, SHAPES, SIDES, TERRAIN, terrainLookup } from "../src/shared/terrain.ts";
import { DEFAULT_EXPORT } from "../src/shared/types.ts";

let seed = 1;
const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const tile = (colors: string[], w = 16, h = 16): SpriteDoc => {
  const doc = newDoc(w, h);
  const at = colors.map((c) => colorIndex(doc, c));
  doc.frames[0].cels[0] = Uint8Array.from({ length: w * h }, () => at[Math.floor(random() * at.length)]);
  return doc;
};
const box = (doc: SpriteDoc, frame: number, layer: number, x: number, y: number, w: number, h: number, hex: string) => {
  const v = colorIndex(doc, hex);
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) doc.frames[frame].cels[layer][j * doc.w + i] = v;
};
const EARTH = ["#5a3a22", "#7a5230", "#946a40"], GRASS = ["#2f6b2a", "#439136", "#66b84a"], STONE = ["#4a4e58", "#646a76", "#808894"];
const hexAt = (doc: SpriteDoc, px: Uint8Array, i: number) => (px[i] ? doc.colors[px[i] - 1] : "");

test("there are 47 blocks with corners and 16 without, and every neighbourhood has one", () => {
  expect([MASKS.corners.length, MASKS.sides.length]).toEqual([47, 16]);
  const all = makeTerrain({ ...TERRAIN, fill: tile(EARTH) });
  expect(new Set(all.frames.map((f) => f.mask)).size).toBe(47);
  const lookup = terrainLookup(all);
  expect(lookup.length).toBe(256);
  lookup.forEach((frame, mask) => expect(all.frames[frame].mask).toBe(cleanMask(mask)));
  /* without inner corners every neighbourhood still has the right sides */
  const few = makeTerrain({ ...TERRAIN, fill: tile(EARTH), corners: false });
  expect(few.frames.length).toBe(16);
  const sides = SIDES.n | SIDES.e | SIDES.s | SIDES.w;
  terrainLookup(few).forEach((frame, mask) => expect(few.frames[frame].mask! & sides).toBe(mask & sides));
});

test("blocks on any map meet without a seam: their outline and edge are those of the world", () => {
  for (const [w, h, rough, depth, grows] of [[16, 16, 1, 3, "around"], [16, 16, 3, 5, "top"], [8, 8, 1, 2, "around"], [24, 16, 2, 4, "around"], [32, 32, 5, 9, "around"]] as const) {
    const fill = tile(["#7a5230"], w, h), edge = tile(["#439136"], w, h);
    const doc = makeTerrain({ ...TERRAIN, fill, edge, rough, depth, grows, outline: true });
    const [cols, rows] = [9, 8];
    const map = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => (x < 1 || y < 1 || x > cols - 2 || y > rows - 2 || random() < 0.35 ? "." : "#")).join(""));
    const laid = layTerrain(doc, map);
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= laid.w || y >= laid.h ? "" : hexAt(doc, laid.px, y * laid.w + x));
    const line = [...new Set(laid.px)].map((v) => doc.colors[v - 1]).find((c) => c && c !== "#7a5230" && c !== "#439136") !;
    let checked = 0;
    for (let y = 0; y < laid.h; y++) for (let x = 0; x < laid.w; x++) {
      const here = at(x, y);
      if (!here) continue;
      /* the line runs exactly where the ground touches nothing, also across the borders of blocks */
      const open = !at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1);
      if (open !== (here === line)) throw new Error(`${w}x${h} rough ${rough}: pixel ${x},${y} is ${here}, open ${open}`);
      checked++;
      /* earth begins only behind the grass */
      if (grows === "around" && here === "#7a5230") for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (depth > 2) expect(at(x + i, y + j)).not.toBe("");
    }
    expect(checked).toBeGreaterThan(200);
  }
});

test("a second material fills what is beside, and other pictures of the tile vary the inside", () => {
  const fill = tile(EARTH), under = tile(STONE);
  fill.frames.push({ ...blankFrame(fill), cels: [tile(EARTH).frames[0].cels[0]] });
  const doc = makeTerrain({ ...TERRAIN, fill, under, rough: 2 });
  expect(doc.frames.length).toBe(48);
  expect(doc.frames.every((f) => !f.cels[0].includes(0))).toBe(true);
  expect(doc.frames.filter((f) => f.mask === 255).length).toBe(2);
  const alone = doc.frames[terrainLookup(doc)[0]].cels[0];
  const stone = flatten(under, 0);
  /* the corner of a lone block is stone, with stone's own pixels */
  expect(hexAt(doc, alone, 0)).toBe(hexAt(under, stone, 0));
  expect(() => makeTerrain({ ...TERRAIN, fill, under: tile(STONE, 8, 8) })).toThrow("one size");
  expect(() => makeTerrain({ ...TERRAIN, fill: newDoc(16, 16) })).toThrow("clear pixels");
});

test("which block is for which neighbours survives saving, copying and the export", async () => {
  const doc = fromWire(JSON.parse(JSON.stringify(toWire(makeTerrain({ ...TERRAIN, fill: tile(EARTH), edge: tile(GRASS) })))));
  expect(cloneDoc(doc).frames.map((f) => f.mask)).toEqual(doc.frames.map((f) => f.mask));
  const files = buildExport([{ name: "Earth", folder: "", doc }], { ...DEFAULT_EXPORT, scale: 2 });
  const data = JSON.parse(new TextDecoder().decode(files["earth.json"]));
  const { frames, tile: size, sides } = data.meta.terrains.earth;
  expect([size, frames.length, sides.n + sides.e + sides.s + sides.w]).toEqual([{ w: 32, h: 32 }, 256, 85]);
  /* a game that follows the data draws the same map */
  const sheet = decodePng(files["earth.png"]);
  const has = (x: number, y: number) => SAMPLE_MAP[Math.min(6, Math.max(0, y))][Math.min(9, Math.max(0, x))] === "#";
  const laid = layTerrain(doc, SAMPLE_MAP);
  for (let y = 0; y < 7; y++) for (let x = 0; x < 10; x++) {
    if (!has(x, y)) continue;
    const { frame } = data.frames[`earth ${frames[maskAt(has, x, y)]}`];
    for (const [px, py] of [[0, 0], [15, 0], [0, 15], [15, 15], [7, 1], [1, 7]]) {
      const i = ((frame.y + py * 2) * sheet.w + frame.x + px * 2) * 4;
      const hex = hexAt(doc, laid.px, (y * 16 + py) * laid.w + x * 16 + px);
      expect(sheet.rgba[i + 3] ? `#${[...sheet.rgba.subarray(i, i + 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}` : "").toBe(hex);
    }
  }
  expect(runChecks(doc, { kind: "tile" }).map((f) => f.code)).not.toContain("seam");
  /* blocks that no longer belong together are noticed */
  const plain = makeTerrain({ ...TERRAIN, fill: tile(["#7a5230"]), outline: false, depth: 0, rough: 0 });
  for (const f of plain.frames) for (let y = 0; y < 16; y++) f.cels[0][y * 16] = colorIndex(plain, "#ffffff");
  expect(runChecks(plain, { kind: "tile" }).map((f) => f.code)).toContain("seam");
});

test("slopes and half blocks join the ground on any map, and a game finds them by the data alone", () => {
  const signs = Object.values(SHAPES).map((s) => s.sign).join("");
  for (const [w, h, rough, depth] of [[16, 16, 1, 3], [16, 16, 3, 3], [24, 16, 2, 4], [32, 32, 5, 6]] as const) {
    const doc = makeTerrain({ ...TERRAIN, fill: tile(["#7a5230"], w, h), edge: tile(["#439136"], w, h), rough, depth, slopes: true });
    expect(doc.frames.length).toBe(142);
    for (let n = 0; n < 6; n++) {
      const map = Array.from({ length: 9 }, (_, y) => Array.from({ length: 9 }, (_, x) => (x % 8 && y % 8 && random() < 0.7 ? (random() < 0.5 ? "#" : signs[Math.floor(random() * 6)]) : ".")).join(""));
      const laid = layTerrain(doc, map);
      const at = (x: number, y: number) => (x < 0 || y < 0 || x >= laid.w || y >= laid.h ? "" : hexAt(doc, laid.px, y * laid.w + x));
      for (let y = 0; y < laid.h; y++) for (let x = 0; x < laid.w; x++) {
        const here = at(x, y);
        if (!here) continue;
        const open = !at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1);
        if (open !== (here !== "#7a5230" && here !== "#439136")) throw new Error(`${w}x${h} rough ${rough}: pixel ${x},${y} is ${here}, open ${open}, on\n${map.join("\n")}`);
      }
    }
  }
  const doc = fromWire(JSON.parse(JSON.stringify(toWire(makeTerrain({ ...TERRAIN, fill: tile(EARTH), edge: tile(GRASS), slopes: true })))));
  expect(runChecks(doc, { kind: "tile" }).map((f) => f.code)).not.toContain("seam");
  const files = buildExport([{ name: "Earth", folder: "", doc }], DEFAULT_EXPORT);
  const { sides, lower, shapes, frames } = JSON.parse(new TextDecoder().decode(files["earth.json"])).meta.terrains.earth;
  expect(frames.map((f: number) => doc.frames[f].shape).filter(Boolean)).toEqual([]);
  /* as the README tells it to a game */
  const map = sampleOf(doc), laid = layTerrain(doc, map);
  const fills = (x: number, y: number) => shapes[(Object.keys(SHAPES) as Shape[]).find((s) => SHAPES[s].sign === map[Math.min(6, Math.max(0, y))][Math.min(9, Math.max(0, x))])!]?.fills ?? 0;
  for (let y = 0; y < 7; y++) for (let x = 0; x < 10; x++) {
    const own = fills(x, y);
    if (!own) continue;
    const [n, e, s, o] = [fills(x, y - 1), fills(x + 1, y), fills(x, y + 1), fills(x - 1, y)];
    const joins: [number, boolean][] = [
      [sides.n, !!(n & sides.s)], [sides.e, !!(e & sides.w)], [sides.s, !!(s & sides.n)], [sides.w, !!(o & sides.e)], [lower.e, !!(e & lower.w)], [lower.w, !!(o & lower.e)],
      [sides.ne, !!(n & sides.se && e & sides.nw && fills(x + 1, y - 1) & sides.sw)], [sides.se, !!(s & sides.ne && e & sides.sw && fills(x + 1, y + 1) & sides.nw)],
      [sides.sw, !!(s & sides.nw && o & sides.se && fills(x - 1, y + 1) & sides.ne)], [sides.nw, !!(n & sides.sw && o & sides.ne && fills(x - 1, y - 1) & sides.se)],
    ];
    const shape = Object.values<any>(shapes).find((k) => k.fills === own);
    const frame = shape.frames[joins.reduce((m, [bit, on]) => (on && own & bit ? m + bit : m), 0)];
    expect(Array.from({ length: 16 }, (_, j) => [...laid.px.subarray((y * 16 + j) * laid.w + x * 16, (y * 16 + j) * laid.w + x * 16 + 16)]).flat()).toEqual([...doc.frames[frame].cels[0]]);
  }
  /* blocks from before, without shapes, stand in for them */
  expect(layTerrain(makeTerrain({ ...TERRAIN, fill: tile(EARTH) }), map).px.some(Boolean)).toBe(true);
});

/** Somebody with a head, a body and two legs; frame 1 bobs down, frame 2 steps to the right. */
const walker = () => {
  const doc = newDoc(24, 32, 3);
  doc.clips = [{ name: "walk", from: 0, to: 2, loop: "loop" }];
  [[0, 0, 0], [0, 1, 0], [2, 0, 2]].forEach(([dx, dy, leg], i) => {
    box(doc, i, 0, 8 + dx, 4 + dy, 7, 7, "#e0a070"); box(doc, i, 0, 12 + dx, 6 + dy, 1, 1, "#201820"); box(doc, i, 0, 7 + dx, 11 + dy, 9, 9, "#3060a0"); box(doc, i, 0, 7 + dx, 11 + dy, 2, 9, "#203f70");
    box(doc, i, 0, 8 + dx, 20 + dy, 3, 9 - dy, "#604030"); box(doc, i, 0, 12 + dx + leg, 20 + dy, 3, 9 - dy, "#805038");
    doc.frames[i].anchors.hand = { x: 15 + dx, y: 18 + dy, angle: 20 };
  });
  return doc;
};

test("an outfit follows its body to every frame and is exported without it", () => {
  const body = walker();
  const doc = outfitFor(body, "body-1", "helmet");
  expect(isBlank(doc)).toBe(true);
  /* a helmet that stands out one pixel around the head */
  box(doc, 0, 1, 7, 3, 9, 4, "#c0c8d0"); box(doc, 0, 1, 7, 3, 9, 1, "#f0f4f8");
  const worn = carryOutfit(doc, 0, [1, 2]);
  const same = (frame: number, dx: number, dy: number) => { for (let y = 0; y < 30; y++) for (let x = 0; x < 20; x++) if (worn.frames[frame].cels[1][(y + dy) * 24 + x + dx] !== doc.frames[0].cels[1][y * 24 + x]) return `${x},${y}`; return ""; };
  expect([same(1, 0, 1), same(2, 2, 0)]).toEqual(["", ""]);
  expect(runChecks(worn, { kind: "outfit" }).map((f) => f.code)).toEqual([]);
  /* one that stayed behind is noticed */
  const left = cloneDoc(worn);
  left.frames[2].cels[1] = new Uint8Array(24 * 32);
  box(left, 2, 1, 0, 24, 6, 6, "#c0c8d0");
  expect(runChecks(left, { kind: "outfit" }).find((f) => f.code === "loose")?.frames).toEqual([2]);

  const files = buildExport([{ name: "Helmet", folder: "", doc: worn }], { ...DEFAULT_EXPORT, layers: true });
  expect(Object.keys(files).sort()).toEqual(["helmet.json", "helmet.png"]);
  const sheet = decodePng(files["helmet.png"]);
  expect(sheet.rgba[(15 * sheet.w + 10) * 4 + 3]).toBe(0);
  expect(sheet.rgba[(4 * sheet.w + 10) * 4 + 3]).toBe(255);
  expect(JSON.parse(new TextDecoder().decode(files["helmet.json"])).meta.frameTags[0].name).toBe("walk");
});

test("fetching the body again keeps the outfit, and dresses new frames", () => {
  const body = walker();
  let doc = outfitFor(body, "body-1");
  box(doc, 0, 1, 7, 3, 9, 4, "#c0c8d0");
  doc = carryOutfit(doc, 0, [1, 2]);
  /* by hand, in a frame whose body stays */
  box(doc, 1, 1, 10, 2, 2, 2, "#ff0000");
  /* the body gets a wider canvas, another shirt and a frame in which it moved up */
  const next = nudge({ ...cloneDoc(body), frames: [...cloneDoc(body).frames, { ...cloneDoc(body).frames[0], id: "jump" }], clips: [...body.clips, { name: "jump", from: 3, to: 3, loop: "once" }] }, 3, 3, 0, -2);
  next.colors = next.colors.map((c) => (c === "#3060a0" ? "#a03060" : c));
  const again = refit(doc, next);
  expect([again.frames.length, again.clips.map((c) => c.name), again.frames[3].anchors.hand.y]).toEqual([4, ["walk", "jump"], 16]);
  expect(again.colors).toContain("#a03060");
  expect(hexAt(again, again.frames[1].cels[1], 2 * 24 + 10)).toBe("#ff0000");
  expect(hexAt(again, again.frames[3].cels[1], 1 * 24 + 10)).toBe("#c0c8d0");
  expect(hexAt(again, again.frames[3].cels[1], 5 * 24 + 10)).toBe("");
  expect(artOf(again).layers.length).toBe(1);
});

test("nothing a script says draws on the body or beyond the layer it was given", () => {
  const doc = outfitFor(walker(), "body-1", "hat");
  const before = doc.frames.map((f) => f.cels[0].slice());
  const painter = new Painter(doc);
  painter.feed("@key a #ffffff\n@layer body\n@rect 0 0 24 32 a\n@frame 1\n@copy 0\n@flip h\n");
  painter.end();
  expect(doc.frames.map((f) => f.cels[0])).toEqual(before);
  expect(painter.warnings.join()).toContain("stays as it is");
  const only = new Painter(outfitFor(walker(), "b"), { layer: 1 });
  only.feed("@key a #ffffff\n@layer cape\n@px a 1,1\n");
  only.end();
  expect([only.doc.layers.length, only.doc.frames[0].cels[1].filter(Boolean).length]).toEqual([2, 1]);
});

const golem = () => {
  const doc = newDoc(64, 64);
  doc.layers = [{ id: "d", name: "design", guide: "design" }, { id: "a", name: "body" }, { id: "b", name: "arm", on: "body" }, { id: "c", name: "claw", on: "arm" }];
  doc.frames[0].cels = doc.layers.map(() => new Uint8Array(64 * 64));
  box(doc, 0, 1, 22, 20, 20, 40, "#808080"); box(doc, 0, 2, 38, 26, 16, 6, "#a06040"); box(doc, 0, 3, 50, 24, 8, 10, "#e0e0e0");
  return withJoints(doc);
};
test("parts turn around their joints and take along what hangs on them", () => {
  const doc = golem();
  expect(doc.layers.map((l) => l.joint)).toEqual([undefined, { x: 32, y: 40 }, { x: 40, y: 29 }, { x: 52, y: 29 }]);
  expect(guessJoint(doc, 2)).toEqual({ x: 40, y: 29 });
  const middle = (cel: Uint8Array) => { let [n, x, y] = [0, 0, 0]; cel.forEach((v, i) => { if (v) { n++; x += i % 64; y += Math.floor(i / 64); } }); return [Math.round(x / n), Math.round(y / n), n]; };
  expect(posed(doc, {})).toEqual(doc.frames[0].cels);
  /* a quarter turn down: the claw goes from right of the shoulder to below it */
  const [, body, arm, claw] = posed(doc, { arm: { angle: 90 } });
  expect(body).toEqual(doc.frames[0].cels[1]);
  const [cx, cy, count] = middle(claw);
  expect([Math.abs(cx - 40) <= 1, Math.abs(cy - 43) <= 1, count]).toEqual([true, true, 80]);
  expect(middle(arm)[2]).toBe(96);
  /* the body carries everything */
  const moved = posed(doc, { body: { dx: 3, dy: -2 } });
  expect(middle(moved[3])).toEqual([middle(doc.frames[0].cels[3])[0] + 3, middle(doc.frames[0].cels[3])[1] - 2, 80]);

  for (const m of MOTIONS) {
    const next = addPoses(doc, { name: m.id, loop: m.loop, ms: m.ms, poses: motionPoses(doc, m.id, 1, "arm") });
    expect([next.clips[0].name, next.clips[0].from, next.frames.length > 4]).toEqual([m.id, 1, true]);
    expect(next.frames[0]).toBe(doc.frames[0]);
    /* made again it takes its own place, not another one */
    expect(addPoses(next, { name: m.id, loop: m.loop, ms: m.ms, poses: motionPoses(doc, m.id, 2, "arm") }).frames.length).toBe(next.frames.length);
  }
  expect(() => addPoses(doc, { name: "x", loop: "once", ms: 80, poses: [{ tail: { angle: 3 } }] })).toThrow('no part "tail"');
  const files = buildExport([{ name: "Golem", folder: "bosses", doc }], { ...DEFAULT_EXPORT, scale: 2 });
  expect(Object.keys(files).sort()).toEqual(["bosses/golem.0-body.png", "bosses/golem.1-arm.png", "bosses/golem.2-claw.png", "bosses/golem.json", "bosses/golem.png"]);
  expect(JSON.parse(new TextDecoder().decode(files["bosses/golem.json"])).meta.layers[2]).toEqual({ name: "claw", image: "golem.2-claw.png", joint: { x: 104, y: 58 }, on: "arm" });
});

test("layers of a background pass at their own speed and are checked one by one", () => {
  const doc = newDoc(32, 16);
  doc.layers = [{ id: "s", name: "sky", scroll: 0 }, { id: "h", name: "hills", scroll: 0.5 }];
  doc.frames[0].cels = [new Uint8Array(512), new Uint8Array(512)];
  box(doc, 0, 0, 0, 0, 32, 16, "#80b0e0"); box(doc, 0, 1, 4, 10, 6, 6, "#305030");
  box(doc, 0, 0, 9, 3, 1, 1, "#ffffff"); box(doc, 0, 1, 5, 11, 1, 3, "#507050");
  const at = (x: number, X: number, Y: number) => { const v = scrolled(doc, 0, x); return doc.colors[v.px[Y * v.w + X] - 1]; };
  expect([at(0, 4, 12), at(0, 3, 12), at(8, 0, 12), at(8, 6, 12), at(16, 28, 13), at(64, 4, 12), at(-8, 8, 12)]).toEqual(["#305030", "#80b0e0", "#305030", "#80b0e0", "#305030", "#305030", "#305030"]);
  expect(runChecks(doc, { kind: "background" })).toEqual([]);
  const files = buildExport([{ name: "Hills", folder: "", doc }], DEFAULT_EXPORT);
  expect(JSON.parse(new TextDecoder().decode(files["hills.json"])).meta.layers).toEqual([{ name: "sky", image: "hills.0-sky.png", scroll: 0 }, { name: "hills", image: "hills.1-hills.png", scroll: 0.5 }]);
  const bad = cloneDoc(doc);
  bad.frames[0].cels[0][5] = 0; bad.frames[0].cels[1].fill(1);
  expect(runChecks(bad, { kind: "background" }).map((f) => f.code).filter((c) => c !== "pixel-size")).toEqual(["open-sky", "covered"]);
  /* a slope that ends high and begins low */
  const cut = cloneDoc(doc);
  cut.frames[0].cels[1].fill(0);
  for (let x = 0; x < 32; x++) box(cut, 0, 1, x, 15 - Math.floor(x / 2.3), 1, 1 + Math.floor(x / 2.3), "#305030");
  expect(runChecks(cut, { kind: "background" }).map((f) => f.code)).toEqual(["seam"]);
});

test("a panel keeps its corners at any size", () => {
  const doc = newDoc(12, 12);
  box(doc, 0, 0, 0, 0, 12, 12, "#403020"); box(doc, 0, 0, 2, 2, 8, 8, "#a08050"); box(doc, 0, 0, 1, 1, 2, 2, "#f0d060");
  doc.border = { left: 4, top: 4, right: 4, bottom: 4 };
  const big = stretched(doc, 0, 40, 23);
  const px = flatten(doc, 0);
  expect([big.w, big.h]).toEqual([40, 23]);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    expect(big.px[y * 40 + x]).toBe(px[y * 12 + x]);
    expect(big.px[(22 - y) * 40 + 39 - x]).toBe(px[(11 - y) * 12 + 11 - x]);
  }
  expect(stretched(doc, 0, 12, 12).px).toEqual(px);
  expect(big.px[11 * 40 + 20]).toBe(px[5 * 12 + 5]);
  expect(runChecks(doc, { kind: "interface" })).toEqual([]);
  const data = JSON.parse(new TextDecoder().decode(buildExport([{ name: "Panel", folder: "", doc }], DEFAULT_EXPORT)["panel.json"]));
  expect(data.meta.slices[0].keys[0]).toEqual({ frame: 0, bounds: { x: 0, y: 0, w: 12, h: 12 }, center: { x: 4, y: 4, w: 4, h: 4 } });
  /* a mark on one side of the middle would show at every repeat */
  const marked = cloneDoc(doc);
  box(marked, 0, 0, 4, 2, 1, 8, "#ffffff");
  expect(runChecks(marked, { kind: "interface" }).map((f) => f.code)).toEqual(["stretch"]);
});

test("layers and parts are written as lines", () => {
  expect(parseLayers("sky 0: clouds\n\nfar hills 0.25\nTrees 0,8: pines: dark ones", "background")).toEqual([{ name: "sky", shows: "clouds", scroll: 0 }, { name: "far hills", shows: "", scroll: 0.25 }, { name: "Trees", shows: "pines: dark ones", scroll: 0.8 }]);
  expect(parseLayers("body\narm on body: thick\nclaw on arm\nclaw on arm", "boss")).toEqual([{ name: "body", shows: "" }, { name: "arm", shows: "thick", on: "body" }, { name: "claw", shows: "", on: "arm" }, { name: "claw 2", shows: "", on: "arm" }]);
  for (const kind of ["background", "boss"] as const) expect(parseLayers(layerLines(LAYERS[kind]!), kind)).toEqual(LAYERS[kind]!);
});
