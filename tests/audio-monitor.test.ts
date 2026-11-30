import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CLIP_LEVEL,
  CLIP_MS,
  METER_UI_MS,
  SILENCE_LEVEL,
  SILENCE_MS,
  alertsKey,
  commitMicOriginal,
  connectionIssue,
  emptyMicWatch,
  meterWidth,
  micSampleFrom,
  shouldPaintMeter,
  tickMicWatch,
} from "../src/lib/audio-monitor.ts";

test("unmuted silence after a few seconds is an alert; mute is not", () => {
  let watch = emptyMicWatch();
  const live = { unmuted: true, hasLiveTrack: true, audioLevel: 0 };
  const start = tickMicWatch(watch, { now: 0, ...live });
  watch = start.watch;
  assert.equal(start.alert, null);
  const later = tickMicWatch(watch, { now: SILENCE_MS, ...live });
  assert.equal(later.alert, "silent");
  const muted = tickMicWatch(later.watch, { now: SILENCE_MS + 10, unmuted: false, hasLiveTrack: true, audioLevel: 0 });
  assert.equal(muted.alert, null);
});

test("a live track that ends while unmuted is an ended alert", () => {
  let watch = emptyMicWatch();
  watch = tickMicWatch(watch, { now: 0, unmuted: true, hasLiveTrack: true, audioLevel: 0.2 }).watch;
  const gone = tickMicWatch(watch, { now: 20, unmuted: true, hasLiveTrack: false, audioLevel: 0 });
  assert.equal(gone.alert, "ended");
});

test("no mic yet is not an ended alert", () => {
  const next = tickMicWatch(emptyMicWatch(), { now: 5_000, unmuted: true, hasLiveTrack: false, audioLevel: 0 });
  assert.equal(next.alert, null);
});

test("sustained peak level is clipping; a drop clears it", () => {
  let watch = emptyMicWatch();
  watch = tickMicWatch(watch, { now: 0, unmuted: true, hasLiveTrack: true, audioLevel: CLIP_LEVEL }).watch;
  const clipping = tickMicWatch(watch, { now: CLIP_MS, unmuted: true, hasLiveTrack: true, audioLevel: CLIP_LEVEL });
  assert.equal(clipping.alert, "clipping");
  const ok = tickMicWatch(clipping.watch, { now: CLIP_MS + 10, unmuted: true, hasLiveTrack: true, audioLevel: 0.2 });
  assert.equal(ok.alert, null);
});

test("sound resets the silence timer", () => {
  let watch = emptyMicWatch();
  watch = tickMicWatch(watch, { now: 100, unmuted: true, hasLiveTrack: true, audioLevel: SILENCE_LEVEL }).watch;
  watch = tickMicWatch(watch, { now: 100 + SILENCE_MS - 10, unmuted: true, hasLiveTrack: true, audioLevel: 0 }).watch;
  const still = tickMicWatch(watch, { now: 100 + SILENCE_MS - 10, unmuted: true, hasLiveTrack: true, audioLevel: 0 });
  assert.equal(still.alert, null);
  const silent = tickMicWatch(still.watch, { now: 100 + SILENCE_MS, unmuted: true, hasLiveTrack: true, audioLevel: 0 });
  assert.equal(silent.alert, "silent");
});

test("connectionIssue maps LiveKit poor and lost only", () => {
  assert.equal(connectionIssue("poor"), "poor");
  assert.equal(connectionIssue("lost"), "lost");
  assert.equal(connectionIssue("excellent"), null);
  assert.equal(connectionIssue("good"), null);
  assert.equal(connectionIssue("unknown"), null);
});

test("meter width is clamped and UI paints are throttled", () => {
  assert.equal(meterWidth(-1), 0);
  assert.equal(meterWidth(0.4), 0.4);
  assert.equal(meterWidth(2), 1);
  assert.equal(shouldPaintMeter(0, METER_UI_MS - 1), false);
  assert.equal(shouldPaintMeter(0, METER_UI_MS), true);
});

test("micSampleFrom treats a muted or ended track as not live", () => {
  assert.equal(
    micSampleFrom({
      unmuted: true,
      audioLevel: 0.4,
      publication: { isMuted: true, track: { mediaStreamTrack: { readyState: "live" } } },
    }).hasLiveTrack,
    false,
  );
  assert.equal(
    micSampleFrom({
      unmuted: true,
      audioLevel: 0.4,
      publication: { isMuted: false, track: { mediaStreamTrack: { readyState: "ended" } } },
    }).hasLiveTrack,
    false,
  );
  assert.equal(
    micSampleFrom({
      unmuted: true,
      audioLevel: 0.4,
      publication: { isMuted: false, track: { mediaStreamTrack: { readyState: "live" } } },
    }).hasLiveTrack,
    true,
  );
});

test("alertsKey is stable for the same set", () => {
  const rows = [
    { identity: "g-1", name: "Ada", kind: "silent" as const },
    { identity: "g-2", name: "Bo", kind: "clipping" as const },
  ];
  assert.equal(alertsKey(rows), "g-1:silent|g-2:clipping");
});

test("commitMicOriginal stops the old track only after a successful swap", () => {
  const stopped: string[] = [];
  const prev = { id: "old", stop: () => stopped.push("old") };
  const next = { id: "new", stop: () => stopped.push("new") };
  assert.equal(commitMicOriginal(true, next, prev), next);
  assert.deepEqual(stopped, ["old"]);
});

test("commitMicOriginal restores the old track if the swap fails", () => {
  const stopped: string[] = [];
  const prev = { id: "old", stop: () => stopped.push("old") };
  const next = { id: "new", stop: () => stopped.push("new") };
  assert.equal(commitMicOriginal(false, next, prev), prev);
  assert.deepEqual(stopped, ["new"]);
});

test("studio stops the old mic only after replaceTrack, and restores on error", () => {
  const studio = readFileSync(new URL("../src/pages/Studio.tsx", import.meta.url), "utf8");
  const apply = studio.slice(studio.indexOf("async function applyMicDevice"), studio.indexOf("async function onChangeMic"));
  const swapAt = apply.indexOf("originalAudioRef.current = raw;");
  const replaceAt = apply.indexOf("await local.replaceTrack");
  const stopOldAt = apply.indexOf("commitMicOriginal(true, raw, prevOriginal)");
  assert.ok(swapAt >= 0 && replaceAt > swapAt && stopOldAt > replaceAt);
  assert.match(apply, /originalAudioRef\.current = commitMicOriginal\(false, raw, prevOriginal\)/);
});

test("studio audio monitor is not used by the compositor page", () => {
  const egress = readFileSync(new URL("../src/pages/EgressTemplate.tsx", import.meta.url), "utf8");
  assert.equal(egress.includes("AudioMonitor"), false);
  assert.equal(egress.includes("mic-meter"), false);
  assert.equal(egress.includes("TileAudioStatus"), false);
});
