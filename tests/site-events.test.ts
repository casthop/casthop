import assert from "node:assert/strict";
import { test } from "node:test";
import { CF_BEACON_SCRIPT_SRC, injectCloudflareBeacon, sanitizeBeaconToken } from "../shared/cf-beacon.ts";
import { app, StudioDurableObject } from "../worker/index.ts";
import { confirmWaitlist, insertWaitlist, utcDay } from "../worker/db.ts";
import { SITE_EVENT_IP_MAX, SITE_EVENT_MAX_BODY } from "../worker/site-events.ts";
import { DEV_API_KEY, DEV_API_SECRET } from "../worker/security.ts";
import type { Env } from "../worker/types.ts";
import siteWorker, { type SiteEnv } from "../site/worker.ts";
import { FakeD1 } from "./fake-d1.ts";
import { FakeR2 } from "./fake-r2.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";
const ORIGIN = "https://casthop.test";
const STATS = "site-stats-token-for-tests";
const BEACON = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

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
    CASTHOP_TRUST_FORWARDED: "1",
    PUBLIC_ORIGIN: ORIGIN,
    ASSETS: { fetch: async () => new Response("ok") },
    RECORDINGS: new FakeR2(),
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

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function postEvent(
  env: Env,
  body: string,
  headers: HeadersInit = { "Content-Type": "application/json" },
): Promise<Response> {
  return app.request(`${ORIGIN}/api/event`, { method: "POST", headers, body }, env);
}

test("site events increment allowlisted names by UTC day", async () => {
  const env = makeEnv();
  const first = await postEvent(env, JSON.stringify({ event: "nav_pricing" }));
  assert.equal(first.status, 204);
  const second = await postEvent(env, JSON.stringify({ event: "nav_pricing" }));
  assert.equal(second.status, 204);
  const hero = await postEvent(env, JSON.stringify({ event: "hero_waitlist" }));
  assert.equal(hero.status, 204);
  env.STATS_SECRET = STATS;
  const stats = await app.request(`${ORIGIN}/api/stats`, { headers: { Authorization: `Bearer ${STATS}` } }, env);
  assert.equal(stats.status, 200);
  const body = await json<{
    events: { day: string; event: string; count: number }[];
    waitlist: { pending: number; confirmed: number };
  }>(stats);
  assert.deepEqual(body.waitlist, { pending: 0, confirmed: 0 });
  const day = utcDay();
  assert.deepEqual(
    body.events.filter((row) => row.day === day),
    [
      { day, event: "hero_waitlist", count: 1 },
      { day, event: "nav_pricing", count: 2 },
    ],
  );
});

test("site events accept sendBeacon text/plain JSON and reject unknown names", async () => {
  const env = makeEnv();
  const beacon = await postEvent(env, JSON.stringify({ event: "hero_waitlist" }), {
    "Content-Type": "text/plain;charset=UTF-8",
  });
  assert.equal(beacon.status, 204);
  const raw = await postEvent(env, "nav_pricing", { "Content-Type": "text/plain" });
  assert.equal(raw.status, 204);
  const unknown = await postEvent(env, JSON.stringify({ event: "home_view" }));
  assert.equal(unknown.status, 400);
});

function streamBody(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

test("site events accept a body with no Content-Length", async () => {
  const env = makeEnv();
  const res = await app.request(
    `${ORIGIN}/api/event`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: streamBody(new TextEncoder().encode(JSON.stringify({ event: "nav_pricing" }))),
    },
    env,
  );
  assert.equal(res.status, 204);
});

test("site events reject a body over 1KB without counting it", async () => {
  const env = makeEnv({ STATS_SECRET: STATS });
  const oversized = new TextEncoder().encode("x".repeat(SITE_EVENT_MAX_BODY + 1024));
  const res = await app.request(
    `${ORIGIN}/api/event`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: streamBody(oversized),
    },
    env,
  );
  assert.equal(res.status, 413);
  const stats = await app.request(`${ORIGIN}/api/stats`, { headers: { Authorization: `Bearer ${STATS}` } }, env);
  assert.equal(stats.status, 200);
  const body = await json<{ events: unknown[] }>(stats);
  assert.deepEqual(body.events, []);
});

test("site events are rate limited per IP", async () => {
  const env = makeEnv();
  const ip = { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.88" };
  for (let i = 0; i < SITE_EVENT_IP_MAX; i++) {
    const res = await postEvent(env, JSON.stringify({ event: "nav_pricing" }), ip);
    assert.equal(res.status, 204);
  }
  const blocked = await postEvent(env, JSON.stringify({ event: "nav_pricing" }), ip);
  assert.equal(blocked.status, 429);
});

test("site stats stay off unless STATS_SECRET is set and include waitlist totals", async () => {
  const env = makeEnv();
  const off = await app.request(`${ORIGIN}/api/stats`, {}, env);
  assert.equal(off.status, 404);
  env.STATS_SECRET = STATS;
  const denied = await app.request(`${ORIGIN}/api/stats`, { headers: { Authorization: "Bearer nope" } }, env);
  assert.equal(denied.status, 401);
  await insertWaitlist(env.DB, {
    email: "pending@example.com",
    useCase: null,
    source: "site",
    createdAt: 1,
    confirmedAt: null,
  });
  await insertWaitlist(env.DB, {
    email: "in@example.com",
    useCase: null,
    source: "site",
    createdAt: 2,
    confirmedAt: null,
  });
  assert.equal(await confirmWaitlist(env.DB, "in@example.com", 3), true);
  const ok = await app.request(`${ORIGIN}/api/stats`, { headers: { Authorization: `Bearer ${STATS}` } }, env);
  assert.equal(ok.status, 200);
  const body = await json<{ waitlist: { pending: number; confirmed: number } }>(ok);
  assert.deepEqual(body.waitlist, { pending: 1, confirmed: 1 });
});

test("sanitizeBeaconToken rejects empty and short values", () => {
  assert.equal(sanitizeBeaconToken(""), null);
  assert.equal(sanitizeBeaconToken("short"), null);
  assert.equal(sanitizeBeaconToken(BEACON), BEACON);
});

test("injectCloudflareBeacon writes the official snippet once", () => {
  const html = "<html><body>hi</body></html>";
  assert.equal(injectCloudflareBeacon(html, ""), html);
  const once = injectCloudflareBeacon(html, BEACON);
  assert.ok(once.includes(`src="${CF_BEACON_SCRIPT_SRC}"`));
  assert.ok(once.includes(`data-cf-beacon='{"token":"${BEACON}"}'`));
  assert.equal(injectCloudflareBeacon(once, BEACON), once);
});

function siteEnv(overrides: Partial<SiteEnv> = {}): SiteEnv {
  const html = "<html><body><p>home</p></body></html>";
  return {
    DB: new FakeD1(),
    ASSETS: {
      fetch: async () => new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }),
    },
    ...overrides,
  };
}

test("casthop-site omits the beacon unless CF_BEACON_TOKEN is set", async () => {
  const unset = await siteWorker.fetch(new Request(`${ORIGIN}/`), siteEnv());
  assert.equal(await unset.text(), "<html><body><p>home</p></body></html>");
  const bad = await siteWorker.fetch(new Request(`${ORIGIN}/`), siteEnv({ CF_BEACON_TOKEN: "nope" }));
  assert.equal(await bad.text(), "<html><body><p>home</p></body></html>");
  const on = await siteWorker.fetch(new Request(`${ORIGIN}/`), siteEnv({ CF_BEACON_TOKEN: BEACON }));
  const html = await on.text();
  assert.ok(html.includes(CF_BEACON_SCRIPT_SRC));
  assert.ok(html.includes(`{"token":"${BEACON}"}`));
  assert.equal(on.headers.get("content-security-policy")?.includes("static.cloudflareinsights.com"), true);
});

test("casthop-site routes click events and stats", async () => {
  const env = siteEnv({ STATS_SECRET: STATS });
  const posted = await siteWorker.fetch(
    new Request(`${ORIGIN}/api/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "nav_pricing" }),
    }),
    env,
  );
  assert.equal(posted.status, 204);
  const stats = await siteWorker.fetch(
    new Request(`${ORIGIN}/api/stats`, { headers: { Authorization: `Bearer ${STATS}` } }),
    env,
  );
  assert.equal(stats.status, 200);
  const body = await json<{ events: { event: string; count: number }[] }>(stats);
  assert.equal(body.events[0]?.event, "nav_pricing");
  assert.equal(body.events[0]?.count, 1);
});
