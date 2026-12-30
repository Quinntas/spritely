/** Windows for pixel fonts: making one, and saying which character a frame shows. */
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { type SpriteDoc, toWire } from "../../shared/doc.ts";
import { setChar } from "../../shared/edit.ts";
import { FONT, makeFont, sampleText, writeText } from "../../shared/font.ts";
import { nameOfColor, paletteColors } from "../../shared/palette.ts";
import type { SpriteMeta } from "../../shared/types.ts";
import { ACCENTS, BASIC, CAPITAL } from "../../shared/typeface.ts";
import { post } from "../api.ts";
import { go } from "../route.ts";
import { attempt, folders, project, state } from "../state.ts";
import { SpriteView } from "../view.tsx";
import type { EditorState } from "./editor-state.ts";
import { Check, Dialog, Field, Segments } from "./parts.tsx";
import { LaidView } from "./world.tsx";

/** For projects without a palette. */
const PLAIN = ["#101018", "#4a4a58", "#9a9aa8", "#f4f4f4", "#f2c14e", "#d95763", "#5fcde4", "#6abe30"];
const light = (hex: string): number => Number.parseInt(hex.slice(1, 3), 16) * 3 + Number.parseInt(hex.slice(3, 5), 16) * 6 + Number.parseInt(hex.slice(5, 7), 16);

export const FontDialog = (props: { onClose: () => void }) => {
  const ramps = untrack(() => project()?.palette ?? []);
  const colors = ramps.length ? paletteColors(ramps) : PLAIN;
  const byLight = [...colors].sort((a, b) => light(a) - light(b));
  const [options, setOptions] = createSignal({ ...FONT, color: byLight.at(-1)! });
  const [outline, setOutline] = createSignal("");
  const [shadow, setShadow] = createSignal("");
  const [text, setText] = createSignal("");
  const [name, setName] = createSignal("");
  const [folder, setFolder] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const change = (what: Partial<ReturnType<typeof options>>) => setOptions((o) => ({ ...o, ...what }));
  const doc = createMemo((): SpriteDoc => makeFont({ ...options(), outline: outline() || undefined, shadow: shadow() || undefined, ramps }));
  const laid = createMemo(() => writeText(doc(), text().trim() ? text() : sampleText(doc())));
  const usual = () => `Font ${options().size * CAPITAL}${options().bold && options().size > 1 ? " bold" : ""}`;
  const make = () => {
    setBusy(true);
    void attempt(async () => {
      const sprite = await post<SpriteMeta>("/sprites", { projectId: state.projectId, name: name().trim() || usual(), folder: folder(), kind: "interface", doc: toWire(doc()) });
      props.onClose();
      go(`#/s/${sprite.id}`);
    }).then(() => setBusy(false));
  };
  const called = (c: string) => (c ? (nameOfColor(ramps, c) ?? c) : "none");
  const pots = (label: string, list: readonly string[], value: () => string, set: (c: string) => void) => (
    <div class="field" role="group" aria-label={label}><span class="field-label">{label}: {called(value())}</span>
      <div class="pots"><For each={list}>{(c) => <button type="button" class={["pot", { on: c === value(), clear: !c }]} style={{ background: c || undefined }} title={called(c)} aria-label={called(c)} aria-pressed={c === value() ? "true" : "false"} onClick={() => set(c)} />}</For></div>
    </div>
  );
  return (
    <Dialog title="Pixel font" wide onClose={props.onClose} footer={<button type="button" class="primary" disabled={busy()} onClick={make}>Make {doc().frames.length} characters</button>}>
      <div class="columns">
        <div class="stack">
          <div class="field"><span class="field-label">Height of a capital letter</span><Segments label="Height of a capital letter" value={String(options().size)} onChange={(size) => change({ size: Number(size) })} options={[1, 2, 3].map((n) => ({ value: String(n), label: `${n * CAPITAL} px` }))} /></div>
          <Check checked={options().bold && options().size > 1} disabled={options().size === 1} onChange={(bold) => change({ bold })}>Bold<small>{options().size === 1 ? "Letters this small have no room for it" : "Thicker strokes"}</small></Check>
          <Check checked={options().accents} onChange={(accents) => change({ accents })}>Accents and more signs<small>{BASIC.length + ACCENTS.length} characters instead of {BASIC.length}</small></Check>
          <Check checked={options().shade} onChange={(shade) => change({ shade })}>Light at the top, dark at the bottom</Check>
          {pots("Colour", colors, () => options().color, (color) => change({ color }))}
          {pots("Outline", ["", ...colors], outline, setOutline)}
          {pots("Shadow", ["", ...colors], shadow, setShadow)}
        </div>
        <div class="stack">
          <div class="laid-stage"><LaidView laid={laid()} colors={doc().colors} label="A text in this font" /></div>
          <Field label="Try a text"><textarea rows={2} placeholder="Start game" value={text()} onInput={(e) => setText(e.currentTarget.value)} /></Field>
          <Field label="Name"><input placeholder={usual()} value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
          <Field label="Folder"><input list="font-folders" placeholder="None" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} /></Field>
          <datalist id="font-folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
        </div>
      </div>
    </Dialog>
  );
};

export const CharDialog = (props: { editor: EditorState; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const frame = untrack(e.frame), doc = untrack(() => e.doc()!);
  const [char, setText] = createSignal(doc.frames[frame].char ?? "");
  const next = createMemo(() => setChar(doc, frame, char()));
  const other = () => { const c = next().frames[frame].char; return c ? doc.frames.findIndex((f, i) => i !== frame && f.char === c) : -1; };
  const done = () => { e.commit(next()); props.onClose(); };
  return (
    <Dialog title="Which character" onClose={props.onClose} footer={<button type="button" class="primary" disabled={other() >= 0} onClick={done}>Save</button>}>
      <form class="stack" onSubmit={(ev) => { ev.preventDefault(); if (other() < 0) done(); }}>
        <div class="laid-stage"><SpriteView doc={doc} frame={frame} box={120} label={`Frame ${frame}`} /></div>
        <Field label={`Frame ${frame} shows`} hint="One character, such as Ł. Left empty, the game doesn't get this frame as a letter."><input autofocus maxlength={8} value={char()} onInput={(ev) => setText(ev.currentTarget.value)} /></Field>
        <Show when={other() >= 0}><p class="callout">Frame {other()} shows that one already.</p></Show>
      </form>
    </Dialog>
  );
};
