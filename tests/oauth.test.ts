import { afterEach, expect, test } from "bun:test";
import { challenge, finishChatGpt, needsRefresh, refreshChatGpt, startChatGpt } from "../src/server/oauth.ts";
import { classify, streamText } from "../src/server/llm.ts";
import { mockModel } from "./mock-model.ts";

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const calls: { url: string; form: URLSearchParams }[] = [];
const respond = (make: (form: URLSearchParams) => Response) => {
  globalThis.fetch = (async (url: any, init: any) => { const form = new URLSearchParams(init.body); calls.push({ url: String(url), form }); return make(form); }) as any;
};
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const begin = () => {
  const { url } = startChatGpt(async () => "");
  return new URL(url).searchParams;
};

test("ChatGPT sign-in follows the documented exchange", async () => {
  const asked = begin();
  expect(asked.get("scope")).toContain("chatgpt.tokens.use.direct");
  respond(() => Response.json({
    access_token: "at", refresh_token: "rt", expires_in: 3600, scope: asked.get("scope"),
    id_token: idToken({ iss: "https://auth.openai.com", aud: "client_real", exp: Date.now() / 1000 + 600, nonce: asked.get("nonce"), email: "a@b.c" }),
  }));
  const back = `http://127.0.0.1:1455/auth/callback?code=c0de&client_id=client_real&state=${asked.get("state")}`;
  const tokens = await finishChatGpt(back);
  expect(tokens).toMatchObject({ clientId: "client_real", accessToken: "at", refreshToken: "rt", email: "a@b.c" });
  const { form } = calls.at(-1)!;
  expect(challenge(form.get("code_verifier")!)).toBe(asked.get("code_challenge")!);
  expect(finishChatGpt(back)).rejects.toThrow("doesn't match");
});

test("a sign-in without plan usage, or for someone else, is refused", async () => {
  let asked = begin();
  respond(() => Response.json({ access_token: "at", refresh_token: "rt", scope: "openid" }));
  expect(finishChatGpt(`?code=c&client_id=r&state=${asked.get("state")}`)).rejects.toThrow("Plan usage wasn't granted");
  asked = begin();
  respond(() => Response.json({ access_token: "at", refresh_token: "rt", scope: asked.get("scope"), id_token: idToken({ iss: "https://auth.openai.com", aud: "r", exp: 9e9, nonce: "other" }) }));
  expect(finishChatGpt(`?code=c&client_id=r&state=${asked.get("state")}`)).rejects.toThrow("doesn't check out");
});

test("renewal rotates the token, and a dead one asks to connect again", async () => {
  const old = { clientId: "r", hostId: "h", accessToken: "a", refreshToken: "one", expiresAt: Date.now() + 1000 };
  expect(needsRefresh(old)).toBe(true);
  expect(needsRefresh({ ...old, expiresAt: Date.now() + 3e6 })).toBe(false);
  respond(() => Response.json({ access_token: "b", refresh_token: "two", expires_in: 100 }));
  expect(await refreshChatGpt(old)).toMatchObject({ accessToken: "b", refreshToken: "two" });
  respond(() => Response.json({ error: { code: "refresh_token_reused" } }, { status: 400 }));
  expect(refreshChatGpt(old)).rejects.toThrow("Connect it again");
});

test("plan requests use the Responses API without forbidden fields", async () => {
  const model = mockModel(() => ({ text: "@note hello\n@done\n" }));
  let text = "";
  for await (const t of streamText({ id: "x", provider: "chatgpt", url: model.url, token: "t" }, {
    model: "gpt-6.2-astra", effort: "high", system: "rules", parts: [{ type: "text", text: "draw" }, { type: "image", png: new Uint8Array([1, 2]) }], signal: new AbortController().signal,
  })) text += t;
  model.stop();
  expect(text).toBe("@note hello\n@done\n");
  expect(model.requests[0].path).toBe("/v1/responses");
  expect(Object.keys(model.requests[0].body).sort()).toEqual(["input", "instructions", "model", "reasoning", "store", "stream"]);
  expect(classify(429, "subscription_sharing_usage_limit_exceeded", "").kind).toBe("limit");
  expect(classify(429, "insufficient_quota", "no money").kind).toBe("other");
});
