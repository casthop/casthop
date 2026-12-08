# Changelog

User-facing changes, grouped by tagged release.

## [Unreleased]

### Features

- Hosts can connect an X account in Destinations (OAuth 2.0) and go live on X without pasting a stream key. Casthop creates or reuses a stream source, starts the broadcast with the studio title and chat setting, and ends it on Stop. X comments show in studio chat with an X badge and can be pinned. If the account cannot go live, that destination fails with a plain message and the others keep running. Unset `X_CLIENT_ID` / `X_CLIENT_SECRET` hides Connect X. ([#154](https://github.com/casthop/casthop/issues/154))

## [0.4.0] - 2026-12-04

Features added since 0.3.0.

### Features

- Hosts can put up Starting soon, Be right back, and Thanks for watching screens in one click, with an optional image or looping MP4/WebM and a short title. Starting soon can count down to a chosen time and optionally switch back to the stage at zero. Cameras and mics stay off the stream and recording while a screen is up; people in the studio can still talk. The screen is drawn on both 16:9 and 9:16 outputs. ([#138](https://github.com/casthop/casthop/pull/138))
- Screen share can include tab or system audio where the browser allows it, published as its own track with echo cancellation and noise suppression off. The host gets a volume slider and mute, applied in the compositor so a guest share is mixed even if that guest's browser never picked up the fader. A short hint appears when the share has picture but no sound (for example a window on macOS). Shared audio goes into the program, the RTMP output, and the mixed recording. ([#152](https://github.com/casthop/casthop/pull/152))
- Studio chat shows YouTube Super Chats, Super Stickers, new members and gifted memberships, Twitch subs and bits, and Kick subs. A filter shows chat, alerts, or both. Hosts can pin an alert onto the video the same way as a comment. Alerts are stored with the show chat and returned by `GET /api/studios/:id/chat` and the MCP `get_chat` tool. ([#132](https://github.com/casthop/casthop/pull/132))
- Hosts can run a live poll with 2 to 5 options. Viewers vote in YouTube, Twitch, Kick, and studio chat by typing 1, 2, 3 (one vote per viewer per platform). A results bar can be shown on the stream and hidden again. Results stay with the show, with a CSV export from the studio, HTTP API, and MCP server. ([#131](https://github.com/casthop/casthop/pull/131))
- Hosted Casthop waitlist on the marketing site, with founding pricing for people who join. Signups stay pending until a confirmation link is clicked. If mail is off, the form says the address was saved; a later signup or a manual resend can send the mail once it is configured. Self-hosting stays free. ([#133](https://github.com/casthop/casthop/pull/133))
- Waitlist confirmation mail can use a Cloudflare Email Sending `EMAIL` binding. `MAIL_FROM` defaults to `waitlist@casthop.com`. ([#134](https://github.com/casthop/casthop/pull/134))
- Pricing in the marketing site nav, scrolling to the hosted waitlist. ([#135](https://github.com/casthop/casthop/pull/135))
- Optional Cloudflare Web Analytics beacon on the marketing site via `CF_BEACON_TOKEN` (unset by default; self-hosters leave it empty). ([#135](https://github.com/casthop/casthop/pull/135))

### Fixes

- The `ws` package is pinned to 8.23.0, which includes the fix for GHSA-37g9-w4hg-h9qr. ([#136](https://github.com/casthop/casthop/pull/136))

### Dependencies

- Several JavaScript and Rust dependencies were updated, including lucide-react, Vite, and crates used by the casthop-hot bench worker.

## [0.3.0] - 2026-12-01

Features added since 0.2.0.

### Features

- Live captions (English, off by default). Each speaker's speech is transcribed in their own browser by a small on-device model (Web Worker, loaded only when captions are on; model files self-hosted, no audio leaves the device). Text is batched into the studio, can be drawn on the program or kept off the stream, and is saved as `captions.vtt` in the Recordings panel. Devices that cannot run it show a short message. Settings shows the caption controls only when the model files are installed (in `public/captions/` or at `VITE_CAPTION_*` URLs). Saved captions are timed from the start of the recording. ([#71](https://github.com/casthop/casthop/pull/71))
- Guest join checks camera, microphone, and connection before backstage. Each row shows ok or a problem; guests can still join. A virtual mic (Voicemod, VB-Audio/VB-Cable, BlackHole, Krisp, NVIDIA Broadcast) gets a short hint to pick the real one. ([#119](https://github.com/casthop/casthop/pull/119))
- Hosts can play an MP4 or WebM on stage from a local file. Decode stays in the browser (`<video>` + `captureStream`), not screen share, so the clip is a real tile in the 16:9 and 9:16 mix with play, pause, and stop. Audio goes into the program at a reduced level. ([#120](https://github.com/casthop/casthop/pull/120))
- Hosts can issue a one-time guest link from Invite guest. It expires (24 hours by default, or 1 hour / 7 days), can be revoked, and cannot be reused by anyone else after that guest joins. The same guest can reconnect. The usual reusable link stays on unless the host turns it off. ([#121](https://github.com/casthop/casthop/pull/121))
- Hosts and co-hosts can hold Talk on a person's tile (or T while hovering it) to talk privately to that one person. LiveKit only lets that person subscribe; a guest cannot publish a talkback track. The audio stays off the program mix, stream, recordings, clips, and 9:16 output. The listener sees “Producer is talking” until the button is released. ([#122](https://github.com/casthop/casthop/pull/122))
- Hosts and co-hosts see a live mic level on every tile (stage and backstage) and a named alert if a person's mic stops, stays silent while unmuted, or clips. Poor LiveKit connection quality is shown on the tile. Alerts offer a Change mic request; that person picks the device in their browser. None of this goes into the stream, program mix, or recordings. ([#126](https://github.com/casthop/casthop/pull/126))
- Hosts can create and revoke API tokens (read, or read and write) on the home page. The secret is shown once and stored as a hash. Tokens can list and create studios, set destinations, go live or stop, and fetch recordings, per-person tracks, clips, captions, and chat. Stream keys are never returned. A small stdio MCP server in `packages/mcp` wraps the same HTTP API for Claude Desktop and Cursor. Docs: [API](docs/api.md). ([#127](https://github.com/casthop/casthop/pull/127))

### Fixes

- The Go Live e2e job retries once if Egress hangs before RTMP starts. ([#123](https://github.com/casthop/casthop/pull/123))

## [0.2.0] - 2026-11-29

Security fixes and bug fixes since 0.1.0.

### Security

- A studio refuses socket upgrades when it does not exist and caps open sockets at 256. A signed-in host or co-host, or a guest who has joined and sends their guest secret in `Sec-WebSocket-Protocol`, may hold at most 4 sockets each, so a team behind one office or carrier address is not locked out; joined guests from one network share at most 32 (two for each of the 16 guest slots a network can have). A socket with no valid credential counts against its network instead (an IPv4 address or IPv6 /64), at most 8, so one client cannot fill the room. The per-network cap does not apply when the client IP is unknown (`local`, such as `bun run dev` or a self-hosted Worker that does not trust forwarded headers); those still use the 256 room cap. Every state write goes to each socket. Chat text and names drop control characters, which were invisible but six bytes each in every broadcast. ([#99](https://github.com/casthop/casthop/pull/99), [#114](https://github.com/casthop/casthop/pull/114), [#117](https://github.com/casthop/casthop/pull/117))
- Two uploads to the same ISO chunk can no longer store bytes the per-track and per-session caps never counted. The first upload reserves the chunk; a second one gets a retryable 429 until it lands. Each attempt writes a key that includes its reservation nonce, so a hung or late R2 put cannot overwrite a retry. ([#80](https://github.com/casthop/casthop/pull/80))
- Sign-in and token rate limits count an IPv6 /64 as one client instead of each address in it. One address gets 20 sign-in mails every 15 minutes from all clients together, then at most one more per minute, so a burst cannot lock the owner out. ([#86](https://github.com/casthop/casthop/pull/86))
- One account can own at most 20 studios (`CASTHOP_MAX_STUDIOS`), and the studio list returns the 200 newest. Sign-up is open, and per-studio recording and Egress limits did not bound one account. ([#103](https://github.com/casthop/casthop/pull/103))
- A guest's publish token lasts 10 minutes instead of 6 hours (the studio renews it before it expires and on reconnect, for guests as well as hosts), and when someone joins the LiveKit room the studio re-applies its own decision: a removed co-host or guest is removed again, and a guest who is not on stage loses publish permission. ([#106](https://github.com/casthop/casthop/pull/106))
- YouTube chat ingest runs only for the studio(s) in the new `YOUTUBE_CHAT_STUDIO_ID`. The YouTube credentials and chat id are deployment-wide, and every account's live studio used to poll them and show that chat. If you use YouTube chat, set this to your studio id. ([#107](https://github.com/casthop/casthop/pull/107))
- Local development is now the explicit `CASTHOP_DEV=1` (in `.dev.vars.example`), not "the LiveKit key is the published one". It turns on the terminal sign-in links and is refused unless LiveKit and `PUBLIC_ORIGIN` are on loopback. **Existing local setups:** add `CASTHOP_DEV=1` to `.dev.vars`, or sign-in mail fails with "no mail sender configured". ([#110](https://github.com/casthop/casthop/pull/110))
- The local MediaMTX HLS (:8888) and playback (:9996) servers allow no browser origin. MediaMTX allows every origin by default, so any page open in the developer's browser could read the live program and the recordings. ([#108](https://github.com/casthop/casthop/pull/108))
- CI rebuilds the committed `.wasm` files from the Rust source in `rust:1.100.0` and fails if the bytes differ, so the binaries every participant's browser runs match the reviewed source. ([#109](https://github.com/casthop/casthop/pull/109))
- The app encodes studio, replay, clip, track and account ids in API paths, and refuses `.` and `..` ids. A crafted link (for example an egress template token whose room is `../auth/logout?x=`) could make the page call other API routes with the visitor's cookie. ([#97](https://github.com/casthop/casthop/pull/97))
- Cookie-authenticated POST, PUT, PATCH and DELETE requests under `/api` are refused when the browser says they come from another origin, including a sibling subdomain or the `http://` version of the site, which SameSite=Lax does not cover. ([#101](https://github.com/casthop/casthop/pull/101))
- RTMP destinations are refused when the host is an internal address in any spelling (IPv4-mapped IPv6, NAT64, decimal, hex, octal or shortened IPv4), a multicast or special-use range, a single-label name, or a name under `.localhost`, `.local`, `.internal`, `.home.arpa`, `.localdomain` or `.lan`. ([#100](https://github.com/casthop/casthop/pull/100))
- ISO chunk uploads need a Content-Length of at most 8 MiB and are refused before the body is read. A streamed upload with no length used to be buffered in full first. ([#96](https://github.com/casthop/casthop/pull/96))
- Co-host invite mail is rate limited: 10 invites per inviting account and 2 per recipient across all studios every 15 minutes. ([#85](https://github.com/casthop/casthop/pull/85))

### Fixed

- The studio list and sign-in look up memberships by account and invites by email through new indexes instead of reading every row in the deployment. ([#98](https://github.com/casthop/casthop/pull/98))
- Clips are always cut from the 16:9 program. A 9:16 destination no longer writes the clip buffer, so clips stop coming out 720x1280. ([#105](https://github.com/casthop/casthop/pull/105))
- Go live with a 9:16 destination no longer starts the portrait compositor several times in a few seconds. It now gets the same start grace as 16:9, only one portrait start or restart runs at a time, and a restart stops any leftover portrait compositor so two never publish to the same RTMP URL. A watch during start grace no longer treats the 9:16 egress as already gone just because its id is not the 16:9 one. On a cold first go-live, before any compositor has joined, that used to stop the 9:16 compositor with "Compositor left". ([#102](https://github.com/casthop/casthop/pull/102), [#113](https://github.com/casthop/casthop/pull/113))
- Kick chat was broken after Kick left Pusher. It now uses Kick's public Centrifugo feed and reconnects with a fresh guest token when the old one expires. ([#95](https://github.com/casthop/casthop/pull/95))
- Opening `/studio/:id` as a signed-in co-host invitee now shows the Accept prompt, as the invite email says. It used to show only the guest gate. After accepting, the studio opens as a co-host. Accepting from the guest join page still works. ([#94](https://github.com/casthop/casthop/pull/94))
- The header no longer says Live when every destination has failed to connect. A failed stream no longer counts as output, even with a start time, so the header stays Starting while destinations retry and turns to Live failed once they all fail. ([#93](https://github.com/casthop/casthop/pull/93))

### Docs

- Studio and guest screenshots replaced. ([#115](https://github.com/casthop/casthop/pull/115))

## [0.1.0] - 2026-11-27

Working browser live studio (v0). Control plane is a Cloudflare Worker with Durable Objects and D1. Media plane is LiveKit + Egress + Redis + MediaMTX.

### Added

- Optional hosted-mode hooks for a separate control plane, all off unless their env var is set: a tenant id on studios with a `t/<tenant>/` R2 prefix, a signed sign-in handoff (`/api/auth/external`), `CASTHOP_SIGNIN=external` to turn off magic-link and GitHub sign-in, and a signed `/api/service/*` API to create, list and delete studios and tenants.
- Host studio in the browser: stage, layouts (solo, side by side, screen + cams), screen share, lower-third banner, mic/camera, guest invite.
- Guest join from a link with no account. Up to six people on stage; others wait backstage.
- Accounts: email magic link, optional GitHub OAuth, owner and co-host sessions. Auth matrix for Worker routes.
- RTMP multistream via LiveKit Egress (one transcode, several URLs). Local MediaMTX stand-ins for YouTube, LinkedIn, and X; custom `rtmp:` destinations. Per-destination status and crash retry with backoff.
- Dual output: each destination can take the 16:9 program or a second 9:16 composite (stacked cameras, captions band) from the same studio. Vertical dests get their own Egress encode.
- Egress MP4 recording of the composite.
- While live, a Clip button (and C) saves the last 30 or 60 seconds from the program HLS buffer. Clips list next to replays on the home studio list with download links, and follow the same private/public rules.
- Studio chat in the room. Optional YouTube Live chat ingest while live (`liveChatMessages.list`); hosts can pin a comment onto the compositor overlay. X and LinkedIn comments are not wired.
- Twitch and Kick chat in the same panel while live. Set `TWITCH_CHANNEL` and/or `KICK_CHATROOM_ID`; unset hides them. X chat is not supported yet because X has no free chat API.
- Camera background blur (MediaPipe Selfie Segmenter, on-device, lazy load).
- Rust/WASM RNNoise in an AudioWorklet; WASM layout; Canvas2D compositor as the live default.
- Off-thread program compose (Worker + OffscreenCanvas) when WebCodecs is present.
- Optional compose backends: `?compose=wasm` (CPU), `?compose=webgpu` (Rust), `?compose=webgpu-ts` (TypeScript). Not the live default.
- Chrome compositor perf gate in CI (`PERF=1 bun run test:perf`).
- Studio UI e2e flows and a Go Live → MediaMTX silent-audio release gate.
- Astro marketing site and docs in `site/`.
- `casthop-post` CLI to inspect / remux recordings.
- Studio and marketing site in English, Português (pt-BR), Español, Français, Deutsch, and 日本語. Browser language on first visit, then a dropdown to switch. English is the fallback.
- Separate recordings: each host and guest on stage keeps their own audio/video in the browser, uploaded in chunks during the show, listed next to the mixed MP4 for download.

### Fixed

- A studio whose Go live failed stops polling YouTube chat and closes Twitch and Kick chat until a host presses Retry or End. It used to keep calling YouTube every few seconds, even after everyone left.
- Go live while End is still stopping the stream now gets "still stopping" instead of starting a compositor the stop never sees. End also stops any compositor the studio recorded while it was stopping, so nothing keeps streaming while the studio shows Not live.
- The background egress check no longer undoes a host action that lands while it waits on LiveKit. Taking a guest off stage, turning off a destination, or stopping the stream used to be reverted, and a stopped stream could restart.
- 9:16 destinations need a custom Egress template; overlapping starts share one portrait compositor. An already-enabled 9:16 row still saves if the template is later unset.
- 9:16 start and crash retries follow the same recovery budget as 16:9. A compositor that never beats is timed out.
- Studio tiles attach camera video when the track arrives after the first render.
- Adding a guest to stage before they connect applies once they join LiveKit. Permission errors show in the studio.
- Marketing site header on phones: Docs and GitHub move into a menu, the language switcher shows a short code, and the page no longer scrolls sideways.
- Opening the docs language menu closes the header menu, so the two panels do not stack on phones.

### Changed

- Docs rewritten for new users: step-by-step quick start with expected results, troubleshooting, plain-word configuration with when to change each setting, and self-hosting steps for D1, R2, build and deploy.
- Host studio UI matches the approved dark booth: Geist, a right icon rail, Go live in the top bar, and destination switches in the Go live dialog.
- JS toolchain is Bun (not npm). Vite 8, TypeScript 7, React 19.
- Live pill is `live` only when Egress output is flowing (bytes/duration, or a short settle after RTMP has had time to publish). Starting is shown until then.
- Hot Worker `/api` stays TypeScript after a workers-rs JWT CPU bench did not win.

### Security

- Stream keys and full destination URLs are withheld from guests and public GET / WebSocket state.
- Published LiveKit `devkey` is refused unless LiveKit is loopback.
- Inviting a co-host gives the same answer whether or not the email has an account, and no longer returns that person's account id or name. Existing accounts get the invite mail and become co-hosts when they accept on the studio link or next sign in, not straight away. A co-host can leave a studio.
- Replay, clip and live playlists are checked against the tags casthop and ffmpeg write, and only `index.m3u8` may be a playlist. Lone CR line breaks, text after an `#EXTINF` duration, unquoted `URI=`, interstitials and nested playlists used to get past the check and make viewers' players fetch outside URLs.
- The magic-link response includes the dev sign-in link only when `CASTHOP_DEV_LOGIN=1` is set. Under `bun run dev` the Host header and client IP the old check used are controlled by the client. CI sets the flag; set it in `.dev.vars` to run e2e or `bun run measure` locally.
- One network can no longer take a studio's whole guest join budget or all 64 guest slots. Each network (an IPv4 address or an IPv6 /64) gets up to 10 new guests a minute and 16 slots, and a full studio frees guests who have not been in the room for a minute.
- `bun run dev` listens on `127.0.0.1` only, not every interface. Miniflare's data explorer is off unless you set `X_LOCAL_EXPLORER=true`, and the dev server no longer serves files under `data/`.
- New studios copy `RTMP_YOUTUBE`, `RTMP_LINKEDIN` and `RTMP_X` only when they are loopback stand-ins. A real ingest URL there used to reach every account that created a studio. Studios created earlier keep what they copied; if you set real keys there, rotate them.
- `GET /api/studios/:id/ws` only upgrades to the state socket. It used to pass the caller's query string to the studio, so a signed-out caller could run internal actions such as `watch`. The studio now refuses any action that is not a POST or PUT from the Worker.
- Only the host, co-hosts and guests on stage can start a per-person (ISO) recording. Guests waiting off stage used to be able to fill the session's track slots and push earlier recordings out of storage.
