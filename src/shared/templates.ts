/** Ready-made frame plans. A plan says what every frame shows, so all sprites of a game line up. */
import type { LoopMode } from "./doc.ts";
import type { SpriteKind } from "./checks.ts";

export interface PlanClip {
  name: string;
  loop: LoopMode;
  ms: number;
  /** What each frame shows. */
  frames: string[];
}

export interface Plan {
  id: string;
  label: string;
  kind: SpriteKind;
  clips: PlanClip[];
}

const walk8 = [
  "contact: front heel down, back toe down, arms slightly opposite the legs",
  "down: weight on the front leg, body one pixel lower",
  "passing: back leg passes the standing leg",
  "up: body one pixel higher, pushing off",
  "contact with the other leg in front",
  "down on the other leg, body one pixel lower",
  "passing with the other leg",
  "up on the other leg, body one pixel higher",
];

export const PLANS: Plan[] = [
  { id: "single", label: "One picture", kind: "item", clips: [] },
  { id: "tile", label: "Repeating tile", kind: "tile", clips: [] },
  { id: "panel", label: "Panel", kind: "interface", clips: [] },
  {
    id: "button", label: "Button", kind: "interface",
    clips: [
      { name: "normal", loop: "once", ms: 100, frames: ["at rest"] }, { name: "hover", loop: "once", ms: 100, frames: ["pointed at: lighter, or with a bright rim; same shape"] },
      { name: "pressed", loop: "once", ms: 100, frames: ["pressed in: darker, its face one pixel lower"] }, { name: "disabled", loop: "once", ms: 100, frames: ["not available: pale and flat"] },
    ],
  },
  { id: "slot", label: "Inventory slot", kind: "interface", clips: [{ name: "normal", loop: "once", ms: 100, frames: ["empty slot"] }, { name: "chosen", loop: "once", ms: 100, frames: ["the same slot, chosen: a bright rim"] }] },
  { id: "bar", label: "Bar", kind: "interface", clips: [{ name: "empty", loop: "once", ms: 100, frames: ["the empty frame of the bar"] }, { name: "full", loop: "once", ms: 100, frames: ["the same bar, filled from end to end"] }] },
  { id: "switch", label: "Tick box", kind: "interface", clips: [{ name: "off", loop: "once", ms: 100, frames: ["the empty box"] }, { name: "on", loop: "once", ms: 100, frames: ["the same box, ticked"] }] },
  {
    id: "idle-walk", label: "Idle and walk", kind: "character",
    clips: [
      { name: "idle", loop: "loop", ms: 480, frames: ["standing", "breathing: shoulders one pixel lower"] },
      { name: "walk", loop: "loop", ms: 100, frames: walk8 },
    ],
  },
  {
    id: "character", label: "Full character", kind: "character",
    clips: [
      { name: "idle", loop: "loop", ms: 480, frames: ["standing", "breathing: shoulders one pixel lower"] },
      { name: "blink", loop: "once", ms: 110, frames: ["standing, eyes closed"] },
      { name: "walk", loop: "loop", ms: 100, frames: walk8 },
      { name: "run", loop: "loop", ms: 80, frames: ["contact, leaning forward", "down", "push off", "in the air, legs apart", "contact on the other leg", "down on the other leg", "push off", "in the air, legs apart the other way"] },
      { name: "jump", loop: "once", ms: 120, frames: ["rising: knees drawn up, arms lifted a little"] },
      { name: "fall", loop: "once", ms: 120, frames: ["falling: legs hanging, arms out a little"] },
      { name: "climb", loop: "loop", ms: 130, frames: ["left hand high, right knee up", "passing", "right hand high, left knee up", "passing"] },
      {
        name: "use", loop: "once", ms: 70,
        frames: ["arm raised behind the head", "arm straight up", "arm forward and up", "arm straight forward", "arm forward and down"],
      },
    ],
  },
  {
    id: "creature", label: "Creature", kind: "creature",
    clips: [
      { name: "idle", loop: "loop", ms: 400, frames: ["at rest", "breathing"] },
      { name: "move", loop: "loop", ms: 110, frames: ["step", "passing", "step with the other side", "passing"] },
      { name: "air", loop: "once", ms: 120, frames: ["in the air"] },
      { name: "attack", loop: "once", ms: 120, frames: ["drawn back, the warning", "let go, fully stretched"] },
      { name: "curled", loop: "once", ms: 200, frames: ["curled up"] },
    ],
  },
  { id: "loop4", label: "Four frame loop", kind: "effect", clips: [{ name: "loop", loop: "loop", ms: 100, frames: ["start", "growing", "full", "fading back towards the start"] }] },
  { id: "burst6", label: "Six frame burst", kind: "effect", clips: [{ name: "burst", loop: "once", ms: 60, frames: ["spark", "opening", "largest and brightest", "breaking apart", "scattered pieces", "last traces"] }] },
];

/** Clips one can add to a finished sprite. */
export const CLIP_IDEAS: PlanClip[] = [
  ...PLANS.find((p) => p.id === "character")!.clips,
  { name: "attack", loop: "once", ms: 80, frames: ["wind-up: weight back", "wind-up held", "strike, fully stretched", "follow through", "back to standing"] },
  { name: "hurt", loop: "once", ms: 100, frames: ["knocked back", "recovering"] },
  { name: "die", loop: "once", ms: 120, frames: ["knees give way", "falling", "hits the ground", "lying still"] },
  { name: "sway", loop: "loop", ms: 260, frames: ["at rest", "top part one pixel right, moved as one piece", "at rest", "top part one pixel left, moved as one piece"] },
];

/** States one can add to a piece of the interface. */
export const STATE_IDEAS: PlanClip[] = PLANS.filter((p) => p.kind === "interface").flatMap((p) => p.clips).filter((c) => ["hover", "pressed", "disabled", "chosen"].includes(c.name));

export const planFrames = (plan: Pick<Plan, "clips">): number => Math.max(1, plan.clips.reduce((n, c) => n + c.frames.length, 0));

/** The plan a kind of sprite usually has. */
export const usualPlan = (kind: SpriteKind): string =>
  ({ character: "idle-walk", creature: "creature", effect: "loop4", tile: "tile", item: "single", prop: "single", outfit: "single", background: "single", boss: "single", interface: "panel" })[kind];

/** One layer of a background, or one part of something large; back to front. */
export interface LayerPlan { name: string; shows: string; scroll?: number; on?: string }
/** What a kind that is drawn in layers begins with. */
export const LAYERS: Partial<Record<SpriteKind, LayerPlan[]>> = {
  background: [
    { name: "sky", shows: "only the sky, filling the whole picture", scroll: 0 },
    { name: "far", shows: "the furthest shapes, such as mountains; pale, little contrast", scroll: 0.2 },
    { name: "middle", shows: "hills or woods in the middle distance", scroll: 0.45 },
    { name: "near", shows: "the nearest shapes, such as trees and bushes; dark, clear outlines", scroll: 0.75 },
  ],
  boss: [
    { name: "far arm", shows: "the whole arm on the far side, up to the shoulder", on: "body" },
    { name: "body", shows: "the trunk, whole, also where arms and head cover it" },
    { name: "head", shows: "the head with the neck", on: "body" },
    { name: "near arm", shows: "the whole arm on the near side, up to the shoulder", on: "body" },
  ],
};
/** "far hills 0.2: pale mountains" or "claw on arm: three talons", one per line and back to front. */
export const parseLayers = (text: string, kind: SpriteKind): LayerPlan[] => {
  const seen = new Set<string>();
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.map((line, i): LayerPlan => {
    const at = line.indexOf(":");
    const head = (at < 0 ? line : line.slice(0, at)).trim(), shows = at < 0 ? "" : line.slice(at + 1).trim();
    const by = kind === "background" ? /^(.*?)\s+(\d*[.,]?\d+)$/.exec(head) : null;
    const on = kind === "boss" ? /^(.*?)\s+on\s+(.+)$/i.exec(head) : null;
    let name = ((by ?? on)?.[1] ?? head).trim().slice(0, 40) || `layer ${i + 1}`;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${name.replace(/ \d+$/, "")} ${n}`;
    seen.add(name.toLowerCase());
    return {
      name, shows, ...(on ? { on: on[2].trim() } : {}),
      /* those without a number are spread from still to near */
      ...(kind === "background" ? { scroll: by ? Math.min(4, Number(by[2].replace(",", "."))) : Math.round((i / Math.max(1, lines.length)) * 100) / 100 } : {}),
    };
  });
};
export const layerLines = (plans: readonly LayerPlan[]): string => plans.map((p) => `${p.name}${p.scroll === undefined ? "" : ` ${p.scroll}`}${p.on ? ` on ${p.on}` : ""}${p.shows ? `: ${p.shows}` : ""}`).join("\n");

/** Canvas that fits a kind in a project's scale. */
export const usualSize = (kind: SpriteKind, project?: { figure: number; tile: number }): [number, number] => {
  const figure = project?.figure || 26;
  const tile = project?.tile || 16;
  const round = (n: number) => Math.ceil(n / 8) * 8;
  switch (kind) {
    case "character": return [round(figure * 1.4), round(figure * 1.4)];
    case "creature": return [round(figure * 1.4), round(figure * 1.2)];
    case "tile": return [tile, tile];
    case "prop": return [round(figure * 1.4), round(figure * 1.4)];
    case "effect": case "interface": return [32, 32];
    case "outfit": return [round(figure * 1.4), round(figure * 1.4)];
    case "background": return [320, 180];
    case "boss": return [Math.min(256, round(figure * 5)), Math.min(256, round(figure * 4))];
    default: return [Math.max(16, tile), Math.max(16, tile)];
  }
};
