import { DEST_CHAT_BACKOFF_MS, destChatConfigured, destChatProviders, type YoutubeTokenCache } from "./chat-ingest";
import {
  deleteStudioX,
  studioXByStudio,
  updateStudioXBroadcast,
  updateStudioXChatOption,
  updateStudioXSource,
  updateStudioXTokens,
} from "./db";
import {
  endXBroadcast,
  ensureXSource,
  liveXTokens,
  pollXChat as fetchXChatPage,
  startXBroadcast,
  xChatOption,
  xLiveMessage,
  xOauthConfigured,
  xSourceIngest,
  X_DEFAULT_CHAT_OPTION,
} from "./x-live";
import {
  CAPTION_CHUNKS_MAX,
  CAPTION_FLUSH_MS,
  CAPTION_RATE_MAX,
  CAPTION_SPAN_MAX_MS,
  CAPTION_VTT_FILE,
  CAPTION_WINDOW_MS,
  CaptionBuffer,
  captionStorageKey,
  chunkCues,
  cleanCaptionText,
  defaultCaptions,
  parseCaptionSettings,
  writeVtt,
} from "./captions";
import { PlatformHub, platformsConfigured, type PlatformMessage } from "./chat-platforms";
import {
  applyPollVotes,
  endPoll,
  findPoll,
  listedPolls,
  parsePollCreate,
  setPollShow,
  startNewPoll,
  writePollCsv,
} from "./polls";
import { parseScreenShareAudio, screenShareAudioOf } from "./screen-share-audio";
import { defaultDestinations, destAspectOf, MAX_ON_STAGE, type CaptionCue, type ChatMessage, type Destination, type Env, type IsoTrack, type LayoutId, type StudioState } from "./types";
import {
  defaultHoldScreens,
  holdScreenView,
  parseHoldScreenPatch,
  shouldAutoSwitchToStage,
} from "./hold-screen";
import {
  ISO_CHUNK_MAX_BYTES,
  ISO_RESERVATION_TTL_MS,
  isoChunkFits,
  deleteIsoTrackObjects,
  isoKindOk,
  isoMimeOk,
  isoTracksForStart,
  mixedFilename,
  parseChunkIndex,
} from "./iso";
import { storeFor } from "./tenant";
import {
  ABSENT_GUEST_GRACE_MS,
  asChatText,
  asIdentity,
  asName,
  randomId,
  CHAT_MAX,
  CHAT_WINDOW_MS,
  claimIsHeld,
  GUEST_MINT_PER_SOURCE,
  GUEST_STALE_MS,
  GUESTS_PER_SOURCE,
  HOST_IDENTITY,
  isHostIdentity,
  isLoopbackUrl,
  TALKBACK_TRACK_NAME,
  MAX_PARTICIPANTS,
  MAX_STUDIO_SOCKETS,
  MAX_STUDIO_GUEST_SOCKETS_PER_IP,
  MAX_STUDIO_SOCKETS_PER_IDENTITY,
  MAX_STUDIO_SOCKETS_PER_IP,
  offersSocketProtocol,
  STUDIO_WS_ID_HEADER,
  STUDIO_WS_IP_HEADER,
  STUDIO_WS_PROTOCOL,
  publicState,
  sanitizeDestinations,
  TOKEN_MINT_MAX,
  TOKEN_MINT_WINDOW_MS,
} from "./security";
import {
  emptyGuestInviteStore,
  findInviteByHash,
  GUEST_INVITE_STORE_KEY,
  isInviteTokenHash,
  liveGuestInvites,
  MAX_GUEST_INVITES,
  parseInviteTtlHours,
  publicGuestInvite,
  type GuestInvite,
  type GuestInviteStore,
} from "./guest-invites";
import {
  enforceTalkbackTracks,
  guestSecretOk,
  listEgressRaw,
  listRoomParticipantsRaw,
  sha256hex,
  PORTRAIT_LAYOUT,
  removeParticipant,
  startRoomComposite,
  stopEgress,
  updateEgressLayout,
  updateParticipantPublish,
  updateStream,
} from "./livekit";
import {
  isComposerIdentity,
  applyStreamResults,
  beginPortraitRecovery,
  beginRecovery,
  compositorGraceMs,
  everyOutputFailed,
  egressIsProducing,
  emptyGraceMs,
  destsForAspect,
  enabledUrls,
  failedStreamUrls,
  heartbeatLost,
  heartbeatStaleMs,
  isActiveHealth,
  isForeignEgress,
  isRunningHealth,
  isTerminalHealth,
  MAX_STREAM_RETRIES,
  nextBackoffMs,
  nextWatchMs,
  normalizeStudio,
  parseEgressInfo,
  parseEgressList,
  parseParticipantIdentities,
  pickActiveEgress,
  skipIds,
  portraitRecoveryTimedOut,
  publicError,
  recordingPathFor,
  recoveryBudgetMs,
  recoveryTimedOut,
  remainingPortraitRecoveryMs,
  remainingRecoveryMs,
  rememberAbandoned,
  setDestStatuses,
  startEgressTimeoutMs,
  STOP_ABANDON_MS,
  studioHasCompositor,
  studioHasPeople,
  WATCH_MS,
  webhookEventName,
  webhookParticipantCanPublish,
  webhookParticipantIdentity,
  webhookPublishedTrack,
  webhookRoomName,
} from "./egress";

type Incoming =
  | { type: "chat"; text?: string; name?: string; identity?: string; hostKey?: string; guestSecret?: string }
  | { type: "ping" };

const PLATFORM_FLUSH_MS = 1000;

// Long egress calls, or a write right after the read with no await between.
const UNLOCKED_ACTIONS = new Set([
  "start-live",
  "stop-live",
  "live",
  "webhook",
  "watch",
  "layout",
  "destinations",
  "auth",
  "host-snapshot",
  "iso-list",
  "iso-get",
  // Caption intake only buffers; the flush takes the lock.
  "caption",
  "captions-get",
  "polls-list",
  "poll-get",
  "poll-csv",
]);

export class StudioDurableObject {
  private launching = false;
  private portraitLaunching = false;
  private portraitRestarting = false;
  private stopsInFlight = 0;
  ctx: DurableObjectState;
  env: Env;
  private chatHits = new Map<string, { n: number; t: number }>();
  private mintHits = { n: 0, t: 0 };
  private sourceMints = new Map<string, { n: number; t: number }>();
  private youtubeToken: YoutubeTokenCache | null = null;
  private platformHub: PlatformHub | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private platformBuffer: PlatformMessage[] = [];
  private platformFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private captionBuffer = new CaptionBuffer();
  private captionFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private captionHits = new Map<string, { n: number; t: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get("Upgrade") === "websocket") {
      // Check before accepting: an accepted socket is kept and gets every state write.
      const state = await this.getState();
      if (!state) return json({ error: "Studio not found" }, 404);
      if (this.ctx.getWebSockets().length >= MAX_STUDIO_SOCKETS) return json({ error: "too many connections" }, 503);
      // The Worker sets this only after it checked a host session or a guest secret. A guest also has to be
      // in the studio, so a stale or removed guest falls back to the network cap.
      const who = (request.headers.get(STUDIO_WS_ID_HEADER) ?? "").trim().slice(0, 80);
      const known =
        who.startsWith("host:") ||
        (who.startsWith("guest:") && state.participants.some((p) => p.role === "guest" && p.identity === who.slice("guest:".length)));
      const bucket = (request.headers.get(STUDIO_WS_IP_HEADER) ?? "").trim().slice(0, 64) || "unknown";
      // "local" is every client when the Worker has no real IP (dev, or self-hosted
      // without CASTHOP_TRUST_FORWARDED). Do not let that shared bucket lock the room at 8.
      const shared = bucket === "local";
      const tags: string[] = [];
      if (known) {
        // A credential holder is counted by identity, so a team behind one office or carrier address is not locked out.
        tags.push(`id:${who}`);
        if (this.ctx.getWebSockets(tags[0]).length >= MAX_STUDIO_SOCKETS_PER_IDENTITY) {
          return json({ error: "too many connections for this session" }, 429);
        }
        // A guest identity is cheap, so guests from one network still share a larger cap. Hosts are signed in and are not capped this way.
        if (who.startsWith("guest:") && !shared) {
          const net = `net:${bucket}`;
          if (this.ctx.getWebSockets(net).length >= MAX_STUDIO_GUEST_SOCKETS_PER_IP) {
            return json({ error: "too many connections from this network" }, 429);
          }
          tags.push(net);
        }
      } else {
        if (!shared && this.ctx.getWebSockets(bucket).length >= MAX_STUDIO_SOCKETS_PER_IP) {
          return json({ error: "too many connections from this network" }, 429);
        }
        tags.push(bucket);
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], tags);
      pair[1].send(JSON.stringify({ type: "state", state: publicState(state, { includeUrls: false }) }));
      // A browser fails the socket if it offered subprotocols and the answer picks none.
      const headers = offersSocketProtocol(request.headers.get("Sec-WebSocket-Protocol"))
        ? { "Sec-WebSocket-Protocol": STUDIO_WS_PROTOCOL }
        : undefined;
      return new Response(null, { status: 101, webSocket: pair[0], headers });
    }

    const action = url.searchParams.get("action") ?? "";
    // Actions are Worker-built POST/PUT calls. A GET is only the public state read.
    if (action && request.method !== "POST" && request.method !== "PUT") {
      return json({ error: "unknown action" }, 400);
    }

    if (request.method === "PUT" && action === "create") {
      const body = (await request.json()) as {
        id: string;
        title: string;
        hostKeyHash: string;
      };
      const now = Date.now();
      const state: StudioState = {
        id: body.id,
        title: body.title,
        hostKeyHash: body.hostKeyHash,
        layout: "side",
        live: false,
        liveStartedAt: null,
        wantLive: false,
        liveError: null,
        egressRetryCount: 0,
        egressRetryAt: null,
        emptySince: null,
        egressId: null,
        recordingPath: null,
        separateRecordings: false,
        isoSessionId: null,
        isoTracks: [],
        bannerTitle: body.title,
        bannerSubtitle: "Building in public, episode 1",
        // RTMP_* are deployment-wide. A real ingest URL carries the operator's
        // stream key, and any account can create a studio, so only local
        // stand-ins are copied in. Owners add real URLs per studio.
        destinations: defaultDestinations(this.env).map((d) => {
          if (d.kind === "x" && xOauthConfigured(this.env)) return { ...d, url: "", enabled: false };
          return !d.url || isLoopbackUrl(d.url) ? d : { ...d, url: "", enabled: false };
        }),
        participants: [],
        talkback: null,
        micChangeRequests: [],
        chat: [],
        pinnedChat: null,
        poll: null,
        polls: [],
        pollVotes: {},
        captions: defaultCaptions(),
        holdScreens: defaultHoldScreens(),
        screenShareAudio: screenShareAudioOf(null),
        createdAt: now,
      };
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    const probe = await this.getState();
    if (!probe) return json({ error: "Studio not found" }, 404);

    const body = request.method === "GET" ? {} : ((await request.json().catch(() => ({}))) as Record<string, unknown>);
    const hostKey = typeof body.hostKey === "string" ? body.hostKey : "";
    const isHost = hostKey ? (await sha256hex(hostKey)) === probe.hostKeyHash : false;

    if (request.method === "GET" && !action) {
      return json(publicState(probe, { includeUrls: false }));
    }

    // `probe` is stale after the awaits above. Handlers re-read state themselves.
    // Egress handlers run for seconds and re-read after each await, so they stay off the lock.
    if (UNLOCKED_ACTIONS.has(action)) return this.handle(action, body, isHost);
    return this.serialize(() => this.handle(action, body, isHost));
  }

  // One write at a time: a handler reads, awaits (auth, hashing) and writes without another one slipping in.
  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async handle(action: string, body: Record<string, unknown>, isHost: boolean): Promise<Response> {
    const state = await this.getState();
    if (!state) return json({ error: "Studio not found" }, 404);

    if (action === "auth") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return json({ ok: true, includeUrls: true });
    }

    if (action === "host-snapshot") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return json({
        ok: true,
        state: publicState(state, { includeUrls: true }),
        secrets: { destinations: state.destinations, egressId: state.egressId, recordingPath: state.recordingPath },
      });
    }

    if (action === "join") return this.join(state, body, isHost);

    if (action === "guest-invites-list") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const store = await this.guestInviteStore();
      return json({
        openLink: store.openLink,
        invites: liveGuestInvites(store.invites).map(publicGuestInvite),
      });
    }

    if (action === "guest-invites-create") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const ttlHours = parseInviteTtlHours(body.ttlHours);
      if (ttlHours == null) return json({ error: "invalid ttl" }, 400);
      if (!isInviteTokenHash(body.tokenHash)) return json({ error: "token hash required" }, 400);
      const store = await this.guestInviteStore();
      const now = Date.now();
      store.invites = liveGuestInvites(store.invites, now);
      if (store.invites.length >= MAX_GUEST_INVITES) {
        await this.putGuestInviteStore(store);
        return json({ error: "too many invites" }, 429);
      }
      const invite: GuestInvite = {
        id: randomId(8),
        tokenHash: body.tokenHash,
        createdAt: now,
        expiresAt: now + ttlHours * 60 * 60 * 1000,
        usedBy: null,
        revokedAt: null,
      };
      store.invites.push(invite);
      await this.putGuestInviteStore(store);
      return json({ id: invite.id, expiresAt: invite.expiresAt });
    }

    if (action === "guest-invites-revoke") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const inviteId = asIdentity(body.inviteId);
      if (!inviteId) return json({ error: "invite not found" }, 404);
      const store = await this.guestInviteStore();
      const row = store.invites.find((invite) => invite.id === inviteId);
      if (!row) return json({ error: "invite not found" }, 404);
      if (!row.revokedAt) {
        row.revokedAt = Date.now();
        await this.putGuestInviteStore(store);
      }
      return json({ ok: true });
    }

    if (action === "guest-invites-open") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (typeof body.openLink !== "boolean") return json({ error: "openLink required" }, 400);
      const store = await this.guestInviteStore();
      store.openLink = body.openLink;
      await this.putGuestInviteStore(store);
      return json({ openLink: store.openLink });
    }

    if (action === "remove") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const identity = asIdentity(body.identity);
      if (!identity || identity === HOST_IDENTITY) return json({ error: "identity required" }, 400);
      state.participants = state.participants.filter((p) => p.identity !== identity);
      const kicked = new Set(state.kickedIdentities ?? []);
      kicked.add(identity);
      state.kickedIdentities = [...kicked];
      dropTalkbackIfGone(state);
      dropMicChangeIfGone(state);
      await this.putState(state);
      await this.enforceTalkbackLivekit(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "talkback") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const from = asIdentity(body.from);
      const to = asIdentity(body.identity);
      const on = Boolean(body.on);
      if (!from || !isHostIdentity(from)) return json({ error: "host identity required" }, 403);
      if (!on) {
        if (!state.talkback || state.talkback.from === from) state.talkback = null;
        await this.putState(state);
        await this.enforceTalkbackLivekit(state);
        return json(publicState(state, { includeUrls: true }));
      }
      if (!to || to === from) return json({ error: "identity required" }, 400);
      if (isComposerIdentity(to)) return json({ error: "identity required" }, 400);
      const person = state.participants.find((p) => p.identity === to);
      if (!person) return json({ error: "participant not found" }, 404);
      state.talkback = { from, to };
      await this.putState(state);
      await this.enforceTalkbackLivekit(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "mic-change") {
      return this.takeMicChange(state, body, isHost);
    }

    if (action === "stage") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const identity = asIdentity(body.identity);
      const on = Boolean(body.on);
      const person = state.participants.find((p) => p.identity === identity);
      if (!person) return json({ error: "participant not found" }, 404);
      const onStageCount = state.participants.filter((p) => p.onStage).length;
      if (on && !person.onStage && onStageCount >= MAX_ON_STAGE) {
        return json({ error: `Stage is full (${MAX_ON_STAGE})` }, 409);
      }
      person.onStage = on;
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "screen-share-audio") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const next = parseScreenShareAudio(body, screenShareAudioOf(state.screenShareAudio));
      if (!next) return json({ error: "invalid screen share audio" }, 400);
      state.screenShareAudio = next;
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "layout") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const layout = body.layout as LayoutId;
      if (layout !== "solo" && layout !== "side" && layout !== "screen") {
        return json({ error: "unknown layout" }, 400);
      }
      state.layout = layout;
      await this.putState(state);
      if (state.wantLive && state.egressId) {
        try {
          await updateEgressLayout(this.env, state.egressId, layout);
        } catch (err) {
          console.warn("update layout failed", err);
        }
      }
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "destinations") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const allowLoopback = isLoopbackUrl(this.env.LIVEKIT_HTTP_URL);
      const destinations = sanitizeDestinations(body.destinations, state.destinations, {
        allowLoopback,
        allowPortrait: Boolean(this.env.EGRESS_TEMPLATE_URL),
      });
      if (!destinations) return json({ error: "invalid destinations" }, 400);
      const prevLand = enabledUrls(state.destinations, "landscape");
      const prevPort = enabledUrls(state.destinations, "portrait");
      state.destinations = destinations;
      await this.putState(state);
      if (state.wantLive) {
        try {
          await this.syncLiveDestinations(state, prevLand, prevPort);
        } catch (err) {
          console.warn("update stream failed", err);
          await this.scheduleWatch(Date.now() + WATCH_MS);
        }
        return json(publicState((await this.getState()) ?? state, { includeUrls: true }));
      }
      return json(publicState((await this.getState()) ?? state, { includeUrls: true }));
    }

    if (action === "x-account") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (body.connected === undefined && body.username === undefined && body.chatOption !== undefined) {
        const option = xChatOption(body.chatOption);
        if (option === null) return json({ error: "invalid chat option" }, 400);
        const xDest = state.destinations.find((d) => d.kind === "x" && d.managed);
        if (!xDest) return json({ error: "X is not connected" }, 404);
        await updateStudioXChatOption(this.env.DB, state.id, option);
        xDest.xChatOption = option;
        await this.putState(state);
        return json(publicState(state, { includeUrls: true }));
      }
      if (body.connected === false) {
        await deleteStudioX(this.env.DB, state.id);
        const xDest = state.destinations.find((d) => d.kind === "x");
        if (xDest) {
          xDest.managed = false;
          xDest.url = "";
          xDest.detail = "Account";
          xDest.enabled = false;
          xDest.error = null;
          xDest.status = "idle";
          delete xDest.xChatOption;
        }
        await this.putState(state);
        return json(publicState(state, { includeUrls: true }));
      }
      const username = asName(body.username, "").replace(/^@/, "");
      if (!username) return json({ error: "username required" }, 400);
      const option = xChatOption(body.chatOption) ?? X_DEFAULT_CHAT_OPTION;
      let xDest = state.destinations.find((d) => d.kind === "x");
      if (!xDest) {
        xDest = {
          id: "x",
          kind: "x",
          label: "X",
          detail: `@${username}`,
          url: "",
          enabled: true,
          status: "idle",
          error: null,
          retryCount: 0,
          retryAt: null,
          aspect: "landscape",
          managed: true,
          xChatOption: option,
        };
        state.destinations = [...state.destinations, xDest];
      } else {
        xDest.managed = true;
        xDest.detail = `@${username}`;
        xDest.url = "";
        xDest.enabled = true;
        xDest.error = null;
        xDest.status = "idle";
        xDest.xChatOption = option;
      }
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "banner") {
      if (!isHost) return json({ error: "host key required" }, 403);
      state.bannerTitle = asName(body.bannerTitle, state.bannerTitle);
      state.bannerSubtitle = String(body.bannerSubtitle ?? state.bannerSubtitle).slice(0, 80);
      state.title = asName(body.title, state.title);
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "hold-screen") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const now = Date.now();
      const next = parseHoldScreenPatch(body, state.holdScreens ?? defaultHoldScreens(), now);
      if (!next) return json({ error: "invalid hold screen" }, 400);
      state.holdScreens = next;
      await this.putState(state);
      const view = holdScreenView(next);
      if (view && shouldAutoSwitchToStage(view, now)) {
        state.holdScreens = { ...next, active: null, countdownArmed: false };
        await this.putState(state);
      } else if (next.countdownArmed && next.countdownTo != null) {
        await this.scheduleWatch(next.countdownTo);
      }
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "iso-pref") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (typeof body.separateRecordings !== "boolean") return json({ error: "separateRecordings required" }, 400);
      const phaseLive = state.wantLive || state.live;
      if (phaseLive && body.separateRecordings !== Boolean(state.separateRecordings)) {
        return json({ error: "cannot change while live" }, 409);
      }
      state.separateRecordings = body.separateRecordings;
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "iso-start") {
      const person = await this.isoAuthor(state, body, isHost);
      if (!person) return json({ error: "iso auth required" }, 403);
      // Only people the host put on stage record. Green-room guests would take the
      // session's track slots and push older recordings out of history.
      const onStage = isHost || state.participants.some((p) => p.identity === person.identity && p.onStage);
      if (!onStage) return json({ error: "not on stage" }, 403);
      if (!state.separateRecordings || !state.isoSessionId) return json({ error: "not recording" }, 409);
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      if (sessionId !== state.isoSessionId) return json({ error: "not recording" }, 409);
      const kind = body.kind;
      if (!isoKindOk(kind)) return json({ error: "kind required" }, 400);
      const mimeType = typeof body.mimeType === "string" ? body.mimeType.trim().slice(0, 80) : "";
      if (!isoMimeOk(mimeType)) return json({ error: "mimeType required" }, 400);
      const startedAt = typeof body.startedAt === "number" && Number.isFinite(body.startedAt) ? body.startedAt : Date.now();
      const plan = isoTracksForStart(state.isoTracks ?? [], person.identity, state.isoSessionId);
      if (!plan) return json({ error: "too many tracks" }, 429);
      const track: IsoTrack = {
        id: randomId(8).toLowerCase(),
        sessionId: state.isoSessionId,
        identity: person.identity,
        name: person.name,
        kind,
        mimeType,
        startedAt,
        endedAt: null,
        bytes: 0,
        chunks: 0,
        complete: false,
      };
      state.isoTracks = [...plan.kept, track];
      await this.putState(state);
      for (const droppedId of plan.dropped) {
        try {
          await deleteIsoTrackObjects((await storeFor(this.env, state.id)).RECORDINGS, state.id, droppedId);
        } catch {
          /* list no longer points at these objects */
        }
        await this.deleteIsoNonces(droppedId);
      }
      return json({ track });
    }

    if (action === "iso-chunk") {
      const person = await this.isoAuthor(state, body, isHost);
      if (!person) return json({ error: "iso auth required" }, 403);
      const trackId = typeof body.trackId === "string" ? body.trackId : "";
      const index = parseChunkIndex(String(body.index ?? ""));
      const bytes = typeof body.bytes === "number" && Number.isFinite(body.bytes) ? body.bytes : -1;
      if (!trackId || index === null) return json({ error: "chunk required" }, 400);
      if (bytes < 0 || bytes > ISO_CHUNK_MAX_BYTES) return json({ error: "chunk too large" }, 400);
      const track = (state.isoTracks ?? []).find((row) => row.id === trackId);
      if (!track || track.identity !== person.identity) return json({ error: "track not found" }, 404);
      if (track.complete) return json({ error: "track complete" }, 409);
      // Only the next index: rewriting an earlier chunk would dodge the byte caps.
      if (index !== track.chunks) return json({ error: "chunk out of order" }, 409);
      if (!isoChunkFits(state.isoTracks ?? [], track, bytes)) {
        return json({ error: "recording too large" }, 413);
      }
      // Validate reserves the index for one upload. Only that upload commits (after its R2
      // put) or aborts (the Worker times the put out), so a second put to the same key cannot store bytes nobody counted.
      const held = track.pending;
      if (body.commit === true || body.abort === true) {
        const nonce = typeof body.nonce === "string" ? body.nonce : "";
        if (!held || held.index !== index || held.nonce !== nonce || held.bytes !== bytes) {
          return json({ error: "chunk out of order" }, 409);
        }
        if (body.commit === true) {
          await this.appendIsoNonce(trackId, index, nonce);
          track.pending = undefined;
          track.bytes += bytes;
          track.chunks = index + 1;
        } else {
          track.pending = undefined;
        }
        await this.putState(state);
        return json({ track });
      }
      if (held && held.index === index && Date.now() - held.at < ISO_RESERVATION_TTL_MS) {
        return json({ error: "chunk in flight" }, 429);
      }
      track.pending = { index, bytes, nonce: randomId(16), at: Date.now() };
      await this.putState(state);
      return json({ track, nonce: track.pending.nonce });
    }

    if (action === "iso-complete") {
      const person = await this.isoAuthor(state, body, isHost);
      if (!person) return json({ error: "iso auth required" }, 403);
      const trackId = typeof body.trackId === "string" ? body.trackId : "";
      const track = (state.isoTracks ?? []).find((row) => row.id === trackId);
      if (!track || track.identity !== person.identity) return json({ error: "track not found" }, 404);
      track.complete = true;
      track.endedAt = Date.now();
      await this.putState(state);
      return json({ track });
    }

    if (action === "iso-list") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return json({
        mixed: state.recordingPath
          ? { filename: mixedFilename(state.recordingPath), startedAt: state.liveStartedAt }
          : null,
        captions: state.captionCues ? { filename: CAPTION_VTT_FILE, cues: state.captionCues } : null,
        polls: listedPolls(state),
        tracks: [...(state.isoTracks ?? [])],
      });
    }

    if (action === "iso-get") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const trackId = typeof body.trackId === "string" ? body.trackId : "";
      const track = (state.isoTracks ?? []).find((row) => row.id === trackId);
      if (!track) return json({ error: "track not found" }, 404);
      const nonces = await this.isoNoncesFor(trackId, track.chunks);
      return json({ track, nonces });
    }

    if (action === "egress-beat") {
      const latest = (await this.getState()) ?? state;
      const egressId = typeof body.egressId === "string" ? body.egressId : "";
      if (!latest.wantLive || !egressId) {
        return json({ ok: true, ignored: true });
      }
      const now = Date.now();
      if (egressId === latest.egressId) {
        latest.egressHeartbeatAt = now;
      } else if (egressId === latest.portraitEgressId) {
        latest.portraitHeartbeatAt = now;
      } else {
        return json({ ok: true, ignored: true });
      }
      await this.putState(latest);
      await this.scheduleWatch(now + heartbeatStaleMs(this.env.CASTHOP_HEARTBEAT_MS));
      return json({ ok: true });
    }

    if (action === "claim-live") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (state.egressId && state.wantLive) {
        return json({
          ok: true,
          already: true,
          state: publicState(state, { includeUrls: true }),
          secrets: { destinations: state.destinations, egressId: state.egressId, recordingPath: state.recordingPath },
        });
      }
      if (claimIsHeld(state.liveStartingAt)) return json({ error: "already starting" }, 409);
      state.liveStartingAt = Date.now();
      state.wantLive = true;
      await this.putState(state);
      return json({
        ok: true,
        already: false,
        secrets: { destinations: state.destinations, egressId: state.egressId, recordingPath: state.recordingPath },
      });
    }

    if (action === "start-live") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return this.startLive(state);
    }

    if (action === "stop-live") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return this.stopLive(state, "stopped");
    }

    // Hosted mode: the Worker removes a studio for good. Needs the host key, which only the Worker can derive.
    if (action === "destroy") {
      if (!isHost) return json({ error: "host key required" }, 403);
      try {
        await this.stopLive(state, "stopped");
      } catch {
        /* egress may already be gone */
      }
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return json({ ok: true });
    }

    if (action === "live") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (typeof body.live !== "boolean") return json({ error: "live required" }, 400);
      if (body.live) return this.startLive(state);
      return this.stopLive(state, "stopped");
    }

    if (action === "webhook") {
      const latest = (await this.getState()) ?? state;
      return this.onWebhook(latest, body);
    }

    if (action === "watch") {
      await this.watchAndChat(state);
      const latest = (await this.getState()) ?? state;
      return json(publicState(latest, { includeUrls: false }));
    }

    if (action === "pin") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (body.chatId === null || body.chatId === "") {
        state.pinnedChat = null;
        await this.putState(state);
        return json(publicState(state, { includeUrls: true }));
      }
      const chatId = typeof body.chatId === "string" ? body.chatId.slice(0, 80) : "";
      const msg = state.chat.find((m) => m.id === chatId);
      if (!msg) return json({ error: "comment not found" }, 404);
      state.pinnedChat = {
        id: msg.id,
        name: msg.name,
        text: msg.text,
        source: msg.source,
        ...(msg.alert ? { alert: msg.alert } : {}),
      };
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "captions-pref") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const next = parseCaptionSettings(body, state.captions);
      if (!next) return json({ error: "on and burn must be booleans" }, 400);
      state.captions = next;
      if (!next.on) {
        state.captionLine = null;
        this.captionBuffer.clear();
      }
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "caption") return this.takeCaption(state, body, isHost);

    if (action === "captions-get") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return this.captionFile(state);
    }

    if (action === "poll-create") {
      if (!isHost) return json({ error: "host key required" }, 403);
      if (state.poll?.status === "open") return json({ error: "poll already open" }, 409);
      const parsed = parsePollCreate(body);
      if (!parsed) return json({ error: "question and 2 to 5 options required" }, 400);
      const poll = startNewPoll(state, parsed);
      if (!poll) return json({ error: "poll already open" }, 409);
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "poll-update") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const pollId = typeof body.pollId === "string" ? body.pollId : "";
      if (!state.poll || (pollId && state.poll.id !== pollId)) return json({ error: "poll not found" }, 404);
      if (body.end === true) {
        if (!endPoll(state)) return json({ error: "poll is not open" }, 400);
      } else if (body.show === true || body.show === false) {
        setPollShow(state, body.show);
      } else {
        return json({ error: "end or show required" }, 400);
      }
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }

    if (action === "polls-list") {
      if (!isHost) return json({ error: "host key required" }, 403);
      return json({ polls: listedPolls(state) });
    }

    if (action === "poll-get") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const pollId = typeof body.pollId === "string" ? body.pollId : "";
      const poll = findPoll(state, pollId);
      if (!poll) return json({ error: "poll not found" }, 404);
      return json({ poll });
    }

    if (action === "poll-csv") {
      if (!isHost) return json({ error: "host key required" }, 403);
      const pollId = typeof body.pollId === "string" ? body.pollId : "";
      const poll = findPoll(state, pollId);
      if (!poll) return json({ error: "poll not found" }, 404);
      return new Response(writePollCsv(poll), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="poll-${poll.id}.csv"`,
        },
      });
    }

    if (action === "chat") {
      const person = await this.chatAuthor(state, body, isHost);
      if (!person) return json({ error: "chat auth required" }, 403);
      if (!this.allowChat(person.identity)) return json({ error: "slow down" }, 429);
      const trimmed = asChatText(body.text);
      if (!trimmed) return json({ error: "empty" }, 400);
      const msg = {
        id: crypto.randomUUID(),
        from: person.identity,
        name: person.name,
        text: trimmed,
        at: Date.now(),
        source: "studio" as const,
      };
      state.chat.push(msg);
      state.chat = state.chat.slice(-100);
      applyPollVotes(state, [msg]);
      await this.putState(state);
      return json(publicState(state, { includeUrls: false }));
    }

    return json({ error: "unknown action" }, 400);
  }

  async alarm(): Promise<void> {
    await this.flushPlatformMessages();
    await this.flushCaptions();
    const state = await this.getState();
    if (!state) return;
    await this.clearHoldScreenIfDue(state);
    const latest = (await this.getState()) ?? state;
    await this.watchAndChat(latest);
  }

  private async clearHoldScreenIfDue(state: StudioState): Promise<void> {
    const screens = state.holdScreens ?? defaultHoldScreens();
    const view = holdScreenView(screens);
    if (!shouldAutoSwitchToStage(view, Date.now())) return;
    state.holdScreens = { ...screens, active: null, countdownArmed: false };
    await this.putState(state);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let parsed: Incoming;
    try {
      parsed = JSON.parse(message) as Incoming;
    } catch {
      return;
    }
    if (parsed.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }
    if (parsed.type === "chat") {
      await this.serialize(async () => {
        const state = await this.getState();
        if (!state) return;
        const hostKey = typeof parsed.hostKey === "string" ? parsed.hostKey : "";
        const isHost = hostKey ? (await sha256hex(hostKey)) === state.hostKeyHash : false;
        const person = await this.chatAuthor(state, parsed as unknown as Record<string, unknown>, isHost);
        if (!person) return;
        if (!this.allowChat(person.identity)) return;
        const text = asChatText(parsed.text);
        if (!text) return;
        const msg = {
          id: crypto.randomUUID(),
          from: person.identity,
          name: person.name,
          text,
          at: Date.now(),
          source: "studio" as const,
        };
        state.chat.push(msg);
        state.chat = state.chat.slice(-100);
        applyPollVotes(state, [msg]);
        await this.putState(state);
      });
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    const state = await this.getState();
    if (state?.wantLive) await this.scheduleWatch(Date.now() + WATCH_MS);
  }

  private async startLive(state: StudioState, fromWatch = false): Promise<Response> {
    if (state.live && state.egressId) {
      if (enabledUrls(state.destinations, "portrait").length && !state.portraitEgressId && !this.launching) {
        this.launching = true;
        try {
          await this.ensurePortraitEgress(state);
        } finally {
          this.launching = false;
        }
        return json(publicState((await this.getState()) ?? state, { includeUrls: true }));
      }
      await this.scheduleWatch(Date.now() + WATCH_MS);
      return json(publicState(state, { includeUrls: true }));
    }
    if (!fromWatch && state.egressId && state.wantLive && !state.liveFailed) {
      await this.scheduleWatch(Date.now() + WATCH_MS);
      return json(publicState(state, { includeUrls: true }));
    }
    // A stop still waiting on LiveKit would not see a compositor started now.
    if (!fromWatch && this.stopsInFlight > 0) return json({ error: "still stopping" }, 409);
    const claimed = claimIsHeld(state.liveStartingAt) && !state.egressId;
    if (!fromWatch && (this.launching || claimed || (claimIsHeld(state.liveStartingAt) && !state.wantLive))) {
      return json({ error: "already starting" }, 409);
    }
    if (fromWatch && this.launching) {
      await this.scheduleWatch(Date.now() + WATCH_MS);
      return json(publicState(state, { includeUrls: true }));
    }

    this.launching = true;
    try {
      return await this.runStartLive(state, fromWatch);
    } finally {
      this.launching = false;
    }
  }

  private beginIsoSession(state: StudioState): void {
    if (!state.separateRecordings) return;
    if (!state.isoSessionId) state.isoSessionId = randomId(8).toLowerCase();
  }

  private async runStartLive(state: StudioState, fromWatch = false): Promise<Response> {
    state.wantLive = true;
    state.liveFailed = false;
    if (!fromWatch) {
      state.egressRecoveringSince = null;
      this.clearPortraitRecovery(state);
    }
    state.liveStartingAt = Date.now();
    this.beginIsoSession(state);
    if (!fromWatch) await this.resetCaptions(state);
    await this.putState(state);

    let listed: ReturnType<typeof parseEgressList> = [];
    try {
      listed = parseEgressList(await listEgressRaw(this.env, state.id));
    } catch (err) {
      console.warn("list egress on start", err);
      const fresh = await this.getState();
      if (!fresh?.wantLive) return json(publicState(fresh ?? state, { includeUrls: true }));
      return this.markRetry(fresh, "Could not check egress");
    }
    const afterList = await this.getState();
    if (!afterList?.wantLive) return json(publicState(afterList ?? state, { includeUrls: true }));
    state = afterList;

    let identities: string[] | null = null;
    try {
      identities = parseParticipantIdentities(await listRoomParticipantsRaw(this.env, state.id));
    } catch {
      identities = null;
    }
    const afterPeople = await this.getState();
    if (!afterPeople?.wantLive) return json(publicState(afterPeople ?? state, { includeUrls: true }));
    state = afterPeople;
    const occupied = identities ? studioHasPeople(identities) : false;

    const landSkip = skipIds(state.abandonedEgressIds, state.portraitEgressId);
    const portSkip = skipIds(state.abandonedEgressIds, state.egressId);
    const active = pickActiveEgress(listed, state.egressId, landSkip);
    const portraitActive = pickActiveEgress(listed, state.portraitEgressId ?? null, portSkip);
    if (!portraitActive && state.portraitEgressId) {
      state.portraitEgressId = null;
      state.portraitHeartbeatAt = null;
    }
    const producing = active ? egressIsProducing(active, { alreadyLive: state.live }) : false;
    const portraitProducing = portraitActive ? egressIsProducing(portraitActive, { alreadyLive: false }) : false;
    const stale = heartbeatStaleMs(this.env.CASTHOP_HEARTBEAT_MS);
    const landHealthy =
      Boolean(active) &&
      producing &&
      !this.compositorGone(state, identities, active!.egressId) &&
      !heartbeatLost(state, Date.now(), stale);
    if (landHealthy && active) {
      state.wantLive = true;
      state.live = true;
      state.liveFailed = false;
      state.liveStartedAt = state.liveStartedAt ?? Date.now();
      state.liveStartingAt = undefined;
      state.egressId = active.egressId;
      state.liveError = null;
      state.egressRetryCount = 0;
      state.egressRetryAt = null;
      state.egressRecoveringSince = null;
      applyStreamResults(destsForAspect(state.destinations, "landscape"), active.streams, true, Date.now(), true);
      if (portraitActive) {
        state.portraitEgressId = portraitActive.egressId;
        applyStreamResults(
          destsForAspect(state.destinations, "portrait"),
          portraitActive.streams,
          true,
          Date.now(),
          portraitProducing,
        );
      }
      await this.putState(state);
      if (enabledUrls(state.destinations, "portrait").length && !state.portraitEgressId) {
        await this.ensurePortraitEgress(state);
      }
      await this.scheduleWatch(Date.now() + nextWatchMs(true));
      return json(publicState((await this.getState()) ?? state, { includeUrls: true }));
    }
    if (active && state.egressId === active.egressId && isRunningHealth(active.status)) {
      setDestStatuses(state.destinations, "connecting", null, "landscape");
      await this.putState(state);
      await this.scheduleWatch(Date.now() + nextWatchMs(false));
      return json(publicState(state, { includeUrls: true }));
    }
    if (active) {
      await this.abandonEgress(state, active.egressId);
      const afterStop = await this.getState();
      if (!afterStop?.wantLive) return json(publicState(afterStop ?? state, { includeUrls: true }));
      state = afterStop;
    }

    state.liveError = null;
    setDestStatuses(state.destinations, "connecting", null, "landscape");
    if (enabledUrls(state.destinations, "portrait").length && !state.portraitEgressId) {
      setDestStatuses(state.destinations, "connecting", null, "portrait");
    }
    await this.putState(state);

    if (!occupied) {
      await this.scheduleWatch(Date.now() + WATCH_MS);
      return json(publicState(state, { includeUrls: true }));
    }

    await this.prepareXLive(state);
    await this.putState(state);

    const landUrls = enabledUrls(state.destinations, "landscape");
    const portUrls = enabledUrls(state.destinations, "portrait");
    const filepath = recordingPathFor(state.id);
    const budget = recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS);
    const remaining = remainingRecoveryMs(state, Date.now(), budget);
    if (remaining !== null && remaining < 1) return this.markFailed(state, state.liveError ?? "Could not go live");
    try {
      const { egressId } = await startRoomComposite({
        env: this.env,
        room: state.id,
        layout: state.layout,
        urls: landUrls,
        filepath,
        timeoutMs: startEgressTimeoutMs(remaining),
      });
      const latest = await this.getState();
      if (!latest) return json({ error: "Studio not found" }, 404);
      if (!latest.wantLive) {
        try {
          await stopEgress(this.env, egressId);
        } catch {
          /* host already ended */
        }
        return json(publicState(latest, { includeUrls: true }));
      }
      latest.live = false;
      latest.liveStartingAt = latest.liveStartingAt ?? Date.now();
      latest.egressId = egressId;
      latest.recordingPath = filepath;
      latest.liveError = fromWatch ? latest.liveError : null;
      latest.egressRetryCount = 0;
      latest.egressRetryAt = null;
      latest.egressHeartbeatAt = null;
      setDestStatuses(latest.destinations, "connecting", null, "landscape");
      await this.putState(latest);
      if (portUrls.length) await this.ensurePortraitEgress(latest);
      await this.startXBroadcastIfNeeded((await this.getState()) ?? latest);
      await this.scheduleWatch(Date.now() + nextWatchMs(false));
      return json(publicState((await this.getState()) ?? latest, { includeUrls: true }));
    } catch (err) {
      console.warn("egress start failed", err);
      const latest = (await this.getState()) ?? state;
      if (!latest.wantLive) return json(publicState(latest, { includeUrls: true }));
      return this.markRetry(latest, "Could not go live");
    }
  }

  private async stopLive(stale: StudioState, reason: string): Promise<Response> {
    this.stopsInFlight += 1;
    try {
      // Write the last spoken lines first; the flush re-reads state, so ours must come after.
      await this.flushCaptions();
      return await this.runStopLive((await this.getState()) ?? stale, reason);
    } finally {
      this.stopsInFlight -= 1;
    }
  }

  private async runStopLive(state: StudioState, reason: string): Promise<Response> {
    state.wantLive = false;
    state.liveStartingAt = undefined;
    state.egressRetryAt = null;
    state.emptySince = null;
    await this.putState(state);
    const stopped = await this.stopRoomEgress(state);
    // A compositor recorded after our ListEgress was not in the stop set. Stop it too
    // before clearing its id, or it keeps streaming while the studio shows Not live.
    const recorded = (await this.getState()) ?? state;
    const missed = [recorded.egressId, recorded.portraitEgressId].filter(
      (id): id is string => typeof id === "string" && !stopped.has(id),
    );
    for (const id of missed) await this.stopOneEgress(id);
    const latest = missed.length ? ((await this.getState()) ?? recorded) : recorded;
    latest.wantLive = false;
    latest.live = false;
    latest.liveFailed = false;
    latest.liveStartedAt = null;
    latest.liveStartingAt = undefined;
    latest.egressId = null;
    latest.isoSessionId = null;
    latest.portraitEgressId = null;
    latest.liveError = reason === "stopped" ? null : reason;
    latest.egressRetryCount = 0;
    latest.egressRetryAt = null;
    latest.egressRecoveringSince = null;
    latest.egressHeartbeatAt = null;
    latest.portraitHeartbeatAt = null;
    this.clearPortraitRecovery(latest);
    latest.destChat = undefined;
    latest.captionLine = null;
    await this.endXLive(latest);
    this.platformHub?.close();
    this.platformBuffer = [];
    setDestStatuses(latest.destinations, reason === "stopped" ? "stopped" : "idle", null);
    if (reason === "stopped") {
      for (const d of latest.destinations) {
        if (!d.enabled) d.status = "idle";
        else if (d.status === "stopped") d.status = "idle";
      }
    }
    await this.putState(latest);
    await this.clearWatch();
    return json(publicState(latest, { includeUrls: true }));
  }

  private async onWebhook(state: StudioState, body: Record<string, unknown>): Promise<Response> {
    const event = webhookEventName(body);
    const room = webhookRoomName(body);
    if (room && room !== state.id) return json({ ok: true, ignored: true });

    if (event === "track_published") {
      const track = webhookPublishedTrack(body);
      const latest = (await this.getState()) ?? state;
      if (track && (track.name === TALKBACK_TRACK_NAME || latest.talkback)) {
        await this.enforceTalkbackLivekit(latest, track);
      }
    }
    if (event === "participant_joined") {
      await this.enforceGrants(webhookParticipantIdentity(body), webhookParticipantCanPublish(body));
      const latest = (await this.getState()) ?? state;
      if (latest.talkback) await this.enforceTalkbackLivekit(latest);
    }
    if (event === "participant_left") {
      const gone = webhookParticipantIdentity(body);
      await this.endTalkbackIfIdentity(gone);
      await this.endMicChangeIfIdentity(gone);
    }
    if (event === "participant_left" || event === "participant_joined" || event === "room_finished") {
      await this.watchPresence(state, event === "room_finished");
      const latest = (await this.getState()) ?? state;
      return json(publicState(latest, { includeUrls: false }));
    }

    const info = parseEgressInfo(body);
    if (info) await this.applyEgress(state, info, event);
    else await this.watch(state);
    const latest = (await this.getState()) ?? state;
    return json(publicState(latest, { includeUrls: false }));
  }

  // LiveKit enforces whatever the joining token grants. A token minted before a removal or
  // stage-off still verifies, so re-apply the studio's own decision when that identity joins.
  private async enforceGrants(identity: string, joinedWithPublish: boolean): Promise<void> {
    if (!identity || isComposerIdentity(identity)) return;
    // Read now, not when the webhook arrived: a stage-on may have landed in between.
    const state = await this.getState();
    if (!state) return;
    try {
      if ((state.kickedIdentities ?? []).includes(identity)) {
        await removeParticipant(this.env, state.id, identity);
        return;
      }
      if (isHostIdentity(identity)) return;
      // Only undo a publish grant the token actually carried. Revoking a guest who joined
      // without one would race the host's stage-on and could win.
      const person = state.participants.find((p) => p.identity === identity);
      if (joinedWithPublish && !person?.onStage) await updateParticipantPublish(this.env, state.id, identity, false);
    } catch (err) {
      console.warn("enforce grants", err);
    }
  }

  private async watchAndChat(state: StudioState): Promise<void> {
    await this.watch(state);
    const latest = await this.getState();
    if (!latest) return;
    await this.startXBroadcastIfNeeded(latest);
    const after = (await this.getState()) ?? latest;
    await this.pollDestChat(after);
    await this.pollXLiveChat((await this.getState()) ?? after);
    await this.tickPlatforms(chatActive((await this.getState()) ?? after));
  }

  // Twitch and Kick hold sockets. Each reconnects on its own backoff; the alarm only revives due ones.
  private async tickPlatforms(wantLive: boolean): Promise<void> {
    const configured = platformsConfigured(this.env);
    if (!configured.twitch && !configured.kick) return;
    if (!wantLive) {
      this.platformHub?.close();
      this.platformBuffer = [];
      return;
    }
    this.platformHub ??= new PlatformHub(this.env, (msgs) => this.bufferPlatformMessages(msgs));
    const retryAt = await this.platformHub.tick(Date.now());
    if (retryAt !== null) await this.scheduleWatch(retryAt);
  }

  // Frames are buffered and written together about once a second, or on the next alarm.
  private bufferPlatformMessages(msgs: PlatformMessage[]): void {
    this.platformBuffer.push(...msgs);
    this.platformFlushTimer ??= setTimeout(() => void this.flushPlatformMessages(), PLATFORM_FLUSH_MS);
  }

  // One write through the same lock as every other chat write (#65).
  private flushPlatformMessages(): Promise<void> {
    if (this.platformFlushTimer) clearTimeout(this.platformFlushTimer);
    this.platformFlushTimer = null;
    const msgs = this.platformBuffer;
    this.platformBuffer = [];
    if (!msgs.length) return Promise.resolve();
    return this.serialize(async () => {
      const state = await this.getState();
      if (!state?.wantLive) return;
      const seen = new Set(state.chat.map((m) => m.id));
      // Adding as we go also drops duplicates inside the buffer itself.
      const fresh = msgs.filter((m) => !seen.has(m.id) && seen.add(m.id));
      if (!fresh.length) return;
      state.chat = [...state.chat, ...fresh].slice(-100);
      applyPollVotes(state, fresh);
      await this.putState(state);
    }).catch((err) => console.warn("platform chat write", err));
  }

  private async takeCaption(state: StudioState, body: Record<string, unknown>, isHost: boolean): Promise<Response> {
    const person = await this.chatAuthor(state, body, isHost);
    if (!person) return json({ error: "caption auth required" }, 403);
    const me = state.participants.find((p) => p.identity === person.identity);
    if (!isHost && !me?.onStage) return json({ error: "not on stage" }, 403);
    // VTT 00:00 is the recording start; cues before that would shift the file.
    if (!state.captions.on || !state.wantLive || !state.liveStartedAt) return json({ ok: true, accepted: false });
    if (!allowHit(this.captionHits, person.identity, CAPTION_RATE_MAX, CAPTION_WINDOW_MS)) {
      return json({ error: "slow down" }, 429);
    }
    const text = cleanCaptionText(body.text);
    if (!text) return json({ ok: true, accepted: false });
    // The client sends spans, not clock times, so a wrong device clock cannot move a cue.
    const span = clampMs(body.durationMs, 100, CAPTION_SPAN_MAX_MS);
    const end = Date.now() - clampMs(body.ageMs, 0, CAPTION_SPAN_MAX_MS);
    this.bufferCaption({ from: person.identity, name: person.name, text, start: end - span, end });
    return json({ ok: true, accepted: true });
  }

  private bufferCaption(cue: CaptionCue): void {
    this.captionBuffer.add(cue);
    this.captionFlushTimer ??= setTimeout(() => void this.flushCaptions(), CAPTION_FLUSH_MS);
  }

  // One write per second at most, through the same lock as every other state write (#65).
  private flushCaptions(): Promise<void> {
    if (this.captionFlushTimer) clearTimeout(this.captionFlushTimer);
    this.captionFlushTimer = null;
    const cues = this.captionBuffer.take();
    if (!cues.length) return Promise.resolve();
    return this.serialize(async () => {
      const state = await this.getState();
      if (!state?.captions.on || !state.liveStartedAt) return;
      const chunks = chunkCues(cues);
      let n = state.captionChunks ?? 0;
      if (n + chunks.length > CAPTION_CHUNKS_MAX) return;
      const entries: Record<string, CaptionCue[]> = {};
      for (const chunk of chunks) entries[captionStorageKey(++n)] = chunk;
      await this.ctx.storage.put(entries);
      const last = cues[cues.length - 1];
      state.captionChunks = n;
      state.captionCues = (state.captionCues ?? 0) + cues.length;
      state.captionBase ??= state.liveStartedAt;
      if (last) state.captionLine = { name: last.name, text: last.text, at: last.end };
      await this.putState(state);
    }).catch((err) => console.warn("caption write", err));
  }

  private async readCaptions(state: StudioState): Promise<CaptionCue[]> {
    const keys = Array.from({ length: state.captionChunks ?? 0 }, (_, i) => captionStorageKey(i + 1));
    const cues: CaptionCue[] = [];
    // Storage reads take at most 128 keys.
    for (let i = 0; i < keys.length; i += 128) {
      const batch = keys.slice(i, i + 128);
      const rows = await this.ctx.storage.get<CaptionCue[]>(batch);
      for (const key of batch) cues.push(...(rows.get(key) ?? []));
    }
    return cues;
  }

  private async captionFile(state: StudioState): Promise<Response> {
    const cues = await this.readCaptions(state);
    if (!cues.length) return json({ error: "no captions" }, 404);
    const base = state.liveStartedAt ?? state.captionBase ?? Math.min(...cues.map((c) => c.start));
    return new Response(writeVtt(cues, base), {
      headers: {
        "Content-Type": "text/vtt; charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + CAPTION_VTT_FILE + '"',
      },
    });
  }

  private async resetCaptions(state: StudioState): Promise<void> {
    this.captionBuffer.clear();
    const keys = Array.from({ length: state.captionChunks ?? 0 }, (_, i) => captionStorageKey(i + 1));
    for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
    state.captionChunks = 0;
    state.captionCues = 0;
    state.captionBase = null;
    state.captionLine = null;
  }

  private async dropDestChat(state: StudioState): Promise<void> {
    if (!state.destChat?.youtube && !state.destChat?.x) return;
    state.destChat = undefined;
    await this.putState(state);
  }

  private async loadXTokens(studioId: string) {
    const row = await studioXByStudio(this.env.DB, studioId);
    if (!row) return null;
    const tokens = await liveXTokens(this.env, row);
    if (!tokens) return null;
    if (tokens.expiresAt !== row.access_expires_at || tokens.refresh !== row.refresh_token) {
      await updateStudioXTokens(this.env.DB, studioId, tokens);
    }
    return { row, tokens };
  }

  private async prepareXLive(state: StudioState): Promise<void> {
    const dest = state.destinations.find((d) => d.kind === "x" && d.enabled);
    if (!dest || !xOauthConfigured(this.env)) return;
    const loaded = await this.loadXTokens(state.id);
    if (!loaded) {
      if (!dest.managed && dest.url) return;
      dest.status = "failed";
      dest.error = "Connect an X account first.";
      dest.url = "";
      return;
    }
    const { row, tokens } = loaded;
    const source = await ensureXSource(tokens, row.source_id);
    if ("message" in source) {
      dest.status = "failed";
      dest.error = source.message;
      dest.url = "";
      return;
    }
    if (source.id !== row.source_id) await updateStudioXSource(this.env.DB, state.id, source.id);
    const url = await xSourceIngest(tokens, source);
    if (!url) {
      dest.status = "failed";
      dest.error = xLiveMessage(502);
      dest.url = "";
      return;
    }
    dest.url = url;
    dest.managed = true;
    dest.error = null;
  }

  private async failManagedXDest(state: StudioState, dest: Destination, message: string): Promise<void> {
    const prevLand = enabledUrls(state.destinations, "landscape");
    const prevPort = enabledUrls(state.destinations, "portrait");
    dest.status = "failed";
    dest.error = message;
    dest.url = "";
    await this.putState(state);
    if (state.egressId) {
      const latest = (await this.getState()) ?? state;
      await this.syncLiveDestinations(latest, prevLand, prevPort);
    }
  }

  private async startXBroadcastIfNeeded(state: StudioState): Promise<void> {
    if (!xOauthConfigured(this.env) || !state.wantLive) return;
    const dest = state.destinations.find((d) => d.kind === "x" && d.enabled && d.managed);
    if (!dest?.url) return;
    const row = await studioXByStudio(this.env.DB, state.id);
    if (row?.broadcast_id) return;
    const loaded = await this.loadXTokens(state.id);
    if (!loaded) return;
    const sourceId = loaded.row.source_id;
    if (!sourceId) return;
    const option = xChatOption(loaded.row.chat_option) ?? dest.xChatOption ?? X_DEFAULT_CHAT_OPTION;
    const started = await startXBroadcast(loaded.tokens, {
      sourceId,
      title: state.title,
      chatOption: option,
    });
    if ("retry" in started) return;
    if ("message" in started) {
      await this.failManagedXDest(state, dest, started.message);
      return;
    }
    await updateStudioXBroadcast(this.env.DB, state.id, started.broadcast.id);
  }

  private async endXLive(state: StudioState): Promise<void> {
    const dest = state.destinations.find((d) => d.kind === "x" && d.managed);
    if (dest) dest.url = "";
    const row = await studioXByStudio(this.env.DB, state.id);
    if (!row?.broadcast_id) return;
    const loaded = await this.loadXTokens(state.id);
    if (loaded) await endXBroadcast(loaded.tokens, row.broadcast_id);
    await updateStudioXBroadcast(this.env.DB, state.id, null);
  }

  private async pollXLiveChat(state: StudioState): Promise<void> {
    if (!xOauthConfigured(this.env)) return;
    if (!chatActive(state)) {
      if (state.destChat?.x) await this.dropDestChat(state);
      return;
    }
    const now = Date.now();
    const cursor = state.destChat?.x;
    if (cursor && cursor.nextPollAt > now) {
      await this.scheduleWatch(cursor.nextPollAt);
      return;
    }
    const row = await studioXByStudio(this.env.DB, state.id);
    const broadcastId = row?.broadcast_id;
    if (!broadcastId) return;
    try {
      const loaded = await this.loadXTokens(state.id);
      if (!loaded) return;
      const page = await fetchXChatPage(loaded.tokens, broadcastId, cursor?.pageToken);
      const fresh = (await this.getState()) ?? state;
      if (!chatActive(fresh)) {
        await this.dropDestChat(fresh);
        return;
      }
      if (!page) {
        const nextPollAt = now + DEST_CHAT_BACKOFF_MS;
        fresh.destChat = { ...fresh.destChat, x: { liveChatId: broadcastId, pageToken: cursor?.pageToken, nextPollAt } };
        await this.putState(fresh);
        await this.scheduleWatch(nextPollAt);
        return;
      }
      const seen = new Set(fresh.chat.map((m) => m.id));
      const added: ChatMessage[] = [];
      for (const msg of page.comments) {
        if (seen.has(msg.id)) continue;
        fresh.chat.push(msg);
        seen.add(msg.id);
        added.push(msg);
      }
      fresh.chat = fresh.chat.slice(-100);
      applyPollVotes(fresh, added);
      const nextPollAt = now + page.pollAfterMs;
      fresh.destChat = {
        ...fresh.destChat,
        x: { liveChatId: broadcastId, pageToken: page.pageToken, nextPollAt },
      };
      await this.putState(fresh);
      await this.scheduleWatch(nextPollAt);
    } catch (err) {
      console.warn("x chat poll", err);
      const fresh = (await this.getState()) ?? state;
      if (!chatActive(fresh)) {
        await this.dropDestChat(fresh);
        return;
      }
      const nextPollAt = now + DEST_CHAT_BACKOFF_MS;
      fresh.destChat = { ...fresh.destChat, x: { liveChatId: broadcastId, pageToken: cursor?.pageToken, nextPollAt } };
      await this.putState(fresh);
      await this.scheduleWatch(nextPollAt);
    }
  }

  private async pollDestChat(state: StudioState): Promise<void> {
    const youtube = destChatProviders.find((p) => p.id === "youtube");
    if (!youtube || !destChatConfigured(this.env, state.id).youtube) return;
    if (!chatActive(state)) {
      await this.dropDestChat(state);
      return;
    }
    const now = Date.now();
    const cursor = state.destChat?.youtube;
    if (cursor && cursor.nextPollAt > now) {
      await this.scheduleWatch(cursor.nextPollAt);
      return;
    }
    try {
      const { page, liveChatId, cache } = await youtube.poll(this.env, cursor ?? {}, this.youtubeToken);
      this.youtubeToken = cache;
      const fresh = (await this.getState()) ?? state;
      if (!chatActive(fresh)) {
        await this.dropDestChat(fresh);
        return;
      }
      if (!page || !liveChatId) {
        const nextPollAt = now + DEST_CHAT_BACKOFF_MS;
        fresh.destChat = {
          ...fresh.destChat,
          youtube: { liveChatId: liveChatId || cursor?.liveChatId, pageToken: cursor?.pageToken, nextPollAt },
        };
        await this.putState(fresh);
        await this.scheduleWatch(nextPollAt);
        return;
      }
      const seen = new Set(fresh.chat.map((m) => m.id));
      const added: ChatMessage[] = [];
      for (const msg of page.comments) {
        if (seen.has(msg.id)) continue;
        fresh.chat.push(msg);
        seen.add(msg.id);
        added.push(msg);
      }
      fresh.chat = fresh.chat.slice(-100);
      applyPollVotes(fresh, added);
      const nextPollAt = now + page.pollAfterMs;
      fresh.destChat = { ...fresh.destChat, youtube: { liveChatId, pageToken: page.pageToken, nextPollAt } };
      await this.putState(fresh);
      await this.scheduleWatch(nextPollAt);
    } catch (err) {
      console.warn("youtube chat poll", err);
      const fresh = (await this.getState()) ?? state;
      if (!chatActive(fresh)) {
        await this.dropDestChat(fresh);
        return;
      }
      const nextPollAt = now + DEST_CHAT_BACKOFF_MS;
      fresh.destChat = {
        ...fresh.destChat,
        youtube: { liveChatId: cursor?.liveChatId, pageToken: cursor?.pageToken, nextPollAt },
      };
      await this.putState(fresh);
      await this.scheduleWatch(nextPollAt);
    }
  }

  private async watch(state: StudioState): Promise<void> {
    if (!state.wantLive && !state.live && !state.egressId) {
      await this.clearWatch();
      return;
    }
    if (!state.wantLive) {
      await this.stopLive(state, "stopped");
      return;
    }
    if (state.liveFailed) {
      await this.clearWatch();
      return;
    }
    const identities = await this.watchPresence(state, false);
    const latest = await this.getState();
    if (!latest?.wantLive || latest.liveFailed) return;
    // Waiting out the empty-room grace: don't treat a missing compositor as a crash.
    if (latest.emptySince) {
      await this.scheduleWatch(latest.emptySince + emptyGraceMs(this.env.CASTHOP_EMPTY_GRACE_MS));
      return;
    }
    const now = Date.now();
    const budget = recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS);
    if (!latest.live && recoveryTimedOut(latest, now, budget)) {
      await this.markFailed(latest, latest.liveError ?? "Could not go live");
      return;
    }
    const stale = heartbeatStaleMs(this.env.CASTHOP_HEARTBEAT_MS);
    if (heartbeatLost(latest, now, stale)) {
      await this.restartDeadEgress(latest, latest.egressId, "Egress heartbeat lost");
      return;
    }
    if (this.portraitBeatLost(latest, now, stale)) {
      await this.restartPortraitEgress(latest, "Egress heartbeat lost");
      return;
    }
    if (this.compositorGone(latest, identities)) {
      await this.restartDeadEgress(latest, latest.egressId, "Compositor left");
      return;
    }

    try {
      const listed = parseEgressList(await listEgressRaw(this.env, latest.id));
      // A stage, destinations or stop write may have landed during ListEgress.
      // Writing `latest` back here would undo it.
      const current = await this.getState();
      if (!current?.wantLive || current.liveFailed) return;
      const landSkip = skipIds(current.abandonedEgressIds, current.portraitEgressId);
      const portSkip = skipIds(current.abandonedEgressIds, current.egressId);
      const active = pickActiveEgress(listed, current.egressId, landSkip);
      const portrait = pickActiveEgress(listed, current.portraitEgressId ?? null, portSkip);
      if (active) await this.applyEgress(current, active, "poll", identities);
      if (portrait) {
        const fresh = (await this.getState()) ?? current;
        await this.applyEgress(fresh, portrait, "poll", identities);
      }
      const after = (await this.getState()) ?? current;
      if (!after.wantLive) return;
      const wantPort = enabledUrls(after.destinations, "portrait").length > 0;
      if (wantPort && !after.portraitEgressId) {
        await this.ensurePortraitEgress(after);
      } else if (wantPort && !portrait) {
        const knownPort = listed.find((e) => e.egressId === after.portraitEgressId);
        if (knownPort && isTerminalHealth(knownPort.status)) {
          await this.restartPortraitEgress(after, publicError(knownPort.error) ?? "Egress ended");
        }
      }
      // Portrait-only in ListEgress must not skip a missing 16:9 compositor.
      if (active) return;
      const known = listed.find((e) => e.egressId === after.egressId);
      if (known && isTerminalHealth(known.status)) {
        await this.applyEgress(after, known, "poll", identities);
        return;
      }
      if (after.live || after.egressId) {
        if (!after.live) {
          const started = after.liveStartingAt ?? after.liveStartedAt ?? 0;
          const grace = compositorGraceMs(this.env.CASTHOP_COMPOSITOR_GRACE_MS);
          const remaining = remainingRecoveryMs(after, Date.now(), recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS));
          const wait = remaining == null ? grace : Math.min(grace, remaining);
          if (started && Date.now() - started < wait) {
            await this.scheduleWatch(Date.now() + WATCH_MS);
            return;
          }
        }
        await this.restartDeadEgress(after, after.egressId, after.liveError ?? "Egress disappeared");
        return;
      }
      if (after.egressRetryAt && Date.now() < after.egressRetryAt) {
        await this.scheduleWatch(after.egressRetryAt);
        return;
      }
      await this.startLive(after, true);
    } catch (err) {
      console.warn("egress watch", err);
      await this.scheduleWatch(Date.now() + WATCH_MS);
    }
  }

  private async applyEgress(
    state: StudioState,
    info: ReturnType<typeof parseEgressInfo>,
    event: string,
    identities: string[] | null = null,
  ): Promise<void> {
    if (!info) return;
    const portrait = Boolean(state.portraitEgressId) && info.egressId === state.portraitEgressId;
    if (
      isForeignEgress(
        state.egressId,
        info.egressId,
        info.status,
        state.wantLive,
        state.abandonedEgressIds,
        [state.portraitEgressId],
      )
    ) {
      return;
    }
    const dests = destsForAspect(state.destinations, portrait ? "portrait" : "landscape");
    const producing = egressIsProducing(info, { alreadyLive: !portrait && state.live });
    const dropped = applyStreamResults(
      dests,
      info.streams,
      isActiveHealth(info.status),
      Date.now(),
      producing && isActiveHealth(info.status),
    );
    if (isActiveHealth(info.status)) {
      const stale = heartbeatStaleMs(this.env.CASTHOP_HEARTBEAT_MS);
      const beatLost = portrait
        ? this.portraitBeatLost(state, Date.now(), stale)
        : heartbeatLost(state, Date.now(), stale);
      if (beatLost || this.compositorGone(state, identities, info.egressId)) {
        if (portrait) {
          await this.restartPortraitEgress(state, "Compositor left");
          return;
        }
        await this.restartDeadEgress(state, info.egressId, "Compositor left");
        return;
      }
      if (!producing) {
        if (!portrait && state.live) {
          await this.restartDeadEgress(state, info.egressId, "Egress output stopped");
          return;
        }
        if (portrait && state.portraitEgressId === info.egressId) {
          await this.putState(state);
          await this.scheduleWatch(Date.now() + nextWatchMs(false));
          return;
        }
        state.egressId = info.egressId;
        await this.putState(state);
        if (dropped) await this.retryFailedStreams(state, info, "landscape");
        // Retries run first; fail the studio only once they are used up.
        const latest = (await this.getState()) ?? state;
        if (!latest.wantLive || latest.liveFailed) return;
        if (everyOutputFailed(latest.destinations, "landscape")) {
          await this.markFailed(latest, "Every destination failed");
          return;
        }
        await this.scheduleWatch(Date.now() + nextWatchMs(false));
        return;
      }
      if (portrait) {
        state.portraitEgressId = info.egressId;
        this.clearPortraitRecovery(state);
        if (!state.live) {
          state.live = true;
          state.liveFailed = false;
          state.liveStartedAt = state.liveStartedAt ?? Date.now();
          state.liveStartingAt = undefined;
          state.liveError = null;
        }
        await this.putState(state);
        if (dropped) await this.retryFailedStreams(state, info, "portrait");
        await this.scheduleWatch(Date.now() + WATCH_MS);
        return;
      }
      state.live = true;
      state.liveFailed = false;
      state.liveStartedAt = state.liveStartedAt ?? Date.now();
      state.liveStartingAt = undefined;
      state.egressId = info.egressId;
      state.liveError = null;
      state.egressRetryCount = 0;
      state.egressRetryAt = null;
      state.egressRecoveringSince = null;
      await this.putState(state);
      if (dropped) await this.retryFailedStreams(state, info, "landscape");
      await this.scheduleWatch(Date.now() + WATCH_MS);
      return;
    }
    if (!state.wantLive) {
      state.live = false;
      if (portrait) state.portraitEgressId = null;
      else state.egressId = null;
      await this.putState(state);
      return;
    }
    const detail = publicError(info.error) ?? (event === "egress_ended" ? "Egress ended" : "Egress failed");
    if (portrait) {
      await this.restartPortraitEgress(state, detail);
      return;
    }
    await this.markRetry(state, detail);
  }

  private async retryFailedStreams(
    state: StudioState,
    info: NonNullable<ReturnType<typeof parseEgressInfo>>,
    aspect: "landscape" | "portrait" = "landscape",
  ): Promise<void> {
    const egressId = aspect === "portrait" ? state.portraitEgressId : state.egressId;
    if (!egressId) return;
    const now = Date.now();
    const urls = failedStreamUrls(destsForAspect(state.destinations, aspect), info.streams, now);
    if (!urls.length) return;
    try {
      await updateStream(this.env, egressId, urls, urls);
      const fresh = (await this.getState()) ?? state;
      if (!fresh.wantLive) return;
      for (const d of fresh.destinations) {
        if (!urls.includes(d.url)) continue;
        const attempt = d.retryCount ?? 0;
        d.retryCount = attempt + 1;
        d.retryAt = now + nextBackoffMs(attempt, this.env.CASTHOP_BACKOFF_MS);
        d.status = d.retryCount >= MAX_STREAM_RETRIES ? "failed" : "retrying";
      }
      await this.putState(fresh);
    } catch (err) {
      console.warn("reattach stream", err);
      const fresh = (await this.getState()) ?? state;
      if (!fresh.wantLive) return;
      await this.markRetry(fresh, "RTMP dropped");
    }
  }

  private async abandonEgress(state: StudioState, egressId: string | null): Promise<void> {
    if (egressId) {
      state.abandonedEgressIds = rememberAbandoned(state.abandonedEgressIds, egressId);
      if (state.egressId === egressId) {
        state.egressId = null;
        state.live = false;
        state.egressHeartbeatAt = null;
      }
      if (state.portraitEgressId === egressId) {
        state.portraitEgressId = null;
        state.portraitHeartbeatAt = null;
        state.portraitStartedAt = null;
      }
      await this.putState(state);
      try {
        await stopEgress(this.env, egressId, STOP_ABANDON_MS);
      } catch (err) {
        console.warn("abandon egress", err);
      }
      return;
    }
    if (state.egressId) {
      state.egressId = null;
      state.live = false;
      await this.putState(state);
    }
  }

  private async restartDeadEgress(state: StudioState, egressId: string | null, error: string): Promise<Response> {
    beginRecovery(state);
    state.live = false;
    setDestStatuses(state.destinations, "retrying", error, "landscape");
    await this.abandonEgress(state, egressId);
    const latest = (await this.getState()) ?? state;
    if (!latest.wantLive || latest.liveFailed) return json(publicState(latest, { includeUrls: true }));
    latest.egressRecoveringSince = state.egressRecoveringSince ?? latest.egressRecoveringSince;
    latest.live = false;
    if (egressId && latest.egressId === egressId) latest.egressId = null;
    if (recoveryTimedOut(latest, Date.now(), recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS))) {
      return this.markFailed(latest, error);
    }
    latest.liveError = error;
    setDestStatuses(latest.destinations, "retrying", error, "landscape");
    await this.putState(latest);
    return this.startLive(latest, true);
  }

  private async markFailed(state: StudioState, error: string): Promise<Response> {
    if (state.portraitEgressId) await this.abandonEgress(state, state.portraitEgressId);
    state.wantLive = true;
    state.live = false;
    state.liveFailed = true;
    state.liveStartingAt = undefined;
    state.egressId = null;
    state.portraitEgressId = null;
    state.liveError = error;
    state.egressRetryAt = null;
    state.egressHeartbeatAt = null;
    state.portraitHeartbeatAt = null;
    this.clearPortraitRecovery(state);
    setDestStatuses(state.destinations, "failed", error);
    await this.putState(state);
    await this.clearWatch();
    return json(publicState(state, { includeUrls: true }));
  }

  private async markRetry(state: StudioState, error: string): Promise<Response> {
    beginRecovery(state);
    if (recoveryTimedOut(state, Date.now(), recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS))) {
      return this.markFailed(state, error);
    }
    const delay = nextBackoffMs(state.egressRetryCount, this.env.CASTHOP_BACKOFF_MS);
    if (state.portraitEgressId) await this.abandonEgress(state, state.portraitEgressId);
    state.wantLive = true;
    state.live = false;
    state.liveFailed = false;
    state.liveStartingAt = undefined;
    state.egressId = null;
    state.portraitEgressId = null;
    state.liveError = error;
    state.egressRetryCount += 1;
    state.egressRetryAt = Date.now() + delay;
    state.egressHeartbeatAt = null;
    state.portraitHeartbeatAt = null;
    this.clearPortraitRecovery(state);
    setDestStatuses(state.destinations, "retrying", error);
    await this.putState(state);
    await this.scheduleWatch(state.egressRetryAt);
    return json(publicState(state, { includeUrls: true }), 200);
  }

  private compositorGone(state: StudioState, identities: string[] | null, egressId = state.egressId): boolean {
    if (!identities || studioHasCompositor(identities)) return false;
    if (!state.live && !egressId) return false;
    const portrait = Boolean(egressId) && egressId === state.portraitEgressId;
    const ours = Boolean(egressId) && (egressId === state.egressId || portrait);
    const started = (portrait ? state.portraitStartedAt : undefined) ?? state.liveStartingAt ?? state.liveStartedAt ?? 0;
    const grace = compositorGraceMs(this.env.CASTHOP_COMPOSITOR_GRACE_MS);
    const remaining = remainingRecoveryMs(state, Date.now(), recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS));
    const wait = remaining == null ? grace : Math.min(grace, remaining);
    // After 16:9 is live, start grace still applies to a 9:16 egress that has not beaten yet.
    if (state.live && !portrait) return true;
    if (ours && started && Date.now() - started < wait) return false;
    return true;
  }

  private async watchPresence(state: StudioState, roomFinished: boolean): Promise<string[] | null> {
    if (!state.wantLive && !state.live) return [];
    let identities: string[] | null = roomFinished ? [] : null;
    let occupied = !roomFinished;
    if (!roomFinished) {
      try {
        identities = parseParticipantIdentities(await listRoomParticipantsRaw(this.env, state.id));
        occupied = studioHasPeople(identities);
      } catch {
        occupied = true;
        identities = null;
      }
    }
    // Re-read after ListParticipants so these writes do not undo a concurrent one.
    const fresh = roomFinished ? state : await this.getState();
    if (!fresh || (!fresh.wantLive && !fresh.live)) return identities;
    if (occupied) {
      if (fresh.emptySince) {
        fresh.emptySince = null;
        await this.putState(fresh);
      }
      return identities;
    }
    const now = Date.now();
    const grace = emptyGraceMs(this.env.CASTHOP_EMPTY_GRACE_MS);
    if (!fresh.emptySince) {
      fresh.emptySince = now;
      await this.putState(fresh);
      await this.scheduleWatch(now + grace);
      return identities;
    }
    if (now - fresh.emptySince < grace) {
      await this.scheduleWatch(fresh.emptySince + grace);
      return identities;
    }
    await this.stopLive(fresh, "Studio empty");
    return identities;
  }

  private async syncLiveDestinations(state: StudioState, prevLand: string[], prevPort: string[]): Promise<void> {
    const nextLand = enabledUrls(state.destinations, "landscape");
    const nextPort = enabledUrls(state.destinations, "portrait");
    const addLand = nextLand.filter((u) => !prevLand.includes(u));
    const removeLand = prevLand.filter((u) => !nextLand.includes(u));
    const addPort = nextPort.filter((u) => !prevPort.includes(u));
    const removePort = prevPort.filter((u) => !nextPort.includes(u));
    if (state.egressId && (addLand.length || removeLand.length)) {
      await updateStream(this.env, state.egressId, addLand, removeLand);
    }
    const fresh = (await this.getState()) ?? state;
    if (!fresh.wantLive) return;
    if (addLand.length) {
      setDestStatuses(
        fresh.destinations.filter((d) => destAspectOf(d) === "landscape" && addLand.includes(d.url)),
        "connecting",
      );
    }
    if (!nextPort.length) {
      if (fresh.portraitEgressId) {
        const id = fresh.portraitEgressId;
        fresh.portraitEgressId = null;
        fresh.portraitHeartbeatAt = null;
        this.clearPortraitRecovery(fresh);
        setDestStatuses(fresh.destinations, "idle", null, "portrait");
        await this.putState(fresh);
        try {
          await stopEgress(this.env, id, STOP_ABANDON_MS);
        } catch (err) {
          console.warn("stop portrait egress", err);
        }
      } else {
        await this.putState(fresh);
      }
      return;
    }
    if (!fresh.portraitEgressId) {
      this.clearPortraitRecovery(fresh);
      await this.putState(fresh);
      await this.ensurePortraitEgress(fresh);
      return;
    }
    if (addPort.length || removePort.length) {
      await updateStream(this.env, fresh.portraitEgressId, addPort, removePort);
      const after = (await this.getState()) ?? fresh;
      if (!after.wantLive) return;
      if (addPort.length) {
        setDestStatuses(
          after.destinations.filter((d) => destAspectOf(d) === "portrait" && addPort.includes(d.url)),
          "connecting",
        );
      }
      await this.putState(after);
      return;
    }
    await this.putState(fresh);
  }

  private async ensurePortraitEgress(state: StudioState, fromRestart = false): Promise<void> {
    const urls = enabledUrls(state.destinations, "portrait");
    if (!urls.length || !state.wantLive) return;
    if (state.portraitEgressId || this.portraitLaunching) return;
    if (this.portraitRestarting && !fromRestart) return;
    if (state.portraitRetryAt && Date.now() < state.portraitRetryAt) return;
    const budget = recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS);
    const portDests = destsForAspect(state.destinations, "portrait").filter((d) => d.enabled && d.url);
    if (portDests.length && portDests.every((d) => d.status === "failed")) {
      if (portraitRecoveryTimedOut(state, Date.now(), budget)) return;
    } else if (portraitRecoveryTimedOut(state, Date.now(), budget)) {
      await this.markPortraitFailed(state, "Could not start 9:16");
      return;
    }
    if (!this.env.EGRESS_TEMPLATE_URL) {
      setDestStatuses(state.destinations, "failed", "9:16 needs a custom Egress template", "portrait");
      await this.putState(state);
      return;
    }
    this.portraitLaunching = true;
    setDestStatuses(state.destinations, "connecting", null, "portrait");
    await this.putState(state);
    try {
      const { egressId } = await startRoomComposite({
        env: this.env,
        room: state.id,
        layout: PORTRAIT_LAYOUT,
        urls,
        timeoutMs: startEgressTimeoutMs(remainingPortraitRecoveryMs(state, Date.now(), budget)),
      });
      const latest = (await this.getState()) ?? state;
      if (!latest.wantLive || latest.portraitEgressId) {
        try {
          await stopEgress(this.env, egressId);
        } catch {
          /* host already ended or another compositor owns 9:16 */
        }
        return;
      }
      latest.portraitEgressId = egressId;
      // Only a real egress-beat sets the heartbeat; until then start grace applies.
      latest.portraitHeartbeatAt = null;
      latest.portraitStartedAt = Date.now();
      latest.portraitRetryAt = null;
      setDestStatuses(latest.destinations, "connecting", null, "portrait");
      await this.putState(latest);
    } catch (err) {
      console.warn("portrait egress start failed", err);
      const latest = (await this.getState()) ?? state;
      if (!latest.wantLive) return;
      await this.markPortraitRetry(
        latest,
        publicError(err instanceof Error ? err.message : "Could not start 9:16") ?? "Could not start 9:16",
      );
    } finally {
      this.portraitLaunching = false;
    }
  }

  private async restartPortraitEgress(state: StudioState, error: string): Promise<void> {
    // A watch pass and a webhook must not each restart 9:16.
    if (this.portraitRestarting || this.portraitLaunching) return;
    this.portraitRestarting = true;
    try {
      await this.restartPortraitLocked(state, error);
    } finally {
      this.portraitRestarting = false;
    }
  }

  /** Stops active portrait compositors other than the one we track, so two never share an RTMP URL. */
  private async stopStrayPortraitEgress(state: StudioState): Promise<void> {
    // Without the main egress id we cannot tell the 16:9 compositor from a stray, so stop nothing.
    if (!state.egressId) return;
    try {
      for (const item of parseEgressList(await listEgressRaw(this.env, state.id))) {
        if (!isActiveHealth(item.status)) continue;
        // A 16:9 restart can change egressId while we loop, so decide from fresh state.
        const latest = (await this.getState()) ?? state;
        if (!latest.egressId) return;
        if (item.egressId === latest.egressId || item.egressId === latest.portraitEgressId) continue;
        if (skipIds(latest.abandonedEgressIds, latest.egressId).includes(item.egressId)) continue;
        await this.abandonEgress(latest, item.egressId);
      }
    } catch (err) {
      console.warn("stop stray portrait egress", err);
    }
  }

  private async restartPortraitLocked(state: StudioState, error: string): Promise<void> {
    beginPortraitRecovery(state);
    const budget = recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS);
    if (portraitRecoveryTimedOut(state, Date.now(), budget)) {
      await this.markPortraitFailed(state, error);
      return;
    }
    const id = state.portraitEgressId;
    setDestStatuses(state.destinations, "retrying", error, "portrait");
    if (id) await this.abandonEgress(state, id);
    await this.stopStrayPortraitEgress((await this.getState()) ?? state);
    const latest = (await this.getState()) ?? state;
    if (!latest.wantLive || latest.liveFailed) return;
    latest.portraitEgressId = null;
    latest.portraitHeartbeatAt = null;
    latest.portraitStartedAt = null;
    latest.portraitRecoveringSince = state.portraitRecoveringSince ?? latest.portraitRecoveringSince;
    await this.putState(latest);
    if (enabledUrls(latest.destinations, "portrait").length) await this.ensurePortraitEgress(latest, true);
  }

  private async markPortraitFailed(state: StudioState, error: string): Promise<void> {
    if (state.portraitEgressId) await this.abandonEgress(state, state.portraitEgressId);
    const latest = (await this.getState()) ?? state;
    latest.portraitEgressId = null;
    latest.portraitHeartbeatAt = null;
    latest.portraitRetryAt = null;
    setDestStatuses(latest.destinations, "failed", error, "portrait");
    await this.putState(latest);
  }

  private async markPortraitRetry(state: StudioState, error: string): Promise<void> {
    beginPortraitRecovery(state);
    const budget = recoveryBudgetMs(this.env.CASTHOP_RECOVERY_MS);
    if (portraitRecoveryTimedOut(state, Date.now(), budget)) {
      await this.markPortraitFailed(state, error);
      return;
    }
    const delay = nextBackoffMs(state.portraitRetryCount ?? 0, this.env.CASTHOP_BACKOFF_MS);
    state.portraitRetryCount = (state.portraitRetryCount ?? 0) + 1;
    state.portraitRetryAt = Date.now() + delay;
    setDestStatuses(state.destinations, "retrying", error, "portrait");
    await this.putState(state);
    await this.scheduleWatch(Date.now() + WATCH_MS);
  }

  private clearPortraitRecovery(state: StudioState): void {
    state.portraitRetryCount = 0;
    state.portraitRetryAt = null;
    state.portraitRecoveringSince = null;
  }

  private portraitBeatLost(state: StudioState, now: number, staleMs: number): boolean {
    if (!state.portraitEgressId) return false;
    const at = state.portraitHeartbeatAt;
    if (!at) {
      const started = state.portraitStartedAt ?? state.liveStartingAt ?? state.liveStartedAt ?? 0;
      const grace = compositorGraceMs(this.env.CASTHOP_COMPOSITOR_GRACE_MS);
      return started > 0 && now - started >= grace;
    }
    if (now - at < staleMs) return false;
    const starting = destsForAspect(state.destinations, "portrait").some(
      (d) => d.enabled && Boolean(d.url) && (d.status === "connecting" || d.status === "retrying"),
    );
    if (starting) return now - at >= compositorGraceMs(this.env.CASTHOP_COMPOSITOR_GRACE_MS);
    return true;
  }

  /** Stops every compositor in the room it can find and returns the ids it stopped. */
  private async stopRoomEgress(state: StudioState): Promise<Set<string>> {
    const ids = new Set<string>();
    if (state.egressId) ids.add(state.egressId);
    if (state.portraitEgressId) ids.add(state.portraitEgressId);
    try {
      for (const item of parseEgressList(await listEgressRaw(this.env, state.id))) {
        if (isActiveHealth(item.status) || item.egressId === state.egressId || item.egressId === state.portraitEgressId) {
          ids.add(item.egressId);
        }
      }
    } catch (err) {
      console.warn("list egress on stop", err);
    }
    for (const id of ids) await this.stopOneEgress(id);
    return ids;
  }

  private async stopOneEgress(id: string): Promise<void> {
    try {
      await stopEgress(this.env, id);
    } catch (err) {
      console.warn("stop egress", err);
    }
  }

  private async scheduleWatch(when: number): Promise<void> {
    try {
      const existing = await this.ctx.storage.getAlarm();
      if (typeof existing === "number" && existing <= when && existing > Date.now()) return;
      await this.ctx.storage.setAlarm(when);
    } catch {
      /* tests stub storage without alarms */
    }
  }

  private async clearWatch(): Promise<void> {
    try {
      await this.ctx.storage.deleteAlarm();
    } catch {
      /* tests stub storage without alarms */
    }
  }

  private async isoAuthor(
    state: StudioState,
    body: Record<string, unknown>,
    isHost: boolean,
  ): Promise<{ identity: string; name: string } | null> {
    return this.chatAuthor(state, body, isHost);
  }

  private async chatAuthor(
    state: StudioState,
    body: Record<string, unknown>,
    isHost: boolean,
  ): Promise<{ identity: string; name: string } | null> {
    if (isHost) {
      const claimed = asIdentity(body.identity);
      const identity = claimed && isHostIdentity(claimed) ? claimed : HOST_IDENTITY;
      const person = state.participants.find((p) => p.identity === identity) ?? state.participants.find((p) => p.role === "host");
      return { identity, name: person?.name || "Host" };
    }
    const identity = asIdentity(body.identity);
    const secret = typeof body.guestSecret === "string" ? body.guestSecret : "";
    if (!identity || !secret) return null;
    if (!(await guestSecretOk(this.env, state.id, identity, secret))) return null;
    const person = state.participants.find((p) => p.identity === identity);
    if (!person) return null;
    return { identity: person.identity, name: person.name };
  }

  private async join(current: StudioState, body: Record<string, unknown>, isHost: boolean): Promise<Response> {
    let state = current;
    const identity = asIdentity(body.identity);
    const name = asName(body.name, "Guest");
    const role = body.role === "host" && isHost ? "host" : "guest";
    const source = typeof body.source === "string" ? body.source.slice(0, 64) : "";
    if (!identity) return json({ error: "identity required" }, 400);
    if ((state.kickedIdentities ?? []).includes(identity)) {
      if (role !== "host") return json({ error: "removed from studio" }, 403);
      state.kickedIdentities = (state.kickedIdentities ?? []).filter((id) => id !== identity);
    }
    if (isHostIdentity(identity) && !isHost) return json({ error: "host identity reserved" }, 403);
    this.pruneGuests(state);
    const existing = state.participants.find((p) => p.identity === identity);
    const inviteHash = typeof body.inviteHash === "string" ? body.inviteHash : "";
    let store: GuestInviteStore | null = null;
    let invite: GuestInvite | null = null;
    if (role === "guest") {
      store = await this.guestInviteStore();
      if (inviteHash) {
        if (!isInviteTokenHash(inviteHash)) return json({ error: "bad invite" }, 403);
        invite = findInviteByHash(store.invites, inviteHash);
        if (invite) {
          if (invite.revokedAt) return json({ error: "invite revoked" }, 403);
          if (invite.usedBy) {
            if (invite.usedBy !== identity) return json({ error: "invite used" }, 403);
          } else if (Date.now() >= invite.expiresAt) {
            return json({ error: "invite expired" }, 403);
          }
        } else if (!existing) {
          // Used, expired, and revoked rows are dropped on save. A guest who already
          // joined can reconnect with their secret even if this link is gone.
          return json({ error: "bad invite" }, 403);
        }
      } else if (!existing && store.openLink === false) {
        return json({ error: "invite required" }, 403);
      }
    }
    if (!existing) {
      if (role !== "host") {
        const admitted = await this.admitGuest(state, source);
        if (admitted instanceof Response) return admitted;
        state = admitted;
      }
      state.participants.push({
        identity,
        name,
        role,
        onStage: role === "host",
        joinedAt: Date.now(),
      });
      if (role !== "host" && source) await this.rememberGuestSource(state, identity, source);
    } else {
      if (existing.role === "host" && role !== "host") {
        return json({ error: "cannot impersonate host" }, 403);
      }
      existing.name = name;
      existing.joinedAt = Date.now();
    }
    state.emptySince = null;
    await this.putState(state);
    // Claim after admit so a full studio or a kicked guest does not burn a one-time link.
    if (invite && store && !invite.usedBy && !existing) {
      invite.usedBy = identity;
      await this.putGuestInviteStore(store);
    }
    const person = state.participants.find((p) => p.identity === identity)!;
    return json({ ...publicState(state, { includeUrls: isHost }), onStage: person.onStage, role: person.role });
  }

  private async guestInviteStore(): Promise<GuestInviteStore> {
    const raw = await this.ctx.storage.get<GuestInviteStore>(GUEST_INVITE_STORE_KEY);
    if (!raw || typeof raw !== "object") return emptyGuestInviteStore();
    return {
      openLink: raw.openLink !== false,
      invites: Array.isArray(raw.invites) ? raw.invites : [],
    };
  }

  private async putGuestInviteStore(store: GuestInviteStore): Promise<void> {
    store.invites = liveGuestInvites(store.invites);
    await this.ctx.storage.put(GUEST_INVITE_STORE_KEY, store);
  }

  // Guest slots serve everyone with the invite link. One network gets a share of the join
  // budget and slots, and a full studio frees guests who never showed up in the room.
  private async admitGuest(state: StudioState, source: string): Promise<StudioState | Response> {
    if (source && !this.allowSourceMint(source)) return json({ error: "too many joins" }, 429);
    if (!this.allowMint()) return json({ error: "too many joins" }, 429);
    if (source) {
      const sources = await this.guestSources();
      const mine = state.participants.filter((p) => p.role === "guest" && sources[p.identity] === source).length;
      if (mine >= GUESTS_PER_SOURCE) return json({ error: "too many guests from this network" }, 429);
    }
    if (guestCount(state) < MAX_PARTICIPANTS) return state;
    let present: string[];
    try {
      present = parseParticipantIdentities(await listRoomParticipantsRaw(this.env, state.id));
    } catch {
      return json({ error: "studio is full" }, 409);
    }
    // ListParticipants is a network await: continue from a fresh copy.
    const fresh = (await this.getState()) ?? state;
    this.pruneGuests(fresh);
    const now = Date.now();
    fresh.participants = fresh.participants.filter(
      (p) => p.role === "host" || p.onStage || present.includes(p.identity) || now - p.joinedAt < ABSENT_GUEST_GRACE_MS,
    );
    if (guestCount(fresh) >= MAX_PARTICIPANTS) return json({ error: "studio is full" }, 409);
    return fresh;
  }

  // Kept apart from StudioState: participants are broadcast to everyone, addresses are not.
  private async guestSources(): Promise<Record<string, string>> {
    return (await this.ctx.storage.get<Record<string, string>>("guest-sources")) ?? {};
  }

  private async rememberGuestSource(state: StudioState, identity: string, source: string): Promise<void> {
    const known = new Set(state.participants.map((p) => p.identity));
    const kept = Object.entries(await this.guestSources()).filter(([id]) => known.has(id));
    await this.ctx.storage.put("guest-sources", { ...Object.fromEntries(kept), [identity]: source });
  }

  private allowSourceMint(source: string): boolean {
    const now = Date.now();
    if (this.sourceMints.size > 1024) {
      for (const [key, hit] of this.sourceMints) if (now - hit.t > TOKEN_MINT_WINDOW_MS) this.sourceMints.delete(key);
    }
    const row = this.sourceMints.get(source) ?? { n: 0, t: now };
    if (now - row.t > TOKEN_MINT_WINDOW_MS) {
      row.n = 0;
      row.t = now;
    }
    row.n += 1;
    this.sourceMints.set(source, row);
    return row.n <= GUEST_MINT_PER_SOURCE;
  }

  private pruneGuests(state: StudioState): void {
    const now = Date.now();
    state.participants = state.participants.filter(
      (p) => p.role === "host" || p.onStage || now - p.joinedAt < GUEST_STALE_MS,
    );
    dropTalkbackIfGone(state);
    dropMicChangeIfGone(state);
  }

  private async endTalkbackIfIdentity(identity: string): Promise<void> {
    if (!identity) return;
    const state = await this.getState();
    if (!state?.talkback) return;
    if (state.talkback.from !== identity && state.talkback.to !== identity) return;
    state.talkback = null;
    await this.putState(state);
    await this.enforceTalkbackLivekit(state);
  }

  private async endMicChangeIfIdentity(identity: string): Promise<void> {
    if (!identity) return;
    const state = await this.getState();
    if (!state) return;
    const list = state.micChangeRequests ?? [];
    const next = list.filter((row) => row.from !== identity && row.to !== identity);
    if (next.length === list.length) return;
    state.micChangeRequests = next;
    await this.putState(state);
  }

  private async takeMicChange(state: StudioState, body: Record<string, unknown>, isHost: boolean): Promise<Response> {
    const on = Boolean(body.on);
    if (isHost) {
      const from = asIdentity(body.from);
      if (!from || !isHostIdentity(from)) return json({ error: "host identity required" }, 403);
      const to = asIdentity(body.identity);
      if (on) {
        if (!to || to === from) return json({ error: "identity required" }, 400);
        if (isComposerIdentity(to)) return json({ error: "identity required" }, 400);
        const person = state.participants.find((p) => p.identity === to);
        if (!person) return json({ error: "participant not found" }, 404);
        const rest = (state.micChangeRequests ?? []).filter((row) => row.to !== to);
        state.micChangeRequests = [...rest, { from, to }];
      } else if (to) {
        state.micChangeRequests = (state.micChangeRequests ?? []).filter((row) => row.to !== to);
      } else {
        state.micChangeRequests = [];
      }
      await this.putState(state);
      return json(publicState(state, { includeUrls: true }));
    }
    const person = await this.chatAuthor(state, body, false);
    if (!person) return json({ error: "host key required" }, 403);
    if (on) return json({ error: "host key required" }, 403);
    state.micChangeRequests = (state.micChangeRequests ?? []).filter((row) => row.to !== person.identity);
    await this.putState(state);
    return json(publicState(state, { includeUrls: false }));
  }

  private async enforceTalkbackLivekit(state: StudioState, extra?: ReturnType<typeof webhookPublishedTrack>): Promise<void> {
    const latest = (await this.getState()) ?? state;
    try {
      await enforceTalkbackTracks(this.env, latest.id, latest.talkback ?? null, extra);
    } catch (err) {
      console.warn("talkback livekit", err);
    }
  }

  private allowChat(key: string): boolean {
    const now = Date.now();
    const row = this.chatHits.get(key) ?? { n: 0, t: now };
    if (now - row.t > CHAT_WINDOW_MS) {
      row.n = 0;
      row.t = now;
    }
    row.n += 1;
    this.chatHits.set(key, row);
    return row.n <= CHAT_MAX;
  }

  private allowMint(): boolean {
    const now = Date.now();
    if (now - this.mintHits.t > TOKEN_MINT_WINDOW_MS) {
      this.mintHits = { n: 0, t: now };
    }
    this.mintHits.n += 1;
    return this.mintHits.n <= TOKEN_MINT_MAX;
  }

  private isoNonceKey(trackId: string, shard: number): string {
    return `iso-nonce:${trackId}:${shard}`;
  }

  /** Packed separately from studio state so a long recording cannot blow the 128 KiB state cap. */
  private static readonly ISO_NONCE_SHARD = 2000;

  private async appendIsoNonce(trackId: string, index: number, nonce: string): Promise<void> {
    const shard = Math.floor(index / StudioDurableObject.ISO_NONCE_SHARD);
    const slot = index % StudioDurableObject.ISO_NONCE_SHARD;
    const key = this.isoNonceKey(trackId, shard);
    const list = ((await this.ctx.storage.get<string[]>(key)) ?? []).slice();
    list[slot] = nonce;
    await this.ctx.storage.put(key, list);
  }

  private async isoNoncesFor(trackId: string, chunks: number): Promise<string[]> {
    const out: string[] = [];
    if (chunks <= 0) return out;
    const shards = Math.ceil(chunks / StudioDurableObject.ISO_NONCE_SHARD);
    for (let s = 0; s < shards; s++) {
      const list = (await this.ctx.storage.get<string[]>(this.isoNonceKey(trackId, s))) ?? [];
      const start = s * StudioDurableObject.ISO_NONCE_SHARD;
      for (let i = 0; i < StudioDurableObject.ISO_NONCE_SHARD && start + i < chunks; i++) {
        out[start + i] = list[i] ?? "";
      }
    }
    return out;
  }

  private async deleteIsoNonces(trackId: string): Promise<void> {
    for (let s = 0; s < 32; s++) {
      const key = this.isoNonceKey(trackId, s);
      const row = await this.ctx.storage.get(key);
      if (row == null) break;
      await this.ctx.storage.delete(key);
    }
  }

  private async getState(): Promise<StudioState | null> {
    const raw = (await this.ctx.storage.get<StudioState>("state")) ?? null;
    return raw ? normalizeStudio(raw) : null;
  }

  private async putState(state: StudioState): Promise<void> {
    await this.ctx.storage.put("state", state);
    const payload = JSON.stringify({ type: "state", state: publicState(state, { includeUrls: false }) });
    for (const sock of this.ctx.getWebSockets()) {
      try {
        sock.send(payload);
      } catch {
        /* drop */
      }
    }
  }
}

function clampMs(raw: unknown, min: number, max: number): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function allowHit(hits: Map<string, { n: number; t: number }>, key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const row = hits.get(key) ?? { n: 0, t: now };
  if (now - row.t > windowMs) {
    row.n = 0;
    row.t = now;
  }
  row.n += 1;
  hits.set(key, row);
  return row.n <= max;
}

function dropTalkbackIfGone(state: StudioState): void {
  const tb = state.talkback;
  if (!tb) return;
  const ids = new Set(state.participants.map((p) => p.identity));
  if (!ids.has(tb.from) || !ids.has(tb.to)) state.talkback = null;
}

function dropMicChangeIfGone(state: StudioState): void {
  const list = state.micChangeRequests;
  if (!list?.length) return;
  const ids = new Set(state.participants.map((p) => p.identity));
  state.micChangeRequests = list.filter((row) => ids.has(row.from) && ids.has(row.to));
}

/** Platform chat runs only while live. A failed studio stays quiet until a host retries or ends it. */
function chatActive(state: StudioState): boolean {
  return state.wantLive && !state.liveFailed;
}

function guestCount(state: StudioState): number {
  return state.participants.filter((p) => p.role === "guest").length;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
