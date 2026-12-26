/** An open sprite: colours at the left, tools at the right of the canvas, time below, the model's side panel. */
import { createEffect, For, Match, Show, Switch, untrack } from "solid-js";
import type { Take } from "../../shared/types.ts";
import { patch } from "../api.ts";
import { detailsDialog, exportSprites, show, TOOL_KEYS } from "../commands.tsx";
import type { Session } from "../session.ts";
import { attempt, state } from "../state.ts";
import { marking, setMarking } from "../surfaces.ts";
import { Canvas } from "./canvas.tsx";
import { ColorBar } from "./colorbar.tsx";
import type { IconName } from "./icons.tsx";
import { AskPanel, ChecksPanel, Compare, TakesPanel, turnDownDialog } from "./panels.tsx";
import { Icon, IconButton, Segments } from "./parts.tsx";
import { Player } from "./player.tsx";
import { Playback, Timeline } from "./timeline.tsx";
import { type DockTab, openDock, set, toggle, ui } from "./tools.ts";

/** What the tool in the hand can be set to. */
const ToolOptions = (props: { session: Session }) => {
  const e = untrack(() => props.session.editor);
  const sized = () => ["pencil", "eraser", "line"].includes(ui.tool);
  const draws = () => ["pencil", "eraser", "line", "rect", "ellipse"].includes(ui.tool);
  const flag = (key: Parameters<typeof toggle>[0], label: string) => <label class="check"><input type="checkbox" checked={ui[key]} onChange={() => toggle(key)} /><span>{label}</span></label>;
  return (
    <>
      <strong>{TOOL_KEYS.find((t) => t.tool === ui.tool)?.label}</strong>
      <Show when={sized()}><label class="size">Size <input type="range" min="1" max="16" value={ui.brush} aria-label="Brush size" onInput={(ev) => set({ brush: Number(ev.currentTarget.value) })} /><span>{ui.brush} px</span></label></Show>
      <Show when={ui.tool === "pencil"}>{flag("perfect", "Pixel-perfect")}</Show>
      <Show when={ui.tool === "rect" || ui.tool === "ellipse"}>{flag("filled", "Filled")}</Show>
      <Show when={ui.tool === "fill" || ui.tool === "wand"}>{flag("joined", "Only what touches")}</Show>
      <Show when={draws()}><span class="row symmetry"><IconButton icon="mirror" label="Mirror left and right" pressed={ui.mirrorX} onClick={() => toggle("mirrorX")} /><IconButton icon="mirror" class="up" label="Mirror up and down" pressed={ui.mirrorY} onClick={() => toggle("mirrorY")} /></span></Show>
      <Show when={ui.tool === "anchor"}>
        <Segments label="Point" value={ui.anchor} onChange={(anchor) => set({ anchor })} options={["hand", "shoulder", "grip"].map((v) => ({ value: v, label: v }))} />
        <Show when={e.doc()?.frames[e.frame()]?.anchors[ui.anchor]} fallback={<span class="muted">Click where it is, drag for its direction</span>}><button type="button" onClick={() => e.setAnchor(ui.anchor, undefined)}>Remove</button></Show>
      </Show>
      <Show when={e.selection() && ["select", "lasso", "wand", "move"].includes(ui.tool)}>
        <button type="button" onClick={() => e.turn("across")}>Flip across</button><button type="button" onClick={() => e.turn("down")}>Flip down</button><button type="button" onClick={() => e.fill("")}>Clear</button>
      </Show>
    </>
  );
};

/** What lies over the drawing: a model at work, or a take one looks at. */
const Notice = (props: { session: Session }) => {
  const s = untrack(() => props.session);
  const e = s.editor;
  const take = (): Take | undefined => s.takes.takes().find((t) => t.id === e.peek()?.id);
  return (
    <Show when={s.live()} fallback={
      <Show when={take()}>
        {(t) => (
          <div class="notice">
            <span class="grow">Take by <strong>{t().label}</strong>{t().note ? `: ${t().note}` : ""}</span>
            <button type="button" class="primary" onClick={() => void s.takes.use(t())}>Keep</button>
            <button type="button" aria-pressed={marking() ? "true" : "false"} title="Point at what is still wrong (R)" onClick={() => setMarking(!marking())}><Icon name="remark" /> Remark</button>
            <button type="button" onClick={() => show(turnDownDialog(t(), s))}>Turn down</button>
            <button type="button" onClick={() => e.setPeek(undefined)}>Back to mine</button>
          </div>
        )}
      </Show>
    }>
      {(l) => <div class="notice"><span class="pulse" /><span class="grow"><strong>{state.jobs[s.watched() ?? ""]?.modelLabel}</strong>: {l().phase || "drawing"}</span><Show when={!e.blank()}><button type="button" onClick={() => s.setWatching("")}>Back to mine</button></Show></div>}
    </Show>
  );
};

const DOCK: { tab: DockTab; label: string }[] = [{ tab: "ask", label: "Ask" }, { tab: "takes", label: "Takes" }, { tab: "checks", label: "Checks" }];

export const Editor = (props: { session: Session }) => {
  const s = untrack(() => props.session);
  const e = s.editor;
  const meta = (what: object) => void attempt(() => patch("/sprites", { ids: [e.id], patch: what }));
  const down = (t: Take) => show(turnDownDialog(t, s));
  const badge = (tab: DockTab) => (tab === "takes" ? s.takes.takes().filter((t) => t.status === "open").length : tab === "checks" ? e.findings().length : 0);
  createEffect(() => e.meta()?.kind, (kind) => { if (kind !== "tile" && untrack(() => ui.repeat)) set({ repeat: false }); });
  return (
    <Show when={!e.failed()} fallback={<main class="page empty"><p>{e.failed()}</p><a href="#/">Back to all sprites</a></main>}>
      <main class={["workspace", { "no-colors": !ui.colors, "no-dock": !ui.dock, "no-time": !ui.timeline }]}>
        <div class="context" role="toolbar" aria-label="Tool options">
          <ToolOptions session={s} />
          <span class="spacer" />
          <Show when={e.meta()?.kind === "tile"}><label class="check"><input type="checkbox" checked={ui.repeat} onChange={() => toggle("repeat")} /><span>Repeat</span></label></Show>
          <button type="button" class="flat" onClick={() => detailsDialog(s)} disabled={!e.doc() || !!e.peek()} title="Name, size and ground line (Ctrl+P)">{e.shown()?.w ?? 0}×{e.shown()?.h ?? 0}</button>
          <button type="button" class={["approve", { on: e.meta()?.status === "approved" }]} aria-pressed={e.meta()?.status === "approved" ? "true" : "false"} title="Mark it as good" onClick={() => meta({ status: e.meta()?.status === "approved" ? "draft" : "approved" })}><Icon name="check" /><span>{e.meta()?.status === "approved" ? "Approved" : "Approve"}</span></button>
          <button type="button" title="Ctrl+E" onClick={() => void e.save().then(() => exportSprites([e.id]))}><Icon name="export" /><span>Export</span></button>
        </div>
        <Show when={ui.colors}><ColorBar session={s} /></Show>
        <div class="stage">
          <Show when={!s.comparing()}><Notice session={s} /></Show>
          <Canvas session={s} />
          <Show when={s.comparing()}><Compare session={s} onDown={down} /></Show>
          <Show when={ui.preview && !s.comparing() && e.shown()}>{(d) => <Player doc={s.live()?.doc ?? d()} clip={s.live() ? undefined : e.clip()} frame={s.live()?.frame ?? e.frame()} tick={s.live()?.tick ?? e.tick()} />}</Show>
        </div>
        <div class="tools" role="toolbar" aria-label="Tools" aria-orientation="vertical">
          <IconButton icon="remark" class="remark-tool" label="Remarks: point or draw on the picture for the model (R)" pressed={marking()} onClick={() => setMarking(!marking())} />
          <hr />
          <For each={TOOL_KEYS}>{(t) => <IconButton icon={t.icon as IconName} label={t.label} tip={`${t.label} (${t.keys})`} pressed={!marking() && ui.tool === t.tool} onClick={() => { setMarking(false); set({ tool: t.tool }); }} />}</For>
          <hr class="phone-only" />
          <button type="button" class="phone-only color-toggle" aria-label="Colours" onClick={() => toggle("colors")}><span style={{ background: ui.color || "transparent" }} /></button>
        </div>
        <Show when={ui.timeline} fallback={<div class="timeline-bar closed"><Playback session={s} /><button type="button" onClick={() => toggle("timeline")} title="Tab">Timeline</button></div>}><Timeline session={s} /></Show>
        <aside class={["dock", { open: ui.dock }]} aria-label="Model">
          <div class="dock-tabs" role="tablist">
            <For each={DOCK}>{(t) => <button type="button" role="tab" aria-selected={ui.dock && ui.dockTab === t.tab ? "true" : "false"} onClick={() => (ui.dock && ui.dockTab === t.tab ? toggle("dock") : openDock(t.tab))}>{t.label}<Show when={badge(t.tab)}><span class={["count", { amber: t.tab === "checks" }]}>{badge(t.tab)}</span></Show></button>}</For>
          </div>
          <Show when={ui.dock}>
            <div class="dock-body" role="tabpanel">
              <Switch>
                <Match when={ui.dockTab === "ask"}><AskPanel session={s} /></Match>
                <Match when={ui.dockTab === "takes"}><TakesPanel session={s} onDown={down} /></Match>
                <Match when={ui.dockTab === "checks"}><ChecksPanel session={s} /></Match>
              </Switch>
            </div>
          </Show>
        </aside>
      </main>
    </Show>
  );
};
