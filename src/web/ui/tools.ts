/** What stays in the hand when one goes from sprite to sprite: tool, colours, and how things are shown. */
import { createStore, flush } from "solid-js";

export type Tool = "pencil" | "eraser" | "pick" | "fill" | "line" | "rect" | "ellipse" | "select" | "lasso" | "wand" | "move" | "hand" | "zoom" | "anchor";
export type Backdrop = "checker" | "dark" | "light" | "sky";
export type DockTab = "ask" | "takes" | "checks";
/** Tools that choose pixels. */
export const SELECTS: readonly Tool[] = ["select", "lasso", "wand"];

const START = {
  tool: "pencil" as Tool,
  /** The left button draws the first, the right button the second; "" is clear. */
  color: "", back: "",
  brush: 1, perfect: true, filled: false, joined: true, mirrorX: false, mirrorY: false, anchor: "hand",
  onion: false, grid: true, guides: false, repeat: false, backdrop: "checker" as Backdrop,
  timeline: true, thumbs: true, preview: true, dock: true, dockTab: "ask" as DockTab, colors: true,
};
export type Settings = typeof START;

const read = (): Settings => {
  try {
    const saved = JSON.parse(localStorage.getItem("workspace") ?? "{}");
    return Object.assign({ ...START }, Object.fromEntries(Object.entries(saved).filter(([k, v]) => k in START && typeof v === typeof START[k as keyof Settings])));
  } catch { return { ...START }; }
};
const phone = matchMedia("(max-width: 800px)");
/** On a phone the side panels open over the drawing, so they start closed. */
export const narrow = () => phone.matches;
const [ui, setUi] = createStore<Settings>({ ...read(), ...(phone.matches ? { dock: false, colors: false, preview: false } : {}) });
export { ui };

export const set = (what: Partial<Settings>): void => {
  setUi((s) => { Object.assign(s, what); });
  flush();
  if (!phone.matches) localStorage.setItem("workspace", JSON.stringify(ui));
};
type Switch = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];
export const toggle = (key: Switch): void => {
  /* over the drawing there is room for one of them */
  if (phone.matches && !ui[key] && (key === "dock" || key === "colors")) set({ dock: false, colors: false });
  set({ [key]: !ui[key] });
};
export const openDock = (tab: DockTab): void => set({ dockTab: tab, dock: true, ...(phone.matches ? { colors: false } : {}) });
