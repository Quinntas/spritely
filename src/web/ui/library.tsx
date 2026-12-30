/** All sprites of the project: folders at the left, what is in them at the right. */
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { isBlank } from "../../shared/doc.ts";
import { destinationOf, joinPath } from "../../shared/places.ts";
import type { Job, SpriteMeta } from "../../shared/types.ts";
import { patch, post } from "../api.ts";
import { dialog as windowOpen, drawKind, exportPath, newBlocks, exportSprites, askFor, importFiles, newSprites, ownLook, show } from "../commands.tsx";
import { go } from "../route.ts";
import { activeJobs, attempt, docOf, folders, followLive, jobs, liveOf, needDoc, project, sprites, state, toast } from "../state.ts";
import { marking, setMarking } from "../surfaces.ts";
import { onSeen, SpriteView, wholeScale } from "../view.tsx";
import { KIND_LABELS } from "./draw-dialog.tsx";
import { Dialog, Field, Icon, IconButton, plural, Segments, taken } from "./parts.tsx";
import { menuAt, popup } from "./popup.tsx";
import { FileButton } from "./references.tsx";

type Filter = "all" | "decide" | "approved" | "problems";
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
      <Show when={live()} fallback={<SpriteView doc={docOf(props.sprite.id)} box={props.box} scale={props.scale} label={props.sprite.name} of={{ sprite: props.sprite.id }} />}>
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
      <Show when={props.sprite.example}><span class="tag" title="Shown to models as an example"><Icon name="star" size={13} /></span></Show>
      <Show when={props.sprite.status === "approved"}><span class="tag green" title="Approved"><Icon name="check" size={13} /></span></Show>
    </>}>
      {(j) => <span class={["tag", { accent: j().status === "running", amber: j().status === "waiting" }]}>{j().status === "running" ? "Drawing" : j().status === "waiting" ? "Waiting" : "In line"}</span>}
    </Show>
  </span>
);

const Card = (props: { sprite: SpriteMeta; onPick: (range: boolean) => void; onMenu: (e: MouseEvent) => void }) => {
  const job = jobOf(untrack(() => props.sprite.id));
  const on = () => picked().has(props.sprite.id);
  const blank = createMemo(() => { const d = docOf(props.sprite.id); return !!d && isBlank(d); });
  return (
    <article class={["card", { on: on() }]} onContextMenu={(e) => props.onMenu(e)}>
      <a class="card-open" href={`#/s/${props.sprite.id}`} onClick={(e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) { e.preventDefault(); props.onPick(e.shiftKey); } }}>
        <Thumb sprite={props.sprite} box={112} job={job()} /><Show when={!job() && blank()}><span class="card-blank"><span class="tag">Empty</span></span></Show>
        <span class="card-name" title={props.sprite.name}>{props.sprite.name}</span>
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
  const standing = () => props.list.filter((s) => !["tile", "background", "interface"].includes(s.kind));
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

interface Branch { path: string; name: string; depth: number; count: number; inside: boolean }
const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());

const Folders = () => {
  const tree = createMemo((): Branch[] => {
    const count = new Map<string, number>();
    for (const s of sprites()) { const parts = s.folder.split("/").filter(Boolean); for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join("/"); count.set(p, (count.get(p) ?? 0) + 1); } }
    const paths = [...count.keys()].sort((a, b) => a.localeCompare(b));
    return paths.map((path) => ({ path, name: path.split("/").at(-1)!, depth: path.split("/").length - 1, count: count.get(path)!, inside: paths.some((p) => p.startsWith(`${path}/`)) }));
  });
  /* folders in folders start closed */
  createEffect(() => state.projectId, () => { const inner = untrack(tree).filter((b) => b.inside).map((b) => b.path); setClosed(new Set(inner)); });
  const shown = createMemo(() => tree().filter((b) => { const parts = b.path.split("/"); return parts.slice(1).every((_, i) => !closed().has(parts.slice(0, i + 1).join("/"))); }));
  const flip = (path: string) => { const next = new Set(closed()); if (!next.delete(path)) next.add(path); setClosed(next); };
  const decide = () => sprites().filter((s) => s.openTakes > 0).length;
  const choose = (what: Filter, where: string) => { setFilter(what); setFolder(where); setSearch(""); };
  const menu = (path: string) => (e: MouseEvent) => menuAt(e, [
    { label: "Export this folder…", run: () => exportSprites(sprites().filter((s) => s.folder === path || s.folder.startsWith(`${path}/`)).map((s) => s.id)) },
    { label: "Export path…", run: () => exportPath(path) },
  ]);
  const row = (label: string, icon: "home" | "spark" | "check" | "alert", what: Filter, count: () => number) => (
    <button type="button" class="branch" aria-current={filter() === what && !folder() ? "true" : undefined} onClick={() => choose(what, "")}><Icon name={icon} /><span class="grow">{label}</span><span class="muted">{count()}</span></button>
  );
  return (
    <nav class="folders" aria-label="Folders">
      {row("All sprites", "home", "all", () => sprites().length)}
      <Show when={decide()}>{row("Takes to decide", "spark", "decide", decide)}</Show>
      {row("Approved", "check", "approved", () => sprites().filter((s) => s.status === "approved").length)}
      {row("With problems", "alert", "problems", () => sprites().filter((s) => s.findings > 0).length)}
      <hr />
      <For each={shown()} keyed={(b) => b.path}>
        {(b) => (
          <div class="branch-row" style={{ "--depth": String(b().depth) }} onContextMenu={(e) => menu(b().path)(e)}>
            <Show when={b().inside} fallback={<span class="twig" />}><button type="button" class="twig" aria-label={closed().has(b().path) ? `Open ${b().name}` : `Close ${b().name}`} aria-expanded={closed().has(b().path) ? "false" : "true"} onClick={() => flip(b().path)}>{closed().has(b().path) ? "+" : "−"}</button></Show>
            <button type="button" class="branch" aria-current={folder() === b().path ? "true" : undefined} onClick={() => { choose("all", b().path); if (closed().has(b().path)) flip(b().path); }}><Icon name="folder" /><span class="grow">{b().name}</span><Show when={project()?.exportDirs[b().path]}>{(to) => <span class="own-path" title={`Exported to ${to()}`}><Icon name="export" size={11} /></span>}</Show><span class="muted">{b().count}</span></button>
          </div>
        )}
      </For>
    </nav>
  );
};

/** Says where the folder in front is written, and lets one change it. */
const ExportsTo = (props: { folder: string }) => {
  const to = () => { const p = project(); if (!p) return ""; const { dir, rest } = destinationOf(p, props.folder); return dir ? joinPath(dir === "." ? "the project folder" : dir, rest) : ""; };
  return (
    <div class="exports-to">
      <Show when={to()} fallback={<><span class="muted">{props.folder ? `No export path for ${props.folder}` : "No export path yet"}</span><button type="button" class="link" onClick={() => exportPath(props.folder)}>Set one</button></>}>
        <span class="muted">{props.folder ? `${props.folder.split("/").at(-1)} exports to` : "Exports to"}</span><span class="to" title={to()}>{to()}</span><button type="button" class="link" onClick={() => exportPath(props.folder)}>Change</button>
      </Show>
      <span class="spacer" />
      <a href="#/files">Project files</a>
    </div>
  );
};

const STEP = 120;

export const Library = () => {
  const [over, setOver] = createSignal(false);
  const [most, setMost] = createSignal(STEP);
  let last = "";

  const shown = createMemo(() => {
    const words = search().toLowerCase().split(/\s+/).filter(Boolean);
    const where = folder();
    return sprites().filter((s) =>
      (filter() === "all" || (filter() === "decide" ? s.openTakes > 0 : filter() === "problems" ? s.findings > 0 : s.status === "approved")) &&
      (!where || s.folder === where || s.folder.startsWith(`${where}/`)) &&
      words.every((w) => `${s.name} ${s.folder} ${s.brief} ${KIND_LABELS[s.kind]}`.toLowerCase().includes(w)));
  });
  createEffect(() => [folder(), search(), filter(), view()] as const, () => { setMost(STEP); });
  const groups = createMemo(() => {
    const out: { name: string; list: SpriteMeta[] }[] = [];
    for (const s of shown().slice(0, most())) { if (out.at(-1)?.name === s.folder) out.at(-1)!.list.push(s); else out.push({ name: s.folder, list: [s] }); }
    return out;
  }, { equals: (a, b) => a.length === b.length && a.every((g, i) => g.name === b[i].name && g.list.length === b[i].list.length && g.list.every((s, n) => s === b[i].list[n])) });
  const chosen = createMemo(() => (picked().size ? sprites().filter((s) => picked().has(s.id)) : []));
  const ids = () => chosen().map((s) => s.id);
  const clear = () => setPicked(new Set<string>());
  const pickAll = (list: readonly SpriteMeta[]) => setPicked(new Set(list.map((s) => s.id)));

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
  const change = (list: string[], what: object, done?: string) => void attempt(async () => { await patch("/sprites", { ids: list, patch: what }); if (done) toast(done); });
  const duplicate = (list: string[]) => void attempt(async () => { const made = await post<SpriteMeta[]>("/sprites/duplicate", { ids: list }); setPicked(new Set(made.map((s) => s.id))); });
  const moveTo = (list: string[]) => show((close) => <MoveDialog count={list.length} onClose={close} onMove={(to) => { change(list, { folder: to }); close(); }} />);
  const askDelete = (list: SpriteMeta[]) => show((close) => (
    <Dialog title={`Delete ${plural(list.length, "sprite")}?`} onClose={close} footer={<><button type="button" onClick={close}>Keep</button><button type="button" class="danger filled" onClick={() => remove(list, () => { clear(); close(); })}>Delete</button></>}>
      <p>{list.slice(0, 6).map((s) => s.name).join(", ")}{list.length > 6 ? ` and ${list.length - 6} more` : ""}. Their takes and older versions go too. This can't be undone.</p>
    </Dialog>
  ));
  /** What one can do with the card under the pointer, or with all chosen ones. */
  const menu = (s?: SpriteMeta) => (e: MouseEvent) => {
    const list = !s || picked().has(s.id) ? chosen() : [s];
    const all = list.map((x) => x.id);
    const good = list.every((x) => x.status === "approved"), example = list.every((x) => x.example);
    menuAt(e, [
      ...(list.length === 1 ? [{ label: "Open", run: () => go(`#/s/${list[0].id}`) }] : []),
      ...(list.length === 1 && list[0].kind === "tile" ? [{ label: "Blocks with edges and corners…", run: () => newBlocks(list[0].id) }] : []),
      ...(list.length === 1 && ["character", "creature", "boss"].includes(list[0].kind) ? [{ label: "Draw an outfit…", run: () => drawKind("outfit", list[0].id) }] : []),
      { label: "Ask a model…", run: () => askFor(all) }, { label: "Export…", run: () => exportSprites(all) }, "-",
      { label: "Approved", on: good, run: () => change(all, { status: good ? "draft" : "approved" }) }, { label: "Example for models", on: example, run: () => change(all, { example: !example }) }, { label: "A look of its own…", on: list.every((x) => x.look), run: () => ownLook(all) }, "-",
      { label: "Move to folder…", run: () => moveTo(all) }, { label: "Duplicate", run: () => duplicate(all) }, { label: "Delete…", run: () => askDelete(list) },
    ]);
  };

  onSettled(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || taken(e) || popup() || windowOpen()) return;
      if (e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); pickAll(shown()); }
      else if (e.key === "Escape") { if (marking()) setMarking(false); else clear(); }
      else if (e.key === "Delete" && chosen().length) askDelete(chosen());
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  return (
    <main
      class={["library", { over: over(), empty: !sprites().length }]}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); importFiles([...(e.dataTransfer?.files ?? [])]); }}
    >
      <Show when={sprites().length} fallback={
        <div class="start">
          <h2>Nothing drawn yet</h2>
          <p>Write a list of things and have them all drawn in one style. Or import sheets you already have, and mark the good ones as examples for the model.</p>
          <div class="row"><button type="button" class="primary" onClick={newSprites}>New sprites</button><FileButton label="Import pictures" accept="image/*,.json" onFiles={importFiles} /></div>
          <Show when={!state.credentials.length}><p class="muted">To draw with a model, <a href="#/models">connect one</a> first.</p></Show>
        </div>
      }>
        <Folders />
        <div class="shelf">
          <div class="toolbar">
            <button type="button" class="primary" onClick={newSprites}><Icon name="plus" /> New sprites</button>
            <FileButton label="Import" accept="image/*,.json" onFiles={importFiles} />
            <button type="button" disabled={!shown().length} onClick={() => exportSprites(picked().size ? ids() : shown().map((s) => s.id))}><Icon name="export" /> Export {picked().size ? picked().size : filter() === "all" && !folder() && !search() ? "all" : shown().length}</button>
            <span class="spacer" />
            <select class="phone-only" aria-label="Folder" value={folder()} onChange={(e) => { setFilter("all"); setFolder(e.currentTarget.value); }}>
              <option value="">All folders</option><For each={folders()}>{(f) => <option value={f} selected={f === folder()}>{f}</option>}</For>
            </select>
            <span class="search"><Icon name="search" /><input type="search" aria-label="Search" placeholder={folder() ? `Search in ${folder().split("/").at(-1)}` : "Search"} value={search()} onInput={(e) => setSearch(e.currentTarget.value)} /></span>
            <IconButton icon="grid" label="Grid" pressed={view() === "grid"} onClick={() => setView("grid")} /><IconButton icon="lineup" label="Line up on one ground, to judge sizes" pressed={view() === "lineup"} onClick={() => setView("lineup")} />
          </div>
          <ExportsTo folder={folder()} />
          <div class="shelf-scroll">
            <Show when={shown().length} fallback={<p class="muted">No sprite matches.</p>}>
              <Show when={view() === "grid"} fallback={<LineUp list={shown().slice(0, most())} />}>
                <For each={groups()} keyed={(g) => g.name}>
                  {(group) => (
                    <section>
                      <Show when={group().name || groups().length > 1}>
                        <h2 class="folder">{group().name || "No folder"}<button type="button" class="link" onClick={() => setPicked(new Set([...picked(), ...shown().filter((s) => s.folder === group().name).map((s) => s.id)]))}>Select all</button></h2>
                      </Show>
                      <div class="cards"><For each={group().list} keyed={(s) => s.id}>{(s) => <Card sprite={s()} onPick={(range) => pick(s().id, range)} onMenu={(e) => menu(s())(e)} />}</For></div>
                    </section>
                  )}
                </For>
              </Show>
              <Show when={shown().length > most()}><More onMore={() => setMost(untrack(most) + STEP)} left={shown().length - most()} /></Show>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={chosen().length}>
        <div class="selection" role="toolbar" aria-label="Selected sprites">
          <strong>{chosen().length} selected</strong>
          <button type="button" class="primary" onClick={() => exportSprites(ids())}>Export</button>
          <button type="button" onClick={() => askFor(ids())}>Ask a model</button>
          <button type="button" class="wide-only" onClick={() => change(ids(), { status: chosen().every((s) => s.status === "approved") ? "draft" : "approved" })}>{chosen().every((s) => s.status === "approved") ? "Back to draft" : "Approve"}</button>
          <button type="button" class="wide-only" onClick={() => change(ids(), { example: !chosen().every((s) => s.example) })}>{chosen().every((s) => s.example) ? "No longer an example" : "Use as example"}</button>
          <button type="button" class="wide-only" onClick={() => moveTo(ids())}>Move</button>
          <button type="button" class="wide-only" onClick={() => duplicate(ids())}>Duplicate</button>
          <IconButton icon="more" label="More" class="phone-only" onClick={(e) => menu()(e)} />
          <button type="button" class="danger wide-only" onClick={() => askDelete(chosen())}>Delete</button>
          <IconButton icon="close" label="Clear selection" onClick={clear} />
        </div>
      </Show>
    </main>
  );
};

/** Shows the next ones when one gets to the end. */
const More = (props: { left: number; onMore: () => void }) => {
  let el!: HTMLButtonElement;
  onSettled(() => onSeen(el, (near) => { if (near) props.onMore(); }));
  return <button type="button" class="more" ref={(b) => { el = b; }} onClick={() => props.onMore()}>{props.left} more</button>;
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
