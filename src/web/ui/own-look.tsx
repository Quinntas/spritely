/** Letting a sprite look different from the rest of its game. */
import { createSignal, For, Show, untrack } from "solid-js";
import { NEW_LOOK, type OwnLook } from "../../shared/look.ts";
import { formatPalette, parsePalette, type Ramp } from "../../shared/palette.ts";
import { patch, post } from "../api.ts";
import { attempt, state } from "../state.ts";
import { Dialog, Field, plural, Segments } from "./parts.tsx";
import { ReferencePicker } from "./references.tsx";

type Colours = "free" | "project" | "own";

export const createLook = (start?: OwnLook) => {
  const [own, setOwn] = createSignal(!!start);
  const from = start ?? NEW_LOOK;
  const [style, setStyle] = createSignal(from.style ?? "");
  const [colours, setColours] = createSignal<Colours>(!from.palette ? "project" : from.palette.length ? "own" : "free");
  const [text, setText] = createSignal(formatPalette(from.palette ?? []));
  const ramps = (): Ramp[] => parsePalette(text());
  return {
    own, setOwn, style, setStyle, colours, setColours, text, setText, ramps,
    /** Whether it says everything it needs to. */
    ready: () => !own() || colours() !== "own" || ramps().length > 0,
    look: (references: readonly string[] | undefined): OwnLook | undefined => (own() ? {
      ...(style().trim() ? { style: style().trim() } : {}), ...(colours() === "project" ? {} : { palette: colours() === "own" ? ramps() : [] }), ...(references ? { references: [...references] } : {}),
    } : undefined),
  };
};

export const LookFields = (props: { form: ReturnType<typeof createLook>; /** What it looks like otherwise. */ usual?: string }) => {
  const f = untrack(() => props.form);
  /* a Lospec link becomes its colours, so that one sees what it brings */
  const read = () => { const text = f.text().trim(); if (text && !f.ramps().length) void attempt(async () => f.setText(formatPalette(await post<Ramp[]>("/palette", { text })))); };
  return (
    <>
      <div class="field">
        <span class="field-label">Look</span>
        <Segments label="Look" value={f.own() ? "own" : "project"} onChange={(v) => f.setOwn(v === "own")} options={[{ value: "project", label: props.usual ?? "As the project" }, { value: "own", label: "Its own" }]} />
      </div>
      <Show when={f.own()}>
        <Field label="What is different" hint="Counts before the project's style. Sizes, light and outline stay those of the game.">
          <textarea rows={3} placeholder="Alien: smooth chitin and glowing veins, nothing made by hand" value={f.style()} onInput={(e) => f.setStyle(e.currentTarget.value)} />
        </Field>
        <Field label="Colours">
          <select value={f.colours()} onChange={(e) => f.setColours(e.currentTarget.value as Colours)}>
            <For each={[["free", "The model chooses what fits"], ["project", "The project's palette"], ["own", "A palette of its own"]] as [Colours, string][]}>{([id, label]) => <option value={id} selected={id === f.colours()}>{label}</option>}</For>
          </select>
        </Field>
        <Show when={f.colours() === "own"}>
          <Field label="Its palette" hint="A Lospec link or name, hex codes, or “name: #… #…” lines">
            <textarea rows={3} placeholder="acid: #12331a #2f7a2c #8be04e" value={f.text()} onInput={(e) => f.setText(e.currentTarget.value)} onChange={read} />
          </Field>
          <Show when={f.ramps().length}><div class="pots" aria-hidden="true"><For each={f.ramps().flatMap((r) => r.colors)}>{(c) => <i class="pot" style={{ background: c }} />}</For></div></Show>
        </Show>
      </Show>
    </>
  );
};

/** For sprites that exist. */
export const LookDialog = (props: { ids: string[]; onClose: () => void }) => {
  const start = untrack(() => state.sprites[props.ids[0]]?.look);
  const form = createLook(start && untrack(() => JSON.parse(JSON.stringify(start)) as OwnLook));
  const usual = () => state.references.filter((r) => r.always).map((r) => r.id);
  const [references, setReferences] = createSignal<string[]>(untrack(() => (start ? (start.references ? [...start.references] : usual()) : [])));
  const save = () => void attempt(async () => {
    await patch("/sprites", { ids: props.ids, patch: { look: form.look(references()) ?? null } });
    props.onClose();
  });
  return (
    <Dialog title={props.ids.length > 1 ? `Look of ${plural(props.ids.length, "sprite")}` : "Look of this sprite"} onClose={props.onClose} footer={<button type="button" class="primary" disabled={!form.ready()} onClick={save}>Save</button>}>
      <div class="stack">
        <LookFields form={form} />
        <Show when={form.own()}><ReferencePicker chosen={references()} always={[]} hint="Only the chosen ones are shown to the model" onChange={setReferences} /></Show>
        <p class="muted">The drawing stays as it is. This is for what is drawn from now on, and for the checks.</p>
      </div>
    </Dialog>
  );
};
