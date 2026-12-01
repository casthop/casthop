# Casthop website and docs

Static Astro site: marketing home at `/` (and `/pt-BR/`, `/es/`, `/fr/`, `/de/`, `/ja/`) and MDX docs at `/docs/...`. Bun only. Production: [casthop.com](https://casthop.com).

```bash
cd site
bun install
bun run dev       # http://localhost:4321
bun run build     # static output in dist/
bun run preview   # serve dist/ locally
```

## Editing

- UI copy lives in `src/i18n/` (English is the source). The hosted waitlist founding offer is one string in `../shared/hosted-offer.ts` (Worker and site both import it). Docs live in `src/content/docs/<locale>/*.mdx`. Frontmatter: `title`, `description`, `group`, `order`.
- The docs sidebar, "On this page" rail and Ctrl/Cmd-K search are built from those files. The search index is inlined in each docs page, so it works offline.
- Fonts (Instrument Serif, Geist) are self-hosted through `@fontsource`. No runtime requests to third parties.
- `public/studio.png` and `public/guest.png` are copies of `docs/screenshots/` in the repo root. `public/studio-2x.png` is the same studio shot at 2540×1520 for the home-page hero on high-DPI screens.

## Deploy

`dist/` is the static Astro build. `site/wrangler.jsonc` is a Worker named `casthop-site` (so it does not collide with the studio Worker named `casthop`). It serves those files and handles `POST /api/waitlist` plus `GET /api/waitlist/confirm`, `POST /api/event`, and `GET /api/stats`. Bind the same D1 database as the studio Worker (`casthop`). Wrangler 4 reads JSONC in this directory; `pages_build_output_dir` is Pages-only and `wrangler deploy` rejects it.

Waitlist mail uses the Cloudflare Email Sending `EMAIL` binding (`send_email` in this wrangler file) when it is present, then `MAIL_WEBHOOK_URL`, then the local console. `MAIL_FROM` defaults to `waitlist@casthop.com`. Until mail is on, set `WAITLIST_SKIP_CONFIRM_MAIL=1` so signups still succeed; they stay pending and do not count as members. The form says the address was saved. A later signup while still pending resends the confirmation (same IP rate limit). After mail is configured, `WAITLIST_ADMIN_TOKEN` plus `bun scripts/waitlist-resend.mjs` (from the repo root; `CASTHOP_BASE_URL` + token) flushes pending rows. Nothing runs that on a schedule. Set `WAITLIST_SECRET` (or `HOST_KEY_SECRET`) so confirmation links can be signed. Set `PUBLIC_ORIGIN=https://casthop.com`.

Page views use Cloudflare Web Analytics. `casthop-site` is a Worker, so zone auto-injection does not run: set `CF_BEACON_TOKEN` only on the casthop.com deploy (public Worker var). Leave it unset when self-hosting, or set a token from your own Web Analytics property. Clicks on Pricing (`nav_pricing`) and the hero waitlist link (`hero_waitlist`) are counted in D1. `GET /api/stats` with Bearer `STATS_SECRET` returns those daily totals plus waitlist pending and confirmed counts.

```bash
bun run build
bunx wrangler deploy
```
