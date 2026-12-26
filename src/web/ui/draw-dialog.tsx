/** Asking for many drawings at once: one line per thing, times models, times variants. */
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { SpriteKind } from "../../shared/checks.ts";
import { PLANS, planFrames } from "../../shared/templates.ts";
import type { ModelChoice } from "../../shared/types.ts";
import { post } from "../api.ts";
import { attempt, folders, keepChoices, lastChoices, project, state, toast } from "../state.ts";
import { Dialog, Field, ModelPicker, NumberInput, plural } from "./parts.tsx";
import { ReferencePicker } from "./references.tsx";

export const KIND_LABELS: Record<SpriteKind, string> = { character: "Person", creature: "Creature", item: "Item", prop: "Object", tile: "Tile", effect: "Effect" };

/** Canvas that fits a kind in this project's scale. */
const usualSize = (kind: SpriteKind): [number, number] => {
  const p = project();
  const figure = p?.figure || 26;
  const tile = p?.tile || 16;
  const round = (n: number) => Math.ceil(n / 8) * 8;
  switch (kind) {
    case "character": return [round(figure * 1.4), round(figure * 1.4)];
    case "creature": return [round(figure * 1.4), round(figure * 1.2)];
    case "tile": return [tile, tile];
    case "prop": return [round(figure * 1.4), round(figure * 1.4)];
    case "effect": return [32, 32];
    default: return [Math.max(16, tile), Math.max(16, tile)];
  }
};

export const parseLines = (text: string): { name: string; brief: string }[] =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const match = /^([^:]{1,60}):\s*(.+)$/.exec(line);
    if (match) return { name: match[1].trim(), brief: match[2].trim() };
    const short = line.split(/[,.(]/)[0].trim();
    return { name: short.length > 40 ? `${short.slice(0, 38).trimEnd()}…` : short, brief: line };
  });

export const DrawDialog = (props: { onClose: () => void }) => {
  const [text, setText] = createSignal("");
  const [kind, setKind] = createSignal<SpriteKind>("item");
  const [size, setSize] = createSignal<[number, number]>(untrack(() => usualSize("item")));
  const [plan, setPlan] = createSignal("single");
  const [folder, setFolder] = createSignal("");
  const [choices, setChoices] = createSignal<ModelChoice[]>(lastChoices());
  const [variants, setVariants] = createSignal(1);
  const [passes, setPasses] = createSignal(1);
  const [wish, setWish] = createSignal("");
  const [references, setReferences] = createSignal<string[]>([]);
  const [busy, setBusy] = createSignal(false);

  const things = createMemo(() => parseLines(text()));
  const chosenPlan = () => PLANS.find((p) => p.id === plan())!;
  const drawings = () => things().length * choices().length * variants();

  const changeKind = (k: SpriteKind) => {
    setKind(k);
    setSize(usualSize(k));
    setPlan(k === "character" ? "idle-walk" : k === "creature" ? "creature" : k === "effect" ? "loop4" : k === "tile" ? "tile" : "single");
  };

  const submit = (draw: boolean) => {
    setBusy(true);
    void attempt(async () => {
      const [w, h] = size();
      await post("/sprites/batch", {
        projectId: state.projectId,
        items: things().map((t) => ({ ...t, folder: folder(), kind: kind(), w, h })),
        ...(draw ? { draw: { choices: choices(), variants: variants(), params: { instructions: wish(), clips: chosenPlan().clips, passes: passes(), referenceIds: references() } } } : {}),
      });
      if (draw) { keepChoices(choices()); toast(`${plural(drawings(), "drawing")} started`); }
      props.onClose();
    }).then(() => setBusy(false));
  };

  return (
    <Dialog
      title="Draw sprites" wide onClose={props.onClose}
      footer={<>
        <button type="button" disabled={!things().length || busy()} onClick={() => submit(false)}>Create empty</button>
        <button type="button" class="primary" disabled={!things().length || !choices().length || busy()} onClick={() => submit(true)}>
          {things().length ? `Start ${plural(drawings(), "drawing")}` : "Start drawing"}
        </button>
      </>}
    >
      <div class="columns">
        <div class="stack">
          <Field label="What to draw" hint="One per line. Write “name: description” to describe it.">
            <textarea rows={7} autofocus placeholder={"iron pickaxe: worn oak handle, two points\ncopper lantern\nmushroom stew in a clay bowl"} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
          </Field>
          <Field label="For all of them" hint="Optional">
            <textarea rows={2} placeholder="A matching set, seen from the side" value={wish()} onInput={(e) => setWish(e.currentTarget.value)} />
          </Field>
          <ReferencePicker chosen={references()} onChange={setReferences} />
        </div>
        <div class="stack">
          <div class="pair">
            <Field label="Kind">
              <select value={kind()} onChange={(e) => changeKind(e.currentTarget.value as SpriteKind)}>
                <For each={Object.entries(KIND_LABELS)}>{([id, label]) => <option value={id} selected={id === kind()}>{label}</option>}</For>
              </select>
            </Field>
            <Field label="Canvas">
              <span class="row">
                <NumberInput label="Width" min={4} max={256} value={size()[0]} onChange={(w) => setSize([w, size()[1]])} />
                <span aria-hidden="true">×</span>
                <NumberInput label="Height" min={4} max={256} value={size()[1]} onChange={(h) => setSize([size()[0], h])} />
              </span>
            </Field>
          </div>
          <Field label="Frames" hint={chosenPlan().clips.length ? chosenPlan().clips.map((c) => `${c.name} ${c.frames.length}`).join(", ") : undefined}>
            <select value={plan()} onChange={(e) => setPlan(e.currentTarget.value)}>
              <For each={PLANS}>{(p) => <option value={p.id} selected={p.id === plan()}>{p.label}{planFrames(p) > 1 ? `, ${planFrames(p)} frames` : ""}</option>}</For>
            </select>
          </Field>
          <Field label="Folder">
            <input list="folders" placeholder="None" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} />
          </Field>
          <datalist id="folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
          <div class="field"><span class="field-label">Model</span><ModelPicker choices={choices()} onChange={setChoices} /></div>
          <div class="pair">
            <Field label="Variants of each"><NumberInput min={1} max={8} value={variants()} onChange={setVariants} /></Field>
            <Field label="Second looks" hint="The model checks its drawing and fixes it"><NumberInput min={0} max={4} value={passes()} onChange={setPasses} /></Field>
          </div>
        </div>
      </div>
    </Dialog>
  );
};
