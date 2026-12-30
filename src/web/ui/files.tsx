/** What lies in the project's folder on this computer: pictures to look at and import, and everything else. */
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { fullPath, joinPath, lastPart } from "../../shared/places.ts";
import type { FileList } from "../../shared/types.ts";
import { get } from "../api.ts";
import { dialog as windowOpen, exportPath, importFiles, projectSettings, show } from "../commands.tsx";
import { go } from "../route.ts";
import { attempt, project, state } from "../state.ts";
import { wholeScale } from "../view.tsx";
import { readSheet } from "../../shared/importing.ts";
import { Dialog, Icon, IconButton, plural, taken } from "./parts.tsx";
import { popup } from "./popup.tsx";

type FileInfo = FileList["files"][number];

const under = (path: string, name: string) => (path ? `${path}/${name}` : name);
export const hashOfFiles = (path: string) => (path ? `#/files/${encodeURIComponent(path)}` : "#/files");
const fileAt = (path: string, at = 0) => `/api/projects/${state.projectId}/file?path=${encodeURIComponent(path)}&at=${Math.round(at)}`;

export const sizeOf = (bytes: number): string => (bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${(bytes / 1000).toFixed(bytes < 1e4 ? 1 : 0)} kB` : `${(bytes / 1e6).toFixed(1)} MB`);
const dateOf = (at: number): string => new Date(at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** A picture at a whole number of screen pixels for each of its own. */
const Picture = (props: { src: string; box: number; label: string; onSize?: (w: number, h: number) => void }) => {
  const [size, setSize] = createSignal<[number, number] | undefined>();
  const [broken, setBroken] = createSignal(false);
  const style = () => {
    const s = size();
    if (!s) return { visibility: "hidden" as const, width: "1px", height: "1px" };
    const k = wholeScale(Math.min(24, props.box / Math.max(...s)));
    return { width: `${s[0] * k}px`, height: `${s[1] * k}px`, "image-rendering": k < 1 ? ("auto" as const) : ("pixelated" as const) };
  };
  return (
    <Show when={!broken()} fallback={<Icon name="alert" />}>
      <img src={props.src} alt={props.label} loading="lazy" draggable="false" style={style()} onError={() => setBroken(true)}
        onLoad={(e) => { const { naturalWidth: w, naturalHeight: h } = e.currentTarget; setSize([w || 64, h || 64]); props.onSize?.(w, h); }} />
    </Show>
  );
};

/** Hands files of the project to the import, as if they had been dropped on the page. */
const bringIn = (list: FileList, names: string[]) => attempt(async () => {
  const read = async (name: string) => {
    const response = await fetch(fileAt(under(list.path, name)));
    if (!response.ok) throw new Error((await response.json()).error);
    return new File([await response.blob()], name);
  };
  const files: File[] = [];
  for (const name of names) {
    files.push(await read(name));
    /* a sheet's data lies beside it under the same name, and says where its frames are */
    const data = list.files.find((f) => f.name.toLowerCase() === name.replace(/\.\w+$/, ".json").toLowerCase());
    const file = data && (await read(data.name));
    if (file && (await file.text().then((t) => readSheet(JSON.parse(t))).catch(() => undefined))) files.push(file);
  }
  importFiles(files);
});

const FileDialog = (props: { list: FileList; file: FileInfo; onClose: () => void }) => {
  const { list, file } = untrack(() => ({ list: props.list, file: props.file }));
  const { path } = list;
  const [size, setSize] = createSignal("");
  const [text, setText] = createSignal<{ text?: string; cut: boolean } | undefined>();
  onSettled(() => { if (!file.picture) void attempt(async () => setText(await get(`/projects/${untrack(() => state.projectId)}/text?path=${encodeURIComponent(under(path, file.name))}`))); });
  return (
    <Dialog title={file.name} wide={!file.picture} onClose={props.onClose} footer={file.picture ? <button type="button" class="primary" onClick={() => void bringIn(list, [file.name])}><Icon name="import" /> Import as sprite</button> : undefined}>
      <div class="stack">
        <Show when={file.picture} fallback={
          <Show when={text()} fallback={<p class="muted">Reading…</p>}>
            {(t) => <Show when={t().text !== undefined} fallback={<p class="muted">Spritely can show pictures and text. This is something else.</p>}><pre class="file-text" tabindex="0">{t().text}</pre><Show when={t().cut}><p class="muted small">Only the beginning is shown.</p></Show></Show>}
          </Show>
        }>
          <div class="file-picture"><Picture src={fileAt(under(path, file.name), file.at)} box={320} label={file.name} onSize={(w, h) => { if (w) setSize(`${w}×${h}, `); }} /></div>
        </Show>
        <p class="muted small path">{size()}{sizeOf(file.size)}, changed {dateOf(file.at)}<br />{joinPath(project()?.folder ?? "", path, file.name)}</p>
      </div>
    </Dialog>
  );
};

export const Files = (props: { path: string }) => {
  const [list, setList] = createSignal<FileList | undefined>();
  const [wrong, setWrong] = createSignal("");
  const [search, setSearch] = createSignal("");
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
  const [again, setAgain] = createSignal(0);
  let turn = 0;
  createEffect(() => [state.projectId, project()?.folder ?? "", props.path, again()] as const, ([id, folder, path], before) => {
    const mine = ++turn;
    setWrong("");
    if (!before || before[0] !== id || before[1] !== folder || before[2] !== path) { setSearch(""); setPicked(new Set<string>()); }
    if (!folder) { setList(undefined); return; }
    get<FileList>(`/projects/${id}/files?path=${encodeURIComponent(path)}`).then((found) => { if (mine === turn) setList(found); }, (error: Error) => { if (mine === turn) { setList(undefined); setWrong(error.message); } });
  });
  onSettled(() => {
    /* the game may have changed while one was elsewhere */
    const back = () => setAgain((n) => n + 1);
    const key = (e: KeyboardEvent) => { if (!e.defaultPrevented && !taken(e) && !popup() && !windowOpen() && e.key === "Escape") setPicked(new Set<string>()); };
    addEventListener("focus", back);
    addEventListener("keydown", key);
    return () => { removeEventListener("focus", back); removeEventListener("keydown", key); };
  });

  const steps = createMemo(() => props.path.split("/").filter(Boolean).map((name, i, all) => ({ name, path: all.slice(0, i + 1).join("/") })));
  const fits = (name: string) => search().toLowerCase().split(/\s+/).every((w) => name.toLowerCase().includes(w));
  const folders = createMemo(() => (list()?.folders ?? []).filter((f) => fits(f.name)));
  const pictures = createMemo(() => (list()?.files ?? []).filter((f) => f.picture && fits(f.name)));
  const others = createMemo(() => (list()?.files ?? []).filter((f) => !f.picture && fits(f.name)));
  const exportsHere = () => { const p = project(); return !!p?.exportDir && fullPath(p, p.exportDir) === fullPath(p, props.path || "."); };
  const flip = (name: string) => { const next = new Set(picked()); if (!next.delete(name)) next.add(name); setPicked(next); };
  const look = (file: FileInfo) => show((close) => <FileDialog list={list()!} file={file} onClose={close} />);

  return (
    <main class="files">
      <Show when={project()?.folder} fallback={
        <div class="start">
          <h2>No project folder yet</h2>
          <p>Choose the folder of your game. Its files show up here, you can import its pictures, and exports go straight into it.</p>
          <button type="button" class="primary" onClick={projectSettings}>Choose the folder…</button>
        </div>
      }>
        <div class="toolbar">
          <nav class="crumbs" aria-label="Folder">
            <a href="#/files" aria-current={props.path ? undefined : "page"} title={project()?.folder}><Icon name="home" /> {lastPart(project()?.folder ?? "")}</a>
            <For each={steps()} keyed={(s) => s.path}>{(s) => <><span aria-hidden="true">/</span><a href={hashOfFiles(s().path)} aria-current={s().path === props.path ? "page" : undefined}>{s().name}</a></>}</For>
          </nav>
          <span class="spacer" />
          <Show when={list()}>
            <Show when={exportsHere()} fallback={<button type="button" onClick={() => exportPath("", props.path || ".")}><Icon name="export" /> Export here…</button>}><button type="button" class="here" title="Change the export path" onClick={() => exportPath()}><Icon name="check" /> Exports go here</button></Show>
          </Show>
          <span class="search"><Icon name="search" /><input type="search" aria-label="Search in this folder" placeholder="Search here" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} /></span>
          <IconButton icon="refresh" label="Read the folder again" onClick={() => setAgain((n) => n + 1)} />
        </div>
        <div class="shelf-scroll">
          <Show when={wrong()}><div class="start"><h2>This folder can't be opened</h2><p>{wrong()}</p><div class="row"><Show when={props.path}><button type="button" onClick={() => go("#/files")}>Go to the project folder</button></Show><button type="button" onClick={projectSettings}>Project settings…</button></div></div></Show>
          <Show when={list()}>
            {(l) => <>
              <Show when={!folders().length && !pictures().length && !others().length}><p class="muted">{search() ? "Nothing here has that name." : "This folder is empty."}</p></Show>
              <Show when={folders().length}>
                <section><h2 class="folder">Folders</h2><ul class="file-folders"><For each={folders()} keyed={(f) => f.name}>{(f) => <li><a class="button" href={hashOfFiles(under(l().path, f().name))} title={f().name}><Icon name="folder" /><span class="grow">{f().name}</span></a></li>}</For></ul></section>
              </Show>
              <Show when={pictures().length}>
                <section><h2 class="folder">Pictures<button type="button" class="link" onClick={() => setPicked(new Set(pictures().map((f) => f.name)))}>Select all</button></h2>
                  <div class="cards">
                    <For each={pictures()} keyed={(f) => f.name}>{(f) => (
                      <article class={["card", { on: picked().has(f().name) }]}>
                        <button type="button" class="card-open" title={f().name} onClick={(e) => (e.ctrlKey || e.metaKey ? flip(f().name) : look(f()))}><span class="thumb"><Picture src={fileAt(under(l().path, f().name), f().at)} box={112} label="" /></span><span class="card-name">{f().name}</span></button>
                        <span class="card-line muted">{sizeOf(f().size)}</span>
                        <label class="card-pick"><input type="checkbox" aria-label={`Select ${f().name}`} checked={picked().has(f().name)} onClick={() => flip(f().name)} /></label>
                      </article>
                    )}</For>
                  </div></section>
              </Show>
              <Show when={others().length}>
                <section><h2 class="folder">Other files</h2>
                  <ul class="file-list"><For each={others()} keyed={(f) => f.name}>{(f) => <li><button type="button" class="branch" onClick={() => look(f())}><Icon name="file" /><span class="grow">{f().name}</span><span class="muted size">{sizeOf(f().size)}</span><span class="muted date">{dateOf(f().at)}</span></button></li>}</For></ul></section>
              </Show>
              <Show when={l().hidden || l().more}><p class="note">{[l().more ? `${l().more} more aren't listed` : "", l().hidden ? `${plural(l().hidden, "hidden item")} left out` : ""].filter(Boolean).join(", ")}</p></Show>
            </>}
          </Show>
        </div>
        <Show when={picked().size}>
          <div class="selection" role="toolbar" aria-label="Selected pictures"><strong>{picked().size} selected</strong><button type="button" class="primary" onClick={() => void bringIn(list()!, [...picked()])}>Import</button><IconButton icon="close" label="Clear selection" onClick={() => setPicked(new Set<string>())} /></div>
        </Show>
      </Show>
    </main>
  );
};
