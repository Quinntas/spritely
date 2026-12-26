/** Remarks made on the page and not sent yet. */
import { createEffect, createRoot, createSignal, untrack } from "solid-js";
import type { Remark } from "../shared/remarks.ts";
import type { Job, Project } from "../shared/types.ts";
import { patch, post } from "./api.ts";
import { attempt, choices, project, putProject, state, toast } from "./state.ts";
import { sessionIfOpen } from "./session.ts";

export type Scope = "all" | "clip" | "frame";
export interface Note extends Remark { sprite: string; take?: string; scope: Scope }

export const [notes, setNotesRaw] = createSignal<Note[]>([]);
const key = () => `remarks:${state.projectId}`;
export const setNotes = (list: Note[]): void => {
  setNotesRaw(list);
  try {
    if (list.length) localStorage.setItem(key(), JSON.stringify(list));
    else localStorage.removeItem(key());
  } catch { /* no room to keep them over a reload; they can still be sent */ }
};
createRoot(() => createEffect(() => (state.ready ? state.projectId : ""), (id) => {
  if (!id) return;
  try { setNotesRaw(untrack(() => (JSON.parse(localStorage.getItem(key()) ?? "[]") as Note[]).filter((n) => state.sprites[n.sprite]))); } catch { setNotesRaw([]); }
}));

export const remember = (rule: string) => attempt(async () => {
  const rules = project()?.rules ?? [];
  if (!rules.includes(rule)) putProject(await patch<Project>(`/projects/${state.projectId}`, { rules: [...rules, rule] }));
});

/** Every sprite gets its remarks as one request. */
export const sendNotes = (list: readonly Note[]) => attempt(async () => {
  if (!choices().length) throw new Error("Connect a model first, under Project, Models");
  const groups = new Map<string, Note[]>();
  for (const n of list) { const k = `${n.sprite}|${n.take ?? ""}`; groups.set(k, [...(groups.get(k) ?? []), n]); }
  let started = 0;
  for (const group of groups.values()) {
    const [{ sprite, take }] = group;
    const session = sessionIfOpen(sprite);
    await session?.editor.save();
    const made = await post<Job[]>("/jobs", {
      ids: [sprite], kind: "edit", choices: choices(), variants: 1,
      params: { instructions: "", passes: 1, ...(take ? { takeId: take } : {}), remarks: group.map(({ sprite: _s, take: _t, scope: _c, ...r }) => r) },
    });
    started += made.length;
    session?.follow(made);
    setNotes(untrack(notes).filter((n) => !group.includes(n)));
  }
  toast(started > 1 ? `${started} drawings started. They arrive as takes to choose from.` : "On it. The result comes as a take you can keep or turn down.");
  return true;
});
