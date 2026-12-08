export type LayoutId = "solo" | "side" | "screen";

export type DestinationKind = "youtube" | "linkedin" | "x" | "custom";

/** Which composite this destination receives. Landscape is the 16:9 program. */
export type DestAspect = "landscape" | "portrait";

/** Host intent vs compositor health, shown in the studio pill. */
export type LivePhase = "idle" | "starting" | "live" | "retrying" | "stopping" | "failed";

/** Per-RTMP URL. Guests see this; they never see the URL itself. */
export type DestStatus = "idle" | "connecting" | "live" | "retrying" | "failed" | "stopped";

export type Destination = {
  id: string;
  kind: DestinationKind;
  label: string;
  detail: string;
  url: string;
  enabled: boolean;
  status: DestStatus;
  error: string | null;
  retryCount?: number;
  retryAt?: number | null;
  /** Omitted on older stored rows; treat as landscape. */
  aspect?: DestAspect;
  /** OAuth-managed ingest. The stream key is never sent to the browser. */
  managed?: boolean;
  /** Who can chat on X (0–6). Only on a managed X destination. */
  xChatOption?: number;
};

/** Wire format. `url` is present only for an authenticated host. */
export type PublicDestination = {
  id: string;
  kind: DestinationKind;
  label: string;
  detail: string;
  enabled: boolean;
  hasKey: boolean;
  urlMasked: string;
  url?: string;
  status: DestStatus;
  error: string | null;
  aspect: DestAspect;
  managed?: boolean;
  xChatOption?: number;
};

export type ParticipantInfo = {
  identity: string;
  name: string;
  role: "host" | "guest";
  onStage: boolean;
  joinedAt: number;
};

/** Host/co-host talking privately to one person. Not program audio. */
export type Talkback = {
  from: string;
  to: string;
};

/** Host/co-host asked this person to pick a different mic. They choose the device. */
export type MicChangeRequest = {
  from: string;
  to: string;
};

/** Paid or membership event mixed into studio chat. Absent on ordinary comments. */
export type ChatAlertKind = "superChat" | "superSticker" | "member" | "giftedMembership" | "sub" | "bits";

export type ChatAlert = {
  kind: ChatAlertKind;
  /** Display amount: "$5.00", "100", gift count, months. */
  amount?: string;
  /** Membership or sub plan name: "Gold", "Tier 2", "Prime". */
  tier?: string;
};

export type ChatMessage = {
  id: string;
  from: string;
  name: string;
  text: string;
  at: number;
  source: "studio" | "youtube" | "twitch" | "kick" | "linkedin" | "x";
  alert?: ChatAlert;
};

export type PinnedChat = {
  id: string;
  name: string;
  text: string;
  source: ChatMessage["source"];
  alert?: ChatAlert;
};

export type PollStatus = "open" | "closed";

export type PollOption = { label: string; votes: number };

/** Live poll. Vote keys stay off public state. */
export type PublicPoll = {
  id: string;
  question: string;
  options: PollOption[];
  status: PollStatus;
  showOnStream: boolean;
  startedAt: number;
  endedAt: number | null;
  total: number;
};

/** Live captions are off until the host turns them on. `burn` draws them on the program. */
export type CaptionSettings = { on: boolean; burn: boolean };

/** One transcribed segment. Times are epoch ms on the Worker clock. */
export type CaptionCue = { from: string; name: string; text: string; start: number; end: number };

/** Latest line, for the program overlay. */
export type CaptionLine = { name: string; text: string; at: number };

/** Full-frame program screens. Switching one never takes the studio off air. */
export type HoldScreenKind = "starting" | "brb" | "thanks";

export type HoldScreens = {
  active: HoldScreenKind | null;
  titles: { starting: string; brb: string; thanks: string };
  countdownTo: number | null;
  autoSwitch: boolean;
  /** True when Starting soon was armed with a future deadline; auto-switch may fire. */
  countdownArmed: boolean;
};

/** Mix level for a published ScreenShareAudio track. Not a voice. */
export type ScreenShareAudio = { volume: number; muted: boolean };

export type CaptionFile = { filename: string; cues: number };

export type DestChatState = {
  liveChatId?: string;
  pageToken?: string;
  nextPollAt: number;
};

export type IsoTrackKind = "camera" | "screen";

/** One MediaRecorder run for a person, stored as numbered R2 chunks. */
export type IsoTrack = {
  id: string;
  sessionId: string;
  identity: string;
  name: string;
  kind: IsoTrackKind;
  mimeType: string;
  startedAt: number;
  endedAt: number | null;
  bytes: number;
  chunks: number;
  complete: boolean;
  /** The one upload allowed to write and commit the next chunk. */
  pending?: { index: number; bytes: number; nonce: string; at: number };
};

export type RecordingList = {
  mixed: { filename: string; startedAt: number | null } | null;
  captions: CaptionFile | null;
  polls: PublicPoll[];
  tracks: IsoTrack[];
};

export type StudioState = {
  id: string;
  title: string;
  hostKeyHash: string;
  layout: LayoutId;
  live: boolean;
  liveStartedAt: number | null;
  liveStartingAt?: number;
  /** Host clicked Go Live; watchdog retries until this is false. */
  wantLive: boolean;
  liveError: string | null;
  /** Watchdog stopped retrying; host can Retry. */
  liveFailed?: boolean;
  egressRetryCount: number;
  egressRetryAt: number | null;
  /** First compositor death / start failure in this recovery window. */
  egressRecoveringSince?: number | null;
  /** Dead egress ids we already gave up on; do not re-adopt from ListEgress. */
  abandonedEgressIds?: string[];
  /** Last compositor page beat; used to drop Live as soon as Chrome dies. */
  egressHeartbeatAt?: number | null;
  /** Second RoomComposite for 9:16 destinations. Independent encode. */
  portraitEgressId?: string | null;
  portraitHeartbeatAt?: number | null;
  /** When the portrait compositor started; start grace runs from here until the first beat. */
  portraitStartedAt?: number | null;
  portraitRetryCount?: number;
  portraitRetryAt?: number | null;
  portraitRecoveringSince?: number | null;
  emptySince: number | null;
  egressId: string | null;
  recordingPath: string | null;
  /** Host opted into per-person browser recordings for the next live. */
  separateRecordings: boolean;
  /** Current live session id for ISO tracks. Public so each browser can start. */
  isoSessionId: string | null;
  /** Per-person tracks. Hosts list these on GET recordings; never on public state. */
  isoTracks: IsoTrack[];
  bannerTitle: string;
  bannerSubtitle: string;
  destinations: Destination[];
  participants: ParticipantInfo[];
  /** Host/co-host hold-to-talk to one person. Omitted on older stored rows. */
  talkback?: Talkback | null;
  /** Pending "change mic" asks. Omitted on older stored rows. */
  micChangeRequests?: MicChangeRequest[];
  /** Identities removed from the studio; join rejects them until they are a member again. */
  kickedIdentities?: string[];
  chat: ChatMessage[];
  pinnedChat?: PinnedChat | null;
  /** Current poll. Guests see counts so the compositor can draw the bar. */
  poll?: PublicPoll | null;
  /** Closed polls kept with the show. Host API only. */
  polls?: PublicPoll[];
  /** `source:from` → option index. Not public. */
  pollVotes?: Record<string, number>;
  captions: CaptionSettings;
  captionLine?: CaptionLine | null;
  /** Epoch ms of 00:00 in the VTT. Copied from liveStartedAt on the first caption write. */
  captionBase?: number | null;
  /** Caption storage chunks written this live, and the cues in them. */
  captionChunks?: number;
  captionCues?: number;
  /** Internal destination chat poll cursors. Not public. */
  destChat?: { youtube?: DestChatState; x?: DestChatState };
  /** Starting soon / BRB / thanks. Omitted on older stored rows. */
  holdScreens?: HoldScreens;
  /** Host fader for shared tab/system audio. Omitted on older stored rows. */
  screenShareAudio?: ScreenShareAudio;
  createdAt: number;
};

export type Env = {
  STUDIO: DurableObjectNamespace;
  DB: D1Database;
  RECORDINGS: R2Bucket;
  ASSETS: Fetcher;
  LIVEKIT_API_KEY: string;
  LIVEKIT_API_SECRET: string;
  HOST_KEY_SECRET?: string;
  LIVEKIT_HTTP_URL: string;
  PUBLIC_LIVEKIT_URL: string;
  RTMP_YOUTUBE: string;
  RTMP_LINKEDIN: string;
  RTMP_X: string;
  EGRESS_TEMPLATE_URL: string;
  CASTHOP_ALLOW_DEV_KEYS?: string;
  /** "1" is local development: sign-in mail is logged, not sent. Refused off loopback. */
  CASTHOP_DEV?: string;
  /** "1" puts the magic-link path in the sign-in response. Loopback dev server, tests and CI only. */
  CASTHOP_DEV_LOGIN?: string;
  CASTHOP_EMPTY_GRACE_MS?: string;
  CASTHOP_COMPOSITOR_GRACE_MS?: string;
  CASTHOP_BACKOFF_MS?: string;
  CASTHOP_RECOVERY_MS?: string;
  /** Studios one account can own. Default 20. */
  CASTHOP_MAX_STUDIOS?: string;
  CASTHOP_HEARTBEAT_MS?: string;
  CASTHOP_TRUST_FORWARDED?: string;
  /** Hosted mode. Each is off unless set; see the configuration docs. */
  CASTHOP_SIGNIN?: string;
  CASTHOP_EXTERNAL_AUTH_KEYS?: string;
  CASTHOP_EXTERNAL_AUTH_ISSUER?: string;
  CASTHOP_SERVICE_KEYS?: string;
  PUBLIC_ORIGIN?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Cloudflare Email Sending `send_email` binding. Unset: webhook or console. */
  EMAIL?: SendEmail;
  /** From address for the EMAIL binding. Default waitlist@casthop.com. */
  MAIL_FROM?: string;
  MAIL_WEBHOOK_URL?: string;
  MAIL_WEBHOOK_TOKEN?: string;
  /** HMAC for hosted waitlist confirm links. Falls back to HOST_KEY_SECRET, then LIVEKIT_API_SECRET. */
  WAITLIST_SECRET?: string;
  /** "1" does not send the waitlist confirmation email. Signup stays pending. */
  WAITLIST_SKIP_CONFIRM_MAIL?: string;
  /** Bearer token for POST /api/waitlist/resend. Unset: that route 404s. */
  WAITLIST_ADMIN_TOKEN?: string;
  /** Bearer token for GET /api/stats. Unset: that route 404s. */
  STATS_SECRET?: string;
  YOUTUBE_API_KEY?: string;
  YOUTUBE_LIVE_CHAT_ID?: string;
  YOUTUBE_VIDEO_ID?: string;
  /** Studio id(s), comma-separated, that use the YouTube chat settings above. Unset: no studio does. */
  YOUTUBE_CHAT_STUDIO_ID?: string;
  /** Public channel names/ids, not secrets. Unset hides the platform. */
  TWITCH_CHANNEL?: string;
  KICK_CHATROOM_ID?: string;
  YOUTUBE_OAUTH_CLIENT_ID?: string;
  YOUTUBE_OAUTH_CLIENT_SECRET?: string;
  YOUTUBE_OAUTH_REFRESH_TOKEN?: string;
  /** X OAuth 2.0 confidential client. Unset hides Connect X. */
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
};

export type WorkerVars = {
  sessionCookie?: string;
};

export type AppEnv = {
  Bindings: Env;
  Variables: WorkerVars;
};

export type Account = {
  id: string;
  email: string | null;
  name: string;
  githubId: string | null;
  createdAt: number;
};

export type MemberRole = "owner" | "cohost";

export type ReplayVisibility = "private" | "public";

export type ReplayRecord = {
  id: string;
  studioId: string;
  title: string;
  visibility: ReplayVisibility;
  durationMs: number | null;
  createdAt: number;
  bytes: number;
  files: number;
};

export type PublicReplay = Omit<ReplayRecord, "studioId"> & {
  studioId?: string;
  playlistUrl: string;
  viewerCanEdit: boolean;
};

export type ClipRecord = ReplayRecord & {
  seconds: 30 | 60;
};

export type PublicClip = Omit<ClipRecord, "studioId"> & {
  studioId?: string;
  playlistUrl: string;
  downloadUrl: string;
  viewerCanEdit: boolean;
};

export type StudioRecord = {
  id: string;
  title: string;
  ownerId: string;
  createdAt: number;
  role: MemberRole;
  replays: ReplayRecord[];
  clips: ClipRecord[];
};

export type StudioMember = {
  accountId: string;
  email: string | null;
  name: string;
  role: MemberRole;
};

export type ViewerRole = "owner" | "cohost" | "guest";

export type ApiTokenScope = "read" | "write";

export type PublicApiToken = {
  id: string;
  label: string;
  scope: ApiTokenScope;
  createdAt: number;
  lastUsedAt: number | null;
};

export type PublicStudio = Omit<
  StudioState,
  | "hostKeyHash"
  | "destinations"
  | "recordingPath"
  | "egressId"
  | "liveStartingAt"
  | "wantLive"
  | "egressRetryCount"
  | "egressRetryAt"
  | "emptySince"
  | "kickedIdentities"
  | "egressHeartbeatAt"
  | "abandonedEgressIds"
  | "egressRecoveringSince"
  | "destChat"
  | "isoTracks"
  | "polls"
  | "pollVotes"
  | "captionBase"
  | "captionChunks"
  | "captionCues"
  | "portraitEgressId"
  | "portraitHeartbeatAt"
  | "portraitStartedAt"
  | "portraitRetryCount"
  | "portraitRetryAt"
  | "portraitRecoveringSince"
> & {
  destinations: PublicDestination[];
  egressId?: string | null;
  livePhase: LivePhase;
  talkback: Talkback | null;
  micChangeRequests: MicChangeRequest[];
  poll: PublicPoll | null;
  holdScreens: HoldScreens;
  screenShareAudio: ScreenShareAudio;
};

export const MAX_ON_STAGE = 6;

export function destAspectOf(d: { aspect?: string | null }): DestAspect {
  return d.aspect === "portrait" ? "portrait" : "landscape";
}

function idleDest(
  id: Destination["id"],
  kind: DestinationKind,
  label: string,
  detail: string,
  url: string,
  enabled: boolean,
): Destination {
  return {
    id,
    kind,
    label,
    detail,
    url,
    enabled,
    status: "idle",
    error: null,
    retryCount: 0,
    retryAt: null,
    aspect: "landscape",
  };
}

export function defaultDestinations(env: Pick<Env, "RTMP_YOUTUBE" | "RTMP_LINKEDIN" | "RTMP_X">): Destination[] {
  return [
    idleDest("youtube", "youtube", "YouTube", "Channel · public", env.RTMP_YOUTUBE, true),
    idleDest("linkedin", "linkedin", "LinkedIn", "Company page", env.RTMP_LINKEDIN, true),
    idleDest("x", "x", "X", "Account", env.RTMP_X, true),
    idleDest("custom", "custom", "Custom RTMP", "rtmp://…/live", "", false),
  ];
}

export function layoutToEgress(layout: LayoutId): string {
  if (layout === "solo") return "speaker";
  if (layout === "screen") return "speaker";
  return "grid";
}
