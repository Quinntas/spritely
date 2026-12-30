/**
 * For agents that can only start a program: the same tools as at /mcp, over standard input and output.
 *   bun scripts/mcp.ts
 * Spritely has to be running, in the browser version or as the desktop app; SPRITELY_URL says where, when it isn't found.
 */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { version } from "../package.json";
import { agentTools, type Send } from "../src/server/mcp.ts";

/* those of `bun start` and of the desktop app */
const PLACES = process.env.SPRITELY_URL ? [process.env.SPRITELY_URL.replace(/\/+$/, "")] : [4400, 4410, 4411, 4412, 4413].map((port) => `http://127.0.0.1:${port}`);
let base: string | undefined;
const find = async (): Promise<string> => {
  for (const at of PLACES) {
    const said: any = await fetch(`${at}/api/state`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => undefined);
    if (Array.isArray(said?.projects)) return at;
  }
  throw new Error("Spritely isn't running. Ask the person to open the app, or to run `bun start` in its folder, then try again.");
};
const send: Send = async (path, init) => {
  base ??= await find();
  try { return await fetch(`${base}/api${path}`, init); } catch {
    /* it was closed, or came back on another port; what was asked is not sent twice */
    base = undefined;
    throw new Error("Spritely was closed meanwhile. Look at how things stand before you ask again.");
  }
};

void serveStdio(() => agentTools(send, version));
