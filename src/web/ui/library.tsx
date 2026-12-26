import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { Job, SpriteMeta } from "../../shared/types.ts";
import { patch, post } from "../api.ts";
import { go } from "../route.ts";
import { activeJobs, attempt, docOf, folders, followLive, jobs, liveOf, needDoc, project, setState, sprites, state, toast } from "../state.ts";
import { onSeen, SpriteView, wholeScale } from "../view.tsx";
import { AskDialog, type AskKind } from "./ask-dialog.tsx";
import { DrawDialog, KIND_LABELS } from "./draw-dialog.tsx";
import { ExportDialog } from "./export-dialog.tsx";
import { ImportDialog } from "./import-dialog.tsx";
import { Dialog, Field, Icon, IconButton, plural, Segments, taken } from "./parts.tsx";
import { FileButton } from "./references.tsx";

type Filter = "all" | "decide" | "draft" | "approved";
const [filter, setFilter] = createSignal<Filter>("all");
const [folder, setFolder] = createSignal("");
const [search, setSearch] = createSignal("");
const [view, setView] = createSignal<"grid" | "lineup">("grid");
const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());

const remove = (list: SpriteMeta[], done: () => void) => void attempt(async () => {
  await post("/sprites/delete", { ids: list.map((s) => s.id) });
  done();
});

/** The drawing of a sprite, or the one a model is making of it right now. */
export const Thumb = (props: { sprite: SpriteMeta; box?: number; scale?: number; job?: Job }) => {
  let el!: HTMLSpanElement;
  const [near, setNear] = createSignal(false);
  onSettled(() => onSeen(el, setNear));
  createEffect(() => [near(), props.sprite.id, props.sprite.rev] as const, ([on, id, rev]) => { if (on) needDoc(id, rev); });
  const following = createMemo(() => (near() && props.job?.status === "running" ? props.job.id : undefined));
  createEffect(following, (id) => (id ? followLive(id) : undefined));
  const live = () => { const id = following(); return id ? liveOf(id) : undefined; };
  return (
    <span class="thumb" ref={(e) => { el = e; }}>
      <Show when={live()} fallback={<SpriteView doc={docOf(props.sprite.id)} box={props.box} scale={props.scale} label={props.sprite.name} />}>
        {(l) => <SpriteView doc={l().doc} frame={l().frame} tick={l().tick} box={props.box} scale={props.scale} label={`${props.sprite.name}, being drawn`} />}
      </Show>
    </span>
  );
};

/** The job a card should tell about. */
const jobOf = (id: string) => createMemo(() => {
  const mine = activeJobs().filter((j) => j.spriteId === id);
  return mine.find((j) => j.status === "running") ?? mine[0] ?? jobs().find((j) => j.spriteId === id && j.status === "failed" && !state.sprites[id]?.frames);
});

const Status = (props: { sprite: SpriteMeta; job?: Job }) => (
  <span class="card-status">
    <Show when={props.job} fallback={<>
      <Show when={props.sprite.openTakes}><span class="tag accent">{plural(props.sprite.openTakes, "take")}</span></Show>
      <Show when={props.sprite.findings}><span class="tag amber" title="Problems found by the checks">{props.sprite.findings}</span></Show>
      <Show when={props.sprite.example}><span class="tag" title="Shown to models as an example"><Icon name="star" size={12} /></span></Show>
      <Show when={props.sprite.status === "approved"}><span class="tag green" title="Approved"><Icon name="check" size={12} /></span></Show>
    </>}>
      {(j) => <span class={["tag", { accent: j().status === "running", amber: j().status === "waiting" }]}>{j().status === "running" ? "Drawing" : j().status === "waiting" ? "Waiting" : "In line"}</span>}
    </Show>
  </span>
);

const Card = (props: { sprite: SpriteMeta; onPick: (range: boolean) => void }) => {
  const job = jobOf(untrack(() => props.sprite.id));
  const on = () => picked().has(props.sprite.id);
  return (
    <article class={["card", { on: on() }]}>
      <a class="card-open" href={`#/s/${props.sprite.id}`} onClick={(e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) { e.preventDefault(); props.onPick(e.shiftKey); } }}>
        <Thumb sprite={props.sprite} box={122} job={job()} />
        <span class="card-name">{props.sprite.name}</span>
      </a>
      <span class="card-line"><span class="muted">{props.sprite.w}×{props.sprite.h}{props.sprite.frames > 1 ? `, ${props.sprite.frames} frames` : ""}</span><Status sprite={props.sprite} job={job()} /></span>
      <label class="card-pick"><input type="checkbox" aria-label={`Select ${props.sprite.name}`} checked={on()} onClick={(e) => { props.onPick(e.shiftKey); }} /></label>
    </article>
  );
};

/** Everything at one size on one ground line, to judge proportions. */
const LineUp = (props: { list: SpriteMeta[] }) => {
  const [zoom, setZoom] = createSignal(3);
  const scale = () => wholeScale(zoom());
  const [guide, setGuide] = createSignal(true);
  const standing = () => props.list.filter((s) => s.kind !== "tile");
  return (
    <div class="lineup">
      <div class="row wrap">
        <Segments label="Size" value={zoom()} onChange={setZoom} options={[1, 2, 3, 4, 6].map((v) => ({ value: v, label: `${v}×` }))} />
        <Show when={project()?.figure}><label class="check"><input type="checkbox" checked={guide()} onChange={(e) => setGuide(e.currentTarget.checked)} /><span>Height of a person</span></label></Show>
      </div>
      <div class="ground" style={{ "--figure": `${(project()?.figure ?? 0) * scale()}px` }}>
        <For each={standing()}>
          {(s) => {
            const below = () => { const d = docOf(s.id); return d ? (d.h - 1 - d.pivot.y) * scale() : 0; };
            return (
              <a class={["standing", { guide: guide() && !!project()?.figure }]} href={`#/s/${s.id}`} title={s.name}>
                <span class="feet" style={{ "margin-bottom": `${-below()}px` }}><Thumb sprite={s} scale={scale()} /></span>
                <span class="standing-name">{s.name}</span>
              </a>
            );
          }}
        </For>
      </div>
    </div>
  );
};

export const Library = () => {
  const [dialog, setDialog] = createSignal<"draw" | "export" | "ask" | "move" | "delete" | "">("");
  const [askKind, setAskKind] = createSignal<AskKind>("edit");
  const [files, setFiles] = createSignal<File[]>([]);
  const [over, setOver] = createSignal(false);
  let last = "";

  const shown = createMemo(() => {
    const words = search().toLowerCase().split(/\s+/).filter(Boolean);
    return sprites().filter((s) =>
      (filter() === "all" || (filter() === "decide" ? s.openTakes > 0 : s.status === filter())) &&
      (!folder() || s.folder === folder()) &&
      words.every((w) => `${s.name} ${s.folder} ${s.brief} ${KIND_LABELS[s.kind]}`.toLowerCase().includes(w)));
  });
  const groups = createMemo(() => {
    const out: { name: string; list: SpriteMeta[] }[] = [];
    for (const s of shown()) { if (out.at(-1)?.name === s.folder) out.at(-1)!.list.push(s); else out.push({ name: s.folder, list: [s] }); }
    return out;
  }, { equals: (a, b) => a.length === b.length && a.every((g, i) => g.name === b[i].name && g.list.length === b[i].list.length && g.list.every((s, n) => s === b[i].list[n])) });
  const chosen = createMemo(() => sprites().filter((s) => picked().has(s.id)));
  const ids = () => chosen().map((s) => s.id);
  const clear = () => setPicked(new Set<string>());

  const pick = (id: string, range: boolean) => {
    const next = new Set(picked());
    const list = shown().map((s) => s.id);
    if (range && last && list.includes(last)) {
      const [a, b] = [list.indexOf(last), list.indexOf(id)].sort((x, y) => x - y);
      for (const x of list.slice(a, b + 1)) next.add(x);
    } else if (next.has(id)) next.delete(id);
    else next.add(id);
    last = id;
    setPicked(next);
  };
  const change = (what: object, done?: string) => void attempt(async () => { await patch("/sprites", { ids: ids(), patch: what }); if (done) toast(done); });
  const decide = createMemo(() => sprites().filter((s) => s.openTakes > 0).length);

  onSettled(() => {
    const key = (e: KeyboardEvent) => {
      if (taken(e)) return;
      if (e.key === "a" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setPicked(new Set(shown().map((s) => s.id))); }
      else if (e.key === "Escape") clear();
      else if (e.key === "n" && !e.ctrlKey && !e.metaKey) setDialog("draw");
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  return (
    <main
      class={["page library", { over: over() }]}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); setFiles([...(e.dataTransfer?.files ?? [])]); }}
    >
      <div class="toolbar">
        <h1>Sprites</h1>
        <span class="search"><Icon name="search" /><input type="search" aria-label="Search" placeholder="Search" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} /></span>
        <Show when={folders().length}>
          <select aria-label="Folder" value={folder()} onChange={(e) => setFolder(e.currentTarget.value)}>
            <option value="">All folders</option>
            <For each={folders()}>{(f) => <option value={f} selected={f === folder()}>{f}</option>}</For>
          </select>
        </Show>
        <Segments label="Show" value={filter()} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "decide", label: decide() ? `To decide ${decide()}` : "To decide" }, { value: "draft", label: "Draft" }, { value: "approved", label: "Approved" }]} />
        <span class="spacer" />
        <span class="segments"><IconButton icon="grid" label="Grid" pressed={view() === "grid"} onClick={() => setView("grid")} /><IconButton icon="lineup" label="Line up on one ground" pressed={view() === "lineup"} onClick={() => setView("lineup")} /></span>
        <FileButton label="Import" accept="image/*,.json" onFiles={setFiles} />
        <Show when={sprites().length}><button type="button" onClick={() => { if (!picked().size) setPicked(new Set(shown().map((s) => s.id))); setDialog("export"); }}><Icon name="export" /> Export</button></Show>
        <button type="button" class="primary" onClick={() => setDialog("draw")}><Icon name="plus" /> Draw sprites</button>
      </div>

      <Show when={sprites().length} fallback={
        <div class="empty">
          <h2>Nothing drawn yet</h2>
          <p>Write a list of things and have them all drawn in one style. Or import sheets you already have, and mark the good ones as examples for the model.</p>
          <div class="row"><button type="button" class="primary" onClick={() => setDialog("draw")}>Draw sprites</button><FileButton label="Import pictures" accept="image/*,.json" onFiles={setFiles} /></div>
          <Show when={!state.credentials.length}><p class="muted">To draw with a model, <a href="#/models">connect one</a> first.</p></Show>
        </div>
      }>
        <Show when={shown().length} fallback={<p class="empty muted">No sprite matches.</p>}>
          <Show when={view() === "grid"} fallback={<LineUp list={shown()} />}>
            <For each={groups()} keyed={(g) => g.name}>
              {(group) => (
                <section>
                  <Show when={group().name || groups().length > 1}>
                    <h2 class="folder">{group().name || "No folder"}<button type="button" class="link" onClick={() => setPicked(new Set([...picked(), ...group().list.map((s) => s.id)]))}>Select all</button></h2>
                  </Show>
                  <div class="cards"><For each={group().list} keyed={(s) => s.id}>{(s) => <Card sprite={s()} onPick={(range) => pick(s().id, range)} />}</For></div>
                </section>
              )}
            </For>
          </Show>
        </Show>
      </Show>

      <Show when={chosen().length}>
        <div class="selection" role="toolbar" aria-label="Selected sprites">
          <strong>{chosen().length} selected</strong>
          <button type="button" class="primary" onClick={() => setDialog("export")}>Export</button>
          <button type="button" onClick={() => { setAskKind("edit"); setDialog("ask"); }}>Ask a model</button>
          <button type="button" onClick={() => change({ status: chosen().every((s) => s.status === "approved") ? "draft" : "approved" })}>{chosen().every((s) => s.status === "approved") ? "Back to draft" : "Approve"}</button>
          <button type="button" onClick={() => change({ example: !chosen().every((s) => s.example) })}>{chosen().every((s) => s.example) ? "No longer an example" : "Use as example"}</button>
          <button type="button" onClick={() => setDialog("move")}>Move</button>
          <button type="button" onClick={() => void attempt(async () => { const made = await post<SpriteMeta[]>("/sprites/duplicate", { ids: ids() }); setPicked(new Set(made.map((s) => s.id))); })}>Duplicate</button>
          <button type="button" class="danger" onClick={() => setDialog("delete")}>Delete</button>
          <IconButton icon="close" label="Clear selection" onClick={clear} />
        </div>
      </Show>

      <Show when={dialog() === "draw"}><DrawDialog onClose={() => setDialog("")} /></Show>
      <Show when={dialog() === "export"}><ExportDialog ids={ids()} onClose={() => setDialog("")} /></Show>
      <Show when={dialog() === "ask"}><AskDialog ids={ids()} kind={askKind()} onClose={() => setDialog("")} /></Show>
      <Show when={dialog() === "move"}><MoveDialog count={chosen().length} onClose={() => setDialog("")} onMove={(to) => { change({ folder: to }); setDialog(""); }} /></Show>
      <Show when={dialog() === "delete"}>
        <Dialog title={`Delete ${plural(chosen().length, "sprite")}?`} onClose={() => setDialog("")} footer={<><button type="button" onClick={() => setDialog("")}>Keep</button><button type="button" class="danger filled" onClick={() => remove(chosen(), () => { clear(); setDialog(""); })}>Delete</button></>}>
          <p>{chosen().slice(0, 6).map((s) => s.name).join(", ")}{chosen().length > 6 ? ` and ${chosen().length - 6} more` : ""}. Their takes and older versions go too. This can't be undone.</p>
        </Dialog>
      </Show>
      <Show when={files().length}><ImportDialog files={files()} onClose={() => setFiles([])} /></Show>
    </main>
  );
};

const MoveDialog = (props: { count: number; onClose: () => void; onMove: (folder: string) => void }) => {
  const [to, setTo] = createSignal("");
  return (
    <Dialog title={`Move ${plural(props.count, "sprite")}`} onClose={props.onClose} footer={<button type="button" class="primary" onClick={() => props.onMove(to())}>{to().trim() ? "Move" : "Move out of folders"}</button>}>
      <Field label="Folder" hint="Use / for folders inside folders. The export keeps them."><input list="move-folders" autofocus value={to()} onInput={(e) => setTo(e.currentTarget.value)} /></Field>
      <datalist id="move-folders"><For each={folders()}>{(f) => <option value={f} />}</For></datalist>
    </Dialog>
  );
};
