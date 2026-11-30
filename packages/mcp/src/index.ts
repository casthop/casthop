#!/usr/bin/env bun
import { stdin, stdout } from "node:process";
import { CasthopApiError, loadCasthopEnv } from "./client.ts";
import { callTool, tools } from "./tools.ts";

type Rpc = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
};

const PROTOCOL = "2024-11-05";

function writeMessage(msg: unknown): void {
  const json = JSON.stringify(msg);
  const body = Buffer.from(json, "utf8");
  stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  stdout.write(body);
}

function result(id: Rpc["id"], value: unknown): void {
  writeMessage({ jsonrpc: "2.0", id, result: value });
}

function fail(id: Rpc["id"], code: number, message: string): void {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handle(msg: Rpc): Promise<void> {
  const method = msg.method ?? "";
  if (method === "initialize") {
    result(msg.id, {
      protocolVersion: PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: { name: "casthop", version: "0.2.0" },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "initialized" || method === "notifications/cancelled") {
    return;
  }
  if (method === "ping") {
    result(msg.id, {});
    return;
  }
  if (method === "tools/list") {
    result(msg.id, { tools });
    return;
  }
  if (method === "tools/call") {
    const name = msg.params?.name ?? "";
    const args = msg.params?.arguments ?? {};
    const cfg = loadCasthopEnv();
    if ("error" in cfg) {
      result(msg.id, { content: [{ type: "text", text: cfg.error }], isError: true });
      return;
    }
    try {
      const data = await callTool(cfg, name, args);
      result(msg.id, { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
    } catch (err) {
      const text = err instanceof CasthopApiError ? err.message : err instanceof Error ? err.message : "tool failed";
      result(msg.id, { content: [{ type: "text", text }], isError: true });
    }
    return;
  }
  if (msg.id !== undefined && msg.id !== null) fail(msg.id, -32601, "Method not found");
}

async function readStdio(): Promise<void> {
  let buf = Buffer.alloc(0);
  for await (const chunk of stdin) {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd >= 0) {
        const header = buf.subarray(0, headerEnd).toString("utf8");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (match) {
          const len = Number(match[1]);
          const start = headerEnd + 4;
          if (buf.length < start + len) break;
          const body = buf.subarray(start, start + len).toString("utf8");
          buf = buf.subarray(start + len);
          await dispatch(body);
          continue;
        }
      }
      const nl = buf.indexOf("\n");
      if (nl < 0) break;
      const line = buf.subarray(0, nl).toString("utf8").replace(/\r$/, "").trim();
      buf = buf.subarray(nl + 1);
      if (line && !/^content-length:/i.test(line)) await dispatch(line);
    }
  }
}

async function dispatch(raw: string): Promise<void> {
  let msg: Rpc;
  try {
    msg = JSON.parse(raw) as Rpc;
  } catch {
    return;
  }
  await handle(msg);
}

readStdio().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "stdio failed";
  fail(null, -32603, message);
  process.exit(1);
});
