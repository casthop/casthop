import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_MAIL_FROM, MailSendError, mailerFor } from "../worker/mail.ts";

type Sent = { from: string; to: string; subject: string; text: string };

function mockEmail(fail?: Error): { EMAIL: SendEmail; sent: Sent[] } {
  const sent: Sent[] = [];
  const EMAIL: SendEmail = {
    async send(message) {
      if (!("subject" in message)) throw new TypeError("expected builder");
      if (fail) throw fail;
      const from = typeof message.from === "string" ? message.from : message.from.email;
      const to = typeof message.to === "string" ? message.to : "";
      sent.push({ from, to, subject: message.subject, text: message.text ?? "" });
      return { messageId: "test" };
    },
  };
  return { EMAIL, sent };
}

test("mailer uses the EMAIL binding with the default from address", async () => {
  const { EMAIL, sent } = mockEmail();
  await mailerFor({ EMAIL }).send({ to: "ada@example.com", subject: "Hello", text: "Confirm" });
  assert.deepEqual(sent, [
    { from: DEFAULT_MAIL_FROM, to: "ada@example.com", subject: "Hello", text: "Confirm" },
  ]);
});

test("mailer uses MAIL_FROM when the EMAIL binding is set", async () => {
  const { EMAIL, sent } = mockEmail();
  await mailerFor({ EMAIL, MAIL_FROM: " hello@casthop.com " }).send({
    to: "ada@example.com",
    subject: "Hello",
    text: "Confirm",
  });
  assert.equal(sent[0]?.from, "hello@casthop.com");
});

test("mailer prefers EMAIL over MAIL_WEBHOOK_URL", async () => {
  const { EMAIL, sent } = mockEmail();
  let webhookHits = 0;
  const prev = globalThis.fetch;
  globalThis.fetch = (async () => {
    webhookHits += 1;
    return new Response("ok");
  }) as typeof fetch;
  try {
    await mailerFor({ EMAIL, MAIL_WEBHOOK_URL: "https://mail.test/send" }).send({
      to: "ada@example.com",
      subject: "Hello",
      text: "Confirm",
    });
  } finally {
    globalThis.fetch = prev;
  }
  assert.equal(sent.length, 1);
  assert.equal(webhookHits, 0);
});

test("mailer wraps EMAIL send failures as MailSendError", async () => {
  const { EMAIL } = mockEmail(new Error("E_RATE_LIMIT_EXCEEDED"));
  await assert.rejects(
    () => mailerFor({ EMAIL }).send({ to: "ada@example.com", subject: "Hello", text: "Confirm" }),
    (err: unknown) => {
      assert.ok(err instanceof MailSendError);
      assert.equal(err.message, "E_RATE_LIMIT_EXCEEDED");
      return true;
    },
  );
});
