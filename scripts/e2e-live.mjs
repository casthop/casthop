#!/usr/bin/env bun
/**
 * Headless: create a studio, join as host in Chrome, Go Live to local MediaMTX,
 * fail if program audio is digital silence.
 *
 * Needs docker compose (LiveKit, Egress, MediaMTX), `bun run dev`, ffmpeg, Chrome.
 * Skip unless CI=true or E2E=1 when the stack is not up.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WsWebSocket from "ws";
import {
  recoverWedgedEgress,
  rtmpPlaying,
  rtmpWaitSeconds,
  waitForRtmp,
} from "./e2e-live-lib.mjs";

const Socket = globalThis.WebSocket ?? WsWebSocket;

const required = process.env.CI === "true" || process.env.E2E === "1";
const app = process.env.APP_URL || "http://127.0.0.1:5173";
const rtmp = process.env.RTMP_URL || "rtmp://127.0.0.1:1935/live/youtube";
const chromePath = process.env.CHROME || process.env.CHROME_PATH || "/usr/local/bin/chrome";
const cdpPort = Number(process.env.CDP_PORT || 9334);

function log(msg) {
  console.log(`[e2e] ${msg}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function health() {
  try {
    const res = await fetch(`${app}/api/health`);
    if (!res.ok) return false;
    const body = await res.json();
    return Boolean(body.ok);
  } catch {
    return false;
  }
}

async function egressHealth() {
  try {
    const res = await fetch("http://127.0.0.1:9090", { signal: AbortSignal.timeout(2000) });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

async function waitEgressReady(opts = {}) {
  if (opts.requireDown) {
    for (let i = 0; i < 25; i++) {
      if (!(await egressHealth())) break;
      await sleep(200);
    }
  }
  for (let i = 0; i < 60; i++) {
    if (await egressHealth()) return;
    await sleep(200);
  }
  throw new Error("egress health port 9090 is not up");
}

if (!(await health())) {
  if (!required) {
    log("stack not up; skip (set E2E=1 to require)");
    process.exit(0);
  }
  console.error("app /api/health is not ok; start docker compose and bun run dev");
  process.exit(1);
}
if (required && !(await egressHealth())) {
  try {
    await waitEgressReady();
  } catch {
    console.error("egress :9090 is not up; start docker compose");
    process.exit(1);
  }
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...opts });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}

async function dumpEgressLogs() {
  const logs = await run("docker", ["compose", "logs", "egress", "--no-color", "--tail", "200"]).catch((err) => ({
    code: 1,
    out: "",
    err: err instanceof Error ? err.message : String(err),
  }));
  const text = `${logs.out}${logs.err}`.trim();
  if (text) console.error(`[e2e] egress logs\n${text}`);
  else console.error("[e2e] no egress logs (is docker compose up?)");
}

function cookieHeader(res) {
  const list =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean);
  const hit = list.find((c) => c.startsWith("casthop_session="));
  return hit ? hit.split(";")[0] : "";
}

const magic = await fetch(`${app}/api/auth/magic-link`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "e2e@example.com" }),
});
if (!magic.ok) {
  console.error("magic link failed", magic.status, await magic.text());
  process.exit(1);
}
const { devLogin } = await magic.json();
if (!devLogin) {
  console.error("magic link did not return a local login path; set CASTHOP_DEV_LOGIN=1 in .dev.vars");
  process.exit(1);
}
const login = await fetch(`${app}${devLogin}`, { method: "POST", redirect: "manual" });
if (login.status !== 302 && login.status !== 303) {
  console.error("magic confirm failed", login.status, await login.text());
  process.exit(1);
}
const sessionCookie = cookieHeader(login);
if (!sessionCookie) {
  console.error("no session cookie after sign-in");
  process.exit(1);
}

const created = await fetch(`${app}/api/studios`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: sessionCookie },
  body: JSON.stringify({ title: "E2E live" }),
});
if (!created.ok) {
  console.error("create studio failed", created.status, await created.text());
  process.exit(1);
}
const studio = await created.json();
log(`studio ${studio.id}`);

const dir = mkdtempSync(join(tmpdir(), "casthop-e2e-"));
const wav = join(dir, "tone.wav");
const tone = await run("ffmpeg", [
  "-y",
  "-hide_banner",
  "-loglevel",
  "error",
  "-f",
  "lavfi",
  "-i",
  "sine=frequency=440:sample_rate=48000:duration=60",
  wav,
]);
if (tone.code !== 0) {
  console.error("ffmpeg tone failed", tone.err);
  process.exit(1);
}

const studioUrl = `${app}/studio/${studio.id}?fx=off`;
const chromeErr = [];
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${join(dir, "chrome")}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--disable-features=WebRtcHideLocalIpsWithMdns",
    `--use-file-for-fake-audio-capture=${wav}`,
    "--autoplay-policy=no-user-gesture-required",
    "--window-size=1440,900",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
chrome.stderr.on("data", (chunk) => {
  chromeErr.push(String(chunk));
  if (chromeErr.join("").length > 8000) chromeErr.shift();
});

async function waitCdp() {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const tabs = await res.json();
      const page = tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error(`no CDP page\n${chromeErr.join("")}`);
}

let failed = 0;
try {
  const wsUrl = await waitCdp();
  const ws = new Socket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  let n = 0;
  const send = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++n;
      const onMsg = (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id !== id) return;
        ws.removeEventListener("message", onMsg);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      };
      ws.addEventListener("message", onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCookie", {
    name: "casthop_session",
    value: sessionCookie.slice("casthop_session=".length),
    domain: new URL(app).hostname,
    path: "/",
    httpOnly: true,
  });
  await send("Page.navigate", { url: studioUrl });

  async function clickGoLive() {
    for (let i = 0; i < 60; i++) {
      const result = await send("Runtime.evaluate", {
        expression: `(() => {
          const confirm = document.querySelector("button.go-live");
          if (confirm && !confirm.disabled) {
            confirm.click();
            return { ok: true };
          }
          const open = document.querySelector("button.go-live-open");
          const ready = Boolean(document.querySelector("video"));
          if (!open || open.disabled || !ready) return { ok: false, text: document.body.innerText.slice(0, 400) };
          open.click();
          return { ok: false, opened: true };
        })()`,
        returnByValue: true,
      });
      if (result.result?.value?.ok) return;
      await sleep(500);
    }
    throw new Error("Go Live button never appeared");
  }

  async function probeRtmp() {
    const probe = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name",
      "-of",
      "json",
      rtmp,
    ]);
    return rtmpPlaying(probe.code, probe.out);
  }

  async function stopLive() {
    await fetch(`${app}/api/studios/${studio.id}/live`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: sessionCookie },
      body: JSON.stringify({ live: false }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {});
  }

  async function restartEgress() {
    const result = await run("docker", ["compose", "restart", "egress"]);
    if (result.code !== 0) {
      throw new Error(result.err || result.out || `docker compose restart egress exited ${result.code}`);
    }
  }

  await clickGoLive();
  log("clicked Go Live");

  let rtmpUp = await waitForRtmp(probeRtmp, rtmpWaitSeconds(0), sleep);
  if (!rtmpUp) {
    log("RTMP not playing; dumping egress logs and retrying Go Live once");
    await dumpEgressLogs();
    await recoverWedgedEgress({
      stopLive,
      restartEgress,
      waitReady: () => waitEgressReady({ requireDown: true }),
      sleep,
      log,
    });
    await clickGoLive();
    log("clicked Go Live (retry)");
    rtmpUp = await waitForRtmp(probeRtmp, rtmpWaitSeconds(1), sleep);
  }
  if (!rtmpUp) {
    const pill = await send("Runtime.evaluate", {
      expression: `document.querySelector(".live-pill")?.innerText ?? document.body.innerText.slice(0, 600)`,
      returnByValue: true,
    }).catch(() => ({ result: { value: "" } }));
    const live = await fetch(`${app}/api/studios/${studio.id}`, {
      headers: { Cookie: sessionCookie },
    })
      .then((r) => r.text())
      .catch((e) => String(e));
    throw new Error(`RTMP not playing at ${rtmp}\n${pill.result?.value ?? ""}\n${live.slice(0, 800)}`);
  }
  log("rtmp playing");

  let db = -Infinity;
  let logText = "";
  for (let i = 0; i < 4; i++) {
    const vol = await run("ffmpeg", [
      "-hide_banner",
      "-t",
      "4",
      "-i",
      rtmp,
      "-af",
      "volumedetect",
      "-f",
      "null",
      "-",
    ]);
    logText = `${vol.out}\n${vol.err}`;
    const mean = /mean_volume:\s+([-0-9.]+)\s+dB/.exec(logText)?.[1];
    if (!mean) {
      writeFileSync(join(dir, "volumedetect.txt"), logText);
      throw new Error("volumedetect did not report mean_volume");
    }
    db = Number(mean);
    log(`mean_volume=${db} dB`);
    if (db > -90) break;
    await sleep(2000);
  }
  if (db <= -90) {
    writeFileSync(join(dir, "volumedetect.txt"), logText);
    throw new Error(`silent audio: mean_volume ${db} dB`);
  }

  ws.close();
  log("ok");
} catch (err) {
  failed = 1;
  console.error(err instanceof Error ? err.message : err);
  await dumpEgressLogs();
} finally {
  await fetch(`${app}/api/studios/${studio.id}/live`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie },
    body: JSON.stringify({ live: false }),
  }).catch(() => {});
  chrome.kill("SIGKILL");
}

process.exit(failed);
