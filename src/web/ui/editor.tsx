import { createEffect, createMemo, createSignal, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { fromWire, resizeDoc } from "../../shared/doc.ts";
import type { SpriteKind } from "../../shared/checks.ts";
import type { SpriteFull } from "../../shared/types.ts";
import { get, patch, post } from "../api.ts";
import { activeJobs, attempt, followLive, liveOf, sprites, state } from "../state.ts";
import { SpriteView } from "../view.tsx";
import { type Backdrop, Canvas } from "./canvas.tsx";
import { KIND_LABELS } from "./draw-dialog.tsx";
import { createEditor, type EditorState, type Tab, type Tool } from "./editor-state.ts";
import { ExportDialog } from "./export-dialog.tsx";
import { AskPanel, ChecksPanel, createAsk, createTakes, PaintPanel, TakesPanel } from "./panels.tsx";
import { Dialog, Field, Icon, IconButton, type IconName, NumberInput, Segments, taken } from "./parts.tsx";
import { Player } from "./player.tsx";
import { BetweenDialog, Timeline } from "./timeline.tsx";

const TOOLS: { tool: Tool; icon: IconName; label: string; key: string }[] = [
  { tool: "pencil", icon: "pencil", label: "Pencil", key: "b" }, { tool: "eraser", icon: "eraser", label: "Eraser", key: "e" }, { tool: "fill", icon: "fill", label: "Fill", key: "g" },
  { tool: "pick", icon: "pick", label: "Pick a colour", key: "i" }, { tool: "line", icon: "line", label: "Line", key: "l" }, { tool: "rect", icon: "rect", label: "Rectangle", key: "r" },
  { tool: "select", icon: "select", label: "Select and move", key: "m" }, { tool: "anchor", icon: "anchor", label: "Set a hand or grip point; drag for its direction", key: "p" }, { tool: "hand", icon: "hand", label: "Move the view", key: "h" },
];

const Versions = (props: { editor: EditorState; onClose: () => void }) => {
  const [list, setList] = createSignal<{ id: string; label: string; createdAt: number; doc: SpriteFull["doc"] }[] | undefined>(undefined);
  onSettled(() => { void attempt(async () => { await props.editor.save(); setList(await get(`/sprites/${props.editor.id}/history`)); }); });
  return (
    <Dialog title="Versions" onClose={props.onClose}>
      <Show when={list()?.length} fallback={<p class="muted">{list() ? "Whenever a take or an older version replaces the drawing, the one before is kept here." : "Reading…"}</p>}>
        <ul class="takes">
          <For each={list()}>{(v) => (
            <li class="take"><SpriteView doc={fromWire(v.doc)} box={64} /><div class="stack tight grow"><strong>{v.label}</strong><span class="muted small">{new Date(v.createdAt).toLocaleString()}</span></div>
              <button type="button" onClick={() => void attempt(async () => { props.editor.replaced(await post<SpriteFull>(`/history/${v.id}/restore`)); props.onClose(); })}>Bring back</button></li>
          )}</For>
        </ul>
      </Show>
    </Dialog>
  );
};

const Details = (props: { editor: EditorState; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const doc = () => e.doc()!;
  const start = untrack(doc);
  const [size, setSize] = createSignal<[number, number]>([start.w, start.h]);
  const [ground, setGround] = createSignal(start.pivot.y);
  const [middle, setMiddle] = createSignal(start.pivot.x);
  const meta = (what: object) => void attempt(() => patch("/sprites", { ids: [e.id], patch: what }));
  const done = () => {
    let next = doc();
    const [w, h] = size();
    /* the drawing stays on its ground line and in the middle */
    if (w !== next.w || h !== next.h) next = resizeDoc(next, w, h, Math.floor((w - next.w) / 2), h - next.h);
    const pivot = { x: middle() === doc().pivot.x ? next.pivot.x : middle(), y: ground() === doc().pivot.y ? next.pivot.y : ground() };
    if (pivot.x !== next.pivot.x || pivot.y !== next.pivot.y) next = { ...next, pivot };
    e.commit(next);
    props.onClose();
  };
  return (
    <Dialog title="Sprite" onClose={props.onClose} footer={<button type="button" class="primary" onClick={done}>Done</button>}>
      <div class="stack">
        <Field label="Name"><input value={e.meta()?.name ?? ""} onChange={(ev) => meta({ name: ev.currentTarget.value })} /></Field>
        <div class="pair">
          <Field label="Kind" hint="Decides which checks apply"><select value={e.meta()?.kind} onChange={(ev) => meta({ kind: ev.currentTarget.value as SpriteKind })}><For each={Object.entries(KIND_LABELS)}>{([id, label]) => <option value={id} selected={id === e.meta()?.kind}>{label}</option>}</For></select></Field>
          <Field label="Folder"><input value={e.meta()?.folder ?? ""} placeholder="None" onChange={(ev) => meta({ folder: ev.currentTarget.value })} /></Field>
        </div>
        <Field label="Canvas" hint="The drawing keeps standing at the bottom middle"><span class="row"><NumberInput label="Width" min={1} max={256} value={size()[0]} onChange={(w) => setSize([w, size()[1]])} /><span>×</span><NumberInput label="Height" min={1} max={256} value={size()[1]} onChange={(h) => setSize([size()[0], h])} /></span></Field>
        <div class="pair">
          <Field label="Ground row" hint="Where the feet stand"><NumberInput min={0} max={255} value={ground()} onChange={setGround} /></Field>
          <Field label="Middle column"><NumberInput min={0} max={255} value={middle()} onChange={setMiddle} /></Field>
        </div>
      </div>
    </Dialog>
  );
};

export const Editor = (props: { id: string }) => {
  const e = createEditor(untrack(() => props.id));
  const ask = createAsk(e);
  const takes = createTakes(e);
  const [backdrop, setBackdrop] = createSignal<Backdrop>("checker");
  const [repeat, setRepeat] = createSignal(false);
  const [zoom, setZoom] = createSignal(100);
  const [dialog, setDialog] = createSignal<"" | "export" | "versions" | "details">("");
  const [between, setBetween] = createSignal<[number, number] | undefined>(undefined);
  const [watching, setWatching] = createSignal("");
  let view: { fit: () => void; zoom: (by: number) => void } | undefined;

  const running = createMemo(() => activeJobs().filter((j) => j.spriteId === e.id && j.status === "running"));
  /* an empty canvas shows by itself what is being drawn for it */
  const watched = createMemo(() => running().find((j) => j.id === watching())?.id ?? (e.blank() ? running()[0]?.id : undefined));
  createEffect(watched, (id) => (id ? followLive(id) : undefined));
  const live = () => { const id = watched(); return id ? liveOf(id) : undefined; };
  const order = createMemo(() => sprites().map((s) => s.id));
  const neighbour = (by: number) => { const list = order(); const at = list.indexOf(e.id); return at < 0 ? undefined : list[at + by]; };

  onSettled(() => {
    const key = (ev: KeyboardEvent) => {
      if (taken(ev) || !e.doc()) return;
      const mod = ev.ctrlKey || ev.metaKey;
      const k = ev.key.toLowerCase();
      const run = (f: () => void) => { ev.preventDefault(); f(); };
      if (mod) {
        if (k === "z") return run(ev.shiftKey ? e.redo : e.undo);
        if (k === "y") return run(e.redo);
        if (k === "c") return run(e.copy);
        if (k === "x") return run(() => { e.copy(); e.clearSelection(); });
        if (k === "v") return run(e.paste);
        if (k === "a") return run(() => { e.setTool("select"); e.setSelection({ x: 0, y: 0, w: e.doc()!.w, h: e.doc()!.h }); });
        if (k === "s") return run(() => void e.save());
        if (k === "d") return run(() => e.setSelection(undefined));
        return;
      }
      const arrows: Record<string, [number, number]> = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
      const arrow = arrows[k];
      if (arrow) {
        if (ev.altKey) return run(() => e.nudge(...arrow));
        if (e.selection()) return run(() => e.moveSelection(...arrow));
        if (arrow[0]) return run(() => e.setFrame(e.frame() + arrow[0], ev.shiftKey));
        return;
      }
      if (ev.altKey) return;
      const tool = TOOLS.find((t) => t.key === k);
      if (tool) return run(() => e.setTool(tool.tool));
      switch (k) {
        case "delete": case "backspace": return run(e.clearSelection);
        case "escape": return run(() => { e.setSelection(undefined); e.forgetLift(); setWatching(""); });
        case ",": return run(() => e.setFrame(e.frame() - 1));
        case ".": return run(() => e.setFrame(e.frame() + 1));
        case "o": return run(() => e.setOnion(!e.onion()));
        case "x": return run(() => e.setMirror(!e.mirror()));
        case "d": return run(e.duplicate);
        case "+": case "=": return run(() => view?.zoom(1));
        case "-": return run(() => view?.zoom(-1));
        case "0": return run(() => view?.fit());
        case "[": return run(() => e.setBrush(Math.max(1, e.brush() - 1)));
        case "]": return run(() => e.setBrush(Math.min(8, e.brush() + 1)));
        case "t": return run(() => { const n = e.frame(), c = e.clip(); const to = c && n === c.to ? (c.loop === "loop" && c.to > c.from ? c.from : -1) : n + 1 < e.doc()!.frames.length ? n + 1 : -1; if (to >= 0) setBetween([n, to]); });
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  const TABS: { tab: Tab; label: string; badge: () => number }[] = [
    { tab: "ask", label: "Ask", badge: () => 0 },
    { tab: "takes", label: "Takes", badge: () => takes.takes().filter((t) => t.status === "open").length },
    { tab: "checks", label: "Checks", badge: () => e.findings().length },
    { tab: "paint", label: "Paint", badge: () => 0 },
  ];

  return (
    <main class="editor">
      <header class="editor-bar">
        <a class="icon-button" href="#/" aria-label="Back to sprites" title="Back to sprites"><Icon name="back" /></a>
        <button type="button" class="sprite-name" onClick={() => e.doc() && setDialog("details")} title="Name, size and ground line"><strong>{e.meta()?.name}</strong><Show when={e.doc()}>{(d) => <span class="muted">{d().w}×{d().h}</span>}</Show></button>
        <span class="muted small save-state">{e.saving() === "failed" ? "Not saved, trying again" : e.saving() === "waiting" ? "Saving…" : ""}</span>
        <span class="spacer" />
        <IconButton icon="undo" label="Undo (Ctrl Z)" disabled={!e.steps()[0]} onClick={e.undo} />
        <IconButton icon="redo" label="Redo (Ctrl Shift Z)" disabled={!e.steps()[1]} onClick={e.redo} />
        <IconButton icon="clock" label="Versions" onClick={() => setDialog("versions")} />
        <span class="wide-only row">
          <IconButton icon="back" label="Previous sprite" disabled={!neighbour(-1)} onClick={() => { location.hash = `#/s/${neighbour(-1)}`; }} />
          <IconButton icon="back" class="flip" label="Next sprite" disabled={!neighbour(1)} onClick={() => { location.hash = `#/s/${neighbour(1)}`; }} />
        </span>
        <IconButton class="wide-only" icon="star" label="Use as an example for models" pressed={!!e.meta()?.example} onClick={() => void attempt(() => patch("/sprites", { ids: [e.id], patch: { example: !e.meta()?.example } }))} />
        <button type="button" class={["approve", { on: e.meta()?.status === "approved" }]} aria-pressed={e.meta()?.status === "approved" ? "true" : "false"} onClick={() => void attempt(() => patch("/sprites", { ids: [e.id], patch: { status: e.meta()?.status === "approved" ? "draft" : "approved" } }))}><Icon name="check" /> <span>{e.meta()?.status === "approved" ? "Approved" : "Approve"}</span></button>
        <button type="button" class="wide-only" onClick={() => void e.save().then(() => setDialog("export"))}>Export</button>
      </header>
      <Show when={!e.failed()} fallback={<div class="page empty"><p>{e.failed()}</p><a href="#/">Back to sprites</a></div>}>
        <div class="tools" role="toolbar" aria-label="Tools">
          <For each={TOOLS}>{(t) => <IconButton icon={t.icon} label={t.label} tip={`${t.label} (${t.key.toUpperCase()})`} pressed={e.tool() === t.tool} onClick={() => e.setTool(t.tool)} />}</For>
          <hr />
          <IconButton icon="mirror" label="Mirror (X)" pressed={e.mirror()} onClick={() => e.setMirror(!e.mirror())} />
          <button type="button" class="swatch big" style={{ background: e.color() }} aria-label={`Colour ${e.color()}`} title="Colours" onClick={() => e.openTab("paint")} />
          <button type="button" class="tiny" title="Pencil size ([ and ])" onClick={() => e.setBrush(e.brush() >= 4 ? 1 : e.brush() + 1)}>{e.brush()} px</button>
        </div>
        <div class="stage">
          <Canvas editor={e} live={live()} backdrop={backdrop()} repeat={repeat()} onZoom={setZoom} control={(c) => { view = c; }} />
          <div class="view-bar">
            <IconButton icon="onion" label="Onion skin (O)" pressed={e.onion()} onClick={() => e.setOnion(!e.onion())} />
            <IconButton icon="grid" label="Grid" pressed={e.grid()} onClick={() => e.setGrid(!e.grid())} />
            <IconButton icon="lineup" label="Ground line, height and hand points" pressed={e.guides()} onClick={() => e.setGuides(!e.guides())} />
            <Show when={e.meta()?.kind === "tile"}><button type="button" class="tiny" aria-pressed={repeat() ? "true" : "false"} onClick={() => setRepeat(!repeat())}>Repeat</button></Show>
            <button type="button" class="tiny" title="Fit (0)" onClick={() => view?.fit()}>{zoom()}%</button>
          </div>
          <Show when={live()}>{(l) => <div class="live-note"><span class="pulse" />{state.jobs[watched() ?? ""]?.modelLabel}: {l().phase}<Show when={!e.blank()}><button type="button" class="link" onClick={() => setWatching("")}>Back to mine</button></Show></div>}</Show>
          <Show when={e.tool() === "anchor"}><div class="tool-note"><Segments label="Point" value={e.anchorName()} onChange={e.setAnchorName} options={["hand", "shoulder", "grip"].map((v) => ({ value: v, label: v }))} /><Show when={e.doc()?.frames[e.frame()]?.anchors[e.anchorName()]}><button type="button" onClick={() => e.setAnchor(e.anchorName(), undefined)}>Remove</button></Show></div></Show>
          <Show when={e.selection()}>
            <div class="tool-note">
              <button type="button" onClick={() => e.alter((px, w) => px.map((_, i) => px[Math.floor(i / w) * w + w - 1 - (i % w)]))}>Flip across</button>
              <button type="button" onClick={() => e.alter((px, w, h) => px.map((_, i) => px[(h - 1 - Math.floor(i / w)) * w + (i % w)]))}>Flip down</button>
              <button type="button" onClick={e.copy}>Copy</button>
              <button type="button" onClick={e.clearSelection}>Clear</button>
            </div>
          </Show>
          <Show when={e.doc()}>{(d) => <Player doc={live()?.doc ?? d()} clip={live() ? undefined : e.clip()} frame={live()?.frame ?? e.frame()} tick={live()?.tick ?? e.tick()} backdrop={backdrop()} onBackdrop={setBackdrop} />}</Show>
        </div>
        <Timeline editor={e} onBetween={(a, b) => setBetween([a, b])} />
        <aside class={["panel", { open: e.sheet() }]}>
          <div class="tabs" role="tablist">
            <For each={TABS}>{(t) => <button type="button" role="tab" aria-selected={e.tab() === t.tab ? "true" : "false"} onClick={() => { if (e.tab() === t.tab && e.sheet()) e.setSheet(false); else e.openTab(t.tab); }}>{t.label}<Show when={t.badge()}><span class={["count", { amber: t.tab === "checks" }]}>{t.badge()}</span></Show></button>}</For>
          </div>
          <div class="panel-body" role="tabpanel">
            <Switch>
              <Match when={e.tab() === "ask"}><AskPanel editor={e} ask={ask} /></Match>
              <Match when={e.tab() === "takes"}><TakesPanel editor={e} takes={takes} ask={ask} watching={watched() ?? ""} onWatch={setWatching} /></Match>
              <Match when={e.tab() === "checks"}><ChecksPanel editor={e} ask={ask} /></Match>
              <Match when={e.tab() === "paint"}><PaintPanel editor={e} /></Match>
            </Switch>
          </div>
        </aside>
      </Show>
      <Show when={dialog() === "export"}><ExportDialog ids={[e.id]} onClose={() => setDialog("")} /></Show>
      <Show when={dialog() === "versions"}><Versions editor={e} onClose={() => setDialog("")} /></Show>
      <Show when={dialog() === "details"}><Details editor={e} onClose={() => setDialog("")} /></Show>
      <Show when={between()} keyed>{([from, to]) => <BetweenDialog editor={e} from={from} to={to} onClose={() => setBetween(undefined)} onAsk={(count, wish) => { ask.setTake(undefined); void ask.send("inbetween", { between: { from, to, count }, instructions: wish }); }} />}</Show>
    </main>
  );
};
