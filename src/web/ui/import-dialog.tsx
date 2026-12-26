/** Bringing in pictures: finds the true pixel size, cuts sheets into frames, matches the palette. */
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { SpriteKind } from "../../shared/checks.ts";
import { blankFrame, type Clip, contentBox, isBlank, MAX_FRAMES, MAX_SIDE, newDoc, type SpriteDoc, toWire } from "../../shared/doc.ts";
import { paletteColors } from "../../shared/palette.ts";
import { detectScale, dropBackground, quantize, type Rgba, shrink } from "../../shared/pixelize.ts";
import type { SpriteMeta } from "../../shared/types.ts";
import { post } from "../api.ts";
import { attempt, folders, project, state, toast } from "../state.ts";
import { SpriteView } from "../view.tsx";
import { KIND_LABELS } from "./draw-dialog.tsx";
import { Check, Dialog, Field, NumberInput, plural } from "./parts.tsx";

interface SheetInfo { cells: { x: number; y: number; w: number; h: number; ox: number; oy: number; ms: number; anchors: Record<string, { x: number; y: number; angle?: number }> }[]; w: number; h: number; clips: Clip[] }
interface Source { name: string; image: Rgba; scale: number; ox: number; oy: number; sheet?: SheetInfo }

/** Reads Aseprite's JSON, array or hash, including what this app exports. */
export const readSheet = (json: any): SheetInfo | undefined => {
  const list: any[] = Array.isArray(json?.frames) ? json.frames : Object.values(json?.frames ?? {});
  if (!list.length || !list.every((f) => f?.frame)) return undefined;
  const size = list[0].sourceSize ?? list[0].frame;
  return {
    w: size.w, h: size.h,
    cells: list.map((f) => ({ ...f.frame, ox: f.spriteSourceSize?.x ?? 0, oy: f.spriteSourceSize?.y ?? 0, ms: Number(f.duration) || 120, anchors: f.anchors ?? {} })),
    clips: (json.meta?.frameTags ?? []).map((t: any): Clip => ({ name: String(t.name), from: t.from, to: t.to, loop: t.direction === "pingpong" ? "pingpong" : t.repeat === "1" ? "once" : "loop" })),
  };
};

const readImage = async (file: Blob): Promise<Rgba> => {
  const bitmap = await createImageBitmap(file, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return { w: bitmap.width, h: bitmap.height, data };
};

const cut = (px: Uint8Array, w: number, x: number, y: number, cw: number, ch: number, into: Uint8Array, dw: number, dh: number, ox = 0, oy = 0) => {
  const h = px.length / w;
  for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
    if (x + i < w && y + j < h && i + ox < dw && j + oy < dh) into[(j + oy) * dw + i + ox] = px[(y + j) * w + x + i];
  }
};

export const ImportDialog = (props: { files: File[]; onClose: () => void }) => {
  const [sources, setSources] = createSignal<Source[]>([]);
  const [reading, setReading] = createSignal(true);
  const [kind, setKind] = createSignal<SpriteKind>("item");
  const [folder, setFolder] = createSignal("");
  const [auto, setAuto] = createSignal(true);
  const [scale, setScale] = createSignal(1);
  const [slice, setSlice] = createSignal(false);
  const [cell, setCell] = createSignal<[number, number]>([32, 32]);
  const [rows, setRows] = createSignal(true);
  const [split, setSplit] = createSignal(false);
  const [background, setBackground] = createSignal(true);
  const [snap, setSnap] = createSignal(untrack(() => !!project()?.lock));
  const [limit, setLimit] = createSignal(48);
  const [busy, setBusy] = createSignal(false);

  createEffect(() => props.files, (files) => {
    void (async () => {
      const data = new Map<string, SheetInfo>();
      for (const f of files.filter((x) => /\.json$/i.test(x.name))) {
        const info = await f.text().then((t) => readSheet(JSON.parse(t))).catch(() => undefined);
        if (info) data.set(f.name.replace(/\.json$/i, "").toLowerCase(), info);
        else toast(`${f.name} isn't sheet data this app can read`, { bad: true });
      }
      const found: Source[] = [];
      for (const f of files.filter((x) => !/\.json$/i.test(x.name))) {
        const name = f.name.replace(/\.\w+$/, "");
        try {
          const image = await readImage(f);
          const sheet = data.get(name.toLowerCase());
          found.push({ name, image, ...(sheet ? { scale: 1, ox: 0, oy: 0, sheet } : detectScale(image)) });
        } catch { toast(`${f.name} can't be read as a picture`, { bad: true }); }
      }
      setSources(found);
      setReading(false);
      if (found[0] && !found[0].sheet) {
        const s = found[0];
        const [w, h] = [Math.floor(s.image.w / s.scale), Math.floor(s.image.h / s.scale)];
        /* a strip of squares is the commonest sheet */
        if (w > h && w % h === 0 && h >= 8) { setCell([h, h]); setSlice(true); }
        else if (w > MAX_SIDE || h > MAX_SIDE) setSlice(true);
      }
    })();
  });

  const make = (s: Source): { name: string; doc: SpriteDoc }[] => {
    const n = auto() ? s.scale : scale();
    let image = shrink(s.image, n, auto() ? s.ox : 0, auto() ? s.oy : 0);
    if (background() && kind() !== "tile") image = dropBackground(image);
    const { px, colors } = quantize(image, snap() ? { palette: paletteColors(project()?.palette ?? []) } : { limit: limit() });
    if (s.sheet) {
      const { sheet } = s;
      const doc: SpriteDoc = { ...newDoc(sheet.w, sheet.h), colors, clips: sheet.clips };
      doc.frames = sheet.cells.slice(0, MAX_FRAMES).map((c) => {
        const frame = { ...blankFrame(doc, c.ms), anchors: c.anchors };
        cut(px, image.w, c.x, c.y, c.w, c.h, frame.cels[0], doc.w, doc.h, c.ox, c.oy);
        return frame;
      });
      return [{ name: s.name, doc }];
    }
    const [cw, ch] = slice() ? cell() : [image.w, image.h];
    if (cw > MAX_SIDE || ch > MAX_SIDE) return [];
    const doc: SpriteDoc = { ...newDoc(cw, ch), colors, frames: [] };
    for (let y = 0; y + ch <= image.h; y += ch) {
      const from = doc.frames.length;
      const row = [];
      for (let x = 0; x + cw <= image.w; x += cw) {
        const frame = blankFrame(doc);
        cut(px, image.w, x, y, cw, ch, frame.cels[0], cw, ch);
        row.push(frame);
      }
      while (row.length && row.at(-1)!.cels[0].every((v) => !v)) row.pop();
      doc.frames.push(...row);
      if (rows() && row.length && !split() && image.h >= ch * 2) doc.clips.push({ name: `row ${Math.round(y / ch) + 1}`, from, to: doc.frames.length - 1, loop: "loop" });
    }
    doc.frames = doc.frames.slice(0, MAX_FRAMES);
    if (!doc.frames.length) return [];
    /* the ground is where most pictures end */
    const feet = doc.frames.flatMap((f) => contentBox(f.cels[0], cw, ch)?.y1 ?? []).sort((a, b) => a - b);
    if (feet.length) doc.pivot.y = feet[Math.floor(feet.length / 2)] - 1;
    if (split() && slice()) return doc.frames.map((f, i) => ({ name: `${s.name} ${i + 1}`, doc: { ...doc, frames: [f], clips: [] } })).filter((d) => !isBlank(d.doc));
    return [{ name: s.name, doc }];
  };
  const made = createMemo(() => sources().flatMap(make));
  const tooBig = () => !slice() && sources().some((s) => !s.sheet && Math.max(s.image.w, s.image.h) / (auto() ? s.scale : scale()) > MAX_SIDE);

  const save = () => {
    setBusy(true);
    void attempt(async () => {
      for (const m of made()) await post<SpriteMeta>("/sprites", { projectId: state.projectId, name: m.name, folder: folder(), kind: kind(), doc: toWire(m.doc) });
      toast(`${plural(made().length, "sprite")} imported`);
      props.onClose();
    }).then(() => setBusy(false));
  };

  return (
    <Dialog title="Import" wide onClose={props.onClose}
      footer={<button type="button" class="primary" disabled={!made().length || busy()} onClick={save}>{busy() ? "Importing…" : `Import ${plural(made().length, "sprite")}`}</button>}>
      <Show when={!reading()} fallback={<p class="muted">Reading…</p>}>
        <div class="columns">
          <div class="import-preview">
            <For each={made().slice(0, 24)}>{(m) => <figure><SpriteView doc={m.doc} box={128} label={m.name} /><figcaption>{m.name}<small>{m.doc.w}×{m.doc.h}, {plural(m.doc.frames.length, "frame")}, {plural(m.doc.colors.length, "colour")}</small></figcaption></figure>}</For>
            <Show when={made().length > 24}><p class="muted">and {made().length - 24} more</p></Show>
            <Show when={tooBig()}><p class="callout">A sprite is {MAX_SIDE} pixels at most. Cut it into frames, or set the pixel size.</p></Show>
          </div>
          <div class="stack">
            <div class="pair">
              <Field label="Kind"><select value={kind()} onChange={(e) => setKind(e.currentTarget.value as SpriteKind)}><For each={Object.entries(KIND_LABELS)}>{([id, label]) => <option value={id} selected={id === kind()}>{label}</option>}</For></select></Field>
              <Field label="Folder"><input list="import-folders" placeholder="None" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} /></Field>
            </div>
            <datalist id="import-folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
            <Check checked={auto()} onChange={setAuto}>Find the pixel size<small>{sources()[0] ? `One pixel is ${sources()[0].scale} screen pixel${sources()[0].scale > 1 ? "s" : ""}` : ""}</small></Check>
            <Show when={!auto()}><Field label="Pixel size"><NumberInput min={1} max={64} value={scale()} onChange={setScale} /></Field></Show>
            <Show when={sources().some((s) => !s.sheet)}>
              <Check checked={slice()} onChange={setSlice}>Cut into frames</Check>
              <Show when={slice()}>
                <Field label="Size of a frame"><span class="row"><NumberInput label="Width" min={1} max={MAX_SIDE} value={cell()[0]} onChange={(w) => setCell([w, cell()[1]])} /><span>×</span><NumberInput label="Height" min={1} max={MAX_SIDE} value={cell()[1]} onChange={(h) => setCell([cell()[0], h])} /></span></Field>
                <Check checked={split()} onChange={setSplit}>Every frame is its own sprite</Check>
                <Show when={!split()}><Check checked={rows()} onChange={setRows}>Every row is a clip</Check></Show>
              </Show>
            </Show>
            <Check checked={background()} onChange={setBackground}>Clear a flat background</Check>
            <Check checked={snap()} onChange={setSnap}>Match the project's palette</Check>
            <Show when={!snap()}><Field label="Most colours"><NumberInput min={2} max={255} value={limit()} onChange={setLimit} /></Field></Show>
          </div>
        </div>
      </Show>
    </Dialog>
  );
};
