/** Open sprites. Each keeps its undo steps, its takes and its place while one looks at another. */
import { createEffect, createMemo, createRoot, createSignal, flush, runWithOwner, untrack } from "solid-js";
import { fromWire, type SpriteDoc } from "../shared/doc.ts";
import type { Job, JobParams, SpriteFull, Take } from "../shared/types.ts";
import { get, patch, post } from "./api.ts";
import { go, route } from "./route.ts";
import { activeJobs, attempt, choices, followLive, liveOf, state, toast, toasts } from "./state.ts";
import { createEditor, type EditorState } from "./ui/editor-state.ts";
import { openDock } from "./ui/tools.ts";

const createTakes = (e: EditorState) => {
  const [takes, setTakes] = createSignal<Take[]>([]);
  createEffect(() => state.takes[e.id] ?? 0, () => { void get<Take[]>(`/sprites/${e.id}/takes`).then(setTakes).catch(() => {}); });
  const docs = new Map<string, SpriteDoc>();
  const docOf = (t: Take): SpriteDoc => { let d = docs.get(t.id); if (!d) { d = fromWire(t.doc); docs.set(t.id, d); } return d; };
  return {
    takes, docOf,
    use: (t: Take) => attempt(async () => { await e.save(); e.replaced(await post<SpriteFull>(`/takes/${t.id}/use`)); }),
    turnDown: (t: Take, remark: string) => attempt(async () => { await patch(`/takes/${t.id}`, { status: "rejected", remark }); if (e.peek()?.id === t.id) e.setPeek(undefined); }),
    reopen: (t: Take) => attempt(() => patch(`/takes/${t.id}`, { status: "open" })),
    /** Lays a take over the drawing to look at it. */
    look: (t: Take) => e.setPeek({ id: t.id, label: t.label, doc: docOf(t) }),
  };
};
export type Takes = ReturnType<typeof createTakes>;

/** What every request of this sprite uses. */
const createAsk = (e: EditorState, follow: (jobs: Job[]) => void) => {
  const [variants, setVariants] = createSignal(1);
  const [passes, setPasses] = createSignal(1);
  const [references, setReferences] = createSignal<string[]>([]);
  const [take, setTake] = createSignal<Take | undefined>(undefined);
  const send = (kind: Job["kind"], params: Partial<JobParams>): Promise<unknown> => attempt(async () => {
    if (!choices().length) throw new Error("Connect a model first, under Project, Models");
    const made = await e.ask({ kind, choices: choices(), variants: variants(), params: { instructions: "", passes: passes(), referenceIds: references(), ...(take() ? { takeId: take()!.id } : {}), ...params } });
    follow(made);
    openDock("takes");
    return made;
  });
  return { variants, setVariants, passes, setPasses, references, setReferences, take, setTake, send };
};
export type Ask = ReturnType<typeof createAsk>;

const createSession = (id: string, dispose: () => void) => {
  const editor = createEditor(id);
  const takes = createTakes(editor);
  const [watching, setWatching] = createSignal("");
  const [comparing, setComparing] = createSignal(false);
  const awaited = new Set<string>();
  /** Shows a request while it is drawn, and what came of it. */
  const follow = (jobs: Job[]) => { for (const j of jobs) awaited.add(j.id); if (jobs[0]) { editor.setPeek(undefined); setWatching(jobs[0].id); } };
  const running = createMemo(() => activeJobs().filter((j) => j.spriteId === id && j.status === "running"));
  /* an empty canvas shows by itself what is being drawn for it */
  const watched = createMemo(() => running().find((j) => j.id === watching())?.id ?? (editor.blank() ? running()[0]?.id : undefined));
  createEffect(watched, (job) => (job ? followLive(job) : undefined));
  createEffect(takes.takes, (list) => untrack(() => {
    const done = list.find((t) => t.status === "open" && t.jobId && awaited.has(t.jobId));
    if (!done) return;
    awaited.delete(done.jobId!);
    queueMicrotask(() => { if (!editor.drawing && editor.saving() === "saved" && !editor.peek()) takes.look(done); else openDock("takes"); });
  }));
  return {
    id, editor, takes, ask: createAsk(editor, follow), follow, watched, setWatching, comparing, setComparing,
    live: () => { const job = watched(); return job ? liveOf(job) : undefined; },
    dispose,
  };
};
export type Session = ReturnType<typeof createSession>;
/** Says why nothing can be drawn right now. */
export const sayBusy = (s: Session): void => {
  const text = s.live() ? "The model is drawing here. Press Esc to go back to your drawing." : s.editor.peek() ? "This is a take. Keep it to draw on it, or press Esc to go back to your drawing." : "";
  if (text && !toasts().some((t) => t.text === text)) toast(text);
};

/* ---- tabs ---- */

const PLACES = ["look", "files", "queue", "models"];
/** Sprites by id, and the pages that are open. */
export const [tabs, setTabsRaw] = createSignal<string[]>([]);
const open = new Map<string, Session>();
let owner = "";

export const hashOf = (tab: string) => (PLACES.includes(tab) ? `#/${tab}` : `#/s/${tab}`);
export const here = (): string => (route().page === "sprite" ? route().id : route().page === "sprites" ? "" : route().page);
/* the list as last written, which the signal shows a moment later */
let known: string[] = [];
const setTabs = (list: string[]) => {
  known = list;
  setTabsRaw(list);
  if (owner) localStorage.setItem(`tabs:${owner}`, JSON.stringify(list));
};

export const sessionIfOpen = (id: string): Session | undefined => open.get(id);
export const sessionOf = (id: string): Session => {
  let s = open.get(id);
  if (!s) { s = runWithOwner(null, () => createRoot((dispose) => createSession(id, dispose))); open.set(id, s); }
  return s;
};
/** The sprite in front. */
export const current = (): Session | undefined => (route().page === "sprite" && state.ready ? sessionOf(route().id) : undefined);

/** Writes down every open drawing. */
export const saveAll = () => Promise.all([...open.values()].map((s) => s.editor.save()));

export const closeTab = (tab: string): void => {
  const list = known;
  const at = list.indexOf(tab);
  if (at < 0) return;
  setTabs(list.filter((t) => t !== tab));
  if (here() === tab) { const next = list[at + 1] ?? list[at - 1]; go(next ? hashOf(next) : "#/"); flush(); }
  open.get(tab)?.dispose();
  open.delete(tab);
};

createRoot(() => {
  /* every project has its own open sprites */
  createEffect(() => (state.ready ? state.projectId : ""), (id) => untrack(() => {
    if (!id || id === owner) return;
    const moved = owner !== "";
    /* at the start the page may have opened its sprite already */
    if (moved) { for (const s of open.values()) s.dispose(); open.clear(); }
    owner = id;
    let saved: string[] = [];
    try { saved = JSON.parse(localStorage.getItem(`tabs:${id}`) ?? "[]"); } catch { /* none */ }
    const front = here();
    /* the folder that was open belongs to the other project */
    if (moved && route().page === "files") go("#/files");
    if (route().page === "sprite" && !state.sprites[front]) { if (!moved) toast("That sprite isn't in this project"); go("#/"); }
    setTabs([...new Set([...saved, front])].filter((t) => PLACES.includes(t) || state.sprites[t]));
  }));
  createEffect(() => [here(), state.ready] as const, ([tab, ready]) => untrack(() => { if (ready && owner && tab && !known.includes(tab) && (PLACES.includes(tab) || state.sprites[tab])) setTabs([...known, tab]); }));
  createEffect(() => (state.ready ? tabs().filter((t) => !PLACES.includes(t) && !state.sprites[t]) : []), (gone) => { for (const t of gone) untrack(() => closeTab(t)); });
});
