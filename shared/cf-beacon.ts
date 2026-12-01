/** Official Cloudflare Web Analytics snippet. Token is public; unset means no script. */

export const CF_BEACON_SCRIPT_SRC = "https://static.cloudflareinsights.com/beacon.min.js";

export const CF_BEACON_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** Lets the beacon load and report if the site sets a CSP. */
export const CF_BEACON_CSP =
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com https://static.cloudflareinsights.com";

export function sanitizeBeaconToken(raw: string | undefined | null): string | null {
  const token = raw?.trim() ?? "";
  if (!CF_BEACON_TOKEN_RE.test(token)) return null;
  return token;
}

export function cloudflareBeaconSnippet(raw: string | undefined | null): string | null {
  const token = sanitizeBeaconToken(raw);
  if (!token) return null;
  return `<script defer src="${CF_BEACON_SCRIPT_SRC}" data-cf-beacon='{"token":"${token}"}'></script>`;
}

export function injectCloudflareBeacon(html: string, raw: string | undefined | null): string {
  const snippet = cloudflareBeaconSnippet(raw);
  if (!snippet) return html;
  if (html.includes(CF_BEACON_SCRIPT_SRC)) return html;
  const close = html.lastIndexOf("</body>");
  if (close === -1) return html + snippet;
  return `${html.slice(0, close)}${snippet}${html.slice(close)}`;
}
