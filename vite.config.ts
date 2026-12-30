import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

const api = process.env.SPRITELY_API ?? "http://127.0.0.1:4400";

export default defineConfig({
  root: "src/web",
  plugins: [solid()],
  build: { outDir: "../../dist", emptyOutDir: true, target: "esnext" },
  server: { host: "127.0.0.1", port: 4401, strictPort: true, proxy: { "^/api/": { target: api }, "^/mcp$": { target: api } } },
});
