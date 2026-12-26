/** The sprite as the game shows it: moving, at real size, holding something, or repeated as ground. */
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { type Clip, contentBox, flatten, playOrder, type SpriteDoc } from "../../shared/doc.ts";
import { docOf, needDoc, sprites, state } from "../state.ts";
import { frameAt, onClock, pictureOf, still, wholeScale } from "../view.tsx";
import { BACKDROPS, type Backdrop } from "./canvas.tsx";
import { IconButton } from "./parts.tsx";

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

export const Player = (props: { doc: SpriteDoc; clip?: Clip; frame: number; tick: number; backdrop: Backdrop; onBackdrop: (b: Backdrop) => void }) => {
  let canvas!: HTMLCanvasElement;
  const [playing, setPlaying] = createSignal(!still.matches);
  const [size, setSize] = createSignal(2);
  const [held, setHeld] = createSignal("");
  const things = createMemo(() => sprites().filter((s) => s.kind === "item"));
  const holds = createMemo(() => props.doc.frames.some((f) => f.anchors.hand));
  createEffect(() => [held(), state.sprites[held()]?.rev] as const, ([id, rev]) => { if (id && rev) needDoc(id, rev); });
  const scale = () => { const most = 150 / Math.max(props.doc.w, props.doc.h); return Math.min(wholeScale(size()), Math.max(wholeScale(1), wholeScale(most))); };
  const [ready, setReady] = createSignal(false);
  onSettled(() => { setReady(true); });

  createEffect(
    () => [ready(), props.doc, props.clip, playing() ? -1 : props.frame, props.tick, held() ? docOf(held()) : undefined] as const,
    ([on, doc, clip, fixed, , item]) => {
      if (!on) return;
      const g = canvas.getContext("2d")!;
      const range = clip ?? { from: 0, to: doc.frames.length - 1, loop: "loop" as const };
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

  const moving = () => (props.clip ? props.clip.to > props.clip.from : props.doc.frames.length > 1);
  return (
    <div class="player">
      <div class="player-stage" style={{ background: BACKDROPS[props.backdrop][0] }}>
        <canvas ref={(el) => { canvas = el; }} class="pixels" style={{ width: `${props.doc.w * scale()}px`, height: `${props.doc.h * scale()}px` }} role="img" aria-label="Preview" />
      </div>
      <div class="row">
        <Show when={moving()}><IconButton icon={playing() ? "pause" : "play"} label={playing() ? "Pause" : "Play"} onClick={() => setPlaying(!playing())} /></Show>
        <button type="button" class="tiny" title="Preview size" onClick={() => setSize(size() >= 4 ? 1 : size() + 1)}>{size()}×</button>
        <span class="backdrops">
          <For each={Object.keys(BACKDROPS) as Backdrop[]}>{(b) => <button type="button" class={["dot", { on: props.backdrop === b }]} aria-label={`Background: ${b}`} title={b} style={{ background: b === "checker" ? "repeating-conic-gradient(#777 0 25%, #aaa 0 50%) 0 0/8px 8px" : BACKDROPS[b][0] }} onClick={() => props.onBackdrop(b)} />}</For>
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
