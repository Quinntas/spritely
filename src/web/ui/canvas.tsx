/** The drawing surface: zoom, pan, tools, and everything laid over the picture. */
import { createEffect, createSignal, flush, onSettled, untrack } from "solid-js";
import type { SpriteDoc } from "../../shared/doc.ts";
import { linePoints } from "../../shared/script.ts";
import { project } from "../state.ts";
import { pictureOf } from "../view.tsx";
import { taken } from "./parts.tsx";
import { type EditorState, type Rect, withCel, withColor } from "./editor-state.ts";

export type Backdrop = "checker" | "dark" | "light" | "sky";
export const BACKDROPS: Record<Backdrop, [string, string]> = { checker: ["#6e6e6e", "#7b7b7b"], dark: ["#1a1a1a", "#1a1a1a"], light: ["#e9e9e9", "#e9e9e9"], sky: ["#7fb4d8", "#7fb4d8"] };

const tinted = (doc: SpriteDoc, frame: number, rgb: [number, number, number]): ImageData => {
  const source = pictureOf(doc, frame);
  const out = new ImageData(new Uint8ClampedArray(source.data), doc.w, doc.h);
  for (let i = 0; i < out.data.length; i += 4) if (out.data[i + 3]) for (let c = 0; c < 3; c++) out.data[i + c] = (out.data[i + c] + rgb[c] * 2) / 3;
  return out;
};

export const Canvas = (props: { editor: EditorState; live?: { doc: SpriteDoc; frame: number; tick: number }; backdrop: Backdrop; repeat: boolean; onZoom: (percent: number) => void; control: (c: { fit: () => void; zoom: (by: number) => void }) => void }) => {
  const e = untrack(() => props.editor);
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
  /** The document as it looks during a stroke. */
  let stroke: SpriteDoc | undefined;
  const [space, setSpace] = createSignal(false);

  const shown = () => props.live?.doc ?? stroke ?? e.doc();
  const shownFrame = () => props.live?.frame ?? e.frame();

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
    const [a, b] = BACKDROPS[props.backdrop];
    const tile = props.repeat;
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
    if (e.onion() && !props.live) {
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
    if (e.grid()) {
      if (zoom >= 9) lines(1, "rgba(128,128,128,.22)");
      const block = project()?.tile ?? 0;
      if (block > 1 && zoom * block >= 16) lines(block, "rgba(200,200,200,.38)");
    }
    const p = project();
    if (e.guides()) {
      const figure = e.meta()?.kind === "character" ? (p?.figure ?? 0) : 0;
      g.fillStyle = "#e879f9";
      g.fillRect(ox, oy + (doc.pivot.y + 1) * zoom, W, 1);
      g.fillRect(ox + Math.floor((doc.pivot.x + 0.5) * zoom), oy, 1, H);
      if (figure) g.fillRect(ox, oy + (doc.pivot.y + 1 - figure) * zoom, W, 1);
    }
    if (e.guides() || e.tool() === "anchor") {
      g.font = `${Math.round(11 * devicePixelRatio)}px "Instrument Sans Variable", sans-serif`;
      for (const [name, at] of Object.entries(doc.frames[frame].anchors)) {
        const x = ox + (at.x + 0.5) * zoom, y = oy + (at.y + 0.5) * zoom, r = Math.max(4, zoom * 0.45);
        g.lineWidth = 3; g.strokeStyle = "rgba(0,0,0,.7)";
        for (let pass = 0; pass < 2; pass++) {
          g.beginPath(); g.arc(x, y, r, 0, 7);
          if (at.angle !== undefined) { const t = (at.angle * Math.PI) / 180; g.moveTo(x, y); g.lineTo(x + Math.cos(t) * zoom * 4, y + Math.sin(t) * zoom * 4); }
          g.stroke();
          g.lineWidth = 1.5; g.strokeStyle = name === e.anchorName() ? "#f0abfc" : "#fff";
        }
        g.strokeStyle = "rgba(0,0,0,.8)"; g.lineWidth = 3; g.strokeText(name, x + r + 3, y - r); g.fillStyle = "#fff"; g.fillText(name, x + r + 3, y - r);
      }
    }
    const outline = (r: Rect, dash: number) => {
      g.lineWidth = 1;
      const edge = [ox + r.x * zoom + 0.5, oy + r.y * zoom + 0.5, r.w * zoom - 1, r.h * zoom - 1] as const;
      g.setLineDash([]); g.strokeStyle = "#000"; g.strokeRect(...edge);
      g.setLineDash(dash ? [dash, dash] : []); g.strokeStyle = "#fff"; g.strokeRect(...edge);
      g.setLineDash([]);
    };
    for (const [x, y] of e.marks()) { g.lineWidth = 2; g.strokeStyle = "#ff3d3d"; g.strokeRect(ox + x * zoom - 1, oy + y * zoom - 1, zoom + 2, zoom + 2); }
    const selection = e.selection();
    if (selection) outline(selection, 4);
    if (hover && !props.live && ["pencil", "eraser", "line", "rect", "fill", "pick"].includes(e.tool()) && zoom >= 3) {
      const n = ["pencil", "eraser"].includes(e.tool()) ? e.brush() : 1;
      const from = Math.floor((n - 1) / 2);
      outline({ x: hover[0] - from, y: hover[1] - from, w: n, h: n }, 0);
    }
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };

  const report = () => props.onZoom(Math.round((zoom / devicePixelRatio) * 100));
  const fit = () => {
    const doc = shown();
    if (!doc || !canvas.width) return;
    const n = props.repeat ? 3 : 1;
    const room = 24 * devicePixelRatio;
    const best = Math.min((canvas.width - room * 2) / (doc.w * n), (canvas.height - room * 2) / (doc.h * n));
    zoom = Math.max(1, Math.min(64, Math.floor(best)));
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
  const zoomBy = (by: number) => zoomAt(by > 0 ? Math.max(zoom + 1, zoom * 1.25) : Math.min(zoom - 1, zoom / 1.25), canvas.width / 2, canvas.height / 2);

  /* ---- drawing ---- */

  const cellOf = (ev: { clientX: number; clientY: number }): [number, number] => {
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left) * (canvas.width / r.width), y = (ev.clientY - r.top) * (canvas.height / r.height);
    let cx = Math.floor((x - ox) / zoom), cy = Math.floor((y - oy) / zoom);
    const doc = e.doc();
    /* on a repeating tile one can draw on any of the copies */
    if (props.repeat && doc && cx >= -doc.w && cy >= -doc.h && cx < doc.w * 2 && cy < doc.h * 2) { cx = (cx + doc.w) % doc.w; cy = (cy + doc.h) % doc.h; }
    return [cx, cy];
  };
  type Drag = { move: (x: number, y: number, ev: PointerEvent) => void; end: () => void; cancel: () => void };
  let drag: Drag | undefined;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; zoom: number; x: number; y: number } | undefined;

  const mirrored = (points: [number, number][]): [number, number][] => {
    if (!e.mirror()) return points;
    const { pivot, w } = e.doc()!;
    /* around the middle of the canvas, or the body's middle when that was set apart */
    const twice = pivot.x === Math.floor(w / 2) ? w - 1 : pivot.x * 2;
    return [...points, ...points.map(([x, y]): [number, number] => [twice - x, y])];
  };
  const blob = (x: number, y: number): [number, number][] => {
    const n = e.brush(), from = Math.floor((n - 1) / 2);
    return Array.from({ length: n * n }, (_, i) => [x - from + (i % n), y - from + Math.floor(i / n)]);
  };

  const begin = (x: number, y: number, ev: PointerEvent): Drag | undefined => {
    const before = e.doc()!;
    const frame = e.frame(), layer = e.layer();
    const tool = ev.altKey && e.tool() !== "select" ? "pick" : ev.button === 2 ? "eraser" : e.tool();
    const { w, h } = before;
    const inside = x >= 0 && y >= 0 && x < w && y < h;
    const pick = (px: number, py: number) => { const hex = e.colorAt(px, py); if (hex) e.setColor(hex); };
    switch (tool) {
      case "pick": pick(x, y); return { move: pick, end: () => {}, cancel: () => {} };
      case "pencil":
      case "eraser": {
        const [colored, value] = tool === "eraser" ? [before, 0] as const : withColor(before, e.color());
        /* a new colour can renumber the others, so the cel comes from the result */
        const cel = colored.frames[frame].cels[layer].slice();
        const next = withCel(colored, frame, layer, cel);
        let last: [number, number] = [x, y];
        let touched = false;
        const put = (points: [number, number][]) => {
          for (const [cx, cy] of points) for (const [px, py] of mirrored(blob(cx, cy))) if (px >= 0 && py >= 0 && px < w && py < h && cel[py * w + px] !== value) { cel[py * w + px] = value; touched = true; }
        };
        put([[x, y]]);
        stroke = next;
        return {
          move: (px, py) => { put(props.repeat ? [[px, py]] : linePoints(last[0], last[1], px, py)); last = [px, py]; },
          end: () => { stroke = undefined; if (touched) e.commit(next, before); },
          cancel: () => { stroke = undefined; },
        };
      }
      case "fill": {
        if (!inside) return undefined;
        const [colored, value] = withColor(before, e.color());
        const cel = colored.frames[frame].cels[layer].slice();
        const old = cel[y * w + x];
        if (old === value) return undefined;
        const stack = [[x, y]];
        while (stack.length) {
          const [cx, cy] = stack.pop()!;
          if (cx < 0 || cy < 0 || cx >= w || cy >= h || cel[cy * w + cx] !== old) continue;
          cel[cy * w + cx] = value;
          stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
        }
        e.commit(withCel(colored, frame, layer, cel), before);
        return undefined;
      }
      case "line":
      case "rect": {
        const shape = (px: number, py: number, square: boolean): [number, number][] => {
          if (tool === "line") {
            if (square) { const d = Math.max(Math.abs(px - x), Math.abs(py - y)); const s = (v: number) => (Math.abs(v) * 2 < d ? 0 : Math.sign(v) * d); return linePoints(x, y, x + s(px - x), y + s(py - y)); }
            return linePoints(x, y, px, py);
          }
          if (square) { const d = Math.max(Math.abs(px - x), Math.abs(py - y)); px = x + (Math.sign(px - x) || 1) * d; py = y + (Math.sign(py - y) || 1) * d; }
          return [...linePoints(x, y, px, y), ...linePoints(px, y, px, py), ...linePoints(px, py, x, py), ...linePoints(x, py, x, y)];
        };
        const show = (points: [number, number][]) => { ghost = { points: mirrored(points), color: e.color() }; };
        show([[x, y]]);
        return {
          move: (px, py, event) => show(shape(px, py, event.shiftKey)),
          end: () => {
            const points = ghost?.points ?? [];
            ghost = undefined;
            const [colored, value] = withColor(before, e.color());
            const cel = colored.frames[frame].cels[layer].slice();
            for (const [px, py] of points) if (px >= 0 && py >= 0 && px < w && py < h) cel[py * w + px] = value;
            e.commit(withCel(colored, frame, layer, cel), before);
          },
          cancel: () => { ghost = undefined; },
        };
      }
      case "select": {
        const s = e.selection();
        if (s && x >= s.x && y >= s.y && x < s.x + s.w && y < s.y + s.h) {
          const from = e.lift();
          if (!from) return undefined;
          let dx = 0, dy = 0;
          return {
            move: (px, py) => { dx = px - x; dy = py - y; stroke = e.dropped(from, from.rect.x + dx, from.rect.y + dy); e.setSelection({ ...s, x: s.x + dx, y: s.y + dy }); },
            end: () => { stroke = undefined; e.setSelection(s); flush(); if (dx || dy) e.moveSelection(dx, dy); },
            cancel: () => { stroke = undefined; e.setSelection(s); },
          };
        }
        e.forgetLift();
        e.setSelection(undefined);
        const clamp = (v: number, most: number) => Math.min(most - 1, Math.max(0, v));
        const from = [clamp(x, w), clamp(y, h)];
        return {
          move: (px, py) => { const X = clamp(px, w), Y = clamp(py, h); e.setSelection({ x: Math.min(X, from[0]), y: Math.min(Y, from[1]), w: Math.abs(X - from[0]) + 1, h: Math.abs(Y - from[1]) + 1 }); },
          end: () => {}, cancel: () => e.setSelection(undefined),
        };
      }
      case "anchor": {
        if (!inside) return undefined;
        const name = e.anchorName().trim() || "hand";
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
    if (ev.button === 1 || space() || e.tool() === "hand" || props.live) {
      let last = [ev.clientX, ev.clientY];
      drag = {
        move: (_x, _y, event) => { ox += Math.round((event.clientX - last[0]) * devicePixelRatio); oy += Math.round((event.clientY - last[1]) * devicePixelRatio); last = [event.clientX, event.clientY]; fitted = false; },
        end: () => {}, cancel: () => {},
      };
      ev.preventDefault();
      return;
    }
    const [x, y] = cellOf(ev);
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
    queue();
  };
  const up = (ev: PointerEvent) => {
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) pinch = undefined;
    const d = drag;
    drag = undefined;
    if (ev.type === "pointercancel") d?.cancel(); else d?.end();
    queue();
  };

  onSettled(() => {
    props.control({ fit, zoom: zoomBy });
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
    return () => { size.disconnect(); canvas.removeEventListener("wheel", wheel); removeEventListener("keydown", key); removeEventListener("keyup", key); };
  });

  let known = "";
  createEffect(
    () => [e.doc(), e.tick(), e.frame(), e.onion(), e.grid(), e.guides(), e.selection(), e.marks(), e.tool(), e.anchorName(), props.backdrop, props.repeat, props.live?.doc, props.live?.tick, props.live?.frame, project()?.tile, project()?.figure] as const,
    ([doc, , , , , , , , , , , repeat, live]) => {
      const d = live ?? doc;
      const now = d ? `${d.w}x${d.h}${repeat}` : "";
      if (now !== known) { known = now; untrack(fit); }
      queue();
    },
  );

  return (
    <div class="canvas" ref={(el) => { box = el; }}>
      <canvas
        ref={(el) => { canvas = el; }} class={[`tool-${e.tool()}`, { panning: space() || !!props.live }]} aria-label="Drawing" role="img"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { hover = undefined; queue(); }}
        onContextMenu={(ev) => ev.preventDefault()}
      />
    </div>
  );
};
