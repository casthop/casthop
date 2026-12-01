import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CasthopApiError, casthopRequest, loadCasthopEnv, saveDownload } from "../packages/mcp/src/client.ts";
import { callTool, tools } from "../packages/mcp/src/tools.ts";

const realFetch = globalThis.fetch;
let seen: { url: string; method: string; auth: string | null; body: string | null }[] = [];

beforeEach(() => {
  seen = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    seen.push({
      url: req.url,
      method: req.method,
      auth: req.headers.get("Authorization"),
      body: init?.body ? String(init.body) : null,
    });
    if (req.url.endsWith("/captions.vtt")) {
      return new Response("WEBVTT\n\n", { status: 200, headers: { "Content-Type": "text/vtt" } });
    }
    if (req.url.includes("/recordings/iso/") || req.url.includes("/clips/")) {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "video/webm" } });
    }
    return new Response(JSON.stringify({ ok: true, studios: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("MCP tools cover the documented Casthop actions", () => {
  const names = tools.map((t) => t.name);
  for (const name of [
    "list_studios",
    "create_studio",
    "get_studio",
    "set_destinations",
    "go_live",
    "stop_live",
    "list_recordings",
    "download_track",
    "get_captions",
    "get_chat",
    "list_polls",
    "create_poll",
    "end_poll",
    "show_poll",
    "get_poll",
    "get_poll_csv",
    "list_clips",
    "download_clip",
    "list_replays",
  ]) {
    assert.ok(names.includes(name), name);
  }
});

test("loadCasthopEnv requires a chp_ token and a valid base URL", () => {
  const token = "chp_abcdefghij.secretsecretsecret12";
  assert.equal("error" in loadCasthopEnv({}), true);
  assert.equal("error" in loadCasthopEnv({ CASTHOP_API_TOKEN: "not-a-token" }), true);
  const ok = loadCasthopEnv({ CASTHOP_API_TOKEN: token });
  assert.equal("error" in ok, false);
  if ("error" in ok) return;
  assert.equal(ok.baseUrl, "http://127.0.0.1:5173");
  const custom = loadCasthopEnv({
    CASTHOP_API_TOKEN: token,
    CASTHOP_BASE_URL: "https://studio.example.com/extra",
  });
  assert.equal("error" in custom, false);
  if ("error" in custom) return;
  assert.equal(custom.baseUrl, "https://studio.example.com");
  const local = loadCasthopEnv({ CASTHOP_API_TOKEN: token, CASTHOP_BASE_URL: "http://localhost:5173" });
  assert.equal("error" in local, false);
  if ("error" in local) return;
  assert.equal(local.baseUrl, "http://localhost:5173");
  const v6 = loadCasthopEnv({ CASTHOP_API_TOKEN: token, CASTHOP_BASE_URL: "http://[::1]:5173" });
  assert.equal("error" in v6, false);
  if ("error" in v6) return;
  assert.equal(v6.baseUrl, "http://[::1]:5173");
  const remoteHttp = loadCasthopEnv({
    CASTHOP_API_TOKEN: token,
    CASTHOP_BASE_URL: "http://studio.example.com",
  });
  assert.equal("error" in remoteHttp, true);
  if (!("error" in remoteHttp)) return;
  assert.match(remoteHttp.error, /https/);
});

test("casthopRequest sends the token in Authorization, never in the URL", async () => {
  const cfg = {
    baseUrl: "https://casthop.test",
    token: "chp_abcdefghij.secretsecretsecret12",
    downloadDir: "/tmp",
  };
  await casthopRequest(cfg, "GET", "/api/studios");
  assert.equal(seen[0]?.url, "https://casthop.test/api/studios");
  assert.equal(seen[0]?.auth, "Bearer chp_abcdefghij.secretsecretsecret12");
  assert.equal(seen[0]?.url.includes("chp_"), false);
});

test("callTool maps go_live / stop_live / chat onto the Worker API", async () => {
  const cfg = {
    baseUrl: "https://casthop.test",
    token: "chp_abcdefghij.secretsecretsecret12",
    downloadDir: "/tmp",
  };
  await callTool(cfg, "go_live", { id: "abc" });
  await callTool(cfg, "stop_live", { id: "abc" });
  await callTool(cfg, "get_chat", { id: "abc" });
  await callTool(cfg, "list_polls", { id: "abc" });
  await callTool(cfg, "create_studio", { title: "Office hours" });
  assert.equal(seen[0]?.url, "https://casthop.test/api/studios/abc/live");
  assert.equal(seen[0]?.body, JSON.stringify({ live: true }));
  assert.equal(seen[1]?.body, JSON.stringify({ live: false }));
  assert.equal(seen[2]?.url, "https://casthop.test/api/studios/abc/chat");
  assert.equal(seen[3]?.url, "https://casthop.test/api/studios/abc/polls");
  assert.equal(seen[4]?.url, "https://casthop.test/api/studios");
  assert.equal(seen[4]?.body, JSON.stringify({ title: "Office hours" }));
});

test("download tools write bytes to disk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "casthop-mcp-"));
  try {
    const cfg = {
      baseUrl: "https://casthop.test",
      token: "chp_abcdefghij.secretsecretsecret12",
      downloadDir: dir,
    };
    const track = (await callTool(cfg, "download_track", { id: "s1", trackId: "t1" })) as { path: string; bytes: number };
    assert.equal(track.bytes, 3);
    assert.deepEqual([...(await readFile(track.path))], [1, 2, 3]);
    const clip = (await callTool(cfg, "download_clip", { clipId: "c1" })) as { path: string };
    assert.ok(clip.path.startsWith(dir));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("saveDownload refuses path traversal in the filename", async () => {
  const dir = await mkdtemp(join(tmpdir(), "casthop-mcp-"));
  try {
    const path = await saveDownload({ baseUrl: "https://casthop.test", token: "chp_x", downloadDir: dir }, "../secret.bin", new Uint8Array([9]));
    assert.equal(path, join(dir, "secret.bin"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("API errors do not include the bearer token", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "write scope required" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  const cfg = {
    baseUrl: "https://casthop.test",
    token: "chp_abcdefghij.secretsecretsecret12",
    downloadDir: "/tmp",
  };
  await assert.rejects(
    () => casthopRequest(cfg, "POST", "/api/studios/s/live", { live: true }),
    (err: unknown) => {
      assert.ok(err instanceof CasthopApiError);
      assert.equal(err.message.includes("chp_"), false);
      assert.equal(err.message, "write scope required");
      return true;
    },
  );
});
