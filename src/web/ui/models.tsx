import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { effortsFor, type Effort, MAX_PARALLEL, PROVIDER_LABELS, PROVIDER_NOTES, PROVIDERS, type ProviderId } from "../../shared/models.ts";
import type { Credential } from "../../shared/types.ts";
import { del, patch, post } from "../api.ts";
import { desktop } from "../desktop.ts";
import { attempt, modelsOf, setState, state, toast } from "../state.ts";
import { CheckAgain, ForgeNeeds, ForgeSetup } from "./forge.tsx";
import { Dialog, Field, FORGE_TIMES, Icon, NumberInput } from "./parts.tsx";

const KEY_PAGES: Partial<Record<ProviderId, string>> = {
  openai: "https://platform.openai.com/api-keys", anthropic: "https://platform.claude.com/settings/keys", gemini: "https://aistudio.google.com/apikey",
  openrouter: "https://openrouter.ai/settings/keys", "opencode-go": "https://opencode.ai/auth",
};

const Connected = (props: { credential: Credential; onReconnect: () => void }) => {
  const [asking, setAsking] = createSignal(false);
  const [filter, setFilter] = createSignal("");
  const c = () => props.credential;
  const change = (what: object) => void attempt(() => patch(`/credentials/${c().id}`, what));
  const many = () => modelsOf(c()).length > 40;
  const list = createMemo(() => modelsOf(c()).filter((m) => !filter() || `${m.id} ${m.label}`.toLowerCase().includes(filter().toLowerCase())).slice(0, 200));
  return (
    <li class="connection">
      <div class="row wrap">
        <strong>{c().label}</strong>
        <Show when={c().isDefault}><span class="tag">Default</span></Show>
        <Show when={c().needsReconnect}><span class="tag red">Disconnected</span></Show>
        <span class="spacer" />
        <Show when={c().needsReconnect}><button type="button" class="primary" onClick={() => props.onReconnect()}>Connect again</button></Show>
        <Show when={!c().isDefault}><button type="button" onClick={() => change({ isDefault: true })}>Make default</button></Show>
        <Show when={c().provider !== "forge"} fallback={<CheckAgain />}><button type="button" onClick={() => void attempt(async () => { const r = await post<Credential>(`/credentials/${c().id}/models`); toast(`${r.models.length} models found`); })}>Refresh models</button></Show>
        <button type="button" class="danger" onClick={() => setAsking(true)}>Disconnect</button>
      </div>
      <Show when={c().provider === "forge"}><p class="muted">{FORGE_TIMES}</p><ForgeNeeds /></Show>
      <div class="pair three">
        <Show when={many()}><Field label="Find a model"><input type="search" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} placeholder={`${c().models.length} models`} /></Field></Show>
        <Field label="Model">
          <Show when={modelsOf(c()).length} fallback={<input value={c().model} placeholder="Model name" onChange={(e) => change({ model: e.currentTarget.value })} />}>
            <select value={c().model} onChange={(e) => change({ model: e.currentTarget.value })}>
              <Show when={!list().some((m) => m.id === c().model)}><option value={c().model} selected>{c().model || "Choose"}</option></Show>
              <For each={list()}>{(m) => <option value={m.id} selected={m.id === c().model}>{m.label}</option>}</For>
            </select>
          </Show>
        </Field>
        <Show when={effortsFor(c().provider, c().model).length}>
          <Field label="Thinking">
            <select value={c().effort ?? ""} onChange={(e) => change({ effort: (e.currentTarget.value || null) as Effort | null })}>
              <option value="" selected={!c().effort}>Auto</option>
              <For each={effortsFor(c().provider, c().model)}>{(e) => <option value={e} selected={e === c().effort}>{e === "xhigh" ? "Extra high" : e[0].toUpperCase() + e.slice(1)}</option>}</For>
            </select>
          </Field>
        </Show>
        <Field label="Drawings at the same time" hint={c().provider === "forge" ? "For each agent. More is quicker, and reaches its limit sooner." : c().provider === "ollama" ? "More than one needs a graphics card with room for it." : "More is quicker, and reaches a limit sooner."}>
          <NumberInput min={1} max={MAX_PARALLEL} value={c().parallel} onChange={(parallel) => change({ parallel })} />
        </Field>
      </div>
      <Show when={asking()}>
        <Dialog title={`Disconnect ${c().label}?`} onClose={() => setAsking(false)} footer={<><button type="button" onClick={() => setAsking(false)}>Keep</button><button type="button" class="danger filled" onClick={() => void attempt(async () => { await del(`/credentials/${c().id}`); setState((s) => { s.credentials = s.credentials.filter((x) => x.id !== c().id); }); })}>Disconnect</button></>}>
          <p>{c().provider === "forge" ? "Your agents stay installed and signed in; Spritely only stops using them." : `The ${c().provider === "chatgpt" ? "sign-in is revoked at OpenAI and" : "key is"} deleted from this computer.`} Drawings that still wait for it need another model.</p>
        </Dialog>
      </Show>
    </li>
  );
};

const ChatGptDialog = (props: { onClose: () => void }) => {
  const [step, setStep] = createSignal<{ url: string; listening: boolean } | undefined>();
  const [pasted, setPasted] = createSignal("");
  const before = untrack(() => state.credentials.filter((c) => c.provider === "chatgpt" && !c.needsReconnect).length);
  const connected = () => !!step() && state.credentials.filter((c) => c.provider === "chatgpt" && !c.needsReconnect).length > before;
  const begin = () => void attempt(async () => {
    /* opened first, so the browser sees it as the answer to a click */
    const tab = desktop ? undefined : window.open("about:blank", "_blank");
    try {
      const started = await post<{ url: string; listening: boolean }>("/chatgpt/start");
      setStep(started);
      if (tab) tab.location.href = started.url;
      else if (desktop) window.open(started.url);
    } catch (error) { tab?.close(); throw error; }
  });
  return (
    <Dialog title="Connect your ChatGPT plan" onClose={props.onClose} footer={
      <Show when={!connected()} fallback={<button type="button" class="primary" onClick={() => props.onClose()}>Done</button>}>
        <button type="button" class={step() ? "" : "primary"} onClick={begin}>{step() ? "Open the page again" : "Sign in with ChatGPT"}</button>
      </Show>}>
      <Show when={!connected()} fallback={<p>Connected. Drawings can now use your plan.</p>}>
        <div class="stack">
          <p>Drawings then count against your Plus or Pro usage instead of an API key. OpenAI asks you to allow plan usage; leave that on.</p>
          <Show when={step()}>
            {(s) => <>
              <p class="muted">{s().listening ? "Finish in the tab that opened. This closes by itself when it worked." : "Another program uses the return address, so the last page will not load. Copy its address and paste it here."}</p>
              <Field label="Address you ended up on" hint={s().listening ? "Only needed when the page didn't load" : undefined}>
                <input value={pasted()} placeholder="http://127.0.0.1:1455/auth/callback?code=…" onInput={(e) => setPasted(e.currentTarget.value)} />
              </Field>
              <Show when={pasted().trim()}><button type="button" class="primary" onClick={() => void attempt(async () => { await post("/chatgpt/finish", { url: pasted() }); props.onClose(); toast("ChatGPT is connected"); })}>Finish</button></Show>
            </>}
          </Show>
        </div>
      </Show>
    </Dialog>
  );
};

const KeyDialog = (props: { provider: ProviderId; onClose: () => void }) => {
  const [secret, setSecret] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const custom = () => props.provider === "openai-compatible";
  const local = () => props.provider === "ollama";
  const save = () => {
    setBusy(true);
    void attempt(async () => {
      await post("/credentials", { provider: props.provider, secret: secret(), baseUrl: url() });
      toast(`${PROVIDER_LABELS[props.provider]} is connected`);
      props.onClose();
    }).then(() => setBusy(false));
  };
  return (
    <Dialog title={`Connect ${PROVIDER_LABELS[props.provider]}`} onClose={props.onClose} footer={<button type="button" class={{ primary: props.provider !== "openrouter" || !!secret().trim() }} disabled={busy() || (!custom() && !local() && !secret().trim()) || (custom() && !url().trim())} onClick={save}>{busy() ? "Checking…" : "Connect"}</button>}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Show when={props.provider === "openrouter"}>
          <button type="button" class={{ primary: !secret().trim() }} onClick={() => void attempt(async () => { location.href = (await post<{ url: string }>("/openrouter/start")).url; })}>Sign in with OpenRouter</button>
          <p class="muted">or paste a key:</p>
        </Show>
        <Show when={local()}><p>Uses the models Ollama has on this computer. Small models draw poorly; pick the largest your graphics card holds.</p></Show>
        <Show when={custom()}><Field label="Address"><input value={url()} placeholder="http://127.0.0.1:1234/v1" onInput={(e) => setUrl(e.currentTarget.value)} /></Field></Show>
        <Show when={!local()}>
          <Field label={custom() ? "Key, if it needs one" : "Key"} hint="Encrypted on this computer and only sent to the provider.">
            <input type="password" autocomplete="off" value={secret()} onInput={(e) => setSecret(e.currentTarget.value)} />
          </Field>
        </Show>
        <Show when={KEY_PAGES[props.provider]}>{(page) => <a href={page()} target="_blank" rel="noreferrer">Get a key</a>}</Show>
      </form>
    </Dialog>
  );
};

/** A line to paste somewhere else. */
const Line = (props: { label: string; hint?: string; text: string }) => (
  <Field label={props.label} hint={props.hint}>
    <span class="row"><input class="grow" readonly value={props.text} onFocus={(e) => e.currentTarget.select()} /><button type="button" onClick={() => void navigator.clipboard.writeText(props.text).then(() => toast("Copied"))}>Copy</button></span>
  </Field>
);

/** The way in for agents that work on the game itself. */
const Agents = () => {
  const address = `${location.origin}/mcp`;
  return (
    <section class="stack">
      <h2>Let your agents use Spritely</h2>
      <p class="muted">An agent that works on your game can have sprites drawn, look at them, change them and export them. It can do whatever you can do here, except see or enter keys. Spritely has to be open.</p>
      <Line label="Claude Code" hint="Paste into a terminal" text={`claude mcp add --transport http --scope user spritely ${address}`} />
      <Line label="Codex" hint="Paste into a terminal" text={`codex mcp add spritely --url ${address}`} />
      <Line label="Any other" hint="The address of the MCP server, over streamable HTTP" text={address} />
    </section>
  );
};

export const Models = () => {
  const [adding, setAdding] = createSignal<ProviderId | "">("");
  const forged = () => state.credentials.some((c) => c.provider === "forge");
  return (
    <main class="page narrow">
      <div class="toolbar"><h1>Models</h1></div>
      <Show when={state.credentials.length}>
        <ul class="connections"><For each={state.credentials} keyed={(c) => c.id}>{(c) => <Connected credential={c()} onReconnect={() => setAdding("chatgpt")} />}</For></ul>
      </Show>
      <Show when={!forged()}><ForgeSetup /></Show>
      <h2>Language models</h2>
      <p class="muted">They write the pixels one by one while you watch. Quicker, and good for small changes; shapes come out simpler.</p>
      <ul class="providers">
        <For each={PROVIDERS.filter((p) => p !== "forge")}>
          {(p) => <li><button type="button" onClick={() => setAdding(p)}><strong>{PROVIDER_LABELS[p]}</strong><span class="muted">{PROVIDER_NOTES[p]}</span><Icon name="plus" /></button></li>}
        </For>
      </ul>
      <Agents />
      <Show when={adding()} keyed>
        {(p) => (p === "chatgpt" ? <ChatGptDialog onClose={() => setAdding("")} /> : <KeyDialog provider={p as ProviderId} onClose={() => setAdding("")} />)}
      </Show>
    </main>
  );
};
