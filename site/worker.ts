import { CF_BEACON_CSP, injectCloudflareBeacon, sanitizeBeaconToken } from "../shared/cf-beacon";
import { ensureDb } from "../worker/db";
import { handleSiteEvent, handleSiteStats } from "../worker/site-events";
import { handleWaitlistConfirm, handleWaitlistResend, handleWaitlistSignup } from "../worker/waitlist";
import type { WaitlistEnv } from "../worker/waitlist";

export type SiteEnv = WaitlistEnv & {
  ASSETS: Fetcher;
  /** Public Cloudflare Web Analytics token. Unset: no beacon. */
  CF_BEACON_TOKEN?: string;
};

export default {
  async fetch(request: Request, env: SiteEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      await ensureDb(env.DB);
      if (url.pathname === "/api/waitlist" && request.method === "POST") {
        return handleWaitlistSignup(request, env);
      }
      if (url.pathname === "/api/waitlist/confirm" && request.method === "GET") {
        return handleWaitlistConfirm(request, env);
      }
      if (url.pathname === "/api/waitlist/resend" && request.method === "POST") {
        return handleWaitlistResend(request, env);
      }
      if (url.pathname === "/api/event" && request.method === "POST") {
        return handleSiteEvent(request, env);
      }
      if (url.pathname === "/api/stats" && request.method === "GET") {
        return handleSiteStats(request, env);
      }
      return new Response("method not allowed", { status: 405 });
    }
    return serveSite(request, env);
  },
};

async function serveSite(request: Request, env: SiteEnv): Promise<Response> {
  const res = await env.ASSETS.fetch(request);
  const token = sanitizeBeaconToken(env.CF_BEACON_TOKEN);
  if (!token) return res;
  const type = res.headers.get("content-type") ?? "";
  if (!type.toLowerCase().includes("text/html")) return res;
  const html = await res.text();
  const next = injectCloudflareBeacon(html, token);
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  if (!headers.has("content-security-policy")) {
    headers.set("Content-Security-Policy", CF_BEACON_CSP);
  }
  return new Response(next, { status: res.status, headers });
}
