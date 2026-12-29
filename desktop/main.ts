/** The desktop app: runs the same server as `bun start`, on a port of its own, and shows its page in a window. */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, Menu, screen, shell } from "electron";

const HOST = "127.0.0.1";
/* always the same one when it is free: the page keeps open tabs and unsent remarks under its address */
const PORTS = [4410, 4411, 4412, 4413, 0];
/** How the server says that another one has the folder; see src/server/lock.ts. */
const TAKEN = 75;

const packed = app.isPackaged;
/* not __dirname: the bundler would write the folder it was built in */
const here = join(app.getAppPath(), "build/app");
const root = resolve(app.getAppPath(), "..");
const settingsFile = join(app.getPath("userData"), "settings.json");

interface Settings { data?: string; bounds?: Electron.Rectangle; maximized?: boolean }
const settings: Settings = (() => { try { return JSON.parse(readFileSync(settingsFile, "utf8")) as Settings; } catch { return {}; } })();
const keep = (more: Settings): void => {
  Object.assign(settings, more);
  mkdirSync(app.getPath("userData"), { recursive: true });
  writeFileSync(`${settingsFile}.new`, JSON.stringify(settings, null, 2));
  renameSync(`${settingsFile}.new`, settingsFile);
};
const ownData = (): string => join(app.getPath("userData"), "data");
const dataDir = (): string => process.env.SPRITELY_DATA ?? settings.data ?? ownData();

/* ---- the server ---- */

let server: ChildProcess | undefined;
let base = "";
let leaving = false;

const freePort = async (): Promise<number> => {
  for (const port of PORTS) {
    const found = await new Promise<number>((done) => {
      const probe = createServer();
      probe.once("error", () => done(0));
      probe.listen(port, HOST, () => { const at = probe.address(); probe.close(() => done(typeof at === "object" && at ? at.port : 0)); });
    });
    if (found) return found;
  }
  throw new Error("No free port on this computer");
};

const startServer = async (): Promise<void> => {
  const data = dataDir();
  mkdirSync(data, { recursive: true });
  const env = { ...process.env, PORT: String(await freePort()), SPRITELY_DATA: data, SPRITELY_DESKTOP: "1", SPRITELY_DIST: packed ? join(process.resourcesPath, "dist") : join(root, "dist"), SPRITELY_FORGE: packed ? join(process.resourcesPath, "forge") : join(root, "forge") };
  const [command, args] = packed ? [join(process.resourcesPath, "server", process.platform === "win32" ? "spritely-server.exe" : "spritely-server"), []] : ["bun", [join(root, "src/server/main.ts")]];
  /* the server stops when its input closes, so it never outlives this program */
  const child = spawn(command, args, { env, cwd: data, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  await new Promise<void>((ready, failed) => {
    let said = "", wrong = "";
    child.stdout!.on("data", (d) => { said += d; const url = /ready at (http:\S+)/.exec(said); if (url) { base = url[1]; said = ""; ready(); } });
    child.stderr!.on("data", (d) => { wrong = (wrong + d).slice(-2000); });
    child.once("error", failed);
    child.once("exit", (code) => failed(code === TAKEN ? new Taken() : new Error(wrong.trim() || `The server stopped (${code})`)));
  });
  server = child;
  child.once("exit", () => {
    if (server !== child || leaving) return;
    server = undefined;
    void open(new Error("Spritely's server stopped unexpectedly. Your sprites are saved."));
  });
};
class Taken extends Error { constructor() { super("Another Spritely is using this folder. Close it first."); } }

const stopServer = async (): Promise<void> => {
  const child = server;
  server = undefined;
  if (!child || child.exitCode !== null) return;
  await new Promise<void>((done) => {
    const late = setTimeout(() => child.kill(), 4000);
    child.once("exit", () => { clearTimeout(late); done(); });
    child.stdin!.end();
  });
};

/* ---- the window ---- */

let window: BrowserWindow | undefined;

/** Lets the page write down what was drawn last. */
const saved = (): Promise<void> => new Promise((done) => {
  if (!window || window.isDestroyed() || !base || !window.webContents.getURL().startsWith(`${base}/`)) return done();
  const late = setTimeout(done, 3000);
  ipcMain.once("saved", () => { clearTimeout(late); done(); });
  window.webContents.send("leaving");
});

const quit = async (): Promise<void> => {
  if (leaving) return;
  leaving = true;
  if (window && !window.isDestroyed()) keep({ bounds: window.getNormalBounds(), maximized: window.isMaximized() });
  await saved();
  await stopServer();
  app.exit(0);
};

/** Where the window was, unless that screen is gone. */
const lastBounds = (): Electron.Rectangle | undefined => {
  const b = settings.bounds;
  return b && screen.getAllDisplays().some(({ workArea: w }) => b.x + b.width > w.x + 80 && b.x < w.x + w.width - 80 && b.y >= w.y - 10 && b.y < w.y + w.height - 80) ? b : undefined;
};

const createWindow = (): BrowserWindow => {
  const made = new BrowserWindow({
    width: 1440, height: 900, ...lastBounds(), minWidth: 360, minHeight: 480, show: false, backgroundColor: "#2b2b2b", title: "Spritely",
    ...(process.platform === "linux" ? { icon: join(here, "icon.png") } : {}),
    webPreferences: { preload: join(here, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  /* the test of the packed app runs without disturbing anybody */
  if (!process.env.SPRITELY_HIDDEN) made.once("ready-to-show", () => { if (settings.maximized) made.maximize(); made.show(); });
  made.on("close", (event) => { if (!leaving) { event.preventDefault(); void quit(); } });
  const web = made.webContents;
  /* sign-in and key pages open in the browser; this window only ever shows Spritely */
  const outside = (url: string) => { if (URL.canParse(url) && new URL(url).protocol === "https:") void shell.openExternal(url); };
  web.setWindowOpenHandler(({ url }) => { outside(url); return { action: "deny" }; });
  web.on("will-navigate", (event, url) => { if (!URL.canParse(url) || new URL(url).origin !== base) { event.preventDefault(); outside(url); } });
  web.on("will-attach-webview", (event) => event.preventDefault());
  web.session.setPermissionRequestHandler((_web, permission, answer) => answer(permission === "clipboard-sanitized-write"));
  return made;
};

/** Starts the server and shows the page; asks what to do when that fails. */
const open = async (problem?: unknown): Promise<void> => {
  for (;;) {
    if (!problem) {
      try {
        await startServer();
        window ??= createWindow();
        await window.loadURL(`${base}/`);
        return;
      } catch (error) { problem = error; await stopServer(); }
    }
    const { response } = await dialog.showMessageBox({
      type: "warning", title: "Spritely", message: problem instanceof Error ? problem.message : String(problem), detail: `Data folder: ${dataDir()}`,
      buttons: ["Try again", "Use another folder…", "Quit"], defaultId: 0, cancelId: 2, noLink: true,
    });
    if (response === 2) { leaving = true; app.exit(1); return; }
    if (response === 1) await pickData();
    problem = undefined;
  }
};

const pick = async (title: string, from?: string): Promise<string | undefined> => {
  const options: Electron.OpenDialogOptions = { title, ...(from && existsSync(from) ? { defaultPath: from } : {}), properties: ["openDirectory", "createDirectory"] };
  const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  return canceled ? undefined : filePaths[0];
};
const pickData = async (): Promise<boolean> => {
  let dir = await pick("Folder with Spritely's data", dataDir());
  if (!dir) return false;
  /* the folder of the program was meant when its data lies one step further in */
  if (!existsSync(join(dir, "spritely.db")) && existsSync(join(dir, "data", "spritely.db"))) dir = join(dir, "data");
  if (resolve(dir) === resolve(dataDir())) return false;
  if (!existsSync(join(dir, "spritely.db"))) {
    const { response } = await dialog.showMessageBox({ type: "question", title: "Spritely", message: "There are no sprites in this folder yet. Start a new collection there?", detail: `${dir}\n\nWhat you have now stays where it is.`, buttons: ["Start there", "Cancel"], defaultId: 0, cancelId: 1, noLink: true });
    if (response) return false;
  }
  keep({ data: dir });
  return true;
};

const own = (event: IpcMainInvokeEvent): boolean => event.senderFrame !== null && event.senderFrame === window?.webContents.mainFrame && new URL(event.senderFrame.url).origin === base;
ipcMain.handle("choose-folder", (event, now: string) => (own(event) ? pick("Folder to write into", now) : undefined));
ipcMain.handle("data-folder", async (event) => {
  if (!own(event) || !window) return;
  const { response } = await dialog.showMessageBox(window, {
    title: "Data folder", message: "Your sprites and accounts are in this folder:", detail: `${dataDir()}\n\nCopy it for a backup. Give it to nobody: it holds your saved keys.`,
    buttons: ["Open it", "Use another folder…", "Close"], defaultId: 2, cancelId: 2, noLink: true,
  });
  if (response === 0) void shell.openPath(dataDir());
  if (response !== 1 || !(await pickData())) return;
  await saved();
  await stopServer();
  void open();
});

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.on("before-quit", (event) => { if (!leaving) { event.preventDefault(); void quit(); } });
  /* the page has its own menu bar; only macOS needs one for its usual keys */
  Menu.setApplicationMenu(process.platform === "darwin" ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null);
  void app.whenReady().then(() => open());
}
