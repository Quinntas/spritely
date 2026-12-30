import { uid } from "../shared/doc.ts";
import { DEFAULT_URLS, type Effort, type ModelInfo, MAX_PARALLEL, PROVIDER_LABELS, PROVIDER_MODELS, type ProviderId, usualParallel } from "../shared/models.ts";
import type { Credential } from "../shared/types.ts";
import { db, dropSetting, getSetting, NotFound, setSetting } from "./db.ts";
import { type ChatGptTokens, Disconnected, needsRefresh, refreshChatGpt, revokeChatGpt } from "./oauth.ts";
import { open, seal } from "./vault.ts";

type Row = Record<string, any>;

/* a setting and no column, so that an older Spritely can still open the same data */
const parallelKey = (id: string) => `parallel:${id}`;

const toCredential = (r: Row): Credential => ({
  id: r.id, provider: r.provider, label: r.label, ...(r.base_url ? { baseUrl: r.base_url } : {}), model: r.model,
  ...(r.effort ? { effort: r.effort } : {}), parallel: Number(getSetting(parallelKey(r.id))) || usualParallel(r.provider), isDefault: !!r.is_default, models: JSON.parse(r.models), ...(r.needs_reconnect ? { needsReconnect: true } : {}),
});

export const listCredentials = (): Credential[] => db.query<Row, []>("select * from credentials order by is_default desc, created_at").all().map(toCredential);
const row = (id: string): Row => {
  const r = db.query<Row, [string]>("select * from credentials where id = ?").get(id);
  if (!r) throw new NotFound("This model connection was removed");
  return r;
};
export const getCredential = (id: string): Credential => toCredential(row(id));

export const createCredential = (input: { provider: ProviderId; label?: string; baseUrl?: string; model?: string; secret?: string }): Credential => {
  const id = uid();
  const first = listCredentials().length === 0;
  db.query("insert into credentials values (?,?,?,?,?,?,?,?,?,?,?)").run(
    id, input.provider, input.label || PROVIDER_LABELS[input.provider], input.baseUrl || null,
    input.model || PROVIDER_MODELS[input.provider][0]?.id || "", null, input.secret ? seal(input.secret) : null, first ? 1 : 0, "[]", 0, Date.now(),
  );
  return getCredential(id);
};

export const patchCredential = (
  id: string,
  patch: { label?: string; baseUrl?: string; model?: string; effort?: Effort | null; parallel?: number; secret?: string; isDefault?: boolean; models?: ModelInfo[]; needsReconnect?: boolean },
): Credential => {
  const r = row(id);
  if (patch.isDefault) db.run("update credentials set is_default = 0");
  if (patch.parallel !== undefined) setSetting(parallelKey(id), String(Math.min(MAX_PARALLEL, Math.max(1, Math.round(patch.parallel) || 1))));
  db.query("update credentials set label = ?, base_url = ?, model = ?, effort = ?, secret = ?, is_default = ?, models = ?, needs_reconnect = ? where id = ?").run(
    patch.label ?? r.label, patch.baseUrl === undefined ? r.base_url : patch.baseUrl || null, patch.model ?? r.model,
    patch.effort === undefined ? r.effort : patch.effort, patch.secret ? seal(patch.secret) : r.secret,
    patch.isDefault ? 1 : r.is_default, patch.models ? JSON.stringify(patch.models) : r.models,
    patch.needsReconnect === undefined ? (patch.secret ? 0 : r.needs_reconnect) : patch.needsReconnect ? 1 : 0, id,
  );
  return getCredential(id);
};

export const deleteCredential = async (id: string): Promise<void> => {
  const r = row(id);
  if (r.provider === "chatgpt" && r.secret) await revokeChatGpt(JSON.parse(open(r.secret))).catch(() => {});
  db.query("delete from credentials where id = ?").run(id);
  dropSetting(parallelKey(id));
  if (r.is_default) db.run("update credentials set is_default = 1 where id = (select id from credentials order by created_at limit 1)");
};

export interface Access { id: string; provider: ProviderId; url: string; token?: string }

const refreshing = new Map<string, Promise<ChatGptTokens>>();

/** Everything needed to call the provider now; renews a ChatGPT sign-in, one renewal at a time. */
export const access = async (id: string, force = false): Promise<Access> => {
  const r = row(id);
  const provider = r.provider as ProviderId;
  const url = String(r.base_url || DEFAULT_URLS[provider] || "").replace(/\/+$/, "");
  if (provider === "forge") throw new Error("Sprite Forge has no address of its own");
  if (!url) throw new Error("This connection has no address. Add one under Models.");
  const secret = r.secret ? open(r.secret) : undefined;
  if (provider !== "chatgpt") return { id, provider, url, ...(secret ? { token: secret } : {}) };
  if (!secret) throw new Disconnected("Connect ChatGPT under Models first.");
  let tokens = JSON.parse(secret) as ChatGptTokens;
  if (force || needsRefresh(tokens)) {
    let running = refreshing.get(id);
    if (!running) {
      running = refreshChatGpt(tokens)
        .then((fresh) => { patchCredential(id, { secret: JSON.stringify(fresh) }); return fresh; })
        .catch((error) => { if (error instanceof Disconnected) patchCredential(id, { needsReconnect: true }); throw error; })
        .finally(() => refreshing.delete(id));
      refreshing.set(id, running);
    }
    tokens = await running;
  }
  return { id, provider, url, token: tokens.accessToken };
};
