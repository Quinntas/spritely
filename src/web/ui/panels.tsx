/** The side panel: ask a model, choose a take, fix problems. */
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { applyFix, type Finding } from "../../shared/checks.ts";
import { cloneDoc, type Clip, fromWire } from "../../shared/doc.ts";
import { isFont } from "../../shared/font.ts";
import { isOutfit } from "../../shared/outfit.ts";
import { CLIP_IDEAS, STATE_IDEAS } from "../../shared/templates.ts";
import { isTerrain } from "../../shared/terrain.ts";
import type { Job, Take } from "../../shared/types.ts";
import { patch, post } from "../api.ts";
import { moveParts, ownLook } from "../commands.tsx";
import { remember } from "../remarks.ts";
import type { Session } from "../session.ts";
import { activeJobs, attempt, choices, followLive, jobs, liveOf, lookFor, setChoices, state } from "../state.ts";
import { marking, setMarking } from "../surfaces.ts";
import { SpriteView, wholeScale } from "../view.tsx";
import { Check, Dialog, Field, Icon, IconButton, ModelPicker, NumberInput, plural, Segments } from "./parts.tsx";
import { ReferencePicker } from "./references.tsx";

export const AskPanel = (props: { session: Session }) => {
  const { editor: e, ask } = untrack(() => props.session);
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
  const ideas = () => (e.meta()?.kind === "interface" ? STATE_IDEAS : CLIP_IDEAS);
  const ready = () => ideas().find((c) => c.name === idea()) ?? ideas()[0];
  const clip = () => (idea() === "own"
    ? { name: ownName().trim().replace(/\s+/g, "-") || "new", loop: "loop" as const, ms: 110, frames: own().split("\n").map((l) => l.trim()).filter(Boolean) }
    : ready());
  /* backgrounds and things in parts are drawn layer by layer */
  const kind = () => e.meta()?.kind;
  const layers = createMemo(() => (kind() === "background" || kind() === "boss" ? (e.doc()?.layers.filter((l) => !l.guide) ?? []) : []));
  const [only, setOnly] = createSignal("");
  const layer = () => (layers().some((l) => l.name === only()) ? { layer: only() } : {});
  const worn = () => !!e.doc() && isOutfit(e.doc()!);
  /* what a program put together exactly is changed by a model, not begun again by one */
  const blocks = () => !!e.doc() && (isTerrain(e.doc()!) || isFont(e.doc()!));
  const [each, setEach] = createSignal(true);
  const fit = () => (worn() && !each() ? { fit: "program" as const } : {});
  const change = () => { if (wish().trim()) void ask.send("edit", { instructions: wish(), frames: chosen(), ...layer() }).then((ok) => { if (ok) setWish(""); }); };
  const blank = () => e.blank() && !ask.take();
  return (
    <div class="stack">
      <Field label="What it is">
        <textarea rows={2} placeholder="A worn iron pickaxe with an oak handle" value={e.meta()?.brief ?? ""} onChange={(ev) => void attempt(() => patch("/sprites", { ids: [e.id], patch: { brief: ev.currentTarget.value } }))} />
      </Field>
      <div class="row"><button type="button" class="link" title="Style, colours and references of this sprite" onClick={() => ownLook([e.id])}>{e.meta()?.look ? "Has a look of its own" : "Looks like the project"}</button></div>
      <Show when={!blank()} fallback={
        <button type="button" class="primary" disabled={!choices().length} onClick={() => void ask.send("draw", { instructions: wish(), ...fit() })}><Icon name="spark" /> Draw it</button>
      }>
        <Show when={ask.take()}>{(t) => <div class="from-take"><SpriteView doc={fromWire(t().doc)} box={40} /><span>Starts from the take by {t().label}</span><IconButton icon="close" label="Start from the current drawing instead" onClick={() => ask.setTake(undefined)} /></div>}</Show>
        <Show when={layers().length > 1}><Field label="Layer"><select value={layer().layer ?? ""} onChange={(ev) => setOnly(ev.currentTarget.value)}><option value="">All of them</option><For each={layers()}>{(l) => <option value={l.name} selected={l.name === only()}>{l.name}</option>}</For></select></Field></Show>
        <Field label="Change">
          <textarea class="wish" rows={3} placeholder="The hat is too tall. More contrast on the coat." value={wish()} onInput={(ev) => setWish(ev.currentTarget.value)} onKeyDown={(ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) change(); }} />
        </Field>
        <Show when={frames() > 1 && !ask.take()}><Segments label="Which frames" value={scope() === "clip" && !e.clip() ? "all" : scope()} onChange={setScope} options={scopes()} /></Show>
        <div class="row">
          <button type="button" class="primary grow" disabled={!wish().trim() || !choices().length} onClick={change}>Change it</button>
          <button type="button" aria-pressed={marking() ? "true" : "false"} title="Point at what is wrong, or draw around it (R)" onClick={() => setMarking(!marking())}><Icon name="remark" /> Point at it</button>
        </div>
        <Show when={!blocks()}><div class="row">
          <button type="button" class="link" title="From nothing, with the same frames" onClick={() => { ask.setTake(undefined); void ask.send("draw", { instructions: wish(), ...layer(), ...fit() }); }}>{layer().layer ? `Draw ${layer().layer} again from nothing` : "Draw it again from nothing"}</button>
        </div></Show>
      </Show>
      <Show when={worn()}>
        <Show when={frames() > 1}><Check checked={each()} onChange={setEach}>A model corrects every frame<small>When it is drawn from nothing. Without it a program carries the outfit along.</small></Check></Show>
        <button type="button" disabled={!!e.peek()} title="After the one who wears it was changed or got new movements" onClick={() => void e.refit()}>Fetch the body again</button>
      </Show>
      <Show when={kind() === "boss" && !blank()}><button type="button" disabled={!!e.peek()} onClick={() => moveParts(props.session)}>Move the parts…</button></Show>
      <details>
        <summary>Model, variants, references</summary>
        <div class="stack">
          <ModelPicker choices={choices()} onChange={setChoices} />
          <div class="pair">
            <Field label="Variants"><NumberInput min={1} max={8} value={ask.variants()} onChange={ask.setVariants} /></Field>
            <Field label="Second looks"><NumberInput min={0} max={4} value={ask.passes()} onChange={ask.setPasses} /></Field>
          </div>
          <ReferencePicker chosen={ask.references()} always={e.meta()?.look?.references} onChange={ask.setReferences} />
        </div>
      </details>
      <Show when={!state.credentials.length}><p class="callout">No model is connected yet. <a href="#/models">Connect one</a>.</p></Show>
      <Show when={!blank() && !worn() && kind() !== "background" && kind() !== "boss" && !blocks()}>
        <section class="stack">
          <h3>Add an animation</h3>
          <div class="row">
            <select class="grow" aria-label="Animation" value={idea() === "own" ? "own" : ready().name} onChange={(ev) => setIdea(ev.currentTarget.value)}>
              <For each={ideas()}>{(c) => <option value={c.name} selected={idea() !== "own" && c.name === ready().name}>{c.name}, {plural(c.frames.length, "frame")}</option>}</For>
              <option value="own" selected={idea() === "own"}>Describe my own…</option>
            </select>
            <button type="button" disabled={!clip().frames.length || !choices().length} onClick={() => void ask.send("animate", { clips: [clip()], frames: [ask.take() ? 0 : e.frame()], instructions: wish() })}>Add</button>
          </div>
          <Show when={idea() === "own"} fallback={
            <details class="small">
              <summary>Starts from frame {ask.take() ? 0 : e.frame()}. What each frame shows</summary>
              <ol class="shows">{<For each={clip().frames}>{(f) => <li>{f}</li>}</For>}</ol>
            </details>
          }>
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

const TurnDown = (props: { take: Take; session: Session; onClose: () => void }) => {
  const { takes, ask } = untrack(() => props.session);
  const [remark, setRemark] = createSignal(untrack(() => props.take.remark));
  const [keep, setKeep] = createSignal(false);
  const finish = async (again: boolean) => {
    const text = remark().trim();
    if (keep() && text) await remember(text);
    if (again) { ask.setTake(props.take); await ask.send("edit", { instructions: text }); ask.setTake(undefined); }
    await takes.turnDown(props.take, text);
    props.onClose();
  };
  return (
    <Dialog title="Turn down" onClose={props.onClose} footer={<><button type="button" onClick={() => void finish(false)}>Turn down</button><button type="button" class="primary" disabled={!remark().trim() || !choices().length} onClick={() => void finish(true)}>Have it redone</button></>}>
      <div class="stack">
        <Field label="What is wrong with it" hint="Later requests for this sprite hear about it."><textarea rows={3} autofocus value={remark()} onInput={(ev) => setRemark(ev.currentTarget.value)} placeholder="The eyes sit too low" /></Field>
        <Check checked={keep()} onChange={setKeep}>Remember for the whole project</Check>
      </div>
    </Dialog>
  );
};
export const turnDownDialog = (take: Take, session: Session) => (close: () => void) => <TurnDown take={take} session={session} onClose={close} />;

export const TakesPanel = (props: { session: Session; onDown: (t: Take) => void }) => {
  const s = untrack(() => props.session);
  const { editor: e, takes, ask } = s;
  const [all, setAll] = createSignal(false);
  const running = createMemo(() => activeJobs().filter((j) => j.spriteId === e.id));
  const failed = createMemo(() => jobs().filter((j) => j.spriteId === e.id && j.status === "failed").slice(0, 3));
  const shown = () => takes.takes().filter((t) => all() || t.status !== "rejected");
  const rejected = () => takes.takes().filter((t) => t.status === "rejected").length;
  const seen = (t: Take) => e.peek()?.id === t.id;
  return (
    <div class="stack">
      <Show when={shown().length > 1}><button type="button" aria-pressed={s.comparing() ? "true" : "false"} onClick={() => s.setComparing(!s.comparing())}>Compare side by side</button></Show>
      <Show when={running().length + failed().length + shown().length === 0}><p class="muted">What a model draws for this sprite lands here, next to what you have. Nothing is replaced until you keep it.</p></Show>
      <ul class="takes">
        <For each={running()} keyed={(j) => j.id}>{(j) => <LiveCard job={j()} watching={s.watched() === j().id} onWatch={() => s.setWatching(s.watched() === j().id ? "" : j().id)} />}</For>
        <For each={failed()} keyed={(j) => j.id}>
          {(j) => <li class="take"><div class="stack tight grow"><strong>{j().modelLabel}</strong><span class="job-error">{j().error}</span><span class="row"><button type="button" onClick={() => void attempt(() => post("/jobs/retry", { ids: [j().id] }))}>Try again</button></span></div></li>}
        </For>
        <For each={shown()} keyed={(t) => t.id}>
          {(t) => (
            <li class={["take", { used: t().status === "used", rejected: t().status === "rejected", seen: seen(t()) }]}>
              <button type="button" class="take-picture" title="Look at it on the canvas" aria-pressed={seen(t()) ? "true" : "false"} onClick={() => (seen(t()) ? e.setPeek(undefined) : takes.look(t()))}><SpriteView doc={takes.docOf(t())} box={64} label={`Take by ${t().label}`} /></button>
              <div class="stack tight grow">
                <span class="row wrap"><strong>{t().label}</strong><Show when={t().status === "used"}><span class="tag green">In use</span></Show><Show when={t().findings.length}><span class="tag amber" title={t().findings.map((f) => f.text).join("\n")}>{plural(t().findings.length, "problem")}</span></Show></span>
                <span class="muted small">{plural(t().doc.frames.length, "frame")}{t().remark ? `. ${t().remark}` : t().note ? `. ${t().note}` : ""}</span>
                <span class="row wrap">
                  <Show when={t().status !== "used"}><button type="button" onClick={() => void takes.use(t())}>Keep</button></Show>
                  <button type="button" title="Ask for changes to this take" onClick={() => { ask.setTake(t()); e.openTab("ask"); }}>Develop</button>
                  <Show when={t().status !== "rejected"} fallback={<button type="button" onClick={() => void takes.reopen(t())}>Take back</button>}><button type="button" onClick={() => props.onDown(t())}>Turn down</button></Show>
                </span>
              </div>
            </li>
          )}
        </For>
      </ul>
      <Show when={rejected()}><button type="button" class="link" onClick={() => setAll(!all())}>{all() ? "Hide" : "Show"} {rejected()} turned down</button></Show>
    </div>
  );
};

/** All takes beside each other, over the canvas. */
export const Compare = (props: { session: Session; onDown: (t: Take) => void }) => {
  const s = untrack(() => props.session);
  const { editor: e, takes } = s;
  const list = () => takes.takes().filter((t) => t.status !== "rejected");
  const names = createMemo(() => [...new Set(list().flatMap((t) => t.doc.clips.map((c) => c.name)))]);
  const [clip, setClip] = createSignal(untrack(() => e.clip()?.name ?? ""));
  const [zoom, setZoom] = createSignal(4);
  const find = (doc: { clips: Clip[] }) => doc.clips.find((c) => c.name === clip());
  return (
    <div class="compare">
      <div class="row wrap">
        <strong>Compare takes</strong>
        <Segments label="Size" value={zoom()} onChange={setZoom} options={[1, 2, 4, 6, 8].map((v) => ({ value: v, label: `${v}×` }))} />
        <Show when={names().length > 1}><Segments label="Clip" value={clip() || names()[0]} onChange={setClip} options={names().map((n) => ({ value: n, label: n }))} /></Show>
        <span class="spacer" /><IconButton icon="close" label="Close" onClick={() => s.setComparing(false)} />
      </div>
      <div class="compare-grid">
        <Show when={!list().some((t) => t.status === "used") && !e.blank()}><figure><SpriteView doc={e.doc()} clip={e.doc() ? find(e.doc()!) : undefined} scale={wholeScale(zoom())} of={{ sprite: e.id }} /><figcaption><strong>Now</strong></figcaption></figure></Show>
        <For each={list()} keyed={(t) => t.id}>
          {(t) => (
            <figure class={{ used: t().status === "used" }}>
              <SpriteView doc={takes.docOf(t())} clip={find(t().doc)} scale={wholeScale(zoom())} of={{ sprite: e.id, take: t().id }} />
              <figcaption>
                <strong>{t().label}</strong>
                <span class="row wrap"><Show when={t().status !== "used"} fallback={<span class="tag green">In use</span>}><button type="button" class="primary" onClick={() => void takes.use(t())}>Keep</button></Show><button type="button" onClick={() => props.onDown(t())}>Turn down</button></span>
              </figcaption>
            </figure>
          )}
        </For>
      </div>
    </div>
  );
};

/* ---- checks ---- */

export const ChecksPanel = (props: { session: Session }) => {
  const { editor: e, ask } = untrack(() => props.session);
  const show = (f: Finding) => { if (f.frames?.length) e.setFrame(f.frames[0]); e.setMarks(f.pixels ?? []); };
  const fix = (f: Finding) => { const doc = cloneDoc(e.doc()!); applyFix(doc, f, lookFor(e.id)?.palette ?? []); e.commit(doc); };
  const askAll = () => void ask.send("fix", {
    instructions: `Fix these measured problems and change nothing else:\n${e.findings().map((f) => `- ${f.text}`).join("\n")}`,
    ...(e.findings().every((f) => f.frames?.length) ? { frames: [...new Set(e.findings().flatMap((f) => f.frames!))].sort((a, b) => a - b) } : {}),
  });
  return (
    <div class="stack">
      <Show when={e.findings().length} fallback={<p class="muted">No problems found. Checked: palette, contrast, pixel size, loose pixels, height, balance, ground line, reach of limbs, repeats, jumps and torn rows; how blocks and layers continue, and whether an outfit sits on its body.</p>}>
        <ul class="findings">
          <For each={e.findings()}>
            {(f) => (
              <li class={f.severity}>
                <button type="button" class="finding" onClick={() => show(f)}><Icon name="alert" /><span>{f.text}</span></button>
                <Show when={f.fix}><button type="button" disabled={!!e.peek()} onClick={() => fix(f)}>Fix</button></Show>
              </li>
            )}
          </For>
        </ul>
        <button type="button" disabled={!choices().length || e.blank() || !!e.peek()} onClick={askAll}>Have a model fix {e.findings().length > 1 ? "these" : "this"}</button>
      </Show>
    </div>
  );
};
