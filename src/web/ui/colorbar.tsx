/** The palette at the left, with the two colours in the hand. */
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { SpriteDoc } from "../../shared/doc.ts";
import { nameOfColor, normalizeHex, paletteColors } from "../../shared/palette.ts";
import { recolorDialog } from "../commands.tsx";
import type { Session } from "../session.ts";
import { lookFor, toast } from "../state.ts";
import { IconButton } from "./parts.tsx";
import { menuAt } from "./popup.tsx";
import { set, ui } from "./tools.ts";

export const nameOf = (hex: string, sprite?: string) => (hex ? (nameOfColor(lookFor(sprite)?.palette ?? [], hex) ?? hex) : "clear");

/** How much of each colour is in a drawing; counted once per picture. */
const tallies = new WeakMap<Uint8Array, Uint32Array>();
const usedIn = (doc: SpriteDoc) => {
  const total = new Float64Array(256);
  for (const f of doc.frames) for (const c of f.cels) {
    let t = tallies.get(c);
    if (!t) { t = new Uint32Array(256); for (const v of c) t[v]++; tallies.set(c, t); }
    for (let i = 1; i < 256; i++) total[i] += t[i];
  }
  return doc.colors.map((hex, i) => ({ hex, n: total[i + 1] })).filter((c) => c.n).sort((a, b) => b.n - a.n);
};

export const ColorBar = (props: { session: Session }) => {
  const s = untrack(() => props.session);
  const [hex, setHex] = createSignal("");
  const used = createMemo(() => { const d = s.editor.shown(); return d ? usedIn(d) : []; });
  const look = () => lookFor(s.id);
  const known = createMemo(() => new Set(paletteColors(look()?.palette ?? [])));
  const Pot = (p: { hex: string; tip: string; strange?: boolean }) => (
    <button type="button" class={["pot", { on: p.hex === ui.color, second: p.hex === ui.back, strange: !!p.strange }]} style={{ background: p.hex }} title={p.tip} aria-label={p.tip}
      onClick={() => set({ color: p.hex })} onContextMenu={(e) => menuAt(e, [
        { label: "Draw with it (left button)", run: () => set({ color: p.hex }) }, { label: "Draw with it (right button)", run: () => set({ back: p.hex }) }, "-",
        { label: "Replace it in this sprite…", run: () => recolorDialog(s, p.hex), off: !s.editor.doc()?.colors.includes(p.hex) || !!s.editor.peek() },
      ])} />
  );
  return (
    <aside class="colorbar" aria-label="Colours">
      <div class="ramps-scroll">
        <For each={look()?.palette ?? []}>
          {(r) => <div class="ramp" title={r.use ? `${r.name}: ${r.use}` : r.name}><span>{r.name}</span><div class="pots"><For each={r.colors}>{(c, i) => <Pot hex={c} tip={`${r.name}${i()}`} />}</For></div></div>}
        </For>
        <div class="ramp"><span>In this sprite</span><div class="pots"><For each={used()} keyed={(c) => c.hex}>{(c) => <Pot hex={c().hex} strange={known().size > 0 && !known().has(c().hex)} tip={`${nameOf(c().hex, s.id)}, ${c().n} pixels${known().has(c().hex) ? "" : ", not in the palette"}`} />}</For></div></div>
      </div>
      <Show when={!look()?.lock}>
        <form class="row" onSubmit={(ev) => { ev.preventDefault(); const c = normalizeHex(hex()); if (c) { set({ color: c }); setHex(""); } else toast("Write a colour like #7a3b2e"); }}>
          <input type="color" aria-label="Any colour" value={ui.color || "#000000"} onInput={(ev) => set({ color: ev.currentTarget.value })} /><input class="grow" aria-label="Hex colour" placeholder="#7a3b2e" value={hex()} onInput={(ev) => setHex(ev.currentTarget.value)} />
        </form>
      </Show>
      <div class="hands">
        <button type="button" class={["held", { clear: !ui.color }]} style={{ background: ui.color || undefined }} title="Left button" aria-label={`Left button: ${nameOf(ui.color)}`} onClick={() => set({ color: "" })} />
        <button type="button" class={["held", { clear: !ui.back }]} style={{ background: ui.back || undefined }} title="Right button. Click for clear." aria-label={`Right button: ${nameOf(ui.back)}`} onClick={() => set({ back: "" })} />
        <span class="stack tight grow"><span>{nameOf(ui.color, s.id)}</span><span class="muted">{nameOf(ui.back, s.id)}</span></span>
        <IconButton icon="swap" label="Swap (X)" onClick={() => set({ color: ui.back, back: ui.color })} />
      </div>
    </aside>
  );
};
