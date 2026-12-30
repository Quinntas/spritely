/** The same request for several sprites: draw again, change, or add an animation. */
import { createSignal, For, Show, untrack } from "solid-js";
import type { Budgeted } from "../../shared/budget.ts";
import { CLIP_IDEAS } from "../../shared/templates.ts";
import { post } from "../api.ts";
import { attempt, choices, setChoices, state, toast } from "../state.ts";
import { Dialog, Field, ModelPicker, NumberInput, PaintingCost, plural, Segments } from "./parts.tsx";
import { ReferencePicker } from "./references.tsx";

export type AskKind = "edit" | "draw" | "animate";

export const AskDialog = (props: { ids: string[]; kind?: AskKind; onClose: () => void }) => {
  const [kind, setKind] = createSignal<AskKind>(untrack(() => props.kind ?? "edit"));
  const [wish, setWish] = createSignal("");
  const [clip, setClip] = createSignal(CLIP_IDEAS[0].name);
  const [variants, setVariants] = createSignal(1);
  const [passes, setPasses] = createSignal(1);
  const [references, setReferences] = createSignal<string[]>([]);
  const total = () => props.ids.length * choices().length * variants();
  const steps = () => props.ids.map((id): Budgeted => {
    const frames = kind() === "animate" ? CLIP_IDEAS.find((c) => c.name === clip())!.frames.length : (state.sprites[id]?.frames ?? 1);
    return { mode: kind() === "edit" ? "edit" : "draw", editable: Array.from({ length: frames }, (_, i) => i), context: kind() === "animate" ? [0] : [] };
  });
  const submit = () => void attempt(async () => {
    await post("/jobs", {
      ids: props.ids, kind: kind(), choices: choices(), variants: variants(),
      params: { instructions: wish(), passes: passes(), referenceIds: references(), ...(kind() === "animate" ? { clips: [CLIP_IDEAS.find((c) => c.name === clip())] } : {}) },
    });
    toast(`${plural(total(), "drawing")} started. They arrive as takes to choose from.`);
    props.onClose();
  });
  return (
    <Dialog title={`Ask for ${plural(props.ids.length, "sprite")}`} onClose={props.onClose}
      footer={<button type="button" class="primary" disabled={!choices().length || (kind() === "edit" && !wish().trim())} onClick={submit}>Start {plural(total(), "drawing")}</button>}>
      <div class="stack">
        <Segments label="What to do" value={kind()} onChange={setKind} options={[{ value: "edit", label: "Change" }, { value: "draw", label: "Draw again" }, { value: "animate", label: "Add animation" }]} />
        <Show when={kind() === "animate"}>
          <Field label="Animation">
            <select value={clip()} onChange={(e) => setClip(e.currentTarget.value)}>
              <For each={CLIP_IDEAS}>{(c) => <option value={c.name} selected={c.name === clip()}>{c.name}, {plural(c.frames.length, "frame")}</option>}</For>
            </select>
          </Field>
        </Show>
        <Field label={kind() === "edit" ? "What to change" : "Anything to add"}>
          <textarea rows={3} placeholder={kind() === "edit" ? "Darker outline, less grey in the metal" : "Optional"} value={wish()} onInput={(e) => setWish(e.currentTarget.value)} />
        </Field>
        <ReferencePicker chosen={references()} onChange={setReferences} />
        <div class="field"><span class="field-label">Model</span><ModelPicker choices={choices()} onChange={setChoices} /><PaintingCost choices={choices()} steps={steps()} passes={passes()} times={variants()} /></div>
        <div class="pair">
          <Field label="Variants of each"><NumberInput min={1} max={8} value={variants()} onChange={setVariants} /></Field>
          <Field label="Second looks"><NumberInput min={0} max={4} value={passes()} onChange={setPasses} /></Field>
        </div>
      </div>
    </Dialog>
  );
};
