import { Hono, type Context } from "hono";
import type { AppEnv, ClipRecord, Env, PublicStudio, ReplayRecord } from "./types";
import { MAX_ON_STAGE } from "./types";
import { StudioDurableObject } from "./studio";
import {
  asEmail,
  asIdentity,
  asName,
  clearCookie,
  cookieValue,
  crossOriginCookieWrite,
  devKeyGuardError,
  devModeGuardError,
  hostIdentityFor,
  INVITE_ACCOUNT_MAX,
  INVITE_EMAIL_MAX,
  ipBucket,
  STUDIO_WS_ID_HEADER,
  STUDIO_WS_IP_HEADER,
  guestSocketCredentials,
  isHostIdentity,
  isSecureRequest,
  OAUTH_COOKIE,
  OAUTH_TTL_MS,
  originAllowed,
  publicOrigin,
  randomId,
  requestIp,
  setCookie,
  SIGNIN_IP_MAX,
  SIGNIN_WINDOW_MS,
  TOKEN_IP_MAX,
  TOKEN_IP_WINDOW_MS,
} from "./security";
import {
  guestSecretFor,
  guestSecretOk,
  livekitHealth,
  GUEST_STAGE_TOKEN_TTL_SEC,
  GUEST_TOKEN_TTL_SEC,
  HOST_TOKEN_TTL_SEC,
  isParticipantMissingError,
  mintParticipantToken,
  publishPermissionError,
  removeParticipant,
  retryUpdateParticipantPublish,
  updateParticipantPublish,
  verifyLivekitWebhook,
  verifyParticipantToken,
} from "./livekit";
import { isComposerIdentity, webhookRoomName } from "./egress";
import {
  accountByEmail,
  accountById,
  allowRate,
  refundRate,
  deleteCohost,
  deleteInvite,
  ensureDb,
  insertInvite,
  insertMember,
  insertReplay,
  insertClip,
  invitesForStudio,
  countReplaysForStudio,
  countClipsForStudio,
  listReplaysForStudio,
  listClipsForStudio,
  listStudiosFor,
  listApiTokensFor,
  maxStudiosPerAccount,
  memberFor,
  membersOf,
  replayById,
  clipById,
  studioById,
  studioXByStudio,
  insertXOauth,
  xOauthByState,
  deleteXOauth,
  upsertStudioX,
  updateReplayVisibility,
  updateClipVisibility,
} from "./db";
import { MailSendError, mailerFor } from "./mail";
import {
  attachSessionCookie,
  consumeMagicToken,
  createSession,
  magicConfirmPage,
  magicLinkPending,
  destroySession,
  finishGithub,
  githubConfigured,
  hostAuth,
  issueMagicLink,
  loadSession,
  startGithub,
} from "./auth";
import {
  callerAccount,
  issueHostApiToken,
  jsonWithoutStreamKeys,
  loadCaller,
  parseApiTokenScope,
  revokeHostApiToken,
  writeScopeDenied,
} from "./api-tokens";
import { destChatConfigured } from "./chat-ingest";
import {
  ensureXSource,
  exchangeXCode,
  newXOauthState,
  xAuthorizeUrl,
  xChatOption,
  xMe,
  xOauthConfigured,
  xPkceChallenge,
  xPkceVerifier,
  X_DEFAULT_CHAT_OPTION,
  X_OAUTH_COOKIE,
} from "./x-live";
import { handleWaitlistConfirm, handleWaitlistResend, handleWaitlistSignup } from "./waitlist";
import { handleSiteEvent, handleSiteStats } from "./site-events";
import {
  guestJoinUrl,
  hashInviteToken,
  parseInviteToken,
  parseInviteTtlHours,
  randomInviteToken,
  type PublicGuestInvite,
} from "./guest-invites";
import {
  concatChunkStream,
  downloadChunkKeys,
  downloadName,
  ISO_CHUNK_MAX,
  ISO_CHUNK_MAX_BYTES,
  ISO_CHUNK_WINDOW_MS,
  ISO_PUT_TIMEOUT_MS,
  isoChunkKey,
  isoPrefix,
  listIsoChunkKeys,
  parseChunkIndex,
  withTimeout,
} from "./iso";
import type { IsoTrack } from "./types";
import {
  applyReplayUsage,
  applyReplayUsageIfUnderCap,
  canViewReplay,
  contentLengthOver,
  deleteReplayPrefix,
  ingestFilesFromBody,
  isHlsFilename,
  MAX_FILE_BYTES,
  MAX_INGEST_BYTES,
  MAX_REPLAYS_PER_STUDIO,
  newReplayId,
  publicReplay,
  putReplayFiles,
  replayUsageCapError,
  replayUsageDelta,
  replayUsageFromFiles,
  replayWouldExceedQuota,
  serveReplayObject,
  parseVisibility,
} from "./replays";
import {
  canViewClip,
  copyLiveSliceToClip,
  deleteClipPrefix,
  deleteLivePrefix,
  liveHlsWritable,
  loadLivePlaylist,
  MAX_CLIPS_PER_STUDIO,
  newClipId,
  parseClipSeconds,
  publicClip,
  putLiveHlsFile,
  serveClipDownload,
  serveClipObject,
  sliceHlsPlaylist,
} from "./clips";

import { handleExternalAuth } from "./external-auth";
import { signinExternal } from "./hosted";
import { service } from "./service";
import { storeFor } from "./tenant";
import { createStudio, studioStub } from "./studios";

export { StudioDurableObject };

export const app = new Hono<AppEnv>();

async function doAction(env: Env, id: string, action: string, body: unknown, method = "POST"): Promise<Response> {
  const stubRef = studioStub(env, id);
  return stubRef.fetch(`https://studio/${id}?action=${encodeURIComponent(action)}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function errorStatus(err: unknown): number | undefined {
  if (err instanceof Error && "status" in err) {
    const status = (err as Error & { status: unknown }).status;
    if (typeof status === "number") return status;
  }
}

function rateError(err: unknown): err is Error & { status: number } {
  return errorStatus(err) === 429;
}

async function studioPublicState(env: Env, id: string): Promise<PublicStudio | null> {
  const res = await studioStub(env, id).fetch(`https://studio/${id}`);
  if (!res.ok) return null;
  return (await res.json()) as PublicStudio;
}

async function readCaller(c: Context<AppEnv>) {
  const loaded = await loadCaller(c);
  if (loaded instanceof Response) return loaded;
  attachSessionCookie(c, loaded?.cookie);
  return loaded;
}

app.use("/api/*", async (c, next) => {
  const err = devKeyGuardError(c.env) ?? devModeGuardError(c.env);
  if (err) return c.json({ error: err }, 503);
  if (crossOriginCookieWrite(c.req.raw, c.env)) return c.json({ error: "bad origin" }, 403);
  await ensureDb(c.env.DB);
  await next();
  const cookie = c.get("sessionCookie");
  if (cookie) c.res.headers.append("Set-Cookie", cookie);
});

app.get("/api/health", async (c) => {
  const lk = await livekitHealth(c.env);
  return c.json({
    ok: lk.ok,
    livekit: { ok: lk.ok },
    maxOnStage: MAX_ON_STAGE,
  });
});

app.get("/api/config", async (c) => {
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const studioId = c.req.query("studio") ?? "";
  const xOn = xOauthConfigured(c.env);
  const xChat = xOn && studioId ? Boolean(await studioXByStudio(c.env.DB, studioId)) : false;
  return c.json({
    livekitUrl: c.env.PUBLIC_LIVEKIT_URL,
    maxOnStage: MAX_ON_STAGE,
    github: githubConfigured(c.env),
    x: xOn,
    signin: signinExternal(c.env) ? "external" : "default",
    signedIn: Boolean(sess),
    destinationChat: { ...destChatConfigured(c.env, studioId), x: xChat },
  });
});

app.get("/api/auth/me", async (c) => {
  const sess = await loadSession(c);
  if (!sess) {
    c.header("Set-Cookie", await destroySession(c), { append: true });
    return c.json({ error: "signed out" }, 401);
  }
  attachSessionCookie(c, sess.cookie);
  return c.json({
    id: sess.account.id,
    email: sess.account.email,
    name: sess.account.name,
    githubId: sess.account.githubId,
  });
});

// CASTHOP_SIGNIN=external: sessions come only from /api/auth/external.
for (const path of ["/api/auth/magic-link", "/api/auth/callback", "/api/auth/github", "/api/auth/github/callback"]) {
  app.use(path, async (c, next) => {
    if (signinExternal(c.env)) return c.json({ error: "signin_external" }, 403);
    await next();
  });
}

app.get("/api/auth/external", handleExternalAuth);

app.route("/api/service", service);

app.post("/api/waitlist", (c) => handleWaitlistSignup(c.req.raw, c.env));
app.get("/api/waitlist/confirm", (c) => handleWaitlistConfirm(c.req.raw, c.env));
app.post("/api/waitlist/resend", (c) => handleWaitlistResend(c.req.raw, c.env));
app.post("/api/event", (c) => handleSiteEvent(c.req.raw, c.env));
app.get("/api/stats", (c) => handleSiteStats(c.req.raw, c.env));

app.post("/api/auth/magic-link", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { email?: string };
  const email = asEmail(body.email);
  if (!email) return c.json({ error: "valid email required" }, 400);
  try {
    const result = await issueMagicLink(c, email);
    return c.json(result);
  } catch (err) {
    if (rateError(err)) return c.json({ error: "too many attempts" }, 429);
    if (errorStatus(err) === 503) return c.json({ error: "PUBLIC_ORIGIN required" }, 503);
    if (err instanceof MailSendError) return c.json({ error: "could not send sign-in email" }, 502);
    throw err;
  }
});

app.get("/api/auth/callback", async (c) => {
  const token = c.req.query("token") ?? "";
  if (!(await magicLinkPending(c, token))) return c.redirect("/?auth=invalid");
  return c.html(magicConfirmPage(token));
});

app.post("/api/auth/callback", async (c) => {
  if (!originAllowed(c.req.raw)) return c.json({ error: "bad origin" }, 403);
  let token = c.req.query("token") ?? "";
  if (!token) {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const value = (form as { token?: unknown }).token;
    if (typeof value === "string") token = value;
  }
  const account = token ? await consumeMagicToken(c, token) : null;
  if (!account) return c.redirect("/?auth=invalid");
  const cookie = await createSession(c, account);
  c.header("Set-Cookie", cookie, { append: true });
  return c.redirect("/");
});

app.get("/api/auth/github", async (c) => {
  try {
    const started = await startGithub(c);
    if (!started) return c.json({ error: "GitHub sign-in is not configured" }, 404);
    c.header("Set-Cookie", started.cookie, { append: true });
    return c.redirect(started.url);
  } catch (err) {
    if (rateError(err)) return c.json({ error: "too many attempts" }, 429);
    if (errorStatus(err) === 503) return c.json({ error: "PUBLIC_ORIGIN required" }, 503);
    throw err;
  }
});

app.get("/api/auth/github/callback", async (c) => {
  const code = c.req.query("code") ?? "";
  const state = c.req.query("state") ?? "";
  const account = code ? await finishGithub(c, code, state).catch(() => null) : null;
  c.header("Set-Cookie", clearCookie(OAUTH_COOKIE, isSecureRequest(c.req.url)), { append: true });
  if (!account) return c.redirect("/?auth=invalid");
  const cookie = await createSession(c, account);
  c.header("Set-Cookie", cookie, { append: true });
  return c.redirect("/");
});

app.get("/api/auth/x/callback", async (c) => {
  c.header("Set-Cookie", clearCookie(X_OAUTH_COOKIE, isSecureRequest(c.req.url)), { append: true });
  if (!xOauthConfigured(c.env)) return c.json({ error: "not found" }, 404);
  const code = c.req.query("code") ?? "";
  const state = c.req.query("state") ?? "";
  const cookieState = cookieValue(c.req.header("Cookie"), X_OAUTH_COOKIE);
  const row = state ? await xOauthByState(c.env.DB, state) : null;
  if (row) await deleteXOauth(c.env.DB, state);
  const studioPath = row ? `/studio/${encodeURIComponent(row.studio_id)}` : "/";
  if (!code || !state || !cookieState || cookieState !== state || !row || row.expires_at < Date.now()) {
    return c.redirect(`${studioPath}?x=error`);
  }
  const sess = await loadSession(c);
  if (!sess || sess.account.id !== row.account_id) return c.redirect(`${studioPath}?x=error`);
  attachSessionCookie(c, sess.cookie);
  const tokens = await exchangeXCode(c.env, c.req.url, code, row.code_verifier);
  const me = tokens ? await xMe(tokens) : null;
  const source = tokens ? await ensureXSource(tokens) : null;
  if (!tokens || !me || !source || "message" in source) return c.redirect(`${studioPath}?x=error`);
  const existing = await studioXByStudio(c.env.DB, row.studio_id);
  await upsertStudioX(c.env.DB, {
    studio_id: row.studio_id,
    x_user_id: me.id,
    username: me.username,
    access_token: tokens.access,
    refresh_token: tokens.refresh,
    access_expires_at: tokens.expiresAt,
    source_id: source.id,
    chat_option: existing?.chat_option ?? X_DEFAULT_CHAT_OPTION,
    broadcast_id: null,
    created_at: existing?.created_at ?? Date.now(),
  });
  const host = await hostAuth(c.env, row.studio_id, sess.account);
  if (!host) return c.redirect(`${studioPath}?x=error`);
  await doAction(c.env, row.studio_id, "x-account", {
    hostKey: host.hostKey,
    connected: true,
    username: me.username,
    chatOption: existing?.chat_option ?? X_DEFAULT_CHAT_OPTION,
  });
  return c.redirect(`${studioPath}?x=ok`);
});

app.post("/api/auth/logout", async (c) => {
  const sess = await loadSession(c);
  const cookie = await destroySession(c, sess?.sessionId);
  c.header("Set-Cookie", cookie, { append: true });
  return c.json({ ok: true });
});

app.get("/api/tokens", async (c) => {
  const sess = await loadSession(c);
  if (!sess) return c.json({ error: "sign in required" }, 401);
  attachSessionCookie(c, sess.cookie);
  const tokens = await listApiTokensFor(c.env.DB, sess.account.id);
  return c.json({ tokens });
});

app.post("/api/tokens", async (c) => {
  const sess = await loadSession(c);
  if (!sess) return c.json({ error: "sign in required" }, 401);
  attachSessionCookie(c, sess.cookie);
  const parsed: unknown = await c.req.json().catch(() => null);
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as { label?: unknown; scope?: unknown };
  const scope = parseApiTokenScope(body.scope);
  if (!scope) return c.json({ error: "scope must be read or write" }, 400);
  const issued = await issueHostApiToken(c.env, sess.account.id, asName(body.label, "Token"), scope);
  if ("error" in issued) return c.json({ error: issued.error }, issued.status);
  return c.json(issued.token);
});

app.delete("/api/tokens/:id", async (c) => {
  const sess = await loadSession(c);
  if (!sess) return c.json({ error: "sign in required" }, 401);
  attachSessionCookie(c, sess.cookie);
  const deleted = await revokeHostApiToken(c.env, c.req.param("id"), sess.account.id);
  if (!deleted) return c.json({ error: "not found" }, 404);
  return c.json({ ok: true });
});

app.get("/api/studios", async (c) => {
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  if (!caller) return c.json({ error: "sign in required" }, 401);
  const studios = await listStudiosFor(c.env.DB, caller.account.id);
  return c.json({ studios });
});

app.post("/api/studios", async (c) => {
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  if (!caller) return c.json({ error: "sign in required" }, 401);
  const denied = writeScopeDenied(c, caller);
  if (denied) return denied;
  // Hosted studios are created by the signed service API so they carry a tenant.
  if (signinExternal(c.env)) return c.json({ error: "signin_external" }, 403);
  const parsed: unknown = await c.req.json().catch(() => null);
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as { title?: string };
  const title = asName(body.title, "Weekly product update");
  // The owner insert is the cap, so parallel POSTs cannot all pass a separate count.
  const created = await createStudio(c.env, {
    ownerId: caller.account.id,
    title,
    maxStudios: maxStudiosPerAccount(c.env.CASTHOP_MAX_STUDIOS),
  });
  if (created && "limited" in created) {
    return c.json({ error: "studio limit reached" }, 429);
  }
  if (!created) {
    return c.json({ error: "failed to create studio" }, 500);
  }
  const id = created.id;
  const origin = publicOrigin(c.env, c.req.url) ?? new URL(c.req.url).origin;
  return c.json({
    id,
    title,
    role: "owner" as const,
    hostUrl: `${origin}/studio/${id}`,
    guestUrl: guestJoinUrl(origin, id),
  });
});

app.get("/api/studios/:id/replays", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const replays = await listReplaysForStudio(c.env.DB, id);
  return c.json({ replays: replays.map((row) => publicReplay(row, true)) });
});

app.post("/api/studios/:id/replays", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const studio = await studioById(c.env.DB, id);
  if (!studio) return c.json({ error: "Studio not found" }, 404);
  if (contentLengthOver(c.req.header("content-length"), MAX_INGEST_BYTES)) {
    return c.json({ error: "body too large" }, 413);
  }
  const ingested = ingestFilesFromBody(await c.req.json().catch(() => ({})));
  if ("error" in ingested) return c.json({ error: ingested.error }, ingested.status);
  const existing = await countReplaysForStudio(c.env.DB, id);
  if (existing >= MAX_REPLAYS_PER_STUDIO) return c.json({ error: "too many replays" }, 400);
  const replayId = newReplayId();
  try {
    const extra = replayUsageFromFiles(ingested.files);
    const quota = replayWouldExceedQuota({ bytes: 0, files: 0 }, extra);
    if (quota) return c.json({ error: quota }, 400);
    await putReplayFiles(await storeFor(c.env, id), id, replayId, ingested.files);
    const row: ReplayRecord = {
      id: replayId,
      studioId: id,
      title: ingested.title ?? asName(studio.title, "Replay"),
      visibility: ingested.visibility,
      durationMs: ingested.durationMs,
      createdAt: Date.now(),
      bytes: extra.bytes,
      files: extra.files,
    };
    await insertReplay(c.env.DB, row);
    return c.json(publicReplay(row, true));
  } catch (err) {
    await deleteReplayPrefix(await storeFor(c.env, id), id, replayId);
    const status = errorStatus(err);
    if (status === 400) return c.json({ error: err instanceof Error ? err.message : "invalid files" }, 400);
    throw err;
  }
});

app.patch("/api/studios/:id/replays/:rid", async (c) => {
  const id = c.req.param("id");
  const rid = c.req.param("rid");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const replay = await replayById(c.env.DB, rid);
  if (!replay || replay.studioId !== id) return c.json({ error: "not found" }, 404);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { visibility?: unknown };
  if (body.visibility !== "private" && body.visibility !== "public") {
    return c.json({ error: "visibility must be private or public" }, 400);
  }
  const visibility = body.visibility;
  if (visibility !== replay.visibility) await updateReplayVisibility(c.env.DB, rid, visibility);
  return c.json(publicReplay({ ...replay, visibility }, true));
});

app.put("/api/studios/:id/replays/:rid/hls/:file", async (c) => {
  const id = c.req.param("id");
  const rid = c.req.param("rid");
  const file = c.req.param("file");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const replay = await replayById(c.env.DB, rid);
  if (!replay || replay.studioId !== id) return c.json({ error: "not found" }, 404);
  if (!isHlsFilename(file)) return c.json({ error: "invalid filename" }, 400);
  if (contentLengthOver(c.req.header("content-length"), MAX_FILE_BYTES)) {
    return c.json({ error: "invalid file size" }, 400);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  const files = [{ name: file, bytes }];
  const store = await storeFor(c.env, id);
  const delta = await replayUsageDelta(store, id, rid, files);
  const reserved = await applyReplayUsageIfUnderCap(c.env, rid, delta.bytes, delta.files);
  if (!reserved) return c.json({ error: replayUsageCapError(replay, delta) }, 400);
  try {
    await putReplayFiles(store, id, rid, files);
    return c.json(publicReplay({ ...replay, bytes: reserved.bytes, files: reserved.files }, true));
  } catch (err) {
    await applyReplayUsage(c.env, rid, -delta.bytes, -delta.files);
    const status = errorStatus(err);
    if (status === 400) return c.json({ error: err instanceof Error ? err.message : "invalid file" }, 400);
    throw err;
  }
});

app.get("/api/replays/:rid", async (c) => {
  const rid = c.req.param("rid");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const replay = await replayById(c.env.DB, rid);
  if (!replay) return c.json({ error: "not found" }, 404);
  const access = await canViewReplay(c.env, replay, callerAccount(caller));
  if (!access.ok) {
    return c.json({ error: access.status === 401 ? "sign in required" : "replay is private" }, access.status);
  }
  return c.json(publicReplay(replay, access.editor));
});

app.get("/api/replays/:rid/hls/:file", async (c) => {
  const rid = c.req.param("rid");
  const file = c.req.param("file");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const replay = await replayById(c.env.DB, rid);
  if (!replay) return c.json({ error: "not found" }, 404);
  const access = await canViewReplay(c.env, replay, callerAccount(caller));
  if (!access.ok) {
    return c.json({ error: access.status === 401 ? "sign in required" : "replay is private" }, access.status);
  }
  return serveReplayObject(await storeFor(c.env, replay.studioId), replay, file);
});

app.get("/api/studios/:id/clips", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const clips = await listClipsForStudio(c.env.DB, id);
  return c.json({ clips: clips.map((row) => publicClip(row, true)) });
});

app.post("/api/studios/:id/clips", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const studio = await studioById(c.env.DB, id);
  if (!studio) return c.json({ error: "Studio not found" }, 404);
  const state = await studioPublicState(c.env, id);
  if (!state || state.livePhase !== "live") return c.json({ error: "not live" }, 409);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { seconds?: unknown; visibility?: unknown; title?: unknown };
  const seconds = parseClipSeconds(body.seconds);
  if (!seconds) return c.json({ error: "seconds must be 30 or 60" }, 400);
  const visibility = parseVisibility(body.visibility);
  if (!visibility) return c.json({ error: "visibility must be private or public" }, 400);
  const existing = await countClipsForStudio(c.env.DB, id);
  if (existing >= MAX_CLIPS_PER_STUDIO) return c.json({ error: "too many clips" }, 400);
  const store = await storeFor(c.env, id);
  const playlist = await loadLivePlaylist(store, id);
  if (!playlist) return c.json({ error: "no program yet" }, 409);
  const sliced = sliceHlsPlaylist(playlist, seconds);
  if ("error" in sliced) return c.json({ error: sliced.error }, sliced.error === "no program yet" ? 409 : 400);
  const clipId = newClipId();
  try {
    const usage = await copyLiveSliceToClip(store, id, clipId, sliced);
    const row: ClipRecord = {
      id: clipId,
      studioId: id,
      title: body.title === undefined ? `${seconds}s clip` : asName(body.title, `${seconds}s clip`),
      visibility,
      durationMs: sliced.durationMs,
      seconds,
      createdAt: Date.now(),
      bytes: usage.bytes,
      files: usage.files,
    };
    await insertClip(c.env.DB, row);
    return c.json(publicClip(row, true));
  } catch (err) {
    await deleteClipPrefix(store, id, clipId);
    const status = errorStatus(err);
    if (status === 400 || status === 409) {
      return c.json({ error: err instanceof Error ? err.message : "clip failed" }, status);
    }
    throw err;
  }
});

app.patch("/api/studios/:id/clips/:cid", async (c) => {
  const id = c.req.param("id");
  const cid = c.req.param("cid");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const clip = await clipById(c.env.DB, cid);
  if (!clip || clip.studioId !== id) return c.json({ error: "not found" }, 404);
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { visibility?: unknown };
  if (body.visibility !== "private" && body.visibility !== "public") {
    return c.json({ error: "visibility must be private or public" }, 400);
  }
  const visibility = body.visibility;
  if (visibility !== clip.visibility) await updateClipVisibility(c.env.DB, cid, visibility);
  return c.json(publicClip({ ...clip, visibility }, true));
});

app.put("/api/studios/:id/live-hls/:file", async (c) => {
  const id = c.req.param("id");
  const file = c.req.param("file");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  const claims = host ? null : await verifyParticipantToken(c.env, c.req.header("Authorization"));
  const compositor = Boolean(claims && claims.room === id && isComposerIdentity(claims.identity));
  if (!host && !compositor) return c.json({ error: "host access required" }, 403);
  const state = await studioPublicState(c.env, id);
  if (!state) return c.json({ error: "Studio not found" }, 404);
  if (!liveHlsWritable(state.livePhase)) return c.json({ error: "not live" }, 409);
  if (!isHlsFilename(file)) return c.json({ error: "invalid filename" }, 400);
  if (contentLengthOver(c.req.header("content-length"), MAX_FILE_BYTES)) {
    return c.json({ error: "invalid file size" }, 400);
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength > MAX_FILE_BYTES) return c.json({ error: "invalid file size" }, 400);
  try {
    await putLiveHlsFile(await storeFor(c.env, id), id, file, bytes);
    return c.json({ ok: true });
  } catch (err) {
    const status = errorStatus(err);
    if (status === 400) return c.json({ error: err instanceof Error ? err.message : "invalid file" }, 400);
    throw err;
  }
});

app.get("/api/clips/:cid", async (c) => {
  const cid = c.req.param("cid");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const clip = await clipById(c.env.DB, cid);
  if (!clip) return c.json({ error: "not found" }, 404);
  const access = await canViewClip(c.env, clip, callerAccount(caller));
  if (!access.ok) {
    return c.json({ error: access.status === 401 ? "sign in required" : "clip is private" }, access.status);
  }
  return c.json(publicClip(clip, access.editor));
});

app.get("/api/clips/:cid/file", async (c) => {
  const cid = c.req.param("cid");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const clip = await clipById(c.env.DB, cid);
  if (!clip) return c.json({ error: "not found" }, 404);
  const access = await canViewClip(c.env, clip, callerAccount(caller));
  if (!access.ok) {
    return c.json({ error: access.status === 401 ? "sign in required" : "clip is private" }, access.status);
  }
  return serveClipDownload(await storeFor(c.env, clip.studioId), clip);
});

app.get("/api/clips/:cid/hls/:file", async (c) => {
  const cid = c.req.param("cid");
  const file = c.req.param("file");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const clip = await clipById(c.env.DB, cid);
  if (!clip) return c.json({ error: "not found" }, 404);
  const access = await canViewClip(c.env, clip, callerAccount(caller));
  if (!access.ok) {
    return c.json({ error: access.status === 401 ? "sign in required" : "clip is private" }, access.status);
  }
  return serveClipObject(await storeFor(c.env, clip.studioId), clip, file);
});

app.get("/api/studios/:id", async (c) => {
  // Studio chrome + compositor poll (~1s). Time is D1 session + DO, not JWT CPU.
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (host) {
    // Cookie hosts still get full RTMP URLs. API tokens never do.
    if (caller?.token) {
      const res = await studioStub(c.env, id).fetch(`https://studio/${id}`);
      if (!res.ok) return new Response(res.body, { status: res.status, headers: res.headers });
      const state = (await res.json()) as PublicStudio;
      return c.json({ ...state, viewerRole: host.role });
    }
    const snap = await doAction(c.env, id, "host-snapshot", { hostKey: host.hostKey });
    if (snap.status === 403) return c.json({ error: "host access required" }, 403);
    if (!snap.ok) return new Response(snap.body, { status: snap.status, headers: snap.headers });
    const data = (await snap.json()) as { state: PublicStudio };
    return c.json({ ...data.state, viewerRole: host.role });
  }
  const res = await studioStub(c.env, id).fetch(`https://studio/${id}`);
  if (!res.ok) return new Response(res.body, { status: res.status, headers: res.headers });
  const state = (await res.json()) as PublicStudio;
  const email = callerAccount(caller)?.email;
  const cohostInvite = email ? (await invitesForStudio(c.env.DB, id)).some((p) => p.email === email) : false;
  return c.json({ ...state, viewerRole: "guest" as const, ...(cohostInvite ? { cohostInvite } : {}) });
});

/** `host:<id>` for a signed-in host or co-host, `guest:<id>` for a valid guest secret, or "". */
async function socketIdentity(c: Context<AppEnv>, studioId: string): Promise<string> {
  // The upgrade response cannot carry a new session cookie, so do not rotate the session here.
  const sess = await loadSession(c, { rotate: false });
  const host = sess ? await hostAuth(c.env, studioId, sess.account) : null;
  if (host) return `host:${host.identity}`;
  const creds = guestSocketCredentials(c.req.header("Sec-WebSocket-Protocol"));
  if (!creds || isHostIdentity(creds.identity)) return "";
  return (await guestSecretOk(c.env, studioId, creds.identity, creds.secret)) ? `guest:${creds.identity}` : "";
}

app.get("/api/studios/:id/ws", async (c) => {
  const id = c.req.param("id");
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ error: "websocket upgrade required" }, 426);
  }
  // Forward the upgrade only. The client's URL and query must not reach the action dispatcher.
  const headers = new Headers(c.req.raw.headers);
  headers.set("Upgrade", "websocket");
  headers.delete(STUDIO_WS_IP_HEADER);
  headers.set(STUDIO_WS_IP_HEADER, ipBucket(requestIp(c)));
  // Same for who this is: only a host session or guest secret checked here counts.
  headers.delete(STUDIO_WS_ID_HEADER);
  const who = await socketIdentity(c, id);
  if (who) headers.set(STUDIO_WS_ID_HEADER, who);
  return studioStub(c.env, id).fetch(new Request(`https://studio/${id}`, { headers }));
});

app.post("/api/studios/:id/token", async (c) => {
  // Guest join + host refresh. JWT is WebCrypto HMAC; workers-rs did not beat it (MEASUREMENTS.md).
  const id = c.req.param("id");
  const ip = requestIp(c);
  if (!(await allowRate(c.env.DB, `token:ip:${ipBucket(ip)}`, TOKEN_IP_MAX, TOKEN_IP_WINDOW_MS))) {
    return c.json({ error: "too many joins" }, 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    role?: "host" | "guest";
    identity?: string;
    guestSecret?: string;
    invite?: string;
  };
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);

  if (body.role === "host") {
    const host = await hostAuth(c.env, id, sess?.account);
    if (!host) return c.json({ error: "host access required" }, 403);
    const name = asName(body.name, host.name || "Host");
    const identity = host.identity;
    const joined = await doAction(c.env, id, "join", { identity, name, role: "host", hostKey: host.hostKey });
    if (!joined.ok) return new Response(joined.body, { status: joined.status, headers: joined.headers });
    const token = await mintParticipantToken({
      env: c.env,
      identity,
      name,
      room: id,
      canPublish: true,
      canPublishData: true,
      roomAdmin: true,
      ttlSec: HOST_TOKEN_TTL_SEC,
    });
    return c.json({
      token,
      identity,
      name,
      role: "host" as const,
      url: c.env.PUBLIC_LIVEKIT_URL,
      canPublish: true,
      expiresIn: HOST_TOKEN_TTL_SEC,
    });
  }

  const inviteRaw = typeof body.invite === "string" ? body.invite.trim() : "";
  let inviteHash = "";
  if (inviteRaw) {
    const token = parseInviteToken(inviteRaw);
    if (!token) return c.json({ error: "bad invite" }, 400);
    inviteHash = await hashInviteToken(token);
  }

  let identity: string;
  let guestSecret: string;
  if (body.guestSecret && body.identity) {
    if (isHostIdentity(body.identity)) return c.json({ error: "host identity reserved" }, 403);
    const ok = await guestSecretOk(c.env, id, body.identity, body.guestSecret);
    if (!ok) return c.json({ error: "bad guest secret" }, 403);
    identity = body.identity;
    guestSecret = body.guestSecret;
  } else {
    identity = `g-${randomId(8)}`;
    guestSecret = await guestSecretFor(c.env, id, identity);
  }

  const name = asName(body.name, "Guest");
  // "local" means no trusted client address; a shared bucket would cap the whole studio.
  const source = ip === "local" ? "" : ipBucket(ip);
  const joined = await doAction(c.env, id, "join", {
    identity,
    name,
    role: "guest",
    source,
    ...(inviteHash ? { inviteHash } : {}),
  });
  if (!joined.ok) return new Response(joined.body, { status: joined.status, headers: joined.headers });
  const joinedBody = (await joined.json()) as { onStage?: boolean };
  const canPublish = Boolean(joinedBody.onStage);
  const ttlSec = canPublish ? GUEST_STAGE_TOKEN_TTL_SEC : GUEST_TOKEN_TTL_SEC;
  const token = await mintParticipantToken({
    env: c.env,
    identity,
    name,
    room: id,
    canPublish,
    canPublishData: false,
    roomAdmin: false,
    ttlSec,
  });
  return c.json({
    token,
    identity,
    name,
    role: "guest" as const,
    url: c.env.PUBLIC_LIVEKIT_URL,
    canPublish,
    guestSecret,
    expiresIn: ttlSec,
  });
});

function waitUntil(c: Context<AppEnv>, task: () => Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(task());
  } catch {
    /* app.request tests have no ExecutionContext */
  }
}

/** Latest onStage from studio state, so a delayed retry cannot revive a later off. */
async function storedStagePublish(env: Env, studioId: string, identity: string): Promise<boolean | null> {
  const res = await studioStub(env, studioId).fetch(`https://studio/${studioId}`);
  if (!res.ok) return null;
  const state = (await res.json()) as PublicStudio;
  const person = state.participants.find((p) => p.identity === identity);
  return person ? person.onStage : null;
}

app.post("/api/studios/:id/talkback", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { identity?: string; on?: boolean };
  const res = await doAction(c.env, id, "talkback", {
    identity: body.identity,
    on: body.on,
    from: host.identity,
    hostKey: host.hostKey,
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/mic-change", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (host) {
    const res = await doAction(c.env, id, "mic-change", {
      identity: body.identity,
      on: body.on,
      from: host.identity,
      hostKey: host.hostKey,
    });
    return new Response(res.body, { status: res.status, headers: res.headers });
  }
  delete body.hostKey;
  if (!(typeof body.guestSecret === "string" && typeof body.identity === "string")) {
    return c.json({ error: "host access required" }, 403);
  }
  const res = await doAction(c.env, id, "mic-change", body);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/stage", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { identity?: string; on?: boolean };
  const res = await doAction(c.env, id, "stage", { ...body, hostKey: host.hostKey });
  if (res.ok && body.identity) {
    try {
      await updateParticipantPublish(c.env, id, body.identity, Boolean(body.on));
    } catch (err) {
      if (!isParticipantMissingError(err)) {
        const state = (await res.json()) as PublicStudio;
        return c.json({ ...state, warning: publishPermissionError(err) });
      }
      const identity = body.identity;
      waitUntil(c, () =>
        retryUpdateParticipantPublish(c.env, id, identity, () => storedStagePublish(c.env, id, identity)).catch(
          (retryErr) => {
            console.warn("updateParticipantPublish", retryErr);
          },
        ),
      );
    }
  }
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/layout", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = await c.req.json().catch(() => ({}));
  const res = await doAction(c.env, id, "layout", { ...(body as object), hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/screen-share-audio", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = await c.req.json().catch(() => ({}));
  const res = await doAction(c.env, id, "screen-share-audio", { ...(body as object), hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/destinations", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const denied = writeScopeDenied(c, caller);
  if (denied) return denied;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const parsed: unknown = await c.req.json().catch(() => null);
  const body = parsed && typeof parsed === "object" ? parsed : {};
  const res = await doAction(c.env, id, "destinations", { ...(body as object), hostKey: host.hostKey });
  if (caller?.token) return jsonWithoutStreamKeys(res);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/x/connect", async (c) => {
  if (!xOauthConfigured(c.env)) return c.json({ error: "not found" }, 404);
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host || !sess) return c.json({ error: "host access required" }, 403);
  const ip = ipBucket(requestIp(c));
  if (!(await allowRate(c.env.DB, `xoauth:ip:${ip}`, SIGNIN_IP_MAX, SIGNIN_WINDOW_MS))) {
    return c.json({ error: "too many attempts" }, 429);
  }
  const state = newXOauthState();
  const verifier = xPkceVerifier();
  const challenge = await xPkceChallenge(verifier);
  const url = await xAuthorizeUrl(c.env, c.req.url, state, challenge);
  if (!url) return c.json({ error: "PUBLIC_ORIGIN required" }, 503);
  await insertXOauth(c.env.DB, {
    state,
    studioId: id,
    accountId: sess.account.id,
    codeVerifier: verifier,
    expiresAt: Date.now() + OAUTH_TTL_MS,
  });
  c.header(
    "Set-Cookie",
    setCookie(X_OAUTH_COOKIE, state, { maxAge: Math.floor(OAUTH_TTL_MS / 1000), secure: isSecureRequest(c.req.url) }),
    { append: true },
  );
  return c.redirect(url);
});

app.post("/api/studios/:id/x", async (c) => {
  if (!xOauthConfigured(c.env)) return c.json({ error: "not found" }, 404);
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const denied = writeScopeDenied(c, caller);
  if (denied) return denied;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const parsed: unknown = await c.req.json().catch(() => null);
  const body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  if (body.disconnect === true) {
    const res = await doAction(c.env, id, "x-account", { hostKey: host.hostKey, connected: false });
    if (caller?.token) return jsonWithoutStreamKeys(res);
    return new Response(res.body, { status: res.status, headers: res.headers });
  }
  const option = xChatOption(body.chatOption);
  if (option === null) return c.json({ error: "invalid chat option" }, 400);
  const res = await doAction(c.env, id, "x-account", { hostKey: host.hostKey, chatOption: option });
  if (caller?.token) return jsonWithoutStreamKeys(res);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/banner", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = await c.req.json().catch(() => ({}));
  const res = await doAction(c.env, id, "banner", { ...(body as object), hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/hold-screen", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = await c.req.json().catch(() => ({}));
  const res = await doAction(c.env, id, "hold-screen", { ...(body as object), hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/pin", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { chatId?: unknown };
  const res = await doAction(c.env, id, "pin", { chatId: body.chatId ?? null, hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/polls", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const denied = writeScopeDenied(c, caller);
  if (denied) return denied;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const res = await doAction(c.env, id, "poll-create", { ...body, hostKey: host.hostKey });
  if (caller?.token) return jsonWithoutStreamKeys(res);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/polls", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "polls-list", { hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/polls/:pollId/csv", async (c) => {
  const id = c.req.param("id");
  const pollId = c.req.param("pollId");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "poll-csv", { pollId, hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/polls/:pollId", async (c) => {
  const id = c.req.param("id");
  const pollId = c.req.param("pollId");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "poll-get", { pollId, hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/polls/:pollId", async (c) => {
  const id = c.req.param("id");
  const pollId = c.req.param("pollId");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const denied = writeScopeDenied(c, caller);
  if (denied) return denied;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const res = await doAction(c.env, id, "poll-update", { ...body, pollId, hostKey: host.hostKey });
  if (caller?.token) return jsonWithoutStreamKeys(res);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/chat", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (host) {
    body.hostKey = host.hostKey;
    body.identity = host.identity;
  } else {
    delete body.hostKey;
    if (!(typeof body.guestSecret === "string" && typeof body.identity === "string")) {
      return c.json({ error: "chat auth required" }, 403);
    }
  }
  const res = await doAction(c.env, id, "chat", body);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/livekit/webhook", async (c) => {
  // LiveKit / Egress events. CPU is JWT verify + SHA-256; I/O is the Durable Object.
  const raw = await c.req.text();
  if (!(await verifyLivekitWebhook(c.env, c.req.header("Authorization") ?? c.req.header("Authorize"), raw))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return c.json({ error: "invalid json" }, 400);
  }
  const room = webhookRoomName(body);
  if (!room) return c.json({ ok: true });
  const res = await doAction(c.env, room, "webhook", body);
  if (res.status === 404) return c.json({ ok: true });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/egress-beat", async (c) => {
  // Compositor posts this every 1s while live. Auth is a participant JWT.
  const id = c.req.param("id");
  const claims = await verifyParticipantToken(c.env, c.req.header("Authorization"));
  if (!claims) return c.json({ error: "unauthorized" }, 401);
  if (claims.room !== id || !isComposerIdentity(claims.identity)) {
    return c.json({ error: "forbidden" }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { egressId?: unknown };
  const egressId = typeof body.egressId === "string" ? body.egressId : "";
  const res = await doAction(c.env, id, "egress-beat", { identity: claims.identity, egressId });
  if (res.status === 404) return c.json({ error: "Studio not found" }, 404);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

async function isoCaller(
  c: Context<AppEnv>,
  id: string,
  body?: { identity?: unknown; guestSecret?: unknown },
): Promise<{ identity: string; guestSecret?: string; hostKey?: string } | Response> {
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (host) return { identity: host.identity, hostKey: host.hostKey };
  const identity = asIdentity(body?.identity ?? c.req.header("x-casthop-identity"));
  const guestSecret =
    (typeof body?.guestSecret === "string" ? body.guestSecret : "") || c.req.header("x-casthop-guest-secret") || "";
  if (!identity || !guestSecret) return c.json({ error: "iso auth required" }, 403);
  if (isHostIdentity(identity)) return c.json({ error: "host identity reserved" }, 403);
  if (!(await guestSecretOk(c.env, id, identity, guestSecret))) return c.json({ error: "iso auth required" }, 403);
  return { identity, guestSecret };
}

app.post("/api/studios/:id/iso-pref", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { separateRecordings?: unknown };
  const res = await doAction(c.env, id, "iso-pref", { separateRecordings: body.separateRecordings, hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/captions", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { on?: unknown; burn?: unknown };
  const res = await doAction(c.env, id, "captions-pref", { on: body.on, burn: body.burn, hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

// Text only. Each browser transcribes its own mic and sends the words, never audio.
app.post("/api/studios/:id/captions/text", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const who = await isoCaller(c, id, body);
  if (who instanceof Response) return who;
  const res = await doAction(c.env, id, "caption", {
    text: body.text,
    durationMs: body.durationMs,
    ageMs: body.ageMs,
    identity: who.identity,
    guestSecret: who.guestSecret,
    hostKey: who.hostKey,
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/recordings/captions.vtt", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "captions-get", { hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/iso", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const who = await isoCaller(c, id, body);
  if (who instanceof Response) return who;
  const res = await doAction(c.env, id, "iso-start", {
    ...body,
    identity: who.identity,
    guestSecret: who.guestSecret,
    hostKey: who.hostKey,
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.put("/api/studios/:id/iso/:trackId/chunks/:index", async (c) => {
  const id = c.req.param("id");
  const trackId = c.req.param("trackId");
  const index = parseChunkIndex(c.req.param("index"));
  if (index === null) return c.json({ error: "chunk required" }, 400);
  const who = await isoCaller(c, id);
  if (who instanceof Response) return who;
  // Refuse before reading: without a declared length the body would be buffered whole.
  if (contentLengthOver(c.req.header("content-length"), ISO_CHUNK_MAX_BYTES)) {
    return c.json({ error: "chunk too large or missing Content-Length" }, 413);
  }
  if (!(await allowRate(c.env.DB, `iso:${id}:${who.identity}`, ISO_CHUNK_MAX, ISO_CHUNK_WINDOW_MS))) {
    return c.json({ error: "too many uploads" }, 429);
  }
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > ISO_CHUNK_MAX_BYTES) return c.json({ error: "chunk too large" }, 413);
  if (buf.byteLength < 1) return c.json({ error: "empty chunk" }, 400);
  const chunk = {
    identity: who.identity,
    guestSecret: who.guestSecret,
    hostKey: who.hostKey,
    trackId,
    index,
    bytes: buf.byteLength,
  };
  // Validate, write to R2, then count: a failed put never leaves a phantom chunk.
  const check = await doAction(c.env, id, "iso-chunk", chunk);
  if (!check.ok) return new Response(check.body, { status: check.status, headers: check.headers });
  const { nonce } = (await check.json()) as { nonce?: string };
  try {
    const store = await storeFor(c.env, id);
    if (!nonce) {
      await doAction(c.env, id, "iso-chunk", { ...chunk, abort: true });
      return c.json({ error: "upload failed" }, 502);
    }
    await withTimeout(store.RECORDINGS.put(isoChunkKey(id, trackId, index, nonce), buf), ISO_PUT_TIMEOUT_MS);
  } catch {
    // Don't wait for a hung put. Abort now so the request can return. The put is not
    // cancelled, but it can only land on this attempt's nonce key, not a retry's.
    await doAction(c.env, id, "iso-chunk", { ...chunk, nonce, abort: true });
    return c.json({ error: "upload failed" }, 502);
  }
  const res = await doAction(c.env, id, "iso-chunk", { ...chunk, nonce, commit: true });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.post("/api/studios/:id/iso/:trackId/complete", async (c) => {
  const id = c.req.param("id");
  const trackId = c.req.param("trackId");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const who = await isoCaller(c, id, body);
  if (who instanceof Response) return who;
  const res = await doAction(c.env, id, "iso-complete", {
    identity: who.identity,
    guestSecret: who.guestSecret,
    hostKey: who.hostKey,
    trackId,
  });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/recordings", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "iso-list", { hostKey: host.hostKey });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/recordings/iso/:trackId", async (c) => {
  const id = c.req.param("id");
  const trackId = c.req.param("trackId");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "iso-get", { hostKey: host.hostKey, trackId });
  if (!res.ok) return new Response(res.body, { status: res.status, headers: res.headers });
  const data = (await res.json()) as { track: IsoTrack; nonces?: string[] };
  const store = await storeFor(c.env, id);
  const keys = downloadChunkKeys(
    await listIsoChunkKeys(store.RECORDINGS, id, trackId),
    isoPrefix(id, trackId),
    data.track.chunks,
    data.nonces,
  );
  if (!keys.length) return c.json({ error: "track not found" }, 404);
  const filename = downloadName(data.track);
  return new Response(concatChunkStream(store.RECORDINGS, keys), {
    headers: {
      "Content-Type": data.track.mimeType.split(";")[0]?.trim() || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
});

app.post("/api/studios/:id/live", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const denied = writeScopeDenied(c, caller);
  if (denied) return denied;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const parsed: unknown = await c.req.json().catch(() => null);
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as { live?: boolean };
  if (typeof body.live !== "boolean") return c.json({ error: "live required" }, 400);
  const hostKey = host.hostKey;

  if (body.live) {
    const current = await studioPublicState(c.env, id);
    if (!current || current.livePhase === "idle" || current.livePhase === "failed") {
      await deleteLivePrefix(await storeFor(c.env, id), id);
    }
  }
  const action = body.live ? "start-live" : "stop-live";
  const res = await doAction(c.env, id, action, { hostKey });
  if (res.status === 404) return c.json({ error: "Studio not found" }, 404);
  if (res.status === 403) return c.json({ error: "host access required" }, 403);
  // Clips need a live stream, so drop the private program segments once stopped.
  if (!body.live && res.ok) await deleteLivePrefix(await storeFor(c.env, id), id);
  if (caller?.token) return jsonWithoutStreamKeys(res);
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/chat", async (c) => {
  const id = c.req.param("id");
  const caller = await readCaller(c);
  if (caller instanceof Response) return caller;
  const host = await hostAuth(c.env, id, callerAccount(caller));
  if (!host) return c.json({ error: "host access required" }, 403);
  const state = await studioPublicState(c.env, id);
  if (!state) return c.json({ error: "Studio not found" }, 404);
  return c.json({ messages: state.chat });
});

app.get("/api/studios/:id/guest-invites", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const origin = publicOrigin(c.env, c.req.url);
  const res = await doAction(c.env, id, "guest-invites-list", { hostKey: host.hostKey });
  if (!res.ok) return new Response(res.body, { status: res.status, headers: res.headers });
  const data = (await res.json()) as { openLink: boolean; invites: PublicGuestInvite[] };
  return c.json({
    openLink: data.openLink,
    invites: data.invites,
    guestUrl: origin ? guestJoinUrl(origin, id) : "",
  });
});

app.post("/api/studios/:id/guest-invites", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const origin = publicOrigin(c.env, c.req.url);
  if (!origin) return c.json({ error: "PUBLIC_ORIGIN required" }, 503);
  const body = (await c.req.json().catch(() => ({}))) as { ttlHours?: unknown };
  const ttlHours = parseInviteTtlHours(body.ttlHours);
  if (ttlHours == null) return c.json({ error: "invalid ttl" }, 400);
  const token = randomInviteToken();
  const tokenHash = await hashInviteToken(token);
  const res = await doAction(c.env, id, "guest-invites-create", { hostKey: host.hostKey, tokenHash, ttlHours });
  if (!res.ok) return new Response(res.body, { status: res.status, headers: res.headers });
  const created = (await res.json()) as { id: string; expiresAt: number };
  return c.json({ id: created.id, url: guestJoinUrl(origin, id, token), expiresAt: created.expiresAt });
});

app.patch("/api/studios/:id/guest-invites", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { openLink?: unknown };
  if (typeof body.openLink !== "boolean") return c.json({ error: "openLink required" }, 400);
  const res = await doAction(c.env, id, "guest-invites-open", { hostKey: host.hostKey, openLink: body.openLink });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.delete("/api/studios/:id/guest-invites/:inviteId", async (c) => {
  const id = c.req.param("id");
  const inviteId = c.req.param("inviteId");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const res = await doAction(c.env, id, "guest-invites-revoke", { hostKey: host.hostKey, inviteId });
  return new Response(res.body, { status: res.status, headers: res.headers });
});

app.get("/api/studios/:id/cohosts", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!host) return c.json({ error: "host access required" }, 403);
  const members = await membersOf(c.env.DB, id);
  const pending = await invitesForStudio(c.env.DB, id);
  return c.json({ members, pending });
});

app.post("/api/studios/:id/cohosts", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  if (!sess || !host || host.role !== "owner") return c.json({ error: "owner required" }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { email?: string };
  const email = asEmail(body.email);
  if (!email) return c.json({ error: "valid email required" }, 400);
  if (sess.account.email === email) return c.json({ error: "already a member" }, 409);
  const origin = publicOrigin(c.env, c.req.url);
  if (!origin) return c.json({ error: "PUBLIC_ORIGIN required" }, 503);
  // The same answer whether or not the email has an account, so this is not a lookup.
  // Nobody becomes a member until they accept or sign in after the invite mail.
  const invited = c.json({ ok: true, pending: true, email });
  const existingAccount = await accountByEmail(c.env.DB, email);
  if (existingAccount && (await memberFor(c.env.DB, id, existingAccount.id))) return invited;
  const pending = await invitesForStudio(c.env.DB, id);
  if (pending.some((p) => p.email === email)) return invited;
  // Cap invite mail like sign-in. Reserve both slots with allowRate (atomic upsert)
  // before send so a parallel burst cannot sneak past the cap. Give a slot back if
  // the other key is full or the mailer fails, so those do not spend the budget.
  const acctKey = `invite:acct:${sess.account.id}`;
  const emailKey = `invite:email:${email}`;
  if (!(await allowRate(c.env.DB, acctKey, INVITE_ACCOUNT_MAX, SIGNIN_WINDOW_MS))) {
    return c.json({ error: "too many invites" }, 429);
  }
  if (!(await allowRate(c.env.DB, emailKey, INVITE_EMAIL_MAX, SIGNIN_WINDOW_MS))) {
    await refundRate(c.env.DB, acctKey, SIGNIN_WINDOW_MS);
    return c.json({ error: "too many invites" }, 429);
  }
  await insertInvite(c.env.DB, randomId(10), id, email, Date.now());
  try {
    await mailerFor(c.env).send({
      to: email,
      subject: "Co-host invite for a Casthop studio",
      text: `You were invited to co-host a studio. Sign in at ${origin} with this email, then open ${origin}/studio/${id} and accept the invite.\n`,
    });
  } catch (err) {
    await deleteInvite(c.env.DB, id, email);
    await refundRate(c.env.DB, acctKey, SIGNIN_WINDOW_MS);
    await refundRate(c.env.DB, emailKey, SIGNIN_WINDOW_MS);
    if (err instanceof MailSendError) return c.json({ error: "could not send invite" }, 502);
    throw err;
  }
  return invited;
});

app.post("/api/studios/:id/cohosts/accept", async (c) => {
  const id = c.req.param("id");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const email = sess?.account.email;
  if (!sess || !email) return c.json({ error: "sign in required" }, 401);
  if (await memberFor(c.env.DB, id, sess.account.id)) return c.json({ ok: true });
  const pending = await invitesForStudio(c.env.DB, id);
  if (!pending.some((p) => p.email === email)) return c.json({ error: "no invite" }, 404);
  await insertMember(c.env.DB, id, sess.account.id, "cohost", Date.now());
  await deleteInvite(c.env.DB, id, email);
  return c.json({ ok: true });
});

app.delete("/api/studios/:id/cohosts/:accountId", async (c) => {
  const id = c.req.param("id");
  const accountId = c.req.param("accountId");
  const sess = await loadSession(c);
  attachSessionCookie(c, sess?.cookie);
  const host = await hostAuth(c.env, id, sess?.account);
  // The owner removes co-hosts; a co-host can remove themselves.
  const leaving = host?.role === "cohost" && sess?.account.id === accountId;
  if (!host || (host.role !== "owner" && !leaving)) return c.json({ error: "owner required" }, 403);
  const member = await memberFor(c.env.DB, id, accountId);
  if (member?.role !== "cohost") return c.json({ error: "co-host not found" }, 404);
  const target = await accountById(c.env.DB, accountId);
  await deleteCohost(c.env.DB, id, accountId);
  if (target?.email) await deleteInvite(c.env.DB, id, target.email);
  const identity = hostIdentityFor(accountId, "cohost");
  try {
    await removeParticipant(c.env, id, identity);
  } catch {
    /* not in the room */
  }
  await doAction(c.env, id, "remove", { hostKey: host.hostKey, identity });
  return c.json({ ok: true });
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return app.fetch(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
