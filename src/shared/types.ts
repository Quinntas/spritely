/** What travels between server and browser. */
import type { Finding, SpriteKind } from "./checks.ts";
import type { DocWire, LoopMode } from "./doc.ts";
import type { OwnLook } from "./look.ts";
import type { Effort, ModelInfo, ProviderId } from "./models.ts";
import type { Ramp } from "./palette.ts";
import type { Remark } from "./remarks.ts";
import type { SheetLayout } from "./sheet.ts";

export interface Project {
  id: string;
  name: string;
  /** How everything looks; goes into every request. */
  style: string;
  /** Short remarks kept from earlier rounds. */
  rules: string[];
  palette: Ramp[];
  lock: boolean;
  /** Pixels per block. */
  tile: number;
  /** Height of people in pixels, 0 for none. */
  figure: number;
  /** The game's own folder on this computer, "" when none was chosen. */
  folder: string;
  /** Where everything is written: relative to `folder` when it lies inside, otherwise a full path. */
  exportDir: string;
  /** Folders of the library that are written somewhere else, by their path in the library. */
  exportDirs: Record<string, string>;
  createdAt: number;
}

export type SpriteStatus = "draft" | "approved";

export interface SpriteMeta {
  id: string;
  projectId: string;
  name: string;
  folder: string;
  kind: SpriteKind;
  status: SpriteStatus;
  /** Shown to models as an example of the look. */
  example: boolean;
  brief: string;
  /** Where it goes its own way instead of the project's. */
  look?: OwnLook;
  w: number;
  h: number;
  frames: number;
  rev: number;
  updatedAt: number;
  /** Takes nobody decided on yet. */
  openTakes: number;
  findings: number;
}

export interface SpriteFull extends SpriteMeta { doc: DocWire }

export type JobKind = "draw" | "edit" | "animate" | "inbetween" | "fix";
export type JobStatus = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled";

export interface ModelChoice { credentialId: string; model: string; effort?: Effort }

export interface JobParams {
  instructions: string;
  /** Plan of the frames to draw (`draw`), or the clip to add (`animate`). */
  clips?: { name: string; loop: LoopMode; ms: number; frames: string[] }[];
  /** Frames to change (`edit`, `fix`). */
  frames?: number[];
  /** Between which frames, and how many (`inbetween`). */
  between?: { from: number; to: number; count: number };
  /** Start from this take instead of the sprite. */
  takeId?: string;
  /** Times the model looks at its own drawing and corrects it. */
  passes: number;
  referenceIds?: string[];
  /** Only this layer, by its name. */
  layer?: string;
  /** Outfits: who puts it on the other frames. A program does it at once and free; a model then corrects each frame. */
  fit?: "program" | "model";
  /** Places marked on the picture, with what is wrong there. */
  remarks?: Remark[];
}

export interface Job {
  id: string;
  projectId: string;
  spriteId: string;
  spriteName: string;
  kind: JobKind;
  params: JobParams;
  choice: ModelChoice;
  modelLabel: string;
  status: JobStatus;
  error?: string;
  /** When a waiting job tries again. */
  retryAt?: number;
  createdAt: number;
  /** When the run that goes on now began. */
  startedAt?: number;
  /** Time spent drawing in the runs before it, in milliseconds; waiting doesn't count. */
  worked?: number;
  endedAt?: number;
  /** Pictures it may have painted for it, at most; left out where nobody paints. */
  pictures?: number;
  takeId?: string;
}
/** How long a drawing has been worked on, without the time it waited. */
export const workedFor = (job: Pick<Job, "worked" | "startedAt" | "endedAt">, now = Date.now()): number =>
  (job.worked ?? 0) + (job.startedAt ? Math.max(0, (job.endedAt ?? now) - job.startedAt) : 0);

export interface Take {
  id: string;
  spriteId: string;
  jobId?: string;
  label: string;
  note: string;
  status: "open" | "used" | "rejected";
  remark: string;
  createdAt: number;
  doc: DocWire;
  findings: Finding[];
}

export interface Reference { id: string; projectId: string; name: string; note: string; always: boolean; w: number; h: number }

export interface Credential {
  id: string;
  provider: ProviderId;
  label: string;
  baseUrl?: string;
  model: string;
  effort?: Effort;
  /** Drawings it works on at the same time; in Sprite Forge this counts for each agent. */
  parallel: number;
  isDefault: boolean;
  /** Read from the account; empty until then. */
  models: ModelInfo[];
  needsReconnect?: boolean;
}

export type AgentId = "codex" | "agy" | "claude";
export type AgentState = "ready" | "signed-out" | "missing";
/** What this computer has for Sprite Forge. */
export interface ForgeStatus {
  agents: {
    id: AgentId; label: string; state: AgentState;
    /** It uses a subscription, not a key that is billed by use. */
    plan: boolean;
    /** What to type when it is signed out. */
    signIn: string;
    /** It has no pictures left until then. */
    outUntil?: number;
  }[];
  python: boolean;
  /** Something can draw now. */
  ready: boolean;
  /** Something that can draw now uses a subscription. */
  plan: boolean;
  /** Not offered here at all. */
  off: boolean;
}

export interface ExportOptions {
  sheet: boolean;
  data: boolean;
  frames: boolean;
  gif: boolean;
  text: boolean;
  atlas: boolean;
  layers: boolean;
  layout: SheetLayout;
  gap: number;
  scale: number;
  folders: boolean;
}

/** What lies in one folder of the project on this computer. */
export interface FileList {
  /** Relative to the project's folder, "" for that one itself. */
  path: string;
  folders: { name: string }[];
  files: { name: string; size: number; at: number; picture: boolean }[];
  /** How many names begin with a dot; they aren't listed. */
  hidden: number;
  /** How many more there are than were listed. */
  more: number;
}
/** Folders of the computer, to choose one. */
export interface FolderList { path: string; parent?: string; folders: { name: string; path: string }[] }

export type ServerEvent =
  | { type: "job"; job: Job }
  | { type: "live"; jobId: string; at: number; text: string }
  | { type: "live-reset"; jobId: string }
  | { type: "sprite"; sprite: SpriteMeta }
  | { type: "sprite-removed"; id: string }
  | { type: "take"; spriteId: string }
  | { type: "credentials" }
  | { type: "project"; project: Project }
  | { type: "project-removed"; id: string }
  | { type: "references"; projectId: string };

/** Everything a browser needs to follow a drawing from the middle. */
export interface LiveState {
  base: DocWire;
  text: string;
  editable: number[] | null;
  grow: boolean;
  /** Notes such as "looking at the result". */
  phase: string;
}

export const DEFAULT_EXPORT: ExportOptions = {
  sheet: true, data: true, frames: false, gif: false, text: false, atlas: false, layers: false,
  layout: "clips", gap: 0, scale: 1, folders: true,
};
