/** Menus that open under the menu bar or at the pointer. */
import { createEffect, createSignal, flush, For, Show } from "solid-js";

export interface Command { label: string; keys?: string; run: () => void; off?: boolean; on?: boolean }
export type Entry = Command | "-" | { title: string };
export interface Menu { label: string; items: Entry[] }

export interface Popup { x: number; y: number; items: Entry[]; from?: string }
export const [popup, setPopup] = createSignal<Popup | undefined>(undefined);
export const closePopup = () => { if (popup()) { setPopup(undefined); flush(); } };
/** A menu where the pointer is. */
export const menuAt = (e: MouseEvent, items: Entry[]) => { e.preventDefault(); setPopup({ x: e.clientX, y: e.clientY, items }); };

const keyName = (keys: string) => keys.replace("Left", "←").replace("Right", "→").replace("Up", "↑").replace("Down", "↓");

export const PopupHost = () => {
  let el!: HTMLDivElement;
  createEffect(popup, (p) => {
    if (!p) return;
    const before = document.activeElement as HTMLElement | null;
    /* stay inside the window */
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(p.x, innerWidth - r.width - 2))}px`;
    el.style.top = `${Math.max(0, Math.min(p.y, innerHeight - r.height - 2))}px`;
    const items = () => [...el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    el.focus();
    const down = (e: PointerEvent) => { if (!el.contains(e.target as Node) && !(e.target as Element).closest?.(".menus, .project")) closePopup(); };
    const key = (e: KeyboardEvent) => {
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "Escape") closePopup();
      else if (e.key === "ArrowDown") list[(at + 1) % list.length]?.focus();
      else if (e.key === "ArrowUp") list[(at <= 0 ? list.length : at) - 1]?.focus();
      else if (e.key === "Enter" || e.key === " ") { if (at < 0) return; list[at].click(); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { if (!p.from) return; dispatchEvent(new CustomEvent("menu-step", { detail: e.key === "ArrowLeft" ? -1 : 1 })); }
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    return () => { removeEventListener("pointerdown", down, true); removeEventListener("keydown", key, true); if (el.contains(document.activeElement) || document.activeElement === document.body) before?.focus?.({ preventScroll: true }); };
  });
  return (
    <Show when={popup()} keyed>
      {(p) => (
        <div class="popup" role="menu" tabindex="-1" ref={(d) => { el = d; }} style={{ left: `${p.x}px`, top: `${p.y}px` }} onContextMenu={(e) => e.preventDefault()}>
          <For each={p.items}>
            {(i) => (i === "-" ? <hr /> : "title" in i ? <strong>{i.title}</strong> : (
              <button type="button" role={i.on === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={i.on === undefined ? undefined : i.on ? "true" : "false"} disabled={i.off} onClick={() => { closePopup(); i.run(); }}>
                <span class="tick">{i.on ? "✓" : ""}</span><span class="grow">{i.label}</span><Show when={i.keys}>{(k) => <kbd>{keyName(k())}</kbd>}</Show>
              </button>
            ))}
          </For>
        </div>
      )}
    </Show>
  );
};
