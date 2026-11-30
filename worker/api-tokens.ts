import type { Context } from "hono";
import type { Account, ApiTokenScope, AppEnv, Env, PublicApiToken } from "./types";
import { accountById, allowRate, apiTokenById, countApiTokensFor, insertApiToken, deleteApiToken, touchApiToken } from "./db";
import { loadSession } from "./auth";
import {
  API_TOKEN_CREATE_MAX,
  API_TOKEN_MAX,
  API_TOKEN_PREFIX,
  API_TOKEN_WINDOW_MS,
  API_TOKENS_PER_ACCOUNT,
  SIGNIN_WINDOW_MS,
  randomId,
  sha256hex,
  stripStreamKeys,
  timingSafeEqual,
} from "./security";

export type Caller = {
  account: Account;
  cookie?: string;
  token?: { id: string; scope: ApiTokenScope };
};

type AppCtx = Context<AppEnv>;

const DUMMY_HASH = "0".repeat(64);
const TOKEN_ID_RE = /^[A-Za-z0-9]{8,24}$/;
const TOKEN_SECRET_RE = /^[A-Za-z0-9]{16,48}$/;

export function parseApiTokenScope(value: unknown): ApiTokenScope | null {
  return value === "read" || value === "write" ? value : null;
}

/** `Authorization: Bearer chp_…` only. JWTs and other secrets are ignored. */
export function bearerApiToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1];
  if (!token.startsWith(API_TOKEN_PREFIX)) return null;
  return token;
}

export function parseApiToken(raw: string): { id: string } | null {
  if (!raw.startsWith(API_TOKEN_PREFIX)) return null;
  const rest = raw.slice(API_TOKEN_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot < 0) return null;
  const id = rest.slice(0, dot);
  const secret = rest.slice(dot + 1);
  if (!TOKEN_ID_RE.test(id) || !TOKEN_SECRET_RE.test(secret)) return null;
  return { id };
}

/**
 * Session cookie first (unchanged). Else a `chp_` bearer token.
 * Returns a 429 Response when that token is over its per-minute cap.
 */
export async function loadCaller(c: AppCtx): Promise<Caller | Response | null> {
  const sess = await loadSession(c);
  if (sess) return { account: sess.account, cookie: sess.cookie };
  const raw = bearerApiToken(c.req.header("Authorization"));
  if (!raw) return null;
  const parsed = parseApiToken(raw);
  if (!parsed) return null;
  const row = await apiTokenById(c.env.DB, parsed.id);
  const hash = await sha256hex(raw);
  const stored = row?.token_hash ?? DUMMY_HASH;
  if (!timingSafeEqual(stored, hash) || !row) return null;
  if (!(await allowRate(c.env.DB, `api:${row.id}`, API_TOKEN_MAX, API_TOKEN_WINDOW_MS))) {
    return c.json({ error: "too many requests" }, 429);
  }
  const account = await accountById(c.env.DB, row.account_id);
  if (!account) return null;
  if (!row.last_used_at || Date.now() - row.last_used_at > API_TOKEN_WINDOW_MS) {
    await touchApiToken(c.env.DB, row.id);
  }
  return { account, token: { id: row.id, scope: row.scope } };
}

export function callerAccount(caller: Caller | Response | null): Account | undefined {
  if (!caller || caller instanceof Response) return undefined;
  return caller.account;
}

export function writeScopeDenied(c: AppCtx, caller: Caller | Response | null): Response | null {
  if (!caller || caller instanceof Response) return null;
  if (caller.token && caller.token.scope !== "write") {
    return c.json({ error: "write scope required" }, 403);
  }
  return null;
}

export async function jsonWithoutStreamKeys(res: Response): Promise<Response> {
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) return res;
  const data: unknown = await res.json();
  return Response.json(stripStreamKeys(data), { status: res.status });
}

export async function issueHostApiToken(
  env: Env,
  accountId: string,
  label: string,
  scope: ApiTokenScope,
): Promise<{ token: PublicApiToken & { token: string } } | { error: string; status: 429 }> {
  if (!(await allowRate(env.DB, `apitoken:${accountId}`, API_TOKEN_CREATE_MAX, SIGNIN_WINDOW_MS))) {
    return { error: "too many tokens", status: 429 };
  }
  const existing = await countApiTokensFor(env.DB, accountId);
  if (existing >= API_TOKENS_PER_ACCOUNT) return { error: "token limit reached", status: 429 };
  const id = randomId(12);
  const secret = randomId(32);
  const token = `${API_TOKEN_PREFIX}${id}.${secret}`;
  const tokenHash = await sha256hex(token);
  const createdAt = Date.now();
  await insertApiToken(env.DB, {
    id,
    accountId,
    tokenHash,
    label,
    scope,
    createdAt,
  });
  return { token: { id, label, scope, createdAt, lastUsedAt: null, token } };
}

export async function revokeHostApiToken(env: Env, id: string, accountId: string): Promise<boolean> {
  if (!TOKEN_ID_RE.test(id)) return false;
  return deleteApiToken(env.DB, id, accountId);
}
