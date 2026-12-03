import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { StudioDurableObject } from "../worker/index.ts";
import { DEV_API_KEY, DEV_API_SECRET, publicState, sha256hex } from "../worker/security.ts";
import {
  DEFAULT_SCREEN_SHARE_AUDIO,
  parseScreenShareAudio,
  screenShareAudioOf,
  screenShareGain,
} from "../worker/screen-share-audio.ts";
import { applyScreenShareMix } from "../src/lib/screen-share-audio.ts";
import { shouldAttachProgramAudio } from "../worker/hold-screen.ts";
import { isProgramAudioTrack } from "../src/lib/talkback.ts";
import type { Env, PublicStudio, StudioState } from "../worker/types.ts";

const HOST_KEY = "host-key-for-screen-audio";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("screenShareGain clamps, and mute is silence", () => {
  assert.equal(screenShareGain(1, false), 1);
  assert.equal(screenShareGain(0.4, false), 0.4);
  assert.equal(screenShareGain(0.4, true), 0);
  assert.equal(screenShareGain(-1, false), 0);
  assert.equal(screenShareGain(2, false), 1);
  assert.equal(screenShareGain(Number.NaN, false), 1);
});

test("parseScreenShareAudio accepts volume and mute, rejects junk", () => {
  const cur = screenShareAudioOf(null);
  assert.deepEqual(cur, DEFAULT_SCREEN_SHARE_AUDIO);
  assert.equal(parseScreenShareAudio({}, cur), null);
  assert.equal(parseScreenShareAudio({ volume: "1" }, cur), null);
  assert.equal(parseScreenShareAudio({ muted: "yes" }, cur), null);
  assert.deepEqual(parseScreenShareAudio({ volume: 0.25 }, cur), { volume: 0.25, muted: false });
  assert.deepEqual(parseScreenShareAudio({ muted: true }, cur), { volume: 1, muted: true });
  assert.deepEqual(parseScreenShareAudio({ volume: 3, muted: true }, cur), { volume: 1, muted: true });
});

test("screen share audio is program audio unless a hold screen is up", () => {
  assert.equal(isProgramAudioTrack({ kind: "audio", name: "", source: "screen_share_audio" }), true);
  assert.equal(shouldAttachProgramAudio({ holdActive: false, kind: "audio", name: "" }), true);
  assert.equal(shouldAttachProgramAudio({ holdActive: true, kind: "audio", name: "" }), false);
});

test("publicState always includes a screen share mix", () => {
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
    },
    { includeUrls: false },
  );
  assert.deepEqual(pub.screenShareAudio, { volume: 1, muted: false });
});

test("studio asks the browser for unprocessed tab/system audio", () => {
  const studio = readFileSync(join(root, "src/pages/Studio.tsx"), "utf8");
  const lib = readFileSync(join(root, "src/lib/screen-share-audio.ts"), "utf8");
  assert.match(studio, /setScreenShareEnabled\(true, SCREEN_SHARE_CAPTURE, SCREEN_SHARE_AUDIO_PUBLISH\)/);
  assert.match(lib, /echoCancellation:\s*false/);
  assert.match(lib, /noiseSuppression:\s*false/);
  assert.match(lib, /autoGainControl:\s*false/);
  assert.match(lib, /restrictOwnAudio:\s*true/);
  assert.match(lib, /systemAudio:\s*"include"/);
  assert.match(lib, /dtx:\s*false/);
  assert.match(lib, /contentHint = "music"/);
  assert.match(studio, /tapScreenShareGain/);
  assert.match(studio, /replaceTrack\(tapped\.track, \{ userProvidedTrack: true \}\)/);
  assert.match(studio, /tapScreenShareGain\(raw, 1\)/);
  assert.match(studio, /applyScreenShareMix/);
  assert.match(studio, /shareAudioHint/);
  assert.match(studio, /share-audio-fader/);
  assert.doesNotMatch(studio, /setScreenShareEnabled\(true\);/);
});

test("applyScreenShareMix gains only ScreenShareAudio", () => {
  const el = { volume: 1, muted: false } as HTMLAudioElement;
  applyScreenShareMix(el, "microphone", { volume: 0.2, muted: true });
  assert.equal(el.volume, 1);
  assert.equal(el.muted, false);
  applyScreenShareMix(el, "screen_share_audio", { volume: 0.2, muted: true });
  assert.equal(el.volume, 0);
  assert.equal(el.muted, true);
  applyScreenShareMix(el, "screen_share_audio", { volume: 0.4, muted: false });
  assert.equal(el.volume, 0.4);
  assert.equal(el.muted, false);
});

test("egress template still attaches program audio, including screen share", () => {
  const src = readFileSync(join(root, "src/pages/EgressTemplate.tsx"), "utf8");
  assert.match(src, /ScreenShareAudio/);
  assert.match(src, /shouldAttachProgramAudio/);
  assert.match(src, /applyScreenShareMix/);
  assert.match(src, /screenShareAudioOf\(s\.screenShareAudio\)/);
  assert.match(src, /applyShareMixToAttached/);
  assert.match(src, /liveBuffer\?\.addAudio\(el\)/);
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

test("host can set shared sound volume and mute; guests cannot", async () => {
  const { room, store } = setup();
  await call(room, "create", { id: "s1", title: "t", hostKeyHash: await sha256hex(HOST_KEY) }, "PUT");
  assert.equal((await call(room, "screen-share-audio", { volume: 0.2 })).status, 403);
  const ok = await call(room, "screen-share-audio", { hostKey: HOST_KEY, volume: 0.2, muted: true });
  assert.equal(ok.status, 200);
  const shown = (await ok.json()) as PublicStudio;
  assert.equal(shown.screenShareAudio.volume, 0.2);
  assert.equal(shown.screenShareAudio.muted, true);
  const raw = store.get("state") as StudioState;
  assert.equal(raw.screenShareAudio?.volume, 0.2);
  const bad = await call(room, "screen-share-audio", { hostKey: HOST_KEY, volume: "loud" });
  assert.equal(bad.status, 400);
});
