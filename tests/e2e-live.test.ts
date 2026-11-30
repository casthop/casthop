import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  recoverWedgedEgress,
  rtmpPlaying,
  rtmpWaitSeconds,
  RTMP_WAIT_FIRST_SEC,
  RTMP_WAIT_RETRY_SEC,
  waitForRtmp,
} from "../scripts/e2e-live-lib.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("first RTMP wait is short; retry wait stays 90s", () => {
  assert.equal(rtmpWaitSeconds(0), RTMP_WAIT_FIRST_SEC);
  assert.equal(rtmpWaitSeconds(1), RTMP_WAIT_RETRY_SEC);
  assert.ok(RTMP_WAIT_FIRST_SEC < 30);
  assert.equal(RTMP_WAIT_RETRY_SEC, 90);
});

test("rtmpPlaying still requires ffprobe success and an AAC track", () => {
  assert.equal(rtmpPlaying(0, '{"streams":[{"codec_name":"aac"}]}'), true);
  assert.equal(rtmpPlaying(1, '{"streams":[{"codec_name":"aac"}]}'), false);
  assert.equal(rtmpPlaying(0, '{"streams":[{"codec_name":"h264"}]}'), false);
  assert.equal(rtmpPlaying(0, ""), false);
});

test("waitForRtmp returns on the first successful probe", async () => {
  let probes = 0;
  let slept = 0;
  const ok = await waitForRtmp(
    async () => {
      probes += 1;
      return true;
    },
    20,
    async (ms) => {
      slept += ms;
    },
  );
  assert.equal(ok, true);
  assert.equal(probes, 1);
  assert.equal(slept, 0);
});

test("waitForRtmp gives up after the window", async () => {
  let probes = 0;
  const ok = await waitForRtmp(
    async () => {
      probes += 1;
      return false;
    },
    3,
    async () => {},
  );
  assert.equal(ok, false);
  assert.equal(probes, 3);
});

test("recoverWedgedEgress still waits if restart throws", async () => {
  const logs: string[] = [];
  await recoverWedgedEgress({
    stopLive: async () => {},
    restartEgress: async () => {
      throw new Error("no docker");
    },
    waitReady: async () => {},
    sleep: async () => {},
    log: (msg) => logs.push(msg),
  });
  assert.match(logs.join("\n"), /no docker/);
});

test("recoverWedgedEgress restarts egress while stop is in flight", async () => {
  const order: string[] = [];
  let releaseStop: () => void = () => {};
  const stopping = new Promise<void>((resolve) => {
    releaseStop = resolve;
  });
  await recoverWedgedEgress({
    stopLive: () => {
      order.push("stop");
      return stopping;
    },
    restartEgress: async () => {
      order.push("restart");
    },
    waitReady: async () => {
      order.push("ready");
      releaseStop();
    },
    sleep: async () => {
      order.push("sleep");
    },
  });
  assert.deepEqual(order, ["stop", "sleep", "restart", "ready"]);
});

test("CI e2e waits on the media-plane script and dumps egress logs", () => {
  const ci = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /bash scripts\/wait-media-plane\.sh/);
  assert.match(ci, /docker compose logs egress/);
});

test("compose healthcheck covers egress :9090", () => {
  const compose = readFileSync(join(root, "docker-compose.yml"), "utf8");
  assert.match(compose, /health_port: 9090|127\.0\.0\.1\/9090|127\.0\.0\.1:9090/);
  assert.match(compose, /healthcheck:/);
});

test("wait-media-plane checks egress health, template, and MediaMTX RTMP", () => {
  const sh = readFileSync(join(root, "scripts/wait-media-plane.sh"), "utf8");
  assert.match(sh, /127\.0\.0\.1:9090/);
  assert.match(sh, /127\.0\.0\.1:7980/);
  assert.match(sh, /1935/);
});
