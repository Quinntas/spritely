/** What the desktop app adds. In a browser there is none of it. */
export interface Desktop {
  chooseFolder: (now: string) => Promise<string | undefined>;
  dataFolder: () => Promise<void>;
  onLeaving: (save: () => Promise<unknown>) => void;
}
export const desktop = (globalThis as { spritelyDesktop?: Desktop }).spritelyDesktop;
