/** The four panels beside the drawing: ask a model, choose a take, fix problems, colours. */
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { applyFix, type Finding } from "../../shared/checks.ts";
import { cloneDoc, type Clip, fromWire, type SpriteDoc } from "../../shared/doc.ts";
import { nameOfColor, normalizeHex, paletteColors } from "../../shared/palette.ts";
import { CLIP_IDEAS } from "../../shared/templates.ts";
import type { Job, JobParams, ModelChoice, SpriteFull, Take } from "../../shared/types.ts";
import { get, patch, post } from "../api.ts";
import { activeJobs, attempt, followLive, jobs, keepChoices, lastChoices, liveOf, project, state, toast } from "../state.ts";
import { SpriteView, wholeScale } from "../view.tsx";
import type { EditorState } from "./editor-state.ts";
import { Check, Dialog, Field, Icon, IconButton, ModelPicker, NumberInput, plural, Segments } from "./parts.tsx";
import { ReferencePicker } from "./references.tsx";
import { Layers } from "./timeline.tsx";

/* ---- what every request of this sprite uses ---- */

export const createAsk = (e: EditorState) => {
  const [choices, setChoices] = createSignal<ModelChoice[]>(lastChoices());
  const [variants, setVariants] = createSignal(1);
  const [passes, setPasses] = createSignal(1);
  const [references, setReferences] = createSignal<string[]>([]);
  const [take, setTake] = createSignal<Take | undefined>(undefined);
  const send = (kind: Job["kind"], params: Partial<JobParams>): Promise<unknown> => attempt(async () => {
    if (!choices().length) throw new Error("Connect a model first, under Models");
    keepChoices(choices());
    const made = await e.ask({ kind, choices: choices(), variants: variants(), params: { instructions: "", passes: passes(), referenceIds: references(), ...(take() ? { takeId: take()!.id } : {}), ...params } });
    e.openTab("takes");
    return made;
  });
  return { choices, setChoices, variants, setVariants, passes, setPasses, references, setReferences, take, setTake, send };
};
export type Ask = ReturnType<typeof createAsk>;

export const AskPanel = (props: { editor: EditorState; ask: Ask }) => {
  const e = untrack(() => props.editor);
  const ask = untrack(() => props.ask);
  const [wish, setWish] = createSignal("");
  const [scope, setScope] = createSignal<"frame" | "clip" | "all">("all");
  const [idea, setIdea] = createSignal(CLIP_IDEAS[2].name);
  const [own, setOwn] = createSignal("");
  const [ownName, setOwnName] = createSignal("");
  const frames = () => e.doc()?.frames.length ?? 1;
  const scopes = () => [
    { value: "frame" as const, label: e.range()[0] === e.range()[1] ? `Frame ${e.frame()}` : `Frames ${e.range().join("–")}` },
    ...(e.clip() ? [{ value: "clip" as const, label: e.clip()!.name }] : []),
    { value: "all" as const, label: "All" },
  ];
  const chosen = (): number[] | undefined => {
    if (scope() === "all" || ask.take()) return undefined;
    const [a, b] = scope() === "clip" && e.clip() ? [e.clip()!.from, e.clip()!.to] : e.range();
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  };
  const clip = () => (idea() === "own"
    ? { name: ownName().trim().replace(/\s+/g, "-") || "new", loop: "loop" as const, ms: 110, frames: own().split("\n").map((l) => l.trim()).filter(Boolean) }
    : CLIP_IDEAS.find((c) => c.name === idea())!);
  const change = () => { if (wish().trim()) void ask.send("edit", { instructions: wish(), frames: chosen() }).then((ok) => { if (ok) setWish(""); }); };
  const blank = () => e.blank() && !ask.take();
  return (
    <div class="stack">
      <Field label="What it is">
        <textarea rows={2} placeholder="A worn iron pickaxe with an oak handle" value={e.meta()?.brief ?? ""} onChange={(ev) => void attempt(() => patch("/sprites", { ids: [e.id], patch: { brief: ev.currentTarget.value } }))} />
      </Field>
      <Show when={!blank()} fallback={
        <button type="button" class="primary" disabled={!ask.choices().length} onClick={() => void ask.send("draw", { instructions: wish() })}><Icon name="spark" /> Draw it</button>
      }>
        <Show when={ask.take()}>{(t) => <div class="from-take"><SpriteView doc={fromWire(t().doc)} box={40} /><span>Starts from the take by {t().label}</span><IconButton icon="close" label="Start from the current drawing instead" onClick={() => ask.setTake(undefined)} /></div>}</Show>
        <Field label="Change">
          <textarea rows={3} placeholder="The hat is too tall. More contrast on the coat." value={wish()} onInput={(ev) => setWish(ev.currentTarget.value)} onKeyDown={(ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) change(); }} />
        </Field>
        <Show when={frames() > 1 && !ask.take()}><Segments label="Which frames" value={scope() === "clip" && !e.clip() ? "all" : scope()} onChange={setScope} options={scopes()} /></Show>
        <div class="row">
          <button type="button" class="primary grow" disabled={!wish().trim() || !ask.choices().length} onClick={change}>Change it</button>
          <button type="button" title="From nothing, with the same frames" onClick={() => { ask.setTake(undefined); void ask.send("draw", { instructions: wish() }); }}>Draw again</button>
        </div>
      </Show>
      <details>
        <summary>Model, variants, references</summary>
        <div class="stack">
          <ModelPicker choices={ask.choices()} onChange={ask.setChoices} />
          <div class="pair">
            <Field label="Variants"><NumberInput min={1} max={8} value={ask.variants()} onChange={ask.setVariants} /></Field>
            <Field label="Second looks"><NumberInput min={0} max={4} value={ask.passes()} onChange={ask.setPasses} /></Field>
          </div>
          <ReferencePicker chosen={ask.references()} onChange={ask.setReferences} />
        </div>
      </details>
      <Show when={!state.credentials.length}><p class="callout">No model is connected yet. <a href="#/models">Connect one</a>.</p></Show>
      <Show when={!blank()}>
        <section class="stack">
          <h3>Add an animation</h3>
          <div class="row">
            <select class="grow" aria-label="Animation" value={idea()} onChange={(ev) => setIdea(ev.currentTarget.value)}>
              <For each={CLIP_IDEAS}>{(c) => <option value={c.name} selected={c.name === idea()}>{c.name}, {plural(c.frames.length, "frame")}</option>}</For>
              <option value="own" selected={idea() === "own"}>Describe my own…</option>
            </select>
            <button type="button" disabled={!clip().frames.length || !ask.choices().length} onClick={() => void ask.send("animate", { clips: [clip()], frames: [ask.take() ? 0 : e.frame()], instructions: wish() })}>Add</button>
          </div>
          <Show when={idea() === "own"} fallback={<p class="muted small">Starts from frame {e.frame()}. {clip().frames.join("; ")}.</p>}>
            <Field label="Name"><input value={ownName()} placeholder="wave" onInput={(ev) => setOwnName(ev.currentTarget.value)} /></Field>
            <Field label="Frames" hint="One line says what one frame shows"><textarea rows={4} placeholder={"hand at the hip\nhand halfway up\nhand beside the head\nhand tilted out"} value={own()} onInput={(ev) => setOwn(ev.currentTarget.value)} /></Field>
          </Show>
        </section>
      </Show>
    </div>
  );
};

/* ---- takes ---- */

const LiveCard = (props: { job: Job; onWatch: () => void; watching: boolean }) => {
  createEffect(() => (props.job.status === "running" ? props.job.id : undefined), (id) => (id ? followLive(id) : undefined));
  const live = () => (props.job.status === "running" ? liveOf(props.job.id) : undefined);
  return (
    <li class="take running">
      <Show when={live()} fallback={<span class="thumb" />}>{(l) => <SpriteView doc={l().doc} frame={l().frame} tick={l().tick} box={64} />}</Show>
      <div class="stack tight grow">
        <strong>{props.job.modelLabel}</strong>
        <span class="muted">{props.job.status === "running" ? (live()?.phase ?? "Thinking") : props.job.status === "waiting" ? (props.job.error ?? "Waiting") : "In line"}</span>
        <span class="row">
          <Show when={live()}><button type="button" aria-pressed={props.watching ? "true" : "false"} onClick={() => props.onWatch()}>{props.watching ? "Stop watching" : "Watch"}</button></Show>
          <button type="button" onClick={() => void attempt(() => post("/jobs/cancel", { ids: [props.job.id] }))}>Stop</button>
        </span>
      </div>
    </li>
  );
};

export const createTakes = (e: EditorState) => {
  const [takes, setTakes] = createSignal<Take[]>([]);
  createEffect(() => state.takes[e.id] ?? 0, () => { void get<Take[]>(`/sprites/${e.id}/takes`).then(setTakes).catch(() => {}); });
  const docs = new Map<string, SpriteDoc>();
  const docOf = (t: Take): SpriteDoc => { let d = docs.get(t.id); if (!d) { d = fromWire(t.doc); docs.set(t.id, d); } return d; };
  const use = (t: Take) => attempt(async () => { await e.save(); e.replaced(await post<SpriteFull>(`/takes/${t.id}/use`)); });
  const turnDown = (t: Take, remark: string) => attempt(() => patch(`/takes/${t.id}`, { status: "rejected", remark }));
  const reopen = (t: Take) => attempt(() => patch(`/takes/${t.id}`, { status: "open" }));
  return { takes, docOf, use, turnDown, reopen };
};
export type Takes = ReturnType<typeof createTakes>;

const TurnDown = (props: { take: Take; takes: Takes; ask: Ask; onClose: () => void }) => {
  const [remark, setRemark] = createSignal(untrack(() => props.take.remark));
  const [keep, setKeep] = createSignal(false);
  const go = async (again: boolean) => {
    const text = remark().trim();
    if (keep() && text) await attempt(() => patch(`/projects/${state.projectId}`, { rules: [...(project()?.rules ?? []), text] }));
    if (again) { props.ask.setTake(props.take); await props.ask.send("edit", { instructions: text }); props.ask.setTake(undefined); }
    await props.takes.turnDown(props.take, text);
    props.onClose();
  };
  return (
    <Dialog title="Turn down" onClose={props.onClose} footer={<><button type="button" onClick={() => void go(false)}>Turn down</button><button type="button" class="primary" disabled={!remark().trim() || !props.ask.choices().length} onClick={() => void go(true)}>Have it redone</button></>}>
      <div class="stack">
        <Field label="What is wrong with it" hint="Later requests for this sprite hear about it."><textarea rows={3} autofocus value={remark()} onInput={(ev) => setRemark(ev.currentTarget.value)} placeholder="The eyes sit too low" /></Field>
        <Check checked={keep()} onChange={setKeep}>Remember for the whole project</Check>
      </div>
    </Dialog>
  );
};

export const TakesPanel = (props: { editor: EditorState; takes: Takes; ask: Ask; watching: string; onWatch: (job: string) => void }) => {
  const e = untrack(() => props.editor);
  const [down, setDown] = createSignal<Take | undefined>(undefined);
  const [comparing, setComparing] = createSignal(false);
  const [all, setAll] = createSignal(false);
  const running = createMemo(() => activeJobs().filter((j) => j.spriteId === e.id));
  const failed = createMemo(() => jobs().filter((j) => j.spriteId === e.id && j.status === "failed").slice(0, 3));
  const shown = () => props.takes.takes().filter((t) => all() || t.status !== "rejected");
  const rejected = () => props.takes.takes().length - props.takes.takes().filter((t) => t.status !== "rejected").length;
  const develop = (t: Take) => { props.ask.setTake(t); e.openTab("ask"); };
  return (
    <div class="stack">
      <Show when={shown().length > 1}><button type="button" onClick={() => setComparing(true)}>Compare side by side</button></Show>
      <Show when={running().length + failed().length + shown().length === 0}><p class="muted">What a model draws for this sprite lands here, next to what you have. Nothing is replaced until you choose it.</p></Show>
      <ul class="takes">
        <For each={running()} keyed={(j) => j.id}>{(j) => <LiveCard job={j()} watching={props.watching === j().id} onWatch={() => props.onWatch(props.watching === j().id ? "" : j().id)} />}</For>
        <For each={failed()} keyed={(j) => j.id}>
          {(j) => <li class="take"><div class="stack tight grow"><strong>{j().modelLabel}</strong><span class="job-error">{j().error}</span><span class="row"><button type="button" onClick={() => void attempt(() => post("/jobs/retry", { ids: [j().id] }))}>Try again</button></span></div></li>}
        </For>
        <For each={shown()} keyed={(t) => t.id}>
          {(t) => (
            <li class={["take", { used: t().status === "used", rejected: t().status === "rejected" }]}>
              <SpriteView doc={props.takes.docOf(t())} box={64} label={`Take by ${t().label}`} />
              <div class="stack tight grow">
                <span class="row"><strong>{t().label}</strong><Show when={t().status === "used"}><span class="tag green">In use</span></Show><Show when={t().findings.length}><span class="tag amber" title={t().findings.map((f) => f.text).join("\n")}>{plural(t().findings.length, "problem")}</span></Show></span>
                <span class="muted small">{plural(t().doc.frames.length, "frame")}{t().remark ? `. ${t().remark}` : t().note ? `. ${t().note}` : ""}</span>
                <span class="row wrap">
                  <Show when={t().status !== "used"}><button type="button" onClick={() => void props.takes.use(t())}>Use</button></Show>
                  <button type="button" onClick={() => develop(t())}>Develop</button>
                  <Show when={t().status !== "rejected"} fallback={<button type="button" onClick={() => void props.takes.reopen(t())}>Take back</button>}><button type="button" onClick={() => setDown(t())}>Turn down</button></Show>
                </span>
              </div>
            </li>
          )}
        </For>
      </ul>
      <Show when={rejected()}><button type="button" class="link" onClick={() => setAll(!all())}>{all() ? "Hide" : "Show"} {rejected()} turned down</button></Show>
      <Show when={down()} keyed>{(t) => <TurnDown take={t} takes={props.takes} ask={props.ask} onClose={() => setDown(undefined)} />}</Show>
      <Show when={comparing()}><Compare editor={e} takes={props.takes} onDevelop={(t) => { setComparing(false); develop(t); }} onDown={(t) => setDown(t)} onClose={() => setComparing(false)} /></Show>
    </div>
  );
};

const Compare = (props: { editor: EditorState; takes: Takes; onDevelop: (t: Take) => void; onDown: (t: Take) => void; onClose: () => void }) => {
  const e = untrack(() => props.editor);
  const list = () => props.takes.takes().filter((t) => t.status !== "rejected");
  const names = createMemo(() => [...new Set(list().flatMap((t) => t.doc.clips.map((c) => c.name)))]);
  const [clip, setClip] = createSignal(untrack(() => e.clip()?.name ?? ""));
  const [zoom, setZoom] = createSignal(4);
  const find = (doc: { clips: Clip[] }) => doc.clips.find((c) => c.name === clip());
  return (
    <Dialog title="Compare takes" wide class="compare" onClose={props.onClose}>
      <div class="row wrap">
        <Show when={names().length > 1}><Segments label="Clip" value={clip() || names()[0]} onChange={setClip} options={names().map((n) => ({ value: n, label: n }))} /></Show>
        <Segments label="Size" value={zoom()} onChange={setZoom} options={[1, 2, 4, 6, 8].map((v) => ({ value: v, label: `${v}×` }))} />
      </div>
      <div class="compare-grid">
        <Show when={!list().some((t) => t.status === "used") && !e.blank()}><figure><SpriteView doc={e.doc()} clip={e.doc() ? find(e.doc()!) : undefined} scale={wholeScale(zoom())} /><figcaption><strong>Now</strong></figcaption></figure></Show>
        <For each={list()} keyed={(t) => t.id}>
          {(t) => (
            <figure class={{ used: t().status === "used" }}>
              <SpriteView doc={props.takes.docOf(t())} clip={find(t().doc)} scale={wholeScale(zoom())} />
              <figcaption>
                <strong>{t().label}</strong>
                <span class="row wrap"><Show when={t().status !== "used"} fallback={<span class="tag green">In use</span>}><button type="button" class="primary" onClick={() => void props.takes.use(t())}>Use</button></Show><button type="button" onClick={() => props.onDevelop(t())}>Develop</button><button type="button" onClick={() => props.onDown(t())}>Turn down</button></span>
              </figcaption>
            </figure>
          )}
        </For>
      </div>
    </Dialog>
  );
};

/* ---- checks ---- */

export const ChecksPanel = (props: { editor: EditorState; ask: Ask }) => {
  const e = untrack(() => props.editor);
  const show = (f: Finding) => { if (f.frames?.length) e.setFrame(f.frames[0]); e.setMarks(f.pixels ?? []); };
  const fix = (f: Finding) => { const doc = cloneDoc(e.doc()!); applyFix(doc, f, project()?.palette ?? []); e.commit(doc); };
  const askAll = () => void props.ask.send("fix", {
    instructions: `Fix these measured problems and change nothing else:\n${e.findings().map((f) => `- ${f.text}`).join("\n")}`,
    ...(e.findings().every((f) => f.frames?.length) ? { frames: [...new Set(e.findings().flatMap((f) => f.frames!))].sort((a, b) => a - b) } : {}),
  });
  return (
    <div class="stack">
      <Show when={e.findings().length} fallback={<p class="muted">No problems found. Checked: palette, contrast, pixel size, loose pixels, height, balance, ground line, reach of limbs, repeats, jumps and torn rows.</p>}>
        <ul class="findings">
          <For each={e.findings()}>
            {(f) => (
              <li class={f.severity}>
                <button type="button" class="finding" onClick={() => show(f)}><Icon name="alert" /><span>{f.text}</span></button>
                <Show when={f.fix}><button type="button" onClick={() => fix(f)}>Fix</button></Show>
              </li>
            )}
          </For>
        </ul>
        <button type="button" disabled={!props.ask.choices().length || e.blank()} onClick={askAll}>Have a model fix {e.findings().length > 1 ? "these" : "this"}</button>
      </Show>
    </div>
  );
};

/* ---- colours and layers ---- */

export const PaintPanel = (props: { editor: EditorState }) => {
  const e = untrack(() => props.editor);
  const [hex, setHex] = createSignal("");
  const used = createMemo(() => {
    const doc = e.doc();
    if (!doc) return [];
    const count = new Float64Array(256);
    for (const f of doc.frames) for (const c of f.cels) for (const v of c) count[v]++;
    return doc.colors.map((c, i) => ({ hex: c, n: count[i + 1] })).filter((c) => c.n).sort((a, b) => b.n - a.n);
  });
  const known = createMemo(() => new Set(paletteColors(project()?.palette ?? [])));
  const name = (c: string) => nameOfColor(project()?.palette ?? [], c) ?? c;
  return (
    <div class="stack">
      <div class="row current"><span class="swatch big" style={{ background: e.color() }} /><span class="stack tight"><strong>{name(e.color())}</strong><span class="muted small">{e.color()}</span></span></div>
      <div class="palette">
        <For each={project()?.palette ?? []}>
          {(r) => <div class="palette-row" title={r.use}><span class="muted small">{r.name}</span><For each={r.colors}>{(c, i) => <button type="button" class={["swatch", { on: c === e.color() }]} style={{ background: c }} aria-label={`${r.name}${i()}`} title={`${r.name}${i()}`} onClick={() => e.setColor(c)} />}</For></div>}
        </For>
      </div>
      <Show when={!project()?.lock}>
        <form class="row" onSubmit={(ev) => { ev.preventDefault(); const c = normalizeHex(hex()); if (c) { e.setColor(c); setHex(""); } else toast("Write a colour like #7a3b2e"); }}>
          <input type="color" aria-label="Any colour" value={e.color()} onInput={(ev) => e.setColor(ev.currentTarget.value)} /><input class="grow" aria-label="Hex colour" placeholder="#7a3b2e" value={hex()} onInput={(ev) => setHex(ev.currentTarget.value)} /><button type="submit">Set</button>
        </form>
      </Show>
      <div class="stack tight">
        <h3>In this sprite</h3>
        <ul class="used">
          <For each={used()} keyed={(c) => c.hex}>
            {(c) => <li><button type="button" class={["swatch", { on: c().hex === e.color(), foreign: !known().has(c().hex) && known().size > 0 }]} style={{ background: c().hex }} title={`${name(c().hex)}, ${c().n} pixels${known().has(c().hex) ? "" : ", not in the palette"}`} aria-label={name(c().hex)} onClick={() => e.setColor(c().hex)} /><IconButton icon="swap" label={`Replace ${name(c().hex)} with the chosen colour in every frame`} disabled={c().hex === e.color()} onClick={() => e.recolor(c().hex, e.color())} /></li>}
          </For>
        </ul>
      </div>
      <Layers editor={e} />
    </div>
  );
};
