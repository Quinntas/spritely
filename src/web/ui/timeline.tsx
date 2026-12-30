/** Layers as rows, frames as columns, tags above them. */
import { createEffect, createMemo, For, Show, untrack } from "solid-js";
import { contentBox, type SpriteDoc } from "../../shared/doc.ts";
import { betweenFrames, charDialog, durationDialog, frameMenu, layerDialog, layerMenu, newTag, tagDialog } from "../commands.tsx";
import type { Session } from "../session.ts";
import { SpriteView } from "../view.tsx";
import { IconButton } from "./parts.tsx";
import { menuAt } from "./popup.tsx";
import { toggle, ui } from "./tools.ts";

const filled = new WeakMap<Uint8Array, boolean>();
const isFilled = (doc: SpriteDoc, frame: number, layer: number): boolean => {
  const cel = doc.frames[frame]?.cels[layer];
  if (!cel) return false;
  let on = filled.get(cel);
  if (on === undefined) { on = contentBox(cel, doc.w, doc.h) !== undefined; filled.set(cel, on); }
  return on;
};

export const Playback = (props: { session: Session }) => {
  const e = untrack(() => props.session.editor);
  return (
    <span class="playback">
      <IconButton icon="first" label="First frame (Home)" onClick={() => e.setFrame(e.course().from)} />
      <IconButton icon="back" label="Previous frame (←)" onClick={() => e.setFrame(e.frame() - 1)} />
      <IconButton icon={e.playing() ? "pause" : "play"} label={e.playing() ? "Stop (Enter)" : "Play (Enter)"} disabled={(e.shown()?.frames.length ?? 1) < 2} onClick={() => e.setPlaying(!e.playing())} />
      <IconButton icon="back" class="flip" label="Next frame (→)" onClick={() => e.setFrame(e.frame() + 1)} />
      <IconButton icon="last" label="Last frame (End)" onClick={() => e.setFrame(e.course().to)} />
    </span>
  );
};

export const Timeline = (props: { session: Session }) => {
  const s = untrack(() => props.session);
  const e = s.editor;
  let grid!: HTMLDivElement;
  createEffect(() => [e.frame(), ui.timeline] as const, ([n]) => {
    const cell = grid?.querySelector<HTMLElement>(`.numbers [data-frame="${n}"]`);
    if (!cell) return;
    /* the names at the left stay over the frames */
    const names = grid.querySelector<HTMLElement>(".corner")!.offsetWidth;
    if (cell.offsetLeft - names < grid.scrollLeft) grid.scrollLeft = cell.offsetLeft - names;
    else if (cell.offsetLeft + cell.offsetWidth > grid.scrollLeft + grid.clientWidth) grid.scrollLeft = cell.offsetLeft + cell.offsetWidth - grid.clientWidth;
  });
  const count = createMemo(() => e.shown()?.frames.length ?? 0);
  const numbers = createMemo(() => Array.from({ length: count() }, (_, i) => i));
  const layers = createMemo(() => (e.shown()?.layers ?? []).map((l, at) => ({ ...l, at })).reverse());
  const chosen = (n: number) => n >= e.range()[0] && n <= e.range()[1];
  const locked = () => !!e.peek() || !e.doc();
  /** Dragging over frames chooses them. */
  let from: number | undefined;
  const frameAt = (ev: PointerEvent) => { const n = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>("[data-frame]")?.dataset.frame; return n === undefined ? undefined : Number(n); };
  const press = (n: number, layer: number | undefined) => (ev: PointerEvent) => {
    if (ev.button) return;
    e.setPlaying(false);
    if (layer !== undefined) e.setLayer(layer);
    e.setFrame(n, ev.shiftKey);
    from = n;
    const move = (m: PointerEvent) => { const to = frameAt(m); if (to !== undefined && to !== e.frame() && m.pointerType !== "touch") e.setFrame(to, true); };
    const stop = () => { from = undefined; removeEventListener("pointermove", move); removeEventListener("pointerup", stop); removeEventListener("pointercancel", stop); };
    addEventListener("pointermove", move); addEventListener("pointerup", stop); addEventListener("pointercancel", stop);
  };
  const font = () => !!e.shown()?.font;
  const char = (n: number) => e.shown()?.frames[n]?.char;
  const context = (n: number) => (ev: MouseEvent) => { if (!chosen(n)) e.setFrame(n); menuAt(ev, frameMenu(s)); };
  return (
    <section class={["timeline", { thumbs: ui.thumbs }]} aria-label="Timeline">
      <div class="timeline-bar">
        <Playback session={s} />
        <span class="muted frame-count">{e.frame()} / {Math.max(0, count() - 1)}</span>
        <IconButton icon="onion" label="Onion skin (F3)" pressed={ui.onion} onClick={() => toggle("onion")} />
        <hr />
        <button type="button" disabled={locked()} onClick={e.duplicate} title="A new frame like this one (Alt+N)">New frame</button>
        <button type="button" disabled={locked() || e.following() === undefined} onClick={() => betweenFrames(s)} title="Frames between this one and the next (Alt+I)">In-between</button>
        <button type="button" disabled={locked()} onClick={() => newTag(s)} title="A tag over the chosen frames, such as walk (F2)">Tag</button>
        <Show when={font()} fallback={<button type="button" class="duration" disabled={locked()} onClick={() => durationDialog(s)} title="How long it stands (P)">{e.shown()?.frames[e.frame()]?.ms ?? 100} ms</button>}>
          <button type="button" disabled={locked()} onClick={() => charDialog(s)} title="Which character this frame shows">Shows {char(e.frame()) ?? "nothing"}</button>
        </Show>
        <IconButton icon="trash" label="Remove frame (Alt+C)" disabled={locked() || count() < 2} onClick={e.removeFrames} />
        <span class="spacer" />
        <IconButton icon="more" label="More for frames" onClick={(ev) => menuAt(ev, frameMenu(s))} />
        <IconButton icon="close" label="Hide the timeline (Tab)" onClick={() => toggle("timeline")} />
      </div>
      <div class="grid-scroll" ref={(el) => { grid = el; }}>
        <div class="cels" style={{ "--n": String(count()) }}>
          <span class="corner"><IconButton icon="plus" label="New layer (Shift+N)" disabled={locked()} onClick={e.addLayer} /></span>
          <div class="tags" style={{ "min-height": e.shown()?.clips.length ? undefined : "0" }}>
            <For each={e.shown()?.clips ?? []} keyed={false}>
              {(c) => (
                <button type="button" class={["clip", { on: e.clip() === c() }]} style={{ "grid-column": `${c().from + 1} / ${c().to + 2}` }} title={`${c().name}, frames ${c().from}–${c().to}. Double click to change it.`}
                  onClick={() => e.setFrame(c().from)} onDblClick={() => !locked() && tagDialog(s, c())} onContextMenu={(ev) => menuAt(ev, [
                    { label: "Choose its frames", run: () => e.setRange(c().from, c().to) }, { label: "Change…", run: () => tagDialog(s, c()), off: locked() }, { label: "Remove tag", run: () => e.setClip(c(), undefined), off: locked() },
                  ])}><span>{c().name}</span><Show when={c().loop !== "loop"}><small>{c().loop === "once" ? "once" : "to and fro"}</small></Show></button>
              )}
            </For>
          </div>
          <div class="numbers">
            <For each={numbers()}>
              {(n) => (
                <button type="button" class={["number-cell", { on: n === e.frame(), chosen: chosen(n) }]} data-frame={n} aria-label={`Frame ${n}${char(n) ? `, ${char(n)}` : ""}`} aria-current={n === e.frame() ? "true" : undefined}
                  onPointerDown={press(n, undefined)} onClick={(ev) => { if (!ev.detail) e.setFrame(n, ev.shiftKey); }} onDblClick={() => !locked() && (font() ? charDialog : durationDialog)(s)} onContextMenu={context(n)}>
                  <Show when={ui.thumbs}><SpriteView doc={e.shown()} frame={n} box={40} /></Show><span>{char(n) ?? n}</span>
                </button>
              )}
            </For>
          </div>
          <For each={layers()} keyed={false}>
            {(l) => <>
              <div class={["layer", { on: l().at === e.layer(), guide: !!l().guide }]} onContextMenu={(ev) => { e.setLayer(l().at); menuAt(ev, layerMenu(s, l().at)); }}>
                <IconButton icon={l().hidden ? "hidden" : "eye"} label={l().hidden ? `Show ${l().name}` : `Hide ${l().name}`} disabled={locked()} onClick={() => e.changeLayer(l().at, { hidden: !l().hidden })} />
                <button type="button" class="layer-name" aria-pressed={l().at === e.layer() ? "true" : "false"} onClick={() => e.setLayer(l().at)} onDblClick={() => !locked() && layerDialog(s, l().at)}>{l().name}</button>
              </div>
              <div class="cel-row">
                <For each={numbers()}>{(n) => <span class={["cel", { full: !!e.shown() && isFilled(e.shown()!, n, l().at), on: n === e.frame() && l().at === e.layer(), chosen: chosen(n) }]} data-frame={n} onPointerDown={(ev) => press(n, l().at)(ev)} onContextMenu={context(n)} />}</For>
              </div>
            </>}
          </For>
        </div>
      </div>
    </section>
  );
};
