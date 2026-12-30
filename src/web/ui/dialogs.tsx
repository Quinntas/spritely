/** Small windows that menus open. */
import { createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { SpriteKind } from "../../shared/checks.ts";
import { type Clip, fromWire, type LoopMode, MAX_SIDE } from "../../shared/doc.ts";
import { setCanvas } from "../../shared/edit.ts";
import { nameOfColor, paletteColors } from "../../shared/palette.ts";
import { guessJoint } from "../../shared/parts.ts";
import { borderFits, usualBorder } from "../../shared/staging.ts";
import type { SpriteFull } from "../../shared/types.ts";
import { get, patch, post } from "../api.ts";
import { attempt, folders, lookFor, toast } from "../state.ts";
import { SpriteView } from "../view.tsx";
import { KIND_LABELS } from "./draw-dialog.tsx";
import type { EditorState } from "./editor-state.ts";
import { Check, Dialog, Field, NumberInput, plural, Segments } from "./parts.tsx";
import type { Menu } from "./popup.tsx";
import { ui } from "./tools.ts";

export const Versions = (props: { editor: EditorState; onClose: () => void }) => {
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

export const Details = (props: { editor: EditorState; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const doc = () => e.doc()!;
  const start = untrack(doc);
  const [size, setSize] = createSignal<[number, number]>([start.w, start.h]);
  const [ground, setGround] = createSignal(start.pivot.y);
  const [middle, setMiddle] = createSignal(start.pivot.x);
  const meta = (what: object) => void attempt(() => patch("/sprites", { ids: [e.id], patch: what }));
  const [border, setBorder] = createSignal(start.border);
  const [font, setFont] = createSignal(start.font);
  const done = () => {
    if (border() && !borderFits(border()!, ...size())) return void toast("The border leaves nothing in the middle to repeat");
    let next = setCanvas(doc(), ...size());
    if (JSON.stringify(border()) !== JSON.stringify(next.border)) next = { ...next, border: border() };
    if (font() && font() !== next.font) next = { ...next, font: font() };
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
          <Field label="Folder"><input list="sprite-folders" value={e.meta()?.folder ?? ""} placeholder="None" onChange={(ev) => meta({ folder: ev.currentTarget.value })} /></Field>
          <datalist id="sprite-folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
        </div>
        <Field label="Canvas" hint="The drawing keeps standing at the bottom middle"><span class="row"><NumberInput label="Width" min={1} max={MAX_SIDE} value={size()[0]} onChange={(w) => setSize([w, size()[1]])} /><span>×</span><NumberInput label="Height" min={1} max={MAX_SIDE} value={size()[1]} onChange={(h) => setSize([size()[0], h])} /></span></Field>
        <div class="pair">
          <Field label={start.font ? "Baseline" : "Ground row"} hint={start.font ? "The lowest row of a capital letter" : "Where the feet stand"}><NumberInput min={0} max={MAX_SIDE - 1} value={ground()} onChange={setGround} /></Field>
          <Field label={start.font ? "First column" : "Middle column"}><NumberInput min={0} max={MAX_SIDE - 1} value={middle()} onChange={setMiddle} /></Field>
        </div>
        <Show when={font()}>{(f) => (
          <div class="pair">
            <Field label="Between letters"><NumberInput min={-MAX_SIDE} max={MAX_SIDE} value={f().gap} suffix="px" onChange={(gap) => setFont({ ...f(), gap })} /></Field>
            <Field label="Width of a space"><NumberInput min={0} max={MAX_SIDE} value={f().space} suffix="px" onChange={(space) => setFont({ ...f(), space })} /></Field>
            <Field label="From line to line"><NumberInput min={1} max={MAX_SIDE * 2} value={f().line} suffix="px" onChange={(line) => setFont({ ...f(), line })} /></Field>
          </div>
        )}</Show>
        <Show when={e.meta()?.kind === "interface" && !start.font}>
          <Check checked={!!border()} onChange={(on) => setBorder(on ? usualBorder(...size()) : undefined)}>Can be stretched<small>What lies between these borders repeats</small></Check>
          <Show when={border()}>{(b) => (
            <div class="pair"><For each={["left", "top", "right", "bottom"] as const}>{(side) => <Field label={side[0].toUpperCase() + side.slice(1)}><NumberInput min={0} max={MAX_SIDE} value={b()[side]} suffix="px" onChange={(n) => setBorder({ ...b(), [side]: n })} /></Field>}</For></div>
          )}</Show>
        </Show>
      </div>
    </Dialog>
  );
};

export const ClipDialog = (props: { editor: EditorState; clip: Clip; onClose: () => void }) => {
  const [name, setName] = createSignal(untrack(() => props.clip.name));
  const [loop, setLoop] = createSignal<LoopMode>(untrack(() => props.clip.loop));
  const done = () => { props.editor.setClip(props.clip, { ...props.clip, name: name().trim().replace(/\s+/g, "-") || props.clip.name, loop: loop() }); props.onClose(); };
  return (
    <Dialog title={`Tag, frames ${props.clip.from}–${props.clip.to}`} onClose={props.onClose} footer={<><button type="button" onClick={() => { props.editor.setClip(props.clip, undefined); props.onClose(); }}>Remove tag, keep frames</button><button type="button" class="primary" onClick={done}>Save</button></>}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); done(); }}>
        <Field label="Name" hint="The export calls the clip this"><input autofocus value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <Segments label="Plays" value={loop()} onChange={setLoop} options={[{ value: "loop", label: "Loop" }, { value: "once", label: "Once" }, { value: "pingpong", label: "Back and forth" }]} />
      </form>
    </Dialog>
  );
};

export const LayerDialog = (props: { editor: EditorState; at: number; onClose: () => void }) => {
  const layers = untrack(() => props.editor.doc()!.layers);
  const start = untrack(() => layers[props.at]);
  const kind = untrack(() => props.editor.meta()?.kind);
  const [name, setName] = createSignal(start.name);
  const [shows, setShows] = createSignal(start.shows ?? "");
  const [scroll, setScroll] = createSignal(start.scroll ?? 1);
  const [on, setOn] = createSignal(start.on ?? "");
  const [joint, setJoint] = createSignal(start.joint ?? untrack(() => (kind === "boss" ? guessJoint(props.editor.doc()!, props.at) : { x: 0, y: 0 })));
  const layered = !start.guide && (kind === "background" || kind === "boss");
  const done = () => {
    const taken = layers.some((l) => l !== start && l.name.toLowerCase() === name().trim().toLowerCase());
    if (taken && layered) return void toast("Another layer has that name");
    if (name().trim()) props.editor.changeLayer(props.at, { name: name().trim(), ...(layered ? { shows: shows().trim() || undefined } : {}), ...(layered && kind === "background" ? { scroll: scroll() } : {}), ...(layered && kind === "boss" ? { on: on() || undefined, joint: joint() } : {}) });
    props.onClose();
  };
  return (
    <Dialog title="Layer" onClose={props.onClose} footer={<button type="button" class="primary" onClick={done}>Save</button>}>
      <form onSubmit={(e) => { e.preventDefault(); done(); }}><div class="stack">
        <Field label="Name"><input autofocus value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <Show when={layered}><Field label="What belongs on it" hint="A model hears this when it draws the layer"><textarea rows={2} value={shows()} onInput={(e) => setShows(e.currentTarget.value)} /></Field></Show>
        <Show when={layered && kind === "background"}><Field label="Speed" hint="Pixels it moves when the view moves one. 0 stands still, 1 goes with the ground."><input type="number" min={0} max={4} step={0.05} value={scroll()} onInput={(e) => setScroll(Math.min(4, Math.max(0, Number(e.currentTarget.value) || 0)))} /></Field></Show>
        <Show when={layered && kind === "boss"}>
          <Field label="Hangs on"><select value={on()} onChange={(e) => setOn(e.currentTarget.value)}><option value="">Nothing</option><For each={layers.filter((l) => l !== start && !l.guide)}>{(l) => <option value={l.name} selected={l.name === on()}>{l.name}</option>}</For></select></Field>
          <div class="pair">
            <Field label="Turns around, column"><NumberInput min={0} max={MAX_SIDE - 1} value={joint().x} onChange={(x) => setJoint({ ...joint(), x })} /></Field>
            <Field label="Row"><NumberInput min={0} max={MAX_SIDE - 1} value={joint().y} onChange={(y) => setJoint({ ...joint(), y })} /></Field>
          </div>
        </Show>
      </div></form>
    </Dialog>
  );
};

export const DurationDialog = (props: { editor: EditorState; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const [ms, setMs] = createSignal(untrack(() => e.doc()!.frames[e.frame()].ms));
  const [a, b] = untrack(e.range);
  const done = () => { e.setMs(ms()); props.onClose(); };
  return (
    <Dialog title={a === b ? `Frame ${a}` : `Frames ${a}–${b}`} onClose={props.onClose} footer={<button type="button" class="primary" onClick={done}>Save</button>}>
      <form onSubmit={(ev) => { ev.preventDefault(); done(); }}>
        <Field label="Duration" hint="Milliseconds each of them stands"><input autofocus type="number" min={20} max={10000} value={ms()} onInput={(ev) => setMs(Math.min(10_000, Math.max(10, Math.round(Number(ev.currentTarget.value)) || 100)))} /></Field>
      </form>
    </Dialog>
  );
};

export const BetweenDialog = (props: { editor: EditorState; from: number; to: number; onAsk: (count: number, wish: string) => void; onClose: () => void }) => {
  const [count, setCount] = createSignal(1);
  const [wish, setWish] = createSignal("");
  return (
    <Dialog title={`Between frame ${props.from} and ${props.to}`} onClose={props.onClose} footer={<>
      <button type="button" onClick={() => { props.editor.tween(props.from, props.to, count()); props.onClose(); }}>Compute now</button>
      <button type="button" class="primary" onClick={() => { props.onAsk(count(), wish()); props.onClose(); }}>Have a model draw {count() > 1 ? "them" : "it"}</button>
    </>}>
      <div class="stack">
        <div class="between">
          <SpriteView doc={props.editor.doc()} frame={props.from} box={96} /><span class="muted">+{count()}</span><SpriteView doc={props.editor.doc()} frame={props.to} box={96} />
        </div>
        <Segments label="How many" value={count()} onChange={setCount} options={[1, 2, 3].map((v) => ({ value: v, label: plural(v, "frame") }))} />
        <p class="muted">Computing moves whole pixels part of the way, at once and free. A model cleans up what that can't: limbs that turn, cloth, hidden parts.</p>
        <Field label="For the model" hint="Optional"><input value={wish()} onInput={(e) => setWish(e.currentTarget.value)} placeholder="The front leg passes in front" /></Field>
      </div>
    </Dialog>
  );
};

export const RecolorDialog = (props: { editor: EditorState; from?: string; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const colors = createMemo(() => e.doc()?.colors ?? []);
  const [from, setFrom] = createSignal(untrack(() => props.from ?? (colors().includes(ui.back) ? ui.back : colors()[0] ?? "")));
  const [to, setTo] = createSignal(untrack(() => ui.color));
  const name = (c: string) => (c ? (nameOfColor(lookFor(e.id)?.palette ?? [], c) ?? c) : "clear");
  const pots = (label: string, list: readonly string[], value: () => string, change: (c: string) => void) => (
    <div class="field"><span class="field-label">{label}: {name(value())}</span>
      <div class="pots"><For each={list}>{(c) => <button type="button" class={["pot", { on: c === value(), clear: !c }]} style={{ background: c || undefined }} title={name(c)} aria-label={name(c)} aria-pressed={c === value() ? "true" : "false"} onClick={() => change(c)} />}</For></div>
    </div>
  );
  return (
    <Dialog title="Replace a colour" onClose={props.onClose} footer={<button type="button" class="primary" disabled={from() === to()} onClick={() => { e.recolor(from(), to()); props.onClose(); }}>Replace in every frame</button>}>
      <div class="stack">
        {pots("This", untrack(colors), from, setFrom)}
        {pots("becomes", untrack(() => ["", ...new Set([...paletteColors(lookFor(e.id)?.palette ?? []), ui.color].filter(Boolean))]), to, setTo)}
      </div>
    </Dialog>
  );
};

const MOUSE: [string, string][] = [
  ["Left / right button", "Draw with the first / second colour"], ["Wheel", "Zoom"], ["Space or middle button and drag", "Move the view"], ["Alt and click", "Take the colour there"], ["Shift and click", "Pencil: a line from the last point"],
  ["Shift, Alt while selecting", "Add to, take from the selection"], ["Right click on a frame or layer", "Its menu"], ["Shift and click on frames", "Choose several"],
];
export const HelpDialog = (props: { menus: Menu[]; onClose: () => void }) => {
  const tools: [string, string][] = [["B", "Pencil"], ["E", "Eraser"], ["I", "Eyedropper"], ["G", "Paint bucket"], ["L", "Line"], ["U / Shift+U", "Rectangle / ellipse"], ["M / Q / W", "Select: rectangle, lasso, wand"], ["V", "Move the drawing"], ["H / Z", "Move the view / zoom"], ["Shift+P", "Hand, shoulder and grip points"], ["X", "Swap colours"], ["+ / -", "Brush size"], ["1 – 6", "Zoom to 1×, 2×, 4× … 32×"], ["Arrows", "Move the selection, or go through frames"], ["Alt+Arrows", "Move whole frames"]];
  const group = (title: string, list: [string, string][]) => <section><h3>{title}</h3><dl><For each={list}>{([k, what]) => <div><dt>{what}</dt><dd><kbd>{k}</kbd></dd></div>}</For></dl></section>;
  return (
    <Dialog title="Keys and mouse" wide onClose={props.onClose}>
      <div class="keys">
        {group("Tools", tools)}{group("Mouse", MOUSE)}
        <For each={untrack(() => props.menus).map((m) => [m.label, m.items.flatMap((i): [string, string][] => (typeof i === "object" && "run" in i && i.keys ? [[i.keys, i.label]] : []))] as const).filter((m) => m[1].length)}>{([label, list]) => group(label, list as [string, string][])}</For>
      </div>
    </Dialog>
  );
};
