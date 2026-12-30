/** Small pieces every page uses. */
import type { JSX } from "@solidjs/web";
import { For, onSettled, Show } from "solid-js";
import { type Budgeted, pictureBudget } from "../../shared/budget.ts";
import { effortsFor, type Effort } from "../../shared/models.ts";
import type { ModelChoice } from "../../shared/types.ts";
import { Icon, type IconName } from "./icons.tsx";
import { defaultChoice, dropToast, modelsOf, state, toasts } from "../state.ts";

export { Icon, type IconName };

/** A button that is only an icon, with its name for screen readers and as a tip. */
export const IconButton = (props: { icon: IconName; label: string; onClick?: (e: MouseEvent) => void; pressed?: boolean; disabled?: boolean; class?: string; tip?: string }) => (
  <button type="button" class={["icon-button", props.class]} aria-label={props.label} title={props.tip ?? props.label} aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"} disabled={props.disabled} onClick={(e) => props.onClick?.(e)}>
    <Icon name={props.icon} />
  </button>
);

export const Dialog = (props: { title: string; onClose: () => void; wide?: boolean; children: JSX.Element; footer?: JSX.Element; class?: string }) => {
  let el!: HTMLDialogElement;
  /* without a field to begin with, the window itself has the keys, not its close button */
  onSettled(() => { el.showModal(); if (!el.querySelector("[autofocus]")) el.querySelector<HTMLElement>(".dialog-body")!.focus({ preventScroll: true }); });
  return (
    <dialog
      ref={(d) => { el = d; }} class={["dialog", props.class, { wide: !!props.wide }]} aria-label={props.title}
      onCancel={(e) => { e.preventDefault(); props.onClose(); }}
      onPointerDown={(e) => { if (e.target === el) props.onClose(); }}
    >
      <header><h2>{props.title}</h2><IconButton icon="close" label="Close" onClick={() => props.onClose()} /></header>
      <div class="dialog-body" tabindex="-1">{props.children}</div>
      <Show when={props.footer}><footer>{props.footer}</footer></Show>
    </dialog>
  );
};

export const Field = (props: { label: string; hint?: string; children: JSX.Element; class?: string }) => (
  <label class={["field", props.class]}>
    <span class="field-label">{props.label}</span>
    {props.children}
    <Show when={props.hint}><span class="hint">{props.hint}</span></Show>
  </label>
);

export const Check = (props: { checked: boolean; onChange: (on: boolean) => void; children: JSX.Element; disabled?: boolean }) => (
  <label class="check"><input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.currentTarget.checked)} /><span>{props.children}</span></label>
);

/** Exactly one of a few. */
export const Segments = <T extends string | number>(props: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void }) => (
  <div class="segments" role="radiogroup" aria-label={props.label}>
    <For each={props.options} keyed={(o) => o.value}>
      {(o) => <button type="button" role="radio" aria-checked={props.value === o().value ? "true" : "false"} onClick={() => props.onChange(o().value)}>{o().label}</button>}
    </For>
  </div>
);

export const NumberInput = (props: { value: number; min: number; max: number; onChange: (value: number) => void; label?: string; suffix?: string }) => (
  <span class="number">
    <input
      type="number" inputmode="numeric" min={props.min} max={props.max} value={props.value} aria-label={props.label}
      onChange={(e) => {
        const n = Math.round(Number(e.currentTarget.value));
        const value = Number.isFinite(n) && e.currentTarget.value !== "" ? Math.min(props.max, Math.max(props.min, n)) : props.value;
        e.currentTarget.value = String(value);
        props.onChange(value);
      }}
    />
    <Show when={props.suffix}><span aria-hidden="true">{props.suffix}</span></Show>
  </span>
);

export const Toasts = () => (
  <div class="toasts" role="status" aria-live="polite">
    <For each={toasts()}>
      {(t) => (
        <div class={["toast", { bad: !!t.bad }]}>
          <span>{t.text}</span>
          <Show when={t.action}>{(a) => <button type="button" class="link" onClick={() => { a().run(); dropToast(t.id); }}>{a().label}</button>}</Show>
          <IconButton icon="close" label="Dismiss" onClick={() => dropToast(t.id)} />
        </div>
      )}
    </For>
  </div>
);

/** What to expect of Sprite Forge, wherever one chooses it. */
export const FORGE_TIMES = "Counts towards the limits of the agent you choose. An item takes 2 to 6 minutes with Codex, a person who walks longer. Antigravity is slower and paints only a few pictures every few hours.";

/** One or several models with their thinking level. */
/** What Sprite Forge may paint for a request, before it is sent; nothing where a model writes the pixels. */
export const PaintingCost = (props: { choices: readonly ModelChoice[]; steps: readonly Budgeted[]; passes: number; times: number }) => {
  /* Claude Code only has things painted when one of the others is there */
  const painters = () => props.choices.filter((c) => { const at = state.credentials.find((x) => x.id === c.credentialId); return at?.provider === "forge" && (!c.model.startsWith("claude/") || at.models.some((m) => !m.id.startsWith("claude/"))); }).length;
  const pictures = () => painters() * props.times * (props.steps.reduce((n, s) => n + pictureBudget(s), 0) + props.passes * pictureBudget({ mode: "review", editable: [], context: [] }));
  return <Show when={pictures()}>{(n) => <p class={n() > 40 ? "callout" : "muted small"}>Up to {plural(n(), "picture")} painted from your plan.{n() > 40 ? " That can use up a plan's limit; start with fewer, or lower the second looks." : ""}</p>}</Show>;
};

export const ModelPicker = (props: { choices: readonly ModelChoice[]; onChange: (choices: ModelChoice[]) => void; single?: boolean }) => {
  const update = (at: number, change: Partial<ModelChoice>) => props.onChange(props.choices.map((c, i) => (i === at ? { ...c, ...change } : c)));
  const add = () => {
    const last = props.choices.at(-1) ?? defaultChoice()!;
    const credential = state.credentials.find((c) => c.id === last.credentialId)!;
    const other = modelsOf(credential).find((m) => !props.choices.some((c) => c.credentialId === last.credentialId && c.model === m.id));
    props.onChange([...props.choices, { credentialId: last.credentialId, model: other?.id ?? last.model }]);
  };
  return (
    <Show when={state.credentials.length} fallback={<p class="callout">No model is connected yet. <a href="#/models">Connect one</a>.</p>}>
      <div class="models-picked">
        <For each={props.choices} keyed={false}>
          {(choice, at) => {
            const credential = () => state.credentials.find((c) => c.id === choice().credentialId);
            const models = () => { const c = credential(); return c ? modelsOf(c) : []; };
            const efforts = () => { const c = credential(); return c ? effortsFor(c.provider, choice().model) : []; };
            const listId = `models-${at}-${Math.random().toString(36).slice(2, 7)}`;
            return (
              <div class="model-row">
                <Show when={state.credentials.length > 1}>
                  <select aria-label="Connection" value={choice().credentialId} onChange={(e) => {
                    const c = state.credentials.find((x) => x.id === e.currentTarget.value)!;
                    update(at, { credentialId: c.id, model: c.model, effort: c.effort });
                  }}>
                    <For each={state.credentials}>{(c) => <option value={c.id} selected={c.id === choice().credentialId}>{c.label}</option>}</For>
                  </select>
                </Show>
                <Show when={models().length > 0 && models().length <= 40} fallback={
                  <>
                    <input class="grow" aria-label="Model" list={listId} value={choice().model} placeholder="Model name" onChange={(e) => update(at, { model: e.currentTarget.value.trim() })} />
                    <datalist id={listId}><For each={models()}>{(m) => <option value={m.id}>{m.label}</option>}</For></datalist>
                  </>
                }>
                  <select class="grow" aria-label="Model" value={choice().model} onChange={(e) => update(at, { model: e.currentTarget.value })}>
                    <Show when={!models().some((m) => m.id === choice().model)}><option value={choice().model} selected>{choice().model || "Choose a model"}</option></Show>
                    <For each={models()}>{(m) => <option value={m.id} selected={m.id === choice().model}>{m.label}</option>}</For>
                  </select>
                </Show>
                <Show when={efforts().length}>
                  <select aria-label="Thinking" title="How long the model thinks" value={choice().effort ?? ""} onChange={(e) => update(at, { effort: (e.currentTarget.value || undefined) as Effort | undefined })}>
                    <option value="" selected={!choice().effort}>Auto</option>
                    <For each={efforts()}>{(e) => <option value={e} selected={e === choice().effort}>{e === "xhigh" ? "Extra high" : e[0].toUpperCase() + e.slice(1)}</option>}</For>
                  </select>
                </Show>
                <Show when={props.choices.length > 1}><IconButton icon="close" label="Remove this model" onClick={() => props.onChange(props.choices.filter((_, i) => i !== at))} /></Show>
              </div>
            );
          }}
        </For>
        <Show when={props.choices.some((c) => state.credentials.find((x) => x.id === c.credentialId)?.provider === "forge")}><span class="hint">{FORGE_TIMES}</span></Show>
        <Show when={!props.single && props.choices.length < 6}><button type="button" class="link" onClick={add}>Compare with another model</button></Show>
      </div>
    </Show>
  );
};

/** Keys that belong to a text field or an open dialog, not to the page. */
export const taken = (e: KeyboardEvent): boolean => !!(e.target as HTMLElement).closest?.("input, textarea, select") || !!document.querySelector("dialog[open]");

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
