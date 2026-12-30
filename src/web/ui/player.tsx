/** The sprite as the game shows it: moving, at real size, holding something, or repeated as ground. */
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { type Clip, contentBox, flatten, playOrder, type SpriteDoc } from "../../shared/doc.ts";
import { isBackground, staged } from "../../shared/staging.ts";
import { docOf, needDoc, sprites, state } from "../state.ts";
import { frameAt, onClock, pictureOf, still, wholeScale } from "../view.tsx";
import { BACKDROPS } from "./canvas.tsx";
import { IconButton } from "./parts.tsx";
import { type Backdrop, set, toggle, ui } from "./tools.ts";
import { imageOf } from "./world.tsx";

/** Turns a held thing in whole pixels around its grip. */
export const turned = (item: SpriteDoc, degrees: number, grip: { x: number; y: number }): { image: ImageData; reach: number } => {
  const reach = Math.ceil(Math.hypot(item.w, item.h)) + 1;
  const image = new ImageData(reach * 2 + 1, reach * 2 + 1);
  const from = new Uint32Array(pictureOf(item, 0).data.buffer);
  const to = new Uint32Array(image.data.buffer);
  const t = (degrees * Math.PI) / 180;
  const c = Math.cos(t), s = Math.sin(t);
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) {
    const X = Math.round(c * x + s * y + grip.x), Y = Math.round(-s * x + c * y + grip.y);
    if (X >= 0 && Y >= 0 && X < item.w && Y < item.h) to[(y + reach) * image.width + x + reach] = from[Y * item.w + X];
  }
  return { image, reach };
};

/** Where a thing is held: its own `grip` point, or the lower left end of the drawing. */
const gripOf = (item: SpriteDoc): { x: number; y: number; angle: number } => {
  const own = item.frames[0].anchors.grip ?? item.frames[0].anchors.hand;
  if (own) return { x: own.x, y: own.y, angle: own.angle ?? -45 };
  const box = contentBox(flatten(item, 0), item.w, item.h) ?? { x0: 0, y0: 0, x1: item.w, y1: item.h };
  return { x: box.x0 + 2, y: box.y1 - 3, angle: -45 };
};

export const Player = (props: { doc: SpriteDoc; clip?: Clip; frame: number; tick: number }) => {
  let canvas!: HTMLCanvasElement;
  const [playing, setPlaying] = createSignal(!still.matches);
  const [size, setSize] = createSignal(2);
  const [held, setHeld] = createSignal("");
  const things = createMemo(() => sprites().filter((s) => s.kind === "item"));
  const holds = createMemo(() => props.doc.frames.some((f) => f.anchors.hand));
  createEffect(() => [held(), state.sprites[held()]?.rev] as const, ([id, rev]) => { if (id && rev) needDoc(id, rev); });
  /* whole steps, and smaller than life only when real size has no room */
  /* ground out of blocks, a background that passes by, a panel at several sizes: as large as that comes out */
  const whole = createMemo(() => { void props.tick; return staged(props.doc, 0); });
  const across = () => whole()?.w ?? props.doc.w, down = () => whole()?.h ?? props.doc.h;
  const passes = () => isBackground(props.doc);
  const phone = matchMedia("(max-width: 800px)").matches;
  const most = () => Math.min((phone ? 122 : 300) / across(), (phone ? 110 : 200) / down());
  const scale = () => (most() < wholeScale(1) ? most() : Math.min(wholeScale(size()), wholeScale(most())));
  const [ready, setReady] = createSignal(false);
  onSettled(() => { setReady(true); });

  createEffect(
    () => [ready(), props.doc, props.clip, playing() ? -1 : props.frame, props.tick, held() ? docOf(held()) : undefined] as const,
    ([on, doc, clip, fixed, , item]) => {
      if (!on) return;
      const g = canvas.getContext("2d")!;
      const range = clip ?? { from: 0, to: doc.frames.length - 1, loop: "loop" as const };
      const set = staged(doc, 0);
      if (set) {
        canvas.width = set.w; canvas.height = set.h;
        const put = (frame: number, at: number) => g.putImageData(imageOf(staged(doc, frame, at)!, doc.colors), 0, 0);
        const here = fixed >= 0 ? Math.min(fixed, doc.frames.length - 1) : range.from;
        if (!isBackground(doc) || fixed >= 0) return put(here, 0);
        /* the view walks through the world at 40 pixels a second */
        let last = -1;
        return onClock((now) => { const at = Math.floor(now / 25); if (at !== last) { put(0, at); last = at; } });
      }
      const order = playOrder(range).filter((i) => i < doc.frames.length);
      const grip = item ? gripOf(item) : undefined;
      const part = document.createElement("canvas");
      const cached = new Map<number, ReturnType<typeof turned>>();
      const draw = (index: number) => {
        const picture = pictureOf(doc, index, true);
        g.clearRect(0, 0, doc.w, doc.h);
        const hand = doc.frames[index]?.anchors.hand;
        if (item && grip && hand) {
          /* the body over the thing, the arm layer over both if there is one */
          let t = cached.get(index);
          if (!t) { t = turned(item, (hand.angle ?? 0) - grip.angle, grip); cached.set(index, t); }
          part.width = doc.w; part.height = doc.h;
          part.getContext("2d")!.putImageData(picture, 0, 0);
          g.drawImage(part, 0, 0);
          part.width = t.image.width; part.height = t.image.height;
          part.getContext("2d")!.putImageData(t.image, 0, 0);
          g.drawImage(part, hand.x - t.reach, hand.y - t.reach);
        } else g.putImageData(picture, 0, 0);
      };
      if (canvas.width !== doc.w) canvas.width = doc.w;
      if (canvas.height !== doc.h) canvas.height = doc.h;
      if (fixed >= 0 || order.length < 2) return draw(fixed >= 0 ? Math.min(fixed, doc.frames.length - 1) : (order[0] ?? 0));
      let last = -1;
      return onClock((now) => { const next = frameAt(doc, order, range.loop === "once", now); if (next !== last) { draw(next); last = next; } });
    },
  );

  /* the window goes where one drags it, inside the drawing's place */
  const [place, setPlace] = createSignal<[number, number]>([0, 0]);
  const drag = (ev: PointerEvent) => {
    if ((ev.target as HTMLElement).closest("button")) return;
    const bar = ev.currentTarget as HTMLElement, win = bar.parentElement!, room = win.parentElement!.getBoundingClientRect(), box = win.getBoundingClientRect();
    const [x, y] = place();
    bar.setPointerCapture(ev.pointerId);
    const move = (m: PointerEvent) => setPlace([
      x + Math.min(room.right - box.right, Math.max(room.left - box.left, m.clientX - ev.clientX)),
      y + Math.min(room.bottom - box.bottom, Math.max(room.top - box.top, m.clientY - ev.clientY)),
    ]);
    bar.addEventListener("pointermove", move);
    bar.addEventListener("lostpointercapture", () => bar.removeEventListener("pointermove", move), { once: true });
  };
  const moving = () => (whole() ? passes() : props.clip ? props.clip.to > props.clip.from : props.doc.frames.length > 1);
  return (
    <div class="player" style={{ translate: `${place()[0]}px ${place()[1]}px`, width: `${Math.max(phone ? 124 : 164, Math.ceil(across() * scale()) + 2)}px` }}>
      <div class="window-bar" onPointerDown={drag}><span class="grow">Preview</span><IconButton icon="close" label="Close the preview (F7)" onClick={() => toggle("preview")} /></div>
      <div class="player-stage" style={{ background: BACKDROPS[ui.backdrop][0] }}>
        <canvas ref={(el) => { canvas = el; }} class={{ pixels: scale() >= wholeScale(1) }} style={{ width: `${across() * scale()}px`, height: `${down() * scale()}px` }} role="img" aria-label="Preview" />
      </div>
      <div class="row">
        <Show when={moving()}><IconButton icon={playing() ? "pause" : "play"} label={playing() ? "Pause" : "Play"} onClick={() => setPlaying(!playing())} /></Show>
        <button type="button" class="tiny" title="Preview size" disabled={wholeScale(most()) <= wholeScale(1)} onClick={() => setSize(size() >= 4 || wholeScale(size() + 1) > most() ? 1 : size() + 1)}>{scale() < wholeScale(1) ? "Fit" : `${Math.min(size(), Math.round(scale() / wholeScale(1)))}×`}</button>
        <span class="backdrops">
          <For each={Object.keys(BACKDROPS) as Backdrop[]}>{(b) => <button type="button" class={["dot", { on: ui.backdrop === b }]} aria-label={`Background: ${b}`} title={b} style={{ background: b === "checker" ? "repeating-conic-gradient(#777 0 25%, #aaa 0 50%) 0 0/8px 8px" : BACKDROPS[b][0] }} onClick={() => set({ backdrop: b })} />}</For>
        </span>
      </div>
      <Show when={holds() && things().length}>
        <select aria-label="Held item" value={held()} onChange={(e) => setHeld(e.currentTarget.value)}>
          <option value="">Empty hand</option>
          <For each={things()}>{(t) => <option value={t.id} selected={t.id === held()}>{t.name}</option>}</For>
        </select>
      </Show>
    </div>
  );
};
