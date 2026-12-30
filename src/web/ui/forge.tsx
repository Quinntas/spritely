/** Sprite Forge on the Models page: the agents it can work with, what is missing, and the button that puts it to work. */
import { createSignal, For, onSettled, Show } from "solid-js";
import type { ForgeStatus } from "../../shared/types.ts";
import { get, post } from "../api.ts";
import { attempt, toast } from "../state.ts";
import { Icon } from "./parts.tsx";

const HOMES: Record<ForgeStatus["agents"][number]["id"], string> = { codex: "https://github.com/openai/codex#readme", agy: "https://antigravity.google/", claude: "https://claude.com/product/claude-code" };
const [status, setStatus] = createSignal<ForgeStatus | undefined>();
const [busy, setBusy] = createSignal(false);
/** Asking also connects Sprite Forge the first time something for it is there, and brings its list of models up to date. */
const check = async () => { setBusy(true); const found = await attempt(() => get<ForgeStatus>("/forge")); if (found) setStatus(found); setBusy(false); };

/** What of it is on this computer. */
export const ForgeNeeds = () => {
  onSettled(() => void check());
  const able = (id: string) => status()?.agents.some((a) => a.id === id && a.state === "ready");
  const rows = () => {
    const s = status();
    if (!s) return [];
    const painter = able("codex") || able("agy");
    const out = (id: string) => s.agents.find((a) => a.id === id)?.outUntil;
    const left = ["codex", "agy"].filter((id) => able(id) && !out(id));
    const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return [
      ...s.agents.map((a) => ({
        state: a.state === "ready" ? "ok" : a.state === "signed-out" ? "todo" : "none", name: a.label, home: a.state === "missing" ? HOMES[a.id] : undefined,
        text: a.state === "missing" ? "not on this computer" : a.state === "signed-out" ? `signed out: run “${a.signIn}” in a terminal`
          : !a.plan ? "signed in with a key: billed by use"
          : a.id !== "claude" ? (a.outUntil ? `has nothing left to paint with until about ${clock(a.outUntil)}` : "ready, directs and paints")
          : left.length && s.python ? `ready, directs while ${left[0] === "codex" ? "Codex" : "Antigravity"} paints` : `ready, writes the pixels itself${painter && s.python ? " until one of them can paint again" : ""}`,
      })),
      { state: s.python ? "ok" : painter ? "todo" : "none", name: "Python", text: s.python ? "ready" : "3.10 or later is needed for painting", home: s.python ? undefined : "https://www.python.org/downloads/" },
    ];
  };
  return (
    <div class="stack">
      <Show when={status()} fallback={<p class="muted">{busy() ? "Looking for Codex, Antigravity and Claude Code…" : "That could not be checked."}</p>}>
        <ul class="needs">
          <For each={rows()}>{(n) => <li class={n.state}><Icon name={n.state === "ok" ? "check" : n.state === "todo" ? "alert" : "close"} /><span><strong>{n.name}</strong> {n.text}</span><Show when={n.home}>{(href) => <a href={href()} target="_blank" rel="noreferrer">Get it</a>}</Show></li>}</For>
        </ul>
      </Show>
    </div>
  );
};

export const CheckAgain = () => <button type="button" disabled={busy()} onClick={() => void check()}>{busy() ? "Checking…" : "Check again"}</button>;

export const ForgeSetup = () => {
  const [starting, setStarting] = createSignal(false);
  const use = () => {
    setStarting(true);
    void attempt(async () => { await post("/credentials", { provider: "forge" }); toast("Sprite Forge draws from now on"); }).then(() => setStarting(false));
  };
  return (
    <Show when={!status()?.off}>
      <section class="forge" aria-labelledby="forge-title">
        <div class="row wrap"><h2 id="forge-title">Sprite Forge</h2><span class="tag accent">Best results</span></div>
        <p>An image model paints the sprite, and the painting is read back into clean pixels in your palette and size. It works with the agents you already have on this computer; one is enough.</p>
        <ForgeNeeds />
        <div class="row">
          <Show when={status()?.ready}><button type="button" class="primary" disabled={starting()} onClick={use}>Use Sprite Forge</button></Show>
          <CheckAgain />
        </div>
      </section>
    </Show>
  );
};
