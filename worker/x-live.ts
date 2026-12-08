import { asIdentity, asName, bytesToB64Url, publicOrigin, randomId } from "./security";
import type { ChatMessage, Env } from "./types";

export const X_API = "https://api.x.com/2";
export const X_AUTHORIZE = "https://x.com/i/oauth2/authorize";
export const X_TOKEN = "https://api.x.com/2/oauth2/token";
export const X_OAUTH_COOKIE = "casthop_xoauth";
export const X_SOURCE_NAME = "Casthop";
export const X_FETCH_MS = 8_000;
export const X_SCOPES = "broadcast.read broadcast.write offline.access users.read";
export const X_DEFAULT_CHAT_OPTION = 2;
export const X_CHAT_POLL_MS = 5_000;

const X_REGIONS = new Set(["us-east-1", "us-west-2"]);

export type XEnv = Pick<Env, "X_CLIENT_ID" | "X_CLIENT_SECRET" | "PUBLIC_ORIGIN">;

export type XTokens = {
  access: string;
  refresh: string;
  expiresAt: number;
};

export type XSource = {
  id: string;
  name: string;
  rtmpsUrl: string;
  streamKey?: string;
};

export type XBroadcast = {
  id: string;
  state: string;
  shareUrl: string;
};

export type XChatPage = {
  comments: Array<ChatMessage & { source: "x" }>;
  pageToken?: string;
  pollAfterMs: number;
};

export type XLiveError = {
  status: number;
  message: string;
};

export function xOauthConfigured(env: XEnv): boolean {
  return Boolean(env.X_CLIENT_ID?.trim() && env.X_CLIENT_SECRET?.trim());
}

export function xChatOption(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 6) return null;
  return n;
}

export function xRedirectUri(env: XEnv, requestUrl: string): string | null {
  const origin = publicOrigin(env, requestUrl);
  return origin ? `${origin}/api/auth/x/callback` : null;
}

export function xPkceVerifier(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return bytesToB64Url(buf);
}

export async function xPkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return bytesToB64Url(new Uint8Array(digest));
}

export async function xAuthorizeUrl(
  env: XEnv,
  requestUrl: string,
  state: string,
  challenge: string,
): Promise<string | null> {
  if (!xOauthConfigured(env)) return null;
  const redirect = xRedirectUri(env, requestUrl);
  if (!redirect) return null;
  const url = new URL(X_AUTHORIZE);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.X_CLIENT_ID!.trim());
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("scope", X_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(obj: Record<string, unknown> | null, key: string): string {
  if (!obj) return "";
  const v = obj[key];
  return typeof v === "string" ? v : "";
}

function dataObj(payload: unknown): Record<string, unknown> | null {
  const obj = asObj(payload);
  return obj ? asObj(obj.data) ?? obj : null;
}

function dataList(payload: unknown): Record<string, unknown>[] {
  const obj = asObj(payload);
  const raw = obj?.data;
  if (!Array.isArray(raw)) return [];
  return raw.map(asObj).filter((row): row is Record<string, unknown> => Boolean(row));
}

function basicAuth(env: XEnv): string {
  return `Basic ${btoa(`${env.X_CLIENT_ID!.trim()}:${env.X_CLIENT_SECRET!.trim()}`)}`;
}

export function xLiveMessage(status: number): string {
  if (status === 401) return "X sign-in expired. Connect the account again.";
  if (status === 403) return "This X account cannot go live.";
  return "Could not go live on X.";
}

export function ingestUrl(rtmpsUrl: string, streamKey: string): string | null {
  const base = rtmpsUrl.trim().replace(/\/+$/, "");
  const key = streamKey.trim().replace(/^\/+/, "");
  if (!base || !key) return null;
  if (!base.startsWith("rtmps://") && !base.startsWith("rtmp://")) return null;
  return `${base}/${key}`;
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null);
}

async function tokenRequest(env: XEnv, body: URLSearchParams): Promise<XTokens | null> {
  try {
    const res = await fetch(X_TOKEN, {
      method: "POST",
      headers: {
        Authorization: basicAuth(env),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      signal: AbortSignal.timeout(X_FETCH_MS),
    });
    if (!res.ok) return null;
    const json = asObj(await readJson(res));
    const access = json ? str(json, "access_token") : "";
    const refresh = json ? str(json, "refresh_token") : "";
    if (!access) return null;
    const expiresIn = json ? Number(json.expires_in) : NaN;
    const ttl = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : 7_200_000;
    return { access, refresh, expiresAt: Date.now() + ttl };
  } catch {
    return null;
  }
}

export async function exchangeXCode(env: XEnv, requestUrl: string, code: string, verifier: string): Promise<XTokens | null> {
  const redirect = xRedirectUri(env, requestUrl);
  if (!redirect || !xOauthConfigured(env)) return null;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
    client_id: env.X_CLIENT_ID!.trim(),
  });
  return tokenRequest(env, body);
}

export async function liveXTokens(
  env: XEnv,
  row: { access_token: string; refresh_token: string; access_expires_at: number },
): Promise<XTokens | null> {
  if (row.access_token && row.access_expires_at - 60_000 > Date.now()) {
    return { access: row.access_token, refresh: row.refresh_token, expiresAt: row.access_expires_at };
  }
  return refreshXToken(env, row.refresh_token);
}

export async function refreshXToken(env: XEnv, refresh: string): Promise<XTokens | null> {
  if (!xOauthConfigured(env) || !refresh.trim()) return null;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refresh.trim(),
    client_id: env.X_CLIENT_ID!.trim(),
  });
  const next = await tokenRequest(env, body);
  if (!next) return null;
  return { ...next, refresh: next.refresh || refresh.trim() };
}

export async function xApi(
  tokens: XTokens,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${tokens.access}` };
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  try {
    const res = await fetch(`${X_API}${path}`, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(X_FETCH_MS),
    });
    return { status: res.status, json: await readJson(res) };
  } catch {
    return { status: 0, json: null };
  }
}

export async function xMe(tokens: XTokens): Promise<{ id: string; username: string } | null> {
  const got = await xApi(tokens, "GET", "/users/me?user.fields=username,name");
  if (got.status !== 200) return null;
  const data = dataObj(got.json);
  const id = data ? str(data, "id") : "";
  const username = data ? str(data, "username") : "";
  if (!id || !username) return null;
  return { id, username: username.replace(/^@/, "").slice(0, 40) };
}

function parseRegion(payload: unknown): string {
  const obj = asObj(payload);
  const data = obj ? asObj(obj.data) : null;
  const region = str(data, "region") || str(obj, "region");
  return X_REGIONS.has(region) ? region : "us-east-1";
}

function parseSource(row: Record<string, unknown> | null): XSource | null {
  if (!row) return null;
  const id = str(row, "id");
  const rtmpsUrl = str(row, "rtmps_url") || str(row, "rtmp_url");
  if (!id) return null;
  const streamKey = str(row, "stream_key");
  return {
    id,
    name: str(row, "name") || X_SOURCE_NAME,
    rtmpsUrl,
    ...(streamKey ? { streamKey } : {}),
  };
}

export async function xRecommendedRegion(tokens: XTokens): Promise<string> {
  const got = await xApi(tokens, "GET", "/region");
  if (got.status !== 200) return "us-east-1";
  return parseRegion(got.json);
}

export async function ensureXSource(tokens: XTokens, preferId?: string): Promise<XSource | XLiveError> {
  if (preferId) {
    const got = await xApi(tokens, "GET", `/sources/${encodeURIComponent(preferId)}`);
    if (got.status === 401 || got.status === 403) {
      return { status: got.status, message: xLiveMessage(got.status) };
    }
    const source = got.status === 200 ? parseSource(dataObj(got.json)) : null;
    if (source) return source;
  }
  const listed = await xApi(tokens, "GET", "/sources");
  if (listed.status === 401 || listed.status === 403) {
    return { status: listed.status, message: xLiveMessage(listed.status) };
  }
  if (listed.status === 200) {
    const sources = dataList(listed.json).map(parseSource).filter((s): s is XSource => Boolean(s));
    const named = sources.find((s) => s.name === X_SOURCE_NAME);
    if (named) return named;
    if (sources[0]) return sources[0];
  }
  const region = await xRecommendedRegion(tokens);
  const created = await xApi(tokens, "POST", "/sources", { name: X_SOURCE_NAME, region });
  if (created.status !== 201 && created.status !== 200) {
    return { status: created.status || 502, message: xLiveMessage(created.status) };
  }
  const source = parseSource(dataObj(created.json));
  if (!source) return { status: 502, message: xLiveMessage(502) };
  return source;
}

export async function xStreamKey(tokens: XTokens, sourceId: string): Promise<string | null> {
  const got = await xApi(tokens, "GET", `/sources/${encodeURIComponent(sourceId)}/stream_key`);
  if (got.status !== 200) return null;
  const data = dataObj(got.json);
  const key = data ? str(data, "stream_key") : "";
  return key || null;
}

export async function xSourceIngest(tokens: XTokens, source: XSource): Promise<string | null> {
  const key = source.streamKey || (await xStreamKey(tokens, source.id));
  let rtmpsUrl = source.rtmpsUrl;
  if (!rtmpsUrl) {
    const got = await xApi(tokens, "GET", `/sources/${encodeURIComponent(source.id)}`);
    const row = got.status === 200 ? parseSource(dataObj(got.json)) : null;
    rtmpsUrl = row?.rtmpsUrl ?? "";
  }
  if (!key || !rtmpsUrl) return null;
  return ingestUrl(rtmpsUrl, key);
}

function parseBroadcast(payload: unknown): XBroadcast | null {
  const data = dataObj(payload);
  if (!data) return null;
  const id = str(data, "id") || str(data, "broadcast_id");
  if (!id) return null;
  return { id, state: str(data, "state"), shareUrl: str(data, "share_url") };
}

export async function startXBroadcast(
  tokens: XTokens,
  body: { sourceId: string; title: string; chatOption: number },
): Promise<{ broadcast: XBroadcast } | { retry: true } | XLiveError> {
  const got = await xApi(tokens, "POST", "/broadcasts", {
    source_id: body.sourceId,
    title: body.title.slice(0, 100),
    chat_option: body.chatOption,
  });
  if (got.status === 200 || got.status === 201) {
    const broadcast = parseBroadcast(got.json);
    if (broadcast) return { broadcast };
  }
  // Some sources refuse Go live until the encoder is sending (typical workflow).
  if (got.status === 409) return { retry: true };
  return { status: got.status || 502, message: xLiveMessage(got.status) };
}

export async function endXBroadcast(tokens: XTokens, broadcastId: string): Promise<boolean> {
  const got = await xApi(tokens, "PUT", `/broadcasts/${encodeURIComponent(broadcastId)}/state`, { state: "END" });
  return got.status === 200;
}

function userMap(payload: unknown): Map<string, { name: string; username: string }> {
  const out = new Map<string, { name: string; username: string }>();
  const obj = asObj(payload);
  const includes = obj ? asObj(obj.includes) : null;
  const users = includes && Array.isArray(includes.users) ? includes.users : [];
  for (const row of users) {
    const user = asObj(row);
    const id = user ? str(user, "id") : "";
    if (!id) continue;
    out.set(id, {
      name: user ? str(user, "name") : "",
      username: user ? str(user, "username") : "",
    });
  }
  return out;
}

export function parseXChatPage(payload: unknown): XChatPage | null {
  const obj = asObj(payload);
  if (!obj) return null;
  const users = userMap(payload);
  const comments: XChatPage["comments"] = [];
  for (const row of dataList(payload)) {
    const id = str(row, "id");
    const text = str(row, "text").trim().slice(0, 400);
    if (!id || !text) continue;
    const authorId = str(row, "author_id");
    const included = authorId ? users.get(authorId) : undefined;
    const name =
      str(row, "author_name") ||
      included?.name ||
      str(row, "author_username") ||
      included?.username ||
      "Viewer";
    const created = str(row, "created_at_ms");
    const at = created ? Number(created) : 0;
    const from = asIdentity(authorId ? `x:${authorId}` : `x:${id}`) || `x:${id}`;
    comments.push({
      id: `x:${id}`.slice(0, 80),
      from,
      name: asName(name, "Viewer"),
      text,
      at: Number.isFinite(at) && at > 0 ? at : 0,
      source: "x",
    });
  }
  const meta = asObj(obj.meta);
  const next = meta ? str(meta, "next_token") : "";
  return { comments, pageToken: next || undefined, pollAfterMs: X_CHAT_POLL_MS };
}

/** Official live chat is the Activity API; this polls GET /2/broadcasts/:id/chat while live. */
export async function pollXChat(
  tokens: XTokens,
  broadcastId: string,
  pageToken?: string,
): Promise<XChatPage | null> {
  const query = new URLSearchParams({
    max_results: "100",
    expansions: "author_id",
    "user.fields": "name,username",
  });
  if (pageToken) query.set("pagination_token", pageToken);
  const got = await xApi(tokens, "GET", `/broadcasts/${encodeURIComponent(broadcastId)}/chat?${query}`);
  if (got.status !== 200) return null;
  return parseXChatPage(got.json);
}

export function newXOauthState(): string {
  return randomId(24);
}
