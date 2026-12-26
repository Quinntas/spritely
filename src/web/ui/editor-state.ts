/**
 * One open sprite. The document is never changed in place except during a
 * stroke, on a cel copied for it; undo keeps the old documents, which share
 * everything that did not change.
 */
import { createEffect, createMemo, createSignal, flush, onCleanup } from "solid-js";
import {
  blankFrame, type Clip, clipAt, cloneFrame, compactColors, cloneDoc, type DocWire, flatten, type Frame, fromWire, isBlank, MAX_COLORS, MAX_FRAMES, shiftClips, type SpriteDoc, toWire, uid,
} from "../../shared/doc.ts";
import { runChecks, type Finding } from "../../shared/checks.ts";
import { paletteColors } from "../../shared/palette.ts";
import { tweenFrames } from "../../shared/tween.ts";
import type { SpriteFull, SpriteMeta } from "../../shared/types.ts";
import { ApiError, get, post, put } from "../api.ts";
import { keepDoc, project, setState, state, toast } from "../state.ts";

export type Tool = "pencil" | "eraser" | "fill" | "pick" | "line" | "rect" | "select" | "anchor" | "hand";
export interface Rect { x: number; y: number; w: number; h: number }
export type Tab = "ask" | "takes" | "checks" | "paint";

interface Clipboard { w: number; h: number; x: number; y: number; px: (string | undefined)[] }
let clipboard: Clipboard | undefined;

export const withFrame = (doc: SpriteDoc, index: number, change: (frame: Frame) => Frame): SpriteDoc =>
  ({ ...doc, frames: doc.frames.map((f, i) => (i === index ? change(f) : f)) });
export const withCel = (doc: SpriteDoc, frame: number, layer: number, cel: Uint8Array): SpriteDoc =>
  withFrame(doc, frame, (f) => ({ ...f, cels: f.cels.map((c, i) => (i === layer ? cel : c)) }));
/** The document with a colour in it, and its number. */
export const withColor = (doc: SpriteDoc, hex: string): [SpriteDoc, number] => {
  const at = doc.colors.indexOf(hex);
  if (at >= 0) return [doc, at + 1];
  if (doc.colors.length >= MAX_COLORS) {
    /* unused colours make room */
    const copy = cloneDoc(doc);
    compactColors(copy);
    if (copy.colors.length >= MAX_COLORS) return [doc, 1];
    return withColor(copy, hex);
  }
  return [{ ...doc, colors: [...doc.colors, hex] }, doc.colors.length + 1];
};

export const createEditor = (id: string) => {
  const [doc, setDocRaw] = createSignal<SpriteDoc | undefined>(undefined);
  const [failed, setFailed] = createSignal("");
  const [tick, setTick] = createSignal(0);
  const [frame, setFrameRaw] = createSignal(0);
  /** Other end of a range of frames, chosen with shift. */
  const [until, setUntil] = createSignal(0);
  const [layer, setLayer] = createSignal(0);
  const [tool, setToolRaw] = createSignal<Tool>("pencil");
  const [color, setColor] = createSignal("#000000");
  const [brush, setBrush] = createSignal(1);
  const [mirror, setMirror] = createSignal(false);
  const [onion, setOnion] = createSignal(false);
  const [grid, setGrid] = createSignal(true);
  const [guides, setGuides] = createSignal(false);
  const [selection, setSelection] = createSignal<Rect | undefined>(undefined);
  const [anchorName, setAnchorName] = createSignal("hand");
  const [tab, setTab] = createSignal<Tab>("ask");
  const [sheet, setSheet] = createSignal(false);
  const [marks, setMarks] = createSignal<[number, number][]>([]);
  const [steps, setSteps] = createSignal<[number, number]>([0, 0]);
  const [saving, setSaving] = createSignal<"saved" | "waiting" | "failed">("saved");
  const undoList: SpriteDoc[] = [];
  const redoList: SpriteDoc[] = [];
  let rev = 0;
  let timer: Timer | undefined;
  let dirty = false;
  let busy: Promise<void> | undefined;
  /** What a moved selection lies on top of. */
  let lifted: { base: Uint8Array; px: Uint8Array; rect: Rect; frame: number; layer: number } | undefined;

  const meta = (): SpriteMeta | undefined => state.sprites[id];
  /* what handlers read must be what the last handler wrote */
  const now = (): SpriteDoc => doc()!;

  const adopt = (next: SpriteDoc) => {
    lifted = undefined;
    setDocRaw(() => next);
    if (frame() >= next.frames.length) { setFrameRaw(next.frames.length - 1); setUntil(next.frames.length - 1); }
    if (layer() >= next.layers.length) setLayer(next.layers.length - 1);
    setTick((t) => t + 1);
    flush();
  };

  const load = async () => {
    try {
      const full = await get<SpriteFull>(`/sprites/${id}`);
      if (dirty) return;
      rev = full.rev;
      const next = fromWire(full.doc);
      keepDoc(id, rev, next);
      const first = !doc();
      adopt(next);
      if (first) {
        const dark = next.colors[0] ?? paletteColors(project()?.palette ?? [])[0] ?? "#000000";
        setColor(dark);
        setLayer(next.layers.length - 1);
        const { doc: _, ...info } = full;
        if (!state.sprites[id]) setState((s) => { s.sprites[id] = info; });
        if (full.openTakes) setTab("takes");
      }
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  };

  const save = async (remember?: string): Promise<void> => {
    clearTimeout(timer);
    while (busy) await busy;
    if (!dirty) return;
    dirty = false;
    const sent = now();
    busy = (async () => {
      const body: { doc: DocWire; rev?: number; remember?: string } = { doc: toWire(sent), rev, ...(remember ? { remember } : {}) };
      try {
        const saved = await put<SpriteMeta>(`/sprites/${id}/doc`, body).catch(async (error) => {
          if (!(error instanceof ApiError) || error.status !== 409) throw error;
          /* somebody else saved meanwhile: theirs goes to the versions, nothing is lost */
          toast("This sprite was changed elsewhere too. That version is under Versions.");
          return put<SpriteMeta>(`/sprites/${id}/doc`, { doc: body.doc, remember: "Changed elsewhere" });
        });
        rev = saved.rev;
        keepDoc(id, rev, sent);
        setSaving(dirty ? "waiting" : "saved");
      } catch (error) {
        dirty = true;
        setSaving("failed");
        clearTimeout(timer);
        timer = setTimeout(() => void save(), 4000);
        if (error instanceof ApiError && error.status === 404) { dirty = false; clearTimeout(timer); }
      }
    })();
    await busy;
    busy = undefined;
  };
  const later = () => {
    dirty = true;
    setSaving("waiting");
    clearTimeout(timer);
    timer = setTimeout(() => void save(), 700);
  };

  /** Puts a new document in place, one step in the undo list. */
  const commit = (next: SpriteDoc, before = now()): void => {
    if (next === before) return;
    undoList.push(before);
    if (undoList.length > 200) undoList.shift();
    redoList.length = 0;
    setSteps([undoList.length, 0]);
    setMarks([]);
    const keep = lifted;
    adopt(next);
    lifted = keep && next.frames.length > keep.frame ? keep : undefined;
    later();
  };
  const travel = (from: SpriteDoc[], to: SpriteDoc[]) => {
    const next = from.pop();
    if (!next) return;
    to.push(now());
    setSteps([undoList.length, redoList.length]);
    adopt(next);
    later();
  };

  /** Takes over a document the server already holds. */
  const replaced = (full: SpriteFull) => {
    if (doc()) { undoList.push(now()); redoList.length = 0; setSteps([undoList.length, 0]); }
    dirty = false;
    setSaving("saved");
    rev = full.rev;
    const next = fromWire(full.doc);
    keepDoc(id, rev, next);
    adopt(next);
  };

  /* somebody else (a finished job, another tab) changed it */
  createEffect(() => [meta()?.rev, saving()] as const, ([remote, s]) => { if (remote && rev && remote > rev && s === "saved" && !dirty && !busy) void load(); });
  void load();
  const leave = () => { if (dirty) void fetch(`/api/sprites/${id}/doc`, { method: "PUT", keepalive: true, body: JSON.stringify({ doc: toWire(now()), rev }), headers: { "content-type": "application/json" } }); };
  addEventListener("pagehide", leave);
  onCleanup(() => { removeEventListener("pagehide", leave); void save(); });

  const setFrame = (index: number, extend = false) => {
    const n = Math.min(Math.max(0, index), now().frames.length - 1);
    lifted = undefined;
    setFrameRaw(n);
    if (!extend) setUntil(n);
    setMarks([]);
    flush();
  };
  const setTool = (t: Tool) => { setToolRaw(t); if (t !== "select") { setSelection(undefined); lifted = undefined; } flush(); };
  const range = createMemo((): [number, number] => [Math.min(frame(), until()), Math.max(frame(), until())]);
  const clip = createMemo((): Clip | undefined => { const d = doc(); return d ? clipAt(d, frame()) : undefined; });
  const findings = createMemo((): Finding[] => {
    const d = doc();
    const p = project();
    return d && p ? runChecks(d, { kind: meta()?.kind ?? "item", ramps: p.palette, lock: p.lock, figure: p.figure }) : [];
  });

  /* ---- selection ---- */

  const inside = (r: Rect): Rect | undefined => {
    const x = Math.max(0, r.x), y = Math.max(0, r.y);
    const w = Math.min(now().w, r.x + r.w) - x, h = Math.min(now().h, r.y + r.h) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : undefined;
  };
  const lift = () => {
    const r = selection();
    if (!r) return undefined;
    const d = now();
    if (lifted && lifted.frame === frame() && lifted.layer === layer() && lifted.rect.x === r.x && lifted.rect.y === r.y && lifted.rect.w === r.w && lifted.rect.h === r.h) return lifted;
    const cel = d.frames[frame()].cels[layer()];
    const base = cel.slice();
    const px = new Uint8Array(r.w * r.h);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const X = r.x + x, Y = r.y + y;
      if (X < 0 || Y < 0 || X >= d.w || Y >= d.h) continue;
      px[y * r.w + x] = base[Y * d.w + X];
      base[Y * d.w + X] = 0;
    }
    lifted = { base, px, rect: { ...r }, frame: frame(), layer: layer() };
    return lifted;
  };
  const dropped = (from: NonNullable<typeof lifted>, x: number, y: number): SpriteDoc => {
    const d = now();
    const cel = from.base.slice();
    from.px.forEach((v, i) => {
      const X = x + (i % from.rect.w), Y = y + Math.floor(i / from.rect.w);
      if (v && X >= 0 && Y >= 0 && X < d.w && Y < d.h) cel[Y * d.w + X] = v;
    });
    return withCel(d, from.frame, from.layer, cel);
  };
  const moveSelection = (dx: number, dy: number) => {
    const from = lift();
    if (!from) return;
    const next = dropped(from, from.rect.x + dx, from.rect.y + dy);
    from.rect = { ...from.rect, x: from.rect.x + dx, y: from.rect.y + dy };
    commit(next);
    setSelection({ ...from.rect });
    flush();
  };
  const alter = (change: (px: Uint8Array, w: number, h: number) => Uint8Array) => {
    const from = lift();
    if (!from) return;
    from.px = change(from.px, from.rect.w, from.rect.h);
    commit(dropped(from, from.rect.x, from.rect.y));
  };
  const copy = () => {
    const d = now();
    const r = (selection() && inside(selection()!)) ?? { x: 0, y: 0, w: d.w, h: d.h };
    const px = d.frames[frame()].cels[layer()];
    clipboard = { ...r, px: Array.from({ length: r.w * r.h }, (_, i) => d.colors[px[(r.y + Math.floor(i / r.w)) * d.w + r.x + (i % r.w)] - 1]) };
  };
  const clearSelection = () => {
    const d = now();
    const r = (selection() && inside(selection()!)) ?? { x: 0, y: 0, w: d.w, h: d.h };
    const cel = d.frames[frame()].cels[layer()].slice();
    for (let y = r.y; y < r.y + r.h; y++) cel.fill(0, y * d.w + r.x, y * d.w + r.x + r.w);
    lifted = undefined;
    commit(withCel(d, frame(), layer(), cel));
  };
  const paste = () => {
    if (!clipboard) return;
    let d = now();
    const c = clipboard;
    const px = new Uint8Array(c.px.length);
    c.px.forEach((hex, i) => { if (hex) { const [n, v] = withColor(d, hex); d = n; px[i] = v; } });
    const x = Math.min(c.x, Math.max(0, d.w - c.w)), y = Math.min(c.y, Math.max(0, d.h - c.h));
    const before = now();
    const base = d.frames[frame()].cels[layer()].slice();
    lifted = { base, px, rect: { x, y, w: c.w, h: c.h }, frame: frame(), layer: layer() };
    const cel = base.slice();
    px.forEach((v, i) => { const X = x + (i % c.w), Y = y + Math.floor(i / c.w); if (v && X < d.w && Y < d.h) cel[Y * d.w + X] = v; });
    commit(withCel(d, frame(), layer(), cel), before);
    setToolRaw("select");
    setSelection({ x, y, w: c.w, h: c.h });
    flush();
  };

  /* ---- frames ---- */

  const insert = (at: number, frames: Frame[], clips = shiftClips(now().clips, at, frames.length)) => {
    const d = now();
    if (d.frames.length + frames.length > MAX_FRAMES) return toast(`A sprite has ${MAX_FRAMES} frames at most`, { bad: true });
    commit({ ...d, frames: [...d.frames.slice(0, at), ...frames, ...d.frames.slice(at)], clips });
    setFrame(at);
  };
  /** Clips after new frames were put behind frame `after`; the clip they follow takes them in. */
  const grown = (after: number, count: number) => shiftClips(now().clips, after + 1, count).map((c) => (c.to === after ? { ...c, to: c.to + count } : c));

  const editor = {
    id, doc, failed, meta, tick, bump: () => setTick((t) => t + 1), frame, setFrame, range, layer, setLayer: (n: number) => { lifted = undefined; setLayer(n); }, tool, setTool, color, setColor, brush, setBrush,
    mirror, setMirror, onion, setOnion, grid, setGrid, guides, setGuides, selection, setSelection, anchorName, setAnchorName, tab, sheet, setSheet, marks, setMarks,
    openTab: (t: Tab) => { setTab(t); setSheet(true); },
    steps, saving, save, commit, replaced, load, clip, findings,
    undo: () => travel(undoList, redoList), redo: () => travel(redoList, undoList),
    lift, dropped, moveSelection, alter, copy, paste, clearSelection, forgetLift: () => { lifted = undefined; },
    blank: createMemo(() => { const d = doc(); return !!d && isBlank(d); }),

    addFrame: () => insert(frame() + 1, [blankFrame(now(), now().frames[frame()].ms)], grown(frame(), 1)),
    duplicate: () => { const [a, b] = range(); insert(b + 1, now().frames.slice(a, b + 1).map((f) => cloneFrame(f)), grown(b, b - a + 1)); },
    removeFrames: () => {
      const d = now();
      const [a, b] = range();
      if (b - a + 1 >= d.frames.length) return toast("A sprite keeps at least one frame");
      commit({ ...d, frames: d.frames.filter((_, i) => i < a || i > b), clips: shiftClips(d.clips, a, a - b - 1) });
      setFrame(Math.min(a, now().frames.length - 1));
    },
    moveFrame: (by: 1 | -1) => {
      const d = now();
      const from = frame();
      const to = from + by;
      if (to < 0 || to >= d.frames.length) return;
      const frames = [...d.frames];
      [frames[from], frames[to]] = [frames[to], frames[from]];
      commit({ ...d, frames });
      setFrame(to);
    },
    setMs: (ms: number) => { const [a, b] = range(); const d = now(); commit({ ...d, frames: d.frames.map((f, i) => (i >= a && i <= b ? { ...f, ms } : f)) }); },
    /** Puts `count` computed drawings between this frame and the next of its clip. */
    tween: (from: number, to: number, count: number) => {
      const d = now();
      const added = tweenFrames(d, from, to, count);
      const each = Math.max(20, Math.round(d.frames[from].ms / (count + 1)));
      for (const f of added) f.ms = each;
      const frames = d.frames.map((f, i) => (i === from ? { ...f, ms: each } : f));
      commit({ ...d, frames: [...frames.slice(0, from + 1), ...added, ...frames.slice(from + 1)], clips: grown(from, count) });
      setFrame(from + 1);
    },
    /** Moves whole frames, all layers and points with them. */
    nudge: (dx: number, dy: number) => {
      const d = now();
      const [a, b] = range();
      const move = (cel: Uint8Array) => {
        const out = new Uint8Array(cel.length);
        for (let y = 0; y < d.h; y++) for (let x = 0; x < d.w; x++) {
          const X = x - dx, Y = y - dy;
          if (X >= 0 && Y >= 0 && X < d.w && Y < d.h) out[y * d.w + x] = cel[Y * d.w + X];
        }
        return out;
      };
      commit({ ...d, frames: d.frames.map((f, i) => (i < a || i > b ? f : { ...f, cels: f.cels.map(move), anchors: Object.fromEntries(Object.entries(f.anchors).map(([k, v]) => [k, { ...v, x: v.x + dx, y: v.y + dy }])) })) });
    },
    makeClip: () => {
      const d = now();
      const [a, b] = range();
      const names = new Set(d.clips.map((c) => c.name));
      let name = "clip";
      for (let i = 2; names.has(name); i++) name = `clip ${i}`;
      /* a frame is in one clip: those in the way give way */
      const others = d.clips.flatMap((c) => (c.to < a || c.from > b ? [c] : c.from < a ? [{ ...c, to: a - 1 }] : c.to > b ? [{ ...c, from: b + 1 }] : []));
      commit({ ...d, clips: [...others, { name, from: a, to: b, loop: "loop" as const }].sort((x, y) => x.from - y.from) });
    },
    setClip: (old: Clip, next: Clip | undefined) => { const d = now(); commit({ ...d, clips: d.clips.flatMap((c) => (c === old ? (next ? [next] : []) : [c])) }); },
    setAnchor: (name: string, at: { x: number; y: number; angle?: number } | undefined) => {
      const d = now();
      commit(withFrame(d, frame(), (f) => {
        const anchors = { ...f.anchors };
        if (at) anchors[name] = at;
        else delete anchors[name];
        return { ...f, anchors };
      }));
    },

    /* ---- layers ---- */
    addLayer: () => {
      const d = now();
      const at = layer() + 1;
      commit({ ...d, layers: [...d.layers.slice(0, at), { id: uid(), name: `layer ${d.layers.length + 1}` }, ...d.layers.slice(at)], frames: d.frames.map((f) => ({ ...f, cels: [...f.cels.slice(0, at), new Uint8Array(d.w * d.h), ...f.cels.slice(at)] })) });
      setLayer(at);
    },
    changeLayer: (at: number, what: { name?: string; hidden?: boolean }) => { const d = now(); commit({ ...d, layers: d.layers.map((l, i) => (i === at ? { ...l, ...what } : l)) }); },
    removeLayer: (at: number) => {
      const d = now();
      if (d.layers.length < 2) return;
      commit({ ...d, layers: d.layers.filter((_, i) => i !== at), frames: d.frames.map((f) => ({ ...f, cels: f.cels.filter((_, i) => i !== at) })) });
    },
    swapLayer: (at: number, by: 1 | -1) => {
      const d = now();
      const to = at + by;
      if (to < 0 || to >= d.layers.length) return;
      const swap = <T,>(list: T[]) => { const l = [...list]; [l[at], l[to]] = [l[to], l[at]]; return l; };
      commit({ ...d, layers: swap(d.layers), frames: d.frames.map((f) => ({ ...f, cels: swap(f.cels) })) });
      setLayer(to);
    },
    mergeDown: (at: number) => {
      const d = now();
      if (at < 1) return;
      commit({
        ...d, layers: d.layers.filter((_, i) => i !== at),
        frames: d.frames.map((f) => ({ ...f, cels: f.cels.flatMap((c, i) => (i === at ? [] : i === at - 1 ? [c.map((v, p) => f.cels[at][p] || v)] : [c])) })),
      });
      setLayer(at - 1);
    },

    /** One colour for another in every frame. */
    recolor: (from: string, to: string) => {
      const d = now();
      const a = d.colors.indexOf(from);
      if (a < 0 || from === to) return;
      const b = d.colors.indexOf(to);
      if (b < 0) return commit({ ...d, colors: d.colors.map((c) => (c === from ? to : c)) });
      commit({ ...d, frames: d.frames.map((f) => ({ ...f, cels: f.cels.map((c) => (c.includes(a + 1) ? c.map((v) => (v === a + 1 ? b + 1 : v)) : c)) })) });
    },
    colorAt: (x: number, y: number): string | undefined => { const d = now(); return x < 0 || y < 0 || x >= d.w || y >= d.h ? undefined : d.colors[flatten(d, frame())[y * d.w + x] - 1]; },
    async ask(body: object) { await save(); return post("/jobs", { ids: [id], ...body }); },
  };
  return editor;
};
export type EditorState = ReturnType<typeof createEditor>;
