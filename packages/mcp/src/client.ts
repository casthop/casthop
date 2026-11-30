import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

export type CasthopEnv = {
  baseUrl: string;
  token: string;
  downloadDir: string;
};

export function loadCasthopEnv(
  env: NodeJS.ProcessEnv = process.env,
): CasthopEnv | { error: string } {
  const token = env.CASTHOP_API_TOKEN?.trim() ?? "";
  if (!token) return { error: "CASTHOP_API_TOKEN is not set" };
  if (!token.startsWith("chp_")) return { error: "CASTHOP_API_TOKEN must be a chp_ token" };
  const raw = env.CASTHOP_BASE_URL?.trim() || "http://127.0.0.1:5173";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { error: "CASTHOP_BASE_URL is not a valid URL" };
  }
  // Bearer token must not go over cleartext to a remote host.
  const loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) {
    return { error: "CASTHOP_BASE_URL must be https unless the host is loopback" };
  }
  return { baseUrl: url.origin, token, downloadDir: env.CASTHOP_DOWNLOAD_DIR?.trim() || process.cwd() };
}

export class CasthopApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

export async function casthopRequest(
  cfg: CasthopEnv,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json?: unknown; text?: string; bytes?: Uint8Array; contentType: string }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${cfg.token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("json")) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new CasthopApiError(res.status, path, json.error || `${res.status} ${path}`);
    return { status: res.status, json, contentType };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new CasthopApiError(res.status, path, text || `${res.status} ${path}`);
  }
  if (contentType.startsWith("text/") || contentType.includes("vtt")) {
    return { status: res.status, text: await res.text(), contentType };
  }
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), contentType };
}

export async function saveDownload(cfg: CasthopEnv, filename: string, bytes: Uint8Array): Promise<string> {
  const safe = basename(filename).replaceAll(/[^A-Za-z0-9._-]/g, "_") || "download";
  await mkdir(cfg.downloadDir, { recursive: true });
  const path = join(cfg.downloadDir, safe);
  await writeFile(path, bytes);
  return path;
}
