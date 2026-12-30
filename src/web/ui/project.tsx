/** Choosing a project, the folder it has on this computer, and where its sprites are written. */
import { createEffect, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { destinationOf, fullPath, joinPath, lastPart } from "../../shared/places.ts";
import type { FolderList, Project } from "../../shared/types.ts";
import { del, patch, post } from "../api.ts";
import { desktop } from "../desktop.ts";
import { go } from "../route.ts";
import { attempt, openProject, project, putProject, setState, state } from "../state.ts";
import { Dialog, Field, Icon, IconButton, plural } from "./parts.tsx";
import { closePopup, type Entry, popup, setPopup } from "./popup.tsx";

/* ---- a folder of this computer ---- */

/** Goes through the folders of this computer. The desktop app uses the system's own window instead. */
const FolderPicker = (props: { start: string; title: string; onClose: () => void; onChoose: (path: string) => void }) => {
  const [at, setAt] = createSignal<FolderList | undefined>();
  let list!: HTMLUListElement;
  const open = (path: string) => void attempt(async () => { setAt(await post<FolderList>("/folders", { path })); list?.scrollTo(0, 0); });
  onSettled(() => open(untrack(() => props.start)));
  /* this window lies inside another one's form, which Enter would send */
  const enter = (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => { if (e.key === "Enter") { e.preventDefault(); open(e.currentTarget.value); } };
  return (
    <Dialog title={props.title} class="picker" onClose={props.onClose} footer={<>
      <button type="button" onClick={() => props.onClose()}>Cancel</button>
      <button type="button" class="primary" disabled={!at()?.path} onClick={() => props.onChoose(at()!.path)}>{at()?.path ? `Choose ${lastPart(at()!.path)}` : "Choose"}</button>
    </>}>
      <div class="stack">
        <span class="row">
          <IconButton icon="up" label="Folder above" disabled={at()?.parent === undefined} onClick={() => open(at()!.parent!)} />
          <input class="grow" aria-label="Folder" placeholder="This computer" value={at()?.path ?? ""} onKeyDown={enter} onChange={(e) => { if (e.currentTarget.value !== at()?.path) open(e.currentTarget.value); }} />
        </span>
        <ul class="folder-list" ref={(el) => { list = el; }}>
          <For each={at()?.folders ?? []} keyed={(f) => f.path}>{(f) => <li><button type="button" class="branch" onClick={() => open(f().path)}><Icon name={f().name === "Home" && !at()?.path ? "home" : "folder"} /><span class="grow">{f().name}</span></button></li>}</For>
          <Show when={at() && !at()!.folders.length}><li class="muted small">No folders in here</li></Show>
        </ul>
      </div>
    </Dialog>
  );
};

let paths = 0;
/** A path one can type or choose. */
export const PathField = (props: { label: string; hint?: string; placeholder: string; value: string; start?: string; onInput: (path: string) => void }) => {
  const [choosing, setChoosing] = createSignal(false);
  const id = `path-${++paths}`;
  const start = () => props.start || props.value;
  const browse = () => { if (desktop) void desktop.chooseFolder(start()).then((path) => { if (path) props.onInput(path); }); else setChoosing(true); };
  return (
    <div class="field">
      <label class="field-label" for={id}>{props.label}</label>
      <span class="row"><input id={id} class="grow" aria-describedby={`${id}-hint`} placeholder={props.placeholder} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} /><button type="button" onClick={browse}>Browse…</button></span>
      <span class="hint path" id={`${id}-hint`}>{props.hint}</span>
      <Show when={choosing()}><FolderPicker title={props.label} start={start()} onClose={() => setChoosing(false)} onChoose={(path) => { props.onInput(path); setChoosing(false); }} /></Show>
    </div>
  );
};

/* ---- a project ---- */

const GAME = "C:\\games\\mine";
/** Makes a project, or changes the one that is open. */
export const ProjectDialog = (props: { project?: Project; onClose: () => void; onMade?: (p: Project) => void }) => {
  const old = untrack(() => props.project);
  const [name, setName] = createSignal(old?.name ?? "");
  const [folder, setFolder] = createSignal(old?.folder ?? "");
  const [dir, setDir] = createSignal(old?.exportDir ?? "");
  const [own, setOwn] = createSignal<Record<string, string>>(old?.exportDirs ?? {});
  const [deleting, setDeleting] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const choose = (path: string) => {
    /* a game's folder usually has its name */
    if (!old && (!name().trim() || name() === lastPart(folder()))) setName(lastPart(path));
    setFolder(path);
  };
  const save = () => {
    if (!name().trim() || busy()) return;
    setBusy(true);
    void attempt(async () => {
      const what = { name: name(), folder: folder(), exportDir: dir(), exportDirs: own() };
      if (old) putProject(await patch<Project>(`/projects/${old.id}`, what));
      else props.onMade?.(await post<Project>("/projects", what));
      props.onClose();
    }).then(() => setBusy(false));
  };
  const remove = () => void attempt(async () => {
    const { projects } = await del<{ projects: Project[] }>(`/projects/${old!.id}`);
    setState((s) => { s.projects = projects; });
    await openProject(projects[0].id);
    go("#/");
    props.onClose();
  });
  const goes = () => fullPath({ folder: folder(), exportDir: "", exportDirs: {} }, dir());
  return (
    <Dialog title={old ? "Project settings" : "New project"} onClose={props.onClose} footer={<>
      <Show when={old}><button type="button" class="danger" onClick={() => setDeleting(true)}>Delete project…</button><span class="spacer" /></Show>
      <button type="button" class="primary" disabled={!name().trim() || busy()} onClick={save}>{old ? "Save" : "Create"}</button>
    </>}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Name" hint={old ? undefined : "Each game has its own style, palette and references."}><input autofocus={!old} value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <PathField label="Project folder" hint="The folder of your game. You see its files here, and can import from it." placeholder={GAME} value={folder()} onInput={choose} />
        <PathField label="Export path" hint={dir() && goes() && goes() !== dir() ? `Everything is written to ${goes()}` : folder() ? "Everything is written here. Inside the project folder, “assets/sprites” is enough." : "Everything is written here."} placeholder={folder() ? "assets/sprites" : `${GAME}\\assets`} value={dir()} start={goes() || folder()} onInput={setDir} />
        <Show when={Object.keys(own()).length}>
          <div class="field">
            <span class="field-label">Folders with their own export path</span>
            <ul class="own-paths">
              <For each={Object.entries(own())} keyed={([f]) => f}>{(o) => <li><Icon name="folder" /><span class="grow"><strong>{o()[0]}</strong> <span class="muted">{o()[1]}</span></span><IconButton icon="close" label={`Write ${o()[0]} with the rest again`} onClick={() => { const gone = o()[0]; setOwn((all) => Object.fromEntries(Object.entries(all).filter(([f]) => f !== gone))); }} /></li>}</For>
            </ul>
          </div>
        </Show>
        <button type="submit" class="sr" tabindex="-1" aria-hidden="true">Save</button>
      </form>
      <Show when={deleting()}>
        <Dialog title={`Delete ${old!.name}?`} onClose={() => setDeleting(false)} footer={<><button type="button" onClick={() => setDeleting(false)}>Keep</button><button type="button" class="danger filled" onClick={remove}>Delete {plural(Object.keys(state.sprites).length, "sprite")}</button></>}>
          <p>All its sprites, takes and references are removed from Spritely. This can't be undone. Files in the game's folder stay where they are.</p>
        </Dialog>
      </Show>
    </Dialog>
  );
};

/** The export path of one folder of the library, and so of everything in it. */
export const ExportPathDialog = (props: { folder: string; to?: string; onClose: () => void }) => {
  const p = untrack(() => project()!);
  const folder = untrack(() => props.folder);
  const mine = folder ? (p.exportDirs[folder] ?? "") : p.exportDir;
  /* what counts when this folder has nothing of its own */
  const others = destinationOf({ ...p, exportDirs: Object.fromEntries(Object.entries(p.exportDirs).filter(([f]) => f !== folder)) }, folder);
  const [dir, setDir] = createSignal(untrack(() => props.to) ?? mine);
  const save = (to: string) => void attempt(async () => {
    const exportDirs = { ...p.exportDirs, [folder]: to };
    putProject(await patch<Project>(`/projects/${p.id}`, folder ? { exportDirs } : { exportDir: to }));
    props.onClose();
  });
  const goes = () => (dir().trim() ? fullPath(p, dir().trim()) : others.dir ? joinPath(fullPath(p, others.dir), others.rest) : "");
  return (
    <Dialog title={folder ? `Export path of ${folder}` : "Export path"} onClose={props.onClose} footer={<>
      <Show when={folder && mine}><button type="button" onClick={() => save("")}>Write with the rest</button></Show>
      <button type="button" class="primary" disabled={dir().trim() === mine} onClick={() => save(dir().trim())}>Save</button>
    </>}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); if (dir().trim() !== mine) save(dir().trim()); }}>
        <p>{folder ? `Everything in ${folder}, and in the folders inside it, is written here.` : "Everything in this project is written here, unless its folder has an export path of its own."}</p>
        <PathField label="Folder on this computer" placeholder={p.folder ? "assets/sprites" : `${GAME}\\assets`} value={dir()} start={goes() || p.folder} onInput={setDir}
          hint={goes() ? `${dir().trim() ? "Goes to" : "Without one of its own, it goes to"} ${goes()}` : p.folder ? "Relative to the project folder, or a full path." : "A full path. Choose a project folder to use shorter ones."} />
      </form>
    </Dialog>
  );
};

/** The project in front, and the way to the others. */
export const ProjectButton = (props: { entries: () => Entry[] }) => {
  let el!: HTMLButtonElement;
  const open = () => popup()?.from === "project";
  const flip = () => { if (untrack(open)) return closePopup(); const r = el.getBoundingClientRect(); setPopup({ x: r.left, y: r.bottom, items: props.entries(), from: "project" }); };
  createEffect(() => project()?.name, (name) => { document.title = name ? `${name} – Spritely` : "Spritely"; });
  return (
    <span class="project">
      <button type="button" ref={(b) => { el = b; }} aria-haspopup="menu" aria-expanded={open() ? "true" : "false"} aria-label={`Project: ${project()?.name ?? ""}`} title={project()?.folder || "Projects"} onClick={flip}>
        <span class="project-name">{project()?.name ?? ""}</span><Icon name="down" size={9} />
      </button>
    </span>
  );
};
