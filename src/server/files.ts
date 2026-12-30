/** The project's own folder on this computer: looking into it, and nowhere else. */
import { existsSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isFullPath, tidyFolder } from "../shared/places.ts";
import type { FileList, FolderList, Project } from "../shared/types.ts";

const PICTURES: Record<string, string> = {
  ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".bmp": "image/bmp", ".avif": "image/avif", ".svg": "image/svg+xml",
};
const MOST = 2000;
const TEXT = 64 * 1024;

const compare = new Intl.Collator(undefined, { numeric: true }).compare;
const isFolder = async (path: string): Promise<boolean> => stat(path).then((s) => s.isDirectory(), () => false);
/** The way from one folder to something inside it, or undefined when it lies elsewhere. */
const within = (folder: string, path: string): string | undefined => {
  const way = relative(folder, path);
  return way === ".." || way.startsWith(`..${sep}`) || isAbsolute(way) ? undefined : way;
};

/** A path in the project's folder, followed to where it really leads; links that leave it are refused. */
const inside = async (project: Project, path: string): Promise<string> => {
  if (!project.folder) throw new Error("Choose the project's folder first");
  const root = await realpath(project.folder).catch(() => { throw new Error(`${project.folder} isn't there any more`); });
  const wanted = resolve(root, path);
  if (isFullPath(path) || within(root, wanted) === undefined) throw new Error("That is outside the project's folder");
  const real = await realpath(wanted).catch(() => { throw new Error(`${path || project.folder} isn't there any more`); });
  if (within(root, real) === undefined) throw new Error("That is outside the project's folder");
  return real;
};

export const listFiles = async (project: Project, path: string): Promise<FileList> => {
  const at = await inside(project, path);
  if (!(await isFolder(at))) throw new Error(`${path} is not a folder`);
  const all = await readdir(at);
  const seen = all.filter((n) => !n.startsWith(".")).sort(compare);
  const out: FileList = { path: tidyFolder(path), folders: [], files: [], hidden: all.length - seen.length, more: Math.max(0, seen.length - MOST) };
  const found = await Promise.all(seen.slice(0, MOST).map(async (name) => ({ name, is: await stat(join(at, name)).catch(() => undefined) })));
  for (const { name, is } of found) {
    if (is?.isDirectory()) out.folders.push({ name });
    else if (is?.isFile()) out.files.push({ name, size: is.size, at: is.mtimeMs, picture: extname(name).toLowerCase() in PICTURES });
  }
  return out;
};

/** A picture, or the data that belongs to a sheet. */
export const wholeFile = async (project: Project, path: string): Promise<Response> => {
  const at = await inside(project, path);
  const type = { ...PICTURES, ".json": "application/json" }[extname(at).toLowerCase()];
  if (!type || !(await stat(at)).isFile()) throw new Error("That is neither a picture nor sheet data");
  /* an SVG can hold a program; as a page of its own it may do nothing */
  return new Response(Bun.file(at), { headers: { "content-type": type, "cache-control": "no-cache", "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" } });
};

/** The beginning of a text file; `text` is missing when it isn't one. */
export const textFile = async (project: Project, path: string): Promise<{ text?: string; cut: boolean }> => {
  const at = await inside(project, path);
  const file = Bun.file(at);
  const bytes = new Uint8Array(await file.slice(0, TEXT).arrayBuffer());
  return bytes.includes(0) ? { cut: false } : { text: new TextDecoder().decode(bytes), cut: file.size > TEXT };
};

/** Folders of the computer. Without a path: where one can start. */
export const listFolders = async (path: string): Promise<FolderList> => {
  if (!path) {
    const drives = process.platform === "win32" ? [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`).filter((d) => existsSync(d)) : ["/"];
    return { path: "", folders: [{ name: "Home", path: homedir() }, ...drives.map((d) => ({ name: d, path: d }))] };
  }
  /* what doesn't exist yet opens at the nearest folder that does */
  let at = isAbsolute(path) ? resolve(path) : homedir();
  while (!(await isFolder(at)) && dirname(at) !== at) at = dirname(at);
  const entries = await readdir(at, { withFileTypes: true }).catch(() => { throw new Error(`${at} can't be opened`); });
  const folders = await Promise.all(entries.filter((e) => !e.name.startsWith(".") && !e.name.startsWith("$")).map(async (e) => (e.isDirectory() || (e.isSymbolicLink() && (await isFolder(join(at, e.name)))) ? [{ name: e.name, path: join(at, e.name) }] : [])));
  return { path: at, parent: dirname(at) === at ? "" : dirname(at), folders: folders.flat().sort((a, b) => compare(a.name, b.name)) };
};

/** Checks the paths of a project and writes those inside its folder relative to it. */
export const settle = async (project: Project, before?: Project): Promise<Project> => {
  let { folder } = project;
  if (folder && folder !== before?.folder) {
    if (!isAbsolute(folder)) throw new Error("Give the project's folder as a full path, such as C:\\games\\mine");
    folder = resolve(folder);
    if (!(await isFolder(folder))) throw new Error(`There is no folder at ${folder}`);
  }
  const short = (dir: string): string => {
    if (!dir) return "";
    /* without a folder to start from, the full path is all that is left */
    const full = isAbsolute(dir) ? resolve(dir) : folder ? resolve(folder, dir) : before?.folder ? resolve(before.folder, dir) : "";
    if (!full) throw new Error("Give the export path in full, such as C:\\games\\mine\\assets, or choose the project's folder first");
    const way = folder ? within(folder, full) : undefined;
    return way === undefined ? full : way.split(sep).join("/") || ".";
  };
  const exportDirs = Object.fromEntries(Object.entries(project.exportDirs).flatMap(([name, dir]) => { const to = short(dir.trim()); return tidyFolder(name) && to ? [[tidyFolder(name), to]] : []; }));
  return { ...project, folder, exportDir: short(project.exportDir), exportDirs };
};
