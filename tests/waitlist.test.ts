import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app, StudioDurableObject } from "../worker/index.ts";
import { waitlistByEmail } from "../worker/db.ts";
import { DEV_API_KEY, DEV_API_SECRET } from "../worker/security.ts";
import {
  WAITLIST_CONFIRM_TTL_MS,
  WAITLIST_IP_MAX,
  signWaitlistConfirmToken,
} from "../worker/waitlist.ts";
import type { Env } from "../worker/types.ts";
import { FakeD1 } from "./fake-d1.ts";
import { FakeR2 } from "./fake-r2.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";
const MAIL = "https://waitlist-mail.test/send";
const ORIGIN = "https://casthop.test";
const prevFetch = globalThis.fetch;
const mails: { to: string; subject: string; text: string }[] = [];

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
    MAIL_WEBHOOK_URL: MAIL,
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

async function signup(
  env: Env,
  body: Record<string, unknown>,
  headers: HeadersInit = {},
): Promise<Response> {
  return app.request(
    `${ORIGIN}/api/waitlist`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    env,
  );
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(MAIL)) {
      const raw = typeof init?.body === "string" ? init.body : "";
      mails.push(JSON.parse(raw) as (typeof mails)[number]);
      return new Response("ok", { status: 200 });
    }
    return prevFetch(input, init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = prevFetch;
});

test("waitlist accepts a valid signup as pending and sends one confirm mail", async () => {
  mails.length = 0;
  const env = makeEnv();
  const res = await signup(env, { email: "Ada@Example.com", use_case: "podcast", source: "en" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await json(res), { ok: true, emailed: true });
  const row = await waitlistByEmail(env.DB, "ada@example.com");
  assert.ok(row);
  assert.equal(row.useCase, "podcast");
  assert.equal(row.source, "en");
  assert.equal(row.confirmedAt, null);
  assert.equal(mails.length, 1);
  assert.equal(mails[0]?.to, "ada@example.com");
  assert.match(mails[0]?.text ?? "", /\/api\/waitlist\/confirm\?token=/);
  assert.match(mails[0]?.text ?? "", /founding pricing/);
});

test("waitlist rejects an invalid email", async () => {
  const env = makeEnv();
  const res = await signup(env, { email: "not-an-email" });
  assert.equal(res.status, 400);
  assert.equal((await json<{ error: string }>(res)).error, "valid email required");
  assert.equal(await waitlistByEmail(env.DB, "not-an-email"), null);
});

test("waitlist pending signup resends confirm mail and keeps the first row", async () => {
  mails.length = 0;
  const env = makeEnv();
  const first = await signup(env, { email: "dup@example.com", use_case: "webinars" });
  const second = await signup(env, { email: "dup@example.com", use_case: "shows" });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(await json(second.clone()), { ok: true, emailed: true });
  assert.equal(mails.length, 2);
  const row = await waitlistByEmail(env.DB, "dup@example.com");
  assert.equal(row?.useCase, "webinars");
  assert.equal(row?.confirmedAt, null);
});

test("waitlist confirmed signup does not send another mail", async () => {
  mails.length = 0;
  const env = makeEnv();
  await signup(env, { email: "done@example.com" });
  const tokenMatch = mails[0]?.text.match(/token=([^\s]+)/);
  assert.ok(tokenMatch?.[1]);
  const token = decodeURIComponent(tokenMatch[1]);
  const confirm = await app.request(`${ORIGIN}/api/waitlist/confirm?token=${encodeURIComponent(token)}`, {}, env);
  assert.equal(confirm.status, 200);
  mails.length = 0;
  const again = await signup(env, { email: "done@example.com" });
  assert.equal(again.status, 200);
  assert.deepEqual(await json(again), { ok: true, emailed: false });
  assert.equal(mails.length, 0);
});

test("waitlist rate-limits by IP", async () => {
  const env = makeEnv();
  const ip = { "cf-connecting-ip": "203.0.113.9" };
  for (let i = 0; i < WAITLIST_IP_MAX; i++) {
    const res = await signup(env, { email: `rate${i}@example.com` }, ip);
    assert.equal(res.status, 200, await res.clone().text());
  }
  const blocked = await signup(env, { email: "rate-over@example.com" }, ip);
  assert.equal(blocked.status, 429);
  const other = await signup(env, { email: "rate-other@example.com" }, { "cf-connecting-ip": "203.0.113.10" });
  assert.equal(other.status, 200);
});

test("waitlist confirm link marks the row confirmed", async () => {
  mails.length = 0;
  const env = makeEnv();
  const posted = await signup(env, { email: "join@example.com" });
  assert.equal(posted.status, 200);
  const tokenMatch = mails[0]?.text.match(/token=([^\s]+)/);
  assert.ok(tokenMatch?.[1]);
  const token = decodeURIComponent(tokenMatch[1]);
  const confirm = await app.request(`${ORIGIN}/api/waitlist/confirm?token=${encodeURIComponent(token)}`, {}, env);
  assert.equal(confirm.status, 200, await confirm.clone().text());
  assert.match(await confirm.text(), /You're on the list/);
  const row = await waitlistByEmail(env.DB, "join@example.com");
  assert.ok(row?.confirmedAt);
  const again = await app.request(`${ORIGIN}/api/waitlist/confirm?token=${encodeURIComponent(token)}`, {}, env);
  assert.equal(again.status, 200);
});

test("waitlist confirm rejects a bad or expired token", async () => {
  const env = makeEnv();
  await signup(env, { email: "late@example.com" });
  const missing = await app.request(`${ORIGIN}/api/waitlist/confirm`, {}, env);
  assert.equal(missing.status, 400);
  const junk = await app.request(`${ORIGIN}/api/waitlist/confirm?token=nope`, {}, env);
  assert.equal(junk.status, 400);
  const expired = await signWaitlistConfirmToken(env, "late@example.com", Date.now() - 1000);
  assert.ok(expired);
  const stale = await app.request(`${ORIGIN}/api/waitlist/confirm?token=${encodeURIComponent(expired)}`, {}, env);
  assert.equal(stale.status, 400);
  assert.equal((await waitlistByEmail(env.DB, "late@example.com"))?.confirmedAt, null);
  const future = await signWaitlistConfirmToken(env, "late@example.com", Date.now() + WAITLIST_CONFIRM_TTL_MS);
  assert.ok(future);
  const ok = await app.request(`${ORIGIN}/api/waitlist/confirm?token=${encodeURIComponent(future)}`, {}, env);
  assert.equal(ok.status, 200);
});

test("waitlist honeypot is accepted and discarded", async () => {
  mails.length = 0;
  const env = makeEnv();
  const res = await signup(env, { email: "bot@example.com", company: "Acme" });
  assert.equal(res.status, 200);
  assert.deepEqual(await json(res), { ok: true, emailed: false });
  assert.equal(await waitlistByEmail(env.DB, "bot@example.com"), null);
  assert.equal(mails.length, 0);
});

test("waitlist skip-mail flag keeps the signup pending and sends nothing", async () => {
  mails.length = 0;
  const env = makeEnv({ WAITLIST_SKIP_CONFIRM_MAIL: "1" });
  const res = await signup(env, { email: "skip@example.com" });
  assert.equal(res.status, 200);
  assert.deepEqual(await json(res), { ok: true, emailed: false });
  assert.equal((await waitlistByEmail(env.DB, "skip@example.com"))?.confirmedAt, null);
  assert.equal(mails.length, 0);
});

test("waitlist EMAIL binding sends confirm mail without a webhook", async () => {
  mails.length = 0;
  const sent: { from: string; to: string; subject: string; text: string }[] = [];
  const EMAIL: SendEmail = {
    async send(message) {
      if (!("subject" in message)) throw new TypeError("expected builder");
      const from = typeof message.from === "string" ? message.from : message.from.email;
      const to = typeof message.to === "string" ? message.to : "";
      sent.push({ from, to, subject: message.subject, text: message.text ?? "" });
      return { messageId: "waitlist" };
    },
  };
  const env = makeEnv({ CASTHOP_DEV: "", MAIL_WEBHOOK_URL: "", EMAIL });
  const res = await signup(env, { email: "bind@example.com" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await json(res), { ok: true, emailed: true });
  assert.equal(mails.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.from, "waitlist@casthop.com");
  assert.equal(sent[0]?.to, "bind@example.com");
  assert.match(sent[0]?.text ?? "", /\/api\/waitlist\/confirm\?token=/);
  assert.equal((await waitlistByEmail(env.DB, "bind@example.com"))?.confirmedAt, null);
});

test("waitlist EMAIL send failure stays pending and reports emailed false", async () => {
  const EMAIL: SendEmail = {
    async send() {
      throw new Error("E_DELIVERY_FAILED");
    },
  };
  const env = makeEnv({ CASTHOP_DEV: "", MAIL_WEBHOOK_URL: "", EMAIL });
  const res = await signup(env, { email: "bind-fail@example.com" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await json(res), { ok: true, emailed: false });
  assert.equal((await waitlistByEmail(env.DB, "bind-fail@example.com"))?.confirmedAt, null);
});

test("waitlist with no mail sender stays pending and does not throw", async () => {
  mails.length = 0;
  const env = makeEnv({ CASTHOP_DEV: "", MAIL_WEBHOOK_URL: "" });
  const res = await signup(env, { email: "nomail@example.com" });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await json(res), { ok: true, emailed: false });
  assert.equal((await waitlistByEmail(env.DB, "nomail@example.com"))?.confirmedAt, null);
  assert.equal(mails.length, 0);
});

test("waitlist webhook failure stays pending and reports emailed false", async () => {
  mails.length = 0;
  const env = makeEnv();
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).startsWith(MAIL)) return new Response("nope", { status: 500 });
    return prev(input, init);
  }) as typeof fetch;
  try {
    const res = await signup(env, { email: "failmail@example.com" });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(await json(res), { ok: true, emailed: false });
    assert.equal((await waitlistByEmail(env.DB, "failmail@example.com"))?.confirmedAt, null);
    assert.equal(mails.length, 0);
  } finally {
    globalThis.fetch = prev;
  }
});

test("waitlist pending signup resend respects the IP rate limit", async () => {
  const env = makeEnv();
  const ip = { "cf-connecting-ip": "203.0.113.44" };
  const first = await signup(env, { email: "again@example.com" }, ip);
  assert.equal(first.status, 200);
  for (let i = 0; i < WAITLIST_IP_MAX - 1; i++) {
    const res = await signup(env, { email: "again@example.com" }, ip);
    assert.equal(res.status, 200, await res.clone().text());
  }
  const blocked = await signup(env, { email: "again@example.com" }, ip);
  assert.equal(blocked.status, 429);
});

const ADMIN = "waitlist-admin-token-for-tests";

async function resend(env: Env, body: Record<string, unknown> = {}, headers: HeadersInit = {}): Promise<Response> {
  return app.request(
    `${ORIGIN}/api/waitlist/resend`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    },
    env,
  );
}

test("waitlist admin resend is off unless WAITLIST_ADMIN_TOKEN is set", async () => {
  const env = makeEnv();
  const res = await resend(env);
  assert.equal(res.status, 404);
});

test("waitlist admin resend rejects a bad token", async () => {
  const env = makeEnv({ WAITLIST_ADMIN_TOKEN: ADMIN });
  const res = await resend(env, {}, { Authorization: "Bearer nope" });
  assert.equal(res.status, 401);
});

test("waitlist admin resend sends to pending rows once mail is on", async () => {
  mails.length = 0;
  const env = makeEnv({ WAITLIST_SKIP_CONFIRM_MAIL: "1", WAITLIST_ADMIN_TOKEN: ADMIN });
  const saved = await signup(env, { email: "later@example.com" });
  assert.deepEqual(await json(saved), { ok: true, emailed: false });
  const closed = await resend(env, {}, { Authorization: `Bearer ${ADMIN}` });
  assert.equal(closed.status, 503);
  env.WAITLIST_SKIP_CONFIRM_MAIL = "";
  const flushed = await resend(env, {}, { Authorization: `Bearer ${ADMIN}` });
  assert.equal(flushed.status, 200, await flushed.clone().text());
  assert.deepEqual(await json(flushed), { ok: true, sent: 1, failed: 0, pending: 1 });
  assert.equal(mails.length, 1);
  assert.equal(mails[0]?.to, "later@example.com");
});

test("waitlist admin resend can target one pending email", async () => {
  mails.length = 0;
  const env = makeEnv({ WAITLIST_SKIP_CONFIRM_MAIL: "1", WAITLIST_ADMIN_TOKEN: ADMIN });
  await signup(env, { email: "one@example.com" });
  await signup(env, { email: "two@example.com" });
  env.WAITLIST_SKIP_CONFIRM_MAIL = "";
  const flushed = await resend(env, { email: "one@example.com" }, { Authorization: `Bearer ${ADMIN}` });
  assert.equal(flushed.status, 200, await flushed.clone().text());
  assert.deepEqual(await json(flushed), { ok: true, sent: 1, failed: 0, pending: 1 });
  assert.equal(mails.length, 1);
  assert.equal(mails[0]?.to, "one@example.com");
});
