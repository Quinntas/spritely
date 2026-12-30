/** Where a project's sprites go on this computer. Paths inside the project's folder are kept relative to it, so a game can move. */
import type { Project } from "./types.ts";

type Placed = Pick<Project, "folder" | "exportDir" | "exportDirs">;

const parts = (path: string): string[] => path.split(/[\\/]+/).filter(Boolean);
export const tidyFolder = (folder: string): string => parts(folder).join("/");
export const isFullPath = (path: string): boolean => /^([a-z]:[\\/]|[\\/])/i.test(path);

export interface Destination {
  /** The library folder that has a path of its own, or "" when the project's counts. */
  by: string;
  /** As it was set: relative to the project's folder, or a full path. Empty when none was. */
  dir: string;
  /** What of the library folder is kept below it. */
  rest: string;
}
/** The nearest library folder with a path of its own decides, then the project. */
export const destinationOf = (project: Placed, folder: string): Destination => {
  const all = parts(folder);
  for (let n = all.length; n > 0; n--) {
    const by = all.slice(0, n).join("/");
    if (project.exportDirs[by]) return { by, dir: project.exportDirs[by], rest: all.slice(n).join("/") };
  }
  return { by: "", dir: project.exportDir, rest: all.join("/") };
};

/** Puts paths together the way the project's own folder is written. */
export const joinPath = (base: string, ...more: string[]): string => {
  const mark = base.includes("\\") ? "\\" : "/";
  const rest = more.flatMap(parts).filter((p) => p !== ".");
  return rest.length ? `${base.replace(/[\\/]+$/, "")}${mark}${rest.join(mark)}` : base;
};
/** The full path of something that was set, or "" when it can't be told. */
export const fullPath = (project: Placed, dir: string): string => (!dir ? "" : isFullPath(dir) ? dir : project.folder ? joinPath(project.folder, dir) : "");
/** The last part of a path, which is what a folder is called. */
export const lastPart = (path: string): string => parts(path).at(-1) ?? path;
