/** Server that restarts on changes, and Vite in front of it. Open http://127.0.0.1:4401 */
const run = (cmd: string[]) => Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"] });
const children = [run(["bun", "--watch", "src/server/main.ts"]), run(["bunx", "vite"])];
const end = () => { for (const c of children) c.kill(); };
process.on("SIGINT", end);
process.on("SIGTERM", end);
await Promise.race(children.map((c) => c.exited));
end();
export {};
