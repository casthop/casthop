import { HOSTED_FOUNDING_OFFER } from "../shared/hosted-offer";
import { MailSendError, mailerFor } from "./mail";
import { allowRate, confirmWaitlist, insertWaitlist, listPendingWaitlist, waitlistByEmail, type WaitlistRow } from "./db";
import {
  SIGNIN_WINDOW_MS,
  asEmail,
  hmacSha256B64Url,
  ipBucket,
  localDevMode,
  originAllowed,
  publicOrigin,
  requestIp,
  sha256hex,
  timingSafeEqual,
} from "./security";

export const WAITLIST_IP_MAX = 5;
export const WAITLIST_WINDOW_MS = SIGNIN_WINDOW_MS;
export const WAITLIST_CONFIRM_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const WAITLIST_RESEND_MAX = 25;
export const WAITLIST_USE_CASES = ["podcast", "webinars", "shows", "other"] as const;
export type WaitlistUseCase = (typeof WAITLIST_USE_CASES)[number];

export type WaitlistEnv = {
  DB: D1Database;
  EMAIL?: SendEmail;
  MAIL_FROM?: string;
  MAIL_WEBHOOK_URL?: string;
  MAIL_WEBHOOK_TOKEN?: string;
  PUBLIC_ORIGIN?: string;
  CASTHOP_DEV?: string;
  CASTHOP_TRUST_FORWARDED?: string;
  HOST_KEY_SECRET?: string;
  LIVEKIT_API_SECRET?: string;
  WAITLIST_SECRET?: string;
  /** "1" skips the confirmation email. Signup stays pending. */
  WAITLIST_SKIP_CONFIRM_MAIL?: string;
  /** Bearer token for POST /api/waitlist/resend. Unset: that route 404s. */
  WAITLIST_ADMIN_TOKEN?: string;
  /** Bearer token for GET /api/stats. Unset: that route 404s. */
  STATS_SECRET?: string;
};

export function waitlistMailEnabled(env: WaitlistEnv): boolean {
  if (env.WAITLIST_SKIP_CONFIRM_MAIL === "1") return false;
  if (env.EMAIL) return true;
  if (env.MAIL_WEBHOOK_URL?.trim()) return true;
  return localDevMode(env);
}

export function waitlistSigningSecret(env: WaitlistEnv): string | null {
  const secret = env.WAITLIST_SECRET?.trim() || env.HOST_KEY_SECRET?.trim() || env.LIVEKIT_API_SECRET?.trim();
  return secret || null;
}

export async function signWaitlistConfirmToken(env: WaitlistEnv, email: string, exp: number): Promise<string | null> {
  const secret = waitlistSigningSecret(env);
  if (!secret) return null;
  const payload = bytesToB64UrlUtf8(JSON.stringify({ e: email, exp }));
  const sig = await hmacSha256B64Url(secret, `waitlist:${payload}`);
  return `${payload}.${sig}`;
}

export async function readWaitlistConfirmToken(
  env: WaitlistEnv,
  token: string,
  now = Date.now(),
): Promise<{ email: string } | null> {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return null;
  const secret = waitlistSigningSecret(env);
  if (!secret) return null;
  const expected = await hmacSha256B64Url(secret, `waitlist:${payload}`);
  if (!timingSafeEqual(sig, expected)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(b64UrlToUtf8(payload));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rec = parsed as { e?: unknown; exp?: unknown };
  const email = asEmail(rec.e);
  if (!email || typeof rec.exp !== "number" || !Number.isFinite(rec.exp) || rec.exp < now) return null;
  return { email };
}

export async function handleWaitlistSignup(request: Request, env: WaitlistEnv): Promise<Response> {
  if (!originAllowed(request)) return Response.json({ error: "bad origin" }, { status: 403 });
  const ip = requestIp({ req: { raw: request }, env });
  const client = ipBucket(ip);
  if (!(await allowRate(env.DB, `waitlist:ip:${client}`, WAITLIST_IP_MAX, WAITLIST_WINDOW_MS))) {
    return Response.json({ error: "too many attempts" }, { status: 429 });
  }
  const body = await readWaitlistBody(request);
  if (filledHoneypot(body)) return signupJson(false);
  const email = asEmail(body.email);
  if (!email) return Response.json({ error: "valid email required" }, { status: 400 });
  const useCase = parseUseCase(body.use_case ?? body.useCase);
  if ((body.use_case ?? body.useCase) && !useCase) {
    return Response.json({ error: "unknown use" }, { status: 400 });
  }
  const source = parseSource(body.source);
  const existing = await waitlistByEmail(env.DB, email);
  if (existing) return pendingSignupResponse(request, env, existing);
  const now = Date.now();
  try {
    await insertWaitlist(env.DB, {
      email,
      useCase,
      source,
      createdAt: now,
      confirmedAt: null,
    });
  } catch {
    const raced = await waitlistByEmail(env.DB, email);
    if (raced) return pendingSignupResponse(request, env, raced);
    throw new Error("waitlist insert failed");
  }
  const emailed = await sendConfirmMail(request, env, email, now);
  return signupJson(emailed);
}

export async function handleWaitlistConfirm(request: Request, env: WaitlistEnv): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const parsed = token ? await readWaitlistConfirmToken(env, token) : null;
  const origin = publicOrigin(env, request.url) ?? originOf(request.url);
  const home = `${origin}/#waitlist`;
  if (!parsed) return confirmPage("This link is invalid or has expired.", home, 400);
  const row = await waitlistByEmail(env.DB, parsed.email);
  if (!row) return confirmPage("This link is invalid or has expired.", home, 400);
  if (!row.confirmedAt) await confirmWaitlist(env.DB, parsed.email, Date.now());
  return confirmPage("You're on the list.", home, 200);
}

/** Manual only. Off (404) unless WAITLIST_ADMIN_TOKEN is set. Does not run on a schedule. */
export async function handleWaitlistResend(request: Request, env: WaitlistEnv): Promise<Response> {
  const expected = env.WAITLIST_ADMIN_TOKEN?.trim() ?? "";
  if (!expected) return Response.json({ error: "not found" }, { status: 404 });
  const header = request.headers.get("Authorization") ?? "";
  const got = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!(await adminTokensMatch(got, expected))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!originAllowed(request)) return Response.json({ error: "bad origin" }, { status: 403 });
  const ip = requestIp({ req: { raw: request }, env });
  const client = ipBucket(ip);
  if (!(await allowRate(env.DB, `waitlist-resend:ip:${client}`, WAITLIST_IP_MAX, WAITLIST_WINDOW_MS))) {
    return Response.json({ error: "too many attempts" }, { status: 429 });
  }
  if (!waitlistMailEnabled(env)) {
    return Response.json({ error: "mail not configured" }, { status: 503 });
  }
  const body = await readWaitlistBody(request);
  let rows: WaitlistRow[];
  if (body.email) {
    const email = asEmail(body.email);
    if (!email) return Response.json({ error: "valid email required" }, { status: 400 });
    const row = await waitlistByEmail(env.DB, email);
    rows = row && !row.confirmedAt ? [row] : [];
  } else {
    rows = await listPendingWaitlist(env.DB, WAITLIST_RESEND_MAX);
  }
  const now = Date.now();
  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    if (await sendConfirmMail(request, env, row.email, now)) sent += 1;
    else failed += 1;
  }
  return Response.json({ ok: true, sent, failed, pending: rows.length });
}

async function adminTokensMatch(got: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256hex(got), sha256hex(expected)]);
  return timingSafeEqual(a, b);
}

async function pendingSignupResponse(
  request: Request,
  env: WaitlistEnv,
  row: { email: string; confirmedAt: number | null },
): Promise<Response> {
  if (row.confirmedAt) return signupJson(false);
  const emailed = await sendConfirmMail(request, env, row.email, Date.now());
  return signupJson(emailed);
}

function signupJson(emailed: boolean): Response {
  return Response.json({ ok: true, emailed });
}

async function sendConfirmMail(request: Request, env: WaitlistEnv, email: string, now: number): Promise<boolean> {
  const origin = publicOrigin(env, request.url);
  const canMail = waitlistMailEnabled(env) && origin && waitlistSigningSecret(env);
  if (!canMail || !origin) return false;
  const token = await signWaitlistConfirmToken(env, email, now + WAITLIST_CONFIRM_TTL_MS);
  if (!token) return false;
  const confirmUrl = `${origin}/api/waitlist/confirm?token=${encodeURIComponent(token)}`;
  try {
    await mailerFor(env).send({
      to: email,
      subject: "Confirm your Casthop waitlist spot",
      text: [
        "Confirm this address for the hosted Casthop waitlist. We will not send anything else until hosted Casthop is ready.",
        "",
        HOSTED_FOUNDING_OFFER,
        "",
        confirmUrl,
        "",
        "This link expires in 30 days.",
      ].join("\n"),
    });
    return true;
  } catch (err) {
    if (err instanceof MailSendError) return false;
    throw err;
  }
}

async function readWaitlistBody(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    return body as Record<string, unknown>;
  }
  if (type.includes("form")) {
    const form = await request.formData().catch(() => null);
    if (!form) return {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  }
  return {};
}

function filledHoneypot(body: Record<string, unknown>): boolean {
  const company = typeof body.company === "string" ? body.company.trim() : "";
  const website = typeof body.website === "string" ? body.website.trim() : "";
  return Boolean(company || website);
}

function parseUseCase(value: unknown): WaitlistUseCase | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") return null;
  return (WAITLIST_USE_CASES as readonly string[]).includes(value) ? (value as WaitlistUseCase) : null;
}

function parseSource(value: unknown): string {
  if (typeof value !== "string") return "site";
  const source = value.trim().slice(0, 40);
  if (!source || !/^[a-zA-Z0-9._:-]+$/.test(source)) return "site";
  return source;
}

function originOf(requestUrl: string): string {
  try {
    return new URL(requestUrl).origin;
  } catch {
    return "";
  }
}

function bytesToB64UrlUtf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function b64UrlToUtf8(s: string): string {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replaceAll("-", "+").replaceAll("_", "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function confirmPage(title: string, home: string, status: number): Response {
  const safeTitle = escapeHtml(title);
  const safeHome = escapeHtml(home);
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle} · Casthop</title>
<style>
  html,body{margin:0;min-height:100%;background:#07080b;color:#b4b8c2;font-family:Arial,system-ui,sans-serif}
  main{max-width:36rem;margin:0 auto;padding:28px}
  h1{margin:18vh 0 12px;font-size:clamp(2rem,6vw,3.5rem);letter-spacing:-.04em;font-weight:650;color:#f5f6f8;line-height:1.1}
  p{font-size:1.1rem;margin:0 0 28px;line-height:1.6}
  a{color:#f5f6f8}
</style>
<main>
  <h1>${safeTitle}</h1>
  <p><a href="${safeHome}">Back to Casthop</a></p>
</main>
`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
