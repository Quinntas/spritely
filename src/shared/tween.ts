/**
 * In-between frames without a model: every pixel of one drawing looks for its
 * place in the other, neighbours agree on a common movement, and whole pixels
 * travel part of the way. No colours are mixed and nothing is blurred.
 */
import { blankFrame, type Frame, type SpriteDoc } from "./doc.ts";

const PATCH = 2;

/** Whole-pixel movement of each pixel of `a` towards `b`; packed dx, dy pairs. */
export const flow = (a: Uint8Array, b: Uint8Array, w: number, h: number): Int8Array => {
  const reach = Math.min(10, Math.max(3, Math.round(Math.max(w, h) / 6)));
  const steps: [number, number, number][] = [];
  for (let dy = -reach; dy <= reach; dy++)
    for (let dx = -reach; dx <= reach; dx++) steps.push([dx, dy, Math.hypot(dx, dy) * 0.35]);
  steps.sort((p, q) => p[2] - q[2]);
  const at = (px: Uint8Array, x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : px[y * w + x]);
  let field = new Int8Array(w * h * 2);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!a[y * w + x]) continue;
      let best = Number.POSITIVE_INFINITY;
      for (const [dx, dy, far] of steps) {
        if (far >= best) break;
        if (!at(b, x + dx, y + dy)) continue;
        let cost = far;
        for (let j = -PATCH; j <= PATCH && cost < best; j++)
          for (let i = -PATCH; i <= PATCH; i++) {
            const p = at(a, x + i, y + j);
            const q = at(b, x + dx + i, y + dy + j);
            if (p !== q) cost += !p || !q ? 1.4 : 0.8;
          }
        if (cost < best) {
          best = cost;
          field[(y * w + x) * 2] = dx;
          field[(y * w + x) * 2 + 1] = dy;
        }
      }
    }
  /* neighbours vote, so parts move as one piece instead of scattering */
  for (let round = 0; round < 3; round++) {
    const next = field.slice();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (!a[y * w + x]) continue;
        const votes = new Map<number, number>();
        let top = 0;
        let winner = 0;
        for (let j = -2; j <= 2; j++)
          for (let i = -2; i <= 2; i++) {
            const nx = x + i;
            const ny = y + j;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h || !a[ny * w + nx]) continue;
            const k = (ny * w + nx) * 2;
            const key = (field[k] + 128) * 256 + field[k + 1] + 128;
            const count = (votes.get(key) ?? 0) + (i === 0 && j === 0 ? 1.5 : 1);
            votes.set(key, count);
            if (count > top) { top = count; winner = key; }
          }
        next[(y * w + x) * 2] = (winner >> 8) - 128;
        next[(y * w + x) * 2 + 1] = (winner & 255) - 128;
      }
    field = next;
  }
  return field;
};

const warp = (px: Uint8Array, field: Int8Array, w: number, h: number, t: number): Uint8Array => {
  const out = new Uint8Array(w * h);
  const round = (v: number) => Math.sign(v) * Math.floor(Math.abs(v) + 0.5 - 1e-6);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = px[y * w + x];
      if (!v) continue;
      const k = (y * w + x) * 2;
      const nx = x + round(field[k] * t);
      const ny = y + round(field[k + 1] * t);
      if (nx >= 0 && ny >= 0 && nx < w && ny < h) out[ny * w + nx] = v;
    }
  return out;
};

export const tweenCel = (a: Uint8Array, b: Uint8Array, w: number, h: number, t: number): Uint8Array => {
  let same = true;
  for (let i = 0; i < a.length && same; i++) same = a[i] === b[i];
  if (same) return a.slice();
  if (a.every((v) => !v) || b.every((v) => !v)) return (t < 0.5 ? a : b).slice();
  const forward = warp(a, flow(a, b, w, h), w, h, t);
  const backward = warp(b, flow(b, a, w, h), w, h, 1 - t);
  /* the nearer drawing leads; the other only fills where both agree something is */
  const [lead, help] = t <= 0.5 ? [forward, backward] : [backward, forward];
  const out = lead.slice();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (out[i]) continue;
      const around = new Map<number, number>();
      let solid = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx;
        const ny = y + dy;
        const v = nx >= 0 && ny >= 0 && nx < w && ny < h ? lead[ny * w + nx] : 0;
        if (v) { solid++; around.set(v, (around.get(v) ?? 0) + 1); }
      }
      if (help[i] && solid >= 2) out[i] = help[i];
      else if (solid >= 3) out[i] = [...around].sort((p, q) => q[1] - p[1])[0][0];
    }
  /* drop specks that lost their part */
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!out[i]) continue;
      let near = 0;
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          if ((j || k) && x + k >= 0 && y + j >= 0 && x + k < w && y + j < h && out[(y + j) * w + x + k]) near++;
      if (near === 0) out[i] = 0;
    }
  return out;
};

export const tweenFrames = (doc: SpriteDoc, from: number, to: number, count: number): Frame[] => {
  const a = doc.frames[from];
  const b = doc.frames[to];
  return Array.from({ length: count }, (_, n) => {
    const t = (n + 1) / (count + 1);
    const frame = blankFrame(doc, Math.round(a.ms));
    frame.cels = a.cels.map((cel, layer) => tweenCel(cel, b.cels[layer], doc.w, doc.h, t));
    for (const [name, p] of Object.entries(a.anchors)) {
      const q = b.anchors[name];
      if (!q) continue;
      frame.anchors[name] = {
        x: Math.round(p.x + (q.x - p.x) * t),
        y: Math.round(p.y + (q.y - p.y) * t),
        ...(p.angle !== undefined && q.angle !== undefined ? { angle: Math.round(p.angle + (((q.angle - p.angle + 540) % 360) - 180) * t) } : {}),
      };
    }
    return frame;
  });
};
