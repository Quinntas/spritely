/** Windows that build things out of finished drawings: ground out of tiles, movement out of parts. */
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { colorWords, type SpriteDoc, toWire } from "../../shared/doc.ts";
import { addPoses, type MotionId, motionPoses, MOTIONS, partsOf } from "../../shared/parts.ts";
import { layTerrain, type Laid, makeTerrain, MASKS, sampleOf, TERRAIN } from "../../shared/terrain.ts";
import type { SpriteMeta } from "../../shared/types.ts";
import { post } from "../api.ts";
import { go } from "../route.ts";
import { attempt, docOf, folders, needDoc, lookFor, sprites, state } from "../state.ts";
import { SpriteView } from "../view.tsx";
import type { EditorState } from "./editor-state.ts";
import { Check, Dialog, Field, NumberInput, plural, Segments } from "./parts.tsx";

/** Colour numbers as a picture. */
export const imageOf = (laid: Laid, colors: readonly string[]): ImageData => {
  const image = new ImageData(laid.w, laid.h);
  const out = new Uint32Array(image.data.buffer), words = colorWords(colors);
  for (let i = 0; i < out.length; i++) out[i] = words[laid.px[i]];
  return image;
};
export const LaidView = (props: { laid: Laid; colors: readonly string[]; label: string }) => {
  let canvas!: HTMLCanvasElement;
  const [ready, setReady] = createSignal(false);
  onSettled(() => { setReady(true); });
  createEffect(() => [ready(), props.laid, props.colors] as const, ([on, laid, colors]) => {
    if (!on) return;
    canvas.width = laid.w; canvas.height = laid.h;
    canvas.getContext("2d")!.putImageData(imageOf(laid, colors), 0, 0);
  });
  return <canvas ref={(el) => { canvas = el; }} class="pixels laid" role="img" aria-label={props.label} />;
};

export const TerrainDialog = (props: { fill?: string; onClose: () => void }) => {
  /* blocks that were made already are no material */
  const tiles = createMemo(() => sprites().filter((s) => s.kind === "tile" && s.frames < MASKS.sides.length));
  const [fill, setFill] = createSignal(untrack(() => (tiles().some((t) => t.id === props.fill) ? props.fill! : (tiles()[0]?.id ?? ""))));
  const [edge, setEdge] = createSignal("");
  const [under, setUnder] = createSignal("");
  const [options, setOptions] = createSignal({ ...TERRAIN });
  const [name, setName] = createSignal("");
  const [folder, setFolder] = createSignal(untrack(() => state.sprites[fill()]?.folder ?? ""));
  const [busy, setBusy] = createSignal(false);
  const change = (what: Partial<typeof TERRAIN>) => setOptions((o) => ({ ...o, ...what }));
  const fitting = createMemo(() => { const f = state.sprites[fill()]; return f ? tiles().filter((t) => t.id !== f.id && t.w === f.w && t.h === f.h) : []; });
  createEffect(() => [fill(), edge(), under()].filter(Boolean).map((id) => [id, state.sprites[id]?.rev] as const), (list) => { for (const [id, rev] of list) if (rev) needDoc(id, rev); });
  /* one that no longer fits the size is no choice */
  const chosen = (id: string) => (fitting().some((t) => t.id === id) ? id : "");
  const made = createMemo((): { doc: SpriteDoc; laid: Laid } | { error: string } | undefined => {
    const [f, e, u] = [docOf(fill()), chosen(edge()) ? docOf(edge()) : undefined, chosen(under()) ? docOf(under()) : undefined];
    if (!f || (chosen(edge()) && !e) || (chosen(under()) && !u)) return undefined;
    try {
      const doc = makeTerrain({ ...options(), fill: f, edge: e, under: u, ramps: lookFor(fill())?.palette });
      return { doc, laid: layTerrain(doc, sampleOf(doc), u) };
    } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  });
  const ready = () => { const m = made(); return m && "doc" in m ? m : undefined; };
  const failed = () => { const m = made(); return m && "error" in m ? m.error : ""; };
  const usual = () => { const [f, e, u] = [fill(), chosen(edge()), chosen(under())].map((id) => state.sprites[id]?.name ?? ""); return `${f}${e ? ` with ${e}` : ""}${u ? ` on ${u}` : ""} blocks`; };
  const make = () => {
    const doc = ready()?.doc;
    if (!doc) return;
    setBusy(true);
    void attempt(async () => {
      const sprite = await post<SpriteMeta>("/sprites", { projectId: state.projectId, name: name().trim() || usual(), folder: folder(), kind: "tile", look: state.sprites[fill()]?.look, doc: toWire(doc) });
      props.onClose();
      go(`#/s/${sprite.id}`);
    }).then(() => setBusy(false));
  };
  const pick = (label: string, hint: string | undefined, value: () => string, set: (id: string) => void, list: () => SpriteMeta[], none?: string) => (
    <Field label={label} hint={hint}>
      <select value={value()} onChange={(e) => set(e.currentTarget.value)}>
        <Show when={none}><option value="">{none}</option></Show>
        <For each={list()}>{(t) => <option value={t.id} selected={t.id === value()}>{t.folder ? `${t.folder}/` : ""}{t.name}, {t.w}×{t.h}</option>}</For>
      </select>
    </Field>
  );
  return (
    <Dialog title="Blocks with edges and corners" wide onClose={props.onClose}
      footer={<button type="button" class="primary" disabled={!ready() || busy()} onClick={make}>Make {plural(ready()?.doc.frames.length ?? 0, "block")}</button>}>
      <Show when={tiles().length} fallback={<p>Draw a repeating tile first, such as earth or stone. Every edge and corner is cut from it here, without a model.</p>}>
        <div class="columns">
          <div class="stack">
            {pick("Material", "A tile that repeats. Its further frames vary large areas.", fill, setFill, tiles)}
            {pick("On its edges", "Another tile of the same size, such as grass", () => chosen(edge()), setEdge, fitting, "Light and shade")}
            <Show when={chosen(edge())}><Segments label="Where it grows" value={options().grows} onChange={(grows) => change({ grows })} options={[{ value: "around", label: "All around" }, { value: "top", label: "Only on top" }]} /></Show>
            {pick("Beside it", "For ground that passes into another", () => chosen(under()), setUnder, fitting, "Nothing")}
            <div class="pair">
              <Field label="Depth of the edge"><NumberInput min={0} max={24} value={options().depth} suffix="px" onChange={(depth) => change({ depth })} /></Field>
              <Field label="Unevenness" hint="0 is straight"><NumberInput min={0} max={8} value={options().rough} suffix="px" onChange={(rough) => change({ rough })} /></Field>
            </div>
            <Check checked={options().outline} onChange={(outline) => change({ outline })}>Dark line around it</Check>
            <Check checked={options().corners} onChange={(corners) => change({ corners })}>Inner corners<small>{MASKS.corners.length} blocks instead of {MASKS.sides.length}</small></Check>
            <Check checked={options().slopes} onChange={(slopes) => change({ slopes })}>Slopes and half blocks<small>On the ground and under ceilings, with the blocks beside them</small></Check>
          </div>
          <div class="stack">
            <div class="laid-stage"><Show when={ready()} fallback={<p class="muted">{failed() || "Reading…"}</p>}>{(m) => <LaidView laid={m().laid} colors={m().doc.colors} label="A piece of ground out of these blocks" />}</Show></div>
            <Field label="Name"><input placeholder={usual()} value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
            <Field label="Folder"><input list="block-folders" placeholder="None" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} /></Field>
            <datalist id="block-folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
          </div>
        </div>
      </Show>
    </Dialog>
  );
};

export const MotionDialog = (props: { editor: EditorState; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const start = untrack(() => e.doc()!);
  const parts = partsOf(start);
  const [motion, setMotion] = createSignal<MotionId>("breathe");
  const [part, setPart] = createSignal((parts.find((p) => p.on) ?? parts[0]).name);
  const [strength, setStrength] = createSignal(3);
  const [name, setName] = createSignal("");
  const kind = () => MOTIONS.find((m) => m.id === motion())!;
  const made = createMemo(() => addPoses(start, { name: name().trim() || motion(), loop: kind().loop, ms: kind().ms, poses: motionPoses(start, motion(), strength() / 3, part()) }));
  const clip = () => made().clips.find((c) => c.name === (name().trim().replace(/\s+/g, "-") || motion()))!;
  return (
    <Dialog title="Move the parts" onClose={props.onClose} footer={<button type="button" class="primary" onClick={() => { const c = clip(); e.commit(made()); e.setFrame(c.from); props.onClose(); }}>Add {plural(clip().to - clip().from + 1, "frame")}</button>}>
      <div class="stack">
        <div class="laid-stage"><SpriteView doc={made()} clip={clip()} box={260} label="Preview" /></div>
        <Field label="Movement"><select value={motion()} onChange={(ev) => setMotion(ev.currentTarget.value as MotionId)}><For each={MOTIONS}>{(m) => <option value={m.id} selected={m.id === motion()}>{m.label}</option>}</For></select></Field>
        <Show when={kind().needsPart}><Field label="With"><select value={part()} onChange={(ev) => setPart(ev.currentTarget.value)}><For each={parts}>{(p) => <option value={p.name} selected={p.name === part()}>{p.name}</option>}</For></select></Field></Show>
        <Field label="How strong"><input type="range" min="1" max="6" value={strength()} onInput={(ev) => setStrength(Number(ev.currentTarget.value))} /></Field>
        <Field label="Name" hint="A clip of the same name is replaced"><input placeholder={motion()} value={name()} onInput={(ev) => setName(ev.currentTarget.value)} /></Field>
        <p class="muted">Each part turns around its joint and takes along what hangs on it. Joints are set in the window of each layer.</p>
      </div>
    </Dialog>
  );
};
