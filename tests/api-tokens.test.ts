import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app, StudioDurableObject } from "../worker/index.ts";
import { parseApiToken, parseApiTokenScope } from "../worker/api-tokens.ts";
import { insertApiToken, touchApiToken } from "../worker/db.ts";
import { API_TOKEN_CREATE_MAX, API_TOKEN_MAX, API_TOKEN_WINDOW_MS, API_TOKENS_PER_ACCOUNT, DEV_API_KEY, DEV_API_SECRET, SESSION_COOKIE, sha256hex, stripStreamKeys } from "../worker/security.ts";
import type { Env, PublicApiToken, PublicStudio, StudioRecord } from "../worker/types.ts";
import { FakeD1 } from "./fake-d1.ts";
import { FakeR2 } from "./fake-r2.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";
const realFetch = globalThis.fetch;

function fakeCtx(): DurableObjectState {
  const store = new Map<string, unknown>();
  return {
    storage: {
      get: async (key: string) => store.get(key),
      put: async (key: string, value: unknown) => {
        store.set(key, value);
      },
    },
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
  } as unknown as DurableObjectState;
}

function makeEnv(): Env {
  const rooms = new Map<string, StudioDurableObject>();
  const db = new FakeD1();
  const env = {
    LIVEKIT_API_KEY: DEV_API_KEY,
    LIVEKIT_API_SECRET: DEV_API_SECRET,
    LIVEKIT_HTTP_URL: "http://127.0.0.1:7880",
    PUBLIC_LIVEKIT_URL: "ws://127.0.0.1:7880",
    RTMP_YOUTUBE: YT,
    RTMP_LINKEDIN: LI,
    RTMP_X: X,
    EGRESS_TEMPLATE_URL: "http://127.0.0.1:5173/egress-template",
    CASTHOP_ALLOW_DEV_KEYS: "1",
    CASTHOP_DEV: "1",
    CASTHOP_DEV_LOGIN: "1",
    CASTHOP_TRUST_FORWARDED: "1",
    PUBLIC_ORIGIN: "https://casthop.test",
    ASSETS: { fetch: async () => new Response("ok") },
    RECORDINGS: new FakeR2(),
    DB: db,
  } as Env;
  env.STUDIO = {
    idFromName(name: string) {
      return { name } as unknown as DurableObjectId;
    },
    get(id: DurableObjectId) {
      const name = (id as unknown as { name: string }).name;
      let room = rooms.get(name);
      if (!room) {
        room = new StudioDurableObject(fakeCtx(), env);
        rooms.set(name, room);
      }
      return {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          const req = input instanceof Request && init === undefined ? input : new Request(input, init);
          return room!.fetch(req);
        },
      };
    },
  } as unknown as DurableObjectNamespace;
  return env;
}

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

function headerCookies(res: Response): string[] {
  if (typeof res.headers.getSetCookie === "function") return res.headers.getSetCookie();
  const one = res.headers.get("set-cookie");
  return one ? [one] : [];
}

function cookieNamed(res: Response, name: string): string {
  const hit = headerCookies(res).find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(";")[0] : "";
}

const DEV_ORIGIN = "https://127.0.0.1";

async function signIn(env: Env, email: string): Promise<string> {
  const sent = await app.request(
    `${DEV_ORIGIN}/api/auth/magic-link`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) },
    env,
  );
  assert.equal(sent.status, 200, await sent.clone().text());
  const body = await json<{ devLogin?: string }>(sent);
  const login = await app.request(`${DEV_ORIGIN}${body.devLogin}`, { method: "POST", redirect: "manual" }, env);
  assert.equal(login.status, 302);
  return cookieNamed(login, SESSION_COOKIE);
}

async function createStudio(env: Env, cookie: string, title = "Weekly product update") {
  const res = await app.request(
    "https://casthop.test/api/studios",
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ title }) },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  return json<{ id: string }>(res);
}

async function mintToken(env: Env, cookie: string, scope: "read" | "write", label = "Agent") {
  const res = await app.request(
    "https://casthop.test/api/tokens",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ label, scope }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  return json<PublicApiToken & { token: string }>(res);
}

function auth(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}` };
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("StartRoomCompositeEgress")) {
      return new Response(JSON.stringify({ egress_id: "eg_test" }), { status: 200 });
    }
    if (url.includes("StopEgress") || url.includes("/twirp/livekit.") || url.startsWith("http://127.0.0.1:7880")) {
      return new Response("{}", { status: 200 });
    }
    if (typeof init?.body === "string" && init.body.includes(YT)) {
      /* keep secrets out of the mock path */
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

test("parseApiTokenScope and parseApiToken", () => {
  assert.equal(parseApiTokenScope("read"), "read");
  assert.equal(parseApiTokenScope("write"), "write");
  assert.equal(parseApiTokenScope("readwrite"), null);
  assert.equal(parseApiToken("chp_abcdefghij.short"), null);
  assert.ok(parseApiToken("chp_abcdefghij.secretsecretsecret12"));
  assert.equal(parseApiToken("Bearer chp_abcdefghij.secretsecretsecret12"), null);
  assert.equal(parseApiToken("eyJhbGciOiJIUzI1NiJ9.payload.sig"), null);
});

test("stripStreamKeys drops destination urls", () => {
  const stripped = stripStreamKeys({
    egressId: "eg_secret",
    destinations: [{ id: "youtube", url: YT, hasKey: true, urlMasked: "rtmp://…/e-key" }],
  }) as { egressId: null; destinations: { url?: string; hasKey: boolean }[] };
  assert.equal(stripped.egressId, null);
  assert.equal(stripped.destinations[0]?.url, undefined);
  assert.equal(stripped.destinations[0]?.hasKey, true);
  assert.equal(JSON.stringify(stripped).includes("super-secret"), false);
});

test("host creates a token once, lists without the secret, and revokes it", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "host@example.com");
  const created = await mintToken(env, cookie, "write", "Claude");
  assert.ok(created.token.startsWith("chp_"));
  assert.equal(created.scope, "write");
  assert.equal(created.label, "Claude");
  assert.ok(parseApiToken(created.token));

  const listed = await json<{ tokens: PublicApiToken[] }>(
    await app.request("https://casthop.test/api/tokens", { headers: { Cookie: cookie } }, env),
  );
  assert.equal(listed.tokens.length, 1);
  assert.equal(listed.tokens[0]?.id, created.id);
  assert.equal("token" in listed.tokens[0]!, false);
  assert.equal(JSON.stringify(listed).includes(created.token), false);
  assert.equal(JSON.stringify(listed).includes("token_hash"), false);

  const gone = await app.request(`https://casthop.test/api/tokens/${created.id}`, { method: "DELETE", headers: { Cookie: cookie } }, env);
  assert.equal(gone.status, 200);
  const after = await json<{ tokens: PublicApiToken[] }>(
    await app.request("https://casthop.test/api/tokens", { headers: { Cookie: cookie } }, env),
  );
  assert.equal(after.tokens.length, 0);

  const reused = await app.request("https://casthop.test/api/studios", { headers: auth(created.token) }, env);
  assert.equal(reused.status, 401);
});

test("API token is scoped to that host's studios and never returns stream keys", async () => {
  const env = makeEnv();
  const hostCookie = await signIn(env, "owner@example.com");
  const otherCookie = await signIn(env, "other@example.com");
  const { id } = await createStudio(env, hostCookie);
  await createStudio(env, otherCookie, "Other room");
  const write = await mintToken(env, hostCookie, "write");
  const read = await mintToken(env, hostCookie, "read", "Reader");
  const other = await mintToken(env, otherCookie, "write", "Other");

  const studios = await json<{ studios: StudioRecord[] }>(
    await app.request("https://casthop.test/api/studios", { headers: auth(write.token) }, env),
  );
  assert.equal(studios.studios.length, 1);
  assert.equal(studios.studios[0]?.id, id);

  const cookieView = await json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: hostCookie } }, env),
  );
  assert.equal(cookieView.destinations.find((d) => d.id === "youtube")?.url, YT);

  const cookieWins = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}`,
      { headers: { Cookie: hostCookie, Authorization: `Bearer ${read.token}` } },
      env,
    ),
  );
  assert.equal(cookieWins.destinations.find((d) => d.id === "youtube")?.url, YT);

  const createRead = await app.request(
    "https://casthop.test/api/studios",
    { method: "POST", headers: { ...auth(read.token), "Content-Type": "application/json" }, body: JSON.stringify({ title: "Nope" }) },
    env,
  );
  assert.equal(createRead.status, 403);

  const tokenView = await json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: auth(write.token) }, env),
  );
  assert.equal(tokenView.viewerRole, "owner");
  assert.equal(tokenView.destinations.find((d) => d.id === "youtube")?.url, undefined);
  assert.equal(JSON.stringify(tokenView).includes("super-secret"), false);
  assert.equal(JSON.stringify(tokenView).includes(YT), false);

  const liveRead = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    { method: "POST", headers: { ...auth(read.token), "Content-Type": "application/json" }, body: JSON.stringify({ live: true }) },
    env,
  );
  assert.equal(liveRead.status, 403);
  assert.equal((await json<{ error: string }>(liveRead)).error, "write scope required");

  const liveWrite = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    { method: "POST", headers: { ...auth(write.token), "Content-Type": "application/json" }, body: JSON.stringify({ live: true }) },
    env,
  );
  assert.equal(liveWrite.status, 200, await liveWrite.clone().text());
  const liveBody = await json<PublicStudio>(liveWrite);
  assert.equal(JSON.stringify(liveBody).includes("super-secret"), false);
  assert.equal(liveBody.destinations.find((d) => d.id === "youtube")?.url, undefined);

  const stop = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    { method: "POST", headers: { ...auth(write.token), "Content-Type": "application/json" }, body: JSON.stringify({ live: false }) },
    env,
  );
  assert.equal(stop.status, 200, await stop.clone().text());

  const dest = await app.request(
    `https://casthop.test/api/studios/${id}/destinations`,
    {
      method: "POST",
      headers: { ...auth(write.token), "Content-Type": "application/json" },
      body: JSON.stringify({
        destinations: [
          { id: "youtube", kind: "youtube", label: "YouTube", url: "rtmp://a.youtube.com/live2/new-key-aaaa", enabled: true, aspect: "landscape" },
        ],
      }),
    },
    env,
  );
  assert.equal(dest.status, 200, await dest.clone().text());
  const destBody = await json<PublicStudio>(dest);
  assert.equal(JSON.stringify(destBody).includes("new-key-aaaa"), false);
  assert.equal(destBody.destinations[0]?.url, undefined);
  assert.equal(destBody.destinations[0]?.hasKey, true);

  const otherRec = await app.request(`https://casthop.test/api/studios/${id}/recordings`, { headers: auth(other.token) }, env);
  assert.equal(otherRec.status, 403);

  const rec = await app.request(`https://casthop.test/api/studios/${id}/recordings`, { headers: auth(read.token) }, env);
  assert.equal(rec.status, 200);

  const chat = await json<{ messages: unknown[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/chat`, { headers: auth(read.token) }, env),
  );
  assert.ok(Array.isArray(chat.messages));

  const polls = await json<{ polls: unknown[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/polls`, { headers: auth(read.token) }, env),
  );
  assert.ok(Array.isArray(polls.polls));

  const pollRead = await app.request(
    `https://casthop.test/api/studios/${id}/polls`,
    {
      method: "POST",
      headers: { ...auth(read.token), "Content-Type": "application/json" },
      body: JSON.stringify({ question: "A or B?", options: ["A", "B"] }),
    },
    env,
  );
  assert.equal(pollRead.status, 403);

  const createWrite = await app.request(
    `https://casthop.test/api/studios/${id}/polls`,
    {
      method: "POST",
      headers: { ...auth(write.token), "Content-Type": "application/json" },
      body: JSON.stringify({ question: "A or B?", options: ["A", "B"] }),
    },
    env,
  );
  assert.equal(createWrite.status, 200, await createWrite.clone().text());
  const createdPoll = await json<PublicStudio>(createWrite);
  assert.equal(createdPoll.poll?.question, "A or B?");
  assert.equal(JSON.stringify(createdPoll).includes("pollVotes"), false);

  const captions = await app.request(`https://casthop.test/api/studios/${id}/recordings/captions.vtt`, { headers: auth(read.token) }, env);
  assert.ok(captions.status === 200 || captions.status === 404);

  const query = await app.request(`https://casthop.test/api/studios?token=${encodeURIComponent(write.token)}`, {}, env);
  assert.equal(query.status, 401);
});

test("lastUsedAt is written on first use, then skipped inside the rate window", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "touch@example.com");
  const created = await mintToken(env, cookie, "read");
  assert.equal(created.lastUsedAt, null);

  const first = await app.request("https://casthop.test/api/studios", { headers: auth(created.token) }, env);
  assert.equal(first.status, 200);
  const afterFirst = await json<{ tokens: PublicApiToken[] }>(
    await app.request("https://casthop.test/api/tokens", { headers: { Cookie: cookie } }, env),
  );
  const used = afterFirst.tokens[0]?.lastUsedAt;
  assert.ok(typeof used === "number");

  const second = await app.request("https://casthop.test/api/studios", { headers: auth(created.token) }, env);
  assert.equal(second.status, 200);
  const afterSecond = await json<{ tokens: PublicApiToken[] }>(
    await app.request("https://casthop.test/api/tokens", { headers: { Cookie: cookie } }, env),
  );
  assert.equal(afterSecond.tokens[0]?.lastUsedAt, used);

  await touchApiToken(env.DB, created.id, used - API_TOKEN_WINDOW_MS - 1);
  const third = await app.request("https://casthop.test/api/studios", { headers: auth(created.token) }, env);
  assert.equal(third.status, 200);
  const afterStale = await json<{ tokens: PublicApiToken[] }>(
    await app.request("https://casthop.test/api/tokens", { headers: { Cookie: cookie } }, env),
  );
  const refreshed = afterStale.tokens[0]?.lastUsedAt;
  assert.ok(typeof refreshed === "number");
  assert.ok(refreshed >= used);
});

test("every API token call is rate limited", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "rate@example.com");
  const { token } = await mintToken(env, cookie, "read");
  let last = 200;
  for (let i = 0; i < API_TOKEN_MAX + 2; i++) {
    const res = await app.request("https://casthop.test/api/studios", { headers: auth(token) }, env);
    last = res.status;
    if (res.status === 429) break;
  }
  assert.equal(last, 429);
});

test("token cap and create rate, and cookie auth still works without a token", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "cap@example.com");
  for (let i = 0; i < API_TOKEN_CREATE_MAX; i++) {
    await mintToken(env, cookie, "read", `T${i}`);
  }
  const rate = await app.request(
    "https://casthop.test/api/tokens",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ label: "extra", scope: "read" }),
    },
    env,
  );
  assert.equal(rate.status, 429);

  const other = await signIn(env, "cap2@example.com");
  const me = await json<{ id: string }>(await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: other } }, env));
  for (let i = 0; i < API_TOKENS_PER_ACCOUNT; i++) {
    const id = `tok${i}abcdefghijkl`.slice(0, 16);
    await insertApiToken(env.DB, {
      id,
      accountId: me.id,
      tokenHash: await sha256hex(`prefill-${id}`),
      label: "filled",
      scope: "read",
      createdAt: Date.now(),
    });
  }
  const capped = await app.request(
    "https://casthop.test/api/tokens",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: other },
      body: JSON.stringify({ label: "one more", scope: "read" }),
    },
    env,
  );
  assert.equal(capped.status, 429);

  const studios = await app.request("https://casthop.test/api/studios", { headers: { Cookie: cookie } }, env);
  assert.equal(studios.status, 200);

  const signedOut = await app.request(
    "https://casthop.test/api/tokens",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scope: "write" }) },
    env,
  );
  assert.equal(signedOut.status, 401);
});

test("POST /api/tokens with a null body is 400, not 500", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "nullbody@example.com");
  const res = await app.request(
    "https://casthop.test/api/tokens",
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "null" },
    env,
  );
  assert.equal(res.status, 400);
  assert.equal((await json<{ error: string }>(res)).error, "scope must be read or write");
});
