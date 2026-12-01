import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { app, StudioDurableObject } from "../worker/index.ts";
import { DEV_API_KEY, DEV_API_SECRET, SESSION_COOKIE } from "../worker/security.ts";
import {
  applyPollVotes,
  parsePollCreate,
  parseVote,
  startNewPoll,
  voterKey,
  writePollCsv,
} from "../worker/polls.ts";
import type { ChatMessage, Env, PublicPoll, PublicStudio, StudioState } from "../worker/types.ts";
import type { PlatformMessage } from "../worker/chat-platforms.ts";
import { FakeD1 } from "./fake-d1.ts";
import { FakeR2 } from "./fake-r2.ts";

const YT = "rtmp://127.0.0.1:1935/live/super-secret-youtube-key";
const LI = "rtmp://127.0.0.1:1935/live/super-secret-linkedin-key";
const X = "rtmp://127.0.0.1:1935/live/super-secret-x-key";
const realFetch = globalThis.fetch;

function emptyState(): StudioState {
  return {
    id: "s1",
    title: "Weekly",
    hostKeyHash: "hash",
    layout: "side",
    live: false,
    liveStartedAt: null,
    wantLive: false,
    liveError: null,
    egressRetryCount: 0,
    egressRetryAt: null,
    emptySince: null,
    egressId: null,
    recordingPath: null,
    separateRecordings: false,
    isoSessionId: null,
    isoTracks: [],
    bannerTitle: "Weekly",
    bannerSubtitle: "live",
    destinations: [],
    participants: [],
    chat: [],
    createdAt: 1,
  };
}

function voteMsg(partial: Partial<ChatMessage> & Pick<ChatMessage, "from" | "text" | "source">): ChatMessage {
  return {
    id: partial.id ?? `${partial.source}:${partial.from}:${partial.text}`,
    name: partial.name ?? "Viewer",
    at: partial.at ?? 2_000,
    ...partial,
  };
}

test("parseVote reads 1–5 and ignores other chat", () => {
  assert.equal(parseVote("1", 3), 0);
  assert.equal(parseVote("  2. thanks", 3), 1);
  assert.equal(parseVote("#3", 3), 2);
  assert.equal(parseVote("4)", 5), 3);
  assert.equal(parseVote("10", 5), null);
  assert.equal(parseVote("3", 2), null);
  assert.equal(parseVote("hello", 3), null);
  assert.equal(parseVote("option 1", 3), null);
});

test("parsePollCreate keeps 2 to 5 unique labels", () => {
  assert.equal(parsePollCreate({ question: " ", options: ["A", "B"] }), null);
  assert.equal(parsePollCreate({ question: "Q", options: ["A"] }), null);
  const ok = parsePollCreate({ question: "  Q  ", options: ["A", "a", "B", "C", "D", "E", "F"] });
  assert.deepEqual(ok, { question: "Q", options: ["A", "B", "C", "D", "E"] });
});

test("applyPollVotes counts one vote per viewer per platform and last vote wins", () => {
  const state = emptyState();
  startNewPoll(state, { question: "Lunch?", options: ["Pizza", "Salad", "Soup"] }, 1_000);
  applyPollVotes(state, [
    voteMsg({ from: "yt:1", source: "youtube", text: "1" }),
    voteMsg({ from: "yt:1", source: "youtube", text: "2" }),
    voteMsg({ from: "twitch:1", source: "twitch", text: "2" }),
    voteMsg({ from: "kick:9", source: "kick", text: "3" }),
    voteMsg({ from: "g-ada", source: "studio", text: "1" }),
    voteMsg({ from: "yt:1", source: "youtube", text: "not a vote" }),
  ]);
  assert.equal(state.poll?.options[0]?.votes, 1);
  assert.equal(state.poll?.options[1]?.votes, 2);
  assert.equal(state.poll?.options[2]?.votes, 1);
  assert.equal(state.poll?.total, 4);
  assert.equal(state.pollVotes?.[voterKey("youtube", "yt:1")], 1);
});

test("votes before the poll starts and from other sites are ignored", () => {
  const state = emptyState();
  startNewPoll(state, { question: "Q", options: ["A", "B"] }, 5_000);
  applyPollVotes(state, [
    voteMsg({ from: "yt:1", source: "youtube", text: "1", at: 4_000 }),
    voteMsg({ from: "li:1", source: "linkedin", text: "1", at: 6_000 }),
  ]);
  assert.equal(state.poll?.total, 0);
});

test("writePollCsv includes options and percents", () => {
  const poll: PublicPoll = {
    id: "p1",
    question: "A, or \"B\"?",
    options: [
      { label: "Yes", votes: 1 },
      { label: "No", votes: 1 },
    ],
    status: "closed",
    showOnStream: false,
    startedAt: Date.parse("2026-01-02T00:00:00.000Z"),
    endedAt: Date.parse("2026-01-02T00:01:00.000Z"),
    total: 2,
  };
  const csv = writePollCsv(poll);
  assert.match(csv, /^question,option,label,votes,percent,status,started_at,ended_at\n/);
  assert.match(csv, /"A, or ""B""\?",1,Yes,1,50,closed,/);
  assert.match(csv, /,2,No,1,50,closed,/);
});

function fakeCtx(): DurableObjectState {
  const store = new Map<string, unknown>();
  return {
    storage: {
      get: async (key: string) => store.get(key),
      put: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      setAlarm: async () => undefined,
      getAlarm: async () => null,
      deleteAlarm: async () => undefined,
    },
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
  } as unknown as DurableObjectState;
}

function makeEnv(): { env: Env; rooms: Map<string, StudioDurableObject> } {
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
  return { env, rooms };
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

async function signIn(env: Env, email = "ada@example.com"): Promise<string> {
  const sent = await app.request(
    "https://127.0.0.1/api/auth/magic-link",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) },
    env,
  );
  assert.equal(sent.status, 200, await sent.clone().text());
  const body = await json<{ devLogin?: string }>(sent);
  const login = await app.request(`https://127.0.0.1${body.devLogin}`, { method: "POST", redirect: "manual" }, env);
  assert.equal(login.status, 302);
  return cookieNamed(login, SESSION_COOKIE);
}

async function createStudio(env: Env, cookie: string) {
  const res = await app.request(
    "https://casthop.test/api/studios",
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ title: "Weekly" }) },
    env,
  );
  assert.equal(res.status, 200, await res.clone().text());
  return json<{ id: string }>(res);
}

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("StartRoomCompositeEgress")) {
      return new Response(JSON.stringify({ egress_id: "eg_test" }), { status: 200 });
    }
    if (url.includes("StopEgress") || url.includes("ListEgress") || url.includes("ListParticipants")) {
      return new Response("{}", { status: 200 });
    }
    return realFetch(input as RequestInfo, undefined);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

test("host starts, shows, hides, and ends a poll; studio chat votes count once", async () => {
  const { env } = makeEnv();
  const cookie = await signIn(env);
  const { id } = await createStudio(env, cookie);
  const headers = { "Content-Type": "application/json", Cookie: cookie };

  const bad = await app.request(
    `https://casthop.test/api/studios/${id}/polls`,
    { method: "POST", headers, body: JSON.stringify({ question: "Q", options: ["Only"] }) },
    env,
  );
  assert.equal(bad.status, 400);

  const started = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/polls`,
      { method: "POST", headers, body: JSON.stringify({ question: "Pizza or salad?", options: ["Pizza", "Salad"] }) },
      env,
    ),
  );
  assert.equal(started.poll?.status, "open");
  assert.equal(started.poll?.showOnStream, false);
  assert.equal(started.poll?.options.length, 2);
  const pollId = started.poll?.id ?? "";
  assert.ok(pollId);

  const guest = await json<{ identity: string; guestSecret: string }>(
    await app.request(
      `https://casthop.test/api/studios/${id}/token`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ada", role: "guest" }) },
      env,
    ),
  );
  const vote = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: guest.identity, guestSecret: guest.guestSecret, text: "1" }),
      },
      env,
    ),
  );
  assert.equal(vote.poll?.options[0]?.votes, 1);
  assert.equal(vote.poll?.total, 1);

  const again = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: guest.identity, guestSecret: guest.guestSecret, text: "2" }),
      },
      env,
    ),
  );
  assert.equal(again.poll?.options[0]?.votes, 0);
  assert.equal(again.poll?.options[1]?.votes, 1);
  assert.equal(again.poll?.total, 1);
  assert.equal(JSON.stringify(again).includes("pollVotes"), false);

  const shown = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/polls/${pollId}`,
      { method: "POST", headers, body: JSON.stringify({ show: true }) },
      env,
    ),
  );
  assert.equal(shown.poll?.showOnStream, true);

  const hidden = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/polls/${pollId}`,
      { method: "POST", headers, body: JSON.stringify({ show: false }) },
      env,
    ),
  );
  assert.equal(hidden.poll?.showOnStream, false);

  const ended = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/polls/${pollId}`,
      { method: "POST", headers, body: JSON.stringify({ end: true }) },
      env,
    ),
  );
  assert.equal(ended.poll?.status, "closed");

  const late = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: guest.identity, guestSecret: guest.guestSecret, text: "1" }),
      },
      env,
    ),
  );
  assert.equal(late.poll?.total, 1);

  const listed = await json<{ polls: PublicPoll[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/polls`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(listed.polls.length, 1);
  assert.equal(listed.polls[0]?.id, pollId);

  const one = await json<{ poll: PublicPoll }>(
    await app.request(`https://casthop.test/api/studios/${id}/polls/${pollId}`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(one.poll.total, 1);

  const csv = await app.request(`https://casthop.test/api/studios/${id}/polls/${pollId}/csv`, { headers: { Cookie: cookie } }, env);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") ?? "", /csv/);
  const body = await csv.text();
  assert.match(body, /Pizza or salad\?/);
  assert.match(body, /Salad,1,/);

  const rec = await json<{ polls: PublicPoll[] }>(
    await app.request(`https://casthop.test/api/studios/${id}/recordings`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(rec.polls.some((p) => p.id === pollId), true);
});

test("Twitch and Kick chat votes land with studio chat, one per platform", async () => {
  const { env, rooms } = makeEnv();
  const cookie = await signIn(env);
  const { id } = await createStudio(env, cookie);
  const started = await json<PublicStudio>(
    await app.request(
      `https://casthop.test/api/studios/${id}/polls`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ question: "A or B?", options: ["A", "B"] }),
      },
      env,
    ),
  );
  assert.equal(started.poll?.status, "open");

  const live = await app.request(
    `https://casthop.test/api/studios/${id}/live`,
    { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ live: true }) },
    env,
  );
  assert.equal(live.status, 200, await live.clone().text());

  const room = rooms.get(id);
  assert.ok(room);
  const twitch: PlatformMessage = { id: "twitch:m1", from: "twitch:bob", name: "bob", text: "1", at: Date.now(), source: "twitch" };
  const kick: PlatformMessage = { id: "kick:m1", from: "kick:9", name: "kay", text: "2", at: Date.now(), source: "kick" };
  const twitchAgain: PlatformMessage = { id: "twitch:m2", from: "twitch:bob", name: "bob", text: "2", at: Date.now(), source: "twitch" };
  room["bufferPlatformMessages"]([twitch, kick, twitchAgain]);
  await room["flushPlatformMessages"]();

  const after = await json<PublicStudio>(
    await app.request(`https://casthop.test/api/studios/${id}`, { headers: { Cookie: cookie } }, env),
  );
  assert.equal(after.poll?.options[0]?.votes, 0);
  assert.equal(after.poll?.options[1]?.votes, 2);
  assert.equal(after.poll?.total, 2);
});
