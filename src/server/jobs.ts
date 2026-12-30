/**
 * The drawing queue. A sheet is drawn clip by clip and saved after each step,
 * so a usage limit, a crash or a restart costs one step and not the sheet.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runChecks } from "../shared/checks.ts";
import { blankFrame, cloneDoc, cloneFrame, compactColors, type DocWire, fromWire, isBlank, newDoc, shiftClips, type SpriteDoc, toWire, uid } from "../shared/doc.ts";
import { modelLabel, signature } from "../shared/models.ts";
import { Painter, SIGNS } from "../shared/script.ts";
import type { PlanClip } from "../shared/templates.ts";
import { tweenFrames } from "../shared/tween.ts";
import type { Job, JobKind, JobParams, LiveState, ModelChoice } from "../shared/types.ts";
import { publish } from "./bus.ts";
import { access, getCredential, listCredentials } from "./credentials.ts";
import * as store from "./db.ts";
import { canPaint, clearFolder, direct, folderOf, hasThread, partsOf, sweepFolders, writeWith } from "./forge.ts";
import { deliveredAt, layOut, pictureBudget, problems, secondLook, takeIn } from "./forge-brief.ts";
import { type Ask, LlmError, type Part, streamText, waitFrom } from "./llm.ts";
import { Disconnected } from "./oauth.ts";
import { buildParts, SYSTEM, type Task } from "./prompt.ts";

/** One request: which frames it draws, or looks at again. */
interface Step { mode: Task["mode"]; editable: number[]; context: number[] }
/** Where a job is; kept in the database between steps. */
interface Work { doc: DocWire; steps: Step[]; next: number; notes: string[]; whole?: boolean }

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

const PER_CONNECTION = 3;
/** Frames one request draws at most; more in one answer gets sloppy. */
const FRAMES_PER_STEP = 8;

const jobs = new Map<string, Job>();
const running = new Map<string, AbortController>();
const live = new Map<string, LiveState>();
/** Connections that wait: until a time, or (undefined) until somebody does something. */
const paused = new Map<string, { until?: number; tries: number; reason: string }>();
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
    status: "queued", createdAt: Date.now(),
  };
  put(job);
  pump();
  return job;
};

/** Stops a job. What it finished so far is thrown away. */
export const cancel = (id: string): Job => {
  const job = store.getJob(id);
  if (["done", "failed", "cancelled"].includes(job.status)) return job;
  put({ ...job, status: "cancelled", endedAt: Date.now(), error: undefined, retryAt: undefined });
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
    put({ ...old, choice: next, status: "queued", error: undefined, retryAt: undefined, endedAt: undefined, modelLabel: label });
  }
  pump();
};

/** Something about a connection changed: try it again. */
export const wake = (credentialId: string): void => {
  for (const lane of [...paused.keys()]) if (lane === credentialId || lane.startsWith(`${credentialId}/`)) paused.delete(lane);
  for (const job of jobs.values())
    if (job.choice.credentialId === credentialId && job.status === "waiting") put({ ...job, status: "queued", error: undefined, retryAt: undefined });
  pump();
};

export const forgetSprite = (spriteId: string): void => {
  for (const job of [...jobs.values()]) if (job.spriteId === spriteId) { running.get(job.id)?.abort(); jobs.delete(job.id); }
};

export const resume = (): void => {
  for (const job of store.unfinishedJobs()) put({ ...job, status: "queued", retryAt: undefined, error: undefined });
  sweepFolders(new Set(jobs.keys()));
  pump();
};

const pump = (): void => {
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
      if (job.status !== "waiting" || job.retryAt !== stop.until) put({ ...job, status: "waiting", error: stop.reason, retryAt: stop.until });
      continue;
    }
    const credential = listCredentials().find((c) => c.id === job.choice.credentialId);
    if (!credential) {
      if (job.status !== "waiting") put({ ...job, status: "waiting", error: "This model connection was removed. Pick another model.", retryAt: undefined });
      continue;
    }
    /* after a limit, one job tests the water before the others follow */
    const most = stop ? 1 : credential.provider === "ollama" ? 1 : PER_CONNECTION;
    if ((busy.get(id) ?? 0) >= most) {
      if (job.status !== "queued") put({ ...job, status: "queued", error: undefined, retryAt: undefined });
      continue;
    }
    busy.set(id, (busy.get(id) ?? 0) + 1);
    void run(job);
  }
  if (Number.isFinite(nextWake)) timer = setTimeout(pump, Math.max(200, nextWake - now));
};

const pause = (lane: string, reason: string, wait?: number | "forever"): void => {
  /* jobs that were already under way hit the same limit; that is one event */
  if ((paused.get(lane)?.until ?? 0) > Date.now()) return;
  const tries = (paused.get(lane)?.tries ?? 0) + 1;
  const delay = wait === "forever" ? undefined : (wait ?? Math.min(30 * 60_000, 60_000 * 2 ** (tries - 1)));
  paused.set(lane, { reason, tries, ...(delay === undefined ? {} : { until: Date.now() + delay }) });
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
  }
  for (let pass = 0; pass < params.passes; pass++) split("review", changed, [0]);
  return { doc, steps };
};

/** The document of the sprite, or of the take this job starts from. */
const startDoc = (job: Job): SpriteDoc => (job.params.takeId ? fromWire(store.getTake(job.params.takeId).doc) : store.getDoc(job.spriteId));

const phaseOf = (step: Step, index: number, all: Step[]): string => {
  if (step.mode === "review") return "Checking its own drawing";
  const drawing = all.filter((s) => s.mode !== "review").length;
  return drawing > 1 ? `Drawing part ${index + 1} of ${drawing}` : "Drawing";
};

const run = async (job: Job): Promise<void> => {
  const controller = new AbortController();
  const { signal } = controller;
  running.set(job.id, controller);
  put({ ...job, status: "running", startedAt: job.startedAt ?? Date.now(), error: undefined, retryAt: undefined });
  try {
    let work = loadWork(job.id);
    const whole = isForge(job.choice.credentialId) && (await canPaint(job.choice));
    /* nothing is drawn yet and the other kind of model goes on: it wants the work cut its own way */
    if (!work || (work.next === 0 && !!work.whole !== whole)) {
      const { doc, steps } = plan(startDoc(job), job.kind, job.params, whole);
      work = { doc: toWire(doc), steps, next: 0, notes: [], ...(whole ? { whole } : {}) };
      saveWork(job.id, work);
    }
    while (work.next < work.steps.length) {
      const step = work.steps[work.next];
      let result: { doc: SpriteDoc; notes: string[] };
      try {
        result = await (whole ? forge : perform)(job, work, step, signal);
      } catch (error) {
        /* a drawing that is finished is worth keeping even when the second look failed for good */
        if (signal.aborted || step.mode !== "review" || !(error instanceof LlmError) || error.kind === "limit" || error.kind === "auth") throw error;
        work.notes.push(`The second look was skipped: ${error.message}`);
        work.next = work.steps.length;
        saveWork(job.id, work);
        break;
      }
      work = { ...work, doc: toWire(result.doc), next: work.next + 1, notes: [...work.notes, ...result.notes] };
      saveWork(job.id, work);
      paused.delete(laneOf(job.choice));
    }
    finish(job, work);
  } catch (error) {
    if (signal.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    const current = jobs.get(job.id) ?? job;
    if (error instanceof LlmError && error.kind === "limit") {
      pause(laneOf(job.choice), message, error.retryAfterMs);
      put({ ...current, status: "waiting", error: message, retryAt: paused.get(laneOf(job.choice))?.until });
    } else if (error instanceof Disconnected || (error instanceof LlmError && error.kind === "auth")) {
      pause(laneOf(job.choice), message, "forever");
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

const finish = (job: Job, work: Work): void => {
  const project = store.getProject(job.projectId);
  const meta = store.getMeta(job.spriteId);
  const doc = fromWire(work.doc);
  compactColors(doc);
  const findings = runChecks(doc, store.contextFor(meta.kind, project));
  const first = isBlank(store.getDoc(job.spriteId));
  if (first) publish({ type: "sprite", sprite: store.saveDoc(job.spriteId, doc) });
  const take = store.createTake({
    spriteId: job.spriteId, jobId: job.id, label: job.modelLabel, note: work.notes.join(" "), status: first ? "used" : "open", remark: "", doc, findings,
  });
  dropWork(job.id);
  put({ ...(jobs.get(job.id) ?? job), status: "done", endedAt: Date.now(), takeId: take.id });
  publish({ type: "take", spriteId: job.spriteId });
  publish({ type: "sprite", sprite: store.getMeta(job.spriteId) });
};

const taskFor = (job: Job, doc: SpriteDoc, step: Step): Task => {
  const project = store.getProject(job.projectId);
  const meta = store.getMeta(job.spriteId);
  const descriptions = new Map((job.params.clips ?? []).map((c) => [c.name, c] as const));
  const planned = doc.clips.map((c): PlanClip & { at: number } => {
    const known = descriptions.get(c.name);
    const length = c.to - c.from + 1;
    return { name: c.name, loop: c.loop, ms: doc.frames[c.from].ms, at: c.from, frames: known?.frames.length === length ? known.frames : range(1, length).map((n) => `${n} of ${length}`) };
  });
  const examples = store.listSprites(job.projectId)
    .filter((s) => s.example && s.id !== job.spriteId)
    .sort((a, b) => Number(b.kind === meta.kind) - Number(a.kind === meta.kind))
    .slice(0, 3)
    .map((s) => ({ name: s.name, doc: store.getDoc(s.id) }));
  const wanted = new Set(job.params.referenceIds ?? []);
  const pictures = store.listReferences(job.projectId).filter((r) => r.always || wanted.has(r.id)).slice(0, 6)
    .map((r) => ({ name: r.name, note: r.note, png: store.referencePng(r.id) }));
  return {
    project, name: meta.name, kind: meta.kind, brief: meta.brief, instructions: job.params.instructions, doc, editable: step.editable, mode: step.mode,
    context: step.context, plan: planned, examples, pictures,
    remarks: (job.params.remarks ?? []).map((r) => ({ ...r, at: Math.min(r.at, doc.frames.length - 1) })).filter((r) => !r.frames || r.frames.some((f) => step.editable.includes(f))),
    turnedDown: store.listTakes(job.spriteId).filter((t) => t.status === "rejected" && t.remark).map((t) => t.remark).slice(0, 6),
  };
};

const perform = async (job: Job, work: Work, step: Step, signal: AbortSignal): Promise<{ doc: SpriteDoc; notes: string[] }> => {
  const project = store.getProject(job.projectId);
  const { credentialId, model, effort } = job.choice;
  const base = fromWire(work.doc);
  const sight = `${credentialId}/${model}`;
  let renewed = false;
  for (let attempt = 1; ; attempt++) {
    const doc = cloneDoc(base);
    const parts = buildParts(taskFor(job, doc, step));
    /* new frames of a clip begin as a copy, so a model that only moves an arm keeps the rest */
    if (step.mode === "draw" && step.context.length)
      for (const i of step.editable) {
        const { id, ms } = doc.frames[i];
        doc.frames[i] = { ...cloneFrame(doc.frames[step.context[0]], id), ms };
      }
    const signs = doc.colors;
    const state: LiveState = { base: toWire(doc), text: "", editable: step.editable, grow: false, phase: phaseOf(step, work.next, work.steps) };
    live.set(job.id, state);
    publish({ type: "live-reset", jobId: job.id });
    const painter = new Painter(doc, { ramps: project.palette, lock: project.lock, editable: new Set(step.editable) });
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
      try { state.base = toWire(takeIn(dir, doc, step.editable)); seen = now; show(); } catch { /* wait */ }
    },
  });
  let said = await send(interrupted ? "You were interrupted. Look at what is there and go on; deliver when it is done." : review ? secondLook(found, task) : undefined);
  /* the agent may go on when whoever paints for it has nothing left; that passes, so it is no failure */
  const spent = () => { if (!deliveredAt(dir) && /usage limit|rate.?limit|quota|exhausted/i.test(said)) throw new LlmError("limit", `Nobody can paint right now: “${said.slice(-300)}”`, waitFrom(said)); };
  spent();
  if (!review && !deliveredAt(dir)) said = await send("Nothing was delivered: out/ has no result. Finish what is missing and run the delivery now; say why if it can't be done.");
  spent();
  if (!deliveredAt(dir)) throw new LlmError("other", said ? `Nothing was delivered: “${said.slice(0, 200)}”` : "Sprite Forge delivered nothing.");
  return { doc: takeIn(dir, doc, step.editable), notes: said ? [said.replace(/\s+/g, " ").slice(0, 500)] : [] };
};

const RETRY_MS = Number(process.env.SPRITELY_RETRY_MS ?? 4000);

const withoutPictures = (parts: Part[]): Part[] => parts.filter((p) => p.type === "text");

const prefaceFor = (colors: readonly string[]): string =>
  colors.length ? `${colors.slice(0, SIGNS.length).map((hex, i) => `@key ${SIGNS[i]} ${hex}`).join("\n")}\n` : "";
