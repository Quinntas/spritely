/** Pictures from elsewhere made into real pixel art: find the true pixel grid, shrink to it, limit the colours. */
import { type Lab, labDistance, rgbToHex, rgbToLab } from "./palette.ts";

export interface Rgba {
  w: number;
  h: number;
  data: Uint8ClampedArray | Uint8Array;
}

/**
 * The size of one art pixel in screen pixels, 1 when the picture is not
 * enlarged. Edges of enlarged art fall on a regular grid; this measures which.
 */
export const detectScale = (img: Rgba): { scale: number; ox: number; oy: number } => {
  const { w, h, data } = img;
  const columns = new Float64Array(w);
  const rows = new Float64Array(h);
  const differ = (i: number, j: number) => {
    const alpha = Math.abs(data[i + 3] - data[j + 3]);
    if (data[i + 3] < 16 && data[j + 3] < 16) return 0;
    const d = Math.abs(data[i] - data[j]) + Math.abs(data[i + 1] - data[j + 1]) + Math.abs(data[i + 2] - data[j + 2]) + alpha;
    return d > 36 ? 1 : 0;
  };
  for (let y = 0; y < h; y++)
    for (let x = 1; x < w; x++) {
      const i = (y * w + x) * 4;
      columns[x] += differ(i, i - 4);
      if (y) rows[y] += differ(i, i - w * 4);
    }
  const fit = (edges: Float64Array, size: number): { n: number; offset: number; share: number }[] => {
    const total = edges.reduce((s, v) => s + v, 0);
    if (!total) return [];
    const out: { n: number; offset: number; share: number }[] = [];
    for (let n = 2; n <= Math.min(64, size / 4); n++) {
      const bins = new Float64Array(n);
      for (let x = 1; x < size; x++) bins[x % n] += edges[x];
      let offset = 0;
      for (let i = 1; i < n; i++) if (bins[i] > bins[offset]) offset = i;
      out.push({ n, offset, share: bins[offset] / total });
    }
    return out;
  };
  const cx = fit(columns, w);
  const cy = fit(rows, h);
  let best = { scale: 1, ox: 0, oy: 0 };
  for (const c of cx) {
    const r = cy.find((v) => v.n === c.n);
    if (r && c.share > 0.86 && r.share > 0.86) best = { scale: c.n, ox: c.offset, oy: r.offset };
  }
  return best;
};

/** Shrinks to one sample per art pixel, taking the most common colour of each square. */
export const shrink = (img: Rgba, scale: number, ox = 0, oy = 0): Rgba => {
  if (scale <= 1) return img;
  const sx = ox % scale;
  const sy = oy % scale;
  const w = Math.max(1, Math.floor((img.w - sx) / scale));
  const h = Math.max(1, Math.floor((img.h - sy) / scale));
  const data = new Uint8ClampedArray(w * h * 4);
  const inset = scale >= 5 ? Math.floor(scale / 5) : 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const votes = new Map<number, { n: number; i: number }>();
      let top = { n: 0, i: 0 };
      for (let j = inset; j < scale - inset; j++)
        for (let k = inset; k < scale - inset; k++) {
          const px = Math.floor(sx + x * scale + k);
          const py = Math.floor(sy + y * scale + j);
          if (px >= img.w || py >= img.h) continue;
          const i = (py * img.w + px) * 4;
          const key = img.data[i + 3] < 128 ? -1 : ((img.data[i] >> 3) << 10) | ((img.data[i + 1] >> 3) << 5) | (img.data[i + 2] >> 3);
          const vote = votes.get(key) ?? { n: 0, i };
          vote.n++;
          votes.set(key, vote);
          if (vote.n > top.n) top = vote;
        }
      const o = (y * w + x) * 4;
      if (img.data[top.i + 3] >= 128) {
        data.set(img.data.subarray(top.i, top.i + 3), o);
        data[o + 3] = 255;
      }
    }
  return { w, h, data };
};

/** Makes the flat colour that touches the corners transparent, from the outside in. */
export const dropBackground = (img: Rgba, tolerance = 0.06): Rgba => {
  const { w, h } = img;
  const data = new Uint8ClampedArray(img.data);
  const lab = (i: number): Lab => rgbToLab(data[i], data[i + 1], data[i + 2]);
  const corners = [0, w - 1, (h - 1) * w, h * w - 1].filter((p) => data[p * 4 + 3] > 128);
  if (corners.length < 3) return img;
  const key = lab(corners[0] * 4);
  if (corners.some((p) => labDistance(lab(p * 4), key) > tolerance)) return img;
  const seen = new Uint8Array(w * h);
  const queue: number[] = [];
  for (let x = 0; x < w; x++) queue.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) queue.push(y * w, y * w + w - 1);
  while (queue.length) {
    const p = queue.pop()!;
    if (seen[p]) continue;
    seen[p] = 1;
    if (data[p * 4 + 3] >= 128 && labDistance(lab(p * 4), key) > tolerance) continue;
    data[p * 4 + 3] = 0;
    const x = p % w;
    if (x) queue.push(p - 1);
    if (x < w - 1) queue.push(p + 1);
    if (p >= w) queue.push(p - w);
    if (p < w * (h - 1)) queue.push(p + w);
  }
  return { w, h, data };
};

/** Indexed pixels, with at most `limit` colours or only those of a palette. */
export const quantize = (img: Rgba, options: { palette?: readonly string[]; limit?: number }): { px: Uint8Array; colors: string[] } => {
  const count = new Map<string, number>();
  const hexes: (string | undefined)[] = [];
  for (let i = 0; i < img.data.length; i += 4) {
    const hex = img.data[i + 3] < 128 ? undefined : rgbToHex(img.data[i], img.data[i + 1], img.data[i + 2]);
    hexes.push(hex);
    if (hex) count.set(hex, (count.get(hex) ?? 0) + 1);
  }
  const labs = new Map([...count.keys()].map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [hex, rgbToLab((n >> 16) & 255, (n >> 8) & 255, n & 255)] as const;
  }));
  let colors: string[];
  if (options.palette?.length) colors = [...options.palette].slice(0, 255);
  else {
    const limit = Math.min(255, options.limit ?? 32);
    colors = [...count.keys()];
    if (colors.length > limit) {
      /* start with the commonest colour, then keep adding the most missed one */
      const sorted = [...count].sort((a, b) => b[1] - a[1]);
      colors = [sorted[0][0]];
      const gap = new Map(sorted.map(([hex]) => [hex, labDistance(labs.get(hex)!, labs.get(colors[0])!)]));
      while (colors.length < limit) {
        let pick = "";
        let worst = 0;
        for (const [hex, n] of sorted) {
          const missed = gap.get(hex)! * Math.sqrt(n);
          if (missed > worst) { worst = missed; pick = hex; }
        }
        if (!pick) break;
        colors.push(pick);
        for (const [hex, d] of gap) gap.set(hex, Math.min(d, labDistance(labs.get(hex)!, labs.get(pick)!)));
      }
    }
  }
  const targets = colors.map((hex) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return rgbToLab((n >> 16) & 255, (n >> 8) & 255, n & 255);
  });
  const chosen = new Map<string, number>();
  for (const [hex, lab] of labs) {
    let best = 0;
    for (let i = 1; i < targets.length; i++) if (labDistance(lab, targets[i]) < labDistance(lab, targets[best])) best = i;
    chosen.set(hex, best);
  }
  /* only what is really used stays */
  const kept: number[] = [...new Set(chosen.values())].sort((a, b) => a - b);
  const px = new Uint8Array(img.w * img.h);
  hexes.forEach((hex, i) => {
    if (hex) px[i] = kept.indexOf(chosen.get(hex)!) + 1;
  });
  return { px, colors: kept.map((i) => colors[i]) };
};
