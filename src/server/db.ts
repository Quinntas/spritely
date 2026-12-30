import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SpriteKind } from "../shared/checks.ts";
import { type DocWire, fromWire, type SpriteDoc, toWire, uid } from "../shared/doc.ts";
import { runChecks } from "../shared/checks.ts";
import { DEFAULT_PALETTE, type Ramp } from "../shared/palette.ts";
import { type Looked, lookOf, type OwnLook } from "../shared/look.ts";
import type { Job, Project, Reference, SpriteFull, SpriteMeta, SpriteStatus, Take } from "../shared/types.ts";

export const DATA_DIR = resolve(process.env.SPRITELY_DATA ?? "data");
mkdirSync(DATA_DIR, { recursive: true });

export const db = new Database(join(DATA_DIR, "spritely.db"), { create: true, strict: true });
db.run("pragma journal_mode = wal");
db.run("pragma synchronous = normal");
db.run("pragma foreign_keys = on");
db.run(`
create table if not exists projects (
  id text primary key, name text not null, style text not null, rules text not null, palette text not null,
  lock integer not null, tile integer not null, figure integer not null, export_dir text not null, created_at integer not null
);
create table if not exists places (
  project_id text primary key references projects(id) on delete cascade, folder text not null, export_dirs text not null
);
create table if not exists sprites (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  name text not null, folder text not null, kind text not null, status text not null, example integer not null,
  brief text not null, w integer not null, h integer not null, frames integer not null, findings integer not null,
  doc text not null, rev integer not null, created_at integer not null, updated_at integer not null
);
create table if not exists looks (sprite_id text primary key references sprites(id) on delete cascade, body text not null);
create index if not exists sprites_project on sprites(project_id);
create table if not exists history (
  id text primary key, sprite_id text not null references sprites(id) on delete cascade,
  label text not null, doc text not null, created_at integer not null
);
create index if not exists history_sprite on history(sprite_id, created_at);
create table if not exists takes (
  id text primary key, sprite_id text not null references sprites(id) on delete cascade, job_id text,
  label text not null, note text not null, status text not null, remark text not null,
  doc text not null, findings text not null, created_at integer not null
);
create index if not exists takes_sprite on takes(sprite_id, created_at);
create table if not exists jobs (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  sprite_id text not null references sprites(id) on delete cascade, status text not null, created_at integer not null, body text not null
);
create index if not exists jobs_project on jobs(project_id, created_at);
create table if not exists refs (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  name text not null, note text not null, always integer not null, w integer not null, h integer not null, png blob not null, created_at integer not null
);
create table if not exists credentials (
  id text primary key, provider text not null, label text not null, base_url text, model text not null, effort text,
  secret text, is_default integer not null, models text not null, needs_reconnect integer not null, created_at integer not null
);
create table if not exists settings (key text primary key, value text not null);
`);

type Row = Record<string, any>;

/* drawings are written compressed; those from before that are plain text */
const packDoc = (doc: SpriteDoc): Uint8Array => Bun.zstdCompressSync(JSON.stringify(toWire(doc)));
const readDoc = (stored: string | Uint8Array): DocWire => JSON.parse(typeof stored === "string" ? stored : Bun.zstdDecompressSync(stored).toString());
const now = () => Date.now();

export class NotFound extends Error {}
const must = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new NotFound(`This ${what} does not exist any more`);
  return value;
};

/* ---- what the program itself has to remember ---- */

export const getSetting = (key: string): string | undefined => db.query<{ value: string }, [string]>("select value from settings where key = ?").get(key)?.value;
export const setSetting = (key: string, value: string): void => void db.query("insert into settings values (?,?) on conflict(key) do update set value = excluded.value").run(key, value);

export const dropSetting = (key: string): void => void db.query("delete from settings where key = ?").run(key);

/* ---- projects ---- */

const toProject = (r: Row): Project => ({
  id: r.id, name: r.name, style: r.style, rules: JSON.parse(r.rules), palette: JSON.parse(r.palette), lock: !!r.lock,
  tile: r.tile, figure: r.figure, folder: r.folder ?? "", exportDir: r.export_dir, exportDirs: r.export_dirs ? JSON.parse(r.export_dirs) : {}, createdAt: r.created_at,
});
/* a table of its own, so that an older Spritely can still open the same data */
const PROJECT = "select projects.*, places.folder, places.export_dirs from projects left join places on places.project_id = projects.id";

export const listProjects = (): Project[] => db.query<Row, []>(`${PROJECT} order by created_at`).all().map(toProject);
export const getProject = (id: string): Project => toProject(must(db.query<Row, [string]>(`${PROJECT} where id = ?`).get(id), "project"));

export const saveProject = db.transaction((p: Project): Project => {
  db.query(`insert into projects values ($id,$name,$style,$rules,$palette,$lock,$tile,$figure,$dir,$at)
    on conflict(id) do update set name=$name, style=$style, rules=$rules, palette=$palette, lock=$lock, tile=$tile, figure=$figure, export_dir=$dir`)
    .run({
      id: p.id, name: p.name, style: p.style, rules: JSON.stringify(p.rules), palette: JSON.stringify(p.palette), lock: p.lock ? 1 : 0,
      tile: p.tile, figure: p.figure, dir: p.exportDir, at: p.createdAt,
    });
  db.query("insert into places values (?,?,?) on conflict(project_id) do update set folder = excluded.folder, export_dirs = excluded.export_dirs").run(p.id, p.folder, JSON.stringify(p.exportDirs));
  return p;
});

export const DEFAULT_STYLE = "Side view pixel art. Crisp single pixels, light from the upper left, a very dark tone of the thing itself as its outline.";
export const createProject = (name: string, over: Partial<Project> = {}): Project =>
  saveProject({
    style: DEFAULT_STYLE,
    rules: [], palette: DEFAULT_PALETTE as Ramp[], lock: true, tile: 16, figure: 0, folder: "", exportDir: "", exportDirs: {}, ...over, id: uid(), name, createdAt: now(),
  });

export const deleteProject = (id: string): void => void db.query("delete from projects where id = ?").run(id);

/* ---- sprites ---- */

const META = `id, project_id, name, folder, kind, status, example, brief, w, h, frames, findings, rev, updated_at,
  (select body from looks l where l.sprite_id = sprites.id) as look,
  (select count(*) from takes t where t.sprite_id = sprites.id and t.status = 'open') as open_takes`;

const toMeta = (r: Row): SpriteMeta => ({
  id: r.id, projectId: r.project_id, name: r.name, folder: r.folder, kind: r.kind, status: r.status, example: !!r.example, brief: r.brief, ...(r.look ? { look: JSON.parse(r.look) } : {}),
  w: r.w, h: r.h, frames: r.frames, rev: r.rev, updatedAt: r.updated_at, openTakes: r.open_takes, findings: r.findings,
});

export const listSprites = (projectId: string): SpriteMeta[] =>
  db.query<Row, [string]>(`select ${META} from sprites where project_id = ? order by folder, name collate nocase, created_at`).all(projectId).map(toMeta);
export const getMeta = (id: string): SpriteMeta => toMeta(must(db.query<Row, [string]>(`select ${META} from sprites where id = ?`).get(id), "sprite"));
export const getSprite = (id: string): SpriteFull => {
  const r = must(db.query<Row, [string]>(`select ${META}, doc from sprites where id = ?`).get(id), "sprite");
  return { ...toMeta(r), doc: readDoc(r.doc) };
};
export const getDoc = (id: string): SpriteDoc => fromWire(getSprite(id).doc);

/** The project as this sprite sees it. */
export const projectFor = (sprite: Pick<SpriteMeta, "projectId" | "look">): Looked => lookOf(getProject(sprite.projectId), sprite.look);
const saveLook = (id: string, look: OwnLook | undefined): void => {
  if (look) db.query("insert into looks values (?,?) on conflict(sprite_id) do update set body = excluded.body").run(id, JSON.stringify(look));
  else db.query("delete from looks where sprite_id = ?").run(id);
};

export const contextFor = (kind: SpriteKind, project: Project) => ({ kind, ramps: project.palette, lock: project.lock, figure: project.figure });

export const createSprite = (input: { projectId: string; name: string; folder?: string; kind: SpriteKind; brief?: string; look?: OwnLook; doc: SpriteDoc }): SpriteMeta => {
  const id = uid();
  const findings = runChecks(input.doc, contextFor(input.kind, projectFor(input))).length;
  db.query(`insert into sprites (id, project_id, name, folder, kind, status, example, brief, w, h, frames, findings, doc, rev, created_at, updated_at)
    values (?,?,?,?,?,'draft',0,?,?,?,?,?,?,1,?,?)`)
    .run(id, input.projectId, input.name, input.folder ?? "", input.kind, input.brief ?? "", input.doc.w, input.doc.h, input.doc.frames.length, findings, packDoc(input.doc), now(), now());
  if (input.look) saveLook(id, input.look);
  return getMeta(id);
};

export class Conflict extends Error {}

/** Saves a drawing. With `rev`, refuses to write over a newer one. */
export const saveDoc = (id: string, doc: SpriteDoc, rev?: number): SpriteMeta => {
  const meta = getMeta(id);
  if (rev !== undefined && rev !== meta.rev) throw new Conflict("This sprite was changed somewhere else");
  const findings = runChecks(doc, contextFor(meta.kind, projectFor(meta))).length;
  db.query("update sprites set doc = ?, w = ?, h = ?, frames = ?, findings = ?, rev = rev + 1, updated_at = ? where id = ?")
    .run(packDoc(doc), doc.w, doc.h, doc.frames.length, findings, now(), id);
  return getMeta(id);
};

export const patchSprite = (id: string, patch: Partial<{ name: string; folder: string; kind: SpriteKind; status: SpriteStatus; example: boolean; brief: string; look: OwnLook | undefined }>): SpriteMeta => {
  const m = { ...getMeta(id), ...patch };
  db.query("update sprites set name = ?, folder = ?, kind = ?, status = ?, example = ?, brief = ?, updated_at = ? where id = ?")
    .run(m.name, m.folder, m.kind, m.status, m.example ? 1 : 0, m.brief, now(), id);
  if ("look" in patch) saveLook(id, patch.look);
  return getMeta(id);
};
export const deleteSprite = (id: string): void => void db.query("delete from sprites where id = ?").run(id);

/* ---- history: the drawing before something replaced it ---- */

export interface HistoryEntry { id: string; label: string; createdAt: number; doc: DocWire }

export const remember = (spriteId: string, label: string): void => {
  const r = must(db.query<Row, [string]>("select doc from sprites where id = ?").get(spriteId), "sprite");
  db.query("insert into history values (?,?,?,?,?)").run(uid(), spriteId, label, r.doc, now());
  db.query("delete from history where sprite_id = ?1 and id not in (select id from history where sprite_id = ?1 order by created_at desc, rowid desc limit 30)").run(spriteId);
};
export const listHistory = (spriteId: string): HistoryEntry[] =>
  db.query<Row, [string]>("select * from history where sprite_id = ? order by created_at desc, rowid desc").all(spriteId)
    .map((r) => ({ id: r.id, label: r.label, createdAt: r.created_at, doc: readDoc(r.doc) }));
export const getHistory = (id: string): { spriteId: string; doc: SpriteDoc } => {
  const r = must(db.query<Row, [string]>("select * from history where id = ?").get(id), "version");
  return { spriteId: r.sprite_id, doc: fromWire(readDoc(r.doc)) };
};

/* ---- takes ---- */

const toTake = (r: Row): Take => ({
  id: r.id, spriteId: r.sprite_id, ...(r.job_id ? { jobId: r.job_id } : {}), label: r.label, note: r.note, status: r.status,
  remark: r.remark, createdAt: r.created_at, doc: readDoc(r.doc), findings: JSON.parse(r.findings),
});
export const listTakes = (spriteId: string): Take[] =>
  db.query<Row, [string]>("select * from takes where sprite_id = ? order by created_at desc, rowid desc").all(spriteId).map(toTake);
export const getTake = (id: string): Take => toTake(must(db.query<Row, [string]>("select * from takes where id = ?").get(id), "take"));
export const createTake = (t: Omit<Take, "id" | "createdAt" | "doc"> & { doc: SpriteDoc }): Take => {
  const id = uid();
  db.query("insert into takes values (?,?,?,?,?,?,?,?,?,?)")
    .run(id, t.spriteId, t.jobId ?? null, t.label, t.note, t.status, t.remark, packDoc(t.doc), JSON.stringify(t.findings), now());
  return getTake(id);
};
export const patchTake = (id: string, patch: Partial<Pick<Take, "status" | "remark">>): Take => {
  const t = { ...getTake(id), ...patch };
  db.query("update takes set status = ?, remark = ? where id = ?").run(t.status, t.remark, id);
  return getTake(id);
};

/* ---- jobs ---- */

export const saveJob = (job: Job): void =>
  void db.query("insert into jobs values ($id,$project,$sprite,$status,$at,$body) on conflict(id) do update set status = $status, body = $body")
    .run({ id: job.id, project: job.projectId, sprite: job.spriteId, status: job.status, at: job.createdAt, body: JSON.stringify(job) });
const toJob = (r: Row): Job => JSON.parse(r.body);
export const getJob = (id: string): Job => toJob(must(db.query<Row, [string]>("select body from jobs where id = ?").get(id), "job"));
export const listJobs = (projectId: string): Job[] =>
  db.query<Row, [string]>("select body from jobs where project_id = ? order by created_at desc, rowid desc limit 300").all(projectId).map(toJob);
export const unfinishedJobs = (): Job[] =>
  db.query<Row, []>("select body from jobs where status in ('queued','running','waiting') order by created_at, rowid").all().map(toJob);
export const clearJobs = (projectId: string): void =>
  void db.query("delete from jobs where project_id = ? and status in ('done','failed','cancelled')").run(projectId);

/* ---- references ---- */

const toRef = (r: Row): Reference => ({ id: r.id, projectId: r.project_id, name: r.name, note: r.note, always: !!r.always, w: r.w, h: r.h });
const REF = "id, project_id, name, note, always, w, h";
export const listReferences = (projectId: string): Reference[] =>
  db.query<Row, [string]>(`select ${REF} from refs where project_id = ? order by created_at desc`).all(projectId).map(toRef);
export const getReference = (id: string): Reference => toRef(must(db.query<Row, [string]>(`select ${REF} from refs where id = ?`).get(id), "reference"));
export const referencePng = (id: string): Uint8Array =>
  must(db.query<{ png: Uint8Array }, [string]>("select png from refs where id = ?").get(id), "reference").png;
export const createReference = (r: Omit<Reference, "id">, png: Uint8Array): Reference => {
  const id = uid();
  db.query("insert into refs values (?,?,?,?,?,?,?,?,?)").run(id, r.projectId, r.name, r.note, r.always ? 1 : 0, r.w, r.h, png, now());
  return getReference(id);
};
export const patchReference = (id: string, patch: Partial<Pick<Reference, "name" | "note" | "always">>): Reference => {
  const r = { ...getReference(id), ...patch };
  db.query("update refs set name = ?, note = ?, always = ? where id = ?").run(r.name, r.note, r.always ? 1 : 0, id);
  return getReference(id);
};
export const deleteReference = (id: string): void => void db.query("delete from refs where id = ?").run(id);

if (listProjects().length === 0) createProject("My game");

/** Runs the checks again after the palette or the sizes changed. Returns the sprites whose count moved. */
export const recheck = (project: Project, only?: string): string[] =>
  (only ? [getMeta(only)] : listSprites(project.id)).flatMap((s) => {
    const n = runChecks(getDoc(s.id), contextFor(s.kind, lookOf(project, s.look))).length;
    if (n === s.findings) return [];
    db.query("update sprites set findings = ? where id = ?").run(n, s.id);
    return [s.id];
  });
