/** What makes a game's sprites belong together: style, sizes, palette, references. */
import { createSignal, For, Show } from "solid-js";
import { formatPalette, type Ramp } from "../../shared/palette.ts";
import type { Project, Reference } from "../../shared/types.ts";
import { del, patch, post } from "../api.ts";
import { attempt, openProject, project, putProject, setState, state, toast } from "../state.ts";
import { Check, Dialog, Field, IconButton, NumberInput, plural } from "./parts.tsx";
import { addReferences, FileButton } from "./references.tsx";

const save = (what: Partial<Project>) => attempt(async () => {
  putProject(await patch<Project>(`/projects/${state.projectId}`, what));
});

const PaletteEditor = (props: { project: Project }) => {
  const [adding, setAdding] = createSignal(false);
  const [text, setText] = createSignal("");
  const ramps = () => props.project.palette;
  const change = (at: number, ramp: Ramp | undefined) => void save({ palette: ramps().flatMap((r, i) => (i === at ? (ramp ? [ramp] : []) : [r])) });
  const read = (replace: boolean) => void attempt(async () => {
    const found = await post<Ramp[]>("/palette", { text: text() });
    const names = new Set(replace ? [] : ramps().map((r) => r.name));
    /* a name means one ramp, so a second "red" gets a letter */
    const fresh = found.map((r) => { let name = r.name; for (let i = 0; names.has(name); i++) name = `${r.name}-${String.fromCharCode(98 + i)}`; names.add(name); return { ...r, name }; });
    await save({ palette: replace ? fresh : [...ramps(), ...fresh] });
    setAdding(false);
    setText("");
  });
  return (
    <section class="stack">
      <div class="row wrap"><h2>Palette</h2><span class="muted">{plural(ramps().reduce((n, r) => n + r.colors.length, 0), "colour")}</span><span class="spacer" />
        <button type="button" onClick={() => void navigator.clipboard.writeText(formatPalette(ramps())).then(() => toast("Palette copied"))}>Copy</button>
        <button type="button" onClick={() => setAdding(true)}>Import</button>
        <button type="button" onClick={() => void save({ palette: [...ramps(), { name: `ramp${String.fromCharCode(97 + (ramps().length % 26))}`, colors: ["#1b1628", "#54337b", "#b08bd3"] }] })}>Add ramp</button>
      </div>
      <Check checked={props.project.lock} onChange={(lock) => void save({ lock })}>Only these colours<small>Anything a model draws is moved to the nearest of them</small></Check>
      <ul class="ramps">
        <For each={ramps()} keyed={false}>
          {(ramp, at) => (
            <li>
              <input class="ramp-name" aria-label="Ramp name" value={ramp().name} onChange={(e) => change(at, { ...ramp(), name: e.currentTarget.value.toLowerCase().replace(/[^a-z_-]+/g, "") || ramp().name })} />
              <span class="tones">
                <For each={ramp().colors} keyed={false}>
                  {(hex, tone) => (
                    <input type="color" value={hex()} aria-label={`${ramp().name}${tone} ${hex()}`} title={`${ramp().name}${tone} ${hex()}`}
                      onChange={(e) => change(at, { ...ramp(), colors: ramp().colors.map((c, i) => (i === tone ? e.currentTarget.value : c)) })} />
                  )}
                </For>
                <IconButton icon="plus" label={`Add a tone to ${ramp().name}`} onClick={() => change(at, { ...ramp(), colors: [...ramp().colors, ramp().colors.at(-1) ?? "#ffffff"] })} />
              </span>
              <input class="ramp-use" aria-label={`What ${ramp().name} is for`} placeholder="Used for" value={ramp().use ?? ""} onChange={(e) => change(at, { ...ramp(), use: e.currentTarget.value })} />
              <IconButton icon="trash" label={`Remove ${ramp().name}`} onClick={() => change(at, ramp().colors.length > 1 && !confirmTwice(`${at}${ramp().name}`) ? ramp() : undefined)} />
            </li>
          )}
        </For>
      </ul>
      <Show when={adding()}>
        <Dialog title="Import a palette" onClose={() => setAdding(false)} footer={<><button type="button" disabled={!text().trim()} onClick={() => read(false)}>Add to it</button><button type="button" class="primary" disabled={!text().trim()} onClick={() => read(true)}>Replace</button></>}>
          <Field label="Colours" hint="A Lospec link or name, hex codes, GIMP or JASC files, or “name: #… #…” lines."><textarea rows={8} autofocus placeholder="https://lospec.com/palette-list/resurrect-64" value={text()} onInput={(e) => setText(e.currentTarget.value)} /></Field>
        </Dialog>
      </Show>
    </section>
  );
};

let asked = "";
/** The second press within a few seconds means it. */
const confirmTwice = (what: string): boolean => {
  if (asked === what) { asked = ""; return true; }
  asked = what;
  toast("Press again to remove it");
  setTimeout(() => { if (asked === what) asked = ""; }, 4000);
  return false;
};

const References = () => {
  const [over, setOver] = createSignal(false);
  const change = (r: Reference, what: Partial<Reference>) => void attempt(async () => {
    const saved = await patch<Reference>(`/references/${r.id}`, what);
    setState((s) => { s.references = s.references.map((x) => (x.id === r.id ? saved : x)); });
  });
  return (
    <section class={["stack drop", { over: over() }]}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void addReferences(e.dataTransfer?.files ?? []); }}
      onPaste={(e) => void addReferences(e.clipboardData?.files ?? [])}>
      <div class="row wrap"><h2>References</h2><span class="spacer" /><FileButton label="Add pictures" onFiles={(f) => void addReferences(f)} /></div>
      <p class="muted">Pictures a model looks at while drawing. Sprites you mark as examples in the library are shown to it too.</p>
      <ul class="reference-list">
        <For each={state.references} keyed={(r) => r.id}>
          {(r) => (
            <li>
              <img src={`/api/references/${r().id}/png`} alt="" loading="lazy" />
              <div class="stack tight">
                <input aria-label="Name" value={r().name} onChange={(e) => change(r(), { name: e.currentTarget.value })} />
                <input aria-label="What to learn from it" placeholder="What to learn from it" value={r().note} onChange={(e) => change(r(), { note: e.currentTarget.value })} />
                <span class="row"><Check checked={r().always} onChange={(always) => change(r(), { always })}>Always show</Check><span class="spacer" />
                  <IconButton icon="trash" label={`Remove ${r().name}`} onClick={() => { const { id } = r(); if (confirmTwice(id)) void attempt(async () => { await del(`/references/${id}`); setState((s) => { s.references = s.references.filter((x) => x.id !== id); }); }); }} /></span>
              </div>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
};

export const Look = () => {
  const [deleting, setDeleting] = createSignal(false);
  const [rule, setRule] = createSignal("");
  return (
    <Show when={project()}>
      {(p) => (
        <main class="page narrow look">
          <div class="toolbar"><h1>Look</h1></div>
          <p class="muted">Every drawing request carries this, so everything comes out as one game.</p>
          <section class="stack">
            <Field label="Project"><input value={p().name} onChange={(e) => void save({ name: e.currentTarget.value })} /></Field>
            <Field label="Style"><textarea rows={8} value={p().style} onChange={(e) => void save({ style: e.currentTarget.value })} /></Field>
            <div class="field">
              <span class="field-label">Standing remarks</span>
              <ul class="rules">
                <For each={p().rules} keyed={false}>
                  {(r, i) => <li><textarea class="fit" rows={1} aria-label={`Remark ${i + 1}`} value={r()} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} onChange={(e) => void save({ rules: p().rules.map((x, n) => (n === i ? e.currentTarget.value : x)) })} /><IconButton icon="close" label="Remove remark" onClick={() => void save({ rules: p().rules.filter((_, n) => n !== i) })} /></li>}
                </For>
              </ul>
              <form class="row" onSubmit={(e) => { e.preventDefault(); if (rule().trim()) void save({ rules: [...p().rules, rule()] }).then(() => setRule("")); }}>
                <input class="grow" placeholder="Hair is never pure black" value={rule()} onInput={(e) => setRule(e.currentTarget.value)} /><button type="submit" disabled={!rule().trim()}>Add</button>
              </form>
            </div>
            <div class="pair">
              <Field label="Block size" hint="Pixels per block of the world"><NumberInput min={0} max={256} value={p().tile} suffix="px" onChange={(tile) => void save({ tile })} /></Field>
              <Field label="Height of a person" hint="With outline; 0 when there are none"><NumberInput min={0} max={256} value={p().figure} suffix="px" onChange={(figure) => void save({ figure })} /></Field>
            </div>
          </section>
          <PaletteEditor project={p()} />
          <References />
          <section class="stack">
            <h2>Export folder</h2>
            <Field label="Folder on this computer" hint="“Write to folder” puts files here."><input value={p().exportDir} placeholder="C:\games\mine\assets" onChange={(e) => void save({ exportDir: e.currentTarget.value })} /></Field>
          </section>
          <section class="row"><button type="button" class="danger" onClick={() => setDeleting(true)}>Delete project</button></section>
          <Show when={deleting()}>
            <Dialog title={`Delete ${p().name}?`} onClose={() => setDeleting(false)} footer={<button type="button" class="danger filled" onClick={() => void attempt(async () => {
              const { projects } = await del<{ projects: Project[] }>(`/projects/${p().id}`);
              setDeleting(false);
              setState((s) => { s.projects = projects; });
              await openProject(projects[0].id);
              location.hash = "#/";
            })}>Delete {plural(Object.keys(state.sprites).length, "sprite")}</button>}>
              <p>All its sprites, takes and references are removed. This can't be undone. Export first if you want to keep them.</p>
            </Dialog>
          </Show>
        </main>
      )}
    </Show>
  );
};
