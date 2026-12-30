/** Asking for many drawings at once: one line per thing, times models, times variants. */
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { Budgeted } from "../../shared/budget.ts";
import type { SpriteKind } from "../../shared/checks.ts";
import { MAX_SIDE } from "../../shared/doc.ts";
import { usualBorder } from "../../shared/staging.ts";
import { LAYERS, layerLines, parseLayers, PLANS, planFrames, usualPlan, usualSize as sizeFor } from "../../shared/templates.ts";
import { post } from "../api.ts";
import { attempt, choices, folders, project, setChoices, sprites, state, toast } from "../state.ts";
import { createLook, LookFields } from "./own-look.tsx";
import { Check, Dialog, Field, ModelPicker, NumberInput, PaintingCost, plural } from "./parts.tsx";
import { ReferencePicker } from "./references.tsx";

export const KIND_LABELS: Record<SpriteKind, string> = { character: "Person", creature: "Creature", item: "Item", prop: "Object", tile: "Tile", effect: "Effect", outfit: "Outfit", background: "Background", boss: "Boss in parts", interface: "Interface" };

const usualSize = (kind: SpriteKind) => sizeFor(kind, project());

export const parseLines = (text: string): { name: string; brief: string }[] =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const match = /^([^:]{1,60}):\s*(.+)$/.exec(line);
    if (match) return { name: match[1].trim(), brief: match[2].trim() };
    const short = line.split(/[,.(]/)[0].trim();
    return { name: short.length > 40 ? `${short.slice(0, 38).trimEnd()}…` : short, brief: line };
  });

/** Examples of what to write for a kind. */
const EXAMPLES: Partial<Record<SpriteKind, string>> = {
  outfit: "iron armour: plates on chest and shoulders, open helmet\nwizard robe\nstraw hat",
  background: "forest: tall pines in morning mist\ndesert at dusk",
  boss: "stone golem: moss in the cracks, one glowing eye",
  interface: "wooden panel: iron nails in the corners\nstone panel",
  tile: "earth: small stones and roots\ngrey stone",
};

export const DrawDialog = (props: { kind?: SpriteKind; wearer?: string; onClose: () => void }) => {
  const [text, setText] = createSignal("");
  const [kind, setKind] = createSignal<SpriteKind>(untrack(() => props.kind ?? "item"));
  const [size, setSize] = createSignal<[number, number]>(untrack(() => usualSize(kind())));
  const [plan, setPlan] = createSignal(untrack(() => usualPlan(kind())));
  /* outfits, layers and borders */
  const wearers = createMemo(() => sprites().filter((s) => s.kind === "character" || s.kind === "creature" || s.kind === "boss"));
  const [wearer, setWearer] = createSignal(untrack(() => props.wearer ?? wearers()[0]?.id ?? ""));
  const [each, setEach] = createSignal(true);
  const [layers, setLayers] = createSignal(untrack(() => layerLines(LAYERS[kind()] ?? [])));
  const [border, setBorder] = createSignal(untrack(() => usualBorder(...size()).left));
  const [folder, setFolder] = createSignal("");
  const [variants, setVariants] = createSignal(1);
  const [passes, setPasses] = createSignal(1);
  const [wish, setWish] = createSignal("");
  const [references, setReferences] = createSignal<string[]>([]);
  const look = createLook();
  const [busy, setBusy] = createSignal(false);

  const things = createMemo(() => parseLines(text()));
  const chosenPlan = () => PLANS.find((p) => p.id === plan())!;
  const steps = (): Budgeted[] => {
    const one: Budgeted = { mode: "draw", editable: [0], context: [] }, frames = (n: number) => Array.from({ length: n }, (_, i) => i);
    if (layered()) return [{ ...one, parts: frames(parseLayers(layers(), kind()).length + (kind() === "boss" ? 1 : 0)) }];
    if (kind() !== "outfit") return [{ ...one, editable: frames(planFrames(chosenPlan())) }];
    const more = (wearers().find((s) => s.id === wearer())?.frames ?? 1) - 1;
    return [one, ...(each() && more > 0 ? [{ ...one, editable: frames(more), context: [0] }] : [])];
  };
  const drawings = () => things().length * choices().length * variants();

  const changeKind = (k: SpriteKind) => {
    setKind(k);
    setSize(usualSize(k));
    setPlan(usualPlan(k));
    setLayers(layerLines(LAYERS[k] ?? []));
    setBorder(usualBorder(...usualSize(k)).left);
  };
  const layered = () => !!LAYERS[kind()];
  const planned = () => !layered() && kind() !== "outfit";
  const plans = () => PLANS.filter((p) => (p.kind === "interface") === (kind() === "interface"));
  const able = () => !!things().length && look.ready() && (kind() !== "outfit" || !!wearer()) && (!layered() || parseLayers(layers(), kind()).length > 0);

  const submit = (draw: boolean) => {
    setBusy(true);
    void attempt(async () => {
      const [w, h] = size();
      await post("/sprites/batch", {
        projectId: state.projectId,
        items: things().map((t) => ({ ...t, folder: folder(), kind: kind(), w, h, ...(kind() === "outfit" ? { wearer: wearer() } : {}), ...(layered() ? { layers: parseLayers(layers(), kind()) } : {}), ...(kind() === "interface" ? { border: border() } : {}), ...(look.own() ? { look: look.look(references()) } : {}) })),
        ...(draw ? { draw: { choices: choices(), variants: variants(), params: { instructions: wish(), clips: planned() ? chosenPlan().clips : [], ...(kind() === "outfit" && !each() ? { fit: "program" } : {}), passes: passes(), referenceIds: look.own() ? [] : references() } } } : {}),
      });
      if (draw) { toast(`${plural(drawings(), "drawing")} started`); }
      props.onClose();
    }).then(() => setBusy(false));
  };

  return (
    <Dialog
      title="Draw sprites" wide onClose={props.onClose}
      footer={<>
        <button type="button" disabled={!able() || busy()} onClick={() => submit(false)}>Create empty</button>
        <button type="button" class="primary" disabled={!able() || !choices().length || busy()} onClick={() => submit(true)}>
          {drawings() ? `Start ${plural(drawings(), "drawing")}` : "Start drawing"}
        </button>
      </>}
    >
      <div class="columns">
        <div class="stack">
          <Field label="What to draw" hint="One per line. Write “name: description” to describe it.">
            <textarea rows={7} autofocus placeholder={EXAMPLES[kind()] ?? "iron pickaxe: worn oak handle, two points\ncopper lantern\nmushroom stew in a clay bowl"} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
          </Field>
          <Field label="For all of them" hint="Optional">
            <textarea rows={2} placeholder="A matching set, seen from the side" value={wish()} onInput={(e) => setWish(e.currentTarget.value)} />
          </Field>
          <Show when={layered()}>
            <Field label={kind() === "boss" ? "Parts, back to front" : "Layers, far to near"} hint={kind() === "boss" ? "One per line: “claw on arm: three talons”. A part turns together with the one it hangs on." : "One per line: “far hills 0.2: pale mountains”. The number is its speed; 0 stands still."}>
              <textarea rows={5} value={layers()} onInput={(e) => setLayers(e.currentTarget.value)} />
            </Field>
          </Show>
          <ReferencePicker chosen={references()} always={look.own() ? [] : undefined} hint={look.own() ? "Only the chosen ones are shown to the model" : undefined} onChange={setReferences} />
        </div>
        <div class="stack">
          <div class="pair">
            <Field label="Kind">
              <select value={kind()} onChange={(e) => changeKind(e.currentTarget.value as SpriteKind)}>
                <For each={Object.entries(KIND_LABELS)}>{([id, label]) => <option value={id} selected={id === kind()}>{label}</option>}</For>
              </select>
            </Field>
            <Show when={kind() !== "outfit"} fallback={
              <Field label="Worn by">
                <select value={wearer()} onChange={(e) => setWearer(e.currentTarget.value)}>
                  <Show when={!wearers().length}><option value="">Draw a person first</option></Show>
                  <For each={wearers()}>{(s) => <option value={s.id} selected={s.id === wearer()}>{s.name}, {plural(s.frames, "frame")}</option>}</For>
                </select>
              </Field>
            }><Field label="Canvas">
              <span class="row">
                <NumberInput label="Width" min={4} max={MAX_SIDE} value={size()[0]} onChange={(w) => setSize([w, size()[1]])} />
                <span aria-hidden="true">×</span>
                <NumberInput label="Height" min={4} max={MAX_SIDE} value={size()[1]} onChange={(h) => setSize([size()[0], h])} />
              </span>
            </Field></Show>
          </div>
          <Show when={kind() === "outfit"}><Check checked={each()} onChange={setEach}>A model corrects every frame<small>Without it a program carries the outfit from the first frame to the others</small></Check></Show>
          <Show when={kind() === "interface"}><Field label="Border" hint="Stays when it is stretched; what lies between repeats. 0 for things that keep their size."><NumberInput min={0} max={128} value={border()} suffix="px" onChange={setBorder} /></Field></Show>
          <Show when={planned()}><Field label="Frames" hint={chosenPlan().clips.length ? chosenPlan().clips.map((c) => `${c.name} ${c.frames.length}`).join(", ") : undefined}>
            <select value={plan()} onChange={(e) => setPlan(e.currentTarget.value)}>
              <For each={plans()}>{(p) => <option value={p.id} selected={p.id === plan()}>{p.label}{planFrames(p) > 1 ? `, ${planFrames(p)} frames` : ""}</option>}</For>
            </select>
          </Field></Show>
          <Field label="Folder">
            <input list="folders" placeholder="None" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} />
          </Field>
          <datalist id="folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
          <LookFields form={look} usual={kind() === "outfit" ? "As its wearer" : undefined} />
          <div class="field"><span class="field-label">Model</span><ModelPicker choices={choices()} onChange={setChoices} /><PaintingCost choices={choices()} steps={steps()} passes={passes()} times={things().length * variants()} /></div>
          <div class="pair">
            <Field label="Variants of each"><NumberInput min={1} max={8} value={variants()} onChange={setVariants} /></Field>
            <Field label="Second looks" hint="It checks the result and corrects it"><NumberInput min={0} max={4} value={passes()} onChange={setPasses} /></Field>
          </div>
        </div>
      </div>
    </Dialog>
  );
};
