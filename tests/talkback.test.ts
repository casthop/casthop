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
} from "../src/lib/talkback.ts";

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
