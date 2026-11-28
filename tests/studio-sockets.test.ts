import assert from "node:assert/strict";
import { test } from "node:test";
import { StudioDurableObject } from "../worker/index.ts";
import { asChatText, asName, DEV_API_KEY, DEV_API_SECRET, MAX_STUDIO_GUEST_SOCKETS_PER_IP, MAX_STUDIO_SOCKETS, MAX_STUDIO_SOCKETS_PER_IDENTITY, MAX_STUDIO_SOCKETS_PER_IP, STUDIO_WS_ID_HEADER, STUDIO_WS_IP_HEADER, STUDIO_WS_PROTOCOL, guestSocketCredentials, guestSocketProtocols, sha256hex } from "../worker/security.ts";
import type { Env, PublicStudio } from "../worker/types.ts";

if (typeof globalThis.WebSocketPair === "undefined") {
  (globalThis as unknown as { WebSocketPair: new () => { 0: unknown; 1: { send: (data: string) => void } } }).WebSocketPair =
    class {
      0 = {};
      1 = { send: () => undefined };
    };
}

const env = {
  LIVEKIT_API_KEY: DEV_API_KEY,
  LIVEKIT_API_SECRET: DEV_API_SECRET,
  LIVEKIT_HTTP_URL: "http://127.0.0.1:7880",
  PUBLIC_LIVEKIT_URL: "ws://127.0.0.1:7880",
  CASTHOP_ALLOW_DEV_KEYS: "1",
} as Env;

function ctxWithSockets(
  open: number,
  perTag: Record<string, number> = {},
): { ctx: DurableObjectState; accepted: () => number } {
  const store = new Map<string, unknown>();
  let accepted = 0;
  const ctx = {
    storage: {
      get: async (key: string) => structuredClone(store.get(key)),
      put: async (key: string, value: unknown) => {
        store.set(key, structuredClone(value));
      },
    },
    getWebSockets: (tag?: string) =>
      Array.from({ length: tag ? (perTag[tag] ?? 0) : open }, () => ({ send: () => undefined })),
    acceptWebSocket: () => {
      accepted += 1;
    },
  } as unknown as DurableObjectState;
  return { ctx, accepted: () => accepted };
}

const upgrade = (bucket?: string, who?: string, extra: Record<string, string> = {}) =>
  new Request("https://studio/room1", {
    headers: {
      Upgrade: "websocket",
      ...(bucket ? { [STUDIO_WS_IP_HEADER]: bucket } : {}),
      ...(who ? { [STUDIO_WS_ID_HEADER]: who } : {}),
      ...extra,
    },
  });

async function joinGuest(room: StudioDurableObject, identity: string): Promise<void> {
  const res = await room.fetch(
    new Request("https://studio/room1?action=join", {
      method: "POST",
      body: JSON.stringify({ identity, name: "Guest", role: "guest", source: "" }),
    }),
  );
  assert.equal(res.status, 200, await res.clone().text());
}

async function create(room: StudioDurableObject): Promise<void> {
  const hostKeyHash = await sha256hex("host-key");
  await room.fetch(
    new Request("https://studio/room1?action=create", { method: "PUT", body: JSON.stringify({ id: "room1", title: "T", hostKeyHash }) }),
  );
}

test("a socket upgrade to a studio that does not exist is refused, not kept", async () => {
  const { ctx, accepted } = ctxWithSockets(0);
  const room = new StudioDurableObject(ctx, env);
  const res = await room.fetch(upgrade());
  assert.equal(res.status, 404);
  assert.equal(accepted(), 0);
});

test("a studio stops accepting sockets at its cap", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS);
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const res = await room.fetch(upgrade());
  assert.equal(res.status, 503);
  assert.equal(accepted(), 0);
});

test("a studio caps sockets from one network below the room cap", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS_PER_IP, { "203.0.113.10": MAX_STUDIO_SOCKETS_PER_IP });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const res = await room.fetch(upgrade("203.0.113.10"));
  assert.equal(res.status, 429);
  assert.equal(accepted(), 0);
  const other = await room.fetch(upgrade("198.51.100.2"));
  assert.equal(other.status, 101);
  assert.equal(accepted(), 1);
});

test("the per-network cap does not apply when the client IP is unknown", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS_PER_IP, { local: MAX_STUDIO_SOCKETS_PER_IP });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const res = await room.fetch(upgrade("local"));
  assert.equal(res.status, 101);
  assert.equal(accepted(), 1);
});

test("guests behind one shared address are counted by guest, not by network", async () => {
  // The network already holds a full bucket of unauthenticated sockets, as an office behind one NAT would.
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS_PER_IP, { "203.0.113.10": MAX_STUDIO_SOCKETS_PER_IP });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  await joinGuest(room, "g-ada");
  await joinGuest(room, "g-bob");
  assert.equal((await room.fetch(upgrade("203.0.113.10"))).status, 429, "no credential: still the network cap");
  assert.equal((await room.fetch(upgrade("203.0.113.10", "guest:g-ada"))).status, 101);
  assert.equal((await room.fetch(upgrade("203.0.113.10", "guest:g-bob"))).status, 101);
  assert.equal(accepted(), 2);
});

test("guests from one network share a larger cap, so minting guests cannot fill the room", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_GUEST_SOCKETS_PER_IP, { "net:203.0.113.10": MAX_STUDIO_GUEST_SOCKETS_PER_IP });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  await joinGuest(room, "g-ada");
  assert.equal((await room.fetch(upgrade("203.0.113.10", "guest:g-ada"))).status, 429);
  assert.equal((await room.fetch(upgrade("198.51.100.2", "guest:g-ada"))).status, 101, "another network is not affected");
  assert.equal((await room.fetch(upgrade("203.0.113.10", "host:host"))).status, 101, "a signed-in host is not capped by network");
  assert.equal(accepted(), 2);
});

test("a host is counted by identity, not by network", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS_PER_IP, { "203.0.113.10": MAX_STUDIO_SOCKETS_PER_IP });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const res = await room.fetch(upgrade("203.0.113.10", "host:host"));
  assert.equal(res.status, 101);
  assert.equal(accepted(), 1);
});

test("one guest cannot go over the per-identity cap, even from a fresh network", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS_PER_IDENTITY, { "id:guest:g-ada": MAX_STUDIO_SOCKETS_PER_IDENTITY });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  await joinGuest(room, "g-ada");
  const res = await room.fetch(upgrade("198.51.100.2", "guest:g-ada"));
  assert.equal(res.status, 429);
  assert.equal(accepted(), 0);
  const host = await room.fetch(upgrade("198.51.100.2", "host:host"));
  assert.equal(host.status, 101, "another identity is not affected");
});

test("a guest identity that is not in the studio falls back to the network cap", async () => {
  const { ctx, accepted } = ctxWithSockets(MAX_STUDIO_SOCKETS_PER_IP, { "203.0.113.10": MAX_STUDIO_SOCKETS_PER_IP });
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const res = await room.fetch(upgrade("203.0.113.10", "guest:g-removed"));
  assert.equal(res.status, 429);
  assert.equal(accepted(), 0);
});

test("the studio answers a socket subprotocol only when the client offered it", async () => {
  const { ctx } = ctxWithSockets(0);
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const offered = await room.fetch(upgrade("203.0.113.10", undefined, { "Sec-WebSocket-Protocol": guestSocketProtocols("g-ada", "s3cret").join(", ") }));
  assert.equal(offered.status, 101);
  assert.equal(offered.headers.get("Sec-WebSocket-Protocol"), STUDIO_WS_PROTOCOL);
  const plain = await room.fetch(upgrade("203.0.113.10"));
  assert.equal(plain.headers.get("Sec-WebSocket-Protocol"), null);
});

test("guest socket credentials round-trip through the subprotocol header", () => {
  const header = guestSocketProtocols("g-ada", "abc_DEF-123").join(", ");
  assert.deepEqual(guestSocketCredentials(header), { identity: "g-ada", secret: "abc_DEF-123" });
  assert.equal(guestSocketCredentials(STUDIO_WS_PROTOCOL), null);
  assert.equal(guestSocketCredentials(null), null);
  assert.equal(guestSocketCredentials(`casthop.id.${"a".repeat(65)}, casthop.secret.x`), null);
});

test("chat text and names drop control characters", async () => {
  assert.equal(asChatText("\u0001".repeat(400)), "");
  assert.equal(asChatText("hi\u0000there\n"), "hi there");
  assert.equal(asName("\u0007Ada\u001b"), "Ada");
  assert.equal(asName("\u0001\u0002"), "Guest");

  const { ctx } = ctxWithSockets(0);
  const room = new StudioDurableObject(ctx, env);
  await create(room);
  const res = await room.fetch(
    new Request("https://studio/room1?action=chat", {
      method: "POST",
      body: JSON.stringify({ hostKey: "host-key", text: `${"\u0001".repeat(10)}hello` }),
    }),
  );
  assert.equal(res.status, 200, await res.clone().text());
  const state = (await res.json()) as PublicStudio;
  assert.equal(state.chat.at(-1)?.text, "hello");
});
