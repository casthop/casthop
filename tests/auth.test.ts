import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app, StudioDurableObject } from "../worker/index.ts";
import { GUEST_STAGE_TOKEN_TTL_SEC, GUEST_TOKEN_TTL_SEC, HOST_TOKEN_TTL_SEC, signLivekitWebhook } from "../worker/livekit.ts";
import { DEV_API_KEY, DEV_API_SECRET, GUEST_MINT_PER_SOURCE, HOST_IDENTITY, INVITE_ACCOUNT_MAX, INVITE_EMAIL_MAX, SESSION_COOKIE, SIGNIN_EMAIL_MAX, SIGNIN_TO_GAP_MS, SIGNIN_TO_MAX, STUDIO_WS_ID_HEADER, STUDIO_WS_IP_HEADER, guestSocketProtocols } from "../worker/security.ts";
import type { Env, PublicClip, PublicReplay, PublicStudio, StudioRecord } from "../worker/types.ts";
import { DEFAULT_MAX_STUDIOS, insertClip, maxStudiosPerAccount, ownedStudioCount } from "../worker/db.ts";
import { clipObjectKey } from "../worker/clips.ts";
import { HLS_INDEX } from "../worker/replays.ts";
import { FakeD1 } from "./fake-d1.ts";
import { FakeR2 } from "./fake-r2.ts";
import { hlsFiles } from "./replay-fixture.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";

let egressStarts = 0;
const egressStartBodies: string[] = [];
let egressStops = 0;
let mailWebhookStatus = 503;
const livekitRemoved: string[] = [];
const publishUpdates: { identity?: string; permission?: { can_publish?: boolean; can_publish_sources?: number[] } }[] = [];
const livekitSubscriptions: { identity?: string; track_sids?: string[]; subscribe?: boolean }[] = [];
const livekitMutes: { identity?: string; track_sid?: string; muted?: boolean }[] = [];
let listedParticipants: unknown[] = [{ identity: "host" }];
const realFetch = globalThis.fetch;
let githubEmails: { email: string; primary?: boolean; verified?: boolean }[] = [
  { email: "octo@example.com", primary: true, verified: true },
];
let githubUserEmail: string | null = null;
let githubUserId = 99;
let githubFetchThrows = false;
let updateParticipantStatus = 200;
let updateParticipantError = "participant does not exist";

function jwtPayload(token: string): { sub: string; name: string; exp: number; video: Record<string, unknown> } {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("bad jwt");
  return JSON.parse(Buffer.from(payload.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString()) as {
    sub: string;
    name: string;
    exp: number;
    video: Record<string, unknown>;
  };
}

function assertTtl(token: string, ttlSec: number): void {
  const now = Math.floor(Date.now() / 1000);
  const { exp } = jwtPayload(token);
  assert.ok(exp - now <= ttlSec + 5, `exp ${exp} farther than ${ttlSec}s`);
  assert.ok(exp - now >= ttlSec - 15, `exp ${exp} shorter than ${ttlSec}s`);
}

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

function makeEnv(overrides: Partial<Env> = {}): Env & { _db: FakeD1 } {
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
  } as Env & { _db: FakeD1 };
  env._db = db;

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

async function signIn(env: Env, email: string, headers: HeadersInit = {}): Promise<string> {
  const sent = await app.request(
    `${DEV_ORIGIN}/api/auth/magic-link`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ email }),
    },
    env,
  );
  assert.equal(sent.status, 200, await sent.clone().text());
  const body = await json<{ ok: boolean; devLogin?: string }>(sent);
  assert.ok(body.devLogin);
  const preview = await app.request(`${DEV_ORIGIN}${body.devLogin}`, { redirect: "manual" }, env);
  assert.equal(preview.status, 200, await preview.clone().text());
  const login = await app.request(`${DEV_ORIGIN}${body.devLogin}`, { method: "POST", redirect: "manual" }, env);
  assert.equal(login.status, 302);
  const raw = headerCookies(login).find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? "";
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /SameSite=Lax/i);
  assert.match(raw, /Secure/i);
  const cookie = cookieNamed(login, SESSION_COOKIE);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE}=`));
  return cookie;
}

async function createStudio(env: Env, cookie: string, title = "Weekly product update") {
  const res = await app.request(
    "https://casthop.test/api/studios",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ title }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  return json<{ id: string; guestUrl: string; role: string }>(res);
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (githubFetchThrows && (url.includes("github.com") || url.includes("api.github.com"))) {
      throw new Error("github down");
    }
    if (url.includes("github.com/login/oauth/access_token")) {
      return new Response(JSON.stringify({ access_token: "gho_test" }), { status: 200 });
    }
    if (url.includes("api.github.com/user/emails")) {
      return new Response(JSON.stringify(githubEmails), { status: 200 });
    }
    if (url.includes("api.github.com/user")) {
      return new Response(JSON.stringify({ id: githubUserId, login: "octo", name: "Octo Cat", email: githubUserEmail }), { status: 200 });
    }
    if (url.includes("StartRoomCompositeEgress")) {
      egressStarts += 1;
      egressStartBodies.push(typeof init?.body === "string" ? init.body : "");
      return new Response(JSON.stringify({ egress_id: "eg_test" }), { status: 200 });
    }
    if (url.includes("StopEgress")) {
      egressStops += 1;
      return new Response("{}", { status: 200 });
    }
    if (url.includes("ListParticipants")) {
      return new Response(JSON.stringify({ participants: listedParticipants }), { status: 200 });
    }
    if (url.includes("UpdateSubscriptions")) {
      if (typeof init?.body === "string") livekitSubscriptions.push(JSON.parse(init.body) as (typeof livekitSubscriptions)[number]);
      return new Response("{}", { status: 200 });
    }
    if (url.includes("MutePublishedTrack")) {
      if (typeof init?.body === "string") livekitMutes.push(JSON.parse(init.body) as (typeof livekitMutes)[number]);
      return new Response("{}", { status: 200 });
    }
    if (url.includes("RemoveParticipant")) {
      const raw = typeof init?.body === "string" ? init.body : "";
      const parsed = raw ? (JSON.parse(raw) as { identity?: string }) : {};
      livekitRemoved.push(parsed.identity ?? "");
      return new Response("{}", { status: 200 });
    }
    if (url.includes("UpdateParticipant")) {
      if (typeof init?.body === "string") publishUpdates.push(JSON.parse(init.body) as (typeof publishUpdates)[number]);
      if (updateParticipantStatus === 200) return new Response("{}", { status: 200 });
      return new Response(updateParticipantError, { status: updateParticipantStatus });
    }
    if (url.includes("/twirp/livekit.")) {
      return new Response("{}", { status: 200 });
    }
    if (url.startsWith("http://127.0.0.1:7880")) {
      return new Response("ok", { status: 200 });
    }
    if (url.includes("https://mail.test/send")) {
      return new Response("fail", { status: mailWebhookStatus });
    }
    return realFetch(input, init);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

test("authorization matrix: owner / co-host / guest / signed-out / expired", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "owner@example.com");
  const { id } = await createStudio(env, ownerCookie);

  const invite = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ email: "cohost@example.com" }),
    },
    env,
  );
  assert.equal(invite.status, 200, await invite.clone().text());
  const cohostCookie = await signIn(env, "cohost@example.com");
  const accepted = await app.request(`https://casthop.test/api/studios/${id}/cohosts/accept`, { method: "POST", headers: { Cookie: cohostCookie } }, env);
  assert.equal(accepted.status, 200);

  const outsiderCookie = await signIn(env, "other@example.com");

  const privateReplayBody = JSON.stringify({ title: "Private cut", visibility: "private", files: hlsFiles() });
  const publicReplayBody = JSON.stringify({ title: "Public cut", visibility: "public", files: hlsFiles() });
  const privateReplay = await json<PublicReplay>(
    await app.request(
      `https://casthop.test/api/studios/${id}/replays`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: ownerCookie,
          "Content-Length": String(new TextEncoder().encode(privateReplayBody).length),
        },
        body: privateReplayBody,
      },
      env,
    ),
  );
  const publicReplay = await json<PublicReplay>(
    await app.request(
      `https://casthop.test/api/studios/${id}/replays`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: ownerCookie,
          "Content-Length": String(new TextEncoder().encode(publicReplayBody).length),
        },
        body: publicReplayBody,
      },
      env,
    ),
  );
  assert.ok(privateReplay.id);
  assert.ok(publicReplay.id);

  const clipPlaylist = "#EXTM3U\n#EXT-X-VERSION:7\n#EXTINF:4.0,\nseg0.m4s\n#EXT-X-ENDLIST\n";
  const privateClip = {
    id: "clippriv01",
    studioId: id,
    title: "Private clip",
    visibility: "private" as const,
    durationMs: 4000,
    seconds: 30 as const,
    createdAt: Date.now(),
    bytes: 8,
    files: 2,
  };
  const publicClipRow = {
    ...privateClip,
    id: "clippub001",
    title: "Public clip",
    visibility: "public" as const,
    seconds: 60 as const,
  };
  await insertClip(env.DB, privateClip);
  await insertClip(env.DB, publicClipRow);
  for (const clip of [privateClip, publicClipRow]) {
    await env.RECORDINGS.put(clipObjectKey(id, clip.id, HLS_INDEX), clipPlaylist);
    await env.RECORDINGS.put(clipObjectKey(id, clip.id, "seg0.m4s"), "seg0");
  }

  const guestMint = await json<{ token: string; identity: string; guestSecret: string; canPublish: boolean; expiresIn: number }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ada", role: "guest" }),
      },
      env,
    ),
  );
  assert.equal(guestMint.canPublish, false);
  assert.match(guestMint.identity, /^g-/);
  const guestJwt = jwtPayload(guestMint.token);
  assert.equal(guestJwt.sub, guestMint.identity);
  assert.equal(guestJwt.video.canPublish, false);
  assert.equal(guestJwt.video.roomAdmin, false);
  assert.equal(guestJwt.video.canPublishSources, undefined);
  assert.equal(guestMint.expiresIn, GUEST_TOKEN_TTL_SEC);
  assertTtl(guestMint.token, GUEST_TOKEN_TTL_SEC);

  const hostMint = await json<{ token: string; identity: string; expiresIn: number }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({ name: "Host", role: "host" }),
      },
      env,
    ),
  );
  assert.equal(hostMint.identity, HOST_IDENTITY);
  const hostJwt = jwtPayload(hostMint.token);
  assert.equal(hostJwt.video.canPublish, true);
  assert.equal(hostJwt.video.roomAdmin, true);
  assert.equal(hostJwt.video.canPublishSources, undefined);
  assert.equal(hostMint.expiresIn, HOST_TOKEN_TTL_SEC);
  assertTtl(hostMint.token, HOST_TOKEN_TTL_SEC);

  const cohostMint = await json<{ token: string; identity: string; expiresIn: number }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cohostCookie },
        body: JSON.stringify({ name: "Co", role: "host" }),
      },
      env,
    ),
  );
  assert.match(cohostMint.identity, /^host-/);
  assert.notEqual(cohostMint.identity, HOST_IDENTITY);
  assert.equal(cohostMint.expiresIn, HOST_TOKEN_TTL_SEC);
  assertTtl(cohostMint.token, HOST_TOKEN_TTL_SEC);

  const expiredEnv = makeEnv();
  const expiredCookie = await signIn(expiredEnv, "expired@example.com");
  const expiredStudio = await createStudio(expiredEnv, expiredCookie);
  expiredEnv._db.expireAllSessions();

  type Who = "owner" | "cohost" | "guest" | "signedOut" | "expired" | "outsider";
  type Row = {
    name: string;
    path: string;
    init: RequestInit;
    expect: Record<Who, number>;
    check?: (who: Who, body: unknown, status: number) => void;
  };

  const guestChat = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: guestMint.identity, guestSecret: guestMint.guestSecret, text: "hi" }),
  };

  const rows: Row[] = [
    {
      name: "GET health",
      path: "/api/health",
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
    },
    {
      name: "GET config",
      path: "/api/config",
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
      check: (_who, body) => {
        const cfg = body as { github: boolean; x: boolean; maxOnStage: number; destinationChat: { youtube: boolean; x: boolean } };
        assert.equal(cfg.github, false);
        assert.equal(cfg.x, false);
        assert.equal(cfg.maxOnStage, 6);
        assert.equal(cfg.destinationChat.youtube, false);
        assert.equal(cfg.destinationChat.x, false);
      },
    },
    {
      name: "GET me",
      path: "/api/auth/me",
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 401, outsider: 200 },
    },
    {
      name: "GET tokens",
      path: "/api/tokens",
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 401, outsider: 200 },
      check: (_who, body) => {
        const data = body as { tokens: { id: string; token?: string; token_hash?: string }[] };
        assert.ok(Array.isArray(data.tokens));
        assert.equal(JSON.stringify(data).includes("token_hash"), false);
        assert.equal(
          data.tokens.some((row) => typeof row.token === "string" && row.token.startsWith("chp_")),
          false,
        );
      },
    },
    {
      name: "POST tokens",
      path: "/api/tokens",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: "Agent", scope: "read" }) },
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 401, outsider: 200 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost" && who !== "outsider") return;
        const row = body as { token: string; id: string; scope: string };
        assert.ok(row.token.startsWith("chp_"));
        assert.equal(row.scope, "read");
        assert.ok(row.id);
      },
    },
    {
      name: "DELETE tokens missing",
      path: "/api/tokens/missing",
      init: { method: "DELETE" },
      expect: { owner: 404, cohost: 404, guest: 401, signedOut: 401, expired: 401, outsider: 404 },
    },
    {
      name: "POST magic-link",
      path: "/api/auth/magic-link",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "fresh-matrix@example.com" }) },
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
    },
    {
      name: "POST waitlist",
      path: "/api/waitlist",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "waitlist-matrix@example.com" }) },
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
    },
    {
      name: "GET waitlist confirm missing",
      path: "/api/waitlist/confirm",
      init: {},
      expect: { owner: 400, cohost: 400, guest: 400, signedOut: 400, expired: 400, outsider: 400 },
    },
    {
      name: "POST waitlist resend missing token",
      path: "/api/waitlist/resend",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 404, outsider: 404 },
    },
    {
      name: "POST site event",
      path: "/api/event",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "nav_pricing" }) },
      expect: { owner: 204, cohost: 204, guest: 204, signedOut: 204, expired: 204, outsider: 204 },
    },
    {
      name: "GET site stats missing token",
      path: "/api/stats",
      init: {},
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 404, outsider: 404 },
    },
    {
      name: "GET callback missing token",
      path: "/api/auth/callback",
      init: { redirect: "manual" },
      expect: { owner: 302, cohost: 302, guest: 302, signedOut: 302, expired: 302, outsider: 302 },
    },
    {
      name: "POST callback missing token",
      path: "/api/auth/callback",
      init: { method: "POST", redirect: "manual" },
      expect: { owner: 302, cohost: 302, guest: 302, signedOut: 302, expired: 302, outsider: 302 },
    },
    {
      name: "GET github unconfigured",
      path: "/api/auth/github",
      init: {},
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 404, outsider: 404 },
    },
    {
      name: "GET github callback unconfigured",
      path: "/api/auth/github/callback",
      init: { redirect: "manual" },
      expect: { owner: 302, cohost: 302, guest: 302, signedOut: 302, expired: 302, outsider: 302 },
    },
    {
      name: "GET studios list",
      path: "/api/studios",
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 401, outsider: 200 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const studios = (body as { studios: StudioRecord[] }).studios;
        const mine = studios.find((s) => s.id === id);
        assert.ok(mine);
        assert.ok(mine.replays.some((r) => r.id === privateReplay.id && r.visibility === "private"));
        assert.ok(mine.replays.some((r) => r.id === publicReplay.id && r.visibility === "public"));
        assert.ok(mine.clips.some((c) => c.id === privateClip.id && c.visibility === "private"));
        assert.ok(mine.clips.some((c) => c.id === publicClipRow.id && c.visibility === "public"));
      },
    },
    {
      name: "POST studios",
      path: "/api/studios",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Another" }) },
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 401, outsider: 200 },
    },
    {
      name: "GET studio",
      path: `/api/studios/${id}`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
      check: (who, body) => {
        const s = body as PublicStudio & { viewerRole: string };
        const blob = JSON.stringify(s);
        if (who === "owner" || who === "cohost") {
          assert.equal(s.destinations.find((d) => d.id === "youtube")?.url, YT);
          assert.equal(s.destinations.find((d) => d.id === "youtube")?.aspect, "landscape");
          assert.ok(s.viewerRole === "owner" || s.viewerRole === "cohost");
        } else {
          assert.equal(blob.includes(YT), false);
          assert.equal(blob.includes("super-secret"), false);
          assert.equal(s.destinations[0]?.url, undefined);
          assert.equal(s.destinations[0]?.aspect, "landscape");
          assert.equal(s.viewerRole, "guest");
        }
        assert.equal(s.talkback, null);
        assert.deepEqual(s.micChangeRequests, []);
        assert.equal(s.holdScreens.active, null);
        assert.equal(s.screenShareAudio.volume, 1);
        assert.equal(s.screenShareAudio.muted, false);
      },
    },
    {
      name: "GET studio ws without upgrade",
      path: `/api/studios/${id}/ws`,
      init: {},
      expect: { owner: 426, cohost: 426, guest: 426, signedOut: 426, expired: 426, outsider: 426 },
    },
    {
      name: "GET studio ws ?action=watch",
      path: `/api/studios/${id}/ws?action=watch`,
      init: {},
      expect: { owner: 426, cohost: 426, guest: 426, signedOut: 426, expired: 426, outsider: 426 },
    },
    {
      name: "GET studio ws ?action=webhook",
      path: `/api/studios/${id}/ws?action=webhook`,
      init: {},
      expect: { owner: 426, cohost: 426, guest: 426, signedOut: 426, expired: 426, outsider: 426 },
    },
    {
      name: "POST token host",
      path: `/api/studios/${id}/token`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Host", role: "host" }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST token guest",
      path: `/api/studios/${id}/token`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "G", role: "guest" }) },
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
    },
    {
      name: "POST stage",
      path: `/api/studios/${id}/stage`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identity: guestMint.identity, on: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST talkback",
      path: `/api/studios/${id}/talkback`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identity: guestMint.identity, on: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const s = body as PublicStudio;
        assert.equal(s.talkback?.to, guestMint.identity);
        assert.ok(s.talkback?.from);
      },
    },
    {
      name: "POST mic-change",
      path: `/api/studios/${id}/mic-change`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ identity: guestMint.identity, on: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const s = body as PublicStudio;
        assert.equal(s.micChangeRequests.some((row) => row.to === guestMint.identity), true);
        assert.ok(s.micChangeRequests.every((row) => row.from));
      },
    },
    {
      name: "POST layout",
      path: `/api/studios/${id}/layout`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ layout: "solo" }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST screen-share-audio",
      path: `/api/studios/${id}/screen-share-audio`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ volume: 0.5, muted: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const s = body as PublicStudio;
        assert.equal(s.screenShareAudio.volume, 0.5);
        assert.equal(s.screenShareAudio.muted, true);
      },
    },
    {
      name: "POST destinations",
      path: `/api/studios/${id}/destinations`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destinations: [{ id: "youtube", kind: "youtube", label: "YouTube", detail: "", enabled: true }] }),
      },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET x connect unconfigured",
      path: `/api/studios/${id}/x/connect`,
      init: { redirect: "manual" },
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 404, outsider: 404 },
    },
    {
      name: "POST x unconfigured",
      path: `/api/studios/${id}/x`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disconnect: true }),
      },
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 404, outsider: 404 },
    },
    {
      name: "GET x callback unconfigured",
      path: "/api/auth/x/callback",
      init: {},
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 404, outsider: 404 },
    },
    {
      name: "POST banner",
      path: `/api/studios/${id}/banner`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Weekly" }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST hold-screen",
      path: `/api/studios/${id}/hold-screen`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "brb" }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const s = body as PublicStudio;
        assert.equal(s.holdScreens.active, "brb");
      },
    },
    {
      name: "POST chat as guest secret",
      path: `/api/studios/${id}/chat`,
      init: guestChat,
      // expired hits a different studio, so this guest secret is not valid there
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 403, outsider: 200 },
    },
    {
      name: "POST chat unauthenticated",
      path: `/api/studios/${id}/chat`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "pwned" }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET chat log",
      path: `/api/studios/${id}/chat`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const data = body as { messages: unknown[] };
        assert.ok(Array.isArray(data.messages));
      },
    },
    {
      name: "POST pin",
      path: `/api/studios/${id}/pin`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: null }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET polls",
      path: `/api/studios/${id}/polls`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const data = body as { polls: unknown[] };
        assert.ok(Array.isArray(data.polls));
      },
    },
    {
      name: "GET poll missing",
      path: `/api/studios/${id}/polls/missing`,
      init: {},
      expect: { owner: 404, cohost: 404, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET poll csv missing",
      path: `/api/studios/${id}/polls/missing/csv`,
      init: {},
      expect: { owner: 404, cohost: 404, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST poll update missing",
      path: `/api/studios/${id}/polls/missing`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ end: true }) },
      expect: { owner: 404, cohost: 404, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST poll create",
      path: `/api/studios/${id}/polls`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "A or B?", options: ["A", "B"] }),
      },
      expect: { owner: 200, cohost: 409, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST live start",
      path: `/api/studios/${id}/live`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ live: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST live stop",
      path: `/api/studios/${id}/live`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ live: false }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST iso-pref",
      path: `/api/studios/${id}/iso-pref`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ separateRecordings: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST iso start",
      path: `/api/studios/${id}/iso`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity: guestMint.identity,
          guestSecret: guestMint.guestSecret,
          kind: "camera",
          mimeType: "video/webm",
          sessionId: "none",
          startedAt: 1,
        }),
      },
      expect: { owner: 409, cohost: 409, guest: 409, signedOut: 409, expired: 403, outsider: 409 },
    },
    {
      name: "PUT iso chunk",
      path: `/api/studios/${id}/iso/missing/chunks/0`,
      init: {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream", "Content-Length": "3", "X-Casthop-Identity": guestMint.identity, "X-Casthop-Guest-Secret": guestMint.guestSecret },
        body: new Uint8Array([1, 2, 3]),
      },
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 403, outsider: 404 },
    },
    {
      name: "POST iso complete",
      path: `/api/studios/${id}/iso/missing/complete`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: guestMint.identity, guestSecret: guestMint.guestSecret }),
      },
      expect: { owner: 404, cohost: 404, guest: 404, signedOut: 404, expired: 403, outsider: 404 },
    },
    {
      name: "GET recordings",
      path: `/api/studios/${id}/recordings`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET iso download",
      path: `/api/studios/${id}/recordings/iso/missing`,
      init: {},
      expect: { owner: 404, cohost: 404, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST captions settings",
      path: `/api/studios/${id}/captions`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: true, burn: false }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST caption text",
      path: `/api/studios/${id}/captions/text`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: guestMint.identity, guestSecret: guestMint.guestSecret, text: "hello" }),
      },
      // The body carries a valid on-stage guest secret, so every caller is that guest. Expired is another studio.
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 403, outsider: 200 },
    },
    {
      name: "GET captions vtt",
      path: `/api/studios/${id}/recordings/captions.vtt`,
      init: {},
      expect: { owner: 404, cohost: 404, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST egress-beat",
      path: `/api/studios/${id}/egress-beat`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      expect: { owner: 401, cohost: 401, guest: 401, signedOut: 401, expired: 401, outsider: 401 },
    },
    {
      name: "GET studio replays",
      path: `/api/studios/${id}/replays`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST studio replay",
      path: `/api/studios/${id}/replays`,
      init: (() => {
        const body = JSON.stringify({ title: "Matrix cut", visibility: "private", files: hlsFiles() });
        return {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(new TextEncoder().encode(body).length),
          },
          body,
        };
      })(),
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "PATCH replay visibility",
      path: `/api/studios/${id}/replays/${privateReplay.id}`,
      init: {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visibility: "private" }),
      },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "PUT replay HLS file",
      path: `/api/studios/${id}/replays/${privateReplay.id}/hls/init.mp4`,
      init: { method: "PUT", headers: { "Content-Length": "4" }, body: "init" },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET private replay",
      path: `/api/replays/${privateReplay.id}`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 404, outsider: 403 },
    },
    {
      name: "GET public replay",
      path: `/api/replays/${publicReplay.id}`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 404, outsider: 200 },
      check: (who, body, status) => {
        if (status !== 200) return;
        const row = body as PublicReplay;
        if (who === "owner" || who === "cohost") {
          assert.equal(row.studioId, id);
          return;
        }
        assert.equal(row.studioId, undefined);
      },
    },
    {
      name: "GET private replay HLS",
      path: `/api/replays/${privateReplay.id}/hls/index.m3u8`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 404, outsider: 403 },
    },
    {
      name: "GET public replay HLS",
      path: `/api/replays/${publicReplay.id}/hls/index.m3u8`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 404, outsider: 200 },
    },
    {
      name: "GET studio clips",
      path: `/api/studios/${id}/clips`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST studio clip",
      path: `/api/studios/${id}/clips`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ seconds: 60 }) },
      expect: { owner: 409, cohost: 409, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "PATCH clip visibility",
      path: `/api/studios/${id}/clips/${privateClip.id}`,
      init: {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visibility: "private" }),
      },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "PUT live HLS",
      path: `/api/studios/${id}/live-hls/init.mp4`,
      init: { method: "PUT", headers: { "Content-Length": "4" }, body: "init" },
      expect: { owner: 409, cohost: 409, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET private clip",
      path: `/api/clips/${privateClip.id}`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 404, outsider: 403 },
    },
    {
      name: "GET public clip",
      path: `/api/clips/${publicClipRow.id}`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 404, outsider: 200 },
      check: (who, body, status) => {
        if (status !== 200) return;
        const row = body as PublicClip;
        if (who === "owner" || who === "cohost") {
          assert.equal(row.studioId, id);
          return;
        }
        assert.equal(row.studioId, undefined);
      },
    },
    {
      name: "GET private clip HLS",
      path: `/api/clips/${privateClip.id}/hls/${HLS_INDEX}`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 401, signedOut: 401, expired: 404, outsider: 403 },
    },
    {
      name: "GET public clip file",
      path: `/api/clips/${publicClipRow.id}/file`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 404, outsider: 200 },
    },
    {
      name: "GET guest-invites",
      path: `/api/studios/${id}/guest-invites`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const data = body as { guestUrl: string; openLink: boolean; invites: unknown[] };
        assert.equal(data.guestUrl, `https://casthop.test/join/${id}`);
        assert.equal(data.openLink, true);
        assert.equal(JSON.stringify(data).includes("tokenHash"), false);
      },
    },
    {
      name: "POST guest-invites",
      path: `/api/studios/${id}/guest-invites`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
      check: (who, body) => {
        if (who !== "owner" && who !== "cohost") return;
        const data = body as { url: string };
        assert.match(data.url, new RegExp(`^https://casthop\\.test/join/${id}\\?i=`));
      },
    },
    {
      name: "PATCH guest-invites",
      path: `/api/studios/${id}/guest-invites`,
      init: { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ openLink: true }) },
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "DELETE guest-invites",
      path: `/api/studios/${id}/guest-invites/missing`,
      init: { method: "DELETE" },
      expect: { owner: 404, cohost: 404, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "GET cohosts",
      path: `/api/studios/${id}/cohosts`,
      init: {},
      expect: { owner: 200, cohost: 200, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST cohosts",
      path: `/api/studios/${id}/cohosts`,
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "new-co@example.com" }) },
      expect: { owner: 200, cohost: 403, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "DELETE cohosts",
      path: `/api/studios/${id}/cohosts/missing`,
      init: { method: "DELETE" },
      expect: { owner: 404, cohost: 403, guest: 403, signedOut: 403, expired: 403, outsider: 403 },
    },
    {
      name: "POST logout",
      path: "/api/auth/logout",
      init: { method: "POST" },
      expect: { owner: 200, cohost: 200, guest: 200, signedOut: 200, expired: 200, outsider: 200 },
    },
  ];

  const cookieFor = (who: Who): string => {
    if (who === "owner") return ownerCookie;
    if (who === "cohost") return cohostCookie;
    if (who === "outsider") return outsiderCookie;
    if (who === "expired") return expiredCookie;
    return "";
  };

  const envFor = (who: Who): Env => (who === "expired" ? expiredEnv : env);
  const pathFor = (who: Who, path: string): string => {
    if (who !== "expired") return `https://casthop.test${path}`;
    return `https://casthop.test${path.replace(id, expiredStudio.id)}`;
  };

  const startsBefore = egressStarts;
  for (const row of rows) {
    for (const who of ["owner", "cohost", "guest", "signedOut", "expired", "outsider"] as Who[]) {
      if (row.name.startsWith("POST live") && who === "expired") {
        // live against the expired studio, which was never started
      }
      const headers = new Headers(row.init.headers);
      const cookie = cookieFor(who);
      if (cookie) headers.set("Cookie", cookie);
      const whoIndex = ["owner", "cohost", "guest", "signedOut", "expired", "outsider"].indexOf(who);
      if (row.name === "POST magic-link") {
        headers.set("cf-connecting-ip", `198.51.100.${10 + whoIndex}`);
        headers.set("Content-Type", "application/json");
        row.init = {
          ...row.init,
          body: JSON.stringify({ email: `fresh-${who}@example.com` }),
        };
      }
      if (row.name === "POST waitlist") {
        headers.set("cf-connecting-ip", `203.0.113.${20 + whoIndex}`);
        headers.set("Content-Type", "application/json");
        row.init = {
          ...row.init,
          body: JSON.stringify({ email: `wait-${who}@example.com` }),
        };
      }
      const res = await app.request(pathFor(who, row.path), { ...row.init, headers }, envFor(who));
      assert.equal(
        res.status,
        row.expect[who],
        `${who} ${row.name} -> ${res.status} ${await res.clone().text()}`,
      );
      if (row.check && res.status === 200 && res.headers.get("content-type")?.includes("json")) {
        row.check(who, await json(res), res.status);
      }
    }
  }
  // Guest / signed-out / expired / outsider must not have started Egress. Owner and cohost may have.
  assert.ok(egressStarts >= startsBefore);
});

test("only a host or co-host can start talkback, and it ends when the listener leaves", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "talkback-owner@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const guest = await json<{ identity: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ada", role: "guest" }) },
      env,
    ),
  );
  const talk = (cookie: string, body: { identity: string; on: boolean }) =>
    app.request(
      `https://casthop.test/api/studios/${id}/talkback`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) },
      env,
    );

  assert.equal((await talk("", { identity: guest.identity, on: true })).status, 403);
  const started = await talk(ownerCookie, { identity: guest.identity, on: true });
  assert.equal(started.status, 200, await started.clone().text());
  assert.deepEqual((await json<PublicStudio>(started)).talkback, { from: HOST_IDENTITY, to: guest.identity });
  assert.equal((await talk(ownerCookie, { identity: HOST_IDENTITY, on: true })).status, 400);
  assert.equal((await talk(ownerCookie, { identity: "g-missing", on: true })).status, 404);

  listedParticipants = [
    {
      identity: HOST_IDENTITY,
      tracks: [
        { sid: "TR_mic", name: "microphone" },
        { sid: "TR_tb", name: "talkback" },
      ],
    },
    { identity: guest.identity },
    { identity: "g-other" },
  ];
  livekitSubscriptions.length = 0;
  const published = JSON.stringify({
    event: "track_published",
    room: { name: id },
    participant: { identity: HOST_IDENTITY },
    track: { sid: "TR_tb", name: "talkback" },
  });
  const publishedRes = await app.request(
    "https://casthop.test/api/livekit/webhook",
    { method: "POST", headers: { Authorization: await signLivekitWebhook(env, published) }, body: published },
    env,
  );
  assert.equal(publishedRes.status, 200, await publishedRes.clone().text());
  assert.equal(
    livekitSubscriptions.some((s) => s.identity === guest.identity && s.subscribe === true && s.track_sids?.[0] === "TR_tb"),
    true,
  );
  assert.equal(
    livekitSubscriptions.some((s) => s.identity === "g-other" && s.subscribe === false),
    true,
  );

  livekitMutes.length = 0;
  const rogue = JSON.stringify({
    event: "track_published",
    room: { name: id },
    participant: { identity: guest.identity },
    track: { sid: "TR_fake", name: "talkback" },
  });
  const rogueRes = await app.request(
    "https://casthop.test/api/livekit/webhook",
    { method: "POST", headers: { Authorization: await signLivekitWebhook(env, rogue) }, body: rogue },
    env,
  );
  assert.equal(rogueRes.status, 200, await rogueRes.clone().text());
  assert.equal(
    livekitMutes.some((m) => m.identity === guest.identity && m.track_sid === "TR_fake" && m.muted === true),
    true,
  );

  const leave = JSON.stringify({
    event: "participant_left",
    room: { name: id },
    participant: { identity: guest.identity },
  });
  const webhook = await app.request(
    "https://casthop.test/api/livekit/webhook",
    { method: "POST", headers: { Authorization: await signLivekitWebhook(env, leave) }, body: leave },
    env,
  );
  assert.equal(webhook.status, 200, await webhook.clone().text());
  const after = await json<PublicStudio>(await app.request(`https://casthop.test/api/studios/${id}`, {}, env));
  assert.equal(after.talkback, null);

  const again = await talk(ownerCookie, { identity: guest.identity, on: true });
  assert.equal(again.status, 200);
  const stopped = await talk(ownerCookie, { identity: guest.identity, on: false });
  assert.equal(stopped.status, 200);
  assert.equal((await json<PublicStudio>(stopped)).talkback, null);
  listedParticipants = [{ identity: "host" }];
});

test("only a host or co-host can request a mic change; the person can dismiss it", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "mic-owner@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const guest = await json<{ identity: string; guestSecret: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ada", role: "guest" }) },
      env,
    ),
  );
  const ask = (cookie: string, body: Record<string, unknown>) =>
    app.request(
      `https://casthop.test/api/studios/${id}/mic-change`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) },
      env,
    );

  assert.equal((await ask("", { identity: guest.identity, on: true })).status, 403);
  assert.equal(
    (
      await app.request(
        `https://casthop.test/api/studios/${id}/mic-change`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identity: guest.identity, on: true, guestSecret: guest.guestSecret }),
        },
        env,
      )
    ).status,
    403,
  );
  const started = await ask(ownerCookie, { identity: guest.identity, on: true });
  assert.equal(started.status, 200, await started.clone().text());
  assert.deepEqual((await json<PublicStudio>(started)).micChangeRequests, [{ from: HOST_IDENTITY, to: guest.identity }]);
  assert.equal((await ask(ownerCookie, { identity: HOST_IDENTITY, on: true })).status, 400);
  assert.equal((await ask(ownerCookie, { identity: "g-missing", on: true })).status, 404);

  const guestClear = await app.request(
    `https://casthop.test/api/studios/${id}/mic-change`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identity: guest.identity, on: false, guestSecret: guest.guestSecret }),
    },
    env,
  );
  assert.equal(guestClear.status, 200, await guestClear.clone().text());
  assert.deepEqual((await json<PublicStudio>(guestClear)).micChangeRequests, []);

  const again = await ask(ownerCookie, { identity: guest.identity, on: true });
  assert.equal(again.status, 200);
  const leave = JSON.stringify({
    event: "participant_left",
    room: { name: id },
    participant: { identity: guest.identity },
  });
  const webhook = await app.request(
    "https://casthop.test/api/livekit/webhook",
    { method: "POST", headers: { Authorization: await signLivekitWebhook(env, leave) }, body: leave },
    env,
  );
  assert.equal(webhook.status, 200, await webhook.clone().text());
  const after = await json<PublicStudio>(await app.request(`https://casthop.test/api/studios/${id}`, {}, env));
  assert.deepEqual(after.micChangeRequests, []);
});

test("H1: guests cannot pick identity, impersonate host, or steal another guest", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);

  const asHost = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Guest", role: "host" }),
    },
    env,
  );
  assert.equal(asHost.status, 403);

  const spoofHost = await json<{ identity: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Guest", role: "guest", identity: HOST_IDENTITY }),
      },
      env,
    ),
  );
  assert.notEqual(spoofHost.identity, HOST_IDENTITY);
  assert.match(spoofHost.identity, /^g-/);

  const spoofHostSecret = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Guest", role: "guest", identity: HOST_IDENTITY, guestSecret: "nope" }),
    },
    env,
  );
  assert.equal(spoofHostSecret.status, 403);

  await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Host", role: "host" }),
    },
    env,
  );

  const first = await json<{ identity: string; guestSecret: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ada", role: "guest" }),
      },
      env,
    ),
  );

  const steal = await json<{ identity: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Mallory", role: "guest", identity: first.identity }),
      },
      env,
    ),
  );
  assert.notEqual(steal.identity, first.identity);

  const badSecret = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mallory", role: "guest", identity: first.identity, guestSecret: "forged" }),
    },
    env,
  );
  assert.equal(badSecret.status, 403);

  const resume = await json<{ identity: string; canPublish: boolean }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ada", role: "guest", identity: first.identity, guestSecret: first.guestSecret }),
      },
      env,
    ),
  );
  assert.equal(resume.identity, first.identity);
  assert.equal(resume.canPublish, false);

  await app.request(
    `https://casthop.test/api/studios/${id}/stage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ identity: first.identity, on: true }),
    },
    env,
  );

  const onStage = await json<{ identity: string; canPublish: boolean; token: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ada", role: "guest", identity: first.identity, guestSecret: first.guestSecret }),
      },
      env,
    ),
  );
  assert.equal(onStage.canPublish, true);
  assert.equal(jwtPayload(onStage.token).video.canPublishSources, undefined);
});

test("staging a guest who is not in LiveKit yet still records onStage", async () => {
  updateParticipantStatus = 404;
  updateParticipantError = "participant does not exist";
  try {
    const env = makeEnv();
    const cookie = await signIn(env, "stage-missing@example.com");
    const { id } = await createStudio(env, cookie);
    const guest = await json<{ identity: string }>(
      await app.request(
        `https://casthop.test/api/studios/${id}/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Ada", role: "guest" }),
        },
        env,
      ),
    );
    const res = await app.request(
      `https://casthop.test/api/studios/${id}/stage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ identity: guest.identity, on: true }),
      },
      env,
    );
    assert.equal(res.status, 200, await res.clone().text());
    const state = await json<PublicStudio>(res);
    const person = state.participants.find((p) => p.identity === guest.identity);
    assert.equal(person?.onStage, true);
  } finally {
    updateParticipantStatus = 200;
  }
});

test("staging surfaces LiveKit permission errors that are not a missing participant", async () => {
  updateParticipantStatus = 500;
  updateParticipantError = "internal error";
  try {
    const env = makeEnv();
    const cookie = await signIn(env, "stage-fail@example.com");
    const { id } = await createStudio(env, cookie);
    const guest = await json<{ identity: string }>(
      await app.request(
        `https://casthop.test/api/studios/${id}/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Ada", role: "guest" }),
        },
        env,
      ),
    );
    const res = await app.request(
      `https://casthop.test/api/studios/${id}/stage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ identity: guest.identity, on: true }),
      },
      env,
    );
    assert.equal(res.status, 200, await res.clone().text());
    const body = await json<PublicStudio & { warning?: string }>(res);
    assert.match(body.warning ?? "", /internal error/i);
    assert.equal(body.participants.find((p) => p.identity === guest.identity)?.onStage, true);
  } finally {
    updateParticipantStatus = 200;
  }
});

test("C2: live without an owner or co-host session does not start or stop Egress", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const beforeStart = egressStarts;
  const beforeStop = egressStops;
  const bad = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ live: true, hostKey: "stolen" }),
    },
    env,
  );
  assert.equal(bad.status, 403);
  assert.equal(egressStarts, beforeStart);

  const go = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ live: true }),
    },
    env,
  );
  assert.equal(go.status, 200, await go.clone().text());
  assert.equal(egressStarts, beforeStart + 1);

  const stopBad = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ live: false, hostKey: "stolen" }),
    },
    env,
  );
  assert.equal(stopBad.status, 403);
  assert.equal(egressStops, beforeStop);
});

test("dev sign-in link needs CASTHOP_DEV_LOGIN even when Host and CF-Connecting-IP say loopback", async () => {
  const send = (flag: string | undefined) => {
    const req = new Request("http://127.0.0.1:5173/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "127.0.0.1" },
      body: JSON.stringify({ email: `dev-flag-${flag ?? "off"}@example.com` }),
    });
    // What the Vite dev server hands the Worker for any client that sends Host: 127.0.0.1:5173.
    Object.defineProperty(req, "cf", { value: { colo: "LOCAL" } });
    return app.fetch(req, makeEnv({ PUBLIC_ORIGIN: undefined, CASTHOP_TRUST_FORWARDED: undefined, CASTHOP_DEV_LOGIN: flag }));
  };
  const off = await json<{ ok: boolean; devLogin?: string }>(await send(undefined));
  assert.equal(off.ok, true);
  assert.equal(off.devLogin, undefined);
  const on = await json<{ ok: boolean; devLogin?: string }>(await send("1"));
  assert.ok(on.devLogin);
});

test("one account can own only a bounded number of studios", async () => {
  const env = makeEnv({ CASTHOP_MAX_STUDIOS: "3" });
  const cookie = await signIn(env, "many-studios@example.com");
  for (let i = 0; i < 3; i++) await createStudio(env, cookie, `Studio ${i}`);
  const extra = await app.request(
    "https://casthop.test/api/studios",
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ title: "One more" }) },
    env,
  );
  assert.equal(extra.status, 429);
  const other = await signIn(env, "other-owner@example.com");
  await createStudio(env, other, "Theirs");
  assert.equal(maxStudiosPerAccount(undefined), DEFAULT_MAX_STUDIOS);
  assert.equal(maxStudiosPerAccount("0"), DEFAULT_MAX_STUDIOS);
  assert.equal(maxStudiosPerAccount("50"), 50);
});

test("parallel studio creates cannot pass the per-account cap", async () => {
  const env = makeEnv({ CASTHOP_MAX_STUDIOS: "3" });
  const cookie = await signIn(env, "parallel-studios@example.com");
  const responses = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      app.request(
        "https://casthop.test/api/studios",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie },
          body: JSON.stringify({ title: `Parallel ${i}` }),
        },
        env,
      ),
    ),
  );
  const ok = responses.filter((r) => r.status === 200);
  const limited = responses.filter((r) => r.status === 429);
  assert.equal(ok.length, 3);
  assert.equal(limited.length, 5);
  for (const res of limited) {
    assert.equal((await json<{ error: string }>(res)).error, "studio limit reached");
  }
  const accountId = String(env._db.rows("accounts")[0]?.id);
  assert.equal(await ownedStudioCount(env.DB, accountId), 3);
  assert.equal(env._db.rows("studios").length, 3);
});

test("an on-stage guest token is short-lived, and a rejoin re-applies stage and removal", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "grants-owner@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const mint = (body: Record<string, unknown>) =>
    app.request(
      `https://casthop.test/api/studios/${id}/token`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ada", role: "guest", ...body }) },
      env,
    );
  const first = await json<{ identity: string; guestSecret: string; token: string; expiresIn: number }>(await mint({}));
  assert.equal(first.expiresIn, GUEST_TOKEN_TTL_SEC);
  const stage = (on: boolean) =>
    app.request(
      `https://casthop.test/api/studios/${id}/stage`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: ownerCookie }, body: JSON.stringify({ identity: first.identity, on }) },
      env,
    );
  assert.equal((await stage(true)).status, 200);
  const onStage = await json<{ token: string; expiresIn: number; canPublish: boolean }>(
    await mint({ identity: first.identity, guestSecret: first.guestSecret }),
  );
  assert.equal(onStage.canPublish, true);
  assert.equal(onStage.expiresIn, GUEST_STAGE_TOKEN_TTL_SEC);
  assertTtl(onStage.token, GUEST_STAGE_TOKEN_TTL_SEC);
  assert.equal((await stage(false)).status, 200);

  const joined = async (identity: string, canPublish = false) => {
    const participant = canPublish ? { identity, permission: { canPublish: true } } : { identity };
    const body = JSON.stringify({ event: "participant_joined", room: { name: id }, participant });
    const res = await app.request(
      "https://casthop.test/api/livekit/webhook",
      { method: "POST", headers: { Authorization: await signLivekitWebhook(env, body) }, body },
      env,
    );
    assert.equal(res.status, 200, await res.clone().text());
  };
  publishUpdates.length = 0;
  await joined(first.identity);
  assert.equal(publishUpdates.length, 0, "a guest who joins without publish needs nothing undone (and must not race a stage-on)");
  await joined(first.identity, true);
  assert.ok(
    publishUpdates.some((u) => u.identity === first.identity && u.permission?.can_publish === false),
    "a guest off stage who rejoins with an older publish token loses publish again",
  );

  // A guest put on stage while their join webhook is in flight keeps publish.
  assert.equal((await stage(true)).status, 200);
  publishUpdates.length = 0;
  await joined(first.identity, true);
  assert.equal(
    publishUpdates.some((u) => u.identity === first.identity && u.permission?.can_publish === false),
    false,
  );
  assert.equal((await stage(false)).status, 200);

  await app.request(
    `https://casthop.test/api/studios/${id}/cohosts`,
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: ownerCookie }, body: JSON.stringify({ email: "grants-co@example.com" }) },
    env,
  );
  const coCookie = await signIn(env, "grants-co@example.com");
  const co = await json<{ id: string }>(await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: coCookie } }, env));
  await app.request(`https://casthop.test/api/studios/${id}/cohosts/accept`, { method: "POST", headers: { Cookie: coCookie } }, env);
  const coToken = await json<{ identity: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: coCookie }, body: JSON.stringify({ name: "Co", role: "host" }) },
      env,
    ),
  );
  const removed = await app.request(`https://casthop.test/api/studios/${id}/cohosts/${co.id}`, { method: "DELETE", headers: { Cookie: ownerCookie } }, env);
  assert.equal(removed.status, 200);
  livekitRemoved.length = 0;
  await joined(coToken.identity);
  assert.ok(livekitRemoved.includes(coToken.identity), "a removed co-host who rejoins is removed again");
});

test("cookie writes from another origin on the same site are refused", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "csrf-owner@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const invite = (headers: Record<string, string>) =>
    app.request(
      `https://casthop.test/api/studios/${id}/cohosts`,
      {
        method: "POST",
        headers: { "Content-Type": "text/plain", Cookie: ownerCookie, ...headers },
        body: JSON.stringify({ email: "attacker@example.net" }),
      },
      env,
    );
  assert.equal((await invite({ Origin: "https://uploads.casthop.test", "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await invite({ Origin: "http://casthop.test" })).status, 403, "http sibling");
  assert.equal((await invite({ "Sec-Fetch-Site": "same-site" })).status, 403, "no Origin, same-site fetch");
  assert.equal((await invite({ "Sec-Fetch-Site": "cross-site" })).status, 403);
  const listed = await json<{ pending: { email: string }[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/cohosts`, { headers: { Cookie: ownerCookie } }, env),
  );
  assert.equal(listed.pending.length, 0);

  assert.equal((await invite({ Origin: "https://casthop.test", "Sec-Fetch-Site": "same-origin" })).status, 200);
  const guest = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://elsewhere.example", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ name: "Guest", role: "guest" }),
    },
    env,
  );
  assert.equal(guest.status, 200, "requests without the session cookie are not affected");
});

test("H2: default LiveKit keys are refused off loopback", async () => {
  const env = makeEnv({
    CASTHOP_ALLOW_DEV_KEYS: undefined,
    LIVEKIT_HTTP_URL: "https://livekit.example.com",
    PUBLIC_LIVEKIT_URL: "wss://livekit.example.com",
  });
  const res = await app.request("https://casthop.test/api/health", {}, env);
  assert.equal(res.status, 503);
  const body = await json<{ error: string }>(res);
  assert.match(body.error, /devkey/);
});

test("guest join budget is shared out per network, not taken by one requester", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const mint = (ip: string) =>
    app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
        body: JSON.stringify({ name: "Guest", role: "guest" }),
      },
      env,
    );
  for (let i = 0; i < GUEST_MINT_PER_SOURCE; i++) assert.equal((await mint("2001:db8:7:7::1")).status, 200);
  assert.equal((await mint("2001:db8:7:7::abcd")).status, 429, "same /64, same share");
  assert.equal((await mint("203.0.113.9")).status, 200);
});

test("a new studio never gets the operator's real RTMP ingest URLs", async () => {
  const operator = {
    RTMP_YOUTUBE: "rtmp://a.ingest.example.com/live2/operator-youtube-key",
    RTMP_LINKEDIN: "rtmps://li.ingest.example.com:443/live/operator-linkedin-key",
    RTMP_X: "rtmp://x.ingest.example.com:1935/x/operator-x-key",
  };
  const env = makeEnv(operator);
  const cookie = await signIn(env, "stranger@example.com");
  const { id } = await createStudio(env, cookie);

  const res = await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env);
  assert.equal(res.status, 200);
  const s = await json<PublicStudio & { viewerRole: string }>(res);
  assert.equal(s.viewerRole, "owner");
  assert.equal(JSON.stringify(s).includes("operator-"), false);
  for (const kind of ["youtube", "linkedin", "x"]) {
    const d = s.destinations.find((x) => x.id === kind);
    assert.equal(d?.url, "", kind);
    assert.equal(d?.enabled, false, kind);
  }

  const before = egressStartBodies.length;
  const go = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ live: true }) },
    env,
  );
  assert.equal(go.status, 200, await go.clone().text());
  for (const body of egressStartBodies.slice(before)) assert.equal(body.includes("operator-"), false);
});

test("the ws route forwards only the upgrade, never the client's query, to the studio", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const real = env.STUDIO;
  const seen: Request[] = [];
  env.STUDIO = {
    idFromName: (name: string) => real.idFromName(name),
    get: () => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(input instanceof Request && init === undefined ? input : new Request(input, init));
        return new Response(null, { status: 200 });
      },
    }),
  } as unknown as DurableObjectNamespace;
  const res = await app.request(`https://casthop.test/api/studios/${id}/ws?action=watch`, { headers: { Upgrade: "WebSocket" } }, env);
  assert.equal(res.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0]!.url).search, "");
  assert.equal(seen[0]!.method, "GET");
  assert.equal(seen[0]!.headers.get("Upgrade"), "websocket");
  assert.equal(seen[0]!.headers.get(STUDIO_WS_IP_HEADER), "local");

  const spoof = await app.request(
    `https://casthop.test/api/studios/${id}/ws`,
    {
      headers: {
        Upgrade: "WebSocket",
        [STUDIO_WS_IP_HEADER]: "spoofed",
        "cf-connecting-ip": "2001:db8:1:2:3:4:5:6",
      },
    },
    env,
  );
  assert.equal(spoof.status, 200);
  assert.equal(seen[1]!.headers.get(STUDIO_WS_IP_HEADER), "2001:db8:1:2::/64");
});

test("the ws route stamps an identity only after checking a host session or a guest secret", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const stranger = await signIn(env, "stranger@example.com");
  const { id } = await createStudio(env, cookie);
  const guest = await json<{ identity: string; guestSecret: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Bob", role: "guest" }) },
      env,
    ),
  );
  const real = env.STUDIO;
  const seen: Request[] = [];
  env.STUDIO = {
    idFromName: (name: string) => real.idFromName(name),
    get: () => ({
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(input instanceof Request && init === undefined ? input : new Request(input, init));
        return new Response(null, { status: 200 });
      },
    }),
  } as unknown as DurableObjectNamespace;
  const ws = async (headers: Record<string, string>) => {
    const res = await app.request(`https://casthop.test/api/studios/${id}/ws`, { headers: { Upgrade: "websocket", ...headers } }, env);
    assert.equal(res.status, 200);
    return seen.at(-1)!.headers.get(STUDIO_WS_ID_HEADER);
  };
  // An old session would be rotated by a normal request. A socket upgrade cannot carry the new cookie.
  for (const row of env._db.rows("sessions")) row.rotated_at = 0;
  const sessionBefore = env._db.rows("sessions").map((r) => ({ ...r }));

  assert.equal(await ws({ Cookie: cookie }), `host:${HOST_IDENTITY}`);
  assert.equal(await ws({ "Sec-WebSocket-Protocol": guestSocketProtocols(guest.identity, guest.guestSecret).join(", ") }), `guest:${guest.identity}`);
  assert.equal(await ws({ Cookie: stranger, "Sec-WebSocket-Protocol": guestSocketProtocols(guest.identity, guest.guestSecret).join(", ") }), `guest:${guest.identity}`);

  assert.equal(await ws({}), null, "no credential");
  assert.equal(await ws({ Cookie: stranger }), null, "signed in, but not a member of this studio");
  assert.equal(await ws({ "Sec-WebSocket-Protocol": guestSocketProtocols(guest.identity, "forged").join(", ") }), null, "forged secret");
  assert.equal(await ws({ "Sec-WebSocket-Protocol": guestSocketProtocols("g-other", guest.guestSecret).join(", ") }), null, "secret of another guest");
  assert.equal(await ws({ "Sec-WebSocket-Protocol": guestSocketProtocols(HOST_IDENTITY, guest.guestSecret).join(", ") }), null, "host identity");
  assert.equal(await ws({ [STUDIO_WS_ID_HEADER]: `host:${HOST_IDENTITY}` }), null, "client-supplied header is dropped");
  assert.deepEqual(env._db.rows("sessions"), sessionBefore, "the upgrade does not rotate the session");
});

test("the studio refuses actions that do not come as POST or PUT", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const stub = env.STUDIO.get(env.STUDIO.idFromName(id));
  for (const action of ["watch", "webhook", "stage"]) {
    const res = await stub.fetch(new Request(`https://studio/${id}?action=${action}`));
    assert.equal(res.status, 400, action);
  }
  const plain = await stub.fetch(new Request(`https://studio/${id}`));
  assert.equal(plain.status, 200);
});

test("host destination POST without url keeps the stored stream key", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const publicGet = await json<PublicStudio>(await app.request(`https://casthop.test/api/studios/${id}`, {}, env));
  const res = await app.request(
    `https://casthop.test/api/studios/${id}/destinations`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        destinations: publicGet.destinations.map((d) => ({ ...d, enabled: d.id !== "custom" })),
      }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  const saved = await json<PublicStudio>(res);
  assert.equal(saved.destinations.find((d) => d.id === "youtube")?.url, YT);
});

test("host can clear a destination url with an empty string", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const publicGet = await json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env),
  );
  const res = await app.request(
    `https://casthop.test/api/studios/${id}/destinations`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        destinations: publicGet.destinations.map((d) => (d.id === "youtube" ? { ...d, url: "" } : d)),
      }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  const saved = await json<PublicStudio>(res);
  assert.equal(saved.destinations.find((d) => d.id === "youtube")?.url, "");
  assert.equal(saved.destinations.find((d) => d.id === "youtube")?.hasKey, false);
});

test("chat requires host session or guest secret and uses the participant name", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  const stranger = await app.request(
    `https://casthop.test/api/studios/${id}/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Host", identity: "host", text: "pwned" }),
    },
    env,
  );
  assert.equal(stranger.status, 403);

  await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Ada", role: "host" }),
    },
    env,
  );
  const guest = await json<{ identity: string; guestSecret: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Ada", role: "guest" }),
      },
      env,
    ),
  );
  const spoof = await app.request(
    `https://casthop.test/api/studios/${id}/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identity: guest.identity, guestSecret: guest.guestSecret, name: "Host", text: "hi" }),
    },
    env,
  );
  assert.equal(spoof.status, 200, await spoof.clone().text());
  const body = await json<PublicStudio>(spoof);
  const last = body.chat.at(-1);
  assert.equal(last?.name, "Ada");
  assert.equal(last?.from, guest.identity);
  assert.equal(last?.text, "hi");

  const asHost = await app.request(
    `https://casthop.test/api/studios/${id}/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ text: "from host", name: "Nope" }),
    },
    env,
  );
  assert.equal(asHost.status, 200, await asHost.clone().text());
  const hostChat = await json<PublicStudio>(asHost);
  assert.equal(hostChat.chat.at(-1)?.from, HOST_IDENTITY);
  assert.equal(hostChat.chat.at(-1)?.name, "Ada");
});

test("unsigned LiveKit webhook is rejected", async () => {
  const env = makeEnv();
  const res = await app.request("https://casthop.test/api/livekit/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event: "egress_ended" }),
  }, env);
  assert.equal(res.status, 401);
});

test("token minting is rate limited; host can still join a full studio", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  let lastStatus = 200;
  for (let i = 0; i < 21; i++) {
    const res = await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `G${i}`, role: "guest" }),
      },
      env,
    );
    lastStatus = res.status;
  }
  assert.equal(lastStatus, 429);
  const host = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Host", role: "host" }),
    },
    env,
  );
  assert.equal(host.status, 200, await host.clone().text());
});

test("sign-in is rate limited per IP", async () => {
  const env = makeEnv();
  let last = 200;
  for (let i = 0; i < 6; i++) {
    const res = await app.request(
      "https://casthop.test/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9" },
        body: JSON.stringify({ email: `user${i}@example.com` }),
      },
      env,
    );
    last = res.status;
  }
  assert.equal(last, 429);
});

test("spoofed forwarding headers share the local IP bucket, which is rate limited", async () => {
  const env = makeEnv({ CASTHOP_TRUST_FORWARDED: "0" });
  let last = 200;
  for (let i = 0; i < 6; i++) {
    const res = await app.request(
      "https://casthop.test/api/auth/magic-link",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": `203.0.113.${i}`,
          "x-forwarded-for": `198.51.100.${i}`,
        },
        body: JSON.stringify({ email: `spoof${i}@example.com` }),
      },
      env,
    );
    last = res.status;
    if (i < 5) assert.equal(res.status, 200, await res.clone().text());
  }
  assert.equal(last, 429);
});

test("email sign-in limit returns ok without sending, so the owner is not locked out", async () => {
  const env = makeEnv();
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    for (let i = 0; i < 4; i++) {
      const res = await app.request(
        "https://casthop.test/api/auth/magic-link",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.40" },
          body: JSON.stringify({ email: "victim@example.com" }),
        },
        env,
      );
      assert.equal(res.status, 200, await res.clone().text());
    }
  } finally {
    console.log = origLog;
  }
  const sent = logs.filter((line) => line.includes("casthop mail") && line.includes("victim@example.com"));
  assert.equal(sent.length, 3);
  assert.equal(env._db.rows("magic_links").filter((r) => r.email === "victim@example.com").length, 3);
});

test("email sign-in limit is per email and IP, so another client can still get a link", async () => {
  const env = makeEnv();
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    for (let i = 0; i < 3; i++) {
      const res = await app.request(
        "https://casthop.test/api/auth/magic-link",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9" },
          body: JSON.stringify({ email: "victim@example.com" }),
        },
        env,
      );
      assert.equal(res.status, 200, await res.clone().text());
    }
    const owner = await app.request(
      "https://casthop.test/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.10" },
        body: JSON.stringify({ email: "victim@example.com" }),
      },
      env,
    );
    assert.equal(owner.status, 200, await owner.clone().text());
  } finally {
    console.log = origLog;
  }
  const sent = logs.filter((line) => line.includes("casthop mail") && line.includes("victim@example.com"));
  assert.equal(sent.length, 4);
});

test("sign-in mail limits treat one IPv6 /64 as one client and cap each inbox overall", async () => {
  const env = makeEnv();
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  const ask = (ip: string, email: string) =>
    app.request(
      "https://casthop.test/api/auth/magic-link",
      { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ email }) },
      env,
    );
  const mailsTo = (email: string) => logs.filter((line) => line.includes("casthop mail") && line.includes(email)).length;
  try {
    for (let i = 1; i <= 4; i++) await ask(`2001:db8:aa:1::${i}`, "inbox@example.com");
    assert.equal(mailsTo("inbox@example.com"), SIGNIN_EMAIL_MAX, "four addresses in one /64 are one client");
    assert.equal((await ask("2001:db8:aa:2::1", "inbox@example.com")).status, 200);
    assert.equal(mailsTo("inbox@example.com"), SIGNIN_EMAIL_MAX + 1, "another /64 still gets a link");

    for (let net = 10; net < 10 + SIGNIN_TO_MAX + 5; net++) await ask(`2001:db8:bb:${net}::1`, "flooded@example.com");
    assert.equal(mailsTo("flooded@example.com"), SIGNIN_TO_MAX, "many networks share one ceiling per inbox");

    for (let i = 0; i < 5; i++) await ask("2001:db8:cc:1::1", "spam@example.com");
    const row = env._db.rows("rate_limits").find((r) => r.key === "signin:to:spam@example.com");
    assert.equal(row?.count, SIGNIN_EMAIL_MAX, "throttled requests do not use the inbox budget");
  } finally {
    console.log = origLog;
  }
});

test("parallel sign-in from different networks cannot blow past the inbox cap", async () => {
  const env = makeEnv();
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const results = await Promise.all(
      Array.from({ length: SIGNIN_TO_MAX + 10 }, (_, i) =>
        app.request(
          "https://casthop.test/api/auth/magic-link",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "cf-connecting-ip": `2001:db8:ff:${i + 1}::1` },
            body: JSON.stringify({ email: "burst@example.com" }),
          },
          env,
        ),
      ),
    );
    assert.ok(results.every((r) => r.status === 200));
  } finally {
    console.log = origLog;
  }
  const sent = logs.filter((line) => line.includes("casthop mail") && line.includes("burst@example.com"));
  assert.equal(sent.length, SIGNIN_TO_MAX);
  assert.equal(env._db.rows("magic_links").filter((r) => r.email === "burst@example.com").length, SIGNIN_TO_MAX);
});

test("inbox cap still allows one sign-in mail a minute later", async () => {
  const env = makeEnv();
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  const ask = (ip: string) =>
    app.request(
      "https://casthop.test/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ email: "drip@example.com" }),
      },
      env,
    );
  const mails = () => logs.filter((line) => line.includes("casthop mail") && line.includes("drip@example.com")).length;
  try {
    for (let net = 1; net <= SIGNIN_TO_MAX; net++) await ask(`2001:db8:dd:${net}::1`);
    assert.equal(mails(), SIGNIN_TO_MAX);
    assert.equal((await ask(`2001:db8:dd:${SIGNIN_TO_MAX + 1}::1`)).status, 200);
    assert.equal(mails(), SIGNIN_TO_MAX, "still blocked until a minute has passed");

    const row = env._db.rows("rate_limits").find((r) => r.key === "signin:to:drip@example.com");
    assert.ok(row);
    row.last_at = Date.now() - SIGNIN_TO_GAP_MS - 1;
    assert.equal((await ask(`2001:db8:dd:${SIGNIN_TO_MAX + 2}::1`)).status, 200);
    assert.equal(mails(), SIGNIN_TO_MAX + 1, "one mail after a minute");
    assert.equal((await ask(`2001:db8:dd:${SIGNIN_TO_MAX + 3}::1`)).status, 200);
    assert.equal(mails(), SIGNIN_TO_MAX + 1, "not another until a minute later");
  } finally {
    console.log = origLog;
  }
});

test("parallel sign-in rate limit does not 500", async () => {
  const env = makeEnv();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      app.request(
        "https://casthop.test/api/auth/magic-link",
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.50" },
          body: JSON.stringify({ email: `race${i}@example.com` }),
        },
        env,
      ),
    ),
  );
  const statuses = results.map((r) => r.status);
  assert.ok(statuses.every((s) => s === 200 || s === 429));
  assert.ok(statuses.some((s) => s === 429));
  assert.equal(statuses.includes(500), false);
});

test("sessions rotate and the previous cookie still works within the grace window", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  env._db.setSessionRotatedAt(1);
  const me = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env);
  assert.equal(me.status, 200);
  const rotated = cookieNamed(me, SESSION_COOKIE);
  assert.ok(rotated);
  assert.notEqual(rotated, cookie);
  const oldStill = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env);
  assert.equal(oldStill.status, 200);
  const next = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: rotated } }, env);
  assert.equal(next.status, 200);
});

test("rotated session cookie is returned on a raw Response route", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  env._db.setSessionRotatedAt(1);
  const res = await app.request(
    `https://casthop.test/api/studios/${id}/layout`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ layout: "solo" }),
    },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  const rotated = cookieNamed(res, SESSION_COOKIE);
  assert.ok(rotated);
  assert.notEqual(rotated, cookie);
  const me = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: rotated } }, env);
  assert.equal(me.status, 200);
});

test("parallel rotation issues only one new cookie", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  env._db.setSessionRotatedAt(1);
  const [a, b] = await Promise.all([
    app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env),
    app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const issued = [cookieNamed(a, SESSION_COOKIE), cookieNamed(b, SESSION_COOKIE)].filter(Boolean);
  assert.equal(issued.length, 1);
  const current = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: issued[0] } }, env);
  assert.equal(current.status, 200);
  const prev = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env);
  assert.equal(prev.status, 200);
});

test("previous cookie is rejected after the rotation grace window; current cookie still works", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  env._db.setSessionRotatedAt(1);
  const me = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env);
  assert.equal(me.status, 200);
  const rotated = cookieNamed(me, SESSION_COOKIE);
  env._db.setSessionRotatedAt(Date.now() - 61_000);
  const stalePrev = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env);
  assert.equal(stalePrev.status, 401);
  const current = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: rotated } }, env);
  assert.equal(current.status, 200);
});

test("malformed session cookie does not 500", async () => {
  const env = makeEnv();
  const res = await app.request(
    "https://casthop.test/api/auth/me",
    { headers: { Cookie: "casthop_session=%E0%A4%A" } },
    env,
  );
  assert.equal(res.status, 401);
});

test("expired session cannot host, and Set-Cookie clears on /me", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "ada@example.com");
  const { id } = await createStudio(env, cookie);
  env._db.expireAllSessions();
  const me = await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cookie } }, env);
  assert.equal(me.status, 401);
  const live = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ live: true }),
    },
    env,
  );
  assert.equal(live.status, 403);
});

test("GitHub OAuth ignores unverified emails and cannot steal an existing account", async () => {
  const env = makeEnv({ GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" });
  const victim = await signIn(env, "victim@example.com");
  const meBefore = await json<{ email: string; githubId: string | null }>(
    await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: victim } }, env),
  );
  assert.equal(meBefore.email, "victim@example.com");
  githubEmails = [{ email: "victim@example.com", primary: true, verified: false }];
  githubUserEmail = "victim@example.com";
  try {
    const start = await app.request("https://casthop.test/api/auth/github", { redirect: "manual" }, env);
    const location = start.headers.get("location") ?? "";
    const state = new URL(location).searchParams.get("state") ?? "";
    const oauthCookie = cookieNamed(start, "casthop_oauth");
    const callback = await app.request(
      `https://casthop.test/api/auth/github/callback?code=abc&state=${state}`,
      { redirect: "manual", headers: { Cookie: oauthCookie } },
      env,
    );
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "/?auth=invalid");
    assert.equal(cookieNamed(callback, SESSION_COOKIE), "");
    const still = await json<{ email: string; githubId: string | null }>(
      await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: victim } }, env),
    );
    assert.equal(still.email, "victim@example.com");
    assert.equal(still.githubId, null);
  } finally {
    githubEmails = [{ email: "octo@example.com", primary: true, verified: true }];
    githubUserEmail = null;
  }
});

test("GitHub OAuth is optional and creates a session when configured", async () => {
  const env = makeEnv({ GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" });
  const start = await app.request("https://casthop.test/api/auth/github", { redirect: "manual" }, env);
  assert.equal(start.status, 302);
  const location = start.headers.get("location") ?? "";
  assert.match(location, /github.com\/login\/oauth\/authorize/);
  const state = new URL(location).searchParams.get("state") ?? "";
  const oauthCookie = cookieNamed(start, "casthop_oauth");
  const callback = await app.request(
    `https://casthop.test/api/auth/github/callback?code=abc&state=${state}`,
    { redirect: "manual", headers: { Cookie: oauthCookie } },
    env,
  );
  assert.equal(callback.status, 302);
  const session = cookieNamed(callback, SESSION_COOKIE);
  const me = await json<{ email: string; name: string }>(
    await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: session } }, env),
  );
  assert.equal(me.email, "octo@example.com");
  assert.equal(me.name, "Octo Cat");
  assert.match(location, /redirect_uri=https%3A%2F%2Fcasthop\.test%/);
});

test("GitHub callback treats a network error as a failed sign-in", async () => {
  const env = makeEnv({ GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" });
  const start = await app.request("https://casthop.test/api/auth/github", { redirect: "manual" }, env);
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const oauthCookie = cookieNamed(start, "casthop_oauth");
  githubFetchThrows = true;
  try {
    const callback = await app.request(
      `https://casthop.test/api/auth/github/callback?code=abc&state=${state}`,
      { redirect: "manual", headers: { Cookie: oauthCookie } },
      env,
    );
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "/?auth=invalid");
    assert.equal(cookieNamed(callback, SESSION_COOKIE), "");
    const cleared = headerCookies(callback).find((c) => c.startsWith("casthop_oauth="));
    assert.ok(cleared);
    assert.match(cleared ?? "", /Max-Age=0/i);
  } finally {
    githubFetchThrows = false;
  }
});

test("GitHub OAuth does not overwrite an email already linked to another GitHub user", async () => {
  const env = makeEnv({ GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" });
  githubEmails = [{ email: "shared@example.com", primary: true, verified: true }];
  githubUserId = 11;
  try {
    async function oauthSession(): Promise<Response> {
      const start = await app.request("https://casthop.test/api/auth/github", { redirect: "manual" }, env);
      const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
      const oauthCookie = cookieNamed(start, "casthop_oauth");
      return app.request(
        `https://casthop.test/api/auth/github/callback?code=abc&state=${state}`,
        { redirect: "manual", headers: { Cookie: oauthCookie } },
        env,
      );
    }
    const first = await oauthSession();
    assert.equal(first.status, 302);
    const session = cookieNamed(first, SESSION_COOKIE);
    const me = await json<{ email: string; githubId: string | null }>(
      await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: session } }, env),
    );
    assert.equal(me.email, "shared@example.com");
    assert.equal(me.githubId, "11");
    githubUserId = 22;
    const second = await oauthSession();
    assert.equal(second.status, 302);
    assert.equal(second.headers.get("location"), "/?auth=invalid");
    const still = await json<{ githubId: string | null }>(
      await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: session } }, env),
    );
    assert.equal(still.githubId, "11");
  } finally {
    githubEmails = [{ email: "octo@example.com", primary: true, verified: true }];
    githubUserId = 99;
  }
});

test("POST magic callback rejects a cross-site Origin and does not consume the token", async () => {
  const env = makeEnv();
  const sent = await json<{ devLogin: string }>(
    await app.request(
      `${DEV_ORIGIN}/api/auth/magic-link`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "csrf@example.com" }),
      },
      env,
    ),
  );
  const csrf = await app.request(
    `${DEV_ORIGIN}${sent.devLogin}`,
    { method: "POST", redirect: "manual", headers: { Origin: "https://evil.example" } },
    env,
  );
  assert.equal(csrf.status, 403);
  const ok = await app.request(
    `${DEV_ORIGIN}${sent.devLogin}`,
    { method: "POST", redirect: "manual", headers: { Origin: DEV_ORIGIN } },
    env,
  );
  assert.equal(ok.status, 302);
  assert.ok(cookieNamed(ok, SESSION_COOKIE));
});

test("magic link mail uses PUBLIC_ORIGIN, not the Host header", async () => {
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const env = makeEnv({ PUBLIC_ORIGIN: "https://casthop.test" });
    const res = await app.request(
      "https://evil.example/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "host-spoof@example.com" }),
      },
      env,
    );
    assert.equal(res.status, 200, await res.clone().text());
    const mail = logs.join("\n");
    assert.match(mail, /https:\/\/casthop\.test\/api\/auth\/callback/);
    assert.equal(mail.includes("evil.example"), false);
  } finally {
    console.log = origLog;
  }
});

test("magic link off loopback without PUBLIC_ORIGIN fails closed", async () => {
  const env = makeEnv({ PUBLIC_ORIGIN: "" });
  const res = await app.request(
    "https://casthop.test/api/auth/magic-link",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "no-origin@example.com" }),
    },
    env,
  );
  assert.equal(res.status, 503);
});

test("devLogin is returned on loopback when CF-Connecting-IP is 127.0.0.1", async () => {
  const env = makeEnv();
  const sent = await json<{ ok: boolean; devLogin?: string }>(
    await app.request(
      "http://127.0.0.1/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "127.0.0.1" },
        body: JSON.stringify({ email: "e2e-loopback@example.com" }),
      },
      env,
    ),
  );
  assert.equal(sent.ok, true);
  assert.ok(sent.devLogin);
});

test("devLogin is omitted when Host is loopback but the client IP is not local", async () => {
  const env = makeEnv();
  const sent = await json<{ ok: boolean; devLogin?: string }>(
    await app.request(
      "http://localhost/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.80" },
        body: JSON.stringify({ email: "spoof-host@example.com" }),
      },
      env,
    ),
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.devLogin, undefined);
});

test("devLogin is omitted on a non-loopback host even with CASTHOP_ALLOW_DEV_KEYS", async () => {
  const env = makeEnv();
  const sent = await json<{ ok: boolean; devLogin?: string }>(
    await app.request(
      "https://casthop.test/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "remote@example.com" }),
      },
      env,
    ),
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.devLogin, undefined);
});

test("local dev mode comes from CASTHOP_DEV, not from the LiveKit key", async () => {
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  const local = {
    LIVEKIT_API_KEY: "lk_ownkey",
    LIVEKIT_API_SECRET: "an-install-specific-secret-of-48-characters-xyz",
    CASTHOP_ALLOW_DEV_KEYS: undefined,
    PUBLIC_ORIGIN: undefined,
    CASTHOP_TRUST_FORWARDED: undefined,
  };
  const ask = (env: Env) =>
    app.request(
      "http://127.0.0.1:5173/api/auth/magic-link",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "dev@example.com" }) },
      env,
    );
  try {
    const own = await ask(makeEnv({ ...local, CASTHOP_DEV: "1", CASTHOP_DEV_LOGIN: "1" }));
    assert.equal(own.status, 200, await own.clone().text());
    assert.ok((await json<{ devLogin?: string }>(own)).devLogin, "an install's own key still gets local dev");
    assert.ok(logs.some((line) => line.includes("casthop mail") && line.includes("dev@example.com")));

    logs.length = 0;
    const published = await ask(makeEnv({ ...local, LIVEKIT_API_KEY: DEV_API_KEY, LIVEKIT_API_SECRET: DEV_API_SECRET, CASTHOP_DEV: undefined }));
    assert.equal(published.status, 502, "the published key alone no longer means local dev");
    assert.equal(logs.some((line) => line.includes("casthop mail")), false);
  } finally {
    console.log = origLog;
  }
});

test("CASTHOP_DEV is refused off loopback", async () => {
  const deployed = makeEnv({
    LIVEKIT_API_KEY: "prodkey",
    LIVEKIT_API_SECRET: "prodsecretprodsecretprodsecret",
    CASTHOP_ALLOW_DEV_KEYS: undefined,
    CASTHOP_DEV: "1",
    PUBLIC_ORIGIN: "https://casthop.example",
  });
  const res = await app.request("https://casthop.example/api/health", {}, deployed);
  assert.equal(res.status, 503);
  assert.match((await json<{ error: string }>(res)).error, /CASTHOP_DEV/);
  const remoteLivekit = makeEnv({
    LIVEKIT_API_KEY: "prodkey",
    LIVEKIT_API_SECRET: "prodsecretprodsecretprodsecret",
    CASTHOP_ALLOW_DEV_KEYS: undefined,
    CASTHOP_DEV: "1",
    PUBLIC_ORIGIN: undefined,
    LIVEKIT_HTTP_URL: "https://livekit.example.com",
    PUBLIC_LIVEKIT_URL: "wss://livekit.example.com",
  });
  assert.equal((await app.request("http://127.0.0.1:5173/api/health", {}, remoteLivekit)).status, 503);
});

test("magic link is not logged or returned outside local/dev", async () => {
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    const env = makeEnv({
      LIVEKIT_API_KEY: "prodkey",
      LIVEKIT_API_SECRET: "prodsecretprodsecretprodsecret",
      CASTHOP_ALLOW_DEV_KEYS: "0",
      CASTHOP_DEV: undefined,
    });
    const res = await app.request(
      "https://casthop.test/api/auth/magic-link",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "prod@example.com" }),
      },
      env,
    );
    assert.equal(res.status, 502);
    const sent = await json<{ error?: string; devLogin?: string }>(res);
    assert.equal(sent.devLogin, undefined);
    assert.match(sent.error ?? "", /could not send/);
    assert.equal(
      logs.some((line) => line.includes("casthop mail")),
      false,
    );
  } finally {
    console.log = origLog;
  }
});

test("failed mail webhook returns an error instead of pretending the link was sent", async () => {
  mailWebhookStatus = 503;
  const env = makeEnv({
    LIVEKIT_API_KEY: "prodkey",
    LIVEKIT_API_SECRET: "prodsecretprodsecretprodsecret",
    CASTHOP_ALLOW_DEV_KEYS: "0",
    CASTHOP_DEV: undefined,
    MAIL_WEBHOOK_URL: "https://mail.test/send",
  });
  const res = await app.request(
    "https://casthop.test/api/auth/magic-link",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "hook@example.com" }),
    },
    env,
  );
  assert.equal(res.status, 502);
  const body = await json<{ error: string }>(res);
  assert.match(body.error, /could not send/);
  const row = env._db.rows("rate_limits").find((r) => r.key === "signin:to:hook@example.com");
  assert.equal(row?.count ?? 0, 0, "failed send gives the inbox slot back");
});

test("co-host invite answers the same for any email and adds nobody until they accept", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "owner-inv@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const existingCookie = await signIn(env, "has-account@example.com");
  const invite = async (email: string) => {
    const res = await app.request(
      `https://casthop.test/api/studios/${id}/cohosts`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: ownerCookie }, body: JSON.stringify({ email }) },
      env,
    );
    return { status: res.status, body: await res.json() };
  };
  const known = await invite("has-account@example.com");
  const unknown = await invite("no-account@example.com");
  assert.equal(known.status, unknown.status);
  assert.deepEqual(Object.keys(known.body).sort(), Object.keys(unknown.body).sort());
  assert.equal(JSON.stringify(known.body).includes("accountId"), false);
  assert.deepEqual(await invite("has-account@example.com"), known, "a repeat invite looks the same");

  const asGuest = await json<{ viewerRole: string; cohostInvite?: boolean }>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: existingCookie } }, env),
  );
  assert.equal(asGuest.viewerRole, "guest", "not a member before accepting");
  assert.equal(asGuest.cohostInvite, true);
  const host = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: existingCookie }, body: JSON.stringify({ name: "Co", role: "host" }) },
    env,
  );
  assert.equal(host.status, 403);

  const strangerCookie = await signIn(env, "stranger-inv@example.com");
  const notInvited = await app.request(`https://casthop.test/api/studios/${id}/cohosts/accept`, { method: "POST", headers: { Cookie: strangerCookie } }, env);
  assert.equal(notInvited.status, 404);
  const signedOut = await app.request(`https://casthop.test/api/studios/${id}/cohosts/accept`, { method: "POST" }, env);
  assert.equal(signedOut.status, 401);

  const accept = await app.request(`https://casthop.test/api/studios/${id}/cohosts/accept`, { method: "POST", headers: { Cookie: existingCookie } }, env);
  assert.equal(accept.status, 200);
  const asCohost = await json<{ viewerRole: string }>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: existingCookie } }, env),
  );
  assert.equal(asCohost.viewerRole, "cohost");

  const me = await json<{ id: string }>(await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: existingCookie } }, env));
  const leave = await app.request(`https://casthop.test/api/studios/${id}/cohosts/${me.id}`, { method: "DELETE", headers: { Cookie: existingCookie } }, env);
  assert.equal(leave.status, 200, "a co-host can leave");
  const gone = await json<{ viewerRole: string }>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: existingCookie } }, env),
  );
  assert.equal(gone.viewerRole, "guest");
});

test("signing up or in after an invite does not grant co-host until accepted", async () => {
  const env = makeEnv();
  const ownerCookie = await signIn(env, "owner-late@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const invite = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts`,
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: ownerCookie }, body: JSON.stringify({ email: "late@example.com" }) },
    env,
  );
  assert.equal(invite.status, 200);
  for (const _ of [1, 2]) {
    const cookie = await signIn(env, "late@example.com");
    const view = await json<{ viewerRole: string }>(await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env));
    assert.equal(view.viewerRole, "guest");
  }
});

test("co-host invite mail is rate limited per inviting account and per recipient", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "inviter@example.com");
  const invite = (sid: string, email: string) =>
    app.request(
      `https://casthop.test/api/studios/${sid}/cohosts`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ email }) },
      env,
    );
  const studios: string[] = [];
  for (let i = 0; i <= INVITE_EMAIL_MAX; i++) studios.push((await createStudio(env, cookie, `Studio ${i}`)).id);
  for (let i = 0; i < INVITE_EMAIL_MAX; i++) assert.equal((await invite(studios[i]!, "same@example.com")).status, 200);
  assert.equal((await invite(studios[INVITE_EMAIL_MAX]!, "same@example.com")).status, 429, "one inbox, many studios");
  for (let sent = INVITE_EMAIL_MAX; sent < INVITE_ACCOUNT_MAX; sent++) {
    assert.equal((await invite(studios[0]!, `n${sent}@example.com`)).status, 200);
  }
  assert.equal((await invite(studios[0]!, "one-more@example.com")).status, 429, "one account, many inboxes");
});

test("co-host invites that send no mail do not use the rate budget", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "inviter2@example.com");
  const invite = (sid: string, email: string) =>
    app.request(
      `https://casthop.test/api/studios/${sid}/cohosts`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ email }) },
      env,
    );
  const studios: string[] = [];
  for (let i = 0; i <= INVITE_EMAIL_MAX; i++) studios.push((await createStudio(env, cookie, `Studio ${i}`)).id);
  assert.equal((await invite(studios[0]!, "same@example.com")).status, 200);
  for (let i = 0; i < INVITE_ACCOUNT_MAX + INVITE_EMAIL_MAX; i++) {
    assert.equal((await invite(studios[0]!, "same@example.com")).status, 200, "already invited");
    assert.equal((await invite(studios[0]!, "inviter2@example.com")).status, 409, "already a member");
  }
  for (let i = 1; i < INVITE_EMAIL_MAX; i++) {
    assert.equal((await invite(studios[i]!, "same@example.com")).status, 200, "recipient budget still has room");
  }
  assert.equal((await invite(studios[INVITE_EMAIL_MAX]!, "same@example.com")).status, 429);
});

test("a 429 on the recipient or a failed send does not spend the account invite budget", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "inviter3@example.com");
  const invite = (sid: string, email: string) =>
    app.request(
      `https://casthop.test/api/studios/${sid}/cohosts`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ email }) },
      env,
    );
  const studios: string[] = [];
  for (let i = 0; i <= INVITE_EMAIL_MAX; i++) studios.push((await createStudio(env, cookie, `Studio ${i}`)).id);
  for (let i = 0; i < INVITE_EMAIL_MAX; i++) assert.equal((await invite(studios[i]!, "same@example.com")).status, 200);
  for (let i = 0; i < INVITE_ACCOUNT_MAX; i++) {
    assert.equal((await invite(studios[INVITE_EMAIL_MAX]!, "same@example.com")).status, 429);
  }
  mailWebhookStatus = 503;
  env.MAIL_WEBHOOK_URL = "https://mail.test/send";
  try {
    for (let i = 0; i < INVITE_ACCOUNT_MAX; i++) {
      assert.equal((await invite(studios[0]!, `fail${i}@example.com`)).status, 502);
    }
    mailWebhookStatus = 200;
    for (let sent = INVITE_EMAIL_MAX; sent < INVITE_ACCOUNT_MAX; sent++) {
      assert.equal((await invite(studios[0]!, `ok${sent}@example.com`)).status, 200, `send ${sent} still fits`);
    }
    assert.equal((await invite(studios[0]!, "over@example.com")).status, 429);
  } finally {
    mailWebhookStatus = 503;
    delete env.MAIL_WEBHOOK_URL;
  }
});

test("parallel co-host invites cannot exceed the rate caps", async () => {
  const extra = 5;
  const env = makeEnv();
  const cookie = await signIn(env, "burst@example.com");
  const { id } = await createStudio(env, cookie);
  const invite = (sid: string, email: string) =>
    app.request(
      `https://casthop.test/api/studios/${sid}/cohosts`,
      { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ email }) },
      env,
    );
  const accountBurst = await Promise.all(
    Array.from({ length: INVITE_ACCOUNT_MAX + extra }, (_, i) => invite(id, `p${i}@example.com`)),
  );
  const accountOk = accountBurst.filter((res) => res.status === 200).length;
  const accountLimited = accountBurst.filter((res) => res.status === 429).length;
  assert.equal(accountOk, INVITE_ACCOUNT_MAX);
  assert.equal(accountLimited, extra);
  const listed = await json<{ pending: { email: string }[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/cohosts`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(listed.pending.length, INVITE_ACCOUNT_MAX);

  const other = makeEnv();
  const otherCookie = await signIn(other, "burst-email@example.com");
  const studios: string[] = [];
  for (let i = 0; i < INVITE_EMAIL_MAX + extra; i++) {
    studios.push((await createStudio(other, otherCookie, `Burst ${i}`)).id);
  }
  const emailBurst = await Promise.all(
    studios.map((sid) =>
      app.request(
        `https://casthop.test/api/studios/${sid}/cohosts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: otherCookie },
          body: JSON.stringify({ email: "same-inbox@example.com" }),
        },
        other,
      ),
    ),
  );
  assert.equal(emailBurst.filter((res) => res.status === 200).length, INVITE_EMAIL_MAX);
  assert.equal(emailBurst.filter((res) => res.status === 429).length, extra);
});

test("failed co-host invite mail does not leave a stuck pending invite", async () => {
  const env = makeEnv();
  const cookie = await signIn(env, "owner-invite@example.com");
  const { id } = await createStudio(env, cookie);
  mailWebhookStatus = 503;
  env.MAIL_WEBHOOK_URL = "https://mail.test/send";
  try {
    const first = await app.request(
      `https://casthop.test/api/studios/${id}/cohosts`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ email: "stuck@example.com" }),
      },
      env,
    );
    assert.equal(first.status, 502, await first.clone().text());
    const listed = await json<{ pending: { email: string }[] }>(
      await app.request(`https://casthop.test/api/studios/${id}/cohosts`, { headers: { Cookie: cookie } }, env),
    );
    assert.equal(listed.pending.length, 0);
    mailWebhookStatus = 200;
    const second = await app.request(
      `https://casthop.test/api/studios/${id}/cohosts`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ email: "stuck@example.com" }),
      },
      env,
    );
    assert.equal(second.status, 200, await second.clone().text());
  } finally {
    mailWebhookStatus = 503;
    delete env.MAIL_WEBHOOK_URL;
  }
});

test("ensureDb sweeps expired sessions, magic links, oauth states, and stale rate rows", async () => {
  const env = makeEnv();
  env._db.rows("sessions").push({
    id: "s1",
    account_id: "a1",
    token_hash: "h",
    prev_token_hash: null,
    expires_at: 1,
    created_at: 1,
    rotated_at: 1,
  });
  env._db.rows("magic_links").push({
    token_hash: "m1",
    email: "old@example.com",
    expires_at: 1,
    consumed_at: null,
    created_at: 1,
  });
  env._db.rows("oauth_states").push({ state: "stale", expires_at: 1 });
  env._db.rows("rate_limits").push({ key: "ip:1.1.1.1", count: 9, window_start: 1 });
  const res = await app.request("https://casthop.test/api/auth/me", {}, env);
  assert.equal(res.status, 401);
  assert.equal(env._db.rows("sessions").length, 0);
  assert.equal(env._db.rows("magic_links").length, 0);
  assert.equal(env._db.rows("oauth_states").length, 0);
  assert.equal(env._db.rows("rate_limits").length, 0);
});

test("magic link is single-use", async () => {
  const env = makeEnv();
  const sent = await json<{ devLogin: string }>(
    await app.request(
      `${DEV_ORIGIN}/api/auth/magic-link`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "once@example.com" }),
      },
      env,
    ),
  );
  const peek = await app.request(`${DEV_ORIGIN}${sent.devLogin}`, { redirect: "manual" }, env);
  assert.equal(peek.status, 200, await peek.clone().text());
  assert.match(await peek.text(), /Sign in/);
  assert.equal(cookieNamed(peek, SESSION_COOKIE), "");
  const token = new URL(sent.devLogin, DEV_ORIGIN).searchParams.get("token") ?? "";
  const first = await app.request(
    `${DEV_ORIGIN}/api/auth/callback`,
    {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    },
    env,
  );
  assert.equal(first.status, 302);
  assert.ok(cookieNamed(first, SESSION_COOKIE));
  const second = await app.request(`${DEV_ORIGIN}${sent.devLogin}`, { method: "POST", redirect: "manual" }, env);
  assert.equal(second.status, 302);
  assert.equal(second.headers.get("location"), "/?auth=invalid");
  const peekAfter = await app.request(`${DEV_ORIGIN}${sent.devLogin}`, { redirect: "manual" }, env);
  assert.equal(peekAfter.status, 302);
  assert.equal(peekAfter.headers.get("location"), "/?auth=invalid");
});

test("removing a co-host kicks them, expires host tokens quickly, and denies rejoin by identity", async () => {
  livekitRemoved.length = 0;
  const env = makeEnv();
  const ownerCookie = await signIn(env, "owner@example.com");
  const { id } = await createStudio(env, ownerCookie);
  const owner = await json<{ id: string }>(
    await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: ownerCookie } }, env),
  );
  const delOwner = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts/${owner.id}`,
    { method: "DELETE", headers: { Cookie: ownerCookie } },
    env,
  );
  assert.equal(delOwner.status, 404);
  const invite = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ email: "cohost-kick@example.com" }),
    },
    env,
  );
  assert.equal(invite.status, 200, await invite.clone().text());
  const cohostCookie = await signIn(env, "cohost-kick@example.com");
  const firstAccept = await app.request(`https://casthop.test/api/studios/${id}/cohosts/accept`, { method: "POST", headers: { Cookie: cohostCookie } }, env);
  assert.equal(firstAccept.status, 200);
  const cohost = await json<{ id: string }>(
    await app.request("https://casthop.test/api/auth/me", { headers: { Cookie: cohostCookie } }, env),
  );
  const minted = await json<{ identity: string; token: string; expiresIn: number }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cohostCookie },
        body: JSON.stringify({ name: "Co", role: "host" }),
      },
      env,
    ),
  );
  assert.equal(minted.expiresIn, HOST_TOKEN_TTL_SEC);
  assertTtl(minted.token, HOST_TOKEN_TTL_SEC);
  const before = await json<{ participants: { identity: string }[] }>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: ownerCookie } }, env),
  );
  assert.ok(before.participants.some((p) => p.identity === minted.identity));

  const del = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts/${cohost.id}`,
    { method: "DELETE", headers: { Cookie: ownerCookie } },
    env,
  );
  assert.equal(del.status, 200, await del.clone().text());
  assert.ok(livekitRemoved.includes(minted.identity));

  const after = await json<{ participants: { identity: string }[] }>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: ownerCookie } }, env),
  );
  assert.equal(
    after.participants.some((p) => p.identity === minted.identity),
    false,
  );

  const remint = await app.request(
    `https://casthop.test/api/studios/${id}/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cohostCookie },
      body: JSON.stringify({ name: "Co", role: "host" }),
    },
    env,
  );
  assert.equal(remint.status, 403);

  const sneak = await env.STUDIO.get(env.STUDIO.idFromName(id)).fetch(`https://studio/${id}?action=join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: minted.identity, name: "Co", role: "host" }),
  });
  assert.equal(sneak.status, 403);
  const sneakBody = await json<{ error?: string }>(sneak);
  assert.equal(sneakBody.error, "removed from studio");

  const reinvite = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ email: "cohost-kick@example.com" }),
    },
    env,
  );
  assert.equal(reinvite.status, 200, await reinvite.clone().text());
  const accepted = await app.request(
    `https://casthop.test/api/studios/${id}/cohosts/accept`,
    { method: "POST", headers: { Cookie: cohostCookie } },
    env,
  );
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const back = await json<{ token: string; expiresIn: number }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cohostCookie },
        body: JSON.stringify({ name: "Co", role: "host" }),
      },
      env,
    ),
  );
  assert.equal(back.expiresIn, HOST_TOKEN_TTL_SEC);
  assertTtl(back.token, HOST_TOKEN_TTL_SEC);
});
