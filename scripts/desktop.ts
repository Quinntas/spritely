/**
 * The desktop app.
 *   bun scripts/desktop.ts run                        from the sources
 *   bun scripts/desktop.ts build [--arch x64,arm64]   an installer for this system, in desktop/release
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { version } from "../package.json";

const root = resolve(import.meta.dir, "..");
const desktop = join(root, "desktop");
const [mode, ...rest] = process.argv.slice(2);
const system = ({ win32: "win", darwin: "mac", linux: "linux" } as Record<string, string>)[process.platform];
if (!system || (mode !== "run" && mode !== "build")) { console.error("Usage: bun scripts/desktop.ts run | build [--arch x64,arm64]"); process.exit(1); }

const run = async (cmd: string[], cwd = root) => {
  const code = await Bun.spawn(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exited;
  if (code) { console.error(`${cmd.slice(0, 3).join(" ")} failed (${code})`); process.exit(code); }
};
const bun = process.execPath;

if (!existsSync(join(desktop, "node_modules/electron"))) await run([bun, "install", "--frozen-lockfile"], desktop);
await run([bun, "run", "build"]);
const app = join(desktop, "build/app");
rmSync(join(desktop, "build"), { recursive: true, force: true });
mkdirSync(app, { recursive: true });
for (const name of ["main", "preload"]) await run([bun, "build", `desktop/${name}.ts`, "--target=node", "--format=cjs", "--external", "electron", "--outfile", join(app, `${name}.cjs`)]);
copyFileSync(join(desktop, "icon.png"), join(app, "icon.png"));

if (mode === "run") await run([bun, "x", "electron", "."], desktop);
else {
  const arches = (rest[rest.indexOf("--arch") + 1] && rest.includes("--arch") ? rest[rest.indexOf("--arch") + 1] : process.arch).split(",");
  for (const arch of arches) {
    /* baseline: also runs on processors without AVX2 */
    const target = `bun-${{ win: "windows", mac: "darwin", linux: "linux" }[system]}-${arch}${arch === "x64" ? "-baseline" : ""}`;
    await run([
      bun, "build", "--compile", "--minify", "--sourcemap=none", `--target=${target}`, "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
      ...(system === "win" ? ["--windows-hide-console", "--windows-title=Spritely", "--windows-description=Spritely server"] : []),
      "src/server/main.ts", "--outfile", join(desktop, `build/server/${system}-${arch}/spritely-server`),
    ]);
  }
  rmSync(join(desktop, "release"), { recursive: true, force: true });
  await run([bun, "x", "electron-builder", `--${system}`, ...arches.map((a) => `--${a}`), "--publish", "never", `-c.extraMetadata.version=${version}`], desktop);
}
