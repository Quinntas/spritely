/** Chosen pixels: a rectangle, and a mask over it when not all of it is chosen. */
import { linePoints } from "../../shared/script.ts";

export interface Rect { x: number; y: number; w: number; h: number }
export interface Selection extends Rect { mask?: Uint8Array }
export type Join = "new" | "add" | "take" | "both";

export const holds = (s: Selection, x: number, y: number): boolean =>
  x >= s.x && y >= s.y && x < s.x + s.w && y < s.y + s.h && (!s.mask || s.mask[(y - s.y) * s.w + x - s.x] === 1);

export const spread = (s: Selection | undefined, w: number, h: number): Uint8Array => {
  const out = new Uint8Array(w * h);
  if (s) for (let y = Math.max(0, s.y); y < Math.min(h, s.y + s.h); y++) for (let x = Math.max(0, s.x); x < Math.min(w, s.x + s.w); x++) if (holds(s, x, y)) out[y * w + x] = 1;
  return out;
};

export const cropped = (all: Uint8Array, w: number, h: number): Selection | undefined => {
  let [x0, y0, x1, y1, n] = [w, h, -1, -1, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (all[y * w + x]) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (!n) return undefined;
  const r = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  if (n === r.w * r.h) return r;
  const mask = new Uint8Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) mask.set(all.subarray((y + r.y) * w + r.x, (y + r.y) * w + r.x + r.w), y * r.w);
  return { ...r, mask };
};

export const joinTo = (old: Selection | undefined, more: Uint8Array, how: Join, w: number, h: number): Selection | undefined => {
  if (how === "new" || (!old && how === "add")) return cropped(more, w, h);
  const all = spread(old, w, h);
  for (let i = 0; i < all.length; i++) all[i] = how === "add" ? all[i] | more[i] : how === "take" ? all[i] & (more[i] ^ 1) : all[i] & more[i];
  return cropped(all, w, h);
};

/** The inside of a line drawn by hand, the line with it. */
export const lassoed = (points: readonly (readonly [number, number])[], w: number, h: number): Uint8Array => {
  const out = new Uint8Array(w * h);
  const last = points.length - 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let inside = false;
    for (let i = 0, j = last; i <= last; j = i++) {
      const [ax, ay] = points[i], [bx, by] = points[j];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    if (inside) out[y * w + x] = 1;
  }
  points.forEach((p, i) => { const q = points[i ? i - 1 : last]; for (const [x, y] of linePoints(q[0], q[1], p[0], p[1])) if (x >= 0 && y >= 0 && x < w && y < h) out[y * w + x] = 1; });
  return out;
};

/** Pixels of the colour at a point: those that touch, or all of them. */
export const alike = (px: Uint8Array, w: number, h: number, x: number, y: number, joined: boolean): Uint8Array => {
  const out = new Uint8Array(w * h);
  const at = y * w + x;
  const value = px[at];
  if (!joined) { for (let i = 0; i < px.length; i++) if (px[i] === value) out[i] = 1; return out; }
  const stack = [at];
  out[at] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    const cx = i % w;
    for (const n of [cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, i - w, i + w]) if (n >= 0 && n < px.length && !out[n] && px[n] === value) { out[n] = 1; stack.push(n); }
  }
  return out;
};
