/** The drawing surface: zoom, pan, tools, and everything laid over the picture. */
import { createEffect, createSignal, onSettled, untrack } from "solid-js";
import { playOrder, type SpriteDoc } from "../../shared/doc.ts";
import { linePoints } from "../../shared/script.ts";
import { sayBusy, type Session } from "../session.ts";
import { project } from "../state.ts";
import { surface } from "../surfaces.ts";
import { onClock, pictureOf } from "../view.tsx";
import { taken } from "./parts.tsx";
import { movedCel, withCel, withColor } from "../../shared/edit.ts";
import type { EditorState } from "./editor-state.ts";
import { alike, holds, type Join, joinTo, lassoed, type Selection } from "./selection.ts";
import { type Backdrop, set, type Tool, ui } from "./tools.ts";

/** What menus and the status bar do with the drawing surface in front. */
export const stage = { fit: () => {}, zoom: (_by: number) => {}, zoomTo: (_n: number) => {} };
export const [zoomNow, setZoomNow] = createSignal(100);
export const [cursor, setCursor] = createSignal<[number, number] | undefined>(undefined);

export const BACKDROPS: Record<Backdrop, [string, string]> = { checker: ["#6e6e6e", "#7b7b7b"], dark: ["#1a1a1a", "#1a1a1a"], light: ["#e9e9e9", "#e9e9e9"], sky: ["#7fb4d8", "#7fb4d8"] };

const tinted = (doc: SpriteDoc, frame: number, rgb: [number, number, number]): ImageData => {
  const source = pictureOf(doc, frame);
  const out = new ImageData(new Uint8ClampedArray(source.data), doc.w, doc.h);
  for (let i = 0; i < out.data.length; i += 4) if (out.data[i + 3]) for (let c = 0; c < 3; c++) out.data[i + c] = (out.data[i + c] + rgb[c] * 2) / 3;
  return out;
};

const ellipsePoints = (x0: number, y0: number, x1: number, y1: number): [number, number][] => {
  const [ax, bx, ay, by] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)];
  const w = bx - ax + 1, h = by - ay + 1;
  const inside = (x: number, y: number) => ((x - ax + 0.5) / w - 0.5) ** 2 + ((y - ay + 0.5) / h - 0.5) ** 2 <= 0.25;
  const out: [number, number][] = [];
  for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) if (inside(x, y) && !(inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1))) out.push([x, y]);
  return out;
};
/** Takes the corners out of a line drawn by hand, so that it is one pixel wide everywhere. */
const thinned = (points: [number, number][]): [number, number][] => {
  const out: [number, number][] = [];
  points.forEach((p, i) => {
    const a = out.at(-1), b = points[i + 1];
    const corner = a && b && (a[0] === p[0] || a[1] === p[1]) && (b[0] === p[0] || b[1] === p[1]) && a[0] !== b[0] && a[1] !== b[1];
    if (!corner) out.push(p);
  });
  return out;
};
const ZOOMS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 96];

export const Canvas = (props: { session: Session }) => {
  const s = untrack(() => props.session);
  const e: EditorState = s.editor;
  let box!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  const buffer = document.createElement("canvas");
  /** Device pixels per art pixel, and where the art's corner is. */
  let zoom = 8;
  let ox = 0;
  let oy = 0;
  let fitted = true;
  let queued = false;
  let hover: [number, number] | undefined;
  /** Shape being dragged out. */
  let ghost: { points: [number, number][]; color: string } | undefined;
  let loop: [number, number][] | undefined;
  /** The document as it looks during a stroke. */
  let stroke: SpriteDoc | undefined;
  const [space, setSpace] = createSignal(false);

  const shown = () => s.live()?.doc ?? e.peek()?.doc ?? stroke ?? e.doc();
  const shownFrame = () => s.live()?.frame ?? e.frame();

  const stamp = (image: ImageData): HTMLCanvasElement => {
    if (buffer.width !== image.width || buffer.height !== image.height) { buffer.width = image.width; buffer.height = image.height; }
    buffer.getContext("2d")!.putImageData(image, 0, 0);
    return buffer;
  };

  const paint = () => {
    queued = false;
    const doc = shown();
    if (!doc || !canvas) return;
    const g = canvas.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    const { w, h } = doc;
    const W = w * zoom, H = h * zoom;
    const [a, b] = BACKDROPS[ui.backdrop];
    const tile = ui.repeat;
    const area = tile ? [ox - W, oy - H, W * 3, H * 3] : [ox, oy, W, H];
    g.fillStyle = a;
    g.fillRect(area[0], area[1], area[2], area[3]);
    if (a !== b) {
      g.fillStyle = b;
      const cell = Math.max(1, Math.round(8 / Math.max(1, zoom / 4))) * zoom;
      g.save();
      g.beginPath(); g.rect(area[0], area[1], area[2], area[3]); g.clip();
      for (let y = 0; y * cell < area[3]; y++) for (let x = y % 2; x * cell < area[2]; x += 2) g.fillRect(area[0] + x * cell, area[1] + y * cell, cell, cell);
      g.restore();
    }
    const frame = Math.min(shownFrame(), doc.frames.length - 1);
    if (ui.onion && !s.live() && !e.playing()) {
      const clip = e.clip() ?? { from: 0, to: doc.frames.length - 1 };
      g.globalAlpha = 0.32;
      if (frame > clip.from) g.drawImage(stamp(tinted(doc, frame - 1, [255, 60, 60])), ox, oy, W, H);
      if (frame < clip.to) g.drawImage(stamp(tinted(doc, frame + 1, [60, 120, 255])), ox, oy, W, H);
      g.globalAlpha = 1;
    }
    const picture = stamp(pictureOf(doc, frame, true));
    if (tile) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) g.drawImage(picture, ox + x * W, oy + y * H, W, H);
    else g.drawImage(picture, ox, oy, W, H);

    if (ghost) {
      g.fillStyle = ghost.color;
      for (const [x, y] of ghost.points) if (x >= 0 && y >= 0 && x < w && y < h) g.fillRect(ox + x * zoom, oy + y * zoom, zoom, zoom);
    }
    const lines = (step: number, style: string) => {
      g.fillStyle = style;
      for (let x = step; x < w; x += step) g.fillRect(ox + x * zoom, oy, 1, H);
      for (let y = step; y < h; y += step) g.fillRect(ox, oy + y * zoom, W, 1);
    };
    if (ui.grid && !e.playing()) {
      if (zoom >= 9) lines(1, "rgba(128,128,128,.22)");
      const block = project()?.tile ?? 0;
      if (block > 1 && zoom * block >= 16) lines(block, "rgba(200,200,200,.38)");
    }
    const p = project();
    if (ui.guides) {
      const figure = e.meta()?.kind === "character" ? (p?.figure ?? 0) : 0;
      g.fillStyle = "#e879f9";
      g.fillRect(ox, oy + (doc.pivot.y + 1) * zoom, W, 1);
      g.fillRect(ox + Math.floor((doc.pivot.x + 0.5) * zoom), oy, 1, H);
      if (figure) g.fillRect(ox, oy + (doc.pivot.y + 1 - figure) * zoom, W, 1);
    }
    if (ui.guides || ui.tool === "anchor") {
      g.font = `${Math.round(11 * devicePixelRatio)}px "Instrument Sans Variable", sans-serif`;
      for (const [name, at] of Object.entries(doc.frames[frame].anchors)) {
        const x = ox + (at.x + 0.5) * zoom, y = oy + (at.y + 0.5) * zoom, r = Math.max(4, zoom * 0.45);
        g.lineWidth = 3; g.strokeStyle = "rgba(0,0,0,.7)";
        for (let pass = 0; pass < 2; pass++) {
          g.beginPath(); g.arc(x, y, r, 0, 7);
          if (at.angle !== undefined) { const t = (at.angle * Math.PI) / 180; g.moveTo(x, y); g.lineTo(x + Math.cos(t) * zoom * 4, y + Math.sin(t) * zoom * 4); }
          g.stroke();
          g.lineWidth = 1.5; g.strokeStyle = name === ui.anchor ? "#f0abfc" : "#fff";
        }
        g.strokeStyle = "rgba(0,0,0,.8)"; g.lineWidth = 3; g.strokeText(name, x + r + 3, y - r); g.fillStyle = "#fff"; g.fillText(name, x + r + 3, y - r);
      }
    }
    /** Around pixels: black, with white over it, dashed or not. */
    const outline = (r: Selection, dash: number) => {
      const path = new Path2D();
      const at = (x: number, y: number) => [ox + (r.x + x) * zoom + 0.5, oy + (r.y + y) * zoom + 0.5] as const;
      if (!r.mask) path.rect(...at(0, 0), r.w * zoom - 1, r.h * zoom - 1);
      else {
        const on = (x: number, y: number) => x >= 0 && y >= 0 && x < r.w && y < r.h && r.mask![y * r.w + x] === 1;
        /* whole edges in one go, so that the dashes run on */
        for (let y = 0; y <= r.h; y++) for (let x = 0; x < r.w; x++) if (on(x, y) !== on(x, y - 1)) { const from = x; while (x + 1 < r.w && on(x + 1, y) !== on(x + 1, y - 1)) x++; path.moveTo(...at(from, y)); path.lineTo(...at(x + 1, y)); }
        for (let x = 0; x <= r.w; x++) for (let y = 0; y < r.h; y++) if (on(x, y) !== on(x - 1, y)) { const from = y; while (y + 1 < r.h && on(x, y + 1) !== on(x - 1, y + 1)) y++; path.moveTo(...at(x, from)); path.lineTo(...at(x, y + 1)); }
      }
      g.lineWidth = 1;
      g.setLineDash([]); g.strokeStyle = "#000"; g.stroke(path);
      g.setLineDash(dash ? [dash, dash] : []); g.strokeStyle = "#fff"; g.stroke(path);
      g.setLineDash([]);
    };
    for (const [x, y] of e.marks()) { g.lineWidth = 2; g.strokeStyle = "#ff3d3d"; g.strokeRect(ox + x * zoom - 1, oy + y * zoom - 1, zoom + 2, zoom + 2); }
    const selection = e.selection();
    if (selection) outline(selection, 4);
    if (loop) {
      g.beginPath();
      loop.forEach(([x, y], i) => (i ? g.lineTo : g.moveTo).call(g, ox + (x + 0.5) * zoom, oy + (y + 0.5) * zoom));
      g.lineWidth = 3; g.strokeStyle = "#000"; g.stroke(); g.lineWidth = 1; g.strokeStyle = "#fff"; g.stroke();
    }
    if (hover && !s.live() && ["pencil", "eraser", "line", "rect", "ellipse", "fill", "pick"].includes(ui.tool) && zoom >= 3) {
      const n = ["pencil", "eraser"].includes(ui.tool) ? ui.brush : 1;
      const from = Math.floor((n - 1) / 2);
      outline({ x: hover[0] - from, y: hover[1] - from, w: n, h: n }, 0);
    }
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };

  const report = () => setZoomNow(Math.round((zoom / devicePixelRatio) * 100));
  const fit = () => {
    const doc = shown();
    if (!doc || !canvas.width) return;
    const n = ui.repeat ? 3 : 1;
    const room = 16 * devicePixelRatio;
    const best = Math.min((canvas.width - room * 2) / (doc.w * n), (canvas.height - room * 2) / (doc.h * n));
    zoom = Math.max(1, Math.min(48, Math.floor(best)));
    ox = Math.round((canvas.width - doc.w * zoom) / 2);
    oy = Math.round((canvas.height - doc.h * zoom) / 2);
    fitted = true;
    report();
    queue();
  };
  const zoomAt = (next: number, cx: number, cy: number) => {
    const z = Math.max(1, Math.min(96, Math.round(next)));
    if (z === zoom) return;
    ox = Math.round(cx - ((cx - ox) / zoom) * z);
    oy = Math.round(cy - ((cy - oy) / zoom) * z);
    zoom = z;
    fitted = false;
    report();
    queue();
  };
  const nextZoom = (by: number) => (by > 0 ? ZOOMS.find((z) => z > zoom) : ZOOMS.findLast((z) => z < zoom)) ?? zoom;
  const zoomBy = (by: number) => zoomAt(nextZoom(by), canvas.width / 2, canvas.height / 2);

  /* ---- drawing ---- */

  const cellOf = (ev: { clientX: number; clientY: number }): [number, number] => {
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left) * (canvas.width / r.width), y = (ev.clientY - r.top) * (canvas.height / r.height);
    let cx = Math.floor((x - ox) / zoom), cy = Math.floor((y - oy) / zoom);
    const doc = e.doc();
    /* on a repeating tile one can draw on any of the copies */
    if (ui.repeat && doc && cx >= -doc.w && cy >= -doc.h && cx < doc.w * 2 && cy < doc.h * 2) { cx = (cx + doc.w) % doc.w; cy = (cy + doc.h) % doc.h; }
    return [cx, cy];
  };
  type Drag = { move: (x: number, y: number, ev: PointerEvent) => void; end: () => void; cancel: () => void };
  let drag: Drag | undefined;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; zoom: number; x: number; y: number } | undefined;

  const mirrored = (points: [number, number][]): [number, number][] => {
    const { pivot, w, h } = e.doc()!;
    let out = points;
    /* around the middle of the canvas, or the body's middle when that was set apart */
    if (ui.mirrorX) { const twice = pivot.x === Math.floor(w / 2) ? w - 1 : pivot.x * 2; out = [...out, ...out.map(([x, y]): [number, number] => [twice - x, y])]; }
    if (ui.mirrorY) out = [...out, ...out.map(([x, y]): [number, number] => [x, h - 1 - y])];
    return out;
  };
  const blob = (x: number, y: number): [number, number][] => {
    const n = ui.brush, from = Math.floor((n - 1) / 2);
    return Array.from({ length: n * n }, (_, i) => [x - from + (i % n), y - from + Math.floor(i / n)]);
  };
  /** Where the last line ended, for Shift and a click. */
  let ended: [number, number] | undefined;

  const begin = (x: number, y: number, ev: PointerEvent): Drag | undefined => {
    const before = e.doc()!;
    const frame = e.frame(), layer = e.layer();
    const chooses = ["select", "lasso", "wand"].includes(ui.tool);
    const tool: Tool = ev.altKey && !chooses && ui.tool !== "zoom" ? "pick" : ui.tool;
    const second = ev.button === 2;
    const hex = second ? ui.back : ui.color;
    const { w, h } = before;
    const inside = x >= 0 && y >= 0 && x < w && y < h;
    const area = e.selection();
    const open = (px: number, py: number) => px >= 0 && py >= 0 && px < w && py < h && (!area || holds(area, px, py));
    const pick = (px: number, py: number) => { const found = e.colorAt(px, py); if (found) set(second ? { back: found } : { color: found }); };
    switch (tool) {
      case "pick": pick(x, y); return { move: pick, end: () => {}, cancel: () => {} };
      case "zoom": {
        const r = canvas.getBoundingClientRect();
        zoomAt(nextZoom(second || ev.altKey ? -1 : 1), (ev.clientX - r.left) * devicePixelRatio, (ev.clientY - r.top) * devicePixelRatio);
        return undefined;
      }
      case "pencil":
      case "eraser": {
        const [colored, value] = withColor(before, tool === "eraser" ? "" : hex);
        /* a new colour can renumber the others, so the cel comes from the result */
        const base = colored.frames[frame].cels[layer];
        const cel = base.slice();
        const next = withCel(colored, frame, layer, cel);
        const thin = ui.perfect && ui.brush === 1 && tool === "pencil";
        let path: [number, number][] = ev.shiftKey && ended ? linePoints(...ended, x, y) : [[x, y]];
        const put = (points: [number, number][]) => { for (const [cx, cy] of points) for (const [px, py] of mirrored(blob(cx, cy))) if (open(px, py)) cel[py * w + px] = value; };
        put(path);
        stroke = next;
        return {
          move: (px, py) => {
            const last = path.at(-1)!;
            if (last[0] === px && last[1] === py) return;
            const more = ui.repeat ? [[px, py] as [number, number]] : linePoints(...last, px, py).slice(1);
            path = [...path, ...more];
            if (thin) { cel.set(base); put(thinned(path)); } else put(more);
          },
          end: () => { stroke = undefined; ended = path.at(-1); if (cel.some((v, i) => v !== base[i])) e.commit(next, before); },
          cancel: () => { stroke = undefined; },
        };
      }
      case "fill": {
        if (!inside) return undefined;
        const [colored, value] = withColor(before, hex);
        const old = colored.frames[frame].cels[layer];
        const where = alike(old, w, h, x, y, ui.joined);
        const cel = old.map((v, i) => (where[i] && open(i % w, Math.floor(i / w)) ? value : v));
        if (cel.some((v, i) => v !== old[i])) e.commit(withCel(colored, frame, layer, cel), before);
        return undefined;
      }
      case "line":
      case "rect":
      case "ellipse": {
        const shape = (px: number, py: number, even: boolean): [number, number][] => {
          if (tool === "line") {
            if (even) { const d = Math.max(Math.abs(px - x), Math.abs(py - y)); const s = (v: number) => (Math.abs(v) * 2 < d ? 0 : Math.sign(v) * d); return linePoints(x, y, x + s(px - x), y + s(py - y)); }
            return linePoints(x, y, px, py);
          }
          if (even) { const d = Math.max(Math.abs(px - x), Math.abs(py - y)); px = x + (Math.sign(px - x) || 1) * d; py = y + (Math.sign(py - y) || 1) * d; }
          const edge = tool === "ellipse" ? ellipsePoints(x, y, px, py) : [...linePoints(x, y, px, y), ...linePoints(px, y, px, py), ...linePoints(px, py, x, py), ...linePoints(x, py, x, y)];
          if (!ui.filled) return edge;
          const rows = new Map<number, [number, number]>();
          for (const [ex, ey] of edge) { const r = rows.get(ey); rows.set(ey, r ? [Math.min(r[0], ex), Math.max(r[1], ex)] : [ex, ex]); }
          return [...rows].flatMap(([ry, [a, b]]) => Array.from({ length: b - a + 1 }, (_, i): [number, number] => [a + i, ry]));
        };
        const show = (points: [number, number][]) => { ghost = { points: mirrored(tool === "line" ? points.flatMap(([cx, cy]) => blob(cx, cy)) : points), color: hex || "rgba(128,128,128,.7)" }; };
        show([[x, y]]);
        return {
          move: (px, py, event) => show(shape(px, py, event.shiftKey)),
          end: () => {
            const points = ghost?.points ?? [];
            ghost = undefined;
            const [colored, value] = withColor(before, hex);
            const cel = colored.frames[frame].cels[layer].slice();
            for (const [px, py] of points) if (open(px, py)) cel[py * w + px] = value;
            e.commit(withCel(colored, frame, layer, cel), before);
          },
          cancel: () => { ghost = undefined; },
        };
      }
      case "move": {
        if (area) return moving(area, x, y);
        const cel = before.frames[frame].cels[layer];
        let dx = 0, dy = 0;
        return {
          move: (px, py) => { dx = px - x; dy = py - y; stroke = withCel(before, frame, layer, movedCel(cel, w, h, dx, dy)); },
          end: () => { const next = stroke; stroke = undefined; if (next && (dx || dy)) e.commit(next, before); },
          cancel: () => { stroke = undefined; },
        };
      }
      case "select":
      case "lasso":
      case "wand": {
        const how: Join = second || (ev.altKey && !ev.shiftKey) ? "take" : ev.shiftKey && ev.altKey ? "both" : ev.shiftKey ? "add" : "new";
        if (how === "new" && area && holds(area, x, y)) return moving(area, x, y);
        e.forgetLift();
        if (tool === "wand") { e.setSelection(inside ? joinTo(area, alike(before.frames[frame].cels[layer], w, h, x, y, ui.joined), how, w, h) : how === "new" ? undefined : area); return undefined; }
        if (how === "new") e.setSelection(undefined);
        const clamp = (v: number, most: number) => Math.min(most - 1, Math.max(0, v));
        if (tool === "lasso") {
          loop = [[clamp(x, w), clamp(y, h)]];
          return {
            move: (px, py) => { const p: [number, number] = [clamp(px, w), clamp(py, h)], last = loop!.at(-1)!; if (last[0] !== p[0] || last[1] !== p[1]) loop!.push(p); },
            end: () => { const line = loop!; loop = undefined; if (line.length > 2) e.setSelection(joinTo(area, lassoed(line, w, h), how, w, h)); },
            cancel: () => { loop = undefined; e.setSelection(area); },
          };
        }
        const from = [clamp(x, w), clamp(y, h)];
        return {
          move: (px, py) => {
            const X = clamp(px, w), Y = clamp(py, h);
            const box = { x: Math.min(X, from[0]), y: Math.min(Y, from[1]), w: Math.abs(X - from[0]) + 1, h: Math.abs(Y - from[1]) + 1 };
            if (how === "new") return e.setSelection(box);
            const more = new Uint8Array(w * h);
            for (let r = box.y; r < box.y + box.h; r++) more.fill(1, r * w + box.x, r * w + box.x + box.w);
            e.setSelection(joinTo(area, more, how, w, h));
          },
          end: () => {}, cancel: () => e.setSelection(area),
        };
      }
      case "anchor": {
        if (!inside) return undefined;
        const name = ui.anchor;
        const old = before.frames[frame].anchors[name];
        let angle = old?.angle;
        return {
          move: (px, py) => { if (px !== x || py !== y) angle = Math.round((Math.atan2(py - y, px - x) * 180) / Math.PI / 5) * 5; ghost = { points: linePoints(x, y, px, py), color: "rgba(240,171,252,.6)" }; },
          end: () => { ghost = undefined; e.setAnchor(name, { x, y, ...(angle === undefined ? {} : { angle }) }); },
          cancel: () => { ghost = undefined; },
        };
      }
      default: return undefined;
    }
  };
  /** Drags what is chosen. */
  const moving = (area: Selection, x: number, y: number): Drag | undefined => {
    const from = e.lift();
    if (!from) return undefined;
    let dx = 0, dy = 0;
    return {
      move: (px, py) => { dx = px - x; dy = py - y; stroke = e.dropped(from, from.x + dx, from.y + dy); e.setSelection(e.outlineOf(from, from.x + dx, from.y + dy)); },
      end: () => { stroke = undefined; e.setSelection(area); if (dx || dy) e.moveSelection(dx, dy); },
      cancel: () => { stroke = undefined; e.setSelection(area); },
    };
  };
  const down = (ev: PointerEvent) => {
    canvas.setPointerCapture(ev.pointerId);
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pointers.size === 2) {
      drag?.cancel(); drag = undefined;
      const [a, b] = [...pointers.values()];
      pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      queue();
      return;
    }
    if (pointers.size > 2 || !e.doc()) return;
    if (ev.button === 1 || space() || ui.tool === "hand" || s.live() || (e.peek() && !["zoom", "pick"].includes(ui.tool))) {
      let last = [ev.clientX, ev.clientY];
      drag = {
        move: (_x, _y, event) => { ox += Math.round((event.clientX - last[0]) * devicePixelRatio); oy += Math.round((event.clientY - last[1]) * devicePixelRatio); last = [event.clientX, event.clientY]; fitted = false; },
        end: () => {}, cancel: () => {},
      };
      if (ev.button !== 1 && !space() && !["hand", "zoom", "pick"].includes(ui.tool)) sayBusy(s);
      ev.preventDefault();
      return;
    }
    if (e.playing()) e.setPlaying(false);
    const [x, y] = cellOf(ev);
    e.drawing = true;
    drag = begin(x, y, ev);
    queue();
  };
  const move = (ev: PointerEvent) => {
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const r = canvas.getBoundingClientRect();
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      ox += Math.round((x - pinch.x) * devicePixelRatio); oy += Math.round((y - pinch.y) * devicePixelRatio);
      pinch.x = x; pinch.y = y;
      fitted = false;
      zoomAt((pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / Math.max(1, pinch.distance), (x - r.left) * devicePixelRatio, (y - r.top) * devicePixelRatio);
      queue();
      return;
    }
    if (drag) for (const step of ev.getCoalescedEvents?.().length ? ev.getCoalescedEvents() : [ev]) { const [x, y] = cellOf(step); drag.move(x, y, step); }
    hover = ev.pointerType === "touch" ? undefined : cellOf(ev);
    setCursor(cellOf(ev));
    queue();
  };
  const up = (ev: PointerEvent) => {
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) pinch = undefined;
    const d = drag;
    drag = undefined;
    if (ev.type === "pointercancel") d?.cancel(); else d?.end();
    e.drawing = false;
    queue();
  };

  onSettled(() => {
    Object.assign(stage, { fit, zoom: zoomBy, zoomTo: (n: number) => zoomAt(n * Math.max(1, Math.round(devicePixelRatio)), canvas.width / 2, canvas.height / 2) });
    const drop = surface(canvas, {
      main: true, of: () => (s.live() ? undefined : { sprite: e.id, ...(e.peek() ? { take: e.peek()!.id } : {}) }), doc: shown, frame: shownFrame,
      toArt: (x, y) => { const r = canvas.getBoundingClientRect(); return [((x - r.left) * (canvas.width / r.width) - ox) / zoom, ((y - r.top) * (canvas.height / r.height) - oy) / zoom]; },
      toPage: (x, y) => { const r = canvas.getBoundingClientRect(); return [r.left + (ox + x * zoom) * (r.width / canvas.width), r.top + (oy + y * zoom) * (r.height / canvas.height)]; },
    });
    const size = new ResizeObserver(() => {
      const r = box.getBoundingClientRect();
      const [w, h] = [Math.round(r.width * devicePixelRatio), Math.round(r.height * devicePixelRatio)];
      if (canvas.width === w && canvas.height === h) return;
      const [dx, dy] = [w - canvas.width, h - canvas.height];
      canvas.width = w; canvas.height = h;
      if (fitted) fit(); else { ox += Math.round(dx / 2); oy += Math.round(dy / 2); }
      paint();
    });
    size.observe(box);
    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const r = canvas.getBoundingClientRect();
      if (ev.shiftKey || (Math.abs(ev.deltaX) > Math.abs(ev.deltaY) && !ev.ctrlKey)) { ox -= Math.round(ev.deltaX || ev.deltaY); fitted = false; queue(); return; }
      const cx = (ev.clientX - r.left) * devicePixelRatio, cy = (ev.clientY - r.top) * devicePixelRatio;
      const factor = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0018));
      zoomAt(factor > 1 ? Math.max(zoom + 1, zoom * factor) : Math.min(zoom - 1, zoom * factor), cx, cy);
    };
    canvas.addEventListener("wheel", wheel, { passive: false });
    const key = (ev: KeyboardEvent) => { if (ev.code === "Space" && !taken(ev) && !(ev.target as HTMLElement).closest?.("button, a")) { ev.preventDefault(); setSpace(ev.type === "keydown"); } };
    addEventListener("keydown", key);
    addEventListener("keyup", key);
    return () => { drop(); setCursor(undefined); size.disconnect(); canvas.removeEventListener("wheel", wheel); removeEventListener("keydown", key); removeEventListener("keyup", key); };
  });

  /* playing goes through the frames of the clip here */
  createEffect(() => [e.playing(), e.playing() ? e.clip() : undefined, e.shown()] as const, ([on, , doc]) => {
    if (!on || !doc) return;
    const course = untrack(e.course);
    const order = playOrder(course);
    let at = Math.max(0, order.indexOf(untrack(e.frame)));
    if (course.loop === "once" && at === order.length - 1) at = 0;
    let due = 0;
    return onClock((now) => {
      due ||= now + doc.frames[order[at]].ms;
      let moved = false;
      while (now >= due) {
        if (at === order.length - 1 && course.loop === "once") { e.setPlaying(false); return; }
        at = (at + 1) % order.length;
        due = Math.max(due, now - 200) + doc.frames[order[at]].ms;
        moved = true;
      }
      if (moved) e.setFrame(order[at]);
    });
  });

  let known = "";
  createEffect(
    () => [s.live()?.doc ?? e.shown(), e.tick(), e.frame(), e.selection(), e.marks(), e.playing(), s.live()?.tick, s.live()?.frame, ui.tool, ui.onion, ui.grid, ui.guides, ui.repeat, ui.backdrop, ui.anchor, project()?.tile, project()?.figure] as const,
    ([doc, , , , , , , , , , , , repeat]) => {
      const now = doc ? `${doc.w}x${doc.h}${repeat}` : "";
      if (now !== known) { known = now; untrack(fit); }
      queue();
    },
  );

  return (
    <div class="canvas" ref={(el) => { box = el; }}>
      <canvas
        ref={(el) => { canvas = el; }} class={[`tool-${ui.tool}`, { panning: space() || !!s.live() }]} aria-label="Drawing" role="img"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { hover = undefined; setCursor(undefined); queue(); }}
        onContextMenu={(ev) => ev.preventDefault()}
      />
    </div>
  );
};
