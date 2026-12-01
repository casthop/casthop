import type { Env } from "./types";
import { localDevMode } from "./security";

export const DEFAULT_MAIL_FROM = "waitlist@casthop.com";

export type MailSender = {
  send(opts: { to: string; subject: string; text: string }): Promise<void>;
};

export class MailSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailSendError";
  }
}

export type MailEnv = Pick<Env, "EMAIL" | "MAIL_FROM" | "MAIL_WEBHOOK_URL" | "MAIL_WEBHOOK_TOKEN" | "CASTHOP_DEV">;

/** Cloudflare Email Sending binding first, then MAIL_WEBHOOK_URL, then the local console. */
export function mailerFor(env: MailEnv): MailSender {
  const binding = env.EMAIL;
  if (binding) {
    const from = env.MAIL_FROM?.trim() || DEFAULT_MAIL_FROM;
    return {
      async send(opts) {
        try {
          await binding.send({ from, to: opts.to, subject: opts.subject, text: opts.text });
        } catch (err) {
          const message = err instanceof Error ? err.message : "email send failed";
          throw new MailSendError(message);
        }
      },
    };
  }
  const webhook = env.MAIL_WEBHOOK_URL?.trim();
  if (webhook) {
    const token = env.MAIL_WEBHOOK_TOKEN?.trim();
    return {
      async send(opts) {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        let res: Response;
        try {
          res = await fetch(webhook, { method: "POST", headers, body: JSON.stringify(opts) });
        } catch {
          throw new MailSendError("mail webhook failed");
        }
        if (!res.ok) {
          throw new MailSendError(`mail webhook failed: ${res.status}`);
        }
      },
    };
  }
  return {
    async send(opts) {
      if (localDevMode(env)) {
        console.log(`[casthop mail] to=${opts.to}\n${opts.subject}\n${opts.text}`);
        return;
      }
      throw new MailSendError("no mail sender configured; set MAIL_WEBHOOK_URL, or CASTHOP_DEV=1 for local development");
    },
  };
}
