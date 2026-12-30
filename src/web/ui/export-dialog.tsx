import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { DEFAULT_EXPORT, type ExportOptions } from "../../shared/types.ts";
import type { SheetLayout } from "../../shared/sheet.ts";
import { destinationOf, fullPath } from "../../shared/places.ts";
import { download, patch, post } from "../api.ts";
import { attempt, project, putProject, state, toast } from "../state.ts";
import type { Project } from "../../shared/types.ts";
import { Check, Dialog, Field, Icon, NumberInput, plural } from "./parts.tsx";
import { PathField } from "./project.tsx";

const saved = (): ExportOptions => {
  try { return { ...DEFAULT_EXPORT, ...JSON.parse(localStorage.getItem("export") ?? "{}") }; } catch { return DEFAULT_EXPORT; }
};

const FILES: { key: "sheet" | "data" | "frames" | "gif" | "text" | "atlas" | "layers"; label: string; hint: string }[] = [
  { key: "sheet", label: "Sprite sheet", hint: "PNG, one per sprite" },
  { key: "data", label: "Sheet data", hint: "Aseprite JSON with clips, timing and hand points" },
  { key: "atlas", label: "One atlas for all", hint: "Trimmed and packed, with JSON" },
  { key: "frames", label: "Single frames", hint: "PNG each" },
  { key: "gif", label: "Animated GIF", hint: "One per clip" },
  { key: "layers", label: "Layers apart", hint: "A sheet for each layer; backgrounds and things in parts always have them" },
  { key: "text", label: "Text", hint: "Pixels as rows of letters" },
];

export const ExportDialog = (props: { ids: string[]; onClose: () => void }) => {
  const [options, setOptions] = createSignal(saved());
  const [dir, setDir] = createSignal(untrack(() => project()?.exportDir ?? ""));
  const [busy, setBusy] = createSignal("");
  const change = (part: Partial<ExportOptions>) => setOptions((o) => ({ ...o, ...part }));
  const here = untrack(() => project()!);
  /* sprites whose folder has an export path of its own */
  const apart = createMemo(() => {
    const count = new Map<string, number>();
    for (const id of props.ids) { const { by } = destinationOf(here, state.sprites[id]?.folder ?? ""); if (by) count.set(by, (count.get(by) ?? 0) + 1); }
    return [...count].map(([folder, n]) => ({ folder, n, dir: here.exportDirs[folder] }));
  });
  const rest = () => props.ids.length - apart().reduce((n, a) => n + a.n, 0);
  const placed = () => !rest() || !!dir().trim();
  const nothing = () => !FILES.some((f) => options()[f.key]);
  const run = (to: "zip" | "folder") => {
    setBusy(to);
    localStorage.setItem("export", JSON.stringify(options()));
    void attempt(async () => {
      const body = { projectId: state.projectId, ids: props.ids, options: options(), to, dir: dir().trim() };
      if (to === "zip") {
        const { name, files } = await download("/export", body);
        toast(`${plural(files, "file")} saved as ${name}`);
      } else {
        const result = await post<{ dirs: string[]; files: number }>("/export", body);
        if (dir().trim() !== here.exportDir) putProject(await patch<Project>(`/projects/${here.id}`, { exportDir: dir().trim() }));
        toast(`${plural(result.files, "file")} written to ${result.dirs.length > 1 ? plural(result.dirs.length, "folder") : result.dirs[0]}`);
      }
      props.onClose();
    }).then(() => setBusy(""));
  };
  return (
    <Dialog
      title={`Export ${plural(props.ids.length, "sprite")}`} onClose={props.onClose}
      footer={<>
        <button type="button" class={{ primary: !placed() }} disabled={!!busy() || nothing()} onClick={() => run("zip")}>{busy() === "zip" ? "Packing…" : "Download"}</button>
        <button type="button" class={{ primary: placed() }} disabled={!!busy() || nothing() || !placed()} onClick={() => run("folder")}>{busy() === "folder" ? "Writing…" : "Write to folder"}</button>
      </>}
    >
      <div class="stack">
        <div class="checks-list">
          <For each={FILES}>{(f) => <Check checked={options()[f.key]} onChange={(on) => change({ [f.key]: on })}>{f.label}<small>{f.hint}</small></Check>}</For>
        </div>
        <div class="pair three">
          <Field label="Sheet layout">
            <select value={options().layout} onChange={(e) => change({ layout: e.currentTarget.value as SheetLayout })}>
              <For each={[["clips", "A row per clip"], ["strip", "One row"], ["grid", "Grid"]] as const}>{([v, l]) => <option value={v} selected={options().layout === v}>{l}</option>}</For>
            </select>
          </Field>
          <Field label="Enlarge"><NumberInput min={1} max={16} value={options().scale} suffix="×" onChange={(scale) => change({ scale })} /></Field>
          <Field label="Gap"><NumberInput min={0} max={16} value={options().gap} suffix="px" onChange={(gap) => change({ gap })} /></Field>
        </div>
        <Check checked={options().folders} onChange={(folders) => change({ folders })}>Keep folders</Check>
        <Show when={rest()} fallback={<span class="field-label">Export path</span>}>
          <PathField label={apart().length ? `Export path for ${plural(rest(), "sprite")}` : "Export path"} placeholder={here.folder ? "assets/sprites" : "C:\\games\\mine\\assets"} value={dir()} start={fullPath(here, dir().trim()) || here.folder} onInput={setDir}
            hint={dir().trim() && fullPath(here, dir().trim()) !== dir().trim() ? `${fullPath(here, dir().trim())}. Files with the same name are replaced.` : "Files with the same name are replaced."} />
        </Show>
        <Show when={apart().length}>
          <ul class="own-paths"><For each={apart()}>{(a) => <li><Icon name="folder" /><span class="grow"><strong>{a.folder}</strong> <span class="muted">{plural(a.n, "sprite")} to {a.dir}</span></span></li>}</For></ul>
        </Show>
      </div>
    </Dialog>
  );
};
