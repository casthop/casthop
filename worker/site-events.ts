import { allowRate, bumpSiteEvent, listSiteEvents, utcDay, waitlistCounts } from "./db";
import {
  SIGNIN_WINDOW_MS,
  ipBucket,
  originAllowed,
  requestIp,
  sha256hex,
  timingSafeEqual,
} from "./security";

export const SITE_EVENTS = ["nav_pricing", "hero_waitlist"] as const;
export type SiteEventName = (typeof SITE_EVENTS)[number];

export const SITE_EVENT_IP_MAX = 40;
export const SITE_EVENT_WINDOW_MS = SIGNIN_WINDOW_MS;

export type SiteEventsEnv = {
  DB: D1Database;
  CASTHOP_TRUST_FORWARDED?: string;
  STATS_SECRET?: string;
};

export function isSiteEvent(value: string): value is SiteEventName {
  return (SITE_EVENTS as readonly string[]).includes(value);
}

export async function handleSiteEvent(request: Request, env: SiteEventsEnv): Promise<Response> {
  if (!originAllowed(request)) return Response.json({ error: "bad origin" }, { status: 403 });
  const ip = requestIp({ req: { raw: request }, env });
  const client = ipBucket(ip);
  if (!(await allowRate(env.DB, `site-event:ip:${client}`, SITE_EVENT_IP_MAX, SITE_EVENT_WINDOW_MS))) {
    return Response.json({ error: "too many attempts" }, { status: 429 });
  }
  const name = await readEventName(request);
  if (!name || !isSiteEvent(name)) return Response.json({ error: "unknown event" }, { status: 400 });
  await bumpSiteEvent(env.DB, utcDay(), name);
  return new Response(null, { status: 204 });
}

/** Off (404) unless STATS_SECRET is set. Daily click totals plus waitlist pending/confirmed. */
export async function handleSiteStats(request: Request, env: SiteEventsEnv): Promise<Response> {
  const expected = env.STATS_SECRET?.trim() ?? "";
  if (!expected) return Response.json({ error: "not found" }, { status: 404 });
  const header = request.headers.get("Authorization") ?? "";
  const got = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!(await tokensMatch(got, expected))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const events = await listSiteEvents(env.DB);
  const waitlist = await waitlistCounts(env.DB);
  return Response.json({ events, waitlist });
}

async function tokensMatch(got: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256hex(got), sha256hex(expected)]);
  return timingSafeEqual(a, b);
}

async function readEventName(request: Request): Promise<string | null> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("form")) {
    const form = await request.formData().catch(() => null);
    const event = form?.get("event");
    return typeof event === "string" ? event.trim() : null;
  }
  const text = await request.text().catch(() => "");
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (isSiteEvent(trimmed)) return trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const event = "event" in parsed ? parsed.event : null;
    return typeof event === "string" ? event.trim() : null;
  } catch {
    return null;
  }
}
