/** Where drawings are on the page, for remarks made by pointing at them. */
import { createSignal } from "solid-js";
import type { SpriteDoc } from "../shared/doc.ts";

/** Whether the pointer makes remarks instead of what it does otherwise. */
export const [marking, setMarking] = createSignal(false);

export interface Surface {
  of: () => { sprite: string; take?: string } | undefined;
  doc: () => SpriteDoc | undefined;
  frame: () => number;
  /** From the page to pixels of the art, with fractions, and back. */
  toArt: (x: number, y: number) => [number, number];
  toPage: (x: number, y: number) => [number, number];
  /** The drawing surface itself, which shows one frame at a time. */
  main?: boolean;
}
export const surfaces = new Map<Element, Surface>();
export const surface = (el: Element, s: Surface): (() => void) => { surfaces.set(el, s); return () => void surfaces.delete(el); };
