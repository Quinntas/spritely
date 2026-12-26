import { createSignal, For, Show, untrack } from "solid-js";
import { DEFAULT_EXPORT, type ExportOptions } from "../../shared/types.ts";
import type { SheetLayout } from "../../shared/sheet.ts";
import { download, patch, post } from "../api.ts";
import { desktop } from "../desktop.ts";
import { attempt, project, state, toast } from "../state.ts";
import { Check, Dialog, Field, NumberInput, plural } from "./parts.tsx";

const saved = (): ExportOptions => {
  try { return { ...DEFAULT_EXPORT, ...JSON.parse(localStorage.getItem("export") ?? "{}") }; } catch { return DEFAULT_EXPORT; }
};

const FILES: { key: "sheet" | "data" | "frames" | "gif" | "text" | "atlas" | "layers"; label: string; hint: string }[] = [
  { key: "sheet", label: "Sprite sheet", hint: "PNG, one per sprite" },
  { key: "data", label: "Sheet data", hint: "Aseprite JSON with clips, timing and hand points" },
  { key: "atlas", label: "One atlas for all", hint: "Trimmed and packed, with JSON" },
  { key: "frames", label: "Single frames", hint: "PNG each" },
  { key: "gif", label: "Animated GIF", hint: "One per clip" },
  { key: "layers", label: "Layers apart", hint: "A sheet for each layer" },
  { key: "text", label: "Text", hint: "Pixels as rows of letters" },
];

export const ExportDialog = (props: { ids: string[]; onClose: () => void }) => {
  const [options, setOptions] = createSignal(saved());
  const [dir, setDir] = createSignal(untrack(() => project()?.exportDir ?? ""));
  const [busy, setBusy] = createSignal("");
  const change = (part: Partial<ExportOptions>) => setOptions((o) => ({ ...o, ...part }));
  const nothing = () => !FILES.some((f) => options()[f.key]);
  const run = (to: "zip" | "folder") => {
    setBusy(to);
    localStorage.setItem("export", JSON.stringify(options()));
    void attempt(async () => {
      const body = { projectId: state.projectId, ids: props.ids, options: options(), to, dir: dir() };
      if (to === "zip") {
        const { name, files } = await download("/export", body);
        toast(`${plural(files, "file")} saved as ${name}`);
      } else {
        const result = await post<{ dir: string; files: number }>("/export", body);
        if (dir().trim() !== project()?.exportDir) await patch(`/projects/${state.projectId}`, { exportDir: dir() });
        toast(`${plural(result.files, "file")} written to ${result.dir}`);
      }
      props.onClose();
    }).then(() => setBusy(""));
  };
  return (
    <Dialog
      title={`Export ${plural(props.ids.length, "sprite")}`} onClose={props.onClose}
      footer={<>
        <button type="button" disabled={!!busy() || nothing() || !dir().trim()} onClick={() => run("folder")}>{busy() === "folder" ? "Writing…" : "Write to folder"}</button>
        <button type="button" class="primary" disabled={!!busy() || nothing()} onClick={() => run("zip")}>{busy() === "zip" ? "Packing…" : "Download"}</button>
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
        <Field label="Folder on this computer" hint="Files with the same name are replaced.">
          <span class="row"><input class="grow" placeholder="C:\games\mine\assets" value={dir()} onInput={(e) => setDir(e.currentTarget.value)} /><Show when={desktop}>{(d) => <button type="button" onClick={() => void d().chooseFolder(dir()).then((chosen) => { if (chosen) setDir(chosen); })}>Browse…</button>}</Show></span>
        </Field>
      </div>
    </Dialog>
  );
};
