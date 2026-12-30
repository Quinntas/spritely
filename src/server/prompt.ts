/** What a model is told. The rules come from what went wrong while drawing a real game. */
import { type Finding, runChecks, type SpriteKind } from "../shared/checks.ts";
import { flatten, type SpriteDoc } from "../shared/doc.ts";
import type { PlanClip } from "../shared/templates.ts";
import { encodeFrames, encodeKeys } from "../shared/script.ts";
import { describeRemark, type Remark } from "../shared/remarks.ts";
import type { Looked } from "../shared/look.ts";
import type { Part } from "./llm.ts";
import { contactSheet, markedSheet } from "./png.ts";

export const SYSTEM = `You are a senior pixel artist. You draw sprites for a game by writing drawing commands. A program paints each line the moment you write it, so the person watches the picture grow.

# Drawing commands
One command per line. x counts from 0 at the left, y from 0 at the top.
@key a oak3        the sign "a" now means tone 3 of the ramp "oak" (tone 0 is the darkest). A sign is one character. "#rrggbb" works too where the palette is open.
@frame 2           go to frame 2 (frames count from 0). "@frame 2 ms=90" also sets how long it shows.
@rows 0 0          the lines that follow are rows of pixels starting at x 0, y 0. One character is one pixel: "." is clear, "~" keeps what is there. Prefix each row with its y and a bar, like "07|..aab..", so you never lose count. What you leave out at the end of a row that starts at x 0 becomes clear; end the row with "~" to keep the rest. Rows you don't write stay as they are.
@px a 3,4 5,4      single pixels
@line 0 0 5 5 a    @rect x y w h a    @ellipse x y w h a
@copy 0            fill this frame with a copy of frame 0, to change only what moves
@move x y w h dx dy    lift the pixels in that box and put them down moved by dx, dy
@swap a b          recolour a into b in this frame
@flip h            mirror the frame (h or v)
@clear             empty the frame (or "@clear x y w h")
@anchor hand 21 14 90    mark a point of this frame; the angle in degrees is where a held thing points, 0 right, 90 down, -90 up
@note text         one short remark to the person
@done              last line

Answer with commands only: no prose, no code fence. Define all signs first, then draw frame by frame.

# How to draw
- Before the first row, settle the silhouette, its height in rows, the light, and which ramps you use. Think in shapes and volumes, then in pixels.
- Every pixel is one pixel. Never draw with 2x2 blocks, never leave loose pixels, no dithering unless asked, no blur, no in-between "anti-aliasing" colours against the clear background.
- Light comes from the upper left unless the style says otherwise. Give each material its own ramp and use at least four tones of it: shadow, base, light, highlight. Shade with the ramp's neighbouring tones, not with black or white.
- Outline with the darkest tone of the thing itself, not with one flat black line around everything. Leave the outline open or lighter where light hits.
- Colours stay rich: a sprite needs both dark and light tones to read at real size. Avoid muddy, all-grey or washed-out results.
- Shapes are real objects with believable proportion, not icons, stickers or cartoons with giant heads, unless the style asks for it.
- Clusters are clean: lines step evenly (no jagged 1-2-1-3 staircases), curves change gradually, corners are not doubled.
- Texture belongs to the surface: follow its form with small uneven clusters. No random noise, no repeated stamps.
- Use the canvas you are given. The thing stands on the bottom ground row stated in the task and is centred on its body.

# People and creatures
- Seen from the side, facing right: the eye is near the front of the face, not in the middle; the nose points right; the back of the head carries more hair than the front.
- Head, chest, hips and feet stand above each other. The body never leans back.
- Everyone of the same kind has the same height, the same eye row and the same foot row.
- Draw empty hands. Tools and weapons are separate sprites the game puts in the hand, so mark "@anchor shoulder" and "@anchor hand" in every frame.

# Motion
- Start a new frame with @copy of the nearest finished one and change only what moves. Head, torso and clothes keep their exact pixels and colours in all frames; they shift as whole blocks by whole pixels.
- Nothing stretches, shrinks or tears. Limbs keep their length. Rows of one body part never slide against each other.
- Movement is small: a walking hand swings about two or three pixels from the hip, a breathing chest moves one pixel, the head bobs one pixel at most. No frame may stand out as more extreme than the others.
- Feet that carry weight stay on the ground row.
- The last frame of a loop leads back into the first.`;

const KINDS: Record<SpriteKind, string> = {
  character: "a person",
  creature: "a creature",
  item: "an item (inventory icon and held in the hand), lit so its material is clear",
  prop: "an object standing in the world",
  tile: "a repeating ground or wall tile: fill the whole canvas, the left edge continues at the right and the top at the bottom, with no single mark that would show as a pattern when repeated",
  effect: "an effect: bright, readable for a moment, clear background",
  outfit: "clothing or armour, drawn over somebody who is finished. The body lies under it as a guide and is no part of the drawing: draw only what is worn, everything else stays clear",
  background: "the background of a game seen from the side, in layers that move at different speeds. Every layer repeats across: its right edge continues at its left one. No ground to stand on, no people, nothing that looks like something to pick up",
  boss: "a large, dangerous creature made of separate parts that a program moves. Every part is drawn whole on a layer of its own, also where another part covers it, and all parts together make the creature",
  interface: "a piece of a game's interface, flat and seen straight from the front: clear edges, room for content, no text and no letters",
};

export const frameList = (frames: readonly number[]): string =>
  frames.length > 2 && frames.at(-1)! - frames[0] === frames.length - 1 ? `${frames[0]} to ${frames.at(-1)}` : frames.join(", ");

export const projectText = (project: Looked): string => {
  const out = [`# The game's look\n${project.style.trim() || "Crisp single-pixel art."}`];
  if (project.own) out.push(`# This sprite looks different\n${project.own}\nIt is part of the game, but meant to stand out from it: wherever this says something else than the game's look, this counts, in subject, shapes, materials and mood. How single pixels are set, where the light comes from, the outline and the sizes stay those of the game.`);
  else out.push("The game's look is the rule for what the description of a sprite leaves open. Where the description asks for something else, follow the description.");
  if (project.rules.length) out.push(`# Standing remarks from the person\n${project.rules.map((r) => `- ${r}`).join("\n")}`);
  const size = [
    project.tile ? `One block of the world is ${project.tile}x${project.tile} pixels.` : "",
    project.figure ? `A grown person is ${project.figure} pixels tall with outline. Size everything else against that.` : "",
  ].filter(Boolean);
  if (size.length) out.push(`# Scale\n${size.join(" ")}`);
  if (project.palette.length)
    out.push(
      `# Palette (${project.lock ? "only these colours exist" : "prefer these colours"}), dark to light\n` +
      project.palette.map((r) => `${r.name}0-${r.name}${r.colors.length - 1}: ${r.colors.join(" ")}${r.use ? `  (${r.use})` : ""}`).join("\n"),
    );
  else out.push("# Colours\nNo palette is given. Choose few colours yourself that fit what is described, as ramps of three to five tones from dark to light, and keep to the same ones in every frame.");
  return out.join("\n\n");
};

export interface Example { name: string; doc: SpriteDoc }
export interface Picture { name: string; note: string; png: Uint8Array; /** Chosen for this sprite instead of the project's. */ own?: boolean }

export interface Task {
  project: Looked;
  name: string;
  kind: SpriteKind;
  brief: string;
  instructions: string;
  /** The drawing as it stands. */
  doc: SpriteDoc;
  /** Frames this request may change. */
  editable: number[];
  /** Clips and what each frame shows; `at` is the first frame. */
  plan: (PlanClip & { at: number })[];
  mode: "draw" | "edit" | "inbetween" | "review";
  /** Finished frames to follow. */
  context: number[];
  examples: Example[];
  pictures: Picture[];
  turnedDown: string[];
  /** Places the person marked, with what is wrong there. */
  remarks?: Remark[];
  /** The layer the drawing goes on; everything else stays. */
  layer?: number;
  /** Layers that are drawn one after the other, each as a picture of its own. */
  parts?: number[];
}

/** What a layer is for, as one line. */
export const aboutLayer = (task: Pick<Task, "doc" | "kind">, at: number): string => {
  const l = task.doc.layers[at];
  if (l.guide === "design") return "the whole creature with all its parts, as the plan the parts are taken from";
  const last = task.kind === "background" && at === 0 ? "fills every pixel" : task.kind === "background" ? "clear everywhere else" : "";
  return [`only “${l.name}”${l.shows ? `: ${l.shows}` : ""}`, l.on ? `it hangs on “${l.on}”` : "", l.scroll !== undefined ? `moves ${l.scroll} pixels when the view moves one` : "", last].filter(Boolean).join("; ");
};

/** What the thing is, its canvas, and what every frame shows. `commands` adds what only a model that writes drawing commands needs. */
export const taskText = (task: Task, commands = true): string => {
  const { doc, project } = task;
  const ground = doc.pivot.y;
  const spec = [
    `# Task\n${task.name}: ${doc.font ? "a pixel font for a game, one character in each frame" : KINDS[task.kind]}.`,
    task.brief.trim(),
    `Canvas ${doc.w}x${doc.h} (x 0-${doc.w - 1}, y 0-${doc.h - 1}), ${doc.frames.length} frame${doc.frames.length > 1 ? "s" : ""}.`,
    task.kind === "tile" || task.kind === "background" ? ""
      : task.kind === "outfit" ? "It sits on the body exactly as worn, frame by frame: what covers an arm moves with the arm. It may stand out from the body by a pixel or two."
      : doc.font ? `The letters stand on row ${ground} and begin at column ${doc.pivot.x}. Every character stays where it is, as high and as wide as it is, with strokes of the same width in all of them, and is told apart from every other at a glance. What each frame shows: ${doc.frames.map((f, i) => `${i} ${f.char ?? "?"}`).join(", ")}.`
      : task.kind === "interface" ? (doc.border ? `It fills the canvas. The game stretches it: the outer ${doc.border.left} pixels at the left, ${doc.border.right} at the right, ${doc.border.top} at the top and ${doc.border.bottom} at the bottom stay as they are, and what lies between is repeated, so there every row and column must continue evenly, without a single mark. Ornaments belong into the corners. Every frame has exactly the same outer shape.` : "Centre it; every frame has the same outer shape.")
      : task.kind === "effect" || task.kind === "item" ? "Centre it with a clear margin of at least one pixel." : `The lowest pixels stand on row ${ground}; the body's middle is at x ${doc.pivot.x}.`,
    task.kind === "character" && project.figure ? `Standing, the person covers rows ${ground - project.figure + 1} to ${ground}, exactly ${project.figure} rows.` : "",
    doc.layers.length > 1 && ["background", "boss"].includes(task.kind) ? `Layers, back to front:\n${doc.layers.flatMap((l, i) => (l.guide ? [] : [`- ${l.name}: ${aboutLayer(task, i)}`])).join("\n")}` : "",
    commands && doc.layers.length > 1 && task.layer === undefined ? `Layers, bottom first: ${doc.layers.map((l) => l.name).join(", ")}. Switch with "@layer name".${doc.layers.some((l) => l.guide && l.guide !== "design") ? ` "${doc.layers.find((l) => l.guide)!.name}" is the body and can't be changed.` : ""}` : "",
  ].filter(Boolean);
  if (task.plan.length)
    spec.push("Frame plan:\n" + task.plan.map((c) => `${c.name} (${c.loop === "loop" ? "loops" : c.loop === "once" ? "plays once" : "back and forth"}, ${c.ms} ms a frame)\n${c.frames.map((f, i) => `  frame ${c.at + i}: ${f}`).join("\n")}`).join("\n"));
  if (task.turnedDown.length) spec.push(`Earlier takes were turned down for this:\n${task.turnedDown.map((r) => `- ${r}`).join("\n")}`);
  return spec.join("\n");
};

export const buildParts = (task: Task): Part[] => {
  const { doc, project, editable } = task;
  const parts: Part[] = [{ type: "text", text: projectText(project) }];
  const text = (t: string) => parts.push({ type: "text", text: t });

  for (const example of task.examples) {
    const shown = example.doc.frames.map((_, i) => i).slice(0, 8);
    text(`# Approved sprite "${example.name}", ${example.doc.w}x${example.doc.h}. Match its finish, shading and outline, not its subject.`);
    parts.push({ type: "image", png: contactSheet(example.doc, shown, 768) });
    text(`${encodeKeys(example.doc, project.palette)}\n${encodeFrames(example.doc, [0])}`);
  }
  for (const picture of task.pictures) {
    text(`# Reference "${picture.name}"${picture.note ? `: ${picture.note}` : ""}. ${picture.own ? "This sprite should look like it; redraw it in the pixels and sizes of this game." : "Learn from it; redraw in this game's look and size."}`);
    parts.push({ type: "image", png: picture.png });
  }

  text(taskText(task));

  const filled = (i: number) => flatten(doc, i).some((v) => v !== 0);
  /* a large picture in many layers would fill the whole request with letters */
  const words = doc.w * doc.h * layersShown(doc, task.layer);
  const known = [...new Set([...task.context, ...editable])].filter((i) => doc.frames[i] && filled(i)).sort((a, b) => a - b);
  if (known.length) {
    const all = doc.frames.map((_, i) => i).filter(filled);
    text(`# The drawing now (${all.length} frame${all.length > 1 ? "s" : ""}, numbers above each, a thin line every 8 pixels that is not part of it)`);
    parts.push({ type: "image", png: contactSheet(doc, all.length > 40 ? known : all) });
    if (words <= 60_000) text(`The same as text. These signs are already defined for you.\n${encodeKeys(doc, project.palette)}\n${encodeFrames(doc, known)}`);
    else text(`It is too large to write out here. These signs are already defined for you.\n${encodeKeys(doc, project.palette)}`);
  }

  const remarks = task.remarks ?? [];
  const told = remarks.map((r, i) => describeRemark(r, i + 1, doc, project.palette)).join("\n");
  if (remarks.length) {
    text(`# Marked by the person\nThey pointed at places in the drawing. Below it is again with their marks in magenta, numbered; the marks are not part of the drawing.`);
    parts.push({ type: "image", png: markedSheet(doc, remarks) });
    text(told);
  }

  if (task.layer !== undefined && task.mode !== "review")
    text(`# The layer\nYou draw on the layer “${doc.layers[task.layer].name}” and nothing else: ${aboutLayer(task, task.layer)}. The other layers are finished or come later; the picture shows them so that yours fits, don't draw them again.${doc.w * doc.h > 20_000 ? " The canvas is large: build it from @rect, @ellipse, @line and short blocks of @rows at their place, not pixel by pixel." : ""}`);
  if (task.mode === "draw") text(`# Do this\nDraw frame${editable.length > 1 ? "s" : ""} ${frameList(editable)}.${task.context.length && task.kind === "outfit" ? ` A program carried the outfit over from frame ${task.context[0]} along the way the body moves. Make each frame right: it covers the same parts of the body as there, nothing floats, tears or stretches.` : task.context.length ? ` ${editable.length > 1 ? "They start as copies" : "It starts as a copy"} of frame ${task.context[0]}, so change only what moves.` : ""}${known.length ? " Keep the same character or thing, colours and size as in the finished frames; copy from them where you can." : ""}${task.instructions ? `\n${task.instructions}` : ""}`);
  if (task.mode === "edit") text(`# Do this\n${[remarks.length ? `Put right what the ${remarks.length > 1 ? `${remarks.length} remarks` : "remark"} above ask${remarks.length > 1 ? "" : "s"} for, at the marked place${remarks.length > 1 ? "s" : ""}, and leave everything else as it is.` : "", task.instructions].filter(Boolean).join("\n") || "Draw a better version: clearer silhouette, richer shading, cleaner clusters. Keep what already works."}\nChange only frame${editable.length > 1 ? "s" : ""} ${frameList(editable)}. Small changes: use @px, @move and "~" and leave the rest alone. When much changes, write the whole frame again.`);
  if (task.mode === "inbetween") text(`# Do this\nFrame${editable.length > 1 ? "s" : ""} ${frameList(editable)} lie${editable.length > 1 ? "" : "s"} between finished drawings. A program put a rough guess there. Make each a clean drawing halfway in the movement: parts whole, limbs at full length, outline closed, no scattered pixels.${task.instructions ? `\n${task.instructions}` : ""}`);
  if (task.mode === "review") {
    const found = runChecks(doc, { kind: task.kind, ramps: project.palette, lock: project.lock, figure: project.figure })
      .filter((f) => !f.frames || f.frames.some((i) => editable.includes(i)));
    text(reviewText(found, editable, [task.instructions, remarks.length ? "every remark above is dealt with" : ""].filter(Boolean).join("; ")));
  }
  return parts;
};

/** How many layers would be written out. */
const layersShown = (doc: SpriteDoc, layer?: number): number => (layer !== undefined && !doc.layers.some((l) => l.guide) ? 1 : doc.layers.filter((_, i) => doc.frames.some((f) => f.cels[i].some((v) => v))).length);

const reviewText = (findings: readonly Finding[], editable: readonly number[], wish: string): string => `# Do this
Look at the picture above as a strict art director, at real size and enlarged. Compare it with the task${wish ? ` ("${wish}")` : ""} and the game's look. Is it clearly the thing at first glance? Are proportions, face, hands and feet right? Is the light consistent, is there enough contrast, are edges clean? Between frames, does anything jump, stretch or change colour?
${findings.length ? `Measured problems:\n${findings.map((f) => `- ${f.text}`).join("\n")}\n` : ""}Correct what is wrong in frame${editable.length > 1 ? "s" : ""} ${frameList(editable)} with the smallest changes that fix it; redraw a frame whole only when it needs it. If it is good, write only "@note" with what you checked, then "@done".`;
