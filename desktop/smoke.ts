/**
 * Starts the finished app, draws in it, closes it and looks whether the drawing was kept.
 *   node desktop/smoke.ts <path of the program> [picture to write]
 * Without a picture the window stays hidden.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";

const [program, picture] = process.argv.slice(2);
const home = mkdtempSync(join(tmpdir(), "spritely-app-"));
const start = async () => {
  const app = await _electron.launch({ executablePath: resolve(program), args: [`--user-data-dir=${home}`], env: { ...process.env, ...(picture ? {} : { SPRITELY_HIDDEN: "1" }) } as Record<string, string>, timeout: 45_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await page.waitForSelector(".menubar");
  return { app, page };
};
const check = (what: string, ok: unknown) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) throw new Error(what); };
const alive = async (base: string) => fetch(`${base}/api/state`).then((r) => r.ok, () => false);
const ended = async (base: string) => { for (let i = 0; i < 60; i++) { if (!(await alive(base))) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
const quit = async (app: Awaited<ReturnType<typeof start>>["app"]) => {
  const gone = new Promise((done) => app.once("close", done));
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => {});
  await gone;
};

try {
  const first = await start();
  const base = new URL(first.page.url()).origin;
  check(`shows the page (${base})`, base.startsWith("http://127.0.0.1:"));
  check("keeps its data under the user's own folder", existsSync(join(home, "data", "spritely.db")));
  check("the page has the bridge and nothing of Node", await first.page.evaluate(() => "spritelyDesktop" in window && !("require" in window) && !("process" in window)));
  check("brings Sprite Forge along", await first.page.evaluate(async () => !(await (await fetch("/api/forge")).json()).off));
  const id = await first.page.evaluate(async () => {
    const post = async (path: string, body: object) => (await fetch(`/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const { projects } = await (await fetch("/api/state")).json();
    return (await post("/sprites/batch", { projectId: projects[0].id, items: [{ name: "Smoke", kind: "item", w: 16, h: 16, folder: "" }] }))[0].id as string;
  });
  await first.page.evaluate((to) => { location.hash = `#/s/${to}`; }, id);
  await first.page.waitForSelector(".number-cell");
  const box = (await first.page.locator(".canvas canvas").boundingBox())!;
  await first.page.keyboard.press("b");
  await first.page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2);
  await first.page.mouse.down();
  await first.page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
  await first.page.mouse.up();
  if (picture) await first.page.screenshot({ path: picture });
  /* closed at once, before it saves by itself */
  await quit(first.app);
  check("its server ends with it", await ended(base));

  const second = await start();
  const doc = await second.page.evaluate(async (which) => (await (await fetch(`/api/sprites/${which}`)).json()).doc, id);
  check("what was drawn last is there again", doc.colors.length > 0);
  check("under the same address", new URL(second.page.url()).origin === base);
  check("the open tab too", (await second.page.locator(".tabs").innerText()).includes("Smoke"));
  /* leaving for another site is refused */
  await second.page.evaluate(() => { location.href = "http://example.com/"; }).catch(() => {});
  await second.page.waitForTimeout(300);
  check("stays on its own page", second.page.url().startsWith(base));
  /* its own number: what was started may be a wrapper around it */
  process.kill(await second.app.evaluate(() => process.pid), "SIGKILL");
  check("a killed app leaves no server behind", await ended(base));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(home, { recursive: true, force: true }); } catch { /* still in use */ }
  process.exit();
}
