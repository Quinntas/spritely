/** What the page may ask of the desktop app, and nothing else. */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("spritelyDesktop", {
  chooseFolder: (now: string): Promise<string | undefined> => ipcRenderer.invoke("choose-folder", String(now)),
  dataFolder: (): Promise<void> => ipcRenderer.invoke("data-folder"),
  onLeaving: (save: () => Promise<unknown>): void => { ipcRenderer.on("leaving", () => void save().catch(() => {}).then(() => ipcRenderer.send("saved"))); },
});
