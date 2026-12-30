/** Pictures a model may look at. */
import { createSignal, For, Show } from "solid-js";
import type { Reference } from "../../shared/types.ts";
import { post } from "../api.ts";
import { attempt, setState, state } from "../state.ts";
import { Icon } from "./parts.tsx";

/** Any picture the browser can read, as PNG of a size models take. */
const toPng = async (file: Blob): Promise<string> => {
  const image = await createImageBitmap(file);
  const k = Math.min(1, 1024 / Math.max(image.width, image.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

export const addReferences = async (files: Iterable<File>, always = false): Promise<Reference[]> => {
  const made: Reference[] = [];
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    const reference = await attempt(async () => {
      const png = await toPng(file).catch(() => { throw new Error(`${file.name} can't be read as a picture`); });
      return post<Reference>("/references", { projectId: state.projectId, name: file.name.replace(/\.\w+$/, ""), always, png });
    });
    if (reference) made.push(reference);
  }
  if (made.length) setState((s) => { s.references = [...made, ...s.references]; });
  return made;
};

export const FileButton = (props: { label: string; accept?: string; onFiles: (files: File[]) => void; class?: string; multiple?: boolean }) => (
  <label class={["button", props.class]}>
    <Icon name="import" /> {props.label}
    <input type="file" class="sr" accept={props.accept ?? "image/*"} multiple={props.multiple !== false} onChange={(e) => { props.onFiles([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ""; }} />
  </label>
);

export const ReferencePicker = (props: { chosen: readonly string[]; /** Shown in any case; left out, those the project always shows. */ always?: readonly string[]; hint?: string; onChange: (ids: string[]) => void }) => {
  const [busy, setBusy] = createSignal(false);
  const always = (r: Reference) => (props.always ? props.always.includes(r.id) : r.always);
  const add = async (files: Iterable<File>) => {
    setBusy(true);
    const made = await addReferences(files);
    setBusy(false);
    if (made.length) props.onChange([...props.chosen, ...made.map((r) => r.id)]);
  };
  return (
    <div class="field" onPaste={(e) => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); void add(files); } }}>
      <span class="field-label">References</span>
      <div class="refs">
        <For each={state.references}>
          {(r) => (
            <button
              type="button" class={["ref", { on: always(r) || props.chosen.includes(r.id) }]} aria-pressed={always(r) || props.chosen.includes(r.id) ? "true" : "false"} disabled={always(r)}
              title={always(r) ? `${r.name}: always shown` : r.name}
              onClick={() => props.onChange(props.chosen.includes(r.id) ? props.chosen.filter((x) => x !== r.id) : [...props.chosen, r.id])}
            >
              <img src={`/api/references/${r.id}/png`} alt={r.name} loading="lazy" />
            </button>
          )}
        </For>
        <FileButton label={busy() ? "Adding…" : "Add picture"} onFiles={(f) => void add(f)} />
      </div>
      <Show when={props.hint}><span class="hint">{props.hint}</span></Show>
    </div>
  );
};
