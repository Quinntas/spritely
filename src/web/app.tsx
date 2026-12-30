import { createEffect, createMemo, createSignal, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { closeDialog, dialog, menus, onKey, projectEntries } from "./commands.tsx";
import { go, route } from "./route.ts";
import { closeTab, current, hashOf, here, sessionOf, tabs } from "./session.ts";
import { activeJobs, state } from "./state.ts";
import { marking, setMarking } from "./surfaces.ts";
import { cursor, stage, zoomNow } from "./ui/canvas.tsx";
import { nameOf } from "./ui/colorbar.tsx";
import { Editor } from "./ui/editor.tsx";
import type { IconName } from "./ui/icons.tsx";
import { Files } from "./ui/files.tsx";
import { Library } from "./ui/library.tsx";
import { Look } from "./ui/look.tsx";
import { chooseModel, Marking, modelName, waitingNotes } from "./ui/marking.tsx";
import { Models } from "./ui/models.tsx";
import { ProjectButton } from "./ui/project.tsx";
import { Icon, IconButton, plural, Toasts } from "./ui/parts.tsx";
import { closePopup, menuAt, popup, PopupHost, setPopup } from "./ui/popup.tsx";
import { Queue } from "./ui/queue.tsx";

const PLACES: Record<string, { label: string; icon: IconName }> = { look: { label: "Look", icon: "palette" }, files: { label: "Files", icon: "folder" }, queue: { label: "Queue", icon: "queue" }, models: { label: "Models", icon: "model" } };

const MenuBar = () => {
  let bar!: HTMLElement;
  const open = (label: string) => {
    const at = bar.querySelector(`[data-menu="${label}"]`)!.getBoundingClientRect();
    setPopup({ x: at.left, y: at.bottom, items: untrack(menus).find((m) => m.label === label)!.items, from: label });
  };
  onSettled(() => {
    const step = (e: Event) => { const list = untrack(menus).map((m) => m.label); const at = list.indexOf(untrack(popup)?.from ?? ""); if (at >= 0) open(list[(at + (e as CustomEvent<number>).detail + list.length) % list.length]); };
    addEventListener("menu-step", step);
    return () => removeEventListener("menu-step", step);
  });
  const all = (e: MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setPopup({ x: r.left, y: r.bottom, items: untrack(menus).flatMap((m) => {
    /* a small screen lists only what can be done here */
    const items = m.items.filter((i) => typeof i === "object" && !("off" in i && i.off));
    return items.length ? [{ title: m.label }, ...items] : [];
  }) }); };
  return (
    <header class="menubar" ref={(el) => { bar = el; }}>
      <img src="/icon.svg" width="18" height="18" alt="" />
      <button type="button" class="menus phone-only" aria-label="Menu" onClick={(e) => (popup() ? closePopup() : all(e))}><Icon name="menu" /></button>
      <ProjectButton entries={() => untrack(projectEntries)} />
      <nav class="menus wide-only" role="menubar" aria-label="Menu">
        <For each={menus().map((m) => m.label)}>
          {(label) => (
            <button type="button" role="menuitem" data-menu={label} aria-haspopup="menu" aria-expanded={popup()?.from === label ? "true" : "false"}
              onPointerDown={(e) => { if (e.button) return; if (popup()?.from === label) closePopup(); else open(label); }} onClick={(e) => { if (!e.detail) open(label); }} onPointerEnter={(e) => { if (popup()?.from && popup()?.from !== label && e.pointerType === "mouse") open(label); }}>{label}</button>
          )}
        </For>
      </nav>
      <span class="spacer" />
      <button type="button" class="flat" title="The model that draws" onClick={chooseModel}><Icon name="model" /><span class="wide-only">{modelName()}</span></button>
      <button type="button" class={["remark-button", { on: marking() }]} aria-pressed={marking() ? "true" : "false"} title="Point or draw on anything to tell the model what to fix (R)" onClick={() => setMarking(!marking())}><Icon name="remark" /><span>Remarks</span><Show when={waitingNotes()}><span class="count">{waitingNotes()}</span></Show></button>
    </header>
  );
};

const Tabs = () => {
  let el!: HTMLElement;
  createEffect(() => [here(), tabs().length] as const, () => { requestAnimationFrame(() => el?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" })); });
  return (
    <nav class="tabs" aria-label="Open sprites" ref={(n) => { el = n; }}>
      <a href="#/" class="tab" aria-current={here() === "" ? "page" : undefined}><Icon name="home" /> Sprites</a>
      <For each={tabs()}>
        {(t) => (
          <span class={["tab", { on: here() === t }]} aria-current={here() === t ? "page" : undefined} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t); } }}
            onContextMenu={(e) => menuAt(e, [{ label: "Close", run: () => closeTab(t) }, { label: "Close the others", run: () => { for (const x of untrack(tabs)) if (x !== t) closeTab(x); } }])}>
            <a href={hashOf(t)} draggable="false"><Show when={PLACES[t]} fallback={<>{state.sprites[t]?.name}<Show when={state.sprites[t]?.openTakes}><span class="count">{state.sprites[t]?.openTakes}</span></Show></>}>{(p) => <><Icon name={p().icon} /> {p().label}</>}</Show></a>
            <IconButton icon="close" label={`Close ${PLACES[t]?.label ?? state.sprites[t]?.name ?? ""}`} onClick={() => closeTab(t)} />
          </span>
        )}
      </For>
    </nav>
  );
};

const StatusBar = () => {
  const e = () => current()?.editor;
  const waiting = createMemo(() => activeJobs().filter((j) => j.status === "waiting").length);
  const running = createMemo(() => activeJobs().filter((j) => j.status === "running").length);
  const chosen = createMemo(() => { const s = e()?.selection(); return s ? `${s.w}×${s.h}` : ""; });
  return (
    <footer class="status">
      <Show when={e()?.shown()} fallback={<span class="muted">{state.ready ? plural(Object.keys(state.sprites).length, "sprite") : ""}</span>}>
        {(d) => (
          <>
            <span class="place">{cursor() ? `${cursor()![0]}, ${cursor()![1]}` : "–"}</span>
            <span class="under"><Show when={cursor() && e()!.colorAt(...cursor()!)}>{(hex) => <><i style={{ background: hex() }} />{nameOf(hex(), e()!.id)}</>}</Show></span>
            <Show when={chosen()}><span>Selected {chosen()}</span></Show>
            <span class="wide-only">Frame {e()!.frame()} / {d().frames.length - 1}{e()!.clip() ? `, ${e()!.clip()!.name}` : ""}</span>
            <span class="muted">{e()!.saving() === "failed" ? "Not saved, trying again" : e()!.saving() === "waiting" ? "Saving…" : "Saved"}</span>
            <span class="spacer" />
            <IconButton icon="zoom" label="Fit (0)" onClick={() => stage.fit()} />
            <select aria-label="Zoom" value={String(zoomNow())} onChange={(ev) => { stage.zoomTo(Number(ev.currentTarget.value) / 100); ev.currentTarget.blur(); }}>
              <Show when={![1, 2, 4, 8, 16, 32].includes(zoomNow() / 100)}><option value={zoomNow()} selected>{zoomNow()}%</option></Show>
              <For each={[1, 2, 4, 8, 16, 32]}>{(z) => <option value={z * 100} selected={zoomNow() === z * 100}>{z * 100}%</option>}</For>
            </select>
          </>
        )}
      </Show>
      <Show when={!e()}><span class="spacer" /></Show>
      <Show when={state.offline}><span class="tag red">Server is off</span></Show>
      <Show when={activeJobs().length}><button type="button" class={["flat", { amber: waiting() > 0 }]} onClick={() => go("#/queue")}><Show when={running()}><span class="pulse" /></Show>{running() ? `${running()} drawing` : ""}{activeJobs().length > running() ? `${running() ? ", " : ""}${waiting() ? `${waiting()} waiting` : `${activeJobs().length - running()} in line`}` : ""}</button></Show>
    </footer>
  );
};

export const App = () => {
  onSettled(() => {
    addEventListener("keydown", onKey);
    /* a button pressed with the mouse doesn't keep the keys to itself; a field that was being written in ends first */
    const quiet = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.("button, a, .canvas, .cel") || (e.target as Element).closest?.("dialog")) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.matches("input, textarea, select")) active.blur();
      e.preventDefault();
    };
    addEventListener("mousedown", quiet);
    return () => { removeEventListener("keydown", onKey); removeEventListener("mousedown", quiet); };
  });
  return (
    <>
      <div class="shell">
        <MenuBar />
        <Tabs />
        <Show when={state.ready} fallback={<div class="page empty muted">{state.offline ? "Spritely's server isn't answering." : ""}</div>}>
          <Switch>
            <Match when={route().page === "sprite" && route().id} keyed>{(id) => <Editor session={sessionOf(id as string)} />}</Match>
            <Match when={route().page === "look"}><Look /></Match>
            <Match when={route().page === "files"}><Files path={route().id} /></Match>
            <Match when={route().page === "queue"}><Queue /></Match>
            <Match when={route().page === "models"}><Models /></Match>
            <Match when={route().page === "sprites"}><Library /></Match>
          </Switch>
        </Show>
        <StatusBar />
      </div>
      <PopupHost />
      <Show when={dialog()} keyed>{(d) => d(closeDialog)}</Show>
      <Marking />
      <Toasts />
    </>
  );
};
