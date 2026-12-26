/** One server per data folder: two would both work off the queue. */
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { DATA_DIR } from "./db.ts";

export const TAKEN = 75;
/** Held until the process ends, however it ends. */
export const lockData = (): void => {
  const file = new Database(join(DATA_DIR, "server.lock"), { create: true });
  try {
    file.run("pragma locking_mode = exclusive");
    file.run("begin exclusive");
  } catch {
    console.error(`Another Spritely is using ${DATA_DIR}. Close it first.`);
    process.exit(TAKEN);
  }
  held = file;
};
/* kept so that it isn't collected, which would let go of it */
export let held: Database | undefined;
