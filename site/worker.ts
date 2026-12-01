import { ensureDb } from "../worker/db";
import { handleWaitlistConfirm, handleWaitlistResend, handleWaitlistSignup } from "../worker/waitlist";
import type { WaitlistEnv } from "../worker/waitlist";

export type SiteEnv = WaitlistEnv & { ASSETS: Fetcher };

export default {
  async fetch(request: Request, env: SiteEnv): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname === "/api/waitlist" ||
      url.pathname === "/api/waitlist/confirm" ||
      url.pathname === "/api/waitlist/resend"
    ) {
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
      return new Response("method not allowed", { status: 405 });
    }
    return env.ASSETS.fetch(request);
  },
};
