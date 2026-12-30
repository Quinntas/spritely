/**
 * Remarks on the page itself. While this is on, whatever is drawn anywhere can
 * be pointed at or drawn on: a click takes the part under the pointer, a drag
 * is a line by hand. Buttons, menus and links go on working.
 */
import { createEffect, createSignal, flush, Show, untrack } from "solid-js";
import { clipAt } from "../../shared/doc.ts";
import { areaOf, type Part, partAt } from "../../shared/remarks.ts";
import { show } from "../commands.tsx";
import { type Note, notes, remember, type Scope, sendNotes, setNotes } from "../remarks.ts";
import { here } from "../session.ts";
import { choices, lookFor, setChoices, state, nameOfModel } from "../state.ts";
import { marking, setMarking, type Surface, surfaces } from "../surfaces.ts";
import { Check, Dialog, Icon, IconButton, ModelPicker, plural, Segments } from "./parts.tsx";
import { popup } from "./popup.tsx";

type Point = [number, number];
/** A remark being written; drawn over several sprites it goes to each of them. */
interface Draft { notes: Note[]; at: { x0: number; y0: number; x1: number; y1: number }; old?: string }

const INK = "#ff00ff";
const round = (n: number) => Math.round(n * 100) / 100;
const fewer = (points: Point[], most = 160): Point[] => { const step = Math.ceil(points.length / most); return points.filter((_, i) => i % step === 0 || i === points.length - 1); };
const bounds = (points: readonly Point[]) => ({ x0: Math.min(...points.map((p) => p[0])), y0: Math.min(...points.map((p) => p[1])), x1: Math.max(...points.map((p) => p[0])), y1: Math.max(...points.map((p) => p[1])) });
const encloses = (points: readonly Point[], [x, y]: Point): boolean => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) { const [ax, ay] = points[i], [bx, by] = points[j]; if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside; }
  return inside;
};
/** The outline of a part, in pixels of the art. */
const outlines = new WeakMap<object, Path2D>();
const outlineOf = (spans: [number, number, number][]): Path2D => {
  let path = outlines.get(spans);
  if (path) return path;
  path = new Path2D();
  /* a mask with an empty edge around it, so that no neighbour has to be looked up outside */
  let [wide, high] = [0, 0];
  for (const [y, , b] of spans) { wide = Math.max(wide, b + 3); high = Math.max(high, y + 3); }
  const inside = new Uint8Array(wide * high);
  for (const [y, a, b] of spans) inside.fill(1, (y + 1) * wide + a + 1, (y + 1) * wide + b + 2);
  const free = (x: number, y: number) => !inside[(y + 1) * wide + x + 1];
  for (const [y, a, b] of spans) {
    path.moveTo(a, y); path.lineTo(a, y + 1);
    path.moveTo(b + 1, y); path.lineTo(b + 1, y + 1);
    /* above and below, joined to long lines */
    for (const [other, edge] of [[y - 1, y], [y + 1, y + 1]]) for (let x = a; x <= b; x++) {
      if (!free(x, other)) continue;
      const from = x;
      while (x < b && free(x + 1, other)) x++;
      path.moveTo(from, edge); path.lineTo(x + 1, edge);
    }
  }
  outlines.set(spans, path);
  return path;
};
const boxOf = (s: Surface) => { const d = s.doc()!; const [x0, y0] = s.toPage(0, 0), [x1, y1] = s.toPage(d.w, d.h); return { x0, y0, x1, y1 }; };
const [draft, setDraft] = createSignal<Draft | undefined>(undefined);
const [text, setText] = createSignal("");
const [keep, setKeep] = createSignal(false);
const [scope, setScope] = createSignal<Scope>("all");

const same = (n: Pick<Note, "sprite" | "take">, of: { sprite: string; take?: string } | undefined) => !!of && n.sprite === of.sprite && n.take === of.take;
/** A note with the frames its scope means. */
const framed = (n: Note, how: Scope): Note => {
  const surface = [...surfaces.values()].find((s) => same(n, s.of()));
  const doc = surface?.doc();
  const clip = doc && clipAt(doc, n.at);
  const { frames: _, ...rest } = n;
  return { ...rest, scope: how, ...(how === "frame" ? { frames: [n.at] } : how === "clip" && clip ? { frames: Array.from({ length: clip.to - clip.from + 1 }, (_, i) => clip.from + i) } : {}) };
};

/** Puts what is written on the list. */
const finish = async (now = false) => {
  const d = untrack(draft);
  const words = untrack(text).trim();
  if (!d) return;
  setDraft(undefined);
  let made: Note[] = [];
  if (words) {
    made = d.notes.map((n) => ({ ...framed(n, untrack(scope)), text: words }));
    const old = new Set(d.notes.map((n) => n.id));
    setNotes([...untrack(notes).filter((n) => !old.has(n.id)), ...made]);
    if (untrack(keep)) void remember(words);
  }
  setText("");
  setKeep(false);
  flush();
  if (now && made.length && await sendNotes(made)) setMarking(false);
};
const drop = () => { setDraft(undefined); setText(""); setKeep(false); flush(); };
const edit = (n: Note, x: number, y: number) => { setDraft({ notes: [n], at: { x0: x, y0: y, x1: x, y1: y }, old: n.id }); setText(n.text); setScope(n.scope); flush(); };

const Writer = (props: { draft: Draft }) => {
  let el!: HTMLDivElement, area!: HTMLTextAreaElement;
  const first = () => props.draft.notes[0];
  const doc = () => [...surfaces.values()].find((s) => same(first(), s.of()))?.doc();
  const scopes = () => {
    const d = doc();
    const clip = d && clipAt(d, first().at);
    const total = state.sprites[first().sprite]?.frames;
    return [
      { value: "all" as Scope, label: "All frames" },
      /* a long sheet is here only in part */
      ...(clip && d.clips.length > 1 && (first().take || total === d.frames.length) ? [{ value: "clip" as Scope, label: clip.name }] : []),
      { value: "frame" as Scope, label: "Only this one" },
    ];
  };
  createEffect(() => props.draft, (d) => {
    const r = el.getBoundingClientRect();
    const [w, h] = [r.width, r.height];
    if (innerWidth > 800) {
      /* beside what was marked, where there is room */
      const x = d.at.x1 + 14 + w < innerWidth ? d.at.x1 + 14 : d.at.x0 - 14 - w > 0 ? d.at.x0 - 14 - w : Math.min(innerWidth - w - 8, Math.max(8, d.at.x0));
      el.style.left = `${x}px`;
      el.style.top = `${Math.max(8, Math.min(innerHeight - h - 60, d.at.y0 - 8))}px`;
    }
    area.focus();
  });
  return (
    <div class="writer mark-ui" role="dialog" aria-label="Remark" ref={(d) => { el = d; }}>
      <textarea rows={3} ref={(t) => { area = t; }} aria-label="What is wrong here" placeholder={props.draft.notes.length > 1 ? `What is wrong with these ${props.draft.notes.length}?` : "What is wrong here, or what should it be?"} value={text()} onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void finish(e.ctrlKey || e.metaKey); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); drop(); } }} />
      <Show when={props.draft.notes.length === 1 && (doc()?.frames.length ?? 1) > 1}><Segments label="Which frames" value={scopes().some((o) => o.value === scope()) ? scope() : "all"} onChange={setScope} options={scopes()} /></Show>
      <Check checked={keep()} onChange={setKeep}>Remember for the whole project</Check>
      <div class="row">
        <Show when={props.draft.old} fallback={<button type="button" onClick={drop}>Cancel</button>}><button type="button" onClick={() => { setNotes(untrack(notes).filter((n) => n.id !== props.draft.old)); drop(); }}>Delete</button></Show>
        <span class="spacer" />
        <button type="button" disabled={!text().trim()} title="Enter" onClick={() => void finish()}>{props.draft.old ? "Save" : "Add"}</button>
        <button type="button" class="primary" disabled={!text().trim() || !choices().length} title="Ctrl+Enter" onClick={() => void finish(true)}>Fix now</button>
      </div>
    </div>
  );
};

const ModelChoiceDialog = (props: { onClose: () => void }) => (
  <Dialog title="Model" onClose={props.onClose} footer={<button type="button" class="primary" onClick={() => props.onClose()}>Done</button>}><ModelPicker choices={choices()} onChange={setChoices} /></Dialog>
);
export const modelName = () => { const [c, ...more] = choices(); const credential = c && state.credentials.find((x) => x.id === c.credentialId); return credential ? `${credential.provider === "forge" ? credential.label : nameOfModel(credential, c.model)}${more.length ? ` +${more.length}` : ""}` : "No model"; };
export const chooseModel = () => { if (state.credentials.length) show((close) => <ModelChoiceDialog onClose={close} />); else location.hash = "#/models"; };

export const Marking = () => {
  let board!: HTMLCanvasElement;
  /** What the pointer is over, and the line being drawn. */
  let over: { surface: Surface; part?: Part; frame: number } | undefined;
  let line: Point[] | undefined;
  let start: Surface | undefined;
  let held = false;
  let pins: { x: number; y: number; note: Note }[] = [];

  const numberOf = (n: Note) => notes().indexOf(n) + 1;
  const paint = () => {
    const k = devicePixelRatio || 1;
    const [w, h] = [Math.round(innerWidth * k), Math.round(innerHeight * k)];
    if (board.width !== w || board.height !== h) { board.width = w; board.height = h; }
    const g = board.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    const trace = (path: () => void, width = 2.5) => { g.lineJoin = "round"; g.lineCap = "round"; path(); g.lineWidth = width + 2; g.strokeStyle = "rgba(0,0,0,.65)"; g.stroke(); g.lineWidth = width; g.strokeStyle = INK; g.stroke(); };
    const around = (s: Surface, spans: [number, number, number][], strong: boolean) => {
      const [x, y] = s.toPage(0, 0), [x1] = s.toPage(1, 0);
      const z = (x1 - x) * k;
      g.save();
      g.setTransform(z, 0, 0, z, x * k, y * k);
      const path = outlineOf(spans);
      g.lineCap = "square";
      g.lineWidth = (strong ? 4.5 : 3.5) * k / z; g.strokeStyle = "rgba(0,0,0,.65)"; g.stroke(path);
      g.lineWidth = (strong ? 2.5 : 1.5) * k / z; g.strokeStyle = INK; g.stroke(path);
      g.restore();
    };
    const frame = (s: Surface) => { const b = boxOf(s); g.setTransform(k, 0, 0, k, 0, 0); g.lineWidth = 2; g.strokeStyle = INK; g.strokeRect(b.x0 - 1, b.y0 - 1, b.x1 - b.x0 + 2, b.y1 - b.y0 + 2); };
    pins = [];
    const d = draft();
    const list = [...notes().filter((n) => !d?.notes.some((x) => x.id === n.id)), ...(d?.notes ?? [])];
    if (list.length) for (const [el, s] of surfaces) {
      const of = s.of(), doc = s.doc();
      if (!of || !doc) continue;
      const mine = list.filter((n) => same(n, of) && (!s.main || n.at === s.frame() || !n.frames || n.frames.includes(s.frame())));
      if (!mine.length) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth || !r.width) continue;
      g.setTransform(k, 0, 0, k, 0, 0);
      g.save();
      if (s.main) { g.beginPath(); g.rect(r.left, r.top, r.width, r.height); g.clip(); }
      for (const n of mine) {
        /* made on another frame, it is only hinted at here */
        g.globalAlpha = s.main && n.at !== s.frame() ? 0.4 : 1;
        g.setTransform(k, 0, 0, k, 0, 0);
        for (const stroke of n.strokes) trace(() => { g.beginPath(); stroke.forEach((p, i) => { const [x, y] = s.toPage(p[0], p[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); });
        if (n.spans.length) around(s, n.spans, true);
        const area = areaOf(n, doc);
        if (!area) frame(s);
        const [x, y] = s.toPage(area?.x0 ?? 0, area?.y0 ?? 0);
        const number = numberOf(n);
        const label = number ? String(number) : "…";
        g.setTransform(k, 0, 0, k, 0, 0);
        g.font = "700 12px 'Instrument Sans Variable', sans-serif";
        const wide = Math.max(18, g.measureText(label).width + 10);
        const px = Math.round(x - wide + 2), py = Math.round(y - 14);
        g.fillStyle = "#000"; g.fillRect(px - 1, py - 1, wide + 2, 20);
        g.fillStyle = INK; g.fillRect(px, py, wide, 18);
        g.fillStyle = "#000"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(label, px + wide / 2, py + 9.5);
        if (number) pins.push({ x: px + wide / 2, y: py + 9, note: n });
      }
      g.restore();
    }
    g.setTransform(k, 0, 0, k, 0, 0);
    if (line && line.length > 1) trace(() => { g.beginPath(); line!.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); });
    else if (over && !d) {
      const seen = over.surface.main && [...surfaces].find(([, s]) => s === over!.surface)?.[0].getBoundingClientRect();
      g.save();
      if (seen) { g.setTransform(k, 0, 0, k, 0, 0); g.beginPath(); g.rect(seen.left, seen.top, seen.width, seen.height); g.clip(); }
      if (over.part) around(over.surface, over.part.spans, false); else frame(over.surface);
      g.restore();
      const name = over.part ? `${over.part.name}${over.part.layer ? ` · ${over.part.layer}` : ""}` : "Whole picture";
      const b = boxOf(over.surface);
      const top = over.part ? over.surface.toPage(over.part.spans[0][1], over.part.spans[0][0]) : [b.x0, b.y0];
      g.setTransform(k, 0, 0, k, 0, 0);
      g.font = "600 12px 'Instrument Sans Variable', sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
      const wide = g.measureText(name).width + 12;
      const [x, y] = [Math.min(innerWidth - wide - 4, Math.max(4, top[0])), Math.max(4, top[1] - 24)];
      g.fillStyle = "#000"; g.fillRect(x, y, wide, 20); g.fillStyle = "#fff"; g.fillText(name, x + 6, y + 10.5);
    }
  };

  const blocked = () => !!document.querySelector("dialog[open]") || !!popup();
  const surfaceAt = (x: number, y: number): Surface | undefined => {
    const el = document.elementFromPoint(x, y);
    /* the plate a picture lies on counts as the picture */
    const s = el ? surfaces.get(el) ?? surfaces.get(el.closest(".thumb")?.querySelector("canvas") ?? el) : undefined;
    return s?.of() && s.doc() ? s : undefined;
  };
  const look = (x: number, y: number) => {
    const s = surfaceAt(x, y);
    if (!s) { over = undefined; return; }
    const [ax, ay] = s.toArt(x, y).map(Math.floor);
    const frame = s.frame();
    if (over?.surface === s && over.frame === frame && over.part?.spans.some(([r, a, b]) => r === ay && ax >= a && ax <= b)) return;
    over = { surface: s, frame, part: partAt(s.doc()!, frame, ax, ay, lookFor(s.of()?.sprite)?.palette ?? []) };
  };
  const noteFor = (s: Surface, more: Partial<Note>): Note => ({ id: crypto.randomUUID().slice(0, 8), text: "", at: s.frame(), strokes: [], spans: [], scope: "all", ...s.of()!, ...more });
  const begin = (list: Note[], at: Draft["at"]) => { over = undefined; setDraft({ notes: list, at }); flush(); };

  const press = (e: PointerEvent) => {
    const target = e.target as Element;
    if (blocked() || held || e.button !== 0 || !e.isPrimary || target.closest?.(".mark-ui")) return;
    const s = surfaceAt(e.clientX, e.clientY);
    if (!s && target.closest?.("button, a, input, select, textarea, label, summary, .popup, .window-bar, .timeline, .menubar, .tabs")) return;
    e.preventDefault();
    e.stopPropagation();
    const pin = pins.find((p) => Math.abs(p.x - e.clientX) < 12 && Math.abs(p.y - e.clientY) < 12);
    if (pin) { void finish(); edit(pin.note, e.clientX, e.clientY); return; }
    line = [[e.clientX, e.clientY]];
    start = s;
  };
  const move = (e: PointerEvent) => {
    if (line) {
      e.stopPropagation();
      for (const step of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) { const last = line.at(-1)!; if (Math.hypot(step.clientX - last[0], step.clientY - last[1]) >= 2) line.push([step.clientX, step.clientY]); }
    } else if (!blocked() && !draft() && !held && e.pointerType !== "touch") look(e.clientX, e.clientY);
    else over = undefined;
  };
  const release = (e: PointerEvent) => {
    if (!line) return;
    e.preventDefault();
    e.stopPropagation();
    const drawn = line, from = start;
    line = start = undefined;
    if (e.type === "pointercancel") return;
    const b = bounds(drawn);
    if (b.x1 - b.x0 < 5 && b.y1 - b.y0 < 5) {
      void finish();
      if (!from) return;
      const [x, y] = from.toArt(...drawn[0]).map(Math.floor);
      const part = partAt(from.doc()!, from.frame(), x, y, lookFor(from.of()?.sprite)?.palette ?? []);
      const box = part ? (() => { const a = areaOf({ strokes: [], spans: part.spans }, from.doc()!)!; const [x0, y0] = from.toPage(a.x0, a.y0), [x1, y1] = from.toPage(a.x1 + 1, a.y1 + 1); return { x0, y0, x1, y1 }; })() : { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
      begin([noteFor(from, part ? { spans: part.spans, layer: part.layer } : {})], box);
      return;
    }
    /* a line belongs to every drawing it touches or goes around */
    const hit = [...surfaces.entries()].filter(([el, s]) => {
      if (!s.of() || !s.doc()) return false;
      if (s === from) return true;
      if (from?.main) return false;
      const r = el.getBoundingClientRect(), a = boxOf(s);
      if (!r.width || a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1) return false;
      return drawn.some(([x, y]) => x >= a.x0 && x <= a.x1 && y >= a.y0 && y <= a.y1) || encloses(drawn, [(a.x0 + a.x1) / 2, (a.y0 + a.y1) / 2]);
    }).map(([, s]) => s);
    if (!hit.length) return;
    const strokeOn = (s: Surface) => fewer(drawn).map(([x, y]): Point => { const p = s.toArt(x, y); return [round(p[0]), round(p[1])]; });
    const now = draft();
    /* another line before anything is written belongs to the same remark */
    if (now && !text().trim() && !now.old && hit.length === 1 && now.notes.length === 1 && same(now.notes[0], hit[0].of()) && now.notes[0].at === hit[0].frame()) {
      begin([{ ...now.notes[0], strokes: [...now.notes[0].strokes, strokeOn(hit[0])] }], { x0: Math.min(now.at.x0, b.x0), y0: Math.min(now.at.y0, b.y0), x1: Math.max(now.at.x1, b.x1), y1: Math.max(now.at.y1, b.y1) });
      return;
    }
    void finish();
    begin(hit.map((s) => noteFor(s, { strokes: [strokeOn(s)] })), b);
  };
  /* the click that follows would open the card or draw */
  const click = (e: MouseEvent) => { if (!blocked() && e.detail && !(e.target as Element).closest?.(".mark-ui") && surfaceAt(e.clientX, e.clientY)) { e.preventDefault(); e.stopPropagation(); } };
  const space = (e: KeyboardEvent) => { if (e.code === "Space" && !(e.target as Element).closest?.("textarea, input")) held = e.type === "keydown"; };

  createEffect(marking, (on) => {
    if (!on) { setDraft(undefined); setText(""); setKeep(false); return; }
    document.body.classList.add("marking");
    let running = true;
    const loop = () => { if (!running) return; untrack(paint); requestAnimationFrame(loop); };
    loop();
    const wrap = <E extends Event>(f: (e: E) => void) => (e: E) => untrack(() => f(e));
    const events: [string, (e: never) => void][] = [["pointerdown", wrap(press)], ["pointermove", wrap(move)], ["pointerup", wrap(release)], ["pointercancel", wrap(release)], ["click", wrap(click)], ["keydown", wrap(space)], ["keyup", wrap(space)]];
    for (const [name, f] of events) addEventListener(name, f as EventListener, true);
    return () => {
      running = false; line = start = over = undefined; held = false;
      document.body.classList.remove("marking");
      for (const [name, f] of events) removeEventListener(name, f as EventListener, true);
    };
  });
  const sprites = () => new Set(notes().map((n) => n.sprite)).size;
  return (
    <Show when={marking()}>
      <canvas class="mark-board" aria-hidden="true" ref={(c) => { board = c; }} />
      <Show when={draft()}>{(d) => <Writer draft={d()} />}</Show>
      <div class="mark-bar mark-ui" role="toolbar" aria-label="Remarks">
        <Icon name="remark" />
        <Show when={notes().length} fallback={<span class="grow">{here() && here() !== "queue" && here() !== "models" && here() !== "look" ? "Click a part of the drawing, or draw around it." : here() ? "Open a sprite or the library to make remarks." : "Click a sprite, or draw around several."}</span>}>
          <strong class="grow">{plural(notes().length, "remark")}{sprites() > 1 ? ` on ${sprites()} sprites` : ""}</strong>
          <button type="button" onClick={() => { drop(); setNotes([]); }}>Clear</button>
        </Show>
        <button type="button" class="model-name" title="The model that will fix it" onClick={chooseModel}>{modelName()}</button>
        <Show when={notes().length}><button type="button" class="primary" disabled={!choices().length} onClick={() => void finish().then(() => sendNotes(untrack(notes))).then((ok) => { if (ok) setMarking(false); })}>Send {plural(notes().length, "remark")}</button></Show>
        <IconButton icon="close" label="Stop making remarks (R)" onClick={() => setMarking(false)} />
      </div>
    </Show>
  );
};
/** For the menu bar: how many wait to be sent. */
export const waitingNotes = () => notes().length;
