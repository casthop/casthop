import assert from "node:assert/strict";
import { test } from "node:test";
import {
  TALKBACK_TRACK_NAME,
  isProgramAudioTrack,
  isTalkbackName,
  muteTracks,
  pickIsoCameraAudio,
  programAudioTracks,
  restoreTracks,
  shouldHearTalkback,
  talkbackSubscribePermissions,
  talkbackHoldAborted,
} from "../src/lib/talkback.ts";
import { parseRoomTracks, webhookPublishedTrack } from "../worker/egress.ts";
import { enforceTalkbackTracks, GUEST_PUBLISH_SOURCES } from "../worker/livekit.ts";
import type { Env } from "../worker/types.ts";

test("talkback audio is not part of the program mix", () => {
  const tracks = [
    { kind: "audio", name: "mic" },
    { kind: "audio", name: TALKBACK_TRACK_NAME },
    { kind: "audio", name: "", source: "screen_share_audio" },
    { kind: "video", name: TALKBACK_TRACK_NAME },
  ];
  assert.equal(isTalkbackName(TALKBACK_TRACK_NAME), true);
  assert.equal(isProgramAudioTrack({ kind: "audio", name: TALKBACK_TRACK_NAME }), false);
  assert.equal(isProgramAudioTrack({ kind: "audio", name: "mic" }), true);
  assert.equal(isProgramAudioTrack({ kind: "audio" }, { trackName: TALKBACK_TRACK_NAME }), false);
  assert.deepEqual(
    programAudioTracks(tracks).map((t) => t.name),
    ["mic", ""],
  );
});

test("iso camera audio skips a talkback clone", () => {
  assert.equal(
    pickIsoCameraAudio([
      { id: "tb", name: TALKBACK_TRACK_NAME },
      { id: "raw", name: "mic" },
    ])?.id,
    "raw",
  );
  assert.equal(pickIsoCameraAudio([{ id: "tb", name: TALKBACK_TRACK_NAME }]), null);
  assert.equal(pickIsoCameraAudio([null, { id: "mic" }])?.id, "mic");
});

test("program mic is muted while talkback uses a clone", () => {
  const program = { enabled: true };
  const clone = { enabled: true };
  const saved = muteTracks([program, program, null]);
  assert.equal(program.enabled, false);
  assert.equal(clone.enabled, true);
  restoreTracks(saved);
  assert.equal(program.enabled, true);
});

test("only the named listener hears a host talkback", () => {
  const tb = { from: "host", to: "g-ada" };
  assert.equal(shouldHearTalkback(tb, "g-ada", "host"), true);
  assert.equal(shouldHearTalkback(tb, "g-ada", "host-co"), false);
  assert.equal(shouldHearTalkback(tb, "g-other", "host"), false);
  assert.equal(shouldHearTalkback(tb, "g-ada", "g-mallory"), false);
  assert.equal(shouldHearTalkback(null, "g-ada", "host"), false);
});

test("a late talkback start is aborted if the hold already ended", () => {
  assert.equal(talkbackHoldAborted(1, 2), true);
  assert.equal(talkbackHoldAborted(2, 2), false);
});

test("talkback subscribe permissions whitelist only the listener for the new track", () => {
  const next = talkbackSubscribePermissions("g-ada", ["g-ada", "g-other", "eg_comp"], ["TR_cam", "TR_mic"]);
  assert.equal(next.allParticipantsAllowed, false);
  assert.deepEqual(next.permissions, [
    { participantIdentity: "g-ada", allowAll: true },
    { participantIdentity: "g-other", allowAll: false, allowedTrackSids: ["TR_cam", "TR_mic"] },
    { participantIdentity: "eg_comp", allowAll: false, allowedTrackSids: ["TR_cam", "TR_mic"] },
  ]);
});

test("parseRoomTracks and webhookPublishedTrack read LiveKit JSON", () => {
  assert.deepEqual(
    parseRoomTracks({
      participants: [
        {
          identity: "host",
          tracks: [
            { sid: "TR_mic", name: "microphone" },
            { sid: "TR_tb", name: TALKBACK_TRACK_NAME },
          ],
        },
        { identity: "g-ada", tracks: [] },
      ],
    }),
    [
      { identity: "host", sid: "TR_mic", name: "microphone" },
      { identity: "host", sid: "TR_tb", name: TALKBACK_TRACK_NAME },
    ],
  );
  assert.deepEqual(
    webhookPublishedTrack({
      event: "track_published",
      participant: { identity: "g-mallory" },
      track: { sid: "TR_fake", name: TALKBACK_TRACK_NAME },
    }),
    { identity: "g-mallory", sid: "TR_fake", name: TALKBACK_TRACK_NAME },
  );
});

test("LiveKit unsubscribes everyone but the listener, and mutes a guest talkback track", async () => {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  let subInFlight = 0;
  let maxSubInFlight = 0;
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const raw = typeof init?.body === "string" ? init.body : "";
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    calls.push({ path: url, body });
    if (url.includes("ListParticipants")) {
      return new Response(
        JSON.stringify({
          participants: [
            {
              identity: "host",
              tracks: [
                { sid: "TR_mic", name: "microphone" },
                { sid: "TR_tb", name: TALKBACK_TRACK_NAME },
              ],
            },
            { identity: "g-ada" },
            { identity: "g-other" },
            { identity: "EG_abc" },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("UpdateSubscriptions")) {
      subInFlight += 1;
      maxSubInFlight = Math.max(maxSubInFlight, subInFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      subInFlight -= 1;
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const env = {
    LIVEKIT_API_KEY: "devkey",
    LIVEKIT_API_SECRET: "secretsecretsecretsecret",
    LIVEKIT_HTTP_URL: "http://127.0.0.1:7880",
  } as Env;
  try {
    await enforceTalkbackTracks(env, "studio-1", { from: "host", to: "g-ada" });
    const subs = calls.filter((c) => c.path.includes("UpdateSubscriptions"));
    assert.equal(
      subs.some((c) => c.body.identity === "g-ada" && c.body.subscribe === true && (c.body.track_sids as string[])[0] === "TR_tb"),
      true,
    );
    assert.equal(
      subs.some((c) => c.body.identity === "g-other" && c.body.subscribe === false),
      true,
    );
    assert.equal(
      subs.some((c) => String(c.body.identity).toLowerCase().includes("eg_")),
      false,
    );
    assert.equal(
      calls.some((c) => c.path.includes("MutePublishedTrack")),
      false,
    );
    assert.ok(maxSubInFlight > 1, "subscription updates run in one parallel batch");

    calls.length = 0;
    await enforceTalkbackTracks(env, "studio-1", { from: "host", to: "g-ada" }, {
      identity: "g-mallory",
      sid: "TR_fake",
      name: TALKBACK_TRACK_NAME,
    });
    assert.equal(
      calls.some(
        (c) =>
          c.path.includes("MutePublishedTrack") &&
          c.body.identity === "g-mallory" &&
          c.body.track_sid === "TR_fake" &&
          c.body.muted === true,
      ),
      true,
    );
    assert.deepEqual([...GUEST_PUBLISH_SOURCES], [1, 2, 3, 4]);
  } finally {
    globalThis.fetch = prev;
  }
});
