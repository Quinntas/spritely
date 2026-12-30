/**
 * The drawing queue. A sheet is drawn clip by clip and saved after each step,
 * so a usage limit, a crash or a restart costs one step and not the sheet.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pictureBudget } from "../shared/budget.ts";
import { applyFix, type Finding, runChecks } from "../shared/checks.ts";
import { blankFrame, cloneDoc, cloneFrame, compactColors, type DocWire, fromWire, isBlank, newDoc, shiftClips, type SpriteDoc, toWire, uid } from "../shared/doc.ts";
import { sameLook } from "../shared/look.ts";
import { modelLabel, signature } from "../shared/models.ts";
import { carryOutfit, isOutfit } from "../shared/outfit.ts";
import { withJoints } from "../shared/parts.ts";
import { Painter, SIGNS } from "../shared/script.ts";
import type { PlanClip } from "../shared/templates.ts";
import { tweenFrames } from "../shared/tween.ts";
import { type Job, type JobKind, type JobParams, type LiveState, type ModelChoice, workedFor } from "../shared/types.ts";
import { publish } from "./bus.ts";
import { access, getCredential, listCredentials } from "./credentials.ts";
import * as store from "./db.ts";
import { clearFolder, direct, folderOf, hasThread, paintsNow, partsOf, sweepFolders, tryPainters, usedUp, wayOf, writeWith } from "./forge.ts";
import { deliveredAt, hasPictures, layOut, problems, secondLook, takeIn } from "./forge-brief.ts";
import { type Ask, LlmError, type Part, streamText, waitFrom } from "./llm.ts";
import { Disconnected } from "./oauth.ts";
import { buildParts, SYSTEM, type Task } from "./prompt.ts";

/** One request: which frames it draws, or looks at again. */
interface Step {
  mode: Task["mode"]; editable: number[]; context: number[];
  /** The layer it draws on, or the layers it makes one after the other. */
  layer?: number; parts?: number[];
}
/** Where a job is; kept in the database between steps. */
interface Work { doc: DocWire; steps: Step[]; next: number; notes: string[]; whole?: boolean; /** One more look was added for what the program measured. */ again?: boolean; /** What the program put right, to say it at the end. */ repaired?: string[] }

store.db.run("create table if not exists work (job_id text primary key references jobs(id) on delete cascade, body text not null)");
const loadWork = (id: string): Work | undefined => {
  const row = store.db.query<{ body: string }, [string]>("select body from work where job_id = ?").get(id);
  return row ? JSON.parse(row.body) : undefined;
};
const saveWork = (id: string, work: Work) =>
  store.db.query("insert into work values (?,?) on conflict(job_id) do update set body = excluded.body").run(id, JSON.stringify(work));
const dropWork = (id: string) => store.db.query("delete from work where job_id = ?").run(id);

const isForge = (credentialId: string): boolean => listCredentials().some((c) => c.id === credentialId && c.provider === "forge");
/** What the job and its take are signed with. */
const labelOf = ({ credentialId, model }: ModelChoice): string => {
  const c = getCredential(credentialId);
  return signature(c.provider, c.models.find((m) => m.id === model)?.label ?? modelLabel(c.provider, model));
};

/** What a limit stops: the connection, or in Sprite Forge only the agent that reached it. */
const laneOf = ({ credentialId, model }: ModelChoice): string => (isForge(credentialId) ? `${credentialId}/${partsOf(model).agent.id}` : credentialId);

/** Whose limit that is, for those who wait for it. */
const holderOf = (choice: ModelChoice): string => (isForge(choice.credentialId) ? partsOf(choice.model).agent.label : getCredential(choice.credentialId).label);

/** The agent works, but whoever paints for it has nothing left. */
class NobodyPaints extends LlmError {
  constructor(said: string) { super("limit", `Nobody can paint right now: “${said.slice(-300)}”`, waitFrom(said)); }
}

/** Frames one request draws at most; more in one answer gets sloppy. */
const FRAMES_PER_STEP = 8;

const jobs = new Map<string, Job>();
const running = new Map<string, AbortController>();
const live = new Map<string, LiveState>();
/** Connections that wait: until a time, or (undefined) until somebody does something. */
const paused = new Map<string, { until?: number; tries: number; /** What to say of those that didn't run into it themselves. */ others: string }>();
const blind = new Set<string>();
let timer: Timer | undefined;

const put = (job: Job): void => {
  store.saveJob(job);
  if (["done", "failed", "cancelled"].includes(job.status)) jobs.delete(job.id);
  else jobs.set(job.id, job);
  publish({ type: "job", job });
};

export const liveState = (jobId: string): LiveState | undefined => live.get(jobId);

export interface NewJob { spriteId: string; kind: JobKind; params: JobParams; choice: ModelChoice }

export const enqueue = (input: NewJob): Job => {
  const sprite = store.getMeta(input.spriteId);
  const job: Job = {
    id: uid(), projectId: sprite.projectId, spriteId: sprite.id, spriteName: sprite.name, kind: input.kind, params: input.params, choice: input.choice,
    modelLabel: labelOf(input.choice),
    status: "queued", createdAt: Date.now(), ...costOf(input),
  };
  put(job);
  pump();
  return job;
};

/** Stops a job. What it finished so far is thrown away. */
export const cancel = (id: string): Job => {
  const job = store.getJob(id);
  if (["done", "failed", "cancelled"].includes(job.status)) return job;
  put({ ...rested(job), status: "cancelled", endedAt: Date.now(), error: undefined, retryAt: undefined });
  running.get(id)?.abort();
  dropWork(id);
  if (!running.has(id)) clearFolder(id);
  pump();
  return store.getJob(id);
};

/** Runs jobs again, from the step they stopped at, with another model if one is given. */
export const retry = (ids: readonly string[], choice?: ModelChoice): void => {
  for (const id of ids) {
    const old = store.getJob(id);
    if (old.status === "running" || old.status === "done") continue;
    const next = choice ?? old.choice;
    const label = labelOf(next);
    paused.delete(laneOf(next));
    if (isForge(next.credentialId)) tryPainters(next);
    const other = next.credentialId !== old.choice.credentialId || next.model !== old.choice.model;
    put({ ...rested(old), ...(other ? { worked: undefined } : {}), choice: next, status: "queued", error: undefined, retryAt: undefined, endedAt: undefined, modelLabel: label, pictures: undefined, ...costOf({ ...old, choice: next }) });
  }
  pump();
};

/** Something about a connection changed: try it again. */
export const wake = (credentialId: string): void => {
  if (isForge(credentialId)) tryPainters();
  for (const lane of [...paused.keys()]) if (lane === credentialId || lane.startsWith(`${credentialId}/`)) paused.delete(lane);
  for (const job of jobs.values())
    if (job.choice.credentialId === credentialId && job.status === "waiting") put({ ...job, status: "queued", error: undefined, retryAt: undefined });
  pump();
};

export const forgetSprite = (spriteId: string): void => {
  for (const job of [...jobs.values()]) if (job.spriteId === spriteId) { running.get(job.id)?.abort(); jobs.delete(job.id); }
};

export const resume = (): void => {
  for (const job of store.unfinishedJobs()) put({ ...job, status: "queued", startedAt: undefined, retryAt: undefined, error: undefined });
  sweepFolders(new Set(jobs.keys()));
  pump();
};

/** Starts what may start now. */
export const pump = (): void => {
  clearTimeout(timer);
  const now = Date.now();
  let nextWake = Number.POSITIVE_INFINITY;
  const busy = new Map<string, number>();
  for (const id of running.keys()) {
    const choice = jobs.get(id)?.choice;
    const c = choice && laneOf(choice);
    if (c) busy.set(c, (busy.get(c) ?? 0) + 1);
  }
  const ready = [...jobs.values()].filter((j) => !running.has(j.id)).sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  for (const job of ready) {
    const id = laneOf(job.choice);
    const stop = paused.get(id);
    if (stop && (stop.until === undefined || stop.until > now)) {
      if (stop.until) nextWake = Math.min(nextWake, stop.until);
      if (job.status !== "waiting" || job.retryAt !== stop.until) put({ ...job, status: "waiting", error: (job.status === "waiting" && job.error) || stop.others, retryAt: stop.until });
      continue;
    }
    const credential = listCredentials().find((c) => c.id === job.choice.credentialId);
    if (!credential) {
      if (job.status !== "waiting") put({ ...job, status: "waiting", error: "This model connection was removed. Pick another model.", retryAt: undefined });
      continue;
    }
    /* after a limit, one job tests the water before the others follow */
    const most = stop ? 1 : credential.parallel;
    if ((busy.get(id) ?? 0) >= most) {
      if (job.status !== "queued") put({ ...job, status: "queued", error: undefined, retryAt: undefined });
      continue;
    }
    busy.set(id, (busy.get(id) ?? 0) + 1);
    void run(job);
  }
  if (Number.isFinite(nextWake)) timer = setTimeout(pump, Math.max(200, nextWake - now));
};

/** The time of a run that is over goes to what was worked before. */
const rested = (job: Job): Job => ({ ...job, worked: workedFor(job) || undefined, startedAt: undefined });

/** Pictures a drawing may take, when somebody paints it. */
const costOf = (input: NewJob): Pick<Job, "pictures"> => {
  if (!isForge(input.choice.credentialId) || !paintsNow(input.choice)) return {};
  /* what can't be planned says so when it is its turn */
  try { return { pictures: plan(startDoc(input), input.kind, input.params, true).steps.reduce((n, s) => n + pictureBudget(s), 0) }; } catch { return {}; }
};

const pause = (job: Job, reason: string, wait?: number | "forever"): void => {
  const lane = laneOf(job.choice);
  /* jobs that were already under way hit the same limit; that is one event */
  if ((paused.get(lane)?.until ?? 0) > Date.now()) return;
  const tries = (paused.get(lane)?.tries ?? 0) + 1;
  const delay = wait === "forever" ? undefined : (wait ?? Math.min(30 * 60_000, 60_000 * 2 ** (tries - 1)));
  paused.set(lane, { others: wait === "forever" ? reason : `Waits for ${holderOf(job.choice)}, which reached a limit while it drew “${job.spriteName}”.`, tries, ...(delay === undefined ? {} : { until: Date.now() + delay }) });
};

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

/** Lays out the canvas, and splits the work into requests. `whole` keeps it in one: Sprite Forge paints clips together. */
export const plan = (current: SpriteDoc, kind: JobKind, params: JobParams, whole = false): { doc: SpriteDoc; steps: Step[] } => {
  let doc = cloneDoc(current);
  const steps: Step[] = [];
  const named = params.layer ? doc.layers.findIndex((l) => !l.guide && l.name.toLowerCase() === params.layer!.toLowerCase()) : -1;
  if (params.layer && named < 0) throw new Error(`There is no layer “${params.layer}” any more`);
  const looks = (step: Omit<Step, "mode">) => { for (let pass = 0; pass < params.passes; pass++) steps.push({ mode: "review", ...step }); };
  const dressed = isOutfit(doc), inLayers = doc.layers.some((l) => l.scroll !== undefined || l.guide === "design" || l.shows);
  if (dressed && (kind === "animate" || kind === "inbetween")) throw new Error("An outfit has the frames of whoever wears it. Add the movement there, then fetch the body again.");
  if (dressed && kind === "draw") {
    /* the first frame is designed; the program carries it to the others before a model corrects them */
    const layer = named >= 0 ? named : doc.layers.findLastIndex((l) => !l.guide);
    for (const f of doc.frames) f.cels[layer] = new Uint8Array(doc.w * doc.h);
    const rest = range(1, doc.frames.length - 1);
    steps.push({ mode: "draw", editable: [0], context: [], layer });
    if (params.fit !== "program") for (let i = 0; i < rest.length; i += whole ? rest.length : FRAMES_PER_STEP) steps.push({ mode: "draw", editable: whole ? rest : rest.slice(i, i + FRAMES_PER_STEP), context: [0], layer });
    looks({ editable: params.fit === "program" ? [0] : range(0, doc.frames.length), context: [0], layer });
    return { doc, steps };
  }
  if (inLayers && !dressed && kind === "draw") {
    /* every layer is a drawing of its own; the rest of the sprite begins anew with it */
    const all = doc.layers.map((_, i) => i);
    const parts = named >= 0 ? [named] : all;
    doc = { ...doc, clips: [], frames: doc.frames.slice(0, 1), layers: doc.layers.map((l) => ({ ...l, ...(l.guide ? { hidden: undefined } : {}) })) };
    for (const i of parts) { doc.frames[0].cels[i] = new Uint8Array(doc.w * doc.h); if (doc.layers[i].joint) doc.layers[i] = { ...doc.layers[i], joint: undefined }; }
    if (whole) steps.push({ mode: "draw", editable: [0], context: [], parts });
    else for (const layer of parts) steps.push({ mode: "draw", editable: [0], context: [], layer });
    looks({ editable: [0], context: [], ...(whole ? { parts } : {}) });
    return { doc, steps };
  }
  const split = (mode: Step["mode"], frames: number[], context: number[]) => {
    if (whole) {
      if (mode !== "review" && steps.length) steps[0].editable.push(...frames);
      else steps.push({ mode, editable: [...frames], context });
      return;
    }
    for (let i = 0; i < frames.length; i += FRAMES_PER_STEP) steps.push({ mode, editable: frames.slice(i, i + FRAMES_PER_STEP), context: [...context, ...(i ? [frames[i - 1]] : [])] });
  };
  let changed: number[] = [];
  if (kind === "draw") {
    const clips = params.clips?.filter((c) => c.frames.length) ?? [];
    const count = clips.reduce((n, c) => n + c.frames.length, 0) || (params.clips ? 1 : doc.frames.length);
    const pivot = doc.pivot;
    const old = doc;
    doc = { ...newDoc(doc.w, doc.h, count), pivot };
    if (params.clips) {
      let at = 0;
      for (const c of clips) {
        doc.clips.push({ name: c.name, from: at, to: at + c.frames.length - 1, loop: c.loop });
        for (let i = 0; i < c.frames.length; i++) doc.frames[at + i].ms = c.ms;
        at += c.frames.length;
      }
    } else {
      doc.clips = old.clips;
      doc.frames.forEach((f, i) => { f.ms = old.frames[i].ms; });
    }
    /* short clips share a request; the first one stands alone, everything after copies from it */
    let group: number[] = [];
    const groups: number[][] = [];
    for (const c of doc.clips.length ? doc.clips : [{ from: 0, to: count - 1 }]) {
      const frames = range(c.from, c.to - c.from + 1);
      if (group.length && (groups.length === 0 || group.length + frames.length > FRAMES_PER_STEP)) { groups.push(group); group = []; }
      group.push(...frames);
    }
    if (group.length) groups.push(group);
    groups.forEach((g, i) => split("draw", g, i ? [0] : []));
    changed = range(0, count);
  } else if (kind === "animate") {
    const key = Math.min(params.frames?.[0] ?? 0, doc.frames.length - 1);
    for (const c of params.clips ?? []) {
      const from = doc.frames.length;
      for (let i = 0; i < c.frames.length; i++) doc.frames.push({ ...blankFrame(doc, c.ms) });
      const name = doc.clips.some((x) => x.name === c.name) ? `${c.name}${doc.clips.filter((x) => x.name.startsWith(c.name)).length + 1}` : c.name;
      doc.clips.push({ name, from, to: from + c.frames.length - 1, loop: c.loop });
      const frames = range(from, c.frames.length);
      split("draw", frames, [key]);
      changed.push(...frames);
    }
  } else if (kind === "inbetween") {
    const { from, to, count } = params.between ?? { from: 0, to: 1, count: 1 };
    if (!doc.frames[from] || !doc.frames[to]) throw new Error("These frames do not exist any more");
    const added = tweenFrames(doc, from, to, count);
    doc.frames.splice(from + 1, 0, ...added);
    doc.clips = shiftClips(doc.clips, from + 1, count).map((c) => (c.to === from ? { ...c, to: c.to + count } : c));
    /* time is shared, so the clip keeps its pace */
    const each = Math.max(20, Math.round(doc.frames[from].ms / (count + 1)));
    for (let i = from; i <= from + count; i++) doc.frames[i].ms = each;
    changed = range(from + 1, count);
    split("inbetween", changed, [from, to > from ? to + count : to]);
  } else {
    /* remarks say themselves which frames they are about */
    const asked = params.remarks?.length ? (params.remarks.every((r) => r.frames) ? [...new Set(params.remarks.flatMap((r) => r.frames!))].sort((a, b) => a - b) : undefined) : params.frames;
    const known = asked?.filter((f) => doc.frames[f]);
    changed = known?.length ? known : range(0, doc.frames.length);
    split("edit", changed, [0]);
    /* an outfit changes on its own layer, never on the body */
    const layer = named >= 0 ? named : dressed ? doc.layers.findLastIndex((l) => !l.guide) : undefined;
    if (layer !== undefined) for (const s of steps) s.layer = layer;
    if (layer !== undefined) { looks({ editable: changed, context: [0], layer }); return { doc, steps }; }
  }
  for (let pass = 0; pass < params.passes; pass++) split("review", changed, [0]);
  return { doc, steps };
};

/** The document of the sprite, or of the take this job starts from. */
const startDoc = (job: Pick<Job, "params" | "spriteId">): SpriteDoc => (job.params.takeId ? fromWire(store.getTake(job.params.takeId).doc) : store.getDoc(job.spriteId));

const phaseOf = (step: Step, index: number, all: Step[], doc: SpriteDoc): string => {
  if (step.mode === "review") return "Checking its own drawing";
  if (step.layer !== undefined && !isOutfit(doc)) return `Drawing ${doc.layers[step.layer].guide ? "the whole" : doc.layers[step.layer].name}`;
  const drawing = all.filter((s) => s.mode !== "review").length;
  return drawing > 1 ? `Drawing part ${index + 1} of ${drawing}` : "Drawing";
};

/** Work that was planned for a painter, cut the way a model wants it that writes the pixels. What is drawn stays. */
const recut = (work: Work): Work => ({
  ...work, whole: undefined,
  steps: work.steps.flatMap((s, n): Step[] => {
    if (n < work.next) return [s];
    const { parts, ...step } = s;
    if (parts) return step.mode === "review" ? [step] : parts.map((layer) => ({ ...step, layer }));
    return Array.from({ length: Math.ceil(s.editable.length / FRAMES_PER_STEP) }, (_, i) => ({ ...s, editable: s.editable.slice(i * FRAMES_PER_STEP, (i + 1) * FRAMES_PER_STEP) }));
  }),
});
/** Whether Sprite Forge makes the next step as one painting, or a model writes its pixels. */
const goesWhole = async (job: Job, work: Work | undefined): Promise<boolean> => {
  if (!isForge(job.choice.credentialId)) return false;
  const way = await wayOf(job.choice);
  /* what was begun in pixels ends in pixels, or half of it would look different */
  if (way === "paint") return partsOf(job.choice.model).agent.paints || !work?.next || !!work.whole;
  /* without a painter it can still look over what was painted, or make something of what another agent left */
  return way === "read" && !!work?.whole && (work.steps[work.next]?.mode === "review" || (hasPictures(folderOf(job.id)) && !hasThread(job.id, job.choice)));
};
const WROTE = "The painters had nothing left, so the pixels were written instead.";
const begin = (job: Job, whole: boolean): Work => {
  const { doc, steps } = plan(startDoc(job), job.kind, job.params, whole);
  return { doc: toWire(doc), steps, next: 0, notes: [], ...(whole ? { whole } : {}) };
};

/** A limit that is over before anybody would mind; one that doesn't say is short with a provider, and long with a plan. */
const passesSoon = (job: Job, error: LlmError): boolean => (error.retryAfterMs ?? (isForge(job.choice.credentialId) ? Number.POSITIVE_INFINITY : 60_000)) <= 10 * 60_000;

const run = async (job: Job): Promise<void> => {
  const controller = new AbortController();
  const { signal } = controller;
  running.set(job.id, controller);
  put({ ...job, status: "running", startedAt: Date.now(), error: undefined, retryAt: undefined });
  try {
    let work = loadWork(job.id);
    const written = async (): Promise<string[]> => (isForge(job.choice.credentialId) && (await wayOf(job.choice)) === "read" ? [WROTE] : []);
    while (!work || work.next < work.steps.length) {
      const whole = await goesWhole(job, work);
      /* the other kind of model goes on: it wants the work cut its own way */
      if (!work || (!work.next && !!work.whole !== whole)) { work = begin(job, whole); if (!whole) work.notes.push(...(await written())); saveWork(job.id, work); }
      else if (work.whole && !whole) { work = recut(work); work.notes.push(...(await written())); saveWork(job.id, work); }
      const step: Step = work.steps[work.next];
      let result: { doc: SpriteDoc; notes: string[] };
      try {
        result = await (whole ? forge : perform)(job, work, step, signal);
      } catch (error) {
        if (signal.aborted || !(error instanceof LlmError)) throw error;
        /* whoever directs still has an allowance of its own, and draws with that */
        if (error instanceof NobodyPaints && step.mode !== "review" && (await wayOf(job.choice)) === "read") {
          work = work.next ? recut(work) : begin(job, false);
          work.notes.push(WROTE);
          saveWork(job.id, work);
          continue;
        }
        /* a drawing that is finished is worth keeping even when the second look failed, or would have to wait for hours */
        if (step.mode !== "review" || error.kind === "auth" || (error.kind === "limit" && passesSoon(job, error))) throw error;
        if (error.kind === "limit" && !(error instanceof NobodyPaints && !partsOf(job.choice.model).agent.paints)) pause(job, error.message, error.retryAfterMs);
        work.notes.push(`The second look was skipped: ${error.message}`);
        work.next = work.steps.length;
        saveWork(job.id, work);
        break;
      }
      work = { ...work, doc: toWire(result.doc), next: work.next + 1, notes: [...work.notes, ...result.notes] };
      work = lookAgain(job, carriedOn(job, work, step));
      saveWork(job.id, work);
      paused.delete(laneOf(job.choice));
    }
    finish(job, work);
  } catch (error) {
    if (signal.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    const current = rested(jobs.get(job.id) ?? job);
    if (error instanceof LlmError && error.kind === "limit") {
      pause(job, message, error.retryAfterMs);
      put({ ...current, status: "waiting", error: message, retryAt: paused.get(laneOf(job.choice))?.until });
    } else if (error instanceof Disconnected || (error instanceof LlmError && error.kind === "auth")) {
      pause(job, message, "forever");
      put({ ...current, status: "waiting", error: message, retryAt: undefined });
    } else {
      put({ ...current, status: "failed", error: message, endedAt: Date.now() });
    }
  } finally {
    running.delete(job.id);
    live.delete(job.id);
    if (!loadWork(job.id)) clearFolder(job.id);
    pump();
  }
};

/** After the first frame of an outfit is drawn, all others get it. */
const carriedOn = (job: Job, work: Work, step: Step): Work => {
  if (job.kind !== "draw" || step.mode !== "draw" || step.editable.length !== 1 || step.editable[0] !== 0 || work.doc.frames.length < 2) return work;
  const doc = fromWire(work.doc);
  return isOutfit(doc) ? { ...work, doc: toWire(carryOutfit(doc, 0, range(1, doc.frames.length - 1))) } : work;
};

const MOTION = ["pop", "tear", "reach", "loose", "baseline", "recolour"];
/** What was measured in frames of a job, that a repair or another look could change. */
const measured = (job: Job, doc: SpriteDoc, frames: ReadonlySet<number>): Finding[] =>
  runChecks(doc, store.contextFor(store.getMeta(job.spriteId).kind, store.projectFor(store.getMeta(job.spriteId)))).flatMap((f) => {
    const mine = f.frames?.filter((i) => frames.has(i));
    return f.frames ? (mine!.length ? [{ ...f, frames: mine! }] : []) : [f];
  });
/** Frames that still jump, tear, change colour or come loose after the last look get one more, by themselves. */
const lookAgain = (job: Job, work: Work): Work => {
  const last = work.steps.at(-1);
  if (work.again || !job.params.passes || work.next < work.steps.length || last?.mode !== "review" || last.parts) return work;
  const { doc, done } = tidied(job, fromWire(work.doc), last.editable);
  const bad = measured(job, doc, new Set(last.editable)).filter((f) => MOTION.includes(f.code));
  if (!bad.length) return work;
  const frames = [...new Set(bad.flatMap((f) => f.frames ?? []))].sort((a, b) => a - b).slice(0, FRAMES_PER_STEP);
  return { ...work, doc: toWire(doc), again: true, repaired: done, steps: [...work.steps, { ...last, editable: frames }] };
};
/** Repairs with one right answer, on frames that were just drawn: nobody has to turn a drawing down for them. */
const REPAIRS: Partial<Record<NonNullable<Finding["fix"]>, string>> = { snap: "colours moved to the palette", strays: "loose pixels taken away", baseline: "feet put on the ground line" };
const tidied = (job: Job, given: SpriteDoc, frames: readonly number[]): { doc: SpriteDoc; done: string[] } => {
  const doc = cloneDoc(given);
  const done: string[] = [];
  /* what a person asked for in a finished drawing is not for a program to undo */
  if (job.kind === "edit" || job.kind === "fix") return { doc, done };
  const ramps = store.projectFor(store.getMeta(job.spriteId)).palette;
  for (const fix of ["snap", "strays", "baseline"] as const) for (const f of measured(job, doc, new Set(frames)).filter((x) => x.fix === fix)) {
    applyFix(doc, f, ramps);
    if (!done.includes(REPAIRS[fix]!)) done.push(REPAIRS[fix]!);
  }
  return { doc, done };
};

const finish = (job: Job, work: Work): void => {
  const meta = store.getMeta(job.spriteId);
  const project = store.projectFor(meta);
  const drawn = [...new Set(work.steps.filter((s) => s.mode !== "review").flatMap((s) => s.editable))];
  const last = tidied(job, fromWire(work.doc), drawn);
  let { doc } = last;
  const done = [...new Set([...(work.repaired ?? []), ...last.done])];
  if (done.length) work.notes.push(`Repaired by itself: ${done.join(", ")}.`);
  if (meta.kind === "boss" && doc.layers.length > 1) {
    /* the plan has done its work once the parts stand for themselves */
    doc = withJoints(doc);
    if (doc.layers.some((l, i) => !l.guide && doc.frames[0].cels[i].some((v) => v))) doc.layers = doc.layers.map((l) => (l.guide === "design" ? { ...l, hidden: true } : l));
  }
  compactColors(doc);
  const findings = runChecks(doc, store.contextFor(meta.kind, project));
  const first = isBlank(store.getDoc(job.spriteId));
  if (first) publish({ type: "sprite", sprite: store.saveDoc(job.spriteId, doc) });
  const take = store.createTake({
    spriteId: job.spriteId, jobId: job.id, label: job.modelLabel, note: work.notes.join(" "), status: first ? "used" : "open", remark: "", doc, findings,
  });
  dropWork(job.id);
  put({ ...rested(jobs.get(job.id) ?? job), status: "done", endedAt: Date.now(), takeId: take.id });
  publish({ type: "take", spriteId: job.spriteId });
  publish({ type: "sprite", sprite: store.getMeta(job.spriteId) });
};

const taskFor = (job: Job, doc: SpriteDoc, step: Step): Task => {
  const meta = store.getMeta(job.spriteId);
  const project = store.projectFor(meta);
  const descriptions = new Map((job.params.clips ?? []).map((c) => [c.name, c] as const));
  const planned = doc.clips.map((c): PlanClip & { at: number } => {
    const known = descriptions.get(c.name);
    const length = c.to - c.from + 1;
    return { name: c.name, loop: c.loop, ms: doc.frames[c.from].ms, at: c.from, frames: known?.frames.length === length ? known.frames : range(1, length).map((n) => `${n} of ${length}`) };
  });
  /* something that looks different is no example for the rest; it follows its own kind, and without any the game's finish */
  const shown = store.listSprites(job.projectId).filter((s) => s.example && s.id !== job.spriteId);
  const alike = shown.filter((s) => sameLook(s.look, meta.look));
  const examples = (alike.length ? alike : meta.look ? shown.filter((s) => !s.look) : [])
    .sort((a, b) => Number(b.kind === meta.kind) - Number(a.kind === meta.kind))
    .slice(0, 3)
    .map((s) => ({ name: s.name, doc: store.getDoc(s.id) }));
  const wanted = new Set(job.params.referenceIds ?? []);
  const own = meta.look?.references;
  /* only six go along; those somebody chose for this come first */
  const pictures = store.listReferences(job.projectId).filter((r) => wanted.has(r.id) || (own ? own.includes(r.id) : r.always))
    .sort((a, b) => Number(wanted.has(b.id)) - Number(wanted.has(a.id))).slice(0, 6)
    .map((r) => ({ name: r.name, note: r.note, png: store.referencePng(r.id), ...(own?.includes(r.id) ? { own: true } : {}) }));
  return {
    project, name: meta.name, kind: meta.kind, brief: meta.brief, instructions: job.params.instructions, doc, editable: step.editable, mode: step.mode,
    context: step.context, plan: planned, examples, pictures, ...(step.layer === undefined ? {} : { layer: step.layer }), ...(step.parts ? { parts: step.parts } : {}),
    remarks: (job.params.remarks ?? []).map((r) => ({ ...r, at: Math.min(r.at, doc.frames.length - 1) })).filter((r) => !r.frames || r.frames.some((f) => step.editable.includes(f))),
    turnedDown: store.listTakes(job.spriteId).filter((t) => t.status === "rejected" && t.remark).map((t) => t.remark).slice(0, 6),
  };
};

const perform = async (job: Job, work: Work, step: Step, signal: AbortSignal): Promise<{ doc: SpriteDoc; notes: string[] }> => {
  const project = store.projectFor(store.getMeta(job.spriteId));
  const { credentialId, model, effort } = job.choice;
  const base = fromWire(work.doc);
  const sight = `${credentialId}/${model}`;
  let renewed = false;
  for (let attempt = 1; ; attempt++) {
    const doc = cloneDoc(base);
    const parts = buildParts(taskFor(job, doc, step));
    /* new frames of a clip begin as a copy, so a model that only moves an arm keeps the rest */
    if (step.mode === "draw" && step.context.length && !isOutfit(doc))
      for (const i of step.editable) {
        const { id, ms } = doc.frames[i];
        doc.frames[i] = { ...cloneFrame(doc.frames[step.context[0]], id), ms };
      }
    const signs = doc.colors;
    const state: LiveState = { base: toWire(doc), text: "", editable: step.editable, grow: false, phase: phaseOf(step, work.next, work.steps, doc) };
    live.set(job.id, state);
    publish({ type: "live-reset", jobId: job.id });
    const painter = new Painter(doc, { ramps: project.palette, lock: project.lock, editable: new Set(step.editable), ...(step.layer === undefined ? {} : { layer: step.layer }) });
    /* the signs the prompt already explained */
    const preface = prefaceFor(signs);
    painter.feed(preface);
    state.text = preface;
    let pending = "";
    let sentAt = 0;
    const flush = () => {
      if (!pending) return;
      publish({ type: "live", jobId: job.id, at: state.text.length, text: pending });
      state.text += pending;
      pending = "";
      sentAt = performance.now();
    };
    try {
      const ask: Ask = { model, ...(effort ? { effort } : {}), system: SYSTEM, parts: blind.has(sight) ? withoutPictures(parts) : parts, signal };
      for await (const text of isForge(credentialId) ? writeWith(job.id, job.choice, ask) : streamText(await access(credentialId), ask)) {
        signal.throwIfAborted();
        painter.feed(text);
        pending += text;
        if (performance.now() - sentAt > 40) flush();
        if (painter.finished) break;
      }
      painter.end();
      flush();
      if (painter.touched.size === 0 && step.mode !== "review") {
        const said = state.text.slice(preface.length).trim().slice(0, 160);
        throw new LlmError("other", said ? `The model answered without drawing: “${said}”` : "The model sent an empty answer.");
      }
      return { doc, notes: painter.notes };
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof LlmError && error.kind === "images" && !blind.has(sight)) { blind.add(sight); continue; }
      if (error instanceof LlmError && error.kind === "auth" && !renewed && getCredential(credentialId).provider === "chatgpt") {
        renewed = true;
        await access(credentialId, true);
        continue;
      }
      const dropped = error instanceof TypeError || (error instanceof LlmError && error.kind === "busy");
      if (!dropped || attempt >= 4) throw error;
      state.phase = "The provider is busy, trying again";
      publish({ type: "live-reset", jobId: job.id });
      await sleep(error instanceof LlmError && error.retryAfterMs ? Math.min(error.retryAfterMs, 60_000) : RETRY_MS * 3 ** (attempt - 1), signal);
    }
  }
};

/** One drawing by Sprite Forge. Its folder stays until the job is over, so an interrupted one goes on where it was. */
const forge = async (job: Job, work: Work, step: Step, signal: AbortSignal): Promise<{ doc: SpriteDoc; notes: string[] }> => {
  const doc = fromWire(work.doc);
  const task = taskFor(job, doc, step);
  const review = step.mode === "review";
  const dir = folderOf(job.id);
  /* it has looked at its own work all along; a second look is for what the program measured, and it hears each thing once */
  const askedFile = join(dir, "asked.json");
  const asked: string[] = existsSync(askedFile) ? JSON.parse(readFileSync(askedFile, "utf8")) : [];
  const at = join(dir, "step.txt");
  const here = existsSync(at) ? readFileSync(at, "utf8") : "";
  const interrupted = here === String(work.next);
  const found = review ? problems(task).filter((f) => interrupted || !asked.includes(f.text)) : [];
  if (review && !found.length) return { doc, notes: [] };
  const state: LiveState = { base: toWire(doc), text: "", editable: step.editable, grow: false, phase: "Getting ready" };
  live.set(job.id, state);
  const show = () => publish({ type: "live-reset", jobId: job.id });
  show();
  /* the one who drew it is asked again; anybody else starts from the drawing as it is */
  const begun = review && hasThread(job.id, job.choice) ? deliveredAt(dir) : 0;
  let seen = begun;
  let prompt = "";
  if (!interrupted && !(review && begun)) {
    prompt = layOut(dir, task, "{guide}");
    writeFileSync(join(dir, "prompt.txt"), prompt);
    seen = 0;
  } else prompt = readFileSync(join(dir, "prompt.txt"), "utf8");
  writeFileSync(at, String(work.next));
  if (review) writeFileSync(askedFile, JSON.stringify([...asked, ...found.map((f) => f.text)]));
  const send = (followUp?: string) => direct({
    jobId: job.id, choice: job.choice, signal, followUp,
    prompt: (guide) => prompt.replace("{guide}", () => guide.replaceAll("{pictures}", String(pictureBudget(task)))),
    say: (phase) => { if (state.phase !== phase) { state.phase = phase; show(); } },
    worked: () => {
      const now = deliveredAt(dir);
      if (now <= seen) return;
      /* half written, or not right yet: the next one may be */
      try { state.base = toWire(takeIn(dir, doc, step.editable, step)); seen = now; show(); } catch { /* wait */ }
    },
  });
  /* an earlier run of another agent got as far as delivering this; a second one would only make it again */
  if (!review && interrupted && deliveredAt(dir) && !hasThread(job.id, job.choice)) {
    try { return { doc: takeIn(dir, doc, step.editable, step), notes: ["Delivered before the model was changed."] }; } catch { /* not all of it */ }
  }
  /* what was delivered counts, whatever happened to the agent afterwards */
  const before = review ? deliveredAt(dir) : 0;
  const saved = (error: unknown): { doc: SpriteDoc; notes: string[] } => {
    if (signal.aborted || !(error instanceof LlmError) || deliveredAt(dir) <= before) throw error;
    try { return { doc: takeIn(dir, doc, step.editable, step), notes: [`It was stopped after it had delivered this: ${error.message}`] }; } catch { throw error; }
  };
  let said: string;
  try { said = await send(interrupted ? "You were interrupted. Look at what is there and go on; deliver when it is done." : review ? secondLook(found, task) : undefined); } catch (error) { return saved(error); }
  /* the agent may go on when whoever paints for it has nothing left; that passes, so it is no failure */
  const spent = () => { if (!deliveredAt(dir) && /usage limit|rate.?limit|quota|exhausted/i.test(said)) { const nobody = new NobodyPaints(said); usedUp(job.choice, nobody.retryAfterMs); throw nobody; } };
  spent();
  if (!review && !deliveredAt(dir)) try { said = await send("Nothing was delivered: out/ has no result. Finish what is missing and run the delivery now; say why if it can't be done."); } catch (error) { return saved(error); }
  spent();
  if (!deliveredAt(dir)) throw new LlmError("other", said ? `Nothing was delivered: “${said.slice(0, 200)}”` : "Sprite Forge delivered nothing.");
  return { doc: takeIn(dir, doc, step.editable, step), notes: said ? [said.replace(/\s+/g, " ").slice(0, 500)] : [] };
};

const RETRY_MS = Number(process.env.SPRITELY_RETRY_MS ?? 4000);

const withoutPictures = (parts: Part[]): Part[] => parts.filter((p) => p.type === "text");

const prefaceFor = (colors: readonly string[]): string =>
  colors.length ? `${colors.slice(0, SIGNS.length).map((hex, i) => `@key ${SIGNS[i]} ${hex}`).join("\n")}\n` : "";
