import { createEffect, createSignal, For, Show, untrack } from "solid-js";
import type { Clip, LoopMode, SpriteDoc } from "../../shared/doc.ts";
import { SpriteView } from "../view.tsx";
import type { EditorState } from "./editor-state.ts";
import { Dialog, Field, IconButton, NumberInput, plural, Segments } from "./parts.tsx";

/** Frames that belong together: a clip, or loose ones between clips. */
const groupsOf = (doc: SpriteDoc): { clip?: Clip; from: number; to: number }[] => {
  const out: { clip?: Clip; from: number; to: number }[] = [];
  let at = 0;
  for (const clip of [...doc.clips].sort((a, b) => a.from - b.from)) {
    if (clip.from > at) out.push({ from: at, to: clip.from - 1 });
    if (clip.to >= at) out.push({ clip, from: Math.max(at, clip.from), to: clip.to });
    at = Math.max(at, clip.to + 1);
  }
  if (at < doc.frames.length) out.push({ from: at, to: doc.frames.length - 1 });
  return out;
};

const ClipDialog = (props: { editor: EditorState; clip: Clip; onClose: () => void }) => {
  const [name, setName] = createSignal(untrack(() => props.clip.name));
  const [loop, setLoop] = createSignal<LoopMode>(untrack(() => props.clip.loop));
  const done = () => { props.editor.setClip(props.clip, { ...props.clip, name: name().trim().replace(/\s+/g, "-") || props.clip.name, loop: loop() }); props.onClose(); };
  return (
    <Dialog title="Clip" onClose={props.onClose} footer={<><button type="button" onClick={() => { props.editor.setClip(props.clip, undefined); props.onClose(); }}>Remove clip, keep frames</button><button type="button" class="primary" onClick={done}>Save</button></>}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); done(); }}>
        <Field label="Name"><input autofocus value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <Segments label="Plays" value={loop()} onChange={setLoop} options={[{ value: "loop", label: "Loop" }, { value: "once", label: "Once" }, { value: "pingpong", label: "Back and forth" }]} />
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

export const Timeline = (props: { editor: EditorState; onBetween: (from: number, to: number) => void }) => {
  const e = untrack(() => props.editor);
  const [editing, setEditing] = createSignal<Clip | undefined>(undefined);
  let strip!: HTMLDivElement;
  createEffect(e.frame, (n) => { strip?.querySelector(`[data-frame="${n}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); });
  /** The frame this one leads into, the first of a loop after the last. */
  const next = () => {
    const doc = e.doc();
    if (!doc || doc.frames.length < 2) return undefined;
    const clip = e.clip();
    const n = e.frame();
    if (clip && n === clip.to) return clip.loop === "loop" && clip.to > clip.from ? clip.from : undefined;
    return n + 1 < doc.frames.length ? n + 1 : undefined;
  };
  const many = () => e.range()[1] - e.range()[0] + 1;
  return (
    <div class="timeline">
      <div class="timeline-tools">
        <IconButton icon="plus" label="Add an empty frame" onClick={e.addFrame} />
        <IconButton icon="copy" label="Duplicate (D)" onClick={e.duplicate} />
        <button type="button" disabled={next() === undefined} title="Add frames between this one and the next (T)" onClick={() => { const n = next(); if (n !== undefined) props.onBetween(e.frame(), n); }}>In-between</button>
        <IconButton icon="back" label="Move left" disabled={e.frame() === 0} onClick={() => e.moveFrame(-1)} />
        <IconButton icon="back" class="flip" label="Move right" disabled={e.frame() >= (e.doc()?.frames.length ?? 1) - 1} onClick={() => e.moveFrame(1)} />
        <button type="button" onClick={e.makeClip} title="Group the chosen frames; shift-click chooses several">Make clip</button>
        <NumberInput label="Duration in milliseconds" min={20} max={5000} suffix="ms" value={e.doc()?.frames[e.frame()]?.ms ?? 100} onChange={e.setMs} />
        <Show when={many() > 1}><span class="muted">{many()} frames</span></Show>
        <span class="spacer" />
        <IconButton icon="trash" label="Delete frame" disabled={(e.doc()?.frames.length ?? 1) < 2} onClick={e.removeFrames} />
      </div>
      <div class="strip" ref={(el) => { strip = el; }}>
        <For each={e.doc() ? groupsOf(e.doc()!) : []} keyed={false}>
          {(group) => (
            <div class={["clip", { loose: !group().clip }]}>
              <Show when={group().clip} fallback={<span class="clip-name" />}>
                {(clip) => <button type="button" class="clip-name" onClick={() => setEditing(clip())} title="Rename or change how it plays">{clip().name}<Show when={clip().loop !== "loop"}><small>{clip().loop === "once" ? "once" : "back and forth"}</small></Show></button>}
              </Show>
              <div class="clip-frames">
                <For each={Array.from({ length: group().to - group().from + 1 }, (_, i) => group().from + i)}>
                  {(n) => (
                    <button type="button" data-frame={n} class={["frame", { on: n === e.frame(), chosen: n >= e.range()[0] && n <= e.range()[1] }]} aria-label={`Frame ${n}`} aria-current={n === e.frame() ? "true" : undefined} onClick={(ev) => e.setFrame(n, ev.shiftKey)}>
                      <SpriteView doc={e.doc()} frame={n} box={44} />
                      <span>{n}</span>
                    </button>
                  )}
                </For>
              </div>
            </div>
          )}
        </For>
      </div>
      <Show when={editing()} keyed>{(clip) => <ClipDialog editor={e} clip={clip} onClose={() => setEditing(undefined)} />}</Show>
    </div>
  );
};

export const Layers = (props: { editor: EditorState }) => {
  const e = untrack(() => props.editor);
  return (
    <div class="stack tight">
      <div class="row"><h3>Layers</h3><span class="spacer" /><IconButton icon="plus" label="Add layer" onClick={e.addLayer} /></div>
      <ul class="layers">
        <For each={(e.doc()?.layers ?? []).map((l, i) => ({ l, i })).reverse()} keyed={false}>
          {(row) => (
            <li class={{ on: row().i === e.layer() }}>
              <IconButton icon={row().l.hidden ? "hidden" : "eye"} label={row().l.hidden ? "Show layer" : "Hide layer"} onClick={() => e.changeLayer(row().i, { hidden: !row().l.hidden })} />
              <button type="button" class="layer-name" aria-pressed={row().i === e.layer() ? "true" : "false"} onClick={() => e.setLayer(row().i)} onDblClick={() => { const name = prompt("Layer name", row().l.name)?.trim(); if (name) e.changeLayer(row().i, { name }); }}>{row().l.name}</button>
              <Show when={row().i === e.layer() && (e.doc()?.layers.length ?? 1) > 1}>
                <IconButton icon="back" class="up" label="Move up" onClick={() => e.swapLayer(row().i, 1)} />
                <IconButton icon="back" class="down" label="Move down" onClick={() => e.swapLayer(row().i, -1)} />
                <Show when={row().i > 0}><IconButton icon="layers" label="Merge into the layer below" onClick={() => e.mergeDown(row().i)} /></Show>
                <IconButton icon="trash" label="Delete layer" onClick={() => e.removeLayer(row().i)} />
              </Show>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
};
