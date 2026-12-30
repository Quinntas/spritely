/** The folder a Sprite Forge drawing is made in: the task, the pictures that belong to it, and what comes back. */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Finding, runChecks } from "../shared/checks.ts";
import { type Anchor, cloneDoc, compactColors, flatten, MAX_COLORS, type SpriteDoc, resizeDoc } from "../shared/doc.ts";
import { describeRemark } from "../shared/remarks.ts";
import { contactSheet, decodePng, framePicture, markedSheet, type Picture } from "./png.ts";
import { frameList, projectText, type Task, taskText } from "./prompt.ts";

/** Pictures the image model may paint for a task; each one costs a good part of a minute and some of the plan. */
export const pictureBudget = (task: Pick<Task, "mode" | "editable" | "context">): number => {
  if (task.mode === "review") return 2;
  if (task.mode === "edit" || task.mode === "inbetween") return 4;
  const more = Math.min(12, 2 * Math.ceil(Math.max(0, task.editable.length - (task.context.length ? 0 : 2)) / 6));
  return (task.context.length ? 2 : 4) + (task.editable.length > 1 ? 2 : 0) + more;
};

const filled = (doc: SpriteDoc, frame: number) => flatten(doc, frame).some((v) => v !== 0);
const name = (frame: number) => `${String(frame).padStart(3, "0")}.png`;

/** Measured problems of the frames a request may change. */
export const problems = (task: Task): Finding[] =>
  runChecks(task.doc, { kind: task.kind, ramps: task.project.palette, lock: task.project.lock, figure: task.project.figure })
    .filter((f) => !f.frames || f.frames.some((i) => task.editable.includes(i)));

const wish = (task: Task): string => {
  const { editable } = task;
  const which = `frame${editable.length > 1 ? "s" : ""} ${frameList(editable)}`;
  const extra = task.instructions ? `\n${task.instructions}` : "";
  if (task.mode === "draw")
    return `Make ${which}.${task.context.length ? ` Frame ${task.context[0]} in input/now is finished: it is the same character or thing, so its pixels are your master and stay as they are.` : ""}${extra}`;
  if (task.mode === "inbetween")
    return `${which[0].toUpperCase()}${which.slice(1)} lie between finished drawings (${task.context.join(" and ")}). A program put a rough guess there. Make each a clean drawing halfway in the movement: parts whole, limbs at full length, outline closed.${extra}`;
  if (task.mode === "edit") {
    const remarks = task.remarks?.length ?? 0;
    return `${remarks ? `Put right what the ${remarks > 1 ? `${remarks} remarks` : "remark"} above ask${remarks > 1 ? "" : "s"} for, at the marked place${remarks > 1 ? "s" : ""}, and leave everything else as it is.\n` : ""}${task.instructions || (remarks ? "" : "Make a better version: clearer silhouette, richer shading, cleaner clusters. Keep what already works.")}\nOnly ${which} may change; deliver exactly these.`;
  }
  return secondLook(problems(task), task);
};

/** What the director hears after the program has measured the result. */
export const secondLook = (found: readonly Finding[], task: Task): string =>
  `The program measured what was delivered and found:\n${found.map((f) => `- ${f.text}`).join("\n")}\nLook at each place. Put right what is really wrong with the smallest repair (at most ${pictureBudget({ ...task, mode: "review" })} new pictures, better none), keep every other pixel, and deliver again. A measurement can be mistaken, or show what the plan asks for (a jump leaves the ground); then leave it.`;

/** Lays the folder out and returns the whole prompt. */
export const layOut = (dir: string, task: Task, guide: string): string => {
  const { doc, project } = task;
  rmSync(dir, { recursive: true, force: true });
  for (const sub of ["input/now", "work"]) mkdirSync(join(dir, sub), { recursive: true });
  const put = (file: string, data: Uint8Array | string) => writeFileSync(join(dir, file), data);
  const clipOf = (i: number) => task.plan.find((c) => i >= c.at && i < c.at + c.frames.length);
  put("task.json", JSON.stringify({
    name: task.name, kind: task.kind, w: doc.w, h: doc.h, pivot: doc.pivot, figure: project.figure, lock: project.lock,
    palette: project.palette.map((r) => ({ name: r.name, colors: r.colors, use: r.use ?? "" })),
    grow: ["character", "creature", "prop"].includes(task.kind) && task.mode !== "inbetween",
    frames: task.editable.map((i) => { const c = clipOf(i); return { index: i, clip: c?.name ?? "", ms: doc.frames[i].ms, shows: c?.frames[i - c.at] ?? "the finished thing" }; }),
  }, null, 1));

  const out = [guide, projectText(project)];
  task.examples.forEach((e, i) => {
    put(`input/example-${i + 1}.png`, framePicture(e.doc, 0, Math.max(1, Math.floor(512 / Math.max(e.doc.w, e.doc.h)))));
    put(`input/example-${i + 1}-1x.png`, framePicture(e.doc, 0));
    out.push(`# Approved sprite "${e.name}", ${e.doc.w}x${e.doc.h}: input/example-${i + 1}.png (enlarged) and input/example-${i + 1}-1x.png. Match its finish, shading and outline, not its subject. Attach it when you order the design.`);
  });
  task.pictures.forEach((p, i) => {
    put(`input/reference-${i + 1}.png`, p.png);
    out.push(`# Reference "${p.name}": input/reference-${i + 1}.png${p.note ? `. ${p.note}` : ""}. Learn from it; make it in this game's look and size.`);
  });
  out.push(taskText(task, false));

  const now = doc.frames.map((_, i) => i).filter((i) => filled(doc, i));
  if (now.length) {
    for (const i of now) put(`input/now/${name(i)}`, framePicture(doc, i));
    put("input/now.png", contactSheet(doc, now.slice(0, 40)));
    out.push(`# The sprite now\ninput/now/ has its frames ${frameList(now)} at 1x, on the canvas of the task. input/now.png shows them enlarged and numbered; the thin lines every 8 pixels are not part of it.`);
  }
  const remarks = task.remarks ?? [];
  if (remarks.length) {
    put("input/marks.png", markedSheet(doc, remarks));
    out.push(`# Marked by the person\ninput/marks.png shows where they pointed, in magenta and numbered; the marks are not part of the drawing.\n${remarks.map((r, i) => describeRemark(r, i + 1, doc, project.palette)).join("\n")}`);
  }
  out.push(`# Do this\n${wish(task)}`);
  return out.join("\n\n");
};

/* ---- what comes back ---- */

const rgb = (hex: string) => Number.parseInt(hex.slice(1), 16);
const nearest = (colors: readonly string[], hex: string): number => {
  const a = rgb(hex);
  let best = 0, least = Infinity;
  colors.forEach((c, i) => {
    const b = rgb(c);
    const d = ((a >> 16) - (b >> 16)) ** 2 + (((a >> 8) & 255) - ((b >> 8) & 255)) ** 2 + ((a & 255) - (b & 255)) ** 2;
    if (d < least) { least = d; best = i; }
  });
  return best + 1;
};

/** Replaces what one sees of a frame, touching only pixels that differ, so layers keep what is theirs. */
const putPicture = (doc: SpriteDoc, frame: number, picture: Picture, ox: number, oy: number): void => {
  const { cels } = doc.frames[frame];
  const shown = doc.layers.map((l, i) => (l.hidden ? -1 : i)).filter((i) => i >= 0);
  const index = new Map(doc.colors.map((c, i) => [c, i + 1]));
  const words = new Uint32Array(picture.rgba.buffer, picture.rgba.byteOffset, picture.w * picture.h);
  const known = new Map<number, number>();
  const sign = (word: number): number => {
    if (word >>> 24 < 128) return 0;
    let v = known.get(word);
    if (v === undefined) {
      const hex = `#${[word & 255, (word >> 8) & 255, (word >> 16) & 255].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
      v = index.get(hex);
      if (v === undefined) {
        if (doc.colors.length < MAX_COLORS) { doc.colors.push(hex); v = doc.colors.length; } else v = nearest(doc.colors, hex);
        index.set(hex, v);
      }
      known.set(word, v);
    }
    return v;
  };
  for (let y = 0; y < doc.h; y++)
    for (let x = 0; x < doc.w; x++) {
      const [px, py] = [x - ox, y - oy];
      const v = px >= 0 && py >= 0 && px < picture.w && py < picture.h ? sign(words[py * picture.w + px]) : 0;
      const at = y * doc.w + x;
      const top = shown.findLast((l) => cels[l][at]);
      if ((top === undefined ? 0 : cels[top][at]) === v) continue;
      if (v) cels[top ?? shown[0] ?? 0][at] = v;
      else for (const l of shown) cels[l][at] = 0;
    }
};

interface Delivery { w: number; h: number; pivot: { x: number; y: number }; anchors?: Record<string, Record<string, Anchor>> }

/** When something was last delivered; 0 for never. */
export const deliveredAt = (dir: string): number => { try { return statSync(join(dir, "out/result.json")).mtimeMs; } catch { return 0; } };

/** The drawing with the delivered frames in it. The canvas grows when the delivery needed more room. */
export const takeIn = (dir: string, doc: SpriteDoc, frames: readonly number[]): SpriteDoc => {
  const result = JSON.parse(readFileSync(join(dir, "out/result.json"), "utf8")) as Delivery;
  const { pivot: p } = result;
  if (![result.w, result.h, p?.x, p?.y].every(Number.isInteger)) throw new Error("The delivery can't be read");
  const pictures = frames.map((i) => {
    const file = join(dir, "out", name(i));
    if (!existsSync(file)) throw new Error(`Frame ${i} was not delivered`);
    const picture = decodePng(readFileSync(file));
    if (picture.w !== result.w || picture.h !== result.h) throw new Error(`Frame ${i} has another size than the rest`);
    return picture;
  });
  const left = Math.max(0, p.x - doc.pivot.x), above = Math.max(0, p.y - doc.pivot.y);
  const right = Math.max(0, result.w - p.x - (doc.w - doc.pivot.x)), below = Math.max(0, result.h - p.y - (doc.h - doc.pivot.y));
  const next = left || above || right || below ? resizeDoc(doc, doc.w + left + right, doc.h + above + below, left, above) : cloneDoc(doc);
  compactColors(next);
  const [ox, oy] = [next.pivot.x - p.x, next.pivot.y - p.y];
  frames.forEach((i, n) => {
    putPicture(next, i, pictures[n], ox, oy);
    for (const [key, a] of Object.entries(result.anchors?.[i] ?? {}))
      if (["hand", "shoulder", "grip"].includes(key) && Number.isFinite(a?.x) && Number.isFinite(a?.y))
        next.frames[i].anchors[key] = { x: Math.round(a.x) + ox, y: Math.round(a.y) + oy, ...(Number.isFinite(a.angle) ? { angle: Math.round(a.angle!) } : {}) };
  });
  return next;
};
