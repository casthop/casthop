import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { app, StudioDurableObject } from "../worker/index.ts";
import {
  findInviteByHash,
  guestInviteIsLive,
  guestJoinUrl,
  hashInviteToken,
  liveGuestInvites,
  MAX_GUEST_INVITES,
  parseInviteToken,
  parseInviteTtlHours,
  type GuestInvite,
} from "../worker/guest-invites.ts";
import { DEV_API_KEY, DEV_API_SECRET, SESSION_COOKIE } from "../worker/security.ts";
import type { Env } from "../worker/types.ts";
import { FakeD1 } from "./fake-d1.ts";
import { FakeR2 } from "./fake-r2.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";
const realFetch = globalThis.fetch;
const realNow = Date.now;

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
    CASTHOP_DEV_LOGIN: "1",
    CASTHOP_TRUST_FORWARDED: "1",
    PUBLIC_ORIGIN: "https://casthop.test",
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

function headerCookies(res: Response): string[] {
  if (typeof res.headers.getSetCookie === "function") return res.headers.getSetCookie();
  const one = res.headers.get("set-cookie");
  return one ? [one] : [];
}

function cookieNamed(res: Response, name: string): string {
  const hit = headerCookies(res).find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(";")[0] : "";
}

async function signIn(env: Env, email: string): Promise<string> {
  const sent = await app.request(
    "https://127.0.0.1/api/auth/magic-link",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) },
    env,
  );
  const body = await json<{ devLogin?: string }>(sent);
  const login = await app.request(`https://127.0.0.1${body.devLogin}`, { method: "POST", redirect: "manual" }, env);
  return cookieNamed(login, SESSION_COOKIE);
}

async function createStudio(env: Env, cookie: string) {
  const res = await app.request(
    "https://casthop.test/api/studios",
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ title: "Show" }) },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  return json<{ id: string }>(res);
}

async function postInvite(env: Env, cookie: string, id: string, ttlHours?: number) {
  return app.request(
    `https://casthop.test/api/studios/${id}/guest-invites`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(ttlHours == null ? {} : { ttlHours }),
    },
    env,
  );
}

async function createInvite(env: Env, cookie: string, id: string, ttlHours?: number) {
  const res = await postInvite(env, cookie, id, ttlHours);
  assert.equal(res.status, 200, await res.clone().text());
  return json<{ id: string; url: string; expiresAt: number }>(res);
}

function inviteToken(url: string): string {
  const token = new URL(url).searchParams.get("i");
  assert.ok(token);
  return token;
}

async function mintGuest(
  env: Env,
  id: string,
  body: { name?: string; invite?: string; identity?: string; guestSecret?: string },
) {
  return app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: body.name ?? "Ada", role: "guest", ...body }),
    },
    env,
  );
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("ListParticipants")) return new Response(JSON.stringify({ participants: [] }), { status: 200 });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

afterEach(() => {
  Date.now = realNow;
});

test("parseInviteTtlHours accepts 1, 24 and 168 hours", () => {
  assert.equal(parseInviteTtlHours(undefined), 24);
  assert.equal(parseInviteTtlHours(1), 1);
  assert.equal(parseInviteTtlHours(24), 24);
  assert.equal(parseInviteTtlHours(168), 168);
  assert.equal(parseInviteTtlHours(3), null);
  assert.equal(parseInviteToken("short"), null);
  assert.equal(parseInviteToken("ok-token-with-enough-chars"), "ok-token-with-enough-chars");
  assert.equal(guestJoinUrl("https://studio.example.com/", "abc", "tok"), "https://studio.example.com/join/abc?i=tok");
});

test("guestInviteIsLive ignores revoked, used, and expired rows", () => {
  const now = 1_000_000;
  const base = {
    id: "a",
    tokenHash: "aa".repeat(32),
    createdAt: now - 10,
    expiresAt: now + 10,
    usedBy: null as string | null,
    revokedAt: null as number | null,
  };
  assert.equal(guestInviteIsLive(base, now), true);
  assert.equal(guestInviteIsLive({ ...base, revokedAt: now }, now), false);
  assert.equal(guestInviteIsLive({ ...base, usedBy: "g-1" }, now), false);
  assert.equal(guestInviteIsLive({ ...base, expiresAt: now }, now), false);
  assert.equal(liveGuestInvites([base, { ...base, id: "b", usedBy: "g-1" }], now).map((row) => row.id).join(), "a");
});

test("findInviteByHash compares hashes in constant time and ignores the raw token", async () => {
  const token = "ok-token-with-enough-chars";
  const tokenHash = await hashInviteToken(token);
  const invites: GuestInvite[] = [
    { id: "a", tokenHash: await hashInviteToken("other-token-xxxxxxxxxx"), createdAt: 1, expiresAt: 2, usedBy: null, revokedAt: null },
    { id: "b", tokenHash, createdAt: 1, expiresAt: 2, usedBy: null, revokedAt: null },
  ];
  assert.equal(findInviteByHash(invites, tokenHash)?.id, "b");
  assert.equal(findInviteByHash(invites, token), null);
});

test("a one-time invite can be used once, then the same guest can reconnect", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "host-once@example.com");
  const { id } = await createStudio(env, cookie);
  const created = await createInvite(env, cookie, id);
  const token = inviteToken(created.url);
  assert.match(created.url, /^https:\/\/casthop\.test\/join\//);

  const first = await json<{ identity: string; guestSecret: string }>(await mintGuest(env, id, { invite: token }));
  assert.match(first.identity, /^g-/);

  const other = await mintGuest(env, id, { name: "Mallory", invite: token });
  assert.equal(other.status, 403);
  assert.equal((await json<{ error: string }>(other)).error, "bad invite");

  const again = await json<{ identity: string }>(
    await mintGuest(env, id, { invite: token, identity: first.identity, guestSecret: first.guestSecret }),
  );
  assert.equal(again.identity, first.identity);

  const session = await json<{ identity: string }>(
    await mintGuest(env, id, { identity: first.identity, guestSecret: first.guestSecret }),
  );
  assert.equal(session.identity, first.identity);

  const listed = await json<{ invites: { used: boolean; tokenHash?: string }[]; guestUrl: string }>(
    await app.request(`https://casthop.test/api/studios/${id}/guest-invites`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(listed.guestUrl, `https://casthop.test/join/${id}`);
  assert.equal(listed.invites.length, 0);
  const blob = JSON.stringify(listed);
  assert.equal(blob.includes(token), false);
  assert.equal(blob.includes("tokenHash"), false);
});

test("an unused invite expires", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "host-exp@example.com");
  const { id } = await createStudio(env, cookie);
  const created = await createInvite(env, cookie, id, 1);
  const token = inviteToken(created.url);
  Date.now = () => created.expiresAt + 1;
  const res = await mintGuest(env, id, { invite: token });
  assert.equal(res.status, 403);
  assert.equal((await json<{ error: string }>(res)).error, "invite expired");
});

test("a revoked invite cannot be used", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "host-rev@example.com");
  const { id } = await createStudio(env, cookie);
  const created = await createInvite(env, cookie, id);
  const token = inviteToken(created.url);
  const revoked = await app.request(
    `https://casthop.test/api/studios/${id}/guest-invites/${created.id}`,
    { method: "DELETE", headers: { Cookie: cookie } },
    env,
  );
  assert.equal(revoked.status, 200, await revoked.clone().text());
  const res = await mintGuest(env, id, { invite: token });
  assert.equal(res.status, 403);
  assert.equal((await json<{ error: string }>(res)).error, "bad invite");
});

test("turning off the reusable link keeps joined guests and blocks new ones", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "host-open@example.com");
  const { id } = await createStudio(env, cookie);
  const openGuest = await json<{ identity: string; guestSecret: string }>(await mintGuest(env, id, {}));
  const closed = await app.request(
    `https://casthop.test/api/studios/${id}/guest-invites`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ openLink: false }),
    },
    env,
  );
  assert.equal(closed.status, 200, await closed.clone().text());
  const blocked = await mintGuest(env, id, { name: "New" });
  assert.equal(blocked.status, 403);
  assert.equal((await json<{ error: string }>(blocked)).error, "invite required");
  const reconnect = await json<{ identity: string }>(
    await mintGuest(env, id, { identity: openGuest.identity, guestSecret: openGuest.guestSecret }),
  );
  assert.equal(reconnect.identity, openGuest.identity);
  const created = await createInvite(env, cookie, id);
  const invited = await mintGuest(env, id, { invite: inviteToken(created.url) });
  assert.equal(invited.status, 200, await invited.clone().text());
});

test("used and expired invites do not fill the cap", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "host-cap@example.com");
  const { id } = await createStudio(env, cookie);
  const first = await createInvite(env, cookie, id, 1);
  for (let i = 1; i < MAX_GUEST_INVITES; i++) await createInvite(env, cookie, id, 1);
  const full = await postInvite(env, cookie, id, 1);
  assert.equal(full.status, 429);
  assert.equal((await json<{ error: string }>(full)).error, "too many invites");

  const minted = await mintGuest(env, id, { invite: inviteToken(first.url) });
  assert.equal(minted.status, 200, await minted.clone().text());
  const afterUse = await createInvite(env, cookie, id, 1);

  const fullAgain = await postInvite(env, cookie, id, 1);
  assert.equal(fullAgain.status, 429);

  Date.now = () => afterUse.expiresAt + 1;
  const afterExpire = await createInvite(env, cookie, id, 1);
  const listed = await json<{ invites: { id: string }[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/guest-invites`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(listed.invites.length, 1);
  assert.equal(listed.invites[0]?.id, afterExpire.id);
});

test("invite URLs use PUBLIC_ORIGIN, not the Host header", async () => {
  const env = makeEnv({ PUBLIC_ORIGIN: "https://casthop.test" });
  const cookie = await signIn(env, "host-origin@example.com");
  const { id } = await createStudio(env, cookie);
  const created = await app.request(
    `https://evil.example/api/studios/${id}/guest-invites`,
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" },
    env,
  );
  assert.equal(created.status, 200, await created.clone().text());
  const body = await json<{ url: string }>(created);
  assert.match(body.url, /^https:\/\/casthop\.test\/join\//);
  assert.equal(body.url.includes("evil.example"), false);
});
