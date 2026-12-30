import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { version } from "../../package.json";
import type { SpriteKind } from "../shared/checks.ts";
import { addClips, type DocWire, fromWire, MAX_SIDE, newDoc, type SpriteDoc, uid } from "../shared/doc.ts";
import { lookOf, type OwnLook } from "../shared/look.ts";
import { MAX_PARALLEL, PROVIDERS, type ProviderId } from "../shared/models.ts";
import { outfitFor } from "../shared/outfit.ts";
import { destinationOf, fullPath } from "../shared/places.ts";
import { DEFAULT_PALETTE, normalizeHex, parsePalette, type Ramp } from "../shared/palette.ts";
import { readRemarks } from "../shared/remarks.ts";
import { borderFits } from "../shared/staging.ts";
import { type LayerPlan, LAYERS } from "../shared/templates.ts";
import { type Credential, DEFAULT_EXPORT, type ExportOptions, type Job, type JobParams, type ModelChoice, type Project } from "../shared/types.ts";
import { publish, subscribe } from "./bus.ts";
import * as credentials from "./credentials.ts";
import * as store from "./db.ts";
import { forgeModels, forgeStatus, whatIsMissing } from "./forge.ts";
import { buildExport, fileName, writePlaces, zip } from "./export.ts";
import { listFiles, listFolders, settle, textFile, wholeFile } from "./files.ts";
import * as jobs from "./jobs.ts";
import { readModels } from "./llm.ts";
import { lockData } from "./lock.ts";
import { agentTools } from "./mcp.ts";
import { finishChatGpt, finishOpenRouter, startChatGpt, startOpenRouter } from "./oauth.ts";

const PORT = Number(process.env.PORT ?? 4400);
const DIST = process.env.SPRITELY_DIST ?? join(import.meta.dir, "../../dist");
const DESKTOP = !!process.env.SPRITELY_DESKTOP;
lockData();

class Bad extends Error {}
type Handler = (context: { params: string[]; body: any; url: URL; request: Request }) => unknown;
const routes: [string, RegExp, Handler][] = [];
const on = (route: string, handler: Handler) => {
  const [method, path] = route.split(" ");
  routes.push([method, new RegExp(`^/api${path.replace(/:\w+/g, "([\\w-]+)")}$`), handler]);
};

const str = (v: unknown, most = 20_000): string => (typeof v === "string" ? v.slice(0, most) : "");
const int = (v: unknown, low: number, high: number, otherwise: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== null && v !== "" ? Math.min(high, Math.max(low, n)) : otherwise;
};
const ids = (body: any): string[] => {
  if (!Array.isArray(body?.ids) || body.ids.some((i: unknown) => typeof i !== "string")) throw new Bad("Nothing was chosen");
  return body.ids;
};
const KINDS = ["character", "creature", "item", "prop", "tile", "effect", "outfit", "background", "boss", "interface"];
const kind = (v: unknown): SpriteKind => (KINDS.includes(v as string) ? (v as SpriteKind) : "item");
const ramps = (v: unknown): Ramp[] => {
  if (!Array.isArray(v)) throw new Bad("That is not a palette");
  return v.map((r: any) => ({
    name: str(r?.name, 40).toLowerCase().replace(/[^a-z_-]+/g, "") || "colour",
    colors: (Array.isArray(r?.colors) ? r.colors : []).flatMap((c: unknown) => normalizeHex(String(c)) ?? []),
    ...(r?.use ? { use: str(r.use, 120) } : {}),
  })).filter((r) => r.colors.length);
};
/** What one sprite has instead of the project; nothing when that is empty. */
const ownLook = (v: any, projectId: string): OwnLook | undefined => {
  if (!v || typeof v !== "object") return undefined;
  const style = str(v.style).trim();
  const known = new Set(store.listReferences(projectId).map((r) => r.id));
  if (Array.isArray(v.references) && v.references.some((r: unknown) => !known.has(r as string))) throw new Bad("A reference picture does not exist any more");
  const look: OwnLook = {
    ...(style ? { style } : {}), ...(v.palette ? { palette: ramps(v.palette) } : {}),
    ...(Array.isArray(v.references) ? { references: [...new Set<string>(v.references)].slice(0, 6) } : {}),
  };
  return Object.keys(look).length ? look : undefined;
};
const announce = (id: string) => { const sprite = store.getMeta(id); publish({ type: "sprite", sprite }); return sprite; };

/* ---- projects ---- */

on("GET /state", () => ({ projects: store.listProjects(), credentials: credentials.listCredentials() }));
/** Whether somebody decided how this project looks. Agents have to, before they may have anything drawn. */
const lookKey = (id: string) => `look:${id}`;
const looksSet = (p: Project): boolean => !!store.getSetting(lookKey(p.id)) || p.style !== store.DEFAULT_STYLE || JSON.stringify(p.palette) !== JSON.stringify(DEFAULT_PALETTE);
const noteLook = (id: string, change: Partial<Project>) => { if (change.style?.trim() || change.palette?.length) store.setSetting(lookKey(id), "set"); };
on("GET /projects/:id", ({ params: [id] }) => ({
  project: store.getProject(id), configured: looksSet(store.getProject(id)), sprites: store.listSprites(id), jobs: store.listJobs(id), references: store.listReferences(id),
}));

const projectPatch = (b: any): Partial<Project> => ({
  ...(b.name !== undefined ? { name: str(b.name, 80).trim() || "Untitled" } : {}),
  ...(b.style !== undefined ? { style: str(b.style) } : {}),
  ...(b.rules !== undefined ? { rules: (Array.isArray(b.rules) ? b.rules : []).map((r: unknown) => str(r, 500).trim()).filter(Boolean).slice(0, 60) } : {}),
  ...(b.palette !== undefined ? { palette: ramps(b.palette) } : {}),
  ...(b.lock !== undefined ? { lock: !!b.lock } : {}),
  ...(b.tile !== undefined ? { tile: int(b.tile, 0, 256, 16) } : {}),
  ...(b.figure !== undefined ? { figure: int(b.figure, 0, 256, 0) } : {}),
  ...(b.folder !== undefined ? { folder: str(b.folder, 500).trim() } : {}),
  ...(b.exportDir !== undefined ? { exportDir: str(b.exportDir, 500).trim() } : {}),
  ...(b.exportDirs && typeof b.exportDirs === "object" ? { exportDirs: Object.fromEntries(Object.entries(b.exportDirs).slice(0, 500).map(([k, v]) => [k.slice(0, 120), str(v, 500)])) } : {}),
});
on("POST /projects", async ({ body }) => {
  const { folder, exportDir, exportDirs } = await settle({ folder: "", exportDir: "", exportDirs: {}, ...projectPatch(body) } as Project);
  const made = store.createProject(str(body.name, 80).trim() || "Untitled", { ...projectPatch(body), folder, exportDir, exportDirs });
  noteLook(made.id, projectPatch(body));
  publish({ type: "project", project: made });
  return made;
});
/** Checks every sprite again, a few at a time so that the server stays quick meanwhile. */
const rechecking = new Map<string, number>();
const recheckAll = async (projectId: string) => {
  const turn = (rechecking.get(projectId) ?? 0) + 1;
  rechecking.set(projectId, turn);
  for (const { id } of store.listSprites(projectId)) {
    if (rechecking.get(projectId) !== turn) return;
    try { for (const changed of store.recheck(store.getProject(projectId), id)) announce(changed); } catch { /* deleted meanwhile */ }
    await Bun.sleep(0);
  }
};
on("PATCH /projects/:id", async ({ params: [id], body }) => {
  const change = projectPatch(body);
  const placed = change.folder ?? change.exportDir ?? change.exportDirs;
  const before = store.getProject(id);
  const places = placed === undefined ? {} : await settle({ ...before, ...change }, before).then(({ folder, exportDir, exportDirs }) => ({ folder, exportDir, exportDirs }));
  const project = store.saveProject({ ...store.getProject(id), ...change, ...places });
  noteLook(id, change);
  publish({ type: "project", project });
  if (body.palette !== undefined || body.lock !== undefined || body.figure !== undefined)
    recheckAll(project.id);
  return project;
});
on("DELETE /projects/:id", ({ params: [id] }) => {
  for (const s of store.listSprites(id)) jobs.forgetSprite(s.id);
  store.deleteProject(id);
  store.dropSetting(lookKey(id));
  publish({ type: "project-removed", id });
  if (!store.listProjects().length) store.createProject("My game");
  return { projects: store.listProjects() };
});
on("POST /palette", async ({ body }) => {
  const text = str(body.text, 100_000).trim();
  const slug = /^(?:https?:\/\/)?(?:www\.)?lospec\.com\/palette-list\/([\w-]+)/.exec(text)?.[1] ?? /^([a-z0-9]+(?:-[a-z0-9]+)+)$/.exec(text)?.[1];
  if (!slug) {
    const parsed = parsePalette(text);
    if (!parsed.length) throw new Bad("No colours found in that text");
    return parsed;
  }
  const response = await fetch(`https://lospec.com/palette-list/${slug}.json`, { signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  if (!response?.ok) throw new Bad(`Lospec has no palette called "${slug}"`);
  return parsePalette(await response.text());
});

/* ---- the project's folder ---- */

/** Pictures can be asked for by any page the browser has open; this keeps them to our own. */
const ours = (request: Request) => { const from = request.headers.get("sec-fetch-site"); if (from && from !== "same-origin") throw new Bad("Only Spritely may read these files"); };
on("GET /projects/:id/files", ({ params: [id], url, request }) => { ours(request); return listFiles(store.getProject(id), url.searchParams.get("path") ?? ""); });
on("GET /projects/:id/file", ({ params: [id], url, request }) => { ours(request); return wholeFile(store.getProject(id), url.searchParams.get("path") ?? ""); });
on("GET /projects/:id/text", ({ params: [id], url, request }) => { ours(request); return textFile(store.getProject(id), url.searchParams.get("path") ?? ""); });
on("POST /folders", ({ body }) => listFolders(str(body.path, 1000).trim()));

/* ---- sprites ---- */

/* what the library shows of a long sheet is the beginning of its first clip */
const SHORT = 24;
on("POST /docs", ({ body }) => Object.fromEntries(ids(body).flatMap((id) => {
  try {
    const s = store.getSprite(id);
    const doc = s.doc.frames.length > SHORT * 1.5
      ? { ...s.doc, frames: s.doc.frames.slice(0, SHORT), clips: s.doc.clips.filter((c) => c.from < SHORT).map((c) => ({ ...c, to: Math.min(c.to, SHORT - 1) })) }
      : s.doc;
    return [[id, { rev: s.rev, doc }]];
  } catch { return []; }
})));
on("GET /sprites/:id", ({ params: [id] }) => store.getSprite(id));

interface BatchBody {
  projectId: string;
  items: {
    name: string; folder?: string; kind: SpriteKind; brief?: string; w: number; h: number;
    /** Outfits: the sprite that wears it. */
    wearer?: string;
    /** Backgrounds and things in parts, back to front. */
    layers?: LayerPlan[];
    /** Interface: pixels at each side that stay when it is stretched; 0 when it isn't. */
    border?: number;
    /** Where it goes its own way; left out, an outfit looks like whoever wears it. */
    look?: OwnLook;
  }[];
  draw?: { choices: ModelChoice[]; variants: number; params: JobParams };
}
/** The empty canvas a kind of thing begins with. */
const emptyDoc = (projectId: string, item: BatchBody["items"][number], k: SpriteKind): SpriteDoc => {
  if (k === "outfit") {
    const body = item.wearer ? store.getSprite(str(item.wearer)) : undefined;
    if (!body || body.projectId !== projectId) throw new Bad(`Say who wears “${str(item.name, 80)}”`);
    const doc = fromWire(body.doc);
    if (doc.layers.some((l) => l.guide && l.guide !== "design")) throw new Bad(`${body.name} is an outfit itself; choose who wears it`);
    return outfitFor(doc, body.id);
  }
  const doc = newDoc(int(item.w, 1, MAX_SIDE, 16), int(item.h, 1, MAX_SIDE, 16));
  /* two rows stay free under a figure for the outline of a planted foot */
  if (k === "character" || k === "creature" || k === "boss") doc.pivot.y = Math.max(0, doc.h - 3);
  const plans = (Array.isArray(item.layers) && item.layers.length ? item.layers : (LAYERS[k] ?? [])).slice(0, 12);
  if (k === "background" || k === "boss") {
    const names = plans.map((p) => str(p?.name, 40).trim());
    if (names.some((n) => !n) || new Set(names.map((n) => n.toLowerCase())).size < names.length) throw new Bad("Every layer needs a name of its own");
    const lost = plans.find((p) => p.on && !names.some((n) => n.toLowerCase() === str(p.on).trim().toLowerCase()));
    if (lost) throw new Bad(`“${lost.name}” hangs on “${lost.on}”, but there is no such part`);
    doc.layers = [
      ...(k === "boss" ? [{ id: uid(), name: "design", guide: "design" }] : []),
      ...plans.map((p, i) => ({ id: uid(), name: names[i], ...(p.shows ? { shows: str(p.shows, 2000) } : {}), ...(k === "background" ? { scroll: Math.min(4, Math.max(0, Number(p.scroll ?? i / plans.length) || 0)) } : {}), ...(k === "boss" && p.on ? { on: names.find((n) => n.toLowerCase() === str(p.on).trim().toLowerCase())! } : {}) })),
    ];
    doc.frames[0].cels = doc.layers.map(() => new Uint8Array(doc.w * doc.h));
  }
  if (k === "interface" && item.border) {
    const n = int(item.border, 0, 256, 0);
    const border = { left: n, top: n, right: n, bottom: n };
    if (!borderFits(border, doc.w, doc.h)) throw new Bad(`A border of ${n} pixels leaves nothing in the middle of ${doc.w}x${doc.h}`);
    doc.border = border;
  }
  return doc;
};
on("POST /sprites/batch", ({ body }: { body: BatchBody } & any) => {
  const input = body as BatchBody;
  if (!Array.isArray(input.items) || !input.items.length) throw new Bad("Name at least one thing to draw");
  if (input.items.length > 200) throw new Bad("200 sprites at a time is the most");
  const project = store.getProject(input.projectId);
  /* one that can't be made must not leave the others behind */
  const docs = input.items.map((item) => emptyDoc(project.id, item, kind(item.kind)));
  const looks = input.items.map((item) => ownLook(item.look, project.id) ?? (kind(item.kind) === "outfit" && item.look === undefined ? store.getMeta(str(item.wearer)).look : undefined));
  const made = input.items.map((item, i) => {
    const k = kind(item.kind);
    const doc = docs[i];
    return store.createSprite({ projectId: project.id, name: str(item.name, 80).trim() || "Untitled", folder: str(item.folder, 120), kind: k, brief: str(item.brief), look: looks[i], doc });
  });
  for (const sprite of made) publish({ type: "sprite", sprite });
  if (input.draw) queue(made.map((s) => s.id), input.draw);
  return made;
});

const queue = (spriteIds: string[], draw: { choices: ModelChoice[]; variants: number; params: JobParams; kind?: string }) => {
  if (!Array.isArray(draw.choices) || !draw.choices.length) throw new Bad("Choose a model");
  const work = spriteIds.flatMap((spriteId) => Array.from({ length: int(draw.variants, 1, 8, 1) }).flatMap(() => draw.choices.map((choice) => ({ spriteId, choice }))));
  if (work.length > 600) throw new Bad("That is more than 600 drawings at once. Choose fewer.");
  const kindOf: Job["kind"] = ["draw", "edit", "animate", "inbetween", "fix"].includes(draw.kind ?? "") ? (draw.kind as Job["kind"]) : "draw";
  const p = draw.params ?? ({} as JobParams);
  const remarks = readRemarks(p.remarks);
  const params: JobParams = { ...p, instructions: str(p.instructions), passes: int(p.passes, 0, 4, 1), remarks: remarks.length ? remarks : undefined, layer: str(p.layer, 80) || undefined, fit: p.fit === "program" ? "program" : undefined };
  for (const id of new Set(spriteIds)) {
    const { name, doc } = store.getSprite(id);
    if (doc.layers.some((l) => l.guide && l.guide !== "design") && (kindOf === "animate" || kindOf === "inbetween")) throw new Bad(`${name} is an outfit and has the frames of whoever wears it. Add the movement there, then fetch the body again.`);
    if (params.layer && !doc.layers.some((l) => !l.guide && l.name.toLowerCase() === params.layer!.toLowerCase())) throw new Bad(`${name} has no layer “${params.layer}”; it has ${doc.layers.filter((l) => !l.guide).map((l) => l.name).join(", ")}`);
  }
  return work.map(({ spriteId, choice }) => jobs.enqueue({ spriteId, kind: kindOf, params, choice }));
};

on("POST /sprites", ({ body }) => {
  const made = store.createSprite({
    projectId: store.getProject(str(body.projectId)).id, name: str(body.name, 80).trim() || "Untitled", folder: str(body.folder, 120), kind: kind(body.kind), brief: str(body.brief), look: ownLook(body.look, str(body.projectId)), doc: fromWire(body.doc as DocWire),
  });
  return announce(made.id);
});
on("PATCH /sprites", ({ body }) => {
  const p = body.patch ?? {};
  return ids(body).map((id) => {
    store.patchSprite(id, {
      ...(p.name !== undefined ? { name: str(p.name, 80).trim() || "Untitled" } : {}),
      ...(p.folder !== undefined ? { folder: str(p.folder, 120).trim() } : {}),
      ...(p.kind !== undefined ? { kind: kind(p.kind) } : {}),
      ...(p.status !== undefined ? { status: p.status === "approved" ? "approved" : "draft" } : {}),
      ...(p.example !== undefined ? { example: !!p.example } : {}),
      ...(p.brief !== undefined ? { brief: str(p.brief) } : {}),
      ...(p.look !== undefined ? { look: ownLook(p.look, store.getMeta(id).projectId) } : {}),
    });
    if (p.kind !== undefined || p.look !== undefined) store.recheck(store.getProject(store.getMeta(id).projectId), id);
    return announce(id);
  });
});
on("POST /sprites/delete", ({ body }) => {
  for (const id of ids(body)) { jobs.forgetSprite(id); store.deleteSprite(id); publish({ type: "sprite-removed", id }); }
  return {};
});
on("POST /sprites/duplicate", ({ body }) => ids(body).map((id) => {
  const s = store.getSprite(id);
  return announce(store.createSprite({ projectId: s.projectId, name: `${s.name} copy`, folder: s.folder, kind: s.kind, brief: s.brief, look: s.look, doc: fromWire(s.doc) }).id);
}));
on("PUT /sprites/:id/doc", ({ params: [id], body }) => {
  const doc = fromWire(body.doc);
  if (body.remember) store.remember(id, str(body.remember, 80));
  store.saveDoc(id, doc, body.rev);
  return announce(id);
});

on("GET /sprites/:id/history", ({ params: [id] }) => store.listHistory(id));
on("POST /history/:id/restore", ({ params: [id] }) => {
  const { spriteId, doc } = store.getHistory(id);
  store.remember(spriteId, "Before restoring");
  store.saveDoc(spriteId, doc);
  announce(spriteId);
  return store.getSprite(spriteId);
});

/* ---- takes ---- */

on("GET /sprites/:id/takes", ({ params: [id] }) => store.listTakes(id));
on("POST /takes/:id/use", ({ params: [id] }) => {
  const take = store.getTake(id);
  store.remember(take.spriteId, "Before another take");
  const job = store.listJobs(store.getMeta(take.spriteId).projectId).find((j) => j.id === take.jobId);
  const now = store.getDoc(take.spriteId), drawn = fromWire(take.doc), joined = addClips(now, drawn, job?.kind === "animate" && !job.params.takeId), next = joined ?? drawn;
  /* one whose animations are all still there stays in use beside it */
  const [there, before] = [new Set(next.frames.map((f) => f.id)), new Set(now.frames.map((f) => f.id))];
  for (const other of store.listTakes(take.spriteId)) if (other.status === "used" && !(joined && other.doc.frames.every((f) => there.has(f.id) || !before.has(f.id)))) store.patchTake(other.id, { status: "open" });
  store.patchTake(id, { status: "used" });
  store.saveDoc(take.spriteId, next);
  announce(take.spriteId);
  publish({ type: "take", spriteId: take.spriteId });
  return store.getSprite(take.spriteId);
});
on("PATCH /takes/:id", ({ params: [id], body }) => {
  const take = store.patchTake(id, {
    ...(["open", "rejected"].includes(body.status) ? { status: body.status } : {}),
    ...(body.remark !== undefined ? { remark: str(body.remark, 2000).trim() } : {}),
  });
  publish({ type: "take", spriteId: take.spriteId });
  announce(take.spriteId);
  return take;
});

/* ---- jobs ---- */

on("GET /jobs", ({ url }) => (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(store.getJob));
on("POST /jobs", ({ body }) => queue(ids(body), body));
on("POST /jobs/cancel", ({ body }) => ids(body).map(jobs.cancel));
on("POST /jobs/retry", ({ body }) => { jobs.retry(ids(body), body.choice); return {}; });
on("POST /jobs/clear", ({ body }) => { store.clearJobs(str(body.projectId)); return {}; });
on("GET /jobs/:id/live", ({ params: [id] }) => jobs.liveState(id) ?? null);

/* ---- references ---- */

on("POST /references", ({ body }) => {
  const png = Buffer.from(str(body.png, 12_000_000), "base64");
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Bad("That is not a picture");
  const made = store.createReference({
    projectId: store.getProject(str(body.projectId)).id, name: str(body.name, 80) || "Reference", note: str(body.note, 1000), always: !!body.always,
    w: png.readUInt32BE(16), h: png.readUInt32BE(20),
  }, png);
  publish({ type: "references", projectId: made.projectId });
  return made;
});
on("PATCH /references/:id", ({ params: [id], body }) => {
  const saved = store.patchReference(id, {
    ...(body.name !== undefined ? { name: str(body.name, 80) } : {}), ...(body.note !== undefined ? { note: str(body.note, 1000) } : {}),
    ...(body.always !== undefined ? { always: !!body.always } : {}),
  });
  publish({ type: "references", projectId: saved.projectId });
  return saved;
});
on("DELETE /references/:id", ({ params: [id] }) => {
  const { projectId } = store.getReference(id);
  store.deleteReference(id);
  publish({ type: "references", projectId });
  return {};
});
on("GET /references/:id/png", ({ params: [id] }) =>
  new Response(new Uint8Array(store.referencePng(id)), { headers: { "content-type": "image/png", "cache-control": "private, max-age=31536000, immutable" } }));

/* ---- models ---- */

const changed = () => publish({ type: "credentials" });
const refreshModels = async (id: string) => {
  const models = credentials.getCredential(id).provider === "forge" ? (await forgeStatus(), forgeModels()) : await readModels(await credentials.access(id));
  const now = credentials.getCredential(id);
  const keep = !now.model && models[0] ? { model: models[0].id } : {};
  const saved = credentials.patchCredential(id, { models, ...keep });
  changed();
  return saved;
};
const connectForge = async (): Promise<Credential> => {
  const old = credentials.listCredentials().find((c) => c.provider === "forge");
  const models = forgeModels();
  const saved = old ?? credentials.createCredential({ provider: "forge", model: models[0].id });
  store.setSetting("forge", "offered");
  credentials.patchCredential(saved.id, { models, isDefault: true });
  changed();
  jobs.wake(saved.id);
  return credentials.getCredential(saved.id);
};
/**
 * Sprite Forge is what draws unless the person says otherwise. It is connected by itself once, as soon as an agent it can
 * work with is there; when they disconnect it, it stays so. An agent that is billed by use is never chosen for them.
 */
const offerForge = async () => {
  const status = await forgeStatus();
  const mine = credentials.listCredentials().find((c) => c.provider === "forge");
  if (mine) {
    /* an agent was installed, or signed in or out, since */
    const models = forgeModels();
    if (status.ready && JSON.stringify(models) !== JSON.stringify(mine.models)) { credentials.patchCredential(mine.id, { models }); changed(); }
  } else if (status.plan && !store.getSetting("forge")) await connectForge();
  return status;
};
on("GET /forge", offerForge);
on("POST /credentials", async ({ body }) => {
  if (body.provider === "forge") {
    const missing = whatIsMissing(await forgeStatus());
    if (missing) throw new Bad(missing);
    return connectForge();
  }
  if (!PROVIDERS.includes(body.provider) || body.provider === "chatgpt") throw new Bad("Unknown provider");
  const provider = body.provider as ProviderId;
  const secret = str(body.secret, 500).trim();
  if (!secret && provider !== "ollama" && provider !== "openai-compatible") throw new Bad("Paste the key");
  const baseUrl = str(body.baseUrl, 300).trim();
  if (provider === "openai-compatible" && !/^https?:\/\//.test(baseUrl)) throw new Bad("Give the server's address, such as http://127.0.0.1:1234/v1");
  const made = credentials.createCredential({ provider, secret, baseUrl, label: str(body.label, 60), model: str(body.model, 120) });
  try {
    /* reading the model list also shows whether the key works */
    return await refreshModels(made.id);
  } catch (error) {
    if (provider !== "openai-compatible") { await credentials.deleteCredential(made.id); throw error; }
    changed();
    return made;
  }
});
on("PATCH /credentials/:id", ({ params: [id], body }) => {
  const saved = credentials.patchCredential(id, {
    ...(body.label !== undefined ? { label: str(body.label, 60) } : {}), ...(body.model !== undefined ? { model: str(body.model, 120).trim() } : {}),
    ...(body.effort !== undefined ? { effort: body.effort || null } : {}), ...(body.secret ? { secret: str(body.secret, 500).trim() } : {}),
    ...(body.isDefault ? { isDefault: true } : {}), ...(body.parallel !== undefined ? { parallel: int(body.parallel, 1, MAX_PARALLEL, 1) } : {}),
  });
  changed();
  if (body.parallel !== undefined) jobs.pump();
  if (body.secret) jobs.wake(id);
  return saved;
});
on("POST /credentials/:id/models", ({ params: [id] }) => refreshModels(id));
on("DELETE /credentials/:id", async ({ params: [id] }) => { await credentials.deleteCredential(id); changed(); return {}; });

const connectedChatGpt = async (redirected: string): Promise<string> => {
  const tokens = await finishChatGpt(redirected);
  const secret = JSON.stringify(tokens);
  const label = tokens.email ? `ChatGPT (${tokens.email})` : "ChatGPT plan";
  const old = credentials.listCredentials().find((c) => c.provider === "chatgpt" && (c.needsReconnect || c.label === label));
  const saved = old ? credentials.patchCredential(old.id, { secret, label, needsReconnect: false }) : credentials.createCredential({ provider: "chatgpt", label, secret });
  changed();
  jobs.wake(saved.id);
  void refreshModels(saved.id).catch(() => {});
  return label;
};
on("POST /chatgpt/start", () => startChatGpt(connectedChatGpt));
on("POST /chatgpt/finish", async ({ body }) => ({ label: await connectedChatGpt(str(body.url, 8000)) }));
on("POST /openrouter/start", ({ request }) => startOpenRouter(`http://${request.headers.get("host")}/api/openrouter/callback`));
on("GET /openrouter/callback", async ({ url }) => {
  const secret = await finishOpenRouter(url);
  const old = credentials.listCredentials().find((c) => c.provider === "openrouter");
  const saved = old ? credentials.patchCredential(old.id, { secret, needsReconnect: false }) : credentials.createCredential({ provider: "openrouter", secret });
  changed();
  jobs.wake(saved.id);
  void refreshModels(saved.id).catch(() => {});
  if (DESKTOP) return new Response('<!doctype html><meta charset="utf-8"><title>Spritely</title><body style="font:16px system-ui;max-width:32rem;margin:20vh auto;padding:0 1rem"><h1 style="font-size:1.4rem">OpenRouter is connected</h1><p>You can close this tab and go back to Spritely.</p>', { headers: { "content-type": "text/html; charset=utf-8" } });
  return Response.redirect("/#/models", 302);
});

/* ---- export ---- */

on("POST /export", async ({ body }) => {
  const project = store.getProject(str(body.projectId));
  const o = { ...DEFAULT_EXPORT, ...body.options } as ExportOptions;
  const options: ExportOptions = { ...o, scale: int(o.scale, 1, 16, 1), gap: int(o.gap, 0, 16, 0), layout: ["clips", "strip", "grid"].includes(o.layout) ? o.layout : "clips" };
  const entries = ids(body).map((id) => { const s = store.getSprite(id); return { name: s.name, folder: s.folder, doc: fromWire(s.doc), ramps: lookOf(project, s.look).palette }; });
  const nothing = () => new Bad("Choose at least one kind of file");
  const build = (list: typeof entries) => buildExport(list, options, fileName(`${project.name}-atlas`));
  if (body.to === "folder") {
    const placed = body.dir === undefined ? project : await settle({ ...project, exportDir: str(body.dir, 500).trim() }, project);
    /* sprites that go to the same place are written together, so that names are told apart */
    const places = new Map<string, typeof entries>();
    for (const e of entries) {
      const { dir, rest } = destinationOf(placed, e.folder);
      if (!dir) throw new Bad("Set an export path first");
      const full = fullPath(placed, dir);
      places.set(full, [...(places.get(full) ?? []), { ...e, folder: rest }]);
    }
    const written = [...places].map(([dir, list]) => ({ dir, files: build(list) }));
    if (!written.some((w) => Object.keys(w.files).length)) throw nothing();
    await writePlaces(written);
    return { files: written.reduce((n, w) => n + Object.keys(w.files).length, 0), dirs: written.map((w) => w.dir) };
  }
  const files = build(entries);
  if (!Object.keys(files).length) throw nothing();
  const single = Object.entries(files);
  const [name, bytes, type] = single.length === 1
    ? [single[0][0].split("/").at(-1)!, single[0][1], "application/octet-stream"]
    : [`${entries.length === 1 ? fileName(entries[0].name) : fileName(project.name)}.zip`, zip(files), "application/zip"];
  return new Response(new Uint8Array(bytes), { headers: { "content-type": type, "x-file-name": encodeURIComponent(name), "x-file-count": String(single.length) } });
});

/* ---- server ---- */

const events = (request: Request): Response => {
  const encoder = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
      const off = subscribe((event) => send(`data: ${JSON.stringify(event)}\n\n`));
      const beat = setInterval(() => send(": still here\n\n"), 20_000);
      stop = () => { off(); clearInterval(beat); };
      request.signal.addEventListener("abort", () => stop());
      send("retry: 1000\n\n");
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
};

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
/** Only pages served by this app may talk to it; other sites open in the same browser may not. */
const trusted = (request: Request): boolean => {
  const host = request.headers.get("host") ?? "";
  if (!LOCAL.test(host)) return false;
  const origin = request.headers.get("origin");
  if (origin) return origin === `http://${host}`;
  return request.method === "GET" || request.headers.get("sec-fetch-site") === null;
};

const page = async (url: URL): Promise<Response> => {
  const path = normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, "");
  const file = Bun.file(join(DIST, path.includes("..") ? "" : path || "index.html"));
  if (path && (await file.exists()))
    return new Response(file, { headers: { "cache-control": path.startsWith("assets") ? "public, max-age=31536000, immutable" : "no-cache" } });
  if (!existsSync(join(DIST, "index.html"))) return new Response("The page isn't built yet. Run `bun run build`, or `bun run dev` while working on it.", { status: 503 });
  return new Response(Bun.file(join(DIST, "index.html")), { headers: { "cache-control": "no-cache" } });
};

const fail = (status: number, message: string) => Response.json({ error: message }, { status });

const api = async (request: Request, url = new URL(request.url)): Promise<Response> => {
  for (const [method, pattern, handler] of routes) {
    const match = method === request.method ? pattern.exec(url.pathname) : null;
    if (!match) continue;
    try {
      const body = method === "GET" || method === "DELETE" ? {} : ((await request.json().catch(() => undefined)) ?? {});
      const result = await handler({ params: match.slice(1), body, url, request });
      return result instanceof Response ? result : Response.json(result ?? null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(error instanceof store.NotFound ? 404 : error instanceof store.Conflict ? 409 : 400, message);
    }
  }
  return fail(404, "Unknown address");
};

/** Other agents on this computer work through the same addresses as the page. */
const agents = createMcpHandler(() => agentTools((path, init) => api(new Request(`http://127.0.0.1/api${path}`, init)), version));

export const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  maxRequestBodySize: 64 * 1024 * 1024,
  async fetch(request, self) {
    const url = new URL(request.url);
    if (!trusted(request)) return fail(403, "Open Spritely at http://127.0.0.1");
    /* waiting for a drawing takes as long as the agent asked for */
    if (url.pathname === "/mcp") { self.timeout(request, 0); return agents.fetch(request); }
    if (!url.pathname.startsWith("/api/")) return page(url);
    if (url.pathname === "/api/events") { self.timeout(request, 0); return events(request); }
    self.timeout(request, 120);
    return api(request, url);
  },
});

jobs.resume();
void offerForge().catch((error) => console.error("Sprite Forge:", error));
console.log(`Spritely is ready at http://127.0.0.1:${server.port}`);

/* the desktop app holds the other end of the input; when that is gone, so is the app */
if (DESKTOP) void (async () => {
  for await (const _ of Bun.stdin.stream()) { /* nothing is said there */ }
  await Promise.race([server.stop(), Bun.sleep(1500)]);
  process.exit(0);
})();
