import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { Job, ModelChoice } from "../../shared/types.ts";
import { post } from "../api.ts";
import { activeJobs, attempt, byId, defaultChoice, jobs, liveOf, setState, state } from "../state.ts";
import { Thumb } from "./library.tsx";
import { Dialog, ModelPicker, plural } from "./parts.tsx";

const KINDS: Record<Job["kind"], string> = { draw: "Draw", edit: "Change", animate: "Animate", inbetween: "In-between", fix: "Fix" };

/** Seconds since the page opened, for countdowns. */
const [second, setSecond] = createSignal(Date.now());
const span = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim() : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

const about = (job: Job): string => {
  switch (job.status) {
    case "running": return `Drawing for ${span(second() - (job.startedAt ?? second()))}`;
    case "waiting": return job.retryAt ? `Goes on in ${span(job.retryAt - second())}` : "Waits for you";
    case "queued": return "In line";
    case "done": return `Done in ${span((job.endedAt ?? 0) - (job.startedAt ?? 0))}`;
    case "failed": return "Failed";
    default: return "Stopped";
  }
};

const Row = (props: { job: Job; onSwitch: () => void }) => {
  const sprite = () => state.sprites[props.job.spriteId];
  const waiting = () => ["queued", "waiting", "failed", "cancelled"].includes(props.job.status);
  return (
    <li class="job">
      <Show when={sprite()} fallback={<span class="thumb" />}>{(s) => <Thumb sprite={s()} box={48} job={props.job} />}</Show>
      <div class="job-main">
        <span><a href={`#/s/${props.job.spriteId}`}>{props.job.spriteName}</a> <span class="muted">{KINDS[props.job.kind]}, {props.job.modelLabel}</span></span>
        <span class={["job-state", props.job.status]}>{about(props.job)}</span>
        <Show when={props.job.status === "running" && liveOf(props.job.id)?.phase}>{(phase) => <span class="job-phase">{phase()}</span>}</Show>
        <Show when={props.job.error}><span class="job-error">{props.job.error}</span></Show>
      </div>
      <div class="row">
        <Show when={waiting()}>
          <button type="button" onClick={() => void attempt(() => post("/jobs/retry", { ids: [props.job.id] }))}>{props.job.status === "queued" ? "Now" : "Try again"}</button>
          <button type="button" onClick={() => props.onSwitch()}>Other model</button>
        </Show>
        <Show when={["queued", "waiting", "running"].includes(props.job.status)}><button type="button" onClick={() => void attempt(() => post("/jobs/cancel", { ids: [props.job.id] }))}>Stop</button></Show>
      </div>
    </li>
  );
};

export const SwitchDialog = (props: { ids: string[]; onClose: () => void }) => {
  const [choices, setChoices] = createSignal<ModelChoice[]>(untrack(() => [defaultChoice()].flatMap((c) => c ?? [])));
  return (
    <Dialog title={`Go on with another model`} onClose={props.onClose}
      footer={<button type="button" class="primary" disabled={!choices().length} onClick={() => void attempt(async () => { await post("/jobs/retry", { ids: props.ids, choice: choices()[0] }); props.onClose(); })}>Go on</button>}>
      <p>{plural(props.ids.length, "drawing")} will go on from the last finished step.</p>
      <ModelPicker single choices={choices()} onChange={setChoices} />
    </Dialog>
  );
};

export const Queue = () => {
  const [switching, setSwitching] = createSignal<string[]>([]);
  const [most, setMost] = createSignal(60);
  createEffect(() => activeJobs().length > 0, (on) => {
    setSecond(Date.now());
    if (!on) return;
    const timer = setInterval(() => setSecond(Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const order = { running: 0, waiting: 1, queued: 2 } as Record<string, number>;
  const active = createMemo(() => [...activeJobs()].sort((a, b) => order[a.status] - order[b.status] || a.createdAt - b.createdAt));
  const over = createMemo(() => jobs().filter((j) => !(j.status in order)));
  const stuck = createMemo(() => jobs().filter((j) => j.status === "waiting" || j.status === "failed"));
  const failed = createMemo(() => jobs().filter((j) => j.status === "failed"));
  return (
    <main class="page narrow queue">
      <div class="toolbar">
        <h1>Queue</h1><span class="spacer" />
        <Show when={failed().length}><button type="button" onClick={() => void attempt(() => post("/jobs/retry", { ids: failed().map((j) => j.id) }))}>Try all failed again</button></Show>
        <Show when={stuck().length}><button type="button" onClick={() => setSwitching(stuck().map((j) => j.id))}>Switch model for {stuck().length}</button></Show>
        <Show when={active().length}><button type="button" onClick={() => void attempt(() => post("/jobs/cancel", { ids: active().map((j) => j.id) }))}>Stop all</button></Show>
        <Show when={over().length}><button type="button" onClick={() => void attempt(async () => { await post("/jobs/clear", { projectId: state.projectId }); setState((s) => { s.jobs = byId(activeJobs()); }); })}>Clear finished</button></Show>
      </div>
      <Show when={jobs().length} fallback={<p class="empty muted">Drawings you ask for line up here. They survive a restart, and go on when a usage limit has passed.</p>}>
        <ul class="job-list">
          <For each={[...active(), ...over().slice(0, most())]} keyed={(j) => j.id}>{(j) => <Row job={j()} onSwitch={() => setSwitching([j().id])} />}</For>
        </ul>
        <Show when={over().length > most()}><button type="button" onClick={() => setMost(most() + 100)}>Show more</button></Show>
      </Show>
      <Show when={switching().length}><SwitchDialog ids={switching()} onClose={() => setSwitching([])} /></Show>
    </main>
  );
};
