/** Drawing sprites on screen: cached pictures, one clock for everything that moves. */
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onSettled } from "solid-js";
import { marking, surface } from "./surfaces.ts";
import { type Clip, colorWords, flatten, type Frame, playOrder, type SpriteDoc } from "../shared/doc.ts";

const pictures = new WeakMap<Frame, { colors: string[]; layers: unknown; image: ImageData }>();

export const pictureOf = (doc: SpriteDoc, index: number, fresh = false): ImageData => {
  const frame = doc.frames[Math.min(index, doc.frames.length - 1)];
  const known = pictures.get(frame);
  if (!fresh && known && known.colors === doc.colors && known.layers === doc.layers) return known.image;
  const image = known?.image.width === doc.w && known.image.height === doc.h ? known.image : new ImageData(doc.w, doc.h);
  const words = colorWords(doc.colors);
  const px = flatten(doc, doc.frames.indexOf(frame));
  const out = new Uint32Array(image.data.buffer);
  for (let i = 0; i < px.length; i++) out[i] = words[px[i]];
  pictures.set(frame, { colors: doc.colors, layers: doc.layers, image });
  return image;
};

/** Largest size at which every art pixel covers the same whole number of screen pixels. */
export const wholeScale = (target: number): number => {
  const dpr = devicePixelRatio || 1;
  const n = target * dpr;
  return n >= 1 ? Math.floor(n + 1e-6) / dpr : 1 / Math.ceil(1 / n) / dpr;
};

const clock = new Set<(now: number) => void>();
let turning = false;
const turn = (now: number) => {
  for (const f of clock) f(now);
  if (clock.size) requestAnimationFrame(turn);
  else turning = false;
};
export const onClock = (f: (now: number) => void): (() => void) => {
  clock.add(f);
  if (!turning) { turning = true; requestAnimationFrame(turn); }
  return () => void clock.delete(f);
};

/** Frame shown at a moment. */
export const frameAt = (doc: SpriteDoc, order: readonly number[], once: boolean, time: number): number => {
  if (order.length < 2) return order[0] ?? 0;
  let total = 0;
  for (const i of order) total += doc.frames[i]?.ms ?? 100;
  /* things that play once rest a moment on the last picture */
  const round = once ? total + 700 : total;
  let t = time % round;
  for (const i of order) {
    t -= doc.frames[i]?.ms ?? 100;
    if (t < 0) return i;
  }
  return order[order.length - 1];
};

export const still = matchMedia("(prefers-reduced-motion: reduce)");

const seen = new IntersectionObserver((entries) => {
  for (const e of entries) e.target.dispatchEvent(new CustomEvent("seen", { detail: e.isIntersecting }));
}, { rootMargin: "200px" });

/** Tells when an element comes near the screen. */
export const onSeen = (el: Element, f: (visible: boolean) => void): (() => void) => {
  const listen = (e: Event) => f((e as CustomEvent<boolean>).detail);
  el.addEventListener("seen", listen);
  seen.observe(el);
  return () => { seen.unobserve(el); el.removeEventListener("seen", listen); };
};

export interface SpriteViewProps {
  doc: SpriteDoc | undefined;
  /** Shows this frame and does not move. */
  frame?: number;
  clip?: Clip;
  /** Screen pixels per art pixel; without it the picture fits `box`. */
  scale?: number;
  box?: number;
  speed?: number;
  /** Changes when the drawing was altered in place. */
  tick?: number;
  class?: string;
  style?: JSX.CSSProperties;
  label?: string;
  /** Whose picture it is, so that remarks can be made on it. */
  of?: { sprite: string; take?: string };
}

export const SpriteView = (props: SpriteViewProps) => {
  let canvas!: HTMLCanvasElement;
  const [visible, setVisible] = createSignal(false);
  let shown = -1;
  const draw = (doc: SpriteDoc, index: number, fresh = false) => {
    if (canvas.width !== doc.w || canvas.height !== doc.h) { canvas.width = doc.w; canvas.height = doc.h; }
    canvas.getContext("2d")!.putImageData(pictureOf(doc, index, fresh), 0, 0);
    shown = index;
  };
  onSettled(() => onSeen(canvas, setVisible));
  createEffect(
    () => [props.doc, props.frame, props.clip, props.speed ?? 1, props.tick, visible(), marking() && !!props.of] as const,
    ([doc, frame, clip, speed, tick, on, held]) => {
      if (!doc || !on) return;
      /* what one points at stands still */
      if (held && shown >= 0 && shown < doc.frames.length) return draw(doc, frame ?? shown, tick !== undefined);
      shown = -1;
      if (frame !== undefined) return draw(doc, frame, tick !== undefined);
      const range = clip ?? doc.clips[0] ?? { from: 0, to: doc.frames.length - 1, loop: "loop" as const, name: "" };
      const order = playOrder(range).filter((i) => i < doc.frames.length);
      draw(doc, order[0] ?? 0, tick !== undefined);
      if (order.length < 2 || still.matches) return;
      return onClock((now) => {
        const next = frameAt(doc, order, range.loop === "once", now * speed);
        if (next !== shown) draw(doc, next, tick !== undefined);
      });
    },
  );
  onSettled(() => {
    const flat = (x: number, y: number, back: boolean): [number, number] => {
      const r = canvas.getBoundingClientRect();
      return back ? [r.left + (x / canvas.width) * r.width, r.top + (y / canvas.height) * r.height] : [((x - r.left) / r.width) * canvas.width, ((y - r.top) / r.height) * canvas.height];
    };
    return surface(canvas, { of: () => props.of, doc: () => props.doc, frame: () => Math.max(0, shown), toArt: (x, y) => flat(x, y, false), toPage: (x, y) => flat(x, y, true) });
  });
  const size = () => {
    const doc = props.doc;
    if (!doc) return { width: "0px", height: "0px" };
    const scale = props.scale ?? wholeScale(Math.min(24, (props.box ?? 96) / Math.max(doc.w, doc.h)));
    return { width: `${doc.w * scale}px`, height: `${doc.h * scale}px` };
  };
  return <canvas ref={(el) => { canvas = el; }} class={["pixels", props.class]} style={{ ...size(), ...props.style }} role={props.label ? "img" : undefined} aria-label={props.label} aria-hidden={props.label ? undefined : "true"} />;
};
