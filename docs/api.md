# Casthop HTTP API and MCP

Scripts and AI agents can drive a self-hosted Casthop with an API token. This is on by default. There is no extra plan.

Create and revoke tokens on the home page after you sign in. The secret is shown once. Casthop stores only a SHA-256 hash and compares it in constant time. A token can only see studios that account owns or co-hosts.

## Token

Send it as a header, never as a query string:

```
Authorization: Bearer chp_<id>.<secret>
```

| Scope | What it can do |
|---|---|
| `read` | List and get studios, recordings, per-person tracks, clips, replays, `captions.vtt`, the chat log, and polls |
| `write` | Everything in `read`, plus create a studio, set destinations, go live or stop, and start or end a poll |

Every call with a token is limited to 120 requests per minute for that token. Go live and stop need `write`.

Do not put the token in URLs or logs. Destination stream keys are never returned in API responses, even for a write token. Cookie sign-in for the studio UI is unchanged; a signed-in host still sees full RTMP URLs on `GET /api/studios/:id`.

## Endpoints

Base URL is your site (`http://127.0.0.1:5173` locally). JSON unless noted.

| Method | Path | Scope | Notes |
|---|---|---|---|
| GET | `/api/studios` | read | Studios this account can host |
| POST | `/api/studios` | write | Body `{ "title": "…" }` |
| GET | `/api/studios/:id` | read | State, people, masked destinations. No stream keys |
| POST | `/api/studios/:id/destinations` | write | Body `{ "destinations": [{ "id", "kind", "label", "url", "enabled", "aspect" }] }`. `kind` is `youtube`, `linkedin`, `x`, or `custom`. `aspect` is `landscape` or `portrait`. Omit `url` to keep the stored key. An OAuth-managed X destination never returns `url`. |
| POST | `/api/studios/:id/x` | write | `{ "disconnect": true }` or `{ "chatOption": 0–6 }`. 404 if `X_CLIENT_ID` / `X_CLIENT_SECRET` are unset. Connecting an account is a browser OAuth redirect (`GET /api/studios/:id/x/connect`), not this token API. |
| POST | `/api/studios/:id/live` | write | `{ "live": true }` or `{ "live": false }` |
| GET | `/api/studios/:id/recordings` | read | Mixed filename (on the Egress machine), captions, polls, per-person tracks |
| GET | `/api/studios/:id/recordings/iso/:trackId` | read | Download a per-person recording |
| GET | `/api/studios/:id/recordings/captions.vtt` | read | WebVTT |
| GET | `/api/studios/:id/chat` | read | `{ "messages": […] }` last 100 lines. Super Chats, memberships and subs include `alert` (`kind`, optional `amount` and `tier`) |
| GET | `/api/studios/:id/polls` | read | `{ "polls": […] }` current and saved polls |
| POST | `/api/studios/:id/polls` | write | `{ "question": "…", "options": ["A", "B"] }` (2 to 5). Starts the poll. Viewers vote in chat with `1`, `2`, `3` |
| GET | `/api/studios/:id/polls/:pollId` | read | One poll with counts |
| POST | `/api/studios/:id/polls/:pollId` | write | `{ "end": true }` or `{ "show": true }` / `{ "show": false }` for the results bar on the stream |
| GET | `/api/studios/:id/polls/:pollId/csv` | read | CSV export |
| GET | `/api/studios/:id/clips` | read | Clips from this studio |
| GET | `/api/clips/:cid/file` | read | Download a clip |
| GET | `/api/studios/:id/replays` | read | HLS of the mixed show after ingest |
| GET | `/api/replays/:rid/hls/index.m3u8` | read | Replay playlist |

The mixed MP4 from Egress lives in `data/recordings/` on the media host. Publish it as a replay (`casthop-post hls`, then `POST /api/studios/:id/replays` with a session cookie) if you want it through this API.

Manage tokens with a session cookie, not with another API token:

| Method | Path |
|---|---|
| GET | `/api/tokens` |
| POST | `/api/tokens` body `{ "label": "Claude", "scope": "write" }` — returns `{ "token": "chp_…", … }` once |
| DELETE | `/api/tokens/:id` |

## MCP (Claude Desktop and Cursor)

`packages/mcp` is a small local stdio server. It wraps the HTTP API. Set `CASTHOP_BASE_URL` and `CASTHOP_API_TOKEN`. Optional `CASTHOP_DOWNLOAD_DIR` for track and clip files (defaults to the working directory). Remote hosts must be `https`; loopback (`127.0.0.1`, `localhost`, `[::1]`) may use `http`.

From the repo root, with [Bun](https://bun.com):

```bash
bun packages/mcp/src/index.ts
```

Cursor (`~/.cursor/mcp.json` or project `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "casthop": {
      "command": "bun",
      "args": ["/absolute/path/to/casthop/packages/mcp/src/index.ts"],
      "env": {
        "CASTHOP_BASE_URL": "http://127.0.0.1:5173",
        "CASTHOP_API_TOKEN": "chp_…"
      }
    }
  }
}
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "casthop": {
      "command": "bun",
      "args": ["/absolute/path/to/casthop/packages/mcp/src/index.ts"],
      "env": {
        "CASTHOP_BASE_URL": "https://your.site",
        "CASTHOP_API_TOKEN": "chp_…"
      }
    }
  }
}
```

Replace the path and token. Do not commit the token. Tools: `list_studios`, `create_studio`, `get_studio`, `set_destinations`, `go_live`, `stop_live`, `list_recordings`, `download_track`, `get_captions`, `get_chat`, `list_polls`, `create_poll`, `end_poll`, `show_poll`, `get_poll`, `get_poll_csv`, `list_clips`, `download_clip`, `list_replays`.
