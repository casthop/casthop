import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { StudioDurableObject } from "../worker/index.ts";
import { DEV_API_KEY, DEV_API_SECRET, publicState, sha256hex } from "../worker/security.ts";
import {
  defaultHoldScreens,
  formatCountdown,
  HOLD_MEDIA_AUDIO_TRACK_NAME,
  HOLD_MEDIA_TRACK_NAME,
  holdScreenView,
  isHoldMediaName,
  parseHoldScreenPatch,
  remainingMs,
  shouldAttachProgramAudio,
  shouldAutoSwitchToStage,
  shouldComposeVideoTrack,
} from "../worker/hold-screen.ts";
import { HOLD_IMAGE_MAX_BYTES, HOLD_MEDIA_MAX_BYTES, holdMediaKind, validateHoldMedia } from "../src/lib/hold-media.ts";
import { orderedComposeIds } from "../src/lib/compose-sources.ts";
import type { Env, PublicStudio, StudioState } from "../worker/types.ts";

const HOST_KEY = "host-key-for-hold-screen";
const NOW = 1_700_000_000_000;

test("remainingMs is zero at and after the deadline, and null without a target", () => {
  assert.equal(remainingMs(NOW, null), null);
  assert.equal(remainingMs(NOW, NOW + 5_500), 5_500);
  assert.equal(remainingMs(NOW, NOW), 0);
  assert.equal(remainingMs(NOW, NOW - 1), 0);
});

test("formatCountdown uses m:ss and h:mm:ss", () => {
  assert.equal(formatCountdown(0), "0:00");
  assert.equal(formatCountdown(1_000), "0:01");
  assert.equal(formatCountdown(65_000), "1:05");
  assert.equal(formatCountdown(3_600_000), "1:00:00");
  assert.equal(formatCountdown(3_726_000), "1:02:06");
});

test("auto-switch only fires when Starting soon was armed with a future deadline", () => {
  const base = defaultHoldScreens();
  const future = parseHoldScreenPatch(
    { kind: "starting", autoSwitch: true, countdownTo: NOW + 60_000 },
    base,
    NOW,
  );
  assert.equal(future?.countdownArmed, true);
  const view = holdScreenView(future);
  assert.equal(shouldAutoSwitchToStage(view, NOW), false);
  assert.equal(shouldAutoSwitchToStage(view, NOW + 60_000), true);

  const past = parseHoldScreenPatch(
    { kind: "starting", autoSwitch: true, countdownTo: NOW - 1_000 },
    base,
    NOW,
  );
  assert.equal(past?.countdownArmed, false);
  assert.equal(shouldAutoSwitchToStage(holdScreenView(past), NOW), false);

  const kept = parseHoldScreenPatch({ title: "Soon" }, future!, NOW + 60_000);
  assert.equal(kept?.countdownArmed, true);
  assert.equal(shouldAutoSwitchToStage(holdScreenView(kept), NOW + 60_000), true);
});

test("parseHoldScreenPatch rejects junk and keeps titles when turning a screen off", () => {
  const cur = defaultHoldScreens();
  assert.equal(parseHoldScreenPatch({}, cur, NOW), null);
  assert.equal(parseHoldScreenPatch({ kind: "intermission" }, cur, NOW), null);
  assert.equal(parseHoldScreenPatch({ title: "Hi" }, cur, NOW), null);
  const named = parseHoldScreenPatch({ kind: "brb", title: "  Back in 5  " }, cur, NOW);
  assert.equal(named?.active, "brb");
  assert.equal(named?.titles.brb, "Back in 5");
  const off = parseHoldScreenPatch({ kind: null }, named!, NOW);
  assert.equal(off?.active, null);
  assert.equal(off?.titles.brb, "Back in 5");
  const saved = parseHoldScreenPatch({ kind: "thanks", title: "Bye", saveOnly: true }, named!, NOW);
  assert.equal(saved?.active, "brb");
  assert.equal(saved?.titles.thanks, "Bye");
});

test("camera and mic audio are off the program mix while a hold screen is up", () => {
  assert.equal(shouldAttachProgramAudio({ holdActive: false, kind: "audio", name: "mic" }), true);
  assert.equal(shouldAttachProgramAudio({ holdActive: true, kind: "audio", name: "mic" }), false);
  assert.equal(shouldAttachProgramAudio({ holdActive: true, kind: "audio", name: "talkback" }), false);
  assert.equal(shouldAttachProgramAudio({ holdActive: true, kind: "audio", name: HOLD_MEDIA_AUDIO_TRACK_NAME }), true);
  assert.equal(shouldAttachProgramAudio({ holdActive: false, kind: "audio", name: HOLD_MEDIA_AUDIO_TRACK_NAME }), false);
  assert.equal(shouldComposeVideoTrack({ holdActive: true, kind: "video", name: "camera" }), false);
  assert.equal(shouldComposeVideoTrack({ holdActive: true, kind: "video", name: HOLD_MEDIA_TRACK_NAME }), true);
  assert.equal(shouldComposeVideoTrack({ holdActive: false, kind: "video", name: HOLD_MEDIA_TRACK_NAME }), false);
  assert.equal(isHoldMediaName(HOLD_MEDIA_TRACK_NAME), true);
  assert.equal(isHoldMediaName("mic"), false);
});

test("orderedComposeIds skips hold-media tiles", () => {
  assert.deepEqual(
    orderedComposeIds(["cam", "hold", "main"], (id) => (id === "hold" ? "hold" : id === "main" ? "main" : "cam")),
    ["main", "cam"],
  );
});

test("validateHoldMedia accepts stills and looping video, rejects the rest", () => {
  assert.equal(holdMediaKind({ name: "bg.png", type: "image/png" }), "image");
  assert.equal(holdMediaKind({ name: "loop.webm", type: "video/webm" }), "video");
  assert.equal(validateHoldMedia({ name: "bg.jpg", type: "image/jpeg", size: 2048 }), null);
  assert.equal(validateHoldMedia({ name: "loop.mp4", type: "video/mp4", size: 2048 }), null);
  assert.equal(validateHoldMedia({ name: "notes.txt", type: "text/plain", size: 12 }), "type");
  assert.equal(validateHoldMedia({ name: "empty.png", type: "image/png", size: 0 }), "empty");
  assert.equal(validateHoldMedia({ name: "huge.png", type: "image/png", size: HOLD_IMAGE_MAX_BYTES + 1 }), "size");
  assert.equal(validateHoldMedia({ name: "huge.mp4", type: "video/mp4", size: HOLD_MEDIA_MAX_BYTES + 1 }), "size");
});

test("publicState includes hold screens for guests", () => {
  const screens = parseHoldScreenPatch({ kind: "thanks", title: "Good night" }, defaultHoldScreens(), NOW);
  const pub = publicState(
    {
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
      holdScreens: screens ?? undefined,
    },
    { includeUrls: false },
  );
  assert.equal(pub.holdScreens.active, "thanks");
  assert.equal(pub.holdScreens.titles.thanks, "Good night");
});

test("egress template mutes cameras and mics on a hold screen", () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/pages/EgressTemplate.tsx"), "utf8");
  assert.match(src, /shouldAttachProgramAudio/);
  assert.match(src, /shouldComposeVideoTrack/);
  assert.match(src, /holdActive/);
  assert.match(src, /el\.muted = false/);
  assert.doesNotMatch(src, /wantLive:\s*false/);
});

function setup() {
  const store = new Map<string, unknown>();
  const ctx = {
    storage: {
      get: async (key: string | string[]) =>
        Array.isArray(key) ? new Map(key.filter((k) => store.has(k)).map((k) => [k, store.get(k)])) : store.get(key),
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        const entries = typeof key === "string" ? { [key]: value } : key;
        for (const [k, v] of Object.entries(entries)) store.set(k, v);
      },
      setAlarm: async () => undefined,
      getAlarm: async () => null,
      deleteAlarm: async () => undefined,
    },
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
  } as unknown as DurableObjectState;
  const env = {
    LIVEKIT_API_KEY: DEV_API_KEY,
    LIVEKIT_API_SECRET: DEV_API_SECRET,
    LIVEKIT_HTTP_URL: "http://127.0.0.1:7880",
    PUBLIC_LIVEKIT_URL: "ws://127.0.0.1:7880",
    CASTHOP_ALLOW_DEV_KEYS: "1",
  } as Env;
  return { room: new StudioDurableObject(ctx, env), store };
}

async function call(room: StudioDurableObject, action: string, body: Record<string, unknown>, method = "POST") {
  return room.fetch(
    new Request(`https://do.test/?action=${action}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

test("host can switch hold screens on and off; guests cannot", async () => {
  const { room } = setup();
  await call(room, "create", { id: "s1", title: "t", hostKeyHash: await sha256hex(HOST_KEY) }, "PUT");
  assert.equal((await call(room, "hold-screen", { kind: "starting" })).status, 403);
  const on = await call(room, "hold-screen", { hostKey: HOST_KEY, kind: "starting" });
  assert.equal(on.status, 200);
  const shown = (await on.json()) as PublicStudio;
  assert.equal(shown.holdScreens.active, "starting");
  assert.equal(shown.live, false);
  assert.equal(shown.livePhase, "idle");
  const off = await call(room, "hold-screen", { hostKey: HOST_KEY, kind: null });
  assert.equal(((await off.json()) as PublicStudio).holdScreens.active, null);
});

test("armed countdown auto-switches to the stage on the durable object alarm", async () => {
  const { room, store } = setup();
  await call(room, "create", { id: "s1", title: "t", hostKeyHash: await sha256hex(HOST_KEY) }, "PUT");
  const start = await call(room, "hold-screen", {
    hostKey: HOST_KEY,
    kind: "starting",
    autoSwitch: true,
    countdownTo: Date.now() + 60_000,
  });
  assert.equal(start.status, 200);
  const raw = store.get("state") as StudioState;
  assert.equal(raw.holdScreens?.countdownArmed, true);
  raw.holdScreens = { ...raw.holdScreens!, countdownTo: Date.now() - 10 };
  await room.alarm();
  const after = store.get("state") as StudioState;
  assert.equal(after.holdScreens?.active, null);
  assert.equal(after.holdScreens?.countdownArmed, false);
});
