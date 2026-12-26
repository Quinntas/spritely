import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { Project } from "../shared/types.ts";
import { post } from "./api.ts";
import { route } from "./route.ts";
import { activeJobs, attempt, openProject, state } from "./state.ts";
import { Editor } from "./ui/editor.tsx";
import { Library } from "./ui/library.tsx";
import { Look } from "./ui/look.tsx";
import { Models } from "./ui/models.tsx";
import { Dialog, Field, Icon, type IconName, Toasts } from "./ui/parts.tsx";
import { Queue } from "./ui/queue.tsx";

const PAGES: { page: string; hash: string; label: string; icon: IconName }[] = [
  { page: "sprites", hash: "#/", label: "Sprites", icon: "grid" },
  { page: "look", hash: "#/look", label: "Look", icon: "palette" },
  { page: "queue", hash: "#/queue", label: "Queue", icon: "queue" },
  { page: "models", hash: "#/models", label: "Models", icon: "model" },
];

const NewProject = (props: { onClose: () => void }) => {
  const [name, setName] = createSignal("");
  const make = () => void attempt(async () => { const p = await post<Project>("/projects", { name: name() }); await openProject(p.id); props.onClose(); location.hash = "#/look"; });
  return (
    <Dialog title="New project" onClose={props.onClose} footer={<button type="button" class="primary" disabled={!name().trim()} onClick={make}>Create</button>}>
      <form onSubmit={(e) => { e.preventDefault(); if (name().trim()) make(); }}><Field label="Name" hint="Each game has its own style, palette and references."><input autofocus value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field></form>
    </Dialog>
  );
};

export const App = () => {
  const [creating, setCreating] = createSignal(false);
  const waiting = createMemo(() => activeJobs().some((j) => j.status === "waiting"));
  return (
    <>
      <div class={["shell", { editing: route().page === "sprite" }]}>
        <header class="topbar">
          <a class="mark" href="#/" aria-label="Spritely"><img src="/icon.svg" width="24" height="24" alt="" /></a>
          <select class="project" aria-label="Project" value={state.projectId} onChange={(e) => {
            const { value } = e.currentTarget;
            if (value === "+") { e.currentTarget.value = state.projectId; setCreating(true); return; }
            void attempt(() => openProject(value)).then(() => { if (route().page === "sprite") location.hash = "#/"; });
          }}>
            <For each={state.projects} keyed={(p) => p.id}>{(p) => <option value={p().id} selected={p().id === state.projectId}>{p().name}</option>}</For>
            <option value="+">New project…</option>
          </select>
          <nav aria-label="Pages">
            <For each={PAGES}>
              {(p) => (
                <a href={p.hash} aria-current={route().page === p.page || (route().page === "sprite" && p.page === "sprites") ? "page" : undefined}>
                  <Icon name={p.icon} /><span>{p.label}</span>
                  <Show when={p.page === "queue" && activeJobs().length}><span class={["count", { amber: waiting() }]}>{activeJobs().length}</span></Show>
                </a>
              )}
            </For>
          </nav>
          <Show when={state.offline}><span class="tag red">Server is off</span></Show>
        </header>
        <Show when={state.ready} fallback={<div class="page empty muted">{state.offline ? "Spritely's server isn't answering." : ""}</div>}>
          <Switch>
            <Match when={route().page === "sprite"}><Show when={route().id} keyed>{(id) => <Editor id={id} />}</Show></Match>
            <Match when={route().page === "look"}><Look /></Match>
            <Match when={route().page === "queue"}><Queue /></Match>
            <Match when={route().page === "models"}><Models /></Match>
            <Match when={route().page === "sprites"}><Library /></Match>
          </Switch>
        </Show>
      </div>
      <Show when={creating()}><NewProject onClose={() => setCreating(false)} /></Show>
      <Toasts />
    </>
  );
};
