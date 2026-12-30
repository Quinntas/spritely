/**
 * One open sprite. The document is never changed in place except during a
 * stroke, on a cel copied for it; undo keeps the old documents, which share
 * everything that did not change.
 */
import { createEffect, createMemo, createSignal, flush, onCleanup, untrack } from "solid-js";
import { blankFrame, type Clip, clipAt, cloneFrame, type DocWire, flatten, type Frame, fromWire, isBlank, type SpriteDoc, toWire } from "../../shared/doc.ts";
import * as edit from "../../shared/edit.ts";
import { guideOf, isOutfit, refit } from "../../shared/outfit.ts";
import { type Piece, TURNS, withCel, withColor, withFrame } from "../../shared/edit.ts";
import { runChecks, type Finding } from "../../shared/checks.ts";
import { paletteColors } from "../../shared/palette.ts";
import type { Job, SpriteFull, SpriteMeta } from "../../shared/types.ts";
import { ApiError, get, post, put } from "../api.ts";
import { attempt, keepDoc, lookFor, setState, state, toast } from "../state.ts";
import { plural } from "./parts.tsx";
import { cropped, holds, type Selection, spread } from "./selection.ts";
import { openDock, set, ui } from "./tools.ts";

interface Clipboard { x: number; y: number; w: number; h: number; mask?: Uint8Array; px: (string | undefined)[] }
let clipboard: Clipboard | undefined;

export const createEditor = (id: string) => {
  const [doc, setDocRaw] = createSignal<SpriteDoc | undefined>(undefined);
  /** A take laid over the drawing to look at it; nothing can be drawn meanwhile. */
  const [peek, setPeekRaw] = createSignal<{ id: string; label: string; doc: SpriteDoc } | undefined>(undefined);
  const [failed, setFailed] = createSignal("");
  const [tick, setTick] = createSignal(0);
  const [frame, setFrameRaw] = createSignal(0);
  /** Other end of a range of frames, chosen with shift. */
  const [until, setUntil] = createSignal(0);
  const [layer, setLayerRaw] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  const [selection, setSelection] = createSignal<Selection | undefined>(undefined);
  const [marks, setMarks] = createSignal<[number, number][]>([]);
  const [steps, setSteps] = createSignal<[number, number]>([0, 0]);
  const [saving, setSaving] = createSignal<"saved" | "waiting" | "failed">("saved");
  const [findings, setFindings] = createSignal<Finding[]>([]);
  const undoList: SpriteDoc[] = [];
  const redoList: SpriteDoc[] = [];
  let rev = 0;
  let timer: Timer | undefined;
  let dirty = false;
  let busy: Promise<void> | undefined;
  /** What a moved selection lies on top of. */
  let lifted: { base: Uint8Array; piece: Piece; x: number; y: number; from: Selection; frame: number; layer: number } | undefined;

  const meta = (): SpriteMeta | undefined => state.sprites[id];
  /* what handlers read must be what the last handler wrote */
  const now = (): SpriteDoc => doc()!;
  const shown = () => peek()?.doc ?? doc();

  /** A layer that only shows what is drawn on is never the one in hand. */
  const setLayer = (at: number) => {
    const layers = doc()?.layers;
    if (!layers?.[at]?.guide) return void setLayerRaw(at);
    const free = layers.findLastIndex((l) => !l.guide);
    setLayerRaw(Math.max(0, free));
    if (doc()!.frames.length && isOutfit(doc()!)) toast("The body belongs to another sprite. Draw on the layer over it.");
  };
  const within = () => {
    const d = shown()!;
    if (frame() >= d.frames.length) setFrameRaw(d.frames.length - 1);
    if (until() >= d.frames.length) setUntil(d.frames.length - 1);
  };
  const adopt = (next: SpriteDoc) => {
    lifted = undefined;
    setDocRaw(() => next);
    flush();
    within();
    if (layer() >= next.layers.length || next.layers[layer()].guide) setLayerRaw(Math.max(0, next.layers.findLastIndex((l) => !l.guide)));
    setTick((t) => t + 1);
    flush();
  };
  const setPeek = (take: { id: string; label: string; doc: SpriteDoc } | undefined) => {
    lifted = undefined;
    setPeekRaw(() => take);
    setSelection(undefined);
    flush();
    if (doc()) { within(); setTick((t) => t + 1); flush(); }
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
        if (!ui.color) set({ color: next.colors[0] ?? paletteColors(lookFor(id)?.palette ?? [])[0] ?? "#000000" });
        setLayerRaw(Math.max(0, next.layers.findLastIndex((l) => !l.guide)));
        const { doc: _, ...info } = full;
        if (!state.sprites[id]) setState((s) => { s.sprites[id] = info; });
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
          toast("This sprite was changed elsewhere too. That version is under File, Versions.");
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
    if (peek()) { toast("You are looking at a take. Keep it first, or go back to your drawing."); return; }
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
    if (peek()) setPeek(undefined);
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
    setPeekRaw(undefined);
    adopt(next);
  };

  /* somebody else (a finished job, another tab) changed it */
  createEffect(() => [meta()?.rev, saving()] as const, ([remote, s]) => { if (remote && rev && remote > rev && s === "saved" && !dirty && !busy) void load(); });
  /* looking for problems waits for a pause in the drawing */
  createEffect(
    () => { const d = shown(), p = lookFor(id); return [d, p && [p.palette, p.lock, p.figure], meta()?.kind] as const; },
    ([d]) => {
      const wait = setTimeout(() => untrack(() => {
        const p = lookFor(id);
        setFindings(d && p ? runChecks(d, { kind: meta()?.kind ?? "item", ramps: p.palette, lock: p.lock, figure: p.figure }) : []);
      }), 180);
      return () => clearTimeout(wait);
    },
  );
  void load();
  const leave = () => { if (dirty) void fetch(`/api/sprites/${id}/doc`, { method: "PUT", keepalive: true, body: JSON.stringify({ doc: toWire(now()), rev }), headers: { "content-type": "application/json" } }); };
  addEventListener("pagehide", leave);
  onCleanup(() => { removeEventListener("pagehide", leave); void save(); });

  const setFrame = (index: number, extend = false) => {
    const n = Math.min(Math.max(0, index), shown()!.frames.length - 1);
    lifted = undefined;
    setFrameRaw(n);
    if (!extend) setUntil(n);
    setMarks([]);
    flush();
  };
  const setRange = (from: number, to: number) => { setFrame(from); setUntil(to); flush(); };
  const range = createMemo((): [number, number] => [Math.min(frame(), until()), Math.max(frame(), until())]);
  const clip = createMemo((): Clip | undefined => { const d = shown(); return d ? clipAt(d, frame()) : undefined; });
  /** What playing goes through: the clip here, or everything. */
  const course = (): Clip => clip() ?? { name: "", from: 0, to: shown()!.frames.length - 1, loop: "loop" };

  /* ---- selection ---- */

  const whole = (): Selection => ({ x: 0, y: 0, w: now().w, h: now().h });
  const lift = () => {
    const s = selection();
    if (!s) return undefined;
    const d = now();
    if (lifted && lifted.frame === frame() && lifted.layer === layer() && lifted.from === s) return lifted;
    const base = d.frames[frame()].cels[layer()].slice();
    const piece: Piece = { px: new Uint8Array(s.w * s.h), mask: s.mask ?? new Uint8Array(s.w * s.h).fill(1), w: s.w, h: s.h };
    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
      const X = s.x + x, Y = s.y + y;
      if (X < 0 || Y < 0 || X >= d.w || Y >= d.h || !piece.mask[y * s.w + x]) continue;
      piece.px[y * s.w + x] = base[Y * d.w + X];
      base[Y * d.w + X] = 0;
    }
    lifted = { base, piece, x: s.x, y: s.y, from: s, frame: frame(), layer: layer() };
    return lifted;
  };
  type Lifted = NonNullable<typeof lifted>;
  const dropped = (from: Lifted, x: number, y: number): SpriteDoc => {
    const d = now();
    const cel = from.base.slice();
    from.piece.px.forEach((v, i) => {
      const X = x + (i % from.piece.w), Y = y + Math.floor(i / from.piece.w);
      if (v && X >= 0 && Y >= 0 && X < d.w && Y < d.h) cel[Y * d.w + X] = v;
    });
    return withCel(d, from.frame, from.layer, cel);
  };
  const outlineOf = (from: Lifted, x = from.x, y = from.y): Selection => ({ x, y, w: from.piece.w, h: from.piece.h, ...(from.piece.mask.includes(0) ? { mask: from.piece.mask } : {}) });
  const settle = (from: Lifted) => {
    commit(dropped(from, from.x, from.y));
    from.from = outlineOf(from);
    setSelection(from.from);
    flush();
  };
  const moveSelection = (dx: number, dy: number) => {
    const from = lift();
    if (!from) return;
    from.x += dx; from.y += dy;
    settle(from);
  };
  /** Flips or turns what is chosen, or the whole picture on this layer. */
  const turn = (how: keyof typeof TURNS) => {
    const loose = !selection();
    if (loose) { setSelection(cropped(new Uint8Array(now().w * now().h).fill(1), now().w, now().h)); flush(); }
    const from = lift();
    if (!from) return;
    const next = TURNS[how](from.piece);
    from.x += Math.floor((from.piece.w - next.w) / 2);
    from.y += Math.floor((from.piece.h - next.h) / 2);
    from.piece = next;
    settle(from);
    if (loose) { lifted = undefined; setSelection(undefined); flush(); }
  };
  const copy = () => {
    const d = now();
    const s = cropped(spread(selection() ?? whole(), d.w, d.h), d.w, d.h);
    if (!s) return;
    const px = d.frames[frame()].cels[layer()];
    clipboard = { ...s, px: Array.from({ length: s.w * s.h }, (_, i) => { const x = s.x + (i % s.w), y = s.y + Math.floor(i / s.w); return holds(s, x, y) ? d.colors[px[y * d.w + x] - 1] : undefined; }) };
  };
  /** Fills what is chosen, or everything, in the chosen frames. */
  const fill = (hex: string) => {
    const [d, value] = withColor(now(), hex);
    const area = spread(selection() ?? whole(), d.w, d.h);
    const [a, b] = range();
    lifted = undefined;
    commit({ ...d, frames: d.frames.map((f, i) => (i < a || i > b ? f : { ...f, cels: f.cels.map((c, l) => (l === layer() ? c.map((v, p) => (area[p] ? value : v)) : c)) })) });
  };
  const paste = () => {
    if (!clipboard) return;
    let d = now();
    const c = clipboard;
    const px = new Uint8Array(c.px.length);
    c.px.forEach((hex, i) => { if (hex) { const [n, v] = withColor(d, hex); d = n; px[i] = v; } });
    const before = now();
    const from: Lifted = {
      base: d.frames[frame()].cels[layer()].slice(), piece: { px, mask: c.mask ?? new Uint8Array(px.length).fill(1), w: c.w, h: c.h },
      x: Math.min(c.x, Math.max(0, d.w - c.w)), y: Math.min(c.y, Math.max(0, d.h - c.h)), from: c, frame: frame(), layer: layer(),
    };
    const cel = from.base.slice();
    px.forEach((v, i) => { const X = from.x + (i % c.w), Y = from.y + Math.floor(i / c.w); if (v && X < d.w && Y < d.h) cel[Y * d.w + X] = v; });
    commit(withCel(d, frame(), layer(), cel), before);
    from.from = outlineOf(from);
    lifted = from;
    set({ tool: "select" });
    setSelection(from.from);
    flush();
  };

  /* ---- frames ---- */

  /** Does what may be refused, such as one frame too many, and says why. */
  const tried = (change: (d: SpriteDoc) => SpriteDoc): boolean => {
    try { commit(change(now())); return true; } catch (error) { toast(error instanceof Error ? error.message : String(error)); return false; }
  };
  const insert = (after: number, frames: Frame[]) => { if (tried((d) => edit.insertFrames(d, after, frames))) setFrame(after + 1); };

  const editor = {
    /** A stroke is under way, so nothing may be laid over the drawing. */
    drawing: false,
    id, doc, shown, peek, setPeek, failed, meta, tick, frame, setFrame, setRange, range, layer, setLayer: (n: number) => { lifted = undefined; setLayer(n); flush(); },
    playing, setPlaying, course, selection, setSelection: (s: Selection | undefined) => { setSelection(s); flush(); }, marks, setMarks,
    steps, saving, save, commit, replaced, load, clip, findings,
    undo: () => travel(undoList, redoList), redo: () => travel(redoList, undoList),
    lift, dropped, outlineOf, moveSelection, turn, copy, paste, fill, forgetLift: () => { lifted = undefined; },
    blank: createMemo(() => { const d = doc(); return !!d && isBlank(d); }),
    /** The frame this one leads into: the first of a loop after its last. */
    following: (): number | undefined => {
      const d = shown();
      if (!d || d.frames.length < 2) return undefined;
      const c = clip(), n = frame();
      if (c && n === c.to) return c.loop === "loop" && c.to > c.from ? c.from : undefined;
      return n + 1 < d.frames.length ? n + 1 : undefined;
    },

    addFrame: () => insert(frame(), [blankFrame(now(), now().frames[frame()].ms)]),
    duplicate: () => { const [a, b] = range(); insert(b, now().frames.slice(a, b + 1).map((f) => cloneFrame(f))); },
    removeFrames: () => { const [a, b] = range(); if (tried((d) => edit.removeFrames(d, a, b))) setFrame(Math.min(a, now().frames.length - 1)); },
    moveFrame: (by: 1 | -1) => {
      const to = frame() + by;
      if (to < 0 || to >= now().frames.length) return;
      commit(edit.moveFrame(now(), frame(), to));
      setFrame(to);
    },
    setMs: (ms: number) => commit(edit.setDuration(now(), ...range(), ms)),
    /** Puts `count` computed drawings between this frame and the next of its clip. */
    tween: (from: number, to: number, count: number) => { if (tried((d) => edit.addBetween(d, from, to, count))) setFrame(from + 1); },
    /** Moves whole frames, all layers and points with them. */
    nudge: (dx: number, dy: number) => commit(edit.nudge(now(), ...range(), dx, dy)),
    makeClip: (): Clip => {
      const d = now();
      const [a, b] = range();
      const names = new Set(d.clips.map((c) => c.name));
      let name = "clip";
      for (let i = 2; names.has(name); i++) name = `clip ${i}`;
      const made: Clip = { name, from: a, to: b, loop: "loop" };
      commit(edit.addClip(d, made));
      return made;
    },
    setClip: (old: Clip, next: Clip | undefined) => { const d = now(); commit({ ...d, clips: d.clips.flatMap((c) => (c === old ? (next ? [next] : []) : [c])) }); },
    setAnchor: (name: string, at: { x: number; y: number; angle?: number } | undefined) => {
      commit(withFrame(now(), frame(), (f) => {
        const anchors = { ...f.anchors };
        if (at) anchors[name] = at;
        else delete anchors[name];
        return { ...f, anchors };
      }));
    },

    /* ---- layers ---- */
    addLayer: () => { const at = layer() + 1; commit(edit.addLayer(now(), at)); setLayer(at); },
    changeLayer: (at: number, what: Parameters<typeof edit.changeLayer>[2]) => commit(edit.changeLayer(now(), at, what)),
    removeLayer: (at: number) => { if (now().layers.length > 1) commit(edit.removeLayer(now(), at)); },
    swapLayer: (at: number, by: 1 | -1) => {
      const to = at + by;
      if (to < 0 || to >= now().layers.length) return;
      commit(edit.swapLayers(now(), at, to));
      setLayer(to);
    },
    mergeDown: (at: number) => { if (at < 1 || now().layers[at].guide || now().layers[at - 1].guide) return; commit(edit.mergeDown(now(), at)); setLayer(at - 1); },

    /** Puts an outfit on its body as that is drawn now. */
    refit: () => attempt(async () => {
      const g = guideOf(now());
      const body = await get<SpriteFull>(`/sprites/${now().layers[g].guide}`).catch(() => { throw new Error("Whoever wears this is gone"); });
      commit(refit(now(), fromWire(body.doc)));
      toast(`On ${body.name} as it is now, ${plural(body.frames, "frame")}`);
    }),

    /* ---- colours ---- */
    /** One colour for another in every frame. */
    recolor: (from: string, to: string) => commit(edit.recolor(now(), from, to)),
    /** A line of the chosen colour around what is on this layer. */
    outline: (hex: string) => commit(edit.outline(now(), ...range(), layer(), hex)),
    colorAt: (x: number, y: number): string | undefined => { const d = shown()!; return x < 0 || y < 0 || x >= d.w || y >= d.h ? undefined : d.colors[flatten(d, Math.min(frame(), d.frames.length - 1))[y * d.w + x] - 1]; },
    async ask(body: object): Promise<Job[]> { await save(); return post<Job[]>("/jobs", { ids: [id], ...body }); },
    openTab: openDock,
  };
  return editor;
};
export type EditorState = ReturnType<typeof createEditor>;
