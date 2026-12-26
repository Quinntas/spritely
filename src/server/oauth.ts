/**
 * Connecting an account instead of pasting a key.
 *
 * ChatGPT: OpenAI's "Sign in with ChatGPT" for open-source apps. The app
 * registers itself, uses PKCE, and the browser comes back to 127.0.0.1:1455.
 * OpenRouter: PKCE that hands out a key the user controls.
 * Both follow cucabot's packages/credentials/src/oauth.ts.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE = `${ISSUER}/api/accounts/oauth/revoke`;
const RESOURCE = "https://api.openai.com/v1";
const PORT = 1455;
export const CHATGPT_REDIRECT = `http://127.0.0.1:${PORT}/auth/callback`;
const REGISTRATION_CLIENT = "dynamic_agent_client";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = ["openid", "profile", "email", "offline_access", "resource.invoke", PLAN_SCOPE];
const TTL = 15 * 60_000;

export class ConnectError extends Error {}
/** The account has to be connected again. */
export class Disconnected extends Error {}

export interface ChatGptTokens {
  clientId: string;
  hostId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  earliestRefreshAt?: number;
  email?: string;
}

interface Session { provider: "chatgpt" | "openrouter"; verifier: string; state: string; nonce: string; hostId: string; redirect: string; expiresAt: number }
const sessions = new Map<string, Session>();

const token = () => randomBytes(32).toString("base64url");
export const challenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const query = (params: Record<string, string>) => Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

const start = (provider: Session["provider"], redirect: string): Session => {
  for (const [state, s] of sessions) if (s.expiresAt < Date.now()) sessions.delete(state);
  const session: Session = { provider, verifier: token(), state: token(), nonce: token(), hostId: `urn:uuid:${randomUUID()}`, redirect, expiresAt: Date.now() + TTL };
  sessions.set(session.state, session);
  return session;
};

const take = (provider: Session["provider"], state: string | null): Session => {
  const session = state ? sessions.get(state) : undefined;
  if (!session || session.provider !== provider || session.expiresAt < Date.now())
    throw new ConnectError("This sign-in doesn't match the one you started. Start again.");
  sessions.delete(session.state);
  return session;
};

let relay: ReturnType<typeof Bun.serve> | undefined;
let relayTimer: Timer | undefined;

/** Listens for the browser coming back from ChatGPT. False when another program holds the port. */
const listen = (finish: (url: string) => Promise<string>): boolean => {
  clearTimeout(relayTimer);
  relayTimer = setTimeout(() => { relay?.stop(); relay = undefined; }, TTL);
  if (relay) return true;
  try {
    relay = Bun.serve({
      hostname: "127.0.0.1",
      port: PORT,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname !== "/auth/callback") return new Response("Not found", { status: 404 });
        const page = (title: string, text: string) =>
          new Response(`<!doctype html><meta charset="utf-8"><title>Spritely</title><body style="font:16px system-ui;max-width:32rem;margin:20vh auto;padding:0 1rem"><h1 style="font-size:1.4rem">${title}</h1><p>${Bun.escapeHTML(text)}</p>`, {
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        try {
          const label = await finish(request.url);
          setTimeout(() => { relay?.stop(); relay = undefined; }, 500);
          return page("ChatGPT is connected", `${label} is ready. You can close this tab and go back to Spritely.`);
        } catch (error) {
          return page("That didn't work", error instanceof Error ? error.message : String(error));
        }
      },
    });
    return true;
  } catch {
    return false;
  }
};

export const startChatGpt = (finish: (url: string) => Promise<string>): { url: string; listening: boolean } => {
  const listening = listen(finish);
  const s = start("chatgpt", CHATGPT_REDIRECT);
  return {
    listening,
    url: `${AUTHORIZE}?${query({
      client_id: REGISTRATION_CLIENT, agent_name_hint: "Spritely", ext_agent_host_id: s.hostId, response_type: "code", redirect_uri: s.redirect,
      scope: SCOPES.join(" "), resource: RESOURCE, state: s.state, nonce: s.nonce, code_challenge: challenge(s.verifier), code_challenge_method: "S256",
    })}`,
  };
};

export const startOpenRouter = (callback: string): { url: string } => {
  const s = start("openrouter", callback);
  const back = new URL(callback);
  back.searchParams.set("spritely_state", s.state);
  return { url: `https://openrouter.ai/auth?${query({ callback_url: back.toString(), code_challenge: challenge(s.verifier), code_challenge_method: "S256" })}` };
};

const json = async (response: Response): Promise<any> => {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return {}; }
};
const post = (url: string, fields: Record<string, string>) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(30_000),
  });
const errorCode = (body: any): string | undefined => (typeof body?.error === "string" ? body.error : typeof body?.error?.code === "string" ? body.error.code : undefined);

const epoch = (value: unknown): number | undefined => {
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? undefined : parsed;
};

/** Checks issuer, audience, expiry and nonce; the token came straight from OpenAI over TLS. */
export const readIdToken = (idToken: unknown, clientId: string, nonce: string, now = Date.now()): { email?: string } => {
  try {
    const claims = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString("utf8"));
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss === ISSUER && audience.includes(clientId) && claims.exp * 1000 > now && claims.nonce === nonce)
      return typeof claims.email === "string" ? { email: claims.email } : {};
  } catch { /* handled below */ }
  throw new ConnectError("ChatGPT returned an identity that doesn't check out. Start again.");
};

export const finishChatGpt = async (redirected: string): Promise<ChatGptTokens> => {
  let params: URLSearchParams;
  try {
    params = new URL(redirected.trim(), CHATGPT_REDIRECT).searchParams;
  } catch {
    throw new ConnectError("Paste the whole address your browser ended up on.");
  }
  const s = take("chatgpt", params.get("state"));
  const failed = params.get("error");
  if (failed) throw new ConnectError(failed === "access_denied" ? "ChatGPT access was declined." : `ChatGPT said: ${params.get("error_description") ?? failed}`);
  const code = params.get("code");
  const clientId = params.get("client_id");
  if (!code) throw new ConnectError("The address has no sign-in code. Start again.");
  if (!clientId || clientId === REGISTRATION_CLIENT) throw new ConnectError("ChatGPT didn't finish registering the app. Start again.");
  const response = await post(TOKEN, { grant_type: "authorization_code", client_id: clientId, code, code_verifier: s.verifier, redirect_uri: s.redirect, resource: RESOURCE });
  const body = await json(response);
  if (!response.ok || typeof body.access_token !== "string" || typeof body.refresh_token !== "string")
    throw new ConnectError(`ChatGPT refused the sign-in (${errorCode(body) ?? `HTTP ${response.status}`}). Start again.`);
  if (!String(body.scope ?? "").split(/\s+/).includes(PLAN_SCOPE))
    throw new ConnectError("Plan usage wasn't granted. It needs a Plus or Pro plan, and plan usage must be allowed on the consent screen.");
  const { email } = readIdToken(body.id_token, clientId, s.nonce);
  return tokensFrom(body, { clientId, hostId: s.hostId, refreshToken: body.refresh_token, ...(email ? { email } : {}) });
};

const tokensFrom = (body: any, old: Pick<ChatGptTokens, "clientId" | "hostId" | "refreshToken" | "email">): ChatGptTokens => {
  const earliest = epoch(body.earliest_refresh_at);
  return {
    clientId: old.clientId, hostId: old.hostId, ...(old.email ? { email: old.email } : {}),
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : old.refreshToken,
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    ...(earliest ? { earliestRefreshAt: earliest } : {}),
  };
};

/** Refresh when less than ten minutes remain, unless OpenAI asked to wait and the token still works. */
export const needsRefresh = (t: ChatGptTokens, now = Date.now()): boolean => {
  const left = t.expiresAt - now;
  if (left > 10 * 60_000) return false;
  return !(t.earliestRefreshAt !== undefined && now < t.earliestRefreshAt && left > 60_000);
};

const DEAD = new Set(["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"]);

export const refreshChatGpt = async (t: ChatGptTokens): Promise<ChatGptTokens> => {
  const response = await post(TOKEN, { grant_type: "refresh_token", client_id: t.clientId, refresh_token: t.refreshToken, resource: RESOURCE });
  const body = await json(response);
  if (response.ok && typeof body.access_token === "string") return tokensFrom(body, t);
  const code = errorCode(body);
  if (code && DEAD.has(code)) throw new Disconnected("ChatGPT was disconnected. Connect it again under Models.");
  throw new Error(`Could not renew the ChatGPT sign-in (${code ?? `HTTP ${response.status}`})`);
};

export const revokeChatGpt = async (t: ChatGptTokens): Promise<void> =>
  void (await post(REVOKE, { token: t.refreshToken, token_type_hint: "refresh_token", client_id: t.clientId }));

export const finishOpenRouter = async (url: URL): Promise<string> => {
  const s = take("openrouter", url.searchParams.get("spritely_state"));
  const code = url.searchParams.get("code");
  if (!code) throw new ConnectError("OpenRouter returned no code. Start again.");
  const response = await fetch("https://openrouter.ai/api/v1/auth/keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, code_verifier: s.verifier, code_challenge_method: "S256" }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await json(response);
  if (!response.ok || typeof body.key !== "string") throw new ConnectError(`OpenRouter refused the sign-in (HTTP ${response.status}). Start again.`);
  return body.key;
};
