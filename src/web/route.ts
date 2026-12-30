import { createSignal } from "solid-js";

export type Page = "sprites" | "look" | "files" | "queue" | "models" | "sprite";
export interface Route { page: Page; id: string }

const read = (): Route => {
  const [page, id = ""] = location.hash.replace(/^#\/?/, "").split("/");
  if (page === "s" && id) return { page: "sprite", id };
  if (page === "files") return { page: "files", id: decodeURIComponent(id) };
  return { page: (["look", "queue", "models"].includes(page) ? page : "sprites") as Page, id: "" };
};
export const [route, setRoute] = createSignal<Route>(read(), { equals: (a, b) => a.page === b.page && a.id === b.id });
addEventListener("hashchange", () => setRoute(read()));
export const go = (hash: string): void => { location.hash = hash; setRoute(read()); };
