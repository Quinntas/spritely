/** Small pieces every page uses. */
import type { JSX } from "@solidjs/web";
import { For, onSettled, Show } from "solid-js";
import { effortsFor, type Effort } from "../../shared/models.ts";
import type { ModelChoice } from "../../shared/types.ts";
import { defaultChoice, dropToast, modelsOf, state, toasts } from "../state.ts";

const ICONS = {
  plus: "M8 3v10M3 8h10", close: "M4 4l8 8M12 4l-8 8", check: "M3 8.5l3.2 3.2L13 5", back: "M9.5 3.5L5 8l4.5 4.5", down: "M4 6.5L8 10.5l4-4",
  pencil: "M3 13l.8-3L10.5 3.300l2.2 2.200L6 12.200zM9 5l2 2", eraser: "M6.5 13h6.500M3 9.500L9 3.500l4 4L7.5 13h-2z", fill: "M7 2.500l5.5 5.5-5 5L2.5 8zM13.5 10.500v2.5",
  pick: "M10 3l3 3M8.5 4.500l3 3M9.5 5.500L4 11v1.500h1.500l5.5-5.5", line: "M3 13L13 3", rect: "M3 4h10v8H3z", select: "M3 5V3h2M7 3h2M11 3h2v2M13 7v2M13 11v2h-2M9 13H7M5 13H3v-2M3 9V7",
  anchor: "M8 2v12M2 8h12M8 5a3 3 0 100 6 3 3 0 000-6", hand: "M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6L2 8l2 2M12 6l2 2-2 2", mirror: "M8 2v12M6 5L2.5 11H6zM10 5l3.5 6H10z",
  undo: "M6 4L3 7l3 3M3 7h6a3.5 3.5 0 010 7H7", redo: "M10 4l3 3-3 3M13 7H7a3.5 3.5 0 000 7h2", play: "M5 3l8 5-8 5z", pause: "M5 3v10M11 3v10", trash: "M3 4.500h10M6 4.500V3h4v1.500M4.5 4.500l.5 8.500h6l.5-8.5", copy: "M6 6h7v7H6zM10 6V3H3v7h3",
  export: "M8 2v8M5 7l3 3 3-3M3 11v2.500h10V11", import: "M8 10V2M5 5l3-3 3 3M3 11v2.500h10V11", grid: "M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z", lineup: "M2 13h12M4 13V8M8 13V4M12 13V9", spark: "M8 2l1.4 4.600L14 8l-4.6 1.400L8 14l-1.4-4.600L2 8l4.6-1.400z",
  eye: "M1.5 8S4 4 8 4s6.5 4 6.5 4S12 12 8 12 1.5 8 1.5 8zM8 6.500a1.5 1.5 0 100 3 1.5 1.5 0 000-3", hidden: "M2 2l12 12M5 5C2.8 6.2 1.5 8 1.5 8S4 12 8 12c1 0 2-.3 2.8-.7M7 4.100C11.5 3.6 14.5 8 14.5 8s-.6 1-1.7 2", layers: "M8 2.500L14 6 8 9.5 2 6zM2.5 9.500L8 12.700l5.5-3.2",
  onion: "M3 5h7v8H3zM6 5V3h7v8h-3", clock: "M8 2.500a5.5 5.5 0 100 11 5.5 5.5 0 000-11M8 5v3l2 1.5", more: "M3.5 8h.01M8 8h.01M12.5 8h.01", search: "M7 3a4 4 0 100 8 4 4 0 000-8M10 10l3.5 3.5", menu: "M2.5 4.500h11M2.5 8h11M2.5 11.500h11", palette: "M8 2.500a5.5 5.5 0 100 11c1.2 0 1.2-1 .8-1.7-.5-1 .1-1.8 1.2-1.800H12c1 0 1.5-.8 1.5-2A5.5 5.5 0 008 2.500M5.5 7h.01M8 5.300h.01M10.5 7h.01",
  swap: "M3 6h9M9.5 3.500L12 6 9.5 8.500M13 11H4M6.5 8.500L4 11l2.5 2.5", alert: "M8 2.500L14.5 13h-13zM8 6.500v3M8 11.300h.01", star: "M8 2.200l1.7 3.7 4 .5-3 2.7.8 4L8 11.100l-3.5 2 .8-4-3-2.7 4-.5z", model: "M4 4h8v8H4zM6.5 1.500V4M9.5 1.500V4M6.5 12v2.500M9.5 12v2.500M1.5 6.500H4M1.5 9.500H4M12 6.500h2.500M12 9.500h2.5", queue: "M3 4h10M3 8h10M3 12h6",
} as const;
export type IconName = keyof typeof ICONS;

export const Icon = (props: { name: IconName; size?: number }) => (
  <svg class="icon" width={props.size ?? 16} height={props.size ?? 16} viewBox="0 0 16 16" fill={props.name === "play" ? "currentColor" : "none"} stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={ICONS[props.name]} />
  </svg>
);

/** A button that is only an icon, with its name for screen readers and as a tip. */
export const IconButton = (props: { icon: IconName; label: string; onClick?: (e: MouseEvent) => void; pressed?: boolean; disabled?: boolean; class?: string; tip?: string }) => (
  <button type="button" class={["icon-button", props.class]} aria-label={props.label} title={props.tip ?? props.label} aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"} disabled={props.disabled} onClick={(e) => props.onClick?.(e)}>
    <Icon name={props.icon} />
  </button>
);

export const Dialog = (props: { title: string; onClose: () => void; wide?: boolean; children: JSX.Element; footer?: JSX.Element; class?: string }) => {
  let el!: HTMLDialogElement;
  onSettled(() => { el.showModal(); });
  return (
    <dialog
      ref={(d) => { el = d; }} class={["dialog", props.class, { wide: !!props.wide }]} aria-label={props.title}
      onCancel={(e) => { e.preventDefault(); props.onClose(); }}
      onPointerDown={(e) => { if (e.target === el) props.onClose(); }}
    >
      <header><h2>{props.title}</h2><IconButton icon="close" label="Close" onClick={() => props.onClose()} /></header>
      <div class="dialog-body">{props.children}</div>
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
    <For each={props.options}>
      {(o) => <button type="button" role="radio" aria-checked={props.value === o.value ? "true" : "false"} onClick={() => props.onChange(o.value)}>{o.label}</button>}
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

/** One or several models with their thinking level. */
export const ModelPicker = (props: { choices: readonly ModelChoice[]; onChange: (choices: ModelChoice[]) => void; single?: boolean }) => {
  const update = (at: number, change: Partial<ModelChoice>) => props.onChange(props.choices.map((c, i) => (i === at ? { ...c, ...change } : c)));
  const add = () => {
    const last = props.choices.at(-1) ?? defaultChoice()!;
    const credential = state.credentials.find((c) => c.id === last.credentialId)!;
    const other = modelsOf(credential).find((m) => !props.choices.some((c) => c.credentialId === last.credentialId && c.model === m.id));
    props.onChange([...props.choices, { credentialId: last.credentialId, model: other?.id ?? last.model }]);
  };
  return (
    <Show when={state.credentials.length} fallback={<p class="callout">No model is connected yet. <a href="#/models">Connect one</a> with a key or a subscription.</p>}>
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
        <Show when={!props.single && props.choices.length < 6}><button type="button" class="link" onClick={add}>Compare with another model</button></Show>
      </div>
    </Show>
  );
};

/** Keys that belong to a text field or an open dialog, not to the page. */
export const taken = (e: KeyboardEvent): boolean => !!(e.target as HTMLElement).closest?.("input, textarea, select") || !!document.querySelector("dialog[open]");

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
