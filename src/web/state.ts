/** What the whole app knows, kept current by the server's event stream. */
import { createMemo, createRoot, createSignal, createStore } from "solid-js";
import { type DocWire, fromWire, type SpriteDoc } from "../shared/doc.ts";
import type { ModelInfo } from "../shared/models.ts";
import { modelLabel, PROVIDER_MODELS } from "../shared/models.ts";
import { Painter } from "../shared/script.ts";
import { type Looked, lookOf } from "../shared/look.ts";
import type { Credential, Job, LiveState, ModelChoice, Project, Reference, ServerEvent, SpriteMeta } from "../shared/types.ts";
import { ApiError, get, post } from "./api.ts";

interface State {
  ready: boolean;
  offline: boolean;
  projects: Project[];
  projectId: string;
  sprites: Record<string, SpriteMeta>;
  jobs: Record<string, Job>;
  references: Reference[];
  credentials: Credential[];
  /** Counts up whenever takes of a sprite change. */
  takes: Record<string, number>;
  /** Counts up when a cached drawing was replaced. */
  docs: Record<string, number>;
  live: Record<string, number>;
}

export const [state, setState] = createStore<State>({
  ready: false, offline: false, projects: [], projectId: "", sprites: {}, jobs: {}, references: [], credentials: [], takes: {}, docs: {}, live: {},
});

export const { project, sprites, jobs, folders, activeJobs } = createRoot(() => {
  const { compare } = new Intl.Collator(undefined, { numeric: true });
  const sprites = createMemo(() => Object.values(state.sprites).map((s) => ({ s, folder: s.folder, name: s.name })).sort((a, b) => compare(a.folder, b.folder) || compare(a.name, b.name)).map((x) => x.s));
  const jobs = createMemo(() => Object.values(state.jobs).sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1)));
  return {
    sprites, jobs,
    project: createMemo(() => state.projects.find((p) => p.id === state.projectId)),
    folders: createMemo(() => [...new Set(sprites().map((s) => s.folder).filter(Boolean))]),
    activeJobs: createMemo(() => jobs().filter((j) => ["queued", "running", "waiting"].includes(j.status))),
  };
});

export const byId = <T extends { id: string }>(list: readonly T[]): Record<string, T> => Object.fromEntries(list.map((x) => [x.id, x]));

/* ---- messages ---- */

export interface Toast { id: number; text: string; bad?: boolean; action?: { label: string; run: () => void } }
export const [toasts, setToasts] = createSignal<Toast[]>([]);
let toastId = 0;
export const toast = (text: string, more: Partial<Toast> = {}): void => {
  const id = ++toastId;
  setToasts((list) => [...list.slice(-2), { id, text, ...more }]);
  setTimeout(() => dropToast(id), more.bad || more.action ? 9000 : 4000);
};
export const dropToast = (id: number) => setToasts((list) => list.filter((t) => t.id !== id));
/** Runs something and shows why it failed. */
export const attempt = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
  try { return await work(); } catch (error) {
    toast(error instanceof Error ? error.message : String(error), { bad: true });
    return undefined;
  }
};

/* ---- loading ---- */

export const openProject = async (id: string): Promise<void> => {
  const data = await get<{ project: Project; sprites: SpriteMeta[]; jobs: Job[]; references: Reference[] }>(`/projects/${id}`);
  localStorage.setItem("project", id);
  setState((s) => {
    s.projectId = id;
    s.sprites = byId(data.sprites);
    s.jobs = byId(data.jobs);
    s.references = data.references;
  });
  putProject(data.project);
};

const load = async (): Promise<void> => {
  const data = await get<{ projects: Project[]; credentials: Credential[] }>("/state");
  setState((s) => { s.projects = data.projects; s.credentials = data.credentials; });
  const last = localStorage.getItem("project");
  await openProject((data.projects.find((p) => p.id === last) ?? data.projects[0]).id);
  setState((s) => { s.ready = true; s.offline = false; });
};

export const connect = (): void => {
  const stream = new EventSource("/api/events");
  stream.onopen = () => void load().catch((error) => toast(error instanceof ApiError ? error.message : String(error), { bad: true }));
  stream.onerror = () => setState((s) => { s.offline = true; });
  stream.onmessage = (message) => receive(JSON.parse(message.data));
};

/** Writes only what differs, so only what shows it is redrawn. */
const refresh = (target: Record<string, unknown> | undefined, source: object): boolean => {
  if (!target) return false;
  for (const key of Object.keys(target)) if (!(key in source)) delete target[key];
  for (const [key, value] of Object.entries(source))
    if (target[key] !== value && (typeof value !== "object" || JSON.stringify(target[key]) !== JSON.stringify(value))) target[key] = value;
  return true;
};
export const putProject = (p: Project) => setState((s) => { if (!refresh(s.projects.find((x) => x.id === p.id) as never, p)) s.projects.push(p); });

const receive = (event: ServerEvent): void => {
  switch (event.type) {
    case "live": return liveText(event.jobId, event.at, event.text);
    case "live-reset": return void liveLoad(event.jobId);
    case "credentials":
      return void get<{ credentials: Credential[] }>("/state").then((d) => setState((s) => { s.credentials = d.credentials; }));
    case "project": return putProject(event.project);
    case "references":
      if (event.projectId === state.projectId) void get<{ references: Reference[] }>(`/projects/${event.projectId}`).then((d) => setState((s) => { if (s.projectId === event.projectId) s.references = d.references; })).catch(() => {});
      return;
    case "project-removed": {
      /* somebody else may have deleted what is open here */
      setState((s) => { s.projects = s.projects.filter((p) => p.id !== event.id); });
      if (event.id === state.projectId) void load().catch(() => {});
      return;
    }
  }
  setState((s) => {
    switch (event.type) {
      case "job": if (event.job.projectId === s.projectId) { if (!refresh(s.jobs[event.job.id] as never, event.job)) s.jobs[event.job.id] = event.job; } break;
      case "sprite": if (event.sprite.projectId === s.projectId) { if (!refresh(s.sprites[event.sprite.id] as never, event.sprite)) s.sprites[event.sprite.id] = event.sprite; } break;
      case "sprite-removed": delete s.sprites[event.id]; break;
      case "take": s.takes[event.spriteId] = (s.takes[event.spriteId] ?? 0) + 1; break;
    }
  });
};

/* ---- drawings: fetched in bulk when something shows them ---- */

const cache = new Map<string, { rev: number; doc: SpriteDoc }>();
let wanted = new Set<string>();
let asking = false;

/** The drawing of a sprite if it is here; follows changes. */
export const docOf = (id: string): SpriteDoc | undefined => { state.docs[id]; return cache.get(id)?.doc; };
export const keepDoc = (id: string, rev: number, doc: SpriteDoc): void => {
  cache.set(id, { rev, doc });
  setState((s) => { s.docs[id] = (s.docs[id] ?? 0) + 1; });
};
export const needDoc = (id: string, rev: number): void => {
  if (cache.get(id)?.rev === rev) return;
  wanted.add(id);
  if (asking) return;
  asking = true;
  setTimeout(async () => {
    const ids = [...wanted];
    wanted = new Set();
    asking = false;
    try {
      const found = await post<Record<string, { rev: number; doc: DocWire }>>("/docs", { ids });
      setState((s) => {
        for (const [key, v] of Object.entries(found)) {
          cache.set(key, { rev: v.rev, doc: fromWire(v.doc) });
          s.docs[key] = (s.docs[key] ?? 0) + 1;
        }
      });
    } catch { /* asked again when it is next shown */ }
  }, 12);
};

/* ---- drawings while a model writes them ---- */

interface Live { painter?: Painter; length: number; phase: string; users: number; loading: boolean; queue: { at: number; text: string }[] }
const lives = new Map<string, Live>();
const dirty = new Set<string>();
const touch = (id: string) => {
  if (!dirty.size) requestAnimationFrame(() => {
    setState((s) => { for (const key of dirty) s.live[key] = (s.live[key] ?? 0) + 1; });
    dirty.clear();
  });
  dirty.add(id);
};

/** The look one sprite is drawn in: the project's, or its own over that. */
export const lookFor = (sprite?: string): Looked | undefined => { const p = project(); return p && lookOf(p, sprite ? state.sprites[sprite]?.look : undefined); };

const liveLoad = async (id: string): Promise<void> => {
  const live = lives.get(id);
  if (!live || live.loading) return;
  live.loading = true;
  live.queue = [];
  const found = await get<LiveState | null>(`/jobs/${id}/live`).catch(() => null);
  live.loading = false;
  if (!found || lives.get(id) !== live) return;
  const p = lookFor(state.jobs[id]?.spriteId);
  live.painter = new Painter(fromWire(found.base), { ramps: p?.palette ?? [], lock: p?.lock, grow: found.grow, ...(found.editable ? { editable: new Set(found.editable) } : {}) });
  live.painter.feed(found.text);
  live.length = found.text.length;
  live.phase = found.phase;
  const waiting = live.queue;
  live.queue = [];
  for (const q of waiting) liveText(id, q.at, q.text);
  touch(id);
};

const liveText = (id: string, at: number, text: string): void => {
  const live = lives.get(id);
  if (!live) return;
  if (live.loading) { live.queue.push({ at, text }); return; }
  if (!live.painter || at > live.length) return void liveLoad(id);
  const fresh = text.slice(live.length - at);
  if (!fresh) return;
  live.painter.feed(fresh);
  live.length += fresh.length;
  touch(id);
};

/** Follows a running job until the returned function is called. */
export const followLive = (id: string): (() => void) => {
  const live: Live = lives.get(id) ?? { length: 0, phase: "", users: 0, loading: false, queue: [] };
  live.users++;
  lives.set(id, live);
  if (live.users === 1) void liveLoad(id);
  return () => { if (--live.users === 0) lives.delete(id); };
};
export const liveOf = (id: string): { doc: SpriteDoc; frame: number; phase: string; tick: number } | undefined => {
  const tick = state.live[id] ?? 0;
  const live = lives.get(id);
  return live?.painter ? { doc: live.painter.doc, frame: live.painter.frame, phase: live.phase, tick } : undefined;
};

/* ---- models ---- */

export const modelsOf = (credential: Credential): readonly ModelInfo[] => (credential.models.length ? credential.models : PROVIDER_MODELS[credential.provider]);
export const nameOfModel = (credential: Credential, id: string): string =>
  credential.models.find((m) => m.id === id)?.label ?? modelLabel(credential.provider, id);
export const defaultChoice = (): ModelChoice | undefined => {
  const c = state.credentials.find((x) => x.isDefault) ?? state.credentials[0];
  return c ? { credentialId: c.id, model: c.model, ...(c.effort ? { effort: c.effort } : {}) } : undefined;
};
interface Picked { list: ModelChoice[]; /** The default connection at that time. */ beside?: string }
const readChoices = (): Picked => {
  try { const kept = JSON.parse(localStorage.getItem("choices") ?? "[]"); return Array.isArray(kept) ? { list: kept } : kept; } catch { return { list: [] }; }
};
const [picked, setPicked] = createSignal<Picked>(readChoices());
/** The models every request goes to: those used last, as long as they are connected and no other default was made since. */
export const choices = createRoot(() => createMemo((): ModelChoice[] => {
  const there = picked().beside === defaultChoice()?.credentialId ? picked().list.filter((c) => state.credentials.some((x) => x.id === c.credentialId)) : [];
  if (there.length) return there;
  const first = defaultChoice();
  return first ? [first] : [];
}));
export const setChoices = (list: ModelChoice[]): void => {
  const next: Picked = { list, beside: defaultChoice()?.credentialId };
  setPicked(next);
  localStorage.setItem("choices", JSON.stringify(next));
};
