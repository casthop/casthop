import type { Env, LayoutId } from "./types";
import { layoutToEgress } from "./types";
import {
  isComposerIdentity,
  parseParticipantIdentities,
  parseRoomTracks,
  publicError,
  START_EGRESS_TIMEOUT_MS,
  type RoomTrack,
} from "./egress";
import {
  bytesToB64Url,
  hmacSha256B64Url,
  isHostIdentity,
  randomId,
  sha256hex,
  TALKBACK_TRACK_NAME,
  timingSafeEqual,
} from "./security";

/** JWT mint/verify only needs the LiveKit API pair. */
export type LivekitKeys = Pick<Env, "LIVEKIT_API_KEY" | "LIVEKIT_API_SECRET">;

export { randomId, sha256hex };

function jsonToB64Url(obj: unknown): string {
  return bytesToB64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

type VideoGrant = {
  room?: string;
  roomJoin?: boolean;
  roomCreate?: boolean;
  roomList?: boolean;
  roomAdmin?: boolean;
  roomRecord?: boolean;
  canPublish?: boolean;
  canSubscribe?: boolean;
  canPublishData?: boolean;
  canPublishSources?: number[];
  canUpdateOwnMetadata?: boolean;
};

/** CAMERA / MICROPHONE / SCREEN_SHARE / SCREEN_SHARE_AUDIO. Guests cannot publish UNKNOWN (talkback). */
export const GUEST_PUBLISH_SOURCES = [1, 2, 3, 4] as const;

/** Host/co-host LiveKit JWTs. Short so a kick cannot be undone with a leftover token. */
export const HOST_TOKEN_TTL_SEC = 10 * 60;
export const GUEST_TOKEN_TTL_SEC = 6 * 60 * 60;
/** A publish grant outlives stage-off for as long as the token lives, so keep it short. */
export const GUEST_STAGE_TOKEN_TTL_SEC = 10 * 60;
export const API_TOKEN_TTL_SEC = 6 * 60 * 60;

async function signJwt(
  apiKey: string,
  apiSecret: string,
  sub: string,
  name: string,
  video: VideoGrant,
  ttlSec: number,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const claims = {
    iss: apiKey,
    sub,
    name,
    nbf: now - 10,
    exp: now + ttlSec,
    jti: crypto.randomUUID(),
    video,
  };
  const unsigned = `${jsonToB64Url(header)}.${jsonToB64Url(claims)}`;
  return `${unsigned}.${await hmacSha256B64Url(apiSecret, unsigned)}`;
}

export async function mintParticipantToken(opts: {
  env: LivekitKeys;
  identity: string;
  name: string;
  room: string;
  canPublish: boolean;
  canPublishData?: boolean;
  roomAdmin?: boolean;
  ttlSec?: number;
}): Promise<string> {
  return signJwt(
    opts.env.LIVEKIT_API_KEY,
    opts.env.LIVEKIT_API_SECRET,
    opts.identity,
    opts.name,
    {
      room: opts.room,
      roomJoin: true,
      canPublish: opts.canPublish,
      canSubscribe: true,
      canPublishData: opts.canPublishData ?? opts.canPublish,
      canUpdateOwnMetadata: false,
      roomAdmin: !!opts.roomAdmin,
      ...(opts.canPublish && !opts.roomAdmin ? { canPublishSources: [...GUEST_PUBLISH_SOURCES] } : {}),
    },
    opts.ttlSec ?? GUEST_TOKEN_TTL_SEC,
  );
}

export async function guestSecretFor(env: Env, studioId: string, identity: string): Promise<string> {
  return hmacSha256B64Url(env.LIVEKIT_API_SECRET, `guest:${studioId}:${identity}`);
}

export async function guestSecretOk(env: Env, studioId: string, identity: string, secret: string): Promise<boolean> {
  if (!secret || !identity) return false;
  const expected = await guestSecretFor(env, studioId, identity);
  return timingSafeEqual(expected, secret);
}

export async function mintApiToken(env: Env, room?: string): Promise<string> {
  return signJwt(
    env.LIVEKIT_API_KEY,
    env.LIVEKIT_API_SECRET,
    "casthop-api",
    "casthop",
    {
      roomCreate: true,
      roomList: true,
      roomAdmin: true,
      roomRecord: true,
      ...(room ? { room } : {}),
    },
    API_TOKEN_TTL_SEC,
  );
}

function twirpTimeoutMs(path: string): number {
  if (path.includes("StartRoomComposite") || path.includes("StopEgress")) return START_EGRESS_TIMEOUT_MS;
  return 8_000;
}

async function twirp<T>(env: Env, path: string, body: unknown, room?: string, timeoutMs?: number): Promise<T> {
  const token = await mintApiToken(env, room);
  const res = await fetch(`${env.LIVEKIT_HTTP_URL}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs ?? twirpTimeoutMs(path)),
  });
  const text = await res.text();
  if (!res.ok) {
    const detail = publicError(text.slice(0, 400)) ?? "request failed";
    throw new Error(`LiveKit ${path} ${res.status}: ${detail}`);
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}

export async function livekitHealth(env: Env): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch(`${env.LIVEKIT_HTTP_URL}/`, { method: "GET" });
    return { ok: res.ok || res.status === 404 || res.status === 200, detail: `http ${res.status}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : "unreachable" };
  }
}

export async function updateParticipantPublish(env: Env, room: string, identity: string, canPublish: boolean): Promise<void> {
  await twirp(
    env,
    "/twirp/livekit.RoomService/UpdateParticipant",
    {
      room,
      identity,
      permission: {
        can_subscribe: true,
        can_publish: canPublish,
        can_publish_data: false,
        can_update_metadata: false,
        ...(canPublish ? { can_publish_sources: [...GUEST_PUBLISH_SOURCES] } : {}),
      },
    },
    room,
  );
}

export async function mutePublishedTrack(env: Env, room: string, identity: string, trackSid: string, muted = true): Promise<void> {
  await twirp(
    env,
    "/twirp/livekit.RoomService/MutePublishedTrack",
    { room, identity, track_sid: trackSid, muted },
    room,
  );
}

export async function updateSubscriptions(
  env: Env,
  room: string,
  identity: string,
  trackSids: string[],
  subscribe: boolean,
): Promise<void> {
  if (!trackSids.length) return;
  await twirp(
    env,
    "/twirp/livekit.RoomService/UpdateSubscriptions",
    { room, identity, track_sids: trackSids, subscribe },
    room,
  );
}

async function ignoreMissing(task: Promise<void>): Promise<void> {
  try {
    await task;
  } catch (err) {
    if (!isParticipantMissingError(err)) throw err;
  }
}

/** Only `talkback.to` may subscribe to a host talkback track. Mute and drop a guest-published one. */
export async function enforceTalkbackTracks(
  env: Env,
  room: string,
  talkback: { from: string; to: string } | null,
  extra?: RoomTrack | null,
): Promise<void> {
  const listed = await listRoomParticipantsRaw(env, room);
  const identities = parseParticipantIdentities(listed);
  const tracks = parseRoomTracks(listed);
  if (extra?.sid && !tracks.some((row) => row.sid === extra.sid)) tracks.push(extra);

  const talkbackTracks = tracks.filter((row) => row.name === TALKBACK_TRACK_NAME);
  for (const track of talkbackTracks) {
    const hostTrack = isHostIdentity(track.identity);
    if (!hostTrack) {
      await ignoreMissing(mutePublishedTrack(env, room, track.identity, track.sid, true));
    }
    const listener = hostTrack && talkback && talkback.from === track.identity ? talkback.to : "";
    for (const identity of identities) {
      if (identity === track.identity || isComposerIdentity(identity)) continue;
      await ignoreMissing(updateSubscriptions(env, room, identity, [track.sid], identity === listener));
    }
  }
}

export function isParticipantMissingError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /participant does not exist|participant not found|not (?:present|found) in (?:the )?room/i.test(text);
}

export function publishPermissionError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return publicError(raw) ?? "could not update stage permissions";
}

/** Delayed retries after the first UpdateParticipant miss, while the guest is still joining LiveKit. */
export const PUBLISH_RETRY_DELAYS_MS = [300, 600, 1200, 2500, 5000];

export type StagePublish = boolean | (() => boolean | Promise<boolean | null>);

async function resolveStagePublish(value: StagePublish): Promise<boolean | null> {
  return typeof value === "function" ? value() : value;
}

export async function retryUpdateParticipantPublish(
  env: Env,
  room: string,
  identity: string,
  canPublish: StagePublish,
  opts?: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void> },
): Promise<void> {
  const delays = opts?.delaysMs ?? PUBLISH_RETRY_DELAYS_MS;
  const sleep = opts?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (const ms of delays) {
    await sleep(ms);
    const on = await resolveStagePublish(canPublish);
    if (on === null) return;
    try {
      await updateParticipantPublish(env, room, identity, on);
      return;
    } catch (err) {
      if (!isParticipantMissingError(err)) throw err;
    }
  }
  throw new Error("participant does not exist");
}

export async function removeParticipant(env: Env, room: string, identity: string): Promise<void> {
  await twirp(env, "/twirp/livekit.RoomService/RemoveParticipant", { room, identity });
}

/** LiveKit `PORTRAIT_H264_720P_30` — 720×1280, one encode for 9:16 destinations. */
export const PORTRAIT_PRESET = 4;
export const PORTRAIT_LAYOUT = "portrait";

export async function startRoomComposite(opts: {
  env: Env;
  room: string;
  layout: LayoutId | typeof PORTRAIT_LAYOUT;
  urls: string[];
  filepath?: string | null;
  timeoutMs?: number;
  preset?: number;
}): Promise<{ egressId: string }> {
  const portrait = opts.layout === PORTRAIT_LAYOUT;
  if (portrait && !opts.env.EGRESS_TEMPLATE_URL) {
    throw new Error("9:16 needs a custom Egress template");
  }
  let layout: string;
  if (opts.layout === PORTRAIT_LAYOUT) {
    layout = PORTRAIT_LAYOUT;
  } else {
    layout = opts.env.EGRESS_TEMPLATE_URL ? opts.layout : layoutToEgress(opts.layout);
  }
  const body: Record<string, unknown> = {
    room_name: opts.room,
    layout,
    preset: opts.preset ?? (portrait ? PORTRAIT_PRESET : 0),
  };
  if (opts.filepath) {
    body.file_outputs = [{ filepath: opts.filepath }];
  }
  if (opts.urls.length) {
    body.stream_outputs = [
      {
        protocol: 1,
        urls: opts.urls,
      },
    ];
  }
  if (opts.env.EGRESS_TEMPLATE_URL) {
    body.custom_base_url = opts.env.EGRESS_TEMPLATE_URL;
  }
  const started = await twirp<{ egress_id?: string; egressId?: string }>(
    opts.env,
    "/twirp/livekit.Egress/StartRoomCompositeEgress",
    body,
    opts.room,
    opts.timeoutMs,
  );
  const egressId = started.egress_id || started.egressId;
  if (!egressId) throw new Error("Egress started but no egress_id in response");
  return { egressId };
}

export async function stopEgress(env: Env, egressId: string, timeoutMs?: number): Promise<void> {
  await twirp(env, "/twirp/livekit.Egress/StopEgress", { egress_id: egressId }, undefined, timeoutMs);
}

export async function updateEgressLayout(env: Env, egressId: string, layout: LayoutId): Promise<void> {
  await twirp(env, "/twirp/livekit.Egress/UpdateLayout", {
    egress_id: egressId,
    layout: env.EGRESS_TEMPLATE_URL ? layout : layoutToEgress(layout),
  });
}

export async function listEgressRaw(env: Env, room: string): Promise<unknown> {
  return twirp(env, "/twirp/livekit.Egress/ListEgress", { room_name: room }, room);
}

export async function listRoomParticipantsRaw(env: Env, room: string): Promise<unknown> {
  return twirp(env, "/twirp/livekit.RoomService/ListParticipants", { room }, room);
}

export async function updateStream(env: Env, egressId: string, add: string[], remove: string[]): Promise<void> {
  if (!add.length && !remove.length) return;
  await twirp(env, "/twirp/livekit.Egress/UpdateStream", {
    egress_id: egressId,
    add_output_urls: add,
    remove_output_urls: remove,
  });
}

function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

async function sha256b64(body: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return bytesToB64(new Uint8Array(d));
}

function bearerToken(header: string): string {
  const trimmed = header.trim();
  if (trimmed.toLowerCase().startsWith("bearer ")) return trimmed.slice(7).trim();
  return trimmed;
}

function b64UrlToBytes(raw: string): Uint8Array {
  const pad = raw.length % 4 === 0 ? "" : "=".repeat(4 - (raw.length % 4));
  const b64 = (raw + pad).replaceAll("-", "+").replaceAll("_", "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function timingEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type ParticipantTokenClaims = {
  identity: string;
  room: string;
};

/** Verify a LiveKit participant JWT (egress Chrome posts this on the heartbeat). */
export async function verifyParticipantToken(env: LivekitKeys, authorization: string | undefined): Promise<ParticipantTokenClaims | null> {
  if (!authorization) return null;
  const token = bearerToken(authorization);
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = await hmacSha256B64Url(env.LIVEKIT_API_SECRET, unsigned);
  const got = parts[2].replace(/=+$/, "");
  if (!timingEqual(expected, got)) return null;
  let claims: { iss?: unknown; sub?: unknown; exp?: unknown; nbf?: unknown; video?: unknown };
  try {
    claims = JSON.parse(new TextDecoder().decode(b64UrlToBytes(parts[1]))) as typeof claims;
  } catch {
    return null;
  }
  if (claims.iss !== env.LIVEKIT_API_KEY) return null;
  if (typeof claims.sub !== "string" || !claims.sub) return null;
  if (typeof claims.exp !== "number") return null;
  const now = Math.floor(Date.now() / 1000);
  if (claims.exp + 10 < now) return null;
  if (typeof claims.nbf === "number" && claims.nbf - 10 > now) return null;
  const video = claims.video && typeof claims.video === "object" ? (claims.video as { room?: unknown }) : null;
  const room = typeof video?.room === "string" ? video.room : "";
  if (!room) return null;
  return { identity: claims.sub, room };
}

export async function verifyLivekitWebhook(env: LivekitKeys, authorization: string | undefined, body: string): Promise<boolean> {
  if (!authorization) return false;
  const token = bearerToken(authorization);
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = await hmacSha256B64Url(env.LIVEKIT_API_SECRET, unsigned);
  const got = parts[2].replace(/=+$/, "");
  if (!timingEqual(expected, got)) return false;
  let claims: { iss?: unknown; exp?: unknown; nbf?: unknown; sha256?: unknown };
  try {
    claims = JSON.parse(new TextDecoder().decode(b64UrlToBytes(parts[1]))) as typeof claims;
  } catch {
    return false;
  }
  if (claims.iss !== env.LIVEKIT_API_KEY) return false;
  if (typeof claims.exp !== "number") return false;
  const now = Math.floor(Date.now() / 1000);
  if (claims.exp + 10 < now) return false;
  if (typeof claims.nbf === "number" && claims.nbf - 10 > now) return false;
  if (typeof claims.sha256 !== "string" || !claims.sha256) return false;
  const digest = await sha256b64(body);
  return timingEqual(claims.sha256, digest);
}

export async function signLivekitWebhook(env: LivekitKeys, body: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const claims = {
    iss: env.LIVEKIT_API_KEY,
    nbf: now - 10,
    exp: now + 60 * 10,
    sha256: await sha256b64(body),
  };
  const unsigned = `${jsonToB64Url(header)}.${jsonToB64Url(claims)}`;
  return `${unsigned}.${await hmacSha256B64Url(env.LIVEKIT_API_SECRET, unsigned)}`;
}
