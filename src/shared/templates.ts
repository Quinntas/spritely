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

export const planFrames = (plan: Pick<Plan, "clips">): number => Math.max(1, plan.clips.reduce((n, c) => n + c.frames.length, 0));

/** The plan a kind of sprite usually has. */
export const usualPlan = (kind: SpriteKind): string =>
  ({ character: "idle-walk", creature: "creature", effect: "loop4", tile: "tile", item: "single", prop: "single" })[kind];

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
    case "effect": return [32, 32];
    default: return [Math.max(16, tile), Math.max(16, tile)];
  }
};
