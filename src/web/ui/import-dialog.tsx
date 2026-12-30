/** Bringing in pictures: finds the true pixel size, cuts sheets into frames, matches the palette. */
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { SpriteKind } from "../../shared/checks.ts";
import { MAX_SIDE, toWire } from "../../shared/doc.ts";
import { cutSprites, readSheet, type SheetInfo, type Source } from "../../shared/importing.ts";
import { paletteColors } from "../../shared/palette.ts";
import { detectScale, type Rgba } from "../../shared/pixelize.ts";
import type { SpriteMeta } from "../../shared/types.ts";
import { post } from "../api.ts";
import { attempt, folders, project, state, toast } from "../state.ts";
import { SpriteView } from "../view.tsx";
import { KIND_LABELS } from "./draw-dialog.tsx";
import { Check, Dialog, Field, NumberInput, plural } from "./parts.tsx";


const readImage = async (file: Blob): Promise<Rgba> => {
  const bitmap = await createImageBitmap(file, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  return { w: bitmap.width, h: bitmap.height, data };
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

  const make = (s: Source) => cutSprites(s, {
    pixel: auto() ? undefined : scale(), clear: background() && kind() !== "tile", palette: snap() ? paletteColors(project()?.palette ?? []) : undefined, limit: limit(),
    cell: slice() ? cell() : undefined, rows: rows(), split: split(),
  });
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
