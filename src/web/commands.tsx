/** Everything the program can do, once: the menus show it and the keys run it. */
import { createSignal, flush, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { SpriteKind } from "../shared/checks.ts";
import { isFont } from "../shared/font.ts";
import { isOutfit } from "../shared/outfit.ts";
import { partsOf } from "../shared/parts.ts";
import type { Project } from "../shared/types.ts";
import { patch } from "./api.ts";
import { desktop } from "./desktop.ts";
import { go } from "./route.ts";
import { cropped, spread } from "./ui/selection.ts";
import { closeTab, current, here, sayBusy, type Session } from "./session.ts";
import { attempt, openProject, project, sprites, state } from "./state.ts";
import { marking, setMarking } from "./surfaces.ts";
import { AskDialog } from "./ui/ask-dialog.tsx";
import { BetweenDialog, ClipDialog, Details, DurationDialog, HelpDialog, LayerDialog, RecolorDialog, Versions } from "./ui/dialogs.tsx";
import { ExportPathDialog, ProjectDialog } from "./ui/project.tsx";
import { DrawDialog } from "./ui/draw-dialog.tsx";
import { LookDialog } from "./ui/own-look.tsx";
import { ExportDialog } from "./ui/export-dialog.tsx";
import { CharDialog, FontDialog } from "./ui/font.tsx";
import { ImportDialog } from "./ui/import-dialog.tsx";
import { stage } from "./ui/canvas.tsx";
import { MotionDialog, TerrainDialog } from "./ui/world.tsx";
import { taken } from "./ui/parts.tsx";
import { type Command, type Entry, type Menu, popup } from "./ui/popup.tsx";
import { type Backdrop, openDock, set, type Tool, toggle, ui } from "./ui/tools.ts";

/* ---- one dialog at a time ---- */

export const [dialog, setDialog] = createSignal<((close: () => void) => JSX.Element) | undefined>(undefined);
export const show = (what: (close: () => void) => JSX.Element): void => { setDialog(() => what); };
export const closeDialog = () => { setDialog(undefined); };

export const importFiles = (files: File[]) => { if (files.length) show((close) => <ImportDialog files={files} onClose={close} />); };
const chooseFiles = () => {
  const input = document.createElement("input");
  Object.assign(input, { type: "file", multiple: true, accept: "image/*,.json", onchange: () => importFiles([...(input.files ?? [])]) });
  input.click();
};
export const newSprites = () => show((close) => <DrawDialog onClose={close} />);
/** The same window, set for one kind; `wearer` is who gets an outfit. */
export const drawKind = (kind: SpriteKind, wearer?: string) => show((close) => <DrawDialog kind={kind} wearer={wearer} onClose={close} />);
export const newBlocks = (fill?: string) => show((close) => <TerrainDialog fill={fill} onClose={close} />);
export const newFont = () => show((close) => <FontDialog onClose={close} />);
export const ownLook = (ids: string[]) => show((close) => <LookDialog ids={ids} onClose={close} />);
export const moveParts = (s: Session) => show((close) => <MotionDialog editor={s.editor} onClose={close} />);
export const newProject = () => show((close) => <ProjectDialog onClose={close} onMade={async (p: Project) => { await openProject(p.id); go("#/look"); }} />);
export const exportSprites = (ids: string[]) => show((close) => <ExportDialog ids={ids} onClose={close} />);
export const askFor = (ids: string[]) => show((close) => <AskDialog ids={ids} kind="edit" onClose={close} />);
export const betweenFrames = (s: Session) => {
  const from = s.editor.frame(), to = s.editor.following();
  if (to !== undefined) show((close) => <BetweenDialog editor={s.editor} from={from} to={to} onClose={close} onAsk={(count, wish) => { s.ask.setTake(undefined); void s.ask.send("inbetween", { between: { from, to, count }, instructions: wish }); }} />);
};
export const tagDialog = (s: Session, clip = s.editor.clip()) => { if (clip) show((close) => <ClipDialog editor={s.editor} clip={clip} onClose={close} />); };
export const newTag = (s: Session) => { const made = s.editor.makeClip(); flush(); const clip = s.editor.doc()?.clips.find((c) => c.name === made.name); if (clip) tagDialog(s, clip); };
export const layerDialog = (s: Session, at = s.editor.layer()) => show((close) => <LayerDialog editor={s.editor} at={at} onClose={close} />);
export const durationDialog = (s: Session) => show((close) => <DurationDialog editor={s.editor} onClose={close} />);
/** Which character a frame of a font shows. */
export const charDialog = (s: Session) => show((close) => <CharDialog editor={s.editor} onClose={close} />);
export const recolorDialog = (s: Session, from?: string) => show((close) => <RecolorDialog editor={s.editor} from={from} onClose={close} />);
export const detailsDialog = (s: Session) => show((close) => <Details editor={s.editor} onClose={close} />);
const exportOne = (s: Session) => void s.editor.save().then(() => exportSprites([s.id]));

const change = (id: string, what: object) => void attempt(() => patch("/sprites", { ids: [id], patch: what }));
const order = () => sprites().map((s) => s.id);
const neighbour = (id: string, by: number) => { const list = order(); const at = list.indexOf(id); return at < 0 ? undefined : list[at + by]; };

/* ---- menus ---- */

/** Where a folder of the library is written, or the whole project; `to` is suggested. */
export const exportPath = (folder = "", to?: string) => show((close) => <ExportPathDialog folder={folder} to={to} onClose={close} />);
export const projectSettings = () => { const p = project(); if (p) show((close) => <ProjectDialog project={p} onClose={close} />); };
/** The other projects, and what one does with this one. */
export const projectEntries = (): Entry[] => [
  ...state.projects.map((p): Command => ({ label: p.name, on: p.id === state.projectId, run: () => { if (p.id !== state.projectId) void attempt(() => openProject(p.id)); } })),
  "-",
  { label: "Project files", run: () => go("#/files") },
  { label: "Project settings…", run: projectSettings },
  { label: "New project…", run: newProject },
];

export const frameMenu = (s: Session): Entry[] => {
  const e = s.editor;
  const total = () => e.shown()?.frames.length ?? 1;
  const taken = !!e.peek() || !e.doc();
  const font = !!e.doc() && isFont(e.doc()!);
  return [
    ...(font ? [{ label: "Which character…", run: () => charDialog(s), off: taken }, "-" as const] : []),
    { label: "New frame, like this one", keys: "Alt+N", run: e.duplicate, off: taken },
    { label: "New empty frame", keys: "Alt+B", run: e.addFrame, off: taken },
    { label: "Frames in between…", keys: "Alt+I", run: () => betweenFrames(s), off: taken || e.following() === undefined },
    { label: "Remove frame", keys: "Alt+C", run: e.removeFrames, off: taken || total() < 2 },
    "-",
    { label: "Duration…", keys: "P", run: () => durationDialog(s), off: taken },
    { label: "Move frame left", run: () => e.moveFrame(-1), off: taken || e.frame() === 0 },
    { label: "Move frame right", run: () => e.moveFrame(1), off: taken || e.frame() >= total() - 1 },
    "-",
    { label: "New tag from chosen frames…", keys: "F2", run: () => newTag(s), off: taken },
    { label: "Tag…", run: () => tagDialog(s), off: taken || !e.clip() },
    "-",
    { label: e.playing() ? "Stop" : "Play", keys: "Enter", run: () => e.setPlaying(!e.playing()), off: total() < 2 },
    { label: "First frame", keys: "Home", run: () => e.setFrame(e.course().from) },
    { label: "Previous frame", keys: "Left", run: () => e.setFrame(e.frame() - 1) },
    { label: "Next frame", keys: "Right", run: () => e.setFrame(e.frame() + 1) },
    { label: "Last frame", keys: "End", run: () => e.setFrame(e.course().to) },
  ];
};
export const layerMenu = (s: Session, at = s.editor.layer()): Entry[] => {
  const e = s.editor;
  const total = e.doc()?.layers.length ?? 1;
  const taken = !!e.peek() || !e.doc();
  const layer = e.doc()?.layers[at];
  /* the body under an outfit belongs to another sprite */
  const body = !!layer?.guide && layer.guide !== "design";
  const below = e.doc()?.layers[at - 1];
  return [
    { label: "New layer", keys: "Shift+N", run: e.addLayer, off: taken },
    { label: "Name and place…", run: () => layerDialog(s, at), off: taken || body },
    { label: "Visible", on: !layer?.hidden, run: () => e.changeLayer(at, { hidden: !layer?.hidden }), off: taken },
    "-",
    { label: "Move up", run: () => e.swapLayer(at, 1), off: taken || at >= total - 1 },
    { label: "Move down", run: () => e.swapLayer(at, -1), off: taken || at === 0 },
    { label: "Merge down", run: () => e.mergeDown(at), off: taken || at === 0 || !!layer?.guide || !!below?.guide },
    { label: "Remove layer", run: () => e.removeLayer(at), off: taken || body || total < 2 || (!layer?.guide && e.doc()!.layers.filter((l) => !l.guide).length < 2) },
  ];
};

export const menus = (): Menu[] => {
  const s = current();
  const e = s?.editor;
  const ready = !!e?.doc();
  /* a take can be looked at but not drawn on */
  const draws = ready && !e!.peek() && !s!.live();
  const picked = ready && !!e!.selection();
  const meta = e?.meta();
  const flag = (label: string, key: Parameters<typeof toggle>[0], keys?: string): Command => ({ label, keys, on: ui[key], run: () => toggle(key), off: !ready });
  return [
    { label: "File", items: [
      { label: "New sprites…", keys: "Alt+Shift+N", run: newSprites },
      { label: "New blocks with edges and corners…", run: () => newBlocks(meta?.id) },
      { label: "New pixel font…", run: newFont },
      { label: "Import pictures…", keys: "Ctrl+O", run: chooseFiles },
      "-",
      { label: "Export…", keys: "Ctrl+E", run: () => exportOne(s!), off: !ready },
      { label: "Save now", keys: "Ctrl+S", run: () => void e!.save(), off: !ready },
      { label: "Versions…", run: () => show((close) => <Versions editor={e!} onClose={close} />), off: !ready },
      "-",
      ...(desktop ? [{ label: "Data folder…", run: () => void desktop!.dataFolder() }, "-" as const] : []),
      { label: "Close tab", keys: "Alt+W", run: () => closeTab(here()), off: !here() },
    ] },
    { label: "Edit", items: [
      { label: "Undo", keys: "Ctrl+Z", run: () => e!.undo(), off: !ready || !e!.steps()[0] },
      { label: "Redo", keys: "Ctrl+Y", run: () => e!.redo(), off: !ready || !e!.steps()[1] },
      "-",
      { label: "Cut", keys: "Ctrl+X", run: () => { e!.copy(); e!.fill(""); }, off: !draws },
      { label: "Copy", keys: "Ctrl+C", run: () => e!.copy(), off: !draws },
      { label: "Paste", keys: "Ctrl+V", run: () => e!.paste(), off: !draws },
      { label: "Clear", keys: "Delete", run: () => e!.fill(""), off: !draws },
      { label: "Fill", keys: "F", run: () => e!.fill(ui.color), off: !draws },
      "-",
      { label: "Flip across", keys: "Shift+H", run: () => e!.turn("across"), off: !draws },
      { label: "Flip down", keys: "Shift+V", run: () => e!.turn("down"), off: !draws },
      { label: "Turn right", run: () => e!.turn("right"), off: !draws },
      { label: "Turn left", run: () => e!.turn("left"), off: !draws },
      { label: "Turn halfway", run: () => e!.turn("half"), off: !draws },
      "-",
      { label: "Outline in the chosen colour", keys: "Shift+O", run: () => e!.outline(ui.color), off: !draws },
      { label: "Replace a colour…", keys: "Shift+R", run: () => recolorDialog(s!), off: !draws },
    ] },
    { label: "Sprite", items: [
      { label: "Name, size, ground line…", keys: "Ctrl+P", run: () => detailsDialog(s!), off: !draws },
      { label: "Approved", on: meta?.status === "approved", run: () => change(meta!.id, { status: meta!.status === "approved" ? "draft" : "approved" }), off: !meta },
      { label: "Example for models", on: !!meta?.example, run: () => change(meta!.id, { example: !meta!.example }), off: !meta },
      { label: "A look of its own…", on: !!meta?.look, run: () => ownLook([meta!.id]), off: !meta },
      "-",
      { label: "Draw an outfit for this one…", run: () => drawKind("outfit", meta!.id), off: !meta || !["character", "creature", "boss"].includes(meta.kind) || !ready || isOutfit(e!.doc()!) },
      { label: "Fetch the body again", run: () => void e!.refit(), off: !draws || !isOutfit(e!.doc()!) },
      { label: "Move the parts…", run: () => moveParts(s!), off: !draws || meta?.kind !== "boss" || e!.blank() || partsOf(e!.doc()!).length < 2 },
      "-",
      { label: "Previous sprite", keys: "Ctrl+Up", run: () => go(`#/s/${neighbour(s!.id, -1)}`), off: !s || !neighbour(s.id, -1) },
      { label: "Next sprite", keys: "Ctrl+Down", run: () => go(`#/s/${neighbour(s!.id, 1)}`), off: !s || !neighbour(s.id, 1) },
    ] },
    { label: "Layer", items: s ? layerMenu(s) : [{ label: "New layer", run: () => {}, off: true }] },
    { label: "Frame", items: s ? frameMenu(s) : [{ label: "New frame", run: () => {}, off: true }] },
    { label: "Select", items: [
      { label: "All", keys: "Ctrl+A", run: () => { set({ tool: "select" }); e!.setSelection({ x: 0, y: 0, w: e!.doc()!.w, h: e!.doc()!.h }); }, off: !draws },
      { label: "Nothing", keys: "Ctrl+D", run: () => { e!.forgetLift(); e!.setSelection(undefined); }, off: !picked },
      { label: "The rest instead", keys: "Ctrl+Shift+I", run: () => { const d = e!.doc()!; e!.forgetLift(); e!.setSelection(cropped(spread(e!.selection(), d.w, d.h).map((v) => v ^ 1), d.w, d.h)); }, off: !draws },
    ] },
    { label: "View", items: [
      { label: "Zoom in", keys: "Ctrl++", run: () => stage.zoom(1), off: !ready }, { label: "Zoom out", keys: "Ctrl+-", run: () => stage.zoom(-1), off: !ready }, { label: "Fit", keys: "0", run: () => stage.fit(), off: !ready },
      "-",
      flag("Onion skin", "onion", "F3"), flag("Grid", "grid", "Ctrl+'"), flag("Ground line, height, hand points", "guides", "Shift+G"), flag("Repeated as ground", "repeat"),
      "-",
      flag("Colours", "colors"), flag("Timeline", "timeline", "Tab"), flag("Small pictures in the timeline", "thumbs"), flag("Preview", "preview", "F7"), flag("Side panel", "dock"),
      "-",
      ...(["checker", "dark", "light", "sky"] as Backdrop[]).map((b): Command => ({ label: `Background: ${b}`, on: ui.backdrop === b, run: () => set({ backdrop: b }), off: !ready })),
    ] },
    { label: "Model", items: [
      { label: "Remarks on the picture", keys: "R", on: marking(), run: () => setMarking(!untrack(marking)) },
      { label: "Ask for a change…", keys: "A", run: () => { openDock("ask"); document.querySelector<HTMLTextAreaElement>(".dock textarea.wish")?.focus(); }, off: !ready },
      { label: "Takes", run: () => openDock("takes"), off: !ready },
      { label: "Checks", run: () => openDock("checks"), off: !ready },
      "-",
      { label: "Queue", on: here() === "queue", run: () => go("#/queue") },
      { label: "Connected models", on: here() === "models", run: () => go("#/models") },
    ] },
    { label: "Project", items: [
      { label: "All sprites", on: here() === "", run: () => go("#/") },
      { label: "Look: style, palette, references", on: here() === "look", run: () => go("#/look") },
      { label: "Project files", on: here() === "files", run: () => go("#/files") },
      { label: "Export path…", run: () => exportPath() },
      { label: "Project settings…", run: projectSettings },
      "-",
      ...state.projects.map((p): Command => ({ label: p.name, on: p.id === state.projectId, run: () => { if (p.id !== state.projectId) void attempt(() => openProject(p.id)); } })),
      { label: "New project…", run: newProject },
    ] },
    { label: "Help", items: [{ label: "Keys and mouse", keys: "F1", run: () => show((close) => <HelpDialog menus={untrack(menus)} onClose={close} />) }] },
  ];
};

/* ---- keys ---- */

export const TOOL_KEYS: { tool: Tool; label: string; keys: string; icon: string }[] = [
  { tool: "select", label: "Rectangular selection", keys: "M", icon: "select" }, { tool: "lasso", label: "Lasso", keys: "Q", icon: "lasso" }, { tool: "wand", label: "Magic wand", keys: "W", icon: "wand" },
  { tool: "pencil", label: "Pencil", keys: "B", icon: "pencil" }, { tool: "eraser", label: "Eraser", keys: "E", icon: "eraser" }, { tool: "pick", label: "Eyedropper", keys: "I", icon: "pick" },
  { tool: "zoom", label: "Zoom", keys: "Z", icon: "zoom" }, { tool: "hand", label: "Move the view", keys: "H", icon: "hand" }, { tool: "move", label: "Move the drawing", keys: "V", icon: "move" },
  { tool: "fill", label: "Paint bucket", keys: "G", icon: "fill" }, { tool: "line", label: "Line", keys: "L", icon: "line" }, { tool: "rect", label: "Rectangle", keys: "U", icon: "rect" }, { tool: "ellipse", label: "Ellipse", keys: "Shift+U", icon: "ellipse" },
  { tool: "anchor", label: "Hand, shoulder and grip points", keys: "Shift+P", icon: "anchor" },
];
const ARROWS: Record<string, [number, number]> = { Left: [-1, 0], Right: [1, 0], Up: [0, -1], Down: [0, 1] };

/** "Ctrl+Shift+Z" for what was pressed. */
const signOf = (ev: KeyboardEvent): string => {
  const named = ev.key.startsWith("Arrow") ? ev.key.slice(5) : ev.key === " " ? "Space" : ev.key === "Backspace" ? "Delete" : ev.key;
  /* with Alt some keyboards write other letters */
  const letter = /^Key[A-Z]$/.test(ev.code) && (ev.altKey || ev.ctrlKey || ev.metaKey) && !/^[a-z]$/i.test(named) ? ev.code.slice(3) : named;
  const key = letter.length === 1 ? letter.toUpperCase() : letter;
  const shift = ev.shiftKey && (key.length > 1 || /[A-Z]/.test(key));
  return `${ev.ctrlKey || ev.metaKey ? "Ctrl+" : ""}${ev.altKey ? "Alt+" : ""}${shift ? "Shift+" : ""}${key === "=" ? "+" : key}`;
};

export const onKey = (ev: KeyboardEvent): void => {
  if (ev.defaultPrevented || taken(ev) || popup() || dialog()) return;
  const sign = signOf(ev);
  const control = (ev.target as HTMLElement).closest?.("button, a, summary");
  if ((sign === "Enter" || sign === "Tab" || sign === "Space") && (control || !current())) return;
  const run = (f: () => void) => { ev.preventDefault(); f(); };
  const command = menus().flatMap((m) => m.items).find((i): i is Command => typeof i === "object" && "run" in i && i.keys === sign);
  const s = current();
  const e = s?.editor;
  const arrow = ARROWS[sign.replace(/^(Shift|Alt)\+/, "")];
  if (arrow && e?.doc()) {
    if (ev.altKey) return e.peek() ? undefined : run(() => e.nudge(...arrow));
    if (e.selection() && !ev.ctrlKey) return run(() => e.moveSelection(...(ev.shiftKey ? [arrow[0] * 8, arrow[1] * 8] as const : arrow)));
    if (arrow[0] && !ev.ctrlKey) return run(() => e.setFrame(e.frame() + arrow[0], ev.shiftKey));
  }
  if (command) {
    if (!command.off) run(command.run);
    else { if (s) sayBusy(s); if (ev.ctrlKey && "OSEP'".includes(sign.at(-1)!)) ev.preventDefault(); }
    return;
  }
  if (!e?.doc()) return;
  const tool = TOOL_KEYS.find((t) => t.keys === sign);
  if (tool) return run(() => { setMarking(false); set({ tool: tool.tool }); });
  switch (sign) {
    case "X": return run(() => set({ color: ui.back, back: ui.color }));
    case "+": return run(() => set({ brush: Math.min(16, ui.brush + 1) }));
    case "-": return run(() => set({ brush: Math.max(1, ui.brush - 1) }));
    case "1": case "2": case "3": case "4": case "5": case "6": return run(() => stage.zoomTo(2 ** (Number(sign) - 1)));
    case "Ctrl+Shift+Z": return run(e.redo);
    case ",": return run(() => e.setFrame(e.frame() - 1));
    case ".": return run(() => e.setFrame(e.frame() + 1));
    case "Escape": return run(() => {
      if (marking()) setMarking(false);
      else if (e.playing()) e.setPlaying(false);
      else if (e.selection()) { e.forgetLift(); e.setSelection(undefined); }
      else if (e.peek()) e.setPeek(undefined);
      else s!.setWatching("");
    });
  }
};
