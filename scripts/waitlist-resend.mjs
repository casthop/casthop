#!/usr/bin/env bun
// Resend waitlist confirmation mail to pending rows. Manual only; nothing
// calls this on a schedule. Needs CASTHOP_BASE_URL and WAITLIST_ADMIN_TOKEN.
// Optional email argument sends to that pending address only.
const base = (process.env.CASTHOP_BASE_URL ?? "").replace(/\/$/, "");
const token = process.env.WAITLIST_ADMIN_TOKEN ?? "";
if (!base || !token) {
  console.error("Set CASTHOP_BASE_URL and WAITLIST_ADMIN_TOKEN");
  process.exit(2);
}
const email = process.argv[2];
const res = await fetch(`${base}/api/waitlist/resend`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  },
  body: JSON.stringify(email ? { email } : {}),
});
const text = await res.text();
if (!res.ok) {
  console.error(res.status, text);
  process.exit(1);
}
console.log(text);
