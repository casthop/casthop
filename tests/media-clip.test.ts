import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  clipPacingOk,
  MEDIA_CLIP_MAX_BYTES,
  mediaClipLabel,
  validateMediaClip,
} from "../src/lib/media-clip.ts";
import { orderedComposeIds } from "../src/lib/compose-sources.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("validateMediaClip accepts mp4 and webm by type or extension", () => {
  assert.equal(validateMediaClip({ name: "a.mp4", type: "video/mp4", size: 1024 }), null);
  assert.equal(validateMediaClip({ name: "b.webm", type: "video/webm", size: 1024 }), null);
  assert.equal(validateMediaClip({ name: "c.mp4", type: "", size: 1024 }), null);
  assert.equal(validateMediaClip({ name: "d.webm", type: "application/octet-stream", size: 2048 }), null);
});

test("validateMediaClip rejects type, empty, and oversize files", () => {
  assert.equal(validateMediaClip({ name: "notes.txt", type: "text/plain", size: 12 }), "type");
  assert.equal(validateMediaClip({ name: "clip.mov", type: "video/quicktime", size: 12 }), "type");
  assert.equal(validateMediaClip({ name: "empty.mp4", type: "video/mp4", size: 0 }), "empty");
  assert.equal(
    validateMediaClip({ name: "huge.mp4", type: "video/mp4", size: MEDIA_CLIP_MAX_BYTES + 1 }),
    "size",
  );
});

test("mediaClipLabel strips the extension and caps length", () => {
  assert.equal(mediaClipLabel("Office hours.webm"), "Office hours");
  assert.equal(mediaClipLabel("a".repeat(80) + ".mp4").length, 48);
  assert.equal(mediaClipLabel(".mp4"), "Media");
});

test("clipPacingOk accepts a steady 30 fps decoder clock", () => {
  const intervals = Array.from({ length: 30 }, () => 33.3);
  assert.equal(clipPacingOk(intervals), true);
  assert.equal(clipPacingOk(intervals.map((n) => n * 2)), false);
  assert.equal(clipPacingOk([33, 34, 32]), false);
});

test("orderedComposeIds puts main sources first and keeps insertion order", () => {
  const ids = ["cam-a", "file", "cam-b"];
  const roles = new Map([
    ["cam-a", "cam" as const],
    ["file", "main" as const],
    ["cam-b", "cam" as const],
  ]);
  assert.deepEqual(
    orderedComposeIds(ids, (id) => roles.get(id)),
    ["file", "cam-a", "cam-b"],
  );
  assert.deepEqual(
    orderedComposeIds(["a", "b"], () => "cam"),
    ["a", "b"],
  );
  assert.deepEqual(
    orderedComposeIds(["cam", "hold"], (id) => (id === "hold" ? "hold" : "cam")),
    ["cam"],
  );
});

test("file playback captures the video element, not the display", () => {
  const src = readFileSync(join(root, "src/lib/media-clip.ts"), "utf8");
  assert.match(src, /captureStream\(0\)/);
  assert.match(src, /contentHint = "motion"/);
  assert.doesNotMatch(src, /getDisplayMedia/);
  const studio = readFileSync(join(root, "src/pages/Studio.tsx"), "utf8");
  assert.match(studio, /openMediaClip/);
  assert.match(studio, /Track\.Source\.ScreenShare/);
  assert.match(studio, /maintain-framerate/);
  assert.match(studio, /simulcast: false/);
});

test("openMediaClip drops the video, blob URL, and AudioContext if captureStream is missing", () => {
  const src = readFileSync(join(root, "src/lib/media-clip.ts"), "utf8");
  assert.match(
    src,
    /catch \(err\) \{\s*video\.remove\(\);\s*URL\.revokeObjectURL\(url\);\s*void ctx\.close\(\);\s*throw err;/s,
  );
});

test("egress template feeds screen share into the main compose tile", () => {
  const src = readFileSync(join(root, "src/pages/EgressTemplate.tsx"), "utf8");
  assert.match(src, /Track\.Source\.ScreenShare/);
  assert.match(src, /isHoldMediaName\(trackName\) \? "hold" : track\.source === Track\.Source\.ScreenShare \? "main" : "cam"/);
  assert.match(src, /compose\.addSource\(id, track\.mediaStreamTrack, role\)/);
});
