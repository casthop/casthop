import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app, StudioDurableObject } from "../worker/index.ts";
import { DEV_API_KEY, DEV_API_SECRET, SESSION_COOKIE } from "../worker/security.ts";
import { upsertStudioX } from "../worker/db.ts";
import { FakeD1 } from "./fake-d1.ts";
import {
  ingestUrl,
  parseXChatPage,
  xAuthorizeUrl,
  xLiveMessage,
  xOauthConfigured,
  X_SCOPES,
} from "../worker/x-live.ts";
import type { Env, PublicStudio } from "../worker/types.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";
const X_RTMPS = "rtmps://a.live.x.com:443/x";
const X_KEY = "x-stream-key-secret";
const X_INGEST = `${X_RTMPS}/${X_KEY}`;

const xCalls: string[] = [];
let xSourceStatus = 200;
let xBroadcastStatus = 201;
let egressStartBodies: string[] = [];
const realFetch = globalThis.fetch;

function fakeCtx(): DurableObjectState {
  const store = new Map<string, unknown>();
  let alarm: number | null = null;
  return {
    storage: {
      get: async (key: string) => store.get(key),
      put: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      setAlarm: async (at: number) => {
        alarm = at;
      },
      getAlarm: async () => alarm,
      deleteAlarm: async () => {
        alarm = null;
      },
    },
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
  } as unknown as DurableObjectState;
}

function makeEnv(overrides: Partial<Env> = {}): Env {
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
    CASTHOP_EMPTY_GRACE_MS: "60000",
    CASTHOP_TRUST_FORWARDED: "1",
    PUBLIC_ORIGIN: "https://casthop.test",
    ASSETS: { fetch: async () => new Response("ok") },
    RECORDINGS: {},
    DB: db,
    ...overrides,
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

function xEnv(overrides: Partial<Env> = {}): Env {
  return makeEnv({ X_CLIENT_ID: "x-client", X_CLIENT_SECRET: "x-secret", ...overrides });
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

async function signIn(env: Env, email = "owner@example.com"): Promise<string> {
  const sent = await app.request(
    `${DEV_ORIGIN}/api/auth/magic-link`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    },
    env,
  );
  assert.equal(sent.status, 200, await sent.clone().text());
  const body = await json<{ ok: boolean; devLogin?: string }>(sent);
  assert.ok(body.devLogin);
  const login = await app.request(`${DEV_ORIGIN}${body.devLogin}`, { method: "POST", redirect: "manual" }, env);
  assert.equal(login.status, 302);
  const cookie = cookieNamed(login, SESSION_COOKIE);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE}=`));
  return cookie;
}

async function createStudio(env: Env, email = "owner@example.com") {
  const cookie = await signIn(env, email);
  const res = await app.request(
    "https://casthop.test/api/studios",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ title: "Weekly product update" }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  const created = await json<{ id: string }>(res);
  return { id: created.id, cookie };
}

async function enableXDest(env: Env, id: string, cookie: string): Promise<void> {
  const studio = await json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env),
  );
  const destinations = studio.destinations.map((d) => (d.kind === "x" ? { ...d, enabled: true } : d));
  const res = await app.request(
    `https://casthop.test/api/studios/${id}/destinations`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ destinations }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
}

async function connectXRow(env: Env, studioId: string): Promise<void> {
  await upsertStudioX(env.DB, {
    studio_id: studioId,
    x_user_id: "42",
    username: "ana",
    access_token: "x-access",
    refresh_token: "x-refresh",
    access_expires_at: Date.now() + 3_600_000,
    source_id: "src_1",
    chat_option: 2,
    broadcast_id: null,
    created_at: Date.now(),
  });
}

async function goLiveAndWatch(env: Env, id: string, cookie: string): Promise<PublicStudio> {
  const live = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ live: true }),
    },
    env,
  );
  assert.equal(live.status, 200, await live.clone().text());
  const watch = await env.STUDIO.get(env.STUDIO.idFromName(id)).fetch(`https://studio/${id}?action=watch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(watch.status, 200, await watch.clone().text());
  return json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env),
  );
}

function xPath(url: string): string {
  try {
    return new URL(url).pathname + new URL(url).search;
  } catch {
    return url;
  }
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("api.x.com/2") || url.includes("x.com/i/oauth2")) {
      xCalls.push(`${method} ${xPath(url)}`);
    }
    if (url.includes("api.x.com/2/oauth2/token")) {
      return Response.json({ access_token: "x-access", refresh_token: "x-refresh", expires_in: 7200 });
    }
    if (url.includes("api.x.com/2/users/me")) {
      return Response.json({ data: { id: "42", username: "ana", name: "Ana" } });
    }
    if (url.includes("api.x.com/2/region")) {
      return Response.json({ data: { region: "us-east-1" } });
    }
    if (url.includes("/stream_key")) {
      return Response.json({ data: { stream_key: X_KEY } });
    }
    if (url.includes("api.x.com/2/sources") && method === "POST") {
      return Response.json({ data: { id: "src_1", name: "Casthop", rtmps_url: X_RTMPS, stream_key: X_KEY } }, { status: 201 });
    }
    if (url.includes("api.x.com/2/sources/") && method === "GET") {
      if (xSourceStatus !== 200) return new Response("{}", { status: xSourceStatus });
      return Response.json({ data: { id: "src_1", name: "Casthop", rtmps_url: X_RTMPS } });
    }
    if (url.includes("api.x.com/2/sources") && method === "GET") {
      if (xSourceStatus !== 200) return new Response("{}", { status: xSourceStatus });
      return Response.json({ data: [] });
    }
    if (url.includes("api.x.com/2/broadcasts") && url.includes("/chat")) {
      return Response.json({
        data: [{ id: "c1", text: "hello from x", author_id: "99", author_name: "Viewer X" }],
        includes: { users: [{ id: "99", name: "Viewer X", username: "viewerx" }] },
      });
    }
    if (url.includes("api.x.com/2/broadcasts") && url.includes("/state") && method === "PUT") {
      return Response.json({ data: { id: "b1", state: "ENDED" } });
    }
    if (url.includes("api.x.com/2/broadcasts") && method === "POST") {
      if (xBroadcastStatus !== 200 && xBroadcastStatus !== 201) {
        return new Response("{}", { status: xBroadcastStatus });
      }
      return Response.json({ data: { id: "b1", state: "RUNNING", share_url: "https://x.com/i/broadcasts/b1" } }, { status: xBroadcastStatus });
    }
    if (url.includes("StartRoomCompositeEgress")) {
      egressStartBodies.push(typeof init?.body === "string" ? init.body : "");
      return Response.json({ egress_id: "eg_x" });
    }
    if (url.includes("StopEgress") || url.includes("UpdateStream")) {
      return Response.json({});
    }
    if (url.includes("ListEgress")) {
      return Response.json({
        items: [
          {
            egressId: "eg_x",
            roomName: "studio",
            status: 1,
            streamResults: [{ url: YT, status: 0, startedAt: Date.now(), bytes: 4096 }],
          },
        ],
      });
    }
    if (url.includes("ListParticipants")) {
      return Response.json({ participants: [{ identity: "host" }] });
    }
    if (url.includes("/twirp/livekit.")) {
      return Response.json({});
    }
    if (url.startsWith("http://127.0.0.1:7880")) {
      return new Response("ok", { status: 200 });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

test("xOauthConfigured is off without both client values", () => {
  assert.equal(xOauthConfigured({}), false);
  assert.equal(xOauthConfigured({ X_CLIENT_ID: "id" }), false);
  assert.equal(xOauthConfigured({ X_CLIENT_SECRET: "secret" }), false);
  assert.equal(xOauthConfigured({ X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret" }), true);
});

test("ingestUrl joins rtmps URL and key", () => {
  assert.equal(ingestUrl(`${X_RTMPS}/`, `/${X_KEY}`), X_INGEST);
  assert.equal(ingestUrl("https://example.com", X_KEY), null);
});

test("parseXChatPage reads comments and caps text", () => {
  const page = parseXChatPage({
    data: [
      { id: "c1", text: "hello from x", author_id: "99", created_at_ms: "1700000000000" },
      { id: "skip", text: "   " },
      { id: "c2", text: "z".repeat(500), author_name: "Ada" },
    ],
    includes: { users: [{ id: "99", name: "Viewer X", username: "viewerx" }] },
  });
  assert.ok(page);
  assert.equal(page.comments.length, 2);
  assert.deepEqual(page.comments[0], {
    id: "x:c1",
    from: "x:99",
    name: "Viewer X",
    text: "hello from x",
    at: 1700000000000,
    source: "x",
  });
  assert.equal(page.comments[1]?.text.length, 400);
  assert.equal(page.comments[1]?.name, "Ada");
});

test("xAuthorizeUrl asks for broadcast scopes", async () => {
  const url = await xAuthorizeUrl({ X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret", PUBLIC_ORIGIN: "https://casthop.test" }, "https://casthop.test/api/studios/s1/x/connect", "st", "chal");
  assert.ok(url);
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, "https://x.com/i/oauth2/authorize");
  assert.equal(parsed.searchParams.get("scope"), X_SCOPES);
  assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
  assert.equal(parsed.searchParams.get("redirect_uri"), "https://casthop.test/api/auth/x/callback");
});

test("GET /api/config hides X when unconfigured", async () => {
  const env = makeEnv();
  const res = await app.request("https://casthop.test/api/config", {}, env);
  assert.equal(res.status, 200);
  const body = await json<{ x: boolean; destinationChat: { x: boolean } }>(res);
  assert.equal(body.x, false);
  assert.equal(body.destinationChat.x, false);
});

test("X connect and account routes 404 when unconfigured", async () => {
  const env = makeEnv();
  const { id, cookie } = await createStudio(env);
  const connect = await app.request(`https://casthop.test/api/studios/${id}/x/connect`, { headers: { Cookie: cookie }, redirect: "manual" }, env);
  assert.equal(connect.status, 404);
  const post = await app.request(
    `https://casthop.test/api/studios/${id}/x`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ disconnect: true }),
    },
    env,
  );
  assert.equal(post.status, 404);
  const callback = await app.request("https://casthop.test/api/auth/x/callback?code=a&state=b", {}, env);
  assert.equal(callback.status, 404);
});

test("connect X redirects to X OAuth and guests cannot start it", async () => {
  const env = xEnv();
  const { id, cookie } = await createStudio(env);
  const start = await app.request(`https://casthop.test/api/studios/${id}/x/connect`, { headers: { Cookie: cookie }, redirect: "manual" }, env);
  assert.equal(start.status, 302);
  const location = start.headers.get("location") ?? "";
  assert.match(location, /x\.com\/i\/oauth2\/authorize/);
  assert.match(location, /broadcast\.read/);
  assert.match(location, /broadcast\.write/);
  const guest = await app.request(`https://casthop.test/api/studios/${id}/x/connect`, { redirect: "manual" }, env);
  assert.equal(guest.status, 403);
});

test("OAuth callback stores the account and never returns the stream key", async () => {
  const env = xEnv();
  const { id, cookie } = await createStudio(env);
  const start = await app.request(`https://casthop.test/api/studios/${id}/x/connect`, { headers: { Cookie: cookie }, redirect: "manual" }, env);
  const location = start.headers.get("location") ?? "";
  const state = new URL(location).searchParams.get("state") ?? "";
  const oauthCookie = cookieNamed(start, "casthop_xoauth");
  const callback = await app.request(
    `https://casthop.test/api/auth/x/callback?code=ok&state=${state}`,
    { redirect: "manual", headers: { Cookie: `${cookie}; ${oauthCookie}` } },
    env,
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get("location"), `/studio/${id}?x=ok`);
  const studio = await json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env),
  );
  const dest = studio.destinations.find((d) => d.kind === "x");
  assert.equal(dest?.managed, true);
  assert.equal(dest?.detail, "@ana");
  assert.equal(dest?.enabled, true);
  assert.equal(dest?.url, undefined);
  assert.equal(JSON.stringify(studio).includes(X_KEY), false);
  const cfg = await json<{ x: boolean; destinationChat: { x: boolean } }>(
    await app.request(`https://casthop.test/api/config?studio=${id}`, {}, env),
  );
  assert.equal(cfg.x, true);
  assert.equal(cfg.destinationChat.x, true);
});

test("Go live starts an X broadcast; Stop ends it; chat can be pinned", async () => {
  xCalls.length = 0;
  egressStartBodies = [];
  xSourceStatus = 200;
  xBroadcastStatus = 201;
  const env = xEnv();
  const { id, cookie } = await createStudio(env);
  await connectXRow(env, id);
  await enableXDest(env, id, cookie);
  const after = await goLiveAndWatch(env, id, cookie);
  assert.equal(JSON.stringify(after).includes(X_KEY), false);
  assert.ok(egressStartBodies.some((body) => body.includes(X_INGEST)));
  assert.ok(xCalls.some((c) => c.startsWith("POST /2/broadcasts")));
  const xMsg = after.chat.find((m) => m.source === "x");
  assert.ok(xMsg);
  assert.equal(xMsg.text, "hello from x");
  assert.equal(xMsg.name, "Viewer X");
  const pinned = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/pin`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ chatId: xMsg.id }),
      },
      env,
    ),
  );
  assert.equal(pinned.pinnedChat?.id, xMsg.id);
  assert.equal(pinned.pinnedChat?.source, "x");
  const stop = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ live: false }),
    },
    env,
  );
  assert.equal(stop.status, 200, await stop.clone().text());
  assert.ok(xCalls.some((c) => c.includes("/broadcasts/b1/state")));
});

test("an ineligible X account fails that dest and keeps other destinations", async () => {
  xCalls.length = 0;
  egressStartBodies = [];
  xSourceStatus = 403;
  xBroadcastStatus = 201;
  const env = xEnv();
  const { id, cookie } = await createStudio(env);
  await connectXRow(env, id);
  await enableXDest(env, id, cookie);
  const after = await goLiveAndWatch(env, id, cookie);
  const dest = after.destinations.find((d) => d.kind === "x");
  assert.equal(dest?.status, "failed");
  assert.equal(dest?.error, xLiveMessage(403));
  assert.ok(egressStartBodies.some((body) => body.includes(YT)));
  assert.equal(egressStartBodies.some((body) => body.includes(X_INGEST)), false);
  xSourceStatus = 200;
});

test("xLiveMessage is plain for expired and ineligible accounts", () => {
  assert.equal(xLiveMessage(401), "X sign-in expired. Connect the account again.");
  assert.equal(xLiveMessage(403), "This X account cannot go live.");
});
