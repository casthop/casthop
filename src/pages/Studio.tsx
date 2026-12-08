import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ConnectionState,
  LocalParticipant,
  LocalTrackPublication,
  RemoteParticipant,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
} from "livekit-client";
import { Film, Link, Mic, MicOff, MonitorUp, Pause, Play, Square, Video, VideoOff, Volume2, VolumeX, X } from "lucide-react";
import { MicAlerts, TileAudioStatus } from "../components/AudioMonitor";
import { MediaTile, TalkbackHoldButton, VideoTile } from "../components/VideoTile";
import { LanguageSwitcher, useI18n, type MessageKey } from "../i18n";
import {
  createClip,
  getConfig,
  acceptCohostInvite,
  getStudio,
  inviteCohost,
  listCohosts,
  listGuestInvites,
  createGuestInvite,
  setOpenGuestLink,
  revokeGuestInvite,
  mintToken,
  type PublicGuestInvite,
  pinChat,
  createPoll,
  updatePoll,
  listPolls,
  pollCsvPath,
  sendChat,
  setDestinations,
  setXAccount,
  xConnectPath,
  setLayout,
  setScreenShareAudio,
  setBanner,
  setHoldScreen,
  setCaptions,
  setLive,
  setSeparateRecordings,
  setStage,
  setTalkback,
  setMicChange,
  sendCaption,
  captionsDownloadPath,
  isoDownloadPath,
  listRecordings,
  type PublicPoll,
  type PublicStudio,
  type RecordingList,
  type StudioMember,
  type StudioView,
} from "../lib/api";
import { loadClipSeconds, saveClipSeconds, type ClipSeconds } from "../lib/clip-seconds";
import { loadBlurPref, saveBlurPrefPair } from "../lib/blur-prefs";
import { startCameraBlur, type CameraBlurHandle } from "../lib/camera-blur";
import { captionsReady } from "../lib/caption-assets";
import { loadDenoisePref, saveDenoisePrefPair } from "../lib/denoise-prefs";
import { processWithPipeline, type PipelineHandle } from "../lib/effects";
import { fxBackendForDenoise } from "../lib/fx";
import { commitMicOriginal } from "../lib/audio-monitor";
import { listDevices, openUserMedia, type DeviceSet } from "../lib/media";
import {
  MEDIA_CLIP_MAX_LABEL,
  mediaClipLabel,
  openMediaClip,
  validateMediaClip,
  type MediaClipHandle,
} from "../lib/media-clip";
import {
  HOLD_MEDIA_MAX_LABEL,
  holdMediaKind,
  openHoldMedia,
  validateHoldMedia,
  type HoldMediaHandle,
} from "../lib/hold-media";
import {
  defaultHoldScreens,
  formatCountdown,
  HOLD_SCREEN_KINDS,
  holdScreenView,
  remainingMs,
  shouldAutoSwitchToStage,
  toDatetimeLocalValue,
  HOLD_MEDIA_AUDIO_TRACK_NAME,
  HOLD_MEDIA_TRACK_NAME,
  isHoldMediaName,
} from "../../worker/hold-screen";
import { loadSession, saveSession } from "../lib/session";
import {
  SCREEN_SHARE_AUDIO_PUBLISH,
  SCREEN_SHARE_CAPTURE,
  applyScreenShareMix,
  markProgramAudio,
  tapScreenShareGain,
  type ScreenShareGainHandle,
} from "../lib/screen-share-audio";
import { screenShareAudioOf } from "../../worker/screen-share-audio";
import { canConnectToStudio } from "../lib/studio-entry";
import { SHOT_LIVE_MS, shotFromUrl, shotStudio } from "../lib/studio-shot";
import { IsoRecorder } from "../lib/iso-recorder";
import {
  TALKBACK_TRACK_NAME,
  isTalkbackName,
  muteTracks,
  restoreTracks,
  shouldHearTalkback,
  talkbackHoldAborted,
  talkbackSubscribePermissions,
} from "../lib/talkback";
import { CAPTION_SHOW_MS } from "../../worker/captions";
import { seg } from "../lib/path-segment";
import { guestSocketProtocols, isHostIdentity } from "../../worker/security";
import { chatAlertMarker } from "../../worker/chat-alert";
import {
  destAspectOf,
  type ChatAlert,
  type DestAspect,
  type IsoTrack,
  type LayoutId,
  type ParticipantInfo,
  type HoldScreenKind,
  type PublicDestination,
  type ScreenShareAudio,
} from "../../worker/types";
import { outputPhase } from "../../worker/egress";

type PanelId = "chat" | "destinations" | "lower-third" | "settings" | "recordings" | "polls" | "screens";
type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

function destStatusLabel(
  t: Translate,
  status: PublicStudio["destinations"][number]["status"] | undefined,
  error: string | null | undefined,
): string {
  if (status === "connecting") return t("destStarting");
  if (status === "live") return t("destLive");
  if (status === "retrying") return error ? t("destReconnectingError", { error }) : t("destReconnecting");
  if (status === "failed") return error ? t("destFailedError", { error }) : t("destFailed");
  if (status === "stopped") return t("destStopped");
  return "";
}

function formatLive(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function applyTalkbackSubscribePermissions(lk: Room, listener: string | null): void {
  if (!listener) {
    lk.localParticipant.setTrackSubscriptionPermissions(true);
    return;
  }
  const programSids = [...lk.localParticipant.trackPublications.values()]
    .filter((pub) => pub.trackSid && !isTalkbackName(pub.trackName))
    .map((pub) => pub.trackSid);
  const others = [...lk.remoteParticipants.values()].map((p) => p.identity);
  const next = talkbackSubscribePermissions(listener, others, programSids);
  lk.localParticipant.setTrackSubscriptionPermissions(next.allParticipantsAllowed, next.permissions);
}

function LayoutIcon({ id }: { id: LayoutId }) {
  if (id === "solo") {
    return (
      <svg viewBox="0 0 28 16" aria-hidden="true">
        <rect x="5" y="1.5" width="18" height="13" rx="2" fill="currentColor" />
      </svg>
    );
  }
  if (id === "screen") {
    return (
      <svg viewBox="0 0 28 16" aria-hidden="true">
        <rect x="2" y="1.5" width="16" height="13" rx="2" fill="currentColor" />
        <rect x="20" y="1.5" width="6" height="6" rx="1" fill="currentColor" />
        <rect x="20" y="8.5" width="6" height="6" rx="1" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 28 16" aria-hidden="true">
      <rect x="2" y="1.5" width="11" height="13" rx="2" fill="currentColor" />
      <rect x="15" y="1.5" width="11" height="13" rx="2" fill="currentColor" />
    </svg>
  );
}

function destGlyph(kind: string): string {
  if (kind === "youtube") return "YT";
  if (kind === "linkedin") return "in";
  if (kind === "x") return "X";
  return "RTMP";
}

function pinWho(pin: { name: string; source: string; alert?: ChatAlert }): string {
  const extra = chatAlertMarker(pin.alert);
  let who = pin.name;
  if (pin.source === "youtube") who = `${pin.name} · YouTube`;
  else if (pin.source === "twitch") who = `${pin.name} · Twitch`;
  else if (pin.source === "kick") who = `${pin.name} · Kick`;
  else if (pin.source === "linkedin") who = `${pin.name} · LinkedIn`;
  else if (pin.source === "x") who = `${pin.name} · X`;
  return extra ? `${who} · ${extra}` : who;
}

type ChatFilter = "all" | "chat" | "alerts";

function alertKindKey(kind: ChatAlert["kind"]): MessageKey {
  if (kind === "superChat") return "alertSuperChat";
  if (kind === "superSticker") return "alertSuperSticker";
  if (kind === "member") return "alertMember";
  if (kind === "giftedMembership") return "alertGift";
  if (kind === "sub") return "alertSub";
  return "alertBits";
}

function alertChip(alert: ChatAlert, t: Translate): string {
  const marker = chatAlertMarker(alert);
  const kind = t(alertKindKey(alert.kind));
  return marker ? `${kind} ${marker}` : kind;
}

function tileTone(index: number): "cam1" | "cam2" | "cam3" {
  if (index % 3 === 1) return "cam2";
  if (index % 3 === 2) return "cam3";
  return "cam1";
}

function emptyCustom(destinations: PublicDestination[]): PublicDestination | undefined {
  return destinations.find((d) => d.kind === "custom" && !d.url);
}

function newCustomDest(url: string, existing: PublicDestination[], t: Translate): PublicDestination {
  const n = existing.filter((d) => d.kind === "custom").length + 1;
  return {
    id: `custom-${n}`,
    kind: "custom",
    label: n > 1 ? t("destRtmpN", { n }) : t("destCustomRtmp"),
    detail: t("destCustom"),
    enabled: true,
    hasKey: Boolean(url),
    urlMasked: "",
    url,
    status: "idle",
    error: null,
    aspect: "landscape",
  };
}

function AspectToggle({
  label,
  value,
  disabled,
  onChange,
  t,
}: {
  label: string;
  value: DestAspect;
  disabled?: boolean;
  onChange: (next: DestAspect) => void;
  t: Translate;
}) {
  const aspect = destAspectOf({ aspect: value });
  return (
    <div className="aspect" role="group" aria-label={`${label} ${t("destAspect")}`}>
      <button
        type="button"
        className={aspect === "landscape" ? "on" : undefined}
        aria-pressed={aspect === "landscape"}
        aria-label={`${label} ${t("destAspectLandscape")}`}
        disabled={disabled}
        onClick={() => onChange("landscape")}
      >
        16:9
      </button>
      <button
        type="button"
        className={aspect === "portrait" ? "on" : undefined}
        aria-pressed={aspect === "portrait"}
        aria-label={`${label} ${t("destAspectPortrait")}`}
        disabled={disabled}
        onClick={() => onChange("portrait")}
      >
        9:16
      </button>
    </div>
  );
}

function outputStatusLabel(t: Translate, phase: ReturnType<typeof outputPhase>): string {
  if (phase === "live") return t("destOutputLive");
  if (phase === "connecting") return t("destOutputStarting");
  if (phase === "retrying") return t("destOutputRetrying");
  if (phase === "failed") return t("destOutputFailed");
  if (phase === "off") return t("destOutputOff");
  return "";
}

export function Studio() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { t } = useI18n();
  const publishingRef = useRef(false);
  const studioLiveRef = useRef(true);
  const shot = useMemo(() => shotFromUrl(), []);

  const [studio, setStudio] = useState<StudioView | null>(() => (shot ? shotStudio(shot) : null));
  const isHost = studio?.viewerRole === "owner" || studio?.viewerRole === "cohost";
  const [entry, setEntry] = useState<"pending" | "ok" | "gate">(shot ? "ok" : "pending");
  const [cohostInvite, setCohostInvite] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [entryId, setEntryId] = useState(id);
  if (entryId !== id) {
    setEntryId(id);
    setEntry(shot ? "ok" : "pending");
  }
  const [room, setRoom] = useState<Room | null>(null);
  const [peers, setPeers] = useState<(RemoteParticipant | LocalParticipant)[]>([]);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [blurOn, setBlurOn] = useState(false);
  const [blurBusy, setBlurBusy] = useState(false);
  const [denoiseOn, setDenoiseOn] = useState(true);
  const [denoiseBusy, setDenoiseBusy] = useState(false);
  const originalVideoRef = useRef<MediaStreamTrack | null>(null);
  const originalAudioRef = useRef<MediaStreamTrack | null>(null);
  const talkbackGenRef = useRef(0);
  const talkbackTargetRef = useRef<string | null>(null);
  const hoverTalkbackRef = useRef<string | null>(null);
  const talkbackMediaRef = useRef<{
    clone: MediaStreamTrack;
    extra: MediaStream | null;
    muted: Array<{ track: MediaStreamTrack; enabled: boolean }>;
  } | null>(null);
  const [talkbackTarget, setTalkbackTarget] = useState<string | null>(null);
  const [micDevices, setMicDevices] = useState<DeviceSet>({ cameras: [], mics: [], speakers: [] });
  const [pickerMicId, setPickerMicId] = useState("");
  const [selfMicPicker, setSelfMicPicker] = useState(false);
  const [micChangeBusy, setMicChangeBusy] = useState(false);
  const denoiseHandleRef = useRef<PipelineHandle | null>(null);
  const blurHandleRef = useRef<CameraBlurHandle | null>(null);
  const mediaClipRef = useRef<MediaClipHandle | null>(null);
  const mediaFileRef = useRef<HTMLInputElement>(null);
  const [mediaClip, setMediaClip] = useState<{ name: string; playing: boolean } | null>(null);
  const screenGainRef = useRef<ScreenShareGainHandle | null>(null);
  const mixRef = useRef({ volume: 1, muted: false });
  const mixTimerRef = useRef(0);
  const [shareAudioHint, setShareAudioHint] = useState(false);
  const [mixDraft, setMixDraft] = useState<ScreenShareAudio | null>(null);
  const holdMediaRef = useRef<HoldMediaHandle | null>(null);
  const holdSwitchRef = useRef(false);
  const [holdFiles, setHoldFiles] = useState<Partial<Record<HoldScreenKind, File>>>({});
  const [holdFileBusy, setHoldFileBusy] = useState(false);
  const [error, setError] = useState("");
  const [chatDraft, setChatDraft] = useState("");
  const [youtubeChat, setYoutubeChat] = useState(Boolean(shot));
  const [xChat, setXChat] = useState(false);
  const [xOauth, setXOauth] = useState(false);
  const [panel, setPanel] = useState<PanelId | null>(shot === "chat" ? "chat" : null);
  const [goLiveOpen, setGoLiveOpen] = useState(shot === "golive");
  const [addRtmp, setAddRtmp] = useState(false);
  const [rtmpDraft, setRtmpDraft] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [clipSeconds, setClipSeconds] = useState<ClipSeconds>(loadClipSeconds);
  const [clipping, setClipping] = useState(false);
  const [clipNote, setClipNote] = useState("");
  const [now, setNow] = useState(Date.now());
  const [shownCaption, setShownCaption] = useState<{ name: string; text: string } | null>(null);
  const sendCaptionsRef = useRef(false);
  const [socketKey, setSocketKey] = useState(0);
  const identityRef = useRef<string>(shot ? "host" : "");
  const nameRef = useRef<string>(shot ? "Ana Souza" : "");
  const isHostRef = useRef(Boolean(shot));
  const dlgRef = useRef<HTMLDivElement>(null);
  const onClipRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    talkbackGenRef.current += 1;
    talkbackTargetRef.current = null;
    setTalkbackTarget(null);
  }, [id]);

  useEffect(() => {
    if (shot) return;
    const saved = loadSession(id);
    setBlurOn(loadBlurPref(saved?.cameraId ?? ""));
    setDenoiseOn(loadDenoisePref(saved?.micId ?? ""));
  }, [id, shot]);

  useEffect(() => {
    if (shot) return;
    void getConfig(id)
      .then((cfg) => {
        setYoutubeChat(cfg.destinationChat.youtube);
        setXChat(Boolean(cfg.destinationChat.x));
        setXOauth(Boolean(cfg.x));
      })
      .catch(() => {
        setYoutubeChat(false);
        setXChat(false);
        setXOauth(false);
      });
  }, [id, shot]);

  useEffect(() => {
    if (shot) return;
    const q = new URLSearchParams(window.location.search);
    const x = q.get("x");
    if (!x) return;
    if (x === "error") setError(t("errXConnect"));
    q.delete("x");
    const next = q.toString();
    window.history.replaceState({}, "", next ? `${window.location.pathname}?${next}` : window.location.pathname);
  }, [shot, t]);

  const isoOnStage = Boolean(studio?.participants.some((p) => p.identity === identityRef.current && p.onStage));
  const isoActive = Boolean(
    studio?.separateRecordings &&
      studio.isoSessionId &&
      isoOnStage &&
      (studio.livePhase === "starting" || studio.livePhase === "live" || studio.livePhase === "retrying"),
  );

  useEffect(() => {
    if (shot || !isoActive || !room || !studio?.isoSessionId) return;
    const sessionId = studio.isoSessionId;
    let cancelled = false;
    let rec: IsoRecorder | null = null;
    let interval = 0;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const saved = loadSession(id);
      rec = new IsoRecorder(
        id,
        sessionId,
        {
          identity: identityRef.current,
          name: nameRef.current,
          guestSecret: saved?.guestSecret,
        },
        () => setError(t("errIsoUpload")),
      );
      const tick = () => {
        if (cancelled) return;
        void rec?.sync(localIsoStreams(room, originalVideoRef.current, originalAudioRef.current));
      };
      tick();
      interval = window.setInterval(tick, 2000);
    }, 50);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearInterval(interval);
      void rec?.stop();
    };
  }, [shot, id, isoActive, room, studio?.isoSessionId, t]);

  // Words are sent only while live and with the mic on. The server also checks.
  sendCaptionsRef.current =
    micOn && (studio?.livePhase === "starting" || studio?.livePhase === "live" || studio?.livePhase === "retrying");
  const captionsOn = Boolean(studio?.captions?.on);

  // Off by default. Nothing below loads until the host turns captions on.
  useEffect(() => {
    if (shot || !captionsOn || !isoOnStage || !room || !captionsReady()) return;
    let cancelled = false;
    let retry = 0;
    let captioner: { stop: () => void } | null = null;
    const begin = async () => {
      const mod = await import("../lib/captioner");
      if (cancelled) return;
      if (!mod.captionsSupported()) {
        setError(t("errCaptions"));
        return;
      }
      const track =
        originalAudioRef.current ?? room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack ?? null;
      if (!track) {
        retry = window.setTimeout(() => void begin(), 1000);
        return;
      }
      const started = await mod.startCaptioner(track, {
        onSegment: (segment) => {
          if (!sendCaptionsRef.current) return;
          const auth = { identity: identityRef.current, guestSecret: loadSession(id)?.guestSecret };
          void sendCaption(id, auth, segment).catch(() => undefined);
        },
        onUnsupported: () => setError(t("errCaptions")),
      });
      if (cancelled) started.stop();
      else captioner = started;
    };
    void begin();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      captioner?.stop();
    };
  }, [shot, id, captionsOn, isoOnStage, room, t]);

  const captionLine = studio?.captionLine ?? null;
  const burnCaptions = Boolean(studio?.captions?.on && studio.captions.burn);
  useEffect(() => {
    if (!burnCaptions || !captionLine) {
      setShownCaption(null);
      return;
    }
    setShownCaption({ name: captionLine.name, text: captionLine.text });
    const timer = window.setTimeout(() => setShownCaption(null), CAPTION_SHOW_MS);
    return () => window.clearTimeout(timer);
  }, [burnCaptions, captionLine?.at, captionLine?.text]);

  useEffect(() => {
    if (shot) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let timer = 0;
    let delay = 500;
    const apply = (next: PublicStudio, viewerRole?: StudioView["viewerRole"]) =>
      setStudio((prev) => mergeStudio(prev, next, viewerRole ?? prev?.viewerRole ?? "guest"));
    const connect = () => {
      if (closed) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      let path: string;
      try {
        path = seg(id);
      } catch (err) {
        // Invalid id (`.` / `..`): show the error state and don't retry.
        closed = true;
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
      const url = `${proto}://${location.host}/api/studios/${path}/ws`;
      // A guest with a secret sends it, so the server counts this socket for the guest and not for the whole network.
      const saved = loadSession(id);
      const protocols = saved?.identity && saved.guestSecret ? guestSocketProtocols(saved.identity, saved.guestSecret) : undefined;
      try {
        ws = new WebSocket(url, protocols);
      } catch {
        ws = new WebSocket(url);
      }
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as { type: string; state?: PublicStudio };
        if (msg.type === "state" && msg.state) apply(msg.state);
      };
      ws.onopen = () => {
        delay = 500;
      };
      ws.onclose = () => {
        if (closed) return;
        void getStudio(id)
          .then((s) => apply(s, s.viewerRole))
          .catch(() => undefined);
        timer = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 8000);
      };
    };
    connect();
    getStudio(id)
      .then((s) => {
        apply(s, s.viewerRole);
        setCohostInvite(Boolean(s.cohostInvite));
        setEntry(canConnectToStudio(s.viewerRole, loadSession(id)) ? "ok" : "gate");
      })
      .catch((err) => setError(err.message));
    return () => {
      closed = true;
      window.clearTimeout(timer);
      ws?.close();
    };
  }, [id, shot, socketKey]);

  useEffect(() => {
    if (entry !== "ok" || shot) return;
    studioLiveRef.current = true;
    let cancelled = false;
    let current: Room | null = null;
    let refreshTimer = 0;
    (async () => {
      const snap = studio ?? (await getStudio(id));
      if (cancelled) return;
      const host = snap.viewerRole === "owner" || snap.viewerRole === "cohost";
      isHostRef.current = host;
      const saved = loadSession(id);
      const name = saved?.name ?? (host ? t("studioHostName") : t("guestDefaultName"));
      nameRef.current = name;
      const minted = await mintToken(id, {
        name,
        role: host ? "host" : "guest",
        identity: !host && saved?.guestSecret ? saved.identity : undefined,
        guestSecret: !host ? saved?.guestSecret : undefined,
      });
      if (cancelled) return;
      identityRef.current = minted.identity;
      // A new guest's first socket had no secret. Open it again with the secret.
      if (!host && minted.guestSecret && minted.guestSecret !== saved?.guestSecret) setSocketKey((k) => k + 1);
      saveSession({
        studioId: id,
        identity: minted.identity,
        name: minted.name,
        role: minted.role,
        guestSecret: minted.guestSecret ?? saved?.guestSecret,
        cameraId: saved?.cameraId,
        micId: saved?.micId,
      });
      const lk = new Room({
        adaptiveStream: true,
        dynacast: true,
        videoCaptureDefaults: { resolution: VideoPresets.h720 },
        publishDefaults: {
          simulcast: true,
          videoCodec: "vp8",
          videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
          dtx: true,
        },
      });
      const bump = () => {
        setPeers([lk.localParticipant, ...Array.from(lk.remoteParticipants.values())]);
      };
      lk.on(RoomEvent.ParticipantConnected, bump);
      lk.on(RoomEvent.ParticipantDisconnected, bump);
      lk.on(RoomEvent.TrackSubscribed, bump);
      lk.on(RoomEvent.TrackUnsubscribed, bump);
      lk.on(RoomEvent.LocalTrackPublished, bump);
      lk.on(RoomEvent.LocalTrackUnpublished, bump);
      lk.on(RoomEvent.TrackMuted, bump);
      lk.on(RoomEvent.TrackUnmuted, bump);
      lk.on(RoomEvent.ParticipantPermissionsChanged, () => {
        if (!lk.localParticipant.permissions?.canPublish) return;
        if (lk.localParticipant.videoTrackPublications.size > 0) return;
        void publishLocal(lk);
      });
      lk.on(RoomEvent.DataReceived, (payload, participant) => {
        try {
          if (!participant?.identity || !isHostIdentity(participant.identity)) return;
          const msg = JSON.parse(new TextDecoder().decode(payload)) as { type?: string; on?: boolean };
          if (msg.type === "publish" && msg.on) void publishLocal(lk);
        } catch {
          /* ignore */
        }
      });
      async function refreshToken() {
        const guestSecret = host ? undefined : loadSession(id)?.guestSecret;
        const next = await mintToken(id, {
          name: nameRef.current,
          role: host ? "host" : "guest",
          identity: guestSecret ? identityRef.current : undefined,
          guestSecret,
        });
        scheduleRefresh(next.expiresIn);
        return next;
      }
      function scheduleRefresh(expiresIn: number) {
        window.clearTimeout(refreshTimer);
        const waitMs = Math.max(30_000, (expiresIn - 120) * 1000);
        refreshTimer = window.setTimeout(() => {
          void refreshToken().catch((err) => {
            if (cancelled) return;
            setError(err instanceof Error ? err.message : t("errRefresh"));
            current?.disconnect();
          });
        }, waitMs);
      }
      lk.on(RoomEvent.Disconnected, () => {
        if (cancelled) return;
        void (async () => {
          try {
            const next = await refreshToken();
            if (cancelled) return;
            await lk.connect(next.url, next.token);
            if (cancelled) {
              lk.disconnect();
              return;
            }
            current = lk;
            setRoom(lk);
            bump();
            if (next.canPublish) await publishLocal(lk);
          } catch (err) {
            if (!cancelled) setError(err instanceof Error ? err.message : t("errReconnect"));
          }
        })();
      });
      await lk.connect(minted.url, minted.token);
      if (cancelled) {
        lk.disconnect();
        return;
      }
      current = lk;
      setRoom(lk);
      bump();
      if (minted.canPublish) await publishLocal(lk);
      scheduleRefresh(minted.expiresIn);
    })().catch((err) => setError(err instanceof Error ? err.message : t("errConnect")));
    return () => {
      cancelled = true;
      studioLiveRef.current = false;
      blurHandleRef.current?.stop();
      blurHandleRef.current = null;
      originalVideoRef.current?.stop();
      originalVideoRef.current = null;
      denoiseHandleRef.current?.close();
      denoiseHandleRef.current = null;
      originalAudioRef.current?.stop();
      originalAudioRef.current = null;
      mediaClipRef.current?.stop();
      mediaClipRef.current = null;
      holdMediaRef.current?.stop();
      holdMediaRef.current = null;
      window.clearTimeout(refreshTimer);
      current?.disconnect();
    };
  }, [id, entry, shot]);

  useEffect(() => {
    if (!room || !studio || shot) return;
    const me = studio.participants.find((p) => p.identity === identityRef.current);
    if (!me?.onStage) return;
    if (room.localParticipant.videoTrackPublications.size > 0) return;
    if (room.localParticipant.permissions?.canPublish === false) return;
    void publishLocal(room);
  }, [studio, room, shot]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (goLiveOpen) {
        setGoLiveOpen(false);
        setAddRtmp(false);
        return;
      }
      if (inviteOpen) {
        setInviteOpen(false);
        return;
      }
      if (panel) setPanel(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goLiveOpen, inviteOpen, panel]);

  useEffect(() => {
    function typing(el: EventTarget | null): boolean {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "c" && e.key !== "C") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing(e.target)) return;
      const host = studio?.viewerRole === "owner" || studio?.viewerRole === "cohost";
      const phase = studio?.livePhase ?? (studio?.live ? "live" : "idle");
      if (!host || phase !== "live" || shot || clipping) return;
      e.preventDefault();
      void onClipRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [studio, shot, clipping]);

  useEffect(() => {
    function typing(el: EventTarget | null): boolean {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    }
    function onDown(e: KeyboardEvent) {
      if (e.key !== "t" && e.key !== "T") return;
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing(e.target)) return;
      if (!isHost || shot) return;
      const identity = hoverTalkbackRef.current;
      if (!identity) return;
      e.preventDefault();
      void startTalkback(identity);
    }
    function onUp(e: KeyboardEvent) {
      if (e.key !== "t" && e.key !== "T") return;
      if (typing(e.target)) return;
      void stopTalkback();
    }
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [isHost, shot, id, room]);

  useEffect(() => {
    const from = studio?.talkback?.from;
    if (!talkbackMediaRef.current) return;
    if (from && from !== identityRef.current) {
      talkbackGenRef.current += 1;
      talkbackTargetRef.current = null;
      setTalkbackTarget(null);
      void stopTalkbackMedia();
    }
  }, [studio?.talkback?.from]);

  const askedMicChange = Boolean(studio?.micChangeRequests?.some((row) => row.to === identityRef.current));
  const showMicPicker = askedMicChange || selfMicPicker;

  useEffect(() => {
    if (!showMicPicker) return;
    let cancelled = false;
    void listDevices().then((listed) => {
      if (cancelled) return;
      setMicDevices(listed);
      setPickerMicId((cur) => cur || loadSession(id)?.micId || listed.mics[0]?.deviceId || "");
    });
    return () => {
      cancelled = true;
    };
  }, [showMicPicker, id]);

  useEffect(() => {
    if (!room) return;
    const els: HTMLMediaElement[] = [];
    const sync = () => {
      const talkback = studio?.talkback ?? null;
      const mine = identityRef.current;
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          if (!isTalkbackName(pub.trackName)) continue;
          const hear = shouldHearTalkback(talkback, mine, participant.identity);
          if (!hear) {
            pub.track?.detach().forEach((el) => el.remove());
            if (pub.isSubscribed) pub.setSubscribed(false);
            continue;
          }
          if (!pub.isSubscribed) pub.setSubscribed(true);
          const track = pub.audioTrack;
          if (!track || track.attachedElements.length) continue;
          const el = track.attach() as HTMLMediaElement;
          el.autoplay = true;
          (el as HTMLAudioElement).volume = 1;
          el.style.position = "absolute";
          el.style.width = "0";
          el.style.height = "0";
          document.body.appendChild(el);
          els.push(el);
          void el.play().catch(() => undefined);
        }
      }
    };
    sync();
    room.on(RoomEvent.TrackPublished, sync);
    room.on(RoomEvent.TrackSubscribed, sync);
    room.on(RoomEvent.TrackUnsubscribed, sync);
    room.on(RoomEvent.ParticipantConnected, sync);
    room.on(RoomEvent.ParticipantDisconnected, sync);
    return () => {
      room.off(RoomEvent.TrackPublished, sync);
      room.off(RoomEvent.TrackSubscribed, sync);
      room.off(RoomEvent.TrackUnsubscribed, sync);
      room.off(RoomEvent.ParticipantConnected, sync);
      room.off(RoomEvent.ParticipantDisconnected, sync);
      for (const el of els) el.remove();
    };
  }, [room, studio?.talkback?.from, studio?.talkback?.to]);

  useEffect(() => {
    if (!room || !isHost) return;
    if (!talkbackTarget) {
      applyTalkbackSubscribePermissions(room, null);
      return;
    }
    const apply = () => applyTalkbackSubscribePermissions(room, talkbackTarget);
    apply();
    room.on(RoomEvent.ParticipantConnected, apply);
    room.on(RoomEvent.ParticipantDisconnected, apply);
    room.on(RoomEvent.LocalTrackPublished, apply);
    room.on(RoomEvent.LocalTrackUnpublished, apply);
    return () => {
      room.off(RoomEvent.ParticipantConnected, apply);
      room.off(RoomEvent.ParticipantDisconnected, apply);
      room.off(RoomEvent.LocalTrackPublished, apply);
      room.off(RoomEvent.LocalTrackUnpublished, apply);
    };
  }, [room, isHost, talkbackTarget]);

  useEffect(() => {
    return () => {
      talkbackGenRef.current += 1;
      const media = talkbackMediaRef.current;
      talkbackMediaRef.current = null;
      if (!media) return;
      restoreTracks(media.muted);
      media.clone.stop();
      media.extra?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    if (!room) return;
    const els: HTMLMediaElement[] = [];
    const sync = () => {
      for (const participant of room.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          if (pub.kind !== Track.Kind.Audio) continue;
          if (isTalkbackName(pub.trackName) || isHoldMediaName(pub.trackName)) continue;
          if (!pub.isSubscribed) pub.setSubscribed(true);
          const track = pub.audioTrack;
          if (!track) continue;
          if (track.attachedElements.length) {
            for (const attached of track.attachedElements) applyScreenShareMix(attached, pub.source, mixRef.current);
            continue;
          }
          const el = track.attach() as HTMLMediaElement;
          el.autoplay = true;
          applyScreenShareMix(el, pub.source, mixRef.current);
          el.style.position = "absolute";
          el.style.width = "0";
          el.style.height = "0";
          document.body.appendChild(el);
          els.push(el);
          void el.play().catch(() => undefined);
        }
      }
    };
    sync();
    room.on(RoomEvent.TrackPublished, sync);
    room.on(RoomEvent.TrackSubscribed, sync);
    room.on(RoomEvent.TrackUnsubscribed, sync);
    room.on(RoomEvent.ParticipantConnected, sync);
    room.on(RoomEvent.ParticipantDisconnected, sync);
    return () => {
      room.off(RoomEvent.TrackPublished, sync);
      room.off(RoomEvent.TrackSubscribed, sync);
      room.off(RoomEvent.TrackUnsubscribed, sync);
      room.off(RoomEvent.ParticipantConnected, sync);
      room.off(RoomEvent.ParticipantDisconnected, sync);
      for (const el of els) el.remove();
    };
  }, [room]);

  const holdView = holdScreenView(studio?.holdScreens);

  useEffect(() => {
    const kind = holdView?.kind ?? null;
    const file = kind ? holdFiles[kind] : undefined;
    let cancelled = false;
    void (async () => {
      if (!kind || !file || shot || !isHost) {
        await stopHoldMedia();
        return;
      }
      await stopHoldMedia();
      if (cancelled) return;
      let handle: HoldMediaHandle;
      try {
        handle = openHoldMedia(file);
      } catch {
        setError(t("errHoldMedia"));
        return;
      }
      holdMediaRef.current = handle;
      try {
        await handle.play();
        if (cancelled) {
          handle.stop();
          return;
        }
        const participant = room?.localParticipant;
        if (participant) await publishHoldMedia(participant, handle.stream);
      } catch {
        handle.stop();
        if (holdMediaRef.current === handle) holdMediaRef.current = null;
        setError(t("errHoldMedia"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [holdView?.kind, holdFiles, room, shot, isHost, t]);

  useEffect(() => {
    if (!goLiveOpen) return;
    dlgRef.current?.focus();
  }, [goLiveOpen]);

  const stagePeople = useMemo(() => {
    const listed = studio?.participants.filter((p) => p.onStage) ?? [];
    if (listed.length) {
      return listed
        .map((info) => ({ info, participant: peers.find((p) => p.identity === info.identity) }))
        .slice(0, 6);
    }
    return peers.slice(0, 6).map((p) => ({
      info: { identity: p.identity, name: p.name || p.identity, role: "guest", onStage: true, joinedAt: 0 } satisfies ParticipantInfo,
      participant: p,
    }));
  }, [studio, peers]);

  const waiting = (studio?.participants ?? []).filter((p) => !p.onStage);
  const mix = screenShareAudioOf(studio?.screenShareAudio);
  const shownMix = mixDraft ?? mix;
  mixRef.current = shownMix;
  const screenAudioLive = Boolean(
    !mediaClip && peers.some((p) => p.getTrackPublication(Track.Source.ScreenShareAudio)?.track),
  );

  function closeScreenGain() {
    screenGainRef.current?.close();
    screenGainRef.current = null;
  }

  async function wrapLocalScreenShareAudio(participant: LocalParticipant) {
    if (mediaClipRef.current) return;
    const pub = participant.getTrackPublication(Track.Source.ScreenShareAudio);
    const local = pub?.audioTrack;
    const raw = local?.mediaStreamTrack;
    if (!local || !raw || raw.readyState !== "live") return;
    const current = screenGainRef.current;
    if (current && (current.rawId === raw.id || current.outId === raw.id)) return;
    closeScreenGain();
    try {
      markProgramAudio(raw);
      // Published track stays at unity. Host mix is applied in the compositor
      // and studio playback so mute is not trusted to this client.
      const tapped = tapScreenShareGain(raw, 1);
      screenGainRef.current = tapped.handle;
      await local.replaceTrack(tapped.track, { userProvidedTrack: true });
    } catch {
      closeScreenGain();
    }
  }

  function studioOpen(lk: Room): boolean {
    return studioLiveRef.current && lk.state !== ConnectionState.Disconnected;
  }

  async function publishLocal(lk: Room) {
    if (publishingRef.current) return;
    if (lk.localParticipant.getTrackPublication(Track.Source.Camera)?.track) return;
    publishingRef.current = true;
    let raw: MediaStream | null = null;
    let processed: MediaStream | null = null;
    let pipeline: PipelineHandle | undefined;
    let handle: CameraBlurHandle | undefined;
    let published = false;
    try {
      const saved = loadSession(id);
      raw = await openUserMedia({ cameraId: saved?.cameraId, micId: saved?.micId });
      if (!studioOpen(lk)) return;
      const rawAudio = raw.getAudioTracks()[0] ?? null;
      originalAudioRef.current = rawAudio;
      const settingsMic = rawAudio?.getSettings().deviceId ?? "";
      const wantDenoise = loadDenoisePref(saved?.micId ?? "", settingsMic);
      setDenoiseOn(wantDenoise);
      pipeline = await processWithPipeline(raw, fxBackendForDenoise(wantDenoise));
      processed = pipeline.stream;
      if (!studioOpen(lk)) return;
      const video = processed.getVideoTracks()[0];
      if (video) {
        originalVideoRef.current = video;
        const settingsId = video.getSettings().deviceId ?? "";
        const wantBlur = loadBlurPref(saved?.cameraId ?? "", settingsId);
        setBlurOn(wantBlur);
        let publishVideo = video;
        if (wantBlur) {
          try {
            handle = await startCameraBlur(video);
            if (!studioOpen(lk)) return;
            blurHandleRef.current?.stop();
            blurHandleRef.current = handle;
            publishVideo = handle.track;
            handle = undefined;
          } catch (err) {
            handle?.stop();
            handle = undefined;
            console.warn("casthop blur", err);
            setBlurOn(false);
            setError(err instanceof Error ? err.message : t("errBlur"));
          }
        }
        if (!studioOpen(lk)) return;
        await lk.localParticipant.publishTrack(publishVideo, {
          source: Track.Source.Camera,
          simulcast: true,
        });
      }
      const audio = processed.getAudioTracks()[0];
      if (audio && studioOpen(lk)) {
        await lk.localParticipant.publishTrack(audio, { source: Track.Source.Microphone });
        if (audio !== rawAudio) denoiseHandleRef.current = pipeline;
      }
      published = studioOpen(lk);
    } finally {
      publishingRef.current = false;
      if (!published) {
        handle?.stop();
        blurHandleRef.current?.stop();
        blurHandleRef.current = null;
        originalVideoRef.current = null;
        originalAudioRef.current = null;
        denoiseHandleRef.current = null;
        pipeline?.close();
        processed?.getTracks().forEach((t) => t.stop());
        raw?.getTracks().forEach((t) => t.stop());
      }
    }
  }

  async function toggleMic() {
    const next = !micOn;
    setMicOn(next);
    await room?.localParticipant.setMicrophoneEnabled(next);
  }

  async function toggleCam() {
    const next = !camOn;
    setCamOn(next);
    await room?.localParticipant.setCameraEnabled(next);
  }

  async function toggleDenoise() {
    if (denoiseBusy) return;
    const next = !denoiseOn;
    const savedId = loadSession(id)?.micId ?? "";
    const deviceId = originalAudioRef.current?.getSettings().deviceId ?? savedId;
    saveDenoisePrefPair(deviceId, savedId, next);
    setDenoiseOn(next);
    const local = room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
    const original = originalAudioRef.current;
    if (!local || !original) return;
    setDenoiseBusy(true);
    let pipeline: PipelineHandle | undefined;
    try {
      if (fxBackendForDenoise(next) === "off") {
        await local.replaceTrack(original, { userProvidedTrack: true });
        denoiseHandleRef.current?.close();
        denoiseHandleRef.current = null;
      } else {
        pipeline = await processWithPipeline(new MediaStream([original]), fxBackendForDenoise(true));
        const track = pipeline.stream.getAudioTracks()[0];
        if (!track || !studioLiveRef.current) {
          pipeline.close();
          return;
        }
        await local.replaceTrack(track, { userProvidedTrack: true });
        const prev = denoiseHandleRef.current;
        denoiseHandleRef.current = track === original ? null : pipeline;
        if (track === original) pipeline.close();
        prev?.close();
      }
    } catch (err) {
      if (pipeline && denoiseHandleRef.current !== pipeline) pipeline.close();
      setError(err instanceof Error ? err.message : t("errNoise"));
      setDenoiseOn(!next);
      saveDenoisePrefPair(deviceId, savedId, !next);
    } finally {
      setDenoiseBusy(false);
    }
  }

  async function toggleBlur() {
    if (blurBusy) return;
    const next = !blurOn;
    const savedId = loadSession(id)?.cameraId ?? "";
    const deviceId = originalVideoRef.current?.getSettings().deviceId ?? savedId;
    saveBlurPrefPair(deviceId, savedId, next);
    setBlurOn(next);
    const local = room?.localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
    const original = originalVideoRef.current;
    if (!local || !original) return;
    setBlurBusy(true);
    let handle: CameraBlurHandle | undefined;
    try {
      if (next) {
        handle = await startCameraBlur(original);
        if (!studioLiveRef.current) {
          handle.stop();
          return;
        }
        await local.replaceTrack(handle.track, { userProvidedTrack: true });
        blurHandleRef.current?.stop();
        blurHandleRef.current = handle;
        handle = undefined;
      } else {
        await local.replaceTrack(original, { userProvidedTrack: true });
        blurHandleRef.current?.stop();
        blurHandleRef.current = null;
      }
    } catch (err) {
      handle?.stop();
      setError(err instanceof Error ? err.message : t("errBlur"));
      setBlurOn(!next);
      saveBlurPrefPair(deviceId, savedId, !next);
    } finally {
      setBlurBusy(false);
    }
  }

  async function unpublishScreen(participant: LocalParticipant) {
    const pubs = [
      participant.getTrackPublication(Track.Source.ScreenShare),
      participant.getTrackPublication(Track.Source.ScreenShareAudio),
    ];
    for (const pub of pubs) {
      if (pub?.track) await participant.unpublishTrack(pub.track);
    }
  }

  async function stopMediaClip() {
    const handle = mediaClipRef.current;
    mediaClipRef.current = null;
    setMediaClip(null);
    if (!handle) return;
    const participant = room?.localParticipant;
    if (participant) {
      try {
        await unpublishScreen(participant);
      } catch {
        /* already gone */
      }
    }
    handle.stop();
  }

  async function publishClipTracks(participant: LocalParticipant, stream: MediaStream) {
    const next = stream.getVideoTracks()[0];
    const existing = participant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
    if (next && existing === next) return;
    await unpublishScreen(participant);
    const video = next;
    const audio = stream.getAudioTracks()[0];
    if (video) {
      await participant.publishTrack(video, {
        source: Track.Source.ScreenShare,
        simulcast: false,
        degradationPreference: "maintain-framerate",
        videoEncoding: { maxBitrate: 2_500_000, maxFramerate: 30 },
      });
    }
    if (audio) {
      await participant.publishTrack(audio, { source: Track.Source.ScreenShareAudio });
    }
  }

  async function shareScreen() {
    try {
      await stopMediaClip();
      const participant = room?.localParticipant;
      if (!participant) return;
      await participant.setScreenShareEnabled(true, SCREEN_SHARE_CAPTURE, SCREEN_SHARE_AUDIO_PUBLISH);
      await wrapLocalScreenShareAudio(participant);
      const hasAudio = Boolean(participant.getTrackPublication(Track.Source.ScreenShareAudio)?.track);
      const hasVideo = Boolean(participant.getTrackPublication(Track.Source.ScreenShare)?.track);
      setShareAudioHint(hasVideo && !hasAudio);
      if (isHostRef.current) await setLayout(id, "screen");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errScreen"));
    }
  }

  async function persistScreenMix(next: ScreenShareAudio) {
    if (!isHost) return;
    setStudio((prev) => (prev ? { ...prev, screenShareAudio: next } : prev));
    if (shot) return;
    try {
      const saved = await setScreenShareAudio(id, next);
      setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errScreenAudio"));
    }
  }

  function queueScreenMix(next: ScreenShareAudio) {
    setMixDraft(next);
    window.clearTimeout(mixTimerRef.current);
    mixTimerRef.current = window.setTimeout(() => {
      void persistScreenMix(next);
    }, 150);
  }

  async function onPickMedia(ev: ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file || !isHost) return;
    const reject = validateMediaClip(file);
    if (reject === "size") {
      setError(t("errMediaSize", { size: MEDIA_CLIP_MAX_LABEL }));
      return;
    }
    if (reject) {
      setError(t("errMediaType"));
      return;
    }
    setError("");
    await stopMediaClip();
    let handle: MediaClipHandle;
    try {
      handle = openMediaClip(file);
    } catch {
      setError(t("errMedia"));
      return;
    }
    mediaClipRef.current = handle;
    handle.video.addEventListener("ended", () => {
      setMediaClip((prev) => (prev ? { ...prev, playing: false } : prev));
    });
    try {
      await handle.play();
    } catch {
      handle.stop();
      mediaClipRef.current = null;
      setError(t("errMedia"));
      return;
    }
    setMediaClip({ name: mediaClipLabel(file.name), playing: true });
    if (isHost) {
      setStudio((prev) => (prev ? { ...prev, layout: "screen" } : prev));
      if (!shot) {
        try {
          const next = await setLayout(id, "screen");
          setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
        } catch (err) {
          setError(err instanceof Error ? err.message : t("errLayout"));
        }
      }
    }
    const participant = room?.localParticipant;
    if (participant && !shot) {
      try {
        await participant.setScreenShareEnabled(false);
      } catch {
        /* not sharing */
      }
      try {
        await publishClipTracks(participant, handle.stream);
      } catch (err) {
        setError(err instanceof Error ? err.message : t("errMedia"));
      }
    }
  }

  async function onToggleMedia() {
    const handle = mediaClipRef.current;
    if (!handle) return;
    try {
      if (handle.playing()) {
        handle.pause();
        setMediaClip((prev) => (prev ? { ...prev, playing: false } : prev));
      } else {
        await handle.play();
        setMediaClip((prev) => (prev ? { ...prev, playing: true } : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errMedia"));
    }
  }

  useEffect(() => {
    const handle = mediaClipRef.current;
    const participant = room?.localParticipant;
    if (shot || !handle || !participant) return;
    void publishClipTracks(participant, handle.stream).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : t("errMedia"));
    });
  }, [room, shot, t]);

  useEffect(() => {
    if (!room) return;
    const onPub = (pub: LocalTrackPublication) => {
      if (pub.source !== Track.Source.ScreenShareAudio) return;
      if (mediaClipRef.current) return;
      void wrapLocalScreenShareAudio(room.localParticipant);
    };
    const onUnpub = (pub: LocalTrackPublication) => {
      if (pub.source === Track.Source.ScreenShareAudio) closeScreenGain();
      if (pub.source === Track.Source.ScreenShare) setShareAudioHint(false);
    };
    room.on(RoomEvent.LocalTrackPublished, onPub);
    room.on(RoomEvent.LocalTrackUnpublished, onUnpub);
    return () => {
      room.off(RoomEvent.LocalTrackPublished, onPub);
      room.off(RoomEvent.LocalTrackUnpublished, onUnpub);
    };
  }, [room]);

  useEffect(() => {
    if (!room) return;
    for (const participant of room.remoteParticipants.values()) {
      for (const pub of participant.trackPublications.values()) {
        if (pub.kind !== Track.Kind.Audio) continue;
        const track = pub.audioTrack;
        if (!track) continue;
        for (const el of track.attachedElements) applyScreenShareMix(el, pub.source, shownMix);
      }
    }
  }, [room, shownMix.volume, shownMix.muted, peers]);

  useEffect(() => {
    if (!mixDraft) return;
    if (mixDraft.volume === mix.volume && mixDraft.muted === mix.muted) setMixDraft(null);
  }, [mix, mixDraft]);

  useEffect(() => {
    return () => {
      window.clearTimeout(mixTimerRef.current);
      closeScreenGain();
    };
  }, []);

  async function onLayout(layout: LayoutId) {
    if (!isHost) return;
    setStudio((prev) => (prev ? { ...prev, layout } : prev));
    if (shot) return;
    try {
      const next = await setLayout(id, layout);
      setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errLayout"));
    }
  }

  async function persistHoldScreen(patch: {
    kind?: HoldScreenKind | null;
    title?: string;
    countdownTo?: number | null;
    autoSwitch?: boolean;
    saveOnly?: boolean;
  }) {
    if (!isHost || !studio) return;
    const cur = studio.holdScreens ?? defaultHoldScreens();
    const nextScreens = {
      ...cur,
      titles: { ...cur.titles },
      active: patch.saveOnly || patch.kind === undefined ? cur.active : patch.kind,
      countdownTo: patch.countdownTo === undefined ? cur.countdownTo : patch.countdownTo,
      autoSwitch: patch.autoSwitch === undefined ? cur.autoSwitch : patch.autoSwitch,
    };
    const titleKind = patch.kind === undefined ? nextScreens.active : patch.kind;
    if (patch.title && titleKind) nextScreens.titles[titleKind] = patch.title;
    setStudio((prev) => (prev ? { ...prev, holdScreens: nextScreens } : prev));
    if (shot) return;
    try {
      const next = await setHoldScreen(id, patch);
      setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errHold"));
      if (!shot) void getStudio(id).then((s) => setStudio((prev) => (prev ? mergeStudio(prev, s, prev.viewerRole) : prev)));
    }
  }

  async function onHoldToggle(kind: HoldScreenKind) {
    if (!isHost) return;
    const on = studio?.holdScreens?.active === kind;
    await persistHoldScreen({ kind: on ? null : kind });
  }

  useEffect(() => {
    if (!isHost || shot || !shouldAutoSwitchToStage(holdView, now)) {
      holdSwitchRef.current = false;
      return;
    }
    if (holdSwitchRef.current) return;
    holdSwitchRef.current = true;
    void persistHoldScreen({ kind: null });
  }, [holdView, now, isHost, shot]);

  async function stopHoldMedia() {
    const handle = holdMediaRef.current;
    holdMediaRef.current = null;
    const participant = room?.localParticipant;
    if (participant) {
      for (const pub of [...participant.trackPublications.values()]) {
        if (!isHoldMediaName(pub.trackName) || !pub.track) continue;
        try {
          await participant.unpublishTrack(pub.track);
        } catch {
          /* already gone */
        }
      }
    }
    handle?.stop();
  }

  async function publishHoldMedia(participant: LocalParticipant, stream: MediaStream) {
    for (const pub of [...participant.trackPublications.values()]) {
      if (!isHoldMediaName(pub.trackName) || !pub.track) continue;
      try {
        await participant.unpublishTrack(pub.track);
      } catch {
        /* already gone */
      }
    }
    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0];
    if (video) {
      await participant.publishTrack(video, {
        name: HOLD_MEDIA_TRACK_NAME,
        source: Track.Source.Unknown,
        simulcast: false,
        degradationPreference: "maintain-framerate",
        videoEncoding: { maxBitrate: 2_500_000, maxFramerate: 30 },
      });
    }
    if (audio) {
      await participant.publishTrack(audio, {
        name: HOLD_MEDIA_AUDIO_TRACK_NAME,
        source: Track.Source.Unknown,
        dtx: true,
      });
    }
  }

  async function onToggleIso() {
    if (!isHost || !studio) return;
    const next = !studio.separateRecordings;
    setStudio((prev) => (prev ? { ...prev, separateRecordings: next } : prev));
    if (shot) return;
    try {
      const saved = await setSeparateRecordings(id, next);
      setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setStudio((prev) => (prev ? { ...prev, separateRecordings: !next } : prev));
      setError(err instanceof Error ? err.message : t("errIso"));
    }
  }

  async function persistDestinations(next: PublicDestination[]) {
    if (!studio) return;
    if (shot) {
      setStudio((prev) => (prev ? { ...prev, destinations: next } : prev));
      return;
    }
    const saved = await setDestinations(id, next);
    setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
  }

  async function onToggleDest(destId: string) {
    if (!isHost || !studio) return;
    const next = studio.destinations.map((x) => (x.id === destId ? { ...x, enabled: !x.enabled } : x));
    try {
      await persistDestinations(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errDestinations"));
    }
  }

  async function onDestAspect(destId: string, aspect: DestAspect) {
    if (!isHost || !studio) return;
    const next = studio.destinations.map((x) => (x.id === destId ? { ...x, aspect } : x));
    try {
      await persistDestinations(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errDestinations"));
    }
  }

  async function onAddRtmp(url: string) {
    if (!isHost || !studio) return;
    const trimmed = url.trim();
    if (!trimmed) return;
    const vacant = emptyCustom(studio.destinations);
    const next = vacant
      ? studio.destinations.map((d) => (d.id === vacant.id ? { ...d, url: trimmed, enabled: true, hasKey: true } : d))
      : [...studio.destinations, newCustomDest(trimmed, studio.destinations, t)];
    try {
      await persistDestinations(next);
      setRtmpDraft("");
      setAddRtmp(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errAddDest"));
    }
  }

  async function onGoLive() {
    if (!isHost || !studio) return;
    setError("");
    const phaseNow = studio.livePhase ?? (studio.live ? "live" : "idle");
    if (phaseNow === "failed") return;
    const busy = phaseNow === "live" || phaseNow === "starting" || phaseNow === "retrying" || phaseNow === "stopping";
    if (busy) {
      await onEndLive();
      return;
    }
    setGoLiveOpen(true);
  }

  async function onConfirmGoLive() {
    if (!isHost || !studio) return;
    setError("");
    setGoLiveOpen(false);
    if (shot) {
      setStudio((prev) =>
        prev
          ? {
              ...prev,
              live: true,
              livePhase: "live",
              liveStartedAt: Date.now() - SHOT_LIVE_MS,
            }
          : prev,
      );
      return;
    }
    try {
      await setSeparateRecordings(id, studio.separateRecordings);
      await setLive(id, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errLive"));
    }
  }

  async function onRetryLive() {
    if (!isHost || !studio) return;
    setError("");
    try {
      await setLive(id, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errLive"));
    }
  }

  async function onEndLive() {
    if (!isHost || !studio) return;
    setError("");
    if (shot) {
      setStudio((prev) => (prev ? { ...prev, live: false, livePhase: "idle", liveStartedAt: null } : prev));
      return;
    }
    try {
      await setLive(id, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errLive"));
    }
  }

  async function onChat(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fromForm = String(new FormData(e.currentTarget).get("text") ?? "").trim();
    const text = fromForm || chatDraft.trim();
    if (!text) return;
    setChatDraft("");
    if (shot) {
      setStudio((prev) => {
        if (!prev) return prev;
        const msg = {
          id: `c-${prev.chat.length + 1}`,
          from: identityRef.current,
          name: nameRef.current,
          text,
          at: Date.now(),
          source: "studio" as const,
        };
        return { ...prev, chat: [...prev.chat, msg] };
      });
      return;
    }
    try {
      const saved = loadSession(id);
      const next = await sendChat(id, {
        text,
        identity: identityRef.current,
        guestSecret: saved?.guestSecret,
      });
      setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errChat"));
    }
  }

  async function onPin(chatId: string | null) {
    if (!isHost) return;
    if (shot) {
      setStudio((prev) => {
        if (!prev) return prev;
        if (!chatId) return { ...prev, pinnedChat: null };
        const m = prev.chat.find((c) => c.id === chatId);
        return {
          ...prev,
          pinnedChat: m
            ? { id: m.id, name: m.name, text: m.text, source: m.source, ...(m.alert ? { alert: m.alert } : {}) }
            : null,
        };
      });
      return;
    }
    try {
      const saved = await pinChat(id, chatId);
      setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errPin"));
    }
  }

  async function copyInvite() {
    setInviteOpen(true);
    try {
      const data = await listGuestInvites(id);
      await navigator.clipboard.writeText(data.guestUrl || `${location.origin}/join/${id}`);
    } catch {
      await navigator.clipboard.writeText(`${location.origin}/join/${id}`);
    }
  }

  async function stopTalkbackMedia() {
    const media = talkbackMediaRef.current;
    talkbackMediaRef.current = null;
    if (!media) return;
    const lk = room;
    if (lk) {
      applyTalkbackSubscribePermissions(lk, null);
      for (const pub of lk.localParticipant.audioTrackPublications.values()) {
        if (pub.trackName === TALKBACK_TRACK_NAME && pub.track) {
          try {
            await lk.localParticipant.unpublishTrack(pub.track);
          } catch {
            /* already gone */
          }
        }
      }
    }
    restoreTracks(media.muted);
    media.clone.stop();
    media.extra?.getTracks().forEach((track) => track.stop());
  }

  async function startTalkback(identity: string) {
    if (!isHost || shot || identity === identityRef.current) return;
    if (talkbackTargetRef.current === identity) return;
    const gen = ++talkbackGenRef.current;
    await stopTalkbackMedia();
    talkbackTargetRef.current = identity;
    setTalkbackTarget(identity);
    try {
      const saved = await setTalkback(id, identity, true);
      if (talkbackHoldAborted(gen, talkbackGenRef.current)) {
        try {
          await setTalkback(id, identity, false);
        } catch {
          /* already ended */
        }
        return;
      }
      setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
      const lk = room;
      if (!lk) return;
      let source =
        originalAudioRef.current ??
        lk.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack ??
        null;
      let extra: MediaStream | null = null;
      if (!source || source.readyState !== "live") {
        extra = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        source = extra.getAudioTracks()[0] ?? null;
      }
      if (talkbackHoldAborted(gen, talkbackGenRef.current)) {
        extra?.getTracks().forEach((track) => track.stop());
        try {
          await setTalkback(id, identity, false);
        } catch {
          /* already ended */
        }
        return;
      }
      if (!source) throw new Error(t("errTalkback"));
      const clone = source.clone();
      const published =
        lk.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack ?? null;
      const muted = muteTracks([originalAudioRef.current, published]);
      talkbackMediaRef.current = { clone, extra, muted };
      applyTalkbackSubscribePermissions(lk, identity);
      await lk.localParticipant.publishTrack(clone, {
        name: TALKBACK_TRACK_NAME,
        source: Track.Source.Unknown,
        dtx: true,
      });
      applyTalkbackSubscribePermissions(lk, identity);
    } catch (err) {
      if (talkbackHoldAborted(gen, talkbackGenRef.current)) {
        try {
          await setTalkback(id, identity, false);
        } catch {
          /* already ended */
        }
        return;
      }
      await stopTalkbackMedia();
      talkbackTargetRef.current = null;
      setTalkbackTarget(null);
      setError(err instanceof Error ? err.message : t("errTalkback"));
      try {
        await setTalkback(id, identity, false);
      } catch {
        /* already failed */
      }
    }
  }

  async function stopTalkback() {
    const target = talkbackTargetRef.current;
    if (!target) return;
    talkbackGenRef.current += 1;
    talkbackTargetRef.current = null;
    setTalkbackTarget(null);
    await stopTalkbackMedia();
    if (shot) return;
    try {
      const saved = await setTalkback(id, target, false);
      setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
    } catch {
      /* local side already stopped */
    }
  }

  function talkbackControls(identity: string, name: string) {
    if (!isHost || shot || identity === identityRef.current) return undefined;
    return {
      pressed: talkbackTarget === identity,
      label: t("talkbackHoldHint", { name }),
      text: t("talkback"),
      onHold: () => void startTalkback(identity),
      onRelease: () => void stopTalkback(),
    };
  }

  async function applyMicDevice(deviceId: string) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      video: false,
    });
    const raw = stream.getAudioTracks()[0];
    if (!raw) throw new Error(t("errMicChange"));
    const prevOriginal = originalAudioRef.current;
    originalAudioRef.current = raw;
    const local = room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack;
    let pipeline: PipelineHandle | undefined;
    try {
      if (local) {
        if (fxBackendForDenoise(denoiseOn) === "off") {
          await local.replaceTrack(raw, { userProvidedTrack: true });
        } else {
          pipeline = await processWithPipeline(new MediaStream([raw]), fxBackendForDenoise(true));
          const track = pipeline.stream.getAudioTracks()[0];
          if (!track) {
            pipeline.close();
            throw new Error(t("errMicChange"));
          }
          await local.replaceTrack(track, { userProvidedTrack: true });
        }
      }
    } catch (err) {
      if (pipeline && denoiseHandleRef.current !== pipeline) pipeline.close();
      originalAudioRef.current = commitMicOriginal(false, raw, prevOriginal);
      throw err;
    }
    originalAudioRef.current = commitMicOriginal(true, raw, prevOriginal);
    if (local) {
      if (fxBackendForDenoise(denoiseOn) === "off") {
        denoiseHandleRef.current?.close();
        denoiseHandleRef.current = null;
      } else if (pipeline) {
        const prev = denoiseHandleRef.current;
        denoiseHandleRef.current = pipeline;
        prev?.close();
      }
    }
    const saved = loadSession(id);
    if (saved) saveSession({ ...saved, micId: deviceId || raw.getSettings().deviceId || saved.micId });
  }

  async function onChangeMic(identity: string) {
    if (shot) return;
    if (identity === identityRef.current) {
      setSelfMicPicker(true);
      return;
    }
    if (!isHost) return;
    try {
      const next = await setMicChange(id, { identity, on: true });
      setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errMicChange"));
    }
  }

  async function onPickMic() {
    if (micChangeBusy) return;
    setMicChangeBusy(true);
    try {
      await applyMicDevice(pickerMicId);
      setSelfMicPicker(false);
      if (askedMicChange && !isHost) {
        const saved = loadSession(id);
        const next = await setMicChange(id, {
          identity: identityRef.current,
          on: false,
          guestSecret: saved?.guestSecret,
        });
        setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
      } else if (askedMicChange && isHost) {
        const next = await setMicChange(id, { identity: identityRef.current, on: false });
        setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errMicChange"));
    } finally {
      setMicChangeBusy(false);
    }
  }

  async function onKeepMic() {
    setSelfMicPicker(false);
    if (!askedMicChange || shot) return;
    try {
      const saved = loadSession(id);
      const next = await setMicChange(id, {
        identity: identityRef.current,
        on: false,
        guestSecret: isHost ? undefined : saved?.guestSecret,
      });
      setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errMicChange"));
    }
  }

  async function promote(identity: string, on: boolean) {
    if (!isHost) return;
    if (shot) {
      setStudio((prev) =>
        prev
          ? {
              ...prev,
              participants: prev.participants.map((p) => (p.identity === identity ? { ...p, onStage: on } : p)),
            }
          : prev,
      );
      return;
    }
    try {
      const next = await setStage(id, identity, on);
      const { warning, ...state } = next;
      setStudio((prev) => mergeStudio(prev, state, prev?.viewerRole ?? "guest"));
      setError(warning ?? "");
      const payload = new TextEncoder().encode(JSON.stringify({ type: "publish", on }));
      await room?.localParticipant.publishData(payload, { destinationIdentities: [identity] });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errStage"));
    }
  }

  async function onClip() {
    if (shot || clipping) return;
    setClipping(true);
    setClipNote("");
    try {
      await createClip(id, clipSeconds);
      setClipNote("saved");
      window.setTimeout(() => setClipNote((cur) => (cur === "saved" ? "" : cur)), 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errClip"));
    } finally {
      setClipping(false);
    }
  }
  onClipRef.current = onClip;

  function onClipSeconds(next: ClipSeconds) {
    setClipSeconds(next);
    saveClipSeconds(next);
  }

  function togglePanel(next: PanelId) {
    setPanel((cur) => (cur === next ? null : next));
  }

  async function onAcceptCohost() {
    setAccepting(true);
    setError("");
    try {
      await acceptCohostInvite(id);
      const s = await getStudio(id);
      setStudio((prev) => mergeStudio(prev, s, s.viewerRole));
      setCohostInvite(false);
      setEntry(canConnectToStudio(s.viewerRole, loadSession(id)) ? "ok" : "gate");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("cohostInviteFailed"));
    } finally {
      setAccepting(false);
    }
  }

  if (entry === "gate" && cohostInvite) {
    return (
      <div className="studio">
        <StudioTop title={studio?.title ?? t("studioFallback")} live={false} timer="" />
        <div className="scrim">
          <div className="dlg gate-dlg">
            <p className="lead">{t("cohostInviteNote")}</p>
            {error ? (
              <p className="lead" role="alert">
                {error}
              </p>
            ) : null}
            <footer>
              <button className="btn primary" type="button" disabled={accepting} onClick={() => void onAcceptCohost()}>
                {t("cohostInviteAccept")}
              </button>
            </footer>
          </div>
        </div>
      </div>
    );
  }

  if (entry === "gate") {
    return (
      <div className="studio">
        <StudioTop title={studio?.title ?? t("studioFallback")} live={false} timer="" />
        <div className="scrim">
          <div className="dlg gate-dlg">
            <header>
              <h2>{t("gateTitle")}</h2>
            </header>
            <p className="lead">{t("gateBody")}</p>
            <footer>
              <button className="btn ghost" type="button" onClick={() => navigate("/")}>
                {t("gateSignIn")}
              </button>
              <button className="btn primary" type="button" onClick={() => navigate(`/join/${id}`)}>
                {t("gateJoin")}
              </button>
            </footer>
          </div>
        </div>
      </div>
    );
  }

  if (!studio || entry !== "ok") {
    return (
      <div className="studio">
        <StudioTop title={error || t("studioOpening")} live={false} timer="" />
      </div>
    );
  }

  const liveMs = studio.live && studio.liveStartedAt ? Math.max(0, now - studio.liveStartedAt) : 0;
  const phase = studio.livePhase ?? (studio.live ? "live" : "idle");
  const liveOn = phase === "live";
  const liveBusy = phase === "live" || phase === "starting" || phase === "retrying" || phase === "stopping";
  const liveError = studio.liveError;
  const enabledCount = studio.destinations.filter((d) => d.enabled).length;
  const meOnStage = studio.participants.find((p) => p.identity === identityRef.current)?.onStage;
  const timerText = shot === "chat" ? formatLive(SHOT_LIVE_MS) : liveOn ? formatLive(liveMs) : "";

  function statusText(): string {
    if (phase === "starting") return t("liveStarting");
    if (phase === "retrying") return liveError ? t("liveReconnectingError", { error: liveError }) : t("liveReconnecting");
    if (phase === "stopping") return t("liveStopping");
    if (phase === "failed") return liveError ? t("liveFailedError", { error: liveError }) : t("liveFailed");
    if (liveOn) return t("liveLive");
    return t("liveNotLive");
  }

  return (
    <div className={`studio${panel ? " open" : ""}`}>
      <header className="top">
        <a className="brand" href="/" aria-label={t("brandHome")}>
          <span className="mark" aria-hidden="true" />
          <span className="slash">/</span>
          <h1 className="title">{studio.title}</h1>
        </a>
        <div className="spacer" />
        <LanguageSwitcher tone="dark" />
        <div
          className={`status${liveOn ? " on" : ""}${phase === "retrying" ? " retry" : ""}${phase === "failed" ? " fail" : ""}`}
        >
          <span className="dot" />
          <span className="live-pill">
            {statusText()}
            {liveOn && timerText ? (
              <>
                {" "}
                <span className="mono">{timerText}</span>
              </>
            ) : null}
          </span>
        </div>
        {isHost && liveOn ? (
          <div className="clip-bar">
            <div className="seg clip-len" role="group" aria-label={t("clipLength")}>
              {([30, 60] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={clipSeconds === sec ? "on" : undefined}
                  aria-pressed={clipSeconds === sec}
                  onClick={() => onClipSeconds(sec)}
                >
                  {t("clipSeconds", { seconds: sec })}
                </button>
              ))}
            </div>
            <button
              className="btn ghost"
              type="button"
              data-testid="clip"
              aria-keyshortcuts="c"
              title={t("clipHint", { seconds: clipSeconds })}
              aria-label={t("clipLast", { seconds: clipSeconds })}
              onClick={() => void onClip()}
              disabled={clipping}
            >
              {clipping ? t("clipSaving") : clipNote === "saved" ? t("clipSaved") : t("clip")}
            </button>
          </div>
        ) : null}
        {isHost && phase === "failed" ? (
          <>
            <button className="btn ghost" type="button" onClick={() => void onRetryLive()} disabled={!room && !shot}>
              {t("liveRetry")}
            </button>
            <button className="btn end" type="button" onClick={() => void onEndLive()}>
              {t("liveEnd")}
            </button>
          </>
        ) : isHost ? (
          <span>
            <button
              className={liveBusy ? "btn end" : "btn primary go-live-open"}
              type="button"
              data-testid="go-live"
              onClick={() => void onGoLive()}
              disabled={phase === "starting" || phase === "stopping" || (!liveBusy && !room && !shot)}
            >
              {liveBusy ? t("liveEnd") : t("liveGo")}
            </button>
          </span>
        ) : null}
      </header>

      <main className="main">
        <div className="stagewrap">
          <section className={`program ${programClass(studio.layout, stagePeople.length)}`} aria-label={t("programPreview")}>
            {studio.layout === "screen" ? (
              <>
                {mediaClip && mediaClipRef.current ? (
                  <MediaTile video={mediaClipRef.current.video} label={mediaClip.name} />
                ) : (
                  <VideoTile
                    booth
                    tone="cam1"
                    prefer="screen"
                    participant={stagePeople.find((p) => p.participant?.getTrackPublication(Track.Source.ScreenShare))?.participant}
                    label={t("screen")}
                  />
                )}
                <div className="cams">
                  {stagePeople.slice(0, 3).map((p, i) => (
                    <VideoTile
                      key={p.info.identity}
                      booth
                      tone={tileTone(i)}
                      prefer="camera"
                      participant={p.participant}
                      label={p.info.name}
                      local={p.participant instanceof LocalParticipant}
                      talkback={talkbackControls(p.info.identity, p.info.name)}
                      monitor={isHost}
                      onHover={(inside) => {
                        hoverTalkbackRef.current = inside && p.info.identity !== identityRef.current ? p.info.identity : null;
                      }}
                    />
                  ))}
                </div>
              </>
            ) : (
              visibleStage(studio.layout, stagePeople).map((p, i) => (
                <VideoTile
                  key={p.info.identity}
                  booth
                  tone={tileTone(i)}
                  prefer="camera"
                  participant={p.participant}
                  label={p.info.name}
                  local={p.participant instanceof LocalParticipant}
                  talkback={talkbackControls(p.info.identity, p.info.name)}
                  monitor={isHost}
                  onHover={(inside) => {
                    hoverTalkbackRef.current = inside && p.info.identity !== identityRef.current ? p.info.identity : null;
                  }}
                />
              ))
            )}
            {stagePeople.length === 0 && !mediaClip ? <VideoTile booth tone="cam1" label={t("emptyStage")} /> : null}
            <div className="l3">
              <b>{studio.bannerTitle}</b>
              <span>{studio.bannerSubtitle}</span>
            </div>
            {shownCaption ? (
              <div className="capov" role="status" aria-label={t("captions")}>
                {shownCaption.text}
              </div>
            ) : null}
            {studio.pinnedChat ? (
              <div className="pinov" role="status" aria-label={t("pinnedFrom", { name: studio.pinnedChat.name })}>
                <span className="who">{pinWho(studio.pinnedChat)}</span>
                {studio.pinnedChat.text}
              </div>
            ) : null}
            {studio.poll?.showOnStream ? (
              <div className="pollov" role="status" aria-label={t("pollOverlay")}>
                <b>{studio.poll.question}</b>
                {studio.poll.options.map((opt, i) => {
                  const share = studio.poll && studio.poll.total > 0 ? opt.votes / studio.poll.total : 0;
                  return (
                    <div key={`${studio.poll?.id}-${i}`} className="poll-row">
                      <span className="poll-lab">
                        {i + 1} {opt.label}
                      </span>
                      <span className="poll-bar" aria-hidden="true">
                        <span style={{ width: `${Math.round(share * 100)}%` }} />
                      </span>
                      <span className="poll-pct">{Math.round(share * 100)}%</span>
                    </div>
                  );
                })}
              </div>
            ) : null}
            {holdView ? (
              <HoldPreview
                title={holdView.title}
                countdown={holdView.kind === "starting" ? remainingMs(now, holdView.countdownTo) : null}
                file={holdFiles[holdView.kind]}
              />
            ) : null}
          </section>
        </div>

        <div className="row">
          <div>
            {studio.talkback?.to === identityRef.current ? (
              <p className="talkback-hear" role="status">
                {t("talkbackHearing")}
              </p>
            ) : null}
            {showMicPicker ? (
              <div className="mic-change-ask" role="dialog" aria-label={t("micChangeAsk")}>
                <p>{t("micChangeAsk")}</p>
                <label>
                  {t("guestMicrophone")}
                  <select value={pickerMicId} onChange={(e) => setPickerMicId(e.target.value)}>
                    {(micDevices.mics.length ? micDevices.mics : [{ deviceId: "", label: t("guestDefaultMic") }]).map((d) => (
                      <option key={d.deviceId || "default"} value={d.deviceId}>
                        {d.label || t("guestDefaultMic")}
                      </option>
                    ))}
                  </select>
                </label>
                <button className="btn ghost" type="button" disabled={micChangeBusy} onClick={() => void onPickMic()}>
                  {t("micChangeUse")}
                </button>
                <button className="btn quiet" type="button" disabled={micChangeBusy} onClick={() => void onKeepMic()}>
                  {t("micChangeKeep")}
                </button>
              </div>
            ) : null}
            {isHost ? (
              <MicAlerts
                people={(studio.participants.length ? studio.participants : stagePeople.map((p) => p.info)).map((info) => ({
                  identity: info.identity,
                  name: info.name,
                  participant: peers.find((peer) => peer.identity === info.identity),
                }))}
                requested={new Set((studio.micChangeRequests ?? []).map((row) => row.to))}
                onChangeMic={(identity) => void onChangeMic(identity)}
              />
            ) : null}
            {isHost ? (
              <div className="seg" role="group" aria-label={t("layout")}>
                {(
                  [
                    ["solo", t("layoutSolo")],
                    ["side", t("layoutSide")],
                    ["screen", t("layoutScreen")],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={studio.layout === key ? "on" : undefined}
                    onClick={() => void onLayout(key)}
                    aria-label={label}
                    aria-pressed={studio.layout === key}
                    title={label}
                  >
                    <LayoutIcon id={key} />
                  </button>
                ))}
              </div>
            ) : null}
            {isHost ? (
              <div className="hold-seg" role="group" aria-label={t("holdScreens")}>
                {HOLD_SCREEN_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={studio.holdScreens?.active === kind ? "on" : undefined}
                    aria-pressed={studio.holdScreens?.active === kind}
                    onClick={() => void onHoldToggle(kind)}
                  >
                    {kind === "starting" ? t("holdStarting") : kind === "brb" ? t("holdBrb") : t("holdThanks")}
                  </button>
                ))}
              </div>
            ) : (
              <p className="guest-note">
                {meOnStage ? t("onStage") : t("waitingHost")}
                {isoActive ? ` · ${t("isoGuestNote")}` : ""}
              </p>
            )}
            {shareAudioHint ? (
              <p className="guest-note" role="status">
                {t("shareAudioHint")}
              </p>
            ) : null}
          </div>
          <div className="dock">
            <button className={`ctl icon${micOn ? "" : " off"}`} type="button" onClick={() => void toggleMic()} title={t("mic")} aria-label={t("mic")} aria-pressed={micOn}>
              {micOn ? <Mic className="i" size={16} strokeWidth={1.6} /> : <MicOff className="i" size={16} strokeWidth={1.6} />}
            </button>
            <button className={`ctl icon${camOn ? "" : " off"}`} type="button" onClick={() => void toggleCam()} title={t("camera")} aria-label={t("camera")} aria-pressed={camOn}>
              {camOn ? <Video className="i" size={16} strokeWidth={1.6} /> : <VideoOff className="i" size={16} strokeWidth={1.6} />}
            </button>
            <button className="ctl" type="button" onClick={() => void shareScreen()} title={t("shareScreen")} aria-label={t("share")}>
              <MonitorUp className="i" size={16} strokeWidth={1.6} />
              <span>{t("share")}</span>
            </button>
            {isHost && screenAudioLive ? (
              <div className="share-audio" role="group" aria-label={t("shareAudio")}>
                <button
                  className={`ctl icon${shownMix.muted ? " off" : ""}`}
                  type="button"
                  title={shownMix.muted ? t("shareAudioUnmute") : t("shareAudioMute")}
                  aria-label={shownMix.muted ? t("shareAudioUnmute") : t("shareAudioMute")}
                  aria-pressed={shownMix.muted}
                  onClick={() => {
                    window.clearTimeout(mixTimerRef.current);
                    const next = { volume: shownMix.volume, muted: !shownMix.muted };
                    setMixDraft(next);
                    void persistScreenMix(next);
                  }}
                >
                  {shownMix.muted ? <VolumeX className="i" size={16} strokeWidth={1.6} /> : <Volume2 className="i" size={16} strokeWidth={1.6} />}
                </button>
                <input
                  className="share-audio-fader"
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(shownMix.volume * 100)}
                  disabled={shownMix.muted}
                  aria-label={t("shareAudioVolume")}
                  onChange={(e) => queueScreenMix({ volume: Number(e.target.value) / 100, muted: shownMix.muted })}
                />
              </div>
            ) : null}
            {isHost ? (
              <>
                <input
                  ref={mediaFileRef}
                  className="sr-only"
                  type="file"
                  accept="video/mp4,video/webm,.mp4,.webm"
                  tabIndex={-1}
                  aria-hidden="true"
                  data-testid="media-clip-file"
                  onChange={(e) => void onPickMedia(e)}
                />
                <button
                  className="ctl"
                  type="button"
                  onClick={() => mediaFileRef.current?.click()}
                  title={t("playFileTitle")}
                  aria-label={t("playFile")}
                >
                  <Film className="i" size={16} strokeWidth={1.6} />
                  <span>{t("playFile")}</span>
                </button>
                {mediaClip ? (
                  <>
                    <button
                      className="ctl icon"
                      type="button"
                      onClick={() => void onToggleMedia()}
                      title={mediaClip.playing ? t("mediaPause") : t("mediaPlay")}
                      aria-label={mediaClip.playing ? t("mediaPause") : t("mediaPlay")}
                      aria-pressed={mediaClip.playing}
                    >
                      {mediaClip.playing ? <Pause className="i" size={16} strokeWidth={1.6} /> : <Play className="i" size={16} strokeWidth={1.6} />}
                    </button>
                    <button
                      className="ctl icon"
                      type="button"
                      onClick={() => void stopMediaClip()}
                      title={t("mediaStop")}
                      aria-label={t("mediaStop")}
                    >
                      <Square className="i" size={16} strokeWidth={1.6} />
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
            <span className="sep" />
            <button
              className={`ctl${denoiseOn ? "" : " dim"}`}
              type="button"
              onClick={() => void toggleDenoise()}
              title={t("noiseSuppression")}
              aria-label={t("noise")}
              aria-pressed={denoiseOn}
              disabled={denoiseBusy}
            >
              <span className="chk" />
              <small>{t("noise")}</small>
            </button>
            <button
              className={`ctl${blurOn ? "" : " dim"}`}
              type="button"
              onClick={() => void toggleBlur()}
              title={t("backgroundBlur")}
              aria-label={t("blur")}
              aria-pressed={blurOn}
              disabled={blurBusy}
            >
              <span className="chk" />
              <small>{t("blur")}</small>
            </button>
          </div>
          <div className="right">
            {isHost ? (
              <button className="btn ghost" type="button" onClick={() => void copyInvite()}>
                <Link className="i" size={16} strokeWidth={1.6} />
                {t("inviteGuest")}
              </button>
            ) : null}
          </div>
        </div>

        <div className="back">
          <span className="lbl">{t("backstage")}</span>
          {waiting.map((p) => (
            <div
              className="gchip"
              key={p.identity}
              onPointerEnter={() => {
                hoverTalkbackRef.current = p.identity !== identityRef.current ? p.identity : null;
              }}
              onPointerLeave={() => {
                if (hoverTalkbackRef.current === p.identity) hoverTalkbackRef.current = null;
              }}
            >
              <div className={`thumb ${tileTone(2)}`}>
                <div className="person">
                  <div className="head" />
                  <div className="body" />
                </div>
              </div>
              <span className="n">{p.name}</span>
              {isHost ? (
                <TileAudioStatus participant={peers.find((peer) => peer.identity === p.identity)} compact name={p.name} />
              ) : null}
              {isHost ? (
                <>
                  <button className="act" type="button" aria-label={t("addNamedToStage", { name: p.name })} onClick={() => void promote(p.identity, true)}>
                    {t("addToStage")}
                  </button>
                  {talkbackControls(p.identity, p.name) ? (
                    <TalkbackHoldButton
                      className="act"
                      label={t("talkbackHoldHint", { name: p.name })}
                      pressed={talkbackTarget === p.identity}
                      onHold={() => void startTalkback(p.identity)}
                      onRelease={() => void stopTalkback()}
                    >
                      {t("talkback")}
                    </TalkbackHoldButton>
                  ) : null}
                </>
              ) : null}
            </div>
          ))}
          <span className="hint">{t("backstageHint")}</span>
        </div>
        {error ? (
          <p className="err" role="alert">
            {error}
          </p>
        ) : null}
      </main>

      {panel ? (
        <aside className="sidepanel" aria-label={panelLabel(panel, t)}>
          <div className="ph">
            <h3>
              {panelTitle(panel, t)}
              {panel === "chat" && isHost && (youtubeChat || xChat) ? (
                <span className="sub">
                  {youtubeChat && xChat ? t("chatStudioDestinations") : xChat ? t("chatStudioX") : t("chatStudioYoutube")}
                </span>
              ) : null}
            </h3>
            <button className="btn quiet" type="button" aria-label={t("closePanel")} onClick={() => setPanel(null)}>
              <X className="i" size={16} strokeWidth={1.6} />
            </button>
          </div>
          {panel === "chat" ? (
            <ChatPanel
              studio={studio}
              isHost={isHost}
              chatDraft={chatDraft}
              onDraft={setChatDraft}
              onChat={onChat}
              onPin={onPin}
            />
          ) : null}
          {panel === "destinations" ? (
            <DestinationsPanel
              studio={studio}
              isHost={isHost}
              xOauth={xOauth}
              onXDisconnect={async () => {
                try {
                  const saved = await setXAccount(id, { disconnect: true });
                  setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
                  setXChat(false);
                } catch (err) {
                  setError(err instanceof Error ? err.message : t("errXConnect"));
                }
              }}
              onXChatOption={async (chatOption) => {
                try {
                  const saved = await setXAccount(id, { chatOption });
                  setStudio((prev) => mergeStudio(prev, saved, prev?.viewerRole ?? "guest"));
                } catch (err) {
                  setError(err instanceof Error ? err.message : t("errSave"));
                }
              }}
              addRtmp={addRtmp}
              rtmpDraft={rtmpDraft}
              onDraft={setRtmpDraft}
              onToggleAdd={() => setAddRtmp((v) => !v)}
              onAdd={() => void onAddRtmp(rtmpDraft)}
              onToggle={onToggleDest}
              onAspect={onDestAspect}
              onSaveUrls={async (next) => {
                try {
                  await persistDestinations(next);
                } catch (err) {
                  setError(err instanceof Error ? err.message : t("errSave"));
                }
              }}
            />
          ) : null}
          {panel === "lower-third" && isHost ? (
            <LowerThirdPanel
              studio={studio}
              onSave={async (bannerTitle, bannerSubtitle) => {
                try {
                  if (shot) {
                    setStudio((prev) => (prev ? { ...prev, bannerTitle, bannerSubtitle } : prev));
                    return;
                  }
                  await setBanner(id, { bannerTitle, bannerSubtitle });
                  setStudio((prev) => (prev ? { ...prev, bannerTitle, bannerSubtitle } : prev));
                } catch (err) {
                  setError(err instanceof Error ? err.message : t("errSave"));
                }
              }}
            />
          ) : null}
          {panel === "screens" && isHost ? (
            <HoldScreenPanel
              studio={studio}
              files={holdFiles}
              busy={holdFileBusy}
              onToggle={(kind) => void onHoldToggle(kind)}
              onSave={(patch) => void persistHoldScreen(patch)}
              onFile={(kind, file) => {
                if (!file) {
                  setHoldFiles((prev) => {
                    const next = { ...prev };
                    delete next[kind];
                    return next;
                  });
                  return;
                }
                const reject = validateHoldMedia(file);
                if (reject === "size") {
                  setError(t("errHoldMediaSize", { size: HOLD_MEDIA_MAX_LABEL }));
                  return;
                }
                if (reject) {
                  setError(t("errHoldMediaType"));
                  return;
                }
                setError("");
                setHoldFileBusy(true);
                setHoldFiles((prev) => ({ ...prev, [kind]: file }));
                setHoldFileBusy(false);
              }}
            />
          ) : null}
          {panel === "recordings" && isHost ? <RecordingsPanel studioId={shot ? studio.id : id} /> : null}
          {panel === "polls" && isHost ? (
            <PollPanel
              studio={studio}
              studioId={shot ? studio.id : id}
              shot={Boolean(shot)}
              onError={(msg) => setError(msg)}
              onStudio={(next) => setStudio((prev) => mergeStudio(prev, next, prev?.viewerRole ?? "guest"))}
            />
          ) : null}
          {panel === "settings" && isHost ? (
            <SettingsPanel
              studioId={shot ? studio.id : id}
              studio={studio}
              canInvite={studio.viewerRole === "owner" && !shot}
              onCaptions={async (patch) => {
                if (shot) return;
                try {
                  setStudio((prev) => (prev ? { ...prev, captions: { ...prev.captions, ...patch } } : prev));
                  const saved = await setCaptions(id, patch);
                  setStudio((prev) => (prev ? { ...prev, captions: saved.captions } : prev));
                } catch {
                  setError(t("errCaptionsSave"));
                  void getStudio(id).then((s) => setStudio((prev) => (prev ? { ...prev, captions: s.captions } : prev)));
                }
              }}
              onTitle={async (title) => {
                try {
                  if (shot) {
                    setStudio((prev) => (prev ? { ...prev, title } : prev));
                    return;
                  }
                  await setBanner(id, { title });
                  setStudio((prev) => (prev ? { ...prev, title } : prev));
                } catch (err) {
                  setError(err instanceof Error ? err.message : t("errSave"));
                }
              }}
            />
          ) : null}
        </aside>
      ) : null}

      <nav className="rail" aria-label={t("panels")}>
        <button
          type="button"
          className={panel === "chat" ? "on" : undefined}
          data-testid="rail-chat"
          title={t("panelChat")}
          aria-label={t("panelChat")}
          aria-pressed={panel === "chat"}
          onClick={() => togglePanel("chat")}
        >
          <ChatIcon />
          {studio.chat.length > 0 && panel !== "chat" ? <span className="badge" /> : null}
        </button>
        <button
          type="button"
          className={panel === "destinations" ? "on" : undefined}
          data-testid="rail-destinations"
          title={t("panelDestinations")}
          aria-label={t("panelDestinations")}
          aria-pressed={panel === "destinations"}
          onClick={() => togglePanel("destinations")}
        >
          <RadioIcon />
        </button>
        {isHost ? (
          <button
            type="button"
            className={panel === "lower-third" ? "on" : undefined}
            data-testid="rail-lower-third"
            title={t("panelLowerThird")}
            aria-label={t("panelLowerThird")}
            aria-pressed={panel === "lower-third"}
            onClick={() => togglePanel("lower-third")}
          >
            <TypeIcon />
          </button>
        ) : null}
        {isHost ? (
          <button
            type="button"
            className={panel === "screens" ? "on" : undefined}
            data-testid="rail-screens"
            title={t("panelScreens")}
            aria-label={t("panelScreens")}
            aria-pressed={panel === "screens"}
            onClick={() => togglePanel("screens")}
          >
            <ScreensIcon />
            {studio.holdScreens?.active && panel !== "screens" ? <span className="badge" /> : null}
          </button>
        ) : null}
        {isHost ? (
          <button
            type="button"
            className={panel === "polls" ? "on" : undefined}
            data-testid="rail-polls"
            title={t("panelPolls")}
            aria-label={t("panelPolls")}
            aria-pressed={panel === "polls"}
            onClick={() => togglePanel("polls")}
          >
            <PollIcon />
            {studio.poll?.status === "open" && panel !== "polls" ? <span className="badge" /> : null}
          </button>
        ) : null}
        {isHost ? (
          <button
            type="button"
            className={panel === "recordings" ? "on" : undefined}
            data-testid="rail-recordings"
            title={t("panelRecordings")}
            aria-label={t("panelRecordings")}
            aria-pressed={panel === "recordings"}
            onClick={() => togglePanel("recordings")}
          >
            <RecordingsIcon />
          </button>
        ) : null}
        <span className="grow" />
        {isHost ? (
          <button
            type="button"
            className={panel === "settings" ? "on" : undefined}
            data-testid="rail-settings"
            title={t("panelSettings")}
            aria-label={t("panelSettings")}
            aria-pressed={panel === "settings"}
            onClick={() => togglePanel("settings")}
          >
            <SettingsIcon />
          </button>
        ) : null}
      </nav>

      {goLiveOpen && isHost ? (
        <div
          className="scrim"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setGoLiveOpen(false);
              setAddRtmp(false);
            }
          }}
        >
          <div className="dlg" role="dialog" aria-modal="true" aria-labelledby="golive-title" ref={dlgRef} tabIndex={-1}>
            <header>
              <h2 id="golive-title">{t("liveGo")}</h2>
              <button
                className="btn quiet"
                type="button"
                aria-label={t("close")}
                onClick={() => {
                  setGoLiveOpen(false);
                  setAddRtmp(false);
                }}
              >
                <X className="i" size={16} strokeWidth={1.6} />
              </button>
            </header>
            <p className="lead">{t("liveLead")}</p>
            <div className="output-row" aria-label={t("destOutputs")}>
              <span className={`output-pill ${outputPhase(studio.destinations, "landscape")}`}>
                {t("destOutputLandscape")} {outputStatusLabel(t, outputPhase(studio.destinations, "landscape"))}
              </span>
              <span className={`output-pill ${outputPhase(studio.destinations, "portrait")}`}>
                {t("destOutputPortrait")} {outputStatusLabel(t, outputPhase(studio.destinations, "portrait"))}
              </span>
            </div>
            {studio.destinations.map((d) => (
              <div className="dest" key={d.id}>
                <span className="k">{destGlyph(d.kind)}</span>
                <div className="t">
                  <b>{d.label}</b>
                  <small>
                    {d.detail}
                    <span className={`dest-status ${d.status ?? "idle"}`}>{destStatusLabel(t, d.status, d.error)}</span>
                  </small>
                  {isHost ? (
                    <AspectToggle
                      label={d.label}
                      value={destAspectOf(d)}
                      onChange={(aspect) => void onDestAspect(d.id, aspect)}
                      t={t}
                    />
                  ) : null}
                </div>
                <button
                  type="button"
                  className={`sw${d.enabled ? " on" : ""}`}
                  aria-pressed={d.enabled}
                  aria-label={d.enabled ? t("destDisable", { label: d.label }) : t("destEnable", { label: d.label })}
                  onClick={() => void onToggleDest(d.id)}
                />
              </div>
            ))}
            {addRtmp ? (
              <form
                className="dest add-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void onAddRtmp(rtmpDraft);
                }}
              >
                <label className="t">
                  {t("destRtmpUrl")}
                  <input
                    value={rtmpDraft}
                    onChange={(e) => setRtmpDraft(e.target.value)}
                    placeholder={t("destRtmpPlaceholder")}
                    autoFocus
                  />
                </label>
                <button className="btn ghost" type="submit">
                  {t("add")}
                </button>
              </form>
            ) : null}
            <div className="dest">
              <div className="t">
                <b>{t("isoSeparate")}</b>
                <small>{t("isoSeparateLead")}</small>
              </div>
              <button
                type="button"
                className={`sw${studio.separateRecordings ? " on" : ""}`}
                aria-pressed={studio.separateRecordings}
                aria-label={studio.separateRecordings ? t("isoSeparateOff") : t("isoSeparateOn")}
                onClick={() => void onToggleIso()}
              />
            </div>
            <footer>
              <button className="add" type="button" onClick={() => setAddRtmp(true)}>
                {t("destAddRtmp")}
              </button>
              <button
                className="btn primary go-live"
                type="button"
                onClick={() => void onConfirmGoLive()}
                disabled={!shot && !room}
              >
                {enabledCount ? t("liveGoOn", { count: enabledCount }) : t("liveGo")}
              </button>
            </footer>
          </div>
        </div>
      ) : null}

      {inviteOpen ? <InviteGuestDialog studioId={id} onClose={() => setInviteOpen(false)} /> : null}
    </div>
  );
}

function InviteGuestDialog({ studioId, onClose }: { studioId: string; onClose: () => void }) {
  const { t, formatDateTime } = useI18n();
  const fallbackUrl = `${location.origin}/join/${studioId}`;
  const [guestUrl, setGuestUrl] = useState(fallbackUrl);
  const [openLink, setOpenLink] = useState(true);
  const [invites, setInvites] = useState<PublicGuestInvite[]>([]);
  const [ttlHours, setTtlHours] = useState(24);
  const [createdUrl, setCreatedUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function refresh() {
    const data = await listGuestInvites(studioId);
    setGuestUrl(data.guestUrl || fallbackUrl);
    setOpenLink(data.openLink);
    setInvites(data.invites.filter((row) => !row.revoked));
  }

  useEffect(() => {
    refresh().catch(() => undefined);
  }, [studioId]);

  async function onToggleOpen() {
    const next = !openLink;
    setBusy(true);
    setNote("");
    try {
      const saved = await setOpenGuestLink(studioId, next);
      setOpenLink(saved.openLink);
    } catch (err) {
      setNote(err instanceof Error ? err.message : t("errInvite"));
    } finally {
      setBusy(false);
    }
  }

  async function onCreate() {
    setBusy(true);
    setNote("");
    try {
      const created = await createGuestInvite(studioId, ttlHours);
      setCreatedUrl(created.url);
      await refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : t("errInvite"));
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(inviteId: string) {
    setBusy(true);
    setNote("");
    try {
      await revokeGuestInvite(studioId, inviteId);
      await refresh();
    } catch (err) {
      setNote(err instanceof Error ? err.message : t("errInvite"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="scrim" onClick={onClose}>
      <div className="dlg" role="dialog" aria-labelledby="invite-title" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2 id="invite-title">{t("inviteGuest")}</h2>
          <button className="btn quiet" type="button" aria-label={t("close")} onClick={onClose}>
            <X className="i" size={16} strokeWidth={1.6} />
          </button>
        </header>
        <p className="lead">{t("inviteLead")}</p>
        <div className="dest">
          <input
            readOnly
            aria-label={t("inviteOpenLink")}
            value={guestUrl}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
        <div className="dest">
          <div className="t">
            <b>{t("inviteOpenLink")}</b>
            <small>{t("inviteOpenLinkLead")}</small>
          </div>
          <button
            type="button"
            className={`sw${openLink ? " on" : ""}`}
            aria-pressed={openLink}
            aria-label={openLink ? t("inviteOpenOff") : t("inviteOpenOn")}
            disabled={busy}
            onClick={() => void onToggleOpen()}
          />
        </div>
        <p className="lead">{t("inviteOnceLead")}</p>
        <div className="invite-once">
          <select
            aria-label={t("inviteOnce")}
            value={ttlHours}
            onChange={(e) => setTtlHours(Number(e.target.value))}
          >
            <option value={1}>{t("inviteOnceHour")}</option>
            <option value={24}>{t("inviteOnceDay")}</option>
            <option value={168}>{t("inviteOnceWeek")}</option>
          </select>
          <button className="btn ghost" type="button" disabled={busy} onClick={() => void onCreate()}>
            {t("inviteOnceCreate")}
          </button>
        </div>
        {createdUrl ? (
          <div className="dest">
            <input
              readOnly
              aria-label={t("inviteOnceCreated")}
              value={createdUrl}
              onFocus={(e) => e.currentTarget.select()}
            />
          </div>
        ) : null}
        {invites.map((row) => {
          let status = t("inviteOnceUnused", { when: formatDateTime(row.expiresAt) });
          if (row.used) status = t("inviteOnceUsed");
          else if (Date.now() >= row.expiresAt) status = t("inviteOnceExpired");
          return (
            <div className="dest" key={row.id}>
              <div className="t">
                <small>{status}</small>
              </div>
              <button className="btn quiet" type="button" disabled={busy} onClick={() => void onRevoke(row.id)}>
                {t("inviteOnceRevoke")}
              </button>
            </div>
          );
        })}
        {note ? <p className="invite-note">{note}</p> : null}
        <footer>
          <span />
          <button className="btn primary" type="button" onClick={onClose}>
            {t("done")}
          </button>
        </footer>
      </div>
    </div>
  );
}

function StudioTop({ title, live, timer }: { title: string; live: boolean; timer: string }) {
  const { t } = useI18n();
  return (
    <header className="top">
      <a className="brand" href="/" aria-label={t("brandHome")}>
        <span className="mark" aria-hidden="true" />
        <span className="slash">/</span>
        <span className="title">{title}</span>
      </a>
      <div className="spacer" />
      <LanguageSwitcher tone="dark" />
      <div className={`status${live ? " on" : ""}`}>
        <span className="dot" />
        {live ? (
          <>
            {t("liveLive")} {timer ? <span className="mono">{timer}</span> : null}
          </>
        ) : (
          t("liveNotLive")
        )}
      </div>
    </header>
  );
}

function ChatPanel({
  studio,
  isHost,
  chatDraft,
  onDraft,
  onChat,
  onPin,
}: {
  studio: PublicStudio;
  isHost: boolean;
  chatDraft: string;
  onDraft: (value: string) => void;
  onChat: (e: FormEvent<HTMLFormElement>) => void;
  onPin: (id: string | null) => void;
}) {
  const { t, formatDateTime } = useI18n();
  const [filter, setFilter] = useState<ChatFilter>("all");
  const visible = studio.chat.filter((m) => {
    if (filter === "alerts") return Boolean(m.alert);
    if (filter === "chat") return !m.alert;
    return true;
  });
  const empty = visible.length === 0 ? (filter === "alerts" ? t("chatEmptyAlerts") : t("chatEmpty")) : null;
  return (
    <>
      <div className="chat-filter" role="group" aria-label={t("chatFilter")}>
        <button type="button" aria-pressed={filter === "all"} aria-label={t("chatFilterAll")} onClick={() => setFilter("all")}>
          {t("chatFilterAll")}
        </button>
        <button
          type="button"
          aria-pressed={filter === "chat"}
          aria-label={t("chatFilterChat")}
          onClick={() => setFilter("chat")}
        >
          {t("chatFilterChat")}
        </button>
        <button
          type="button"
          aria-pressed={filter === "alerts"}
          aria-label={t("chatFilterAlerts")}
          onClick={() => setFilter("alerts")}
        >
          {t("chatFilterAlerts")}
        </button>
      </div>
      <div className="msgs">
        {empty ? <p className="empty-chat">{empty}</p> : null}
        {visible.map((m) => {
          const pinned = studio.pinnedChat?.id === m.id;
          return (
            <div key={m.id} className={`msg${pinned ? " pinned" : ""}${m.alert ? " alert" : ""}`}>
              <div className="meta">
                <span className="src">{chatSourceLabel(m.source)}</span>
                {m.alert ? <span className="amt">{alertChip(m.alert, t)}</span> : null}
                <time dateTime={new Date(m.at).toISOString()} title={formatDateTime(m.at)}>
                  {m.name}
                </time>
                {isHost && pinned ? (
                  <button type="button" className="pinbtn" aria-label={t("unpinComment")} onClick={() => onPin(null)}>
                    <PinIcon />
                    {t("unpin")}
                  </button>
                ) : isHost ? (
                  <button type="button" className="pinbtn" aria-label={t("pinComment")} onClick={() => onPin(m.id)}>
                    <PinIcon />
                    {t("pin")}
                  </button>
                ) : null}
              </div>
              <span className="body">{m.text}</span>
            </div>
          );
        })}
      </div>
      <form className="compose" onSubmit={onChat}>
        <div className="input-row">
          <input
            name="text"
            aria-label={t("chatStudioLabel")}
            value={chatDraft}
            onChange={(e) => onDraft(e.target.value)}
            placeholder={t("chatPlaceholder")}
          />
          <button type="submit" className="send" aria-label={t("send")}>
            <SendIcon />
          </button>
        </div>
      </form>
    </>
  );
}

const X_CHAT_OPTIONS = [1, 2, 3, 4, 5, 6] as const;

function xChatOptionLabel(option: number, t: Translate): string {
  if (option === 1) return t("xChatOff");
  if (option === 3) return t("xChatVerified");
  if (option === 4) return t("xChatFollows");
  if (option === 5) return t("xChatSubscribers");
  if (option === 6) return t("xChatFollowsOfFollows");
  return t("xChatEveryone");
}

function DestinationsPanel({
  studio,
  isHost,
  xOauth,
  onXDisconnect,
  onXChatOption,
  addRtmp,
  rtmpDraft,
  onDraft,
  onToggleAdd,
  onAdd,
  onToggle,
  onAspect,
  onSaveUrls,
}: {
  studio: PublicStudio;
  isHost: boolean;
  xOauth: boolean;
  onXDisconnect: () => Promise<void>;
  onXChatOption: (chatOption: number) => Promise<void>;
  addRtmp: boolean;
  rtmpDraft: string;
  onDraft: (value: string) => void;
  onToggleAdd: () => void;
  onAdd: () => void;
  onToggle: (id: string) => void;
  onAspect: (id: string, aspect: DestAspect) => void;
  onSaveUrls: (next: PublicDestination[]) => Promise<void>;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState(studio.destinations);
  useEffect(() => {
    setRows(studio.destinations);
  }, [studio.destinations]);

  const landPhase = outputPhase(studio.destinations, "landscape");
  const portPhase = outputPhase(studio.destinations, "portrait");

  return (
    <div className="panel-body">
      <div className="output-row" aria-label={t("destOutputs")}>
        <span className={`output-pill ${landPhase}`}>
          {t("destOutputLandscape")} {outputStatusLabel(t, landPhase)}
        </span>
        <span className={`output-pill ${portPhase}`}>
          {t("destOutputPortrait")} {outputStatusLabel(t, portPhase)}
        </span>
      </div>
      <p className="dest-hint">{t("destAspectHint")}</p>
      {rows.map((d, i) => (
        <div className="dest" key={d.id}>
          <span className="k">{destGlyph(d.kind)}</span>
          <div className="t">
            <b>{d.label}</b>
            <small>
              {d.detail}
              <span className={`dest-status ${d.status ?? "idle"}`}>{destStatusLabel(t, d.status, d.error)}</span>
            </small>
            {isHost ? (
              <AspectToggle
                label={d.label}
                value={destAspectOf(d)}
                onChange={(aspect) => {
                  const next = rows.slice();
                  next[i] = { ...d, aspect };
                  setRows(next);
                  void onAspect(d.id, aspect);
                }}
                t={t}
              />
            ) : null}
            {isHost && xOauth && d.kind === "x" ? (
              d.managed ? (
                <div className="x-account">
                  <p className="hint">{t("xConnected", { name: d.detail.replace(/^@/, "") })}</p>
                  <label>
                    {t("xChatWho")}
                    <select
                      value={d.xChatOption ?? 2}
                      onChange={(e) => void onXChatOption(Number(e.target.value))}
                    >
                      {X_CHAT_OPTIONS.map((option) => (
                        <option key={option} value={option}>
                          {xChatOptionLabel(option, t)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="btn ghost" type="button" onClick={() => void onXDisconnect()}>
                    {t("xDisconnect")}
                  </button>
                </div>
              ) : (
                <a className="btn ghost" href={xConnectPath(studio.id)}>
                  {t("xConnect")}
                </a>
              )
            ) : isHost ? (
              <label>
                {t("destRtmpUrlNamed", { label: d.label })}
                <input
                  value={d.url ?? ""}
                  onChange={(e) => {
                    const next = rows.slice();
                    next[i] = { ...d, url: e.target.value };
                    setRows(next);
                  }}
                />
              </label>
            ) : null}
          </div>
          <button
            type="button"
            className={`sw${d.enabled ? " on" : ""}`}
            disabled={!isHost}
            aria-pressed={d.enabled}
            aria-label={d.enabled ? t("destDisable", { label: d.label }) : t("destEnable", { label: d.label })}
            onClick={() => onToggle(d.id)}
          />
        </div>
      ))}
      {isHost && addRtmp ? (
        <form
          className="dest add-row"
          onSubmit={(e) => {
            e.preventDefault();
            onAdd();
          }}
        >
          <label className="t">
            {t("destRtmpUrl")}
            <input value={rtmpDraft} onChange={(e) => onDraft(e.target.value)} placeholder={t("destRtmpPlaceholder")} />
          </label>
          <button className="btn ghost" type="submit">
            {t("add")}
          </button>
        </form>
      ) : null}
      {isHost ? (
        <div className="panel-actions">
          <button className="add" type="button" onClick={onToggleAdd}>
            {t("destAddRtmp")}
          </button>
          <button className="btn primary" type="button" onClick={() => void onSaveUrls(rows)}>
            {t("save")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function HoldPreview({
  title,
  countdown,
  file,
}: {
  title: string;
  countdown: number | null;
  file?: File;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const kind = file ? holdMediaKind(file) : null;
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <div className="holdov" role="status" aria-label={title}>
      {url && kind === "image" ? <img src={url} alt="" /> : null}
      {url && kind === "video" ? <video src={url} autoPlay loop muted playsInline /> : null}
      <b>{title}</b>
      {countdown !== null ? <span className="count">{formatCountdown(countdown)}</span> : null}
    </div>
  );
}

function HoldScreenPanel({
  studio,
  files,
  busy,
  onToggle,
  onSave,
  onFile,
}: {
  studio: PublicStudio;
  files: Partial<Record<HoldScreenKind, File>>;
  busy: boolean;
  onToggle: (kind: HoldScreenKind) => void;
  onSave: (patch: {
    kind: HoldScreenKind;
    title?: string;
    countdownTo?: number | null;
    autoSwitch?: boolean;
    saveOnly?: boolean;
  }) => void;
  onFile: (kind: HoldScreenKind, file: File | undefined) => void;
}) {
  const { t } = useI18n();
  const screens = studio.holdScreens ?? defaultHoldScreens();
  const [kind, setKind] = useState<HoldScreenKind>(screens.active ?? "starting");
  const [title, setTitle] = useState(screens.titles[kind]);
  const [countdown, setCountdown] = useState(screens.countdownTo ? toDatetimeLocalValue(screens.countdownTo) : "");
  const [autoSwitch, setAutoSwitch] = useState(screens.autoSwitch);

  useEffect(() => {
    setTitle(screens.titles[kind]);
  }, [kind, screens.titles.starting, screens.titles.brb, screens.titles.thanks]);

  useEffect(() => {
    setCountdown(screens.countdownTo ? toDatetimeLocalValue(screens.countdownTo) : "");
    setAutoSwitch(screens.autoSwitch);
  }, [screens.countdownTo, screens.autoSwitch]);

  const file = files[kind];
  const active = screens.active === kind;

  return (
    <form
      className="panel-body stack"
      onSubmit={(e) => {
        e.preventDefault();
        const countdownTo =
          kind === "starting" && countdown ? new Date(countdown).getTime() : kind === "starting" ? null : undefined;
        if (kind === "starting" && countdown && Number.isNaN(countdownTo)) return;
        onSave({
          kind,
          title,
          countdownTo: kind === "starting" ? countdownTo ?? null : undefined,
          autoSwitch: kind === "starting" ? autoSwitch : undefined,
          saveOnly: true,
        });
      }}
    >
      <div className="hold-seg" role="group" aria-label={t("holdScreens")}>
        {HOLD_SCREEN_KINDS.map((id) => (
          <button
            key={id}
            type="button"
            className={kind === id ? "on" : undefined}
            aria-pressed={kind === id}
            onClick={() => setKind(id)}
          >
            {id === "starting" ? t("holdStarting") : id === "brb" ? t("holdBrb") : t("holdThanks")}
          </button>
        ))}
      </div>
      <label>
        {t("holdTitle")}
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={40} />
      </label>
      <div className="hold-file">
        <span>{t("holdBackground")}</span>
        <p className="hint">{t("holdBackgroundHint")}</p>
        <input
          className="sr-only"
          id={`hold-file-${kind}`}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,.jpg,.jpeg,.png,.webp,.gif,.mp4,.webm"
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = "";
            onFile(kind, picked);
          }}
        />
        <div className="panel-actions">
          <button className="btn ghost" type="button" disabled={busy} onClick={() => document.getElementById(`hold-file-${kind}`)?.click()}>
            {t("holdChooseFile")}
          </button>
          {file ? (
            <button className="btn quiet" type="button" onClick={() => onFile(kind, undefined)}>
              {t("holdClearFile")}
            </button>
          ) : null}
        </div>
        <p className="hint">{file ? file.name : t("holdNoFile")}</p>
      </div>
      {kind === "starting" ? (
        <>
          <label>
            {t("holdCountdown")}
            <input type="datetime-local" value={countdown} onChange={(e) => setCountdown(e.target.value)} />
          </label>
          <p className="hint">{t("holdCountdownHint")}</p>
          <div className="dest">
            <div className="t">
              <b>{t("holdAutoSwitch")}</b>
              <small>{t("holdAutoSwitchLead")}</small>
            </div>
            <button
              type="button"
              className={`sw${autoSwitch ? " on" : ""}`}
              aria-pressed={autoSwitch}
              onClick={() => setAutoSwitch((v) => !v)}
            />
          </div>
        </>
      ) : null}
      <div className="panel-actions">
        <button className="btn primary" type="submit">
          {t("save")}
        </button>
        <button className="btn ghost" type="button" onClick={() => onToggle(kind)}>
          {active ? t("holdOff") : t("holdOn")}
        </button>
      </div>
    </form>
  );
}

function LowerThirdPanel({
  studio,
  onSave,
}: {
  studio: PublicStudio;
  onSave: (bannerTitle: string, bannerSubtitle: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [bannerTitle, setBannerTitle] = useState(studio.bannerTitle);
  const [bannerSubtitle, setBannerSubtitle] = useState(studio.bannerSubtitle);
  return (
    <form
      className="panel-body stack"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave(bannerTitle, bannerSubtitle);
      }}
    >
      <label>
        {t("lowerThird")}
        <input value={bannerTitle} onChange={(e) => setBannerTitle(e.target.value)} />
      </label>
      <label>
        {t("lowerThirdDetail")}
        <input value={bannerSubtitle} onChange={(e) => setBannerSubtitle(e.target.value)} />
      </label>
      <button className="btn primary" type="submit">
        {t("save")}
      </button>
    </form>
  );
}

function PollPanel({
  studio,
  studioId,
  shot,
  onError,
  onStudio,
}: {
  studio: PublicStudio;
  studioId: string;
  shot: boolean;
  onError: (msg: string) => void;
  onStudio: (next: PublicStudio) => void;
}) {
  const { t } = useI18n();
  const current = studio.poll ?? null;
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [past, setPast] = useState<PublicPoll[]>([]);
  const [busy, setBusy] = useState(false);
  const composing = !current || current.status === "closed";

  useEffect(() => {
    if (shot) return;
    let cancelled = false;
    listPolls(studioId)
      .then((data) => {
        if (!cancelled) setPast(data.polls.filter((p) => p.id !== current?.id));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [studioId, shot, current?.id, current?.status, current?.total, current?.showOnStream]);

  async function run(task: () => Promise<PublicStudio>) {
    setBusy(true);
    try {
      onStudio(await task());
    } catch (err) {
      onError(err instanceof Error ? err.message : t("errPoll"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel-body stack">
      {current ? (
        <div className="poll-live">
          <div className="t">
            <b>{current.question}</b>
            <small>
              {current.status === "open" ? t("pollOpen") : t("pollClosed")}
              {" · "}
              {t("pollVotes", { n: current.total })}
            </small>
          </div>
          {current.options.map((opt, i) => {
            const share = current.total > 0 ? opt.votes / current.total : 0;
            return (
              <div key={`${current.id}-${i}`} className="poll-live-row">
                <span>
                  {i + 1}. {opt.label}
                </span>
                <span className="poll-bar" aria-hidden="true">
                  <span style={{ width: `${Math.round(share * 100)}%` }} />
                </span>
                <span>
                  {opt.votes} · {Math.round(share * 100)}%
                </span>
              </div>
            );
          })}
          <p className="poll-hint">{t("pollVoteHint")}</p>
          <div className="dest">
            <div className="t">
              <b>{t("pollShow")}</b>
              <small>{t("pollShowLead")}</small>
            </div>
            <button
              type="button"
              className={`sw${current.showOnStream ? " on" : ""}`}
              aria-pressed={current.showOnStream}
              aria-label={current.showOnStream ? t("pollShowOff") : t("pollShowOn")}
              disabled={busy}
              onClick={() => {
                if (shot) {
                  onStudio({ ...studio, poll: { ...current, showOnStream: !current.showOnStream } });
                  return;
                }
                void run(() => updatePoll(studioId, current.id, { show: !current.showOnStream }));
              }}
            />
          </div>
          {current.status === "open" ? (
            <button
              className="btn ghost"
              type="button"
              disabled={busy}
              onClick={() => {
                if (shot) {
                  onStudio({ ...studio, poll: { ...current, status: "closed", endedAt: Date.now() } });
                  return;
                }
                void run(() => updatePoll(studioId, current.id, { end: true }));
              }}
            >
              {t("pollEnd")}
            </button>
          ) : (
            <a className="btn ghost rec-dl" href={pollCsvPath(studioId, current.id)}>
              {t("pollCsv")}
            </a>
          )}
        </div>
      ) : (
        <p className="empty-chat">{t("pollEmpty")}</p>
      )}
      {composing ? (
        <form
          className="poll-form"
          onSubmit={(e) => {
            e.preventDefault();
            const labels = options.map((o) => o.trim()).filter(Boolean);
            if (shot) {
              onStudio({
                ...studio,
                poll: {
                  id: "shot-poll",
                  question: question.trim() || t("pollQuestion"),
                  options: labels.map((label) => ({ label, votes: 0 })),
                  status: "open",
                  showOnStream: false,
                  startedAt: Date.now(),
                  endedAt: null,
                  total: 0,
                },
              });
              return;
            }
            void run(() => createPoll(studioId, { question: question.trim(), options: labels }));
          }}
        >
          <label>
            {t("pollQuestion")}
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t("pollQuestionPlaceholder")}
              maxLength={120}
            />
          </label>
          {options.map((opt, i) => (
            <label key={i}>
              {t("pollOptionN", { n: i + 1 })}
              <span className="poll-opt">
                <input value={opt} onChange={(e) => setOptions((prev) => prev.map((row, j) => (j === i ? e.target.value : row)))} maxLength={48} />
                {options.length > 2 ? (
                  <button
                    type="button"
                    className="btn quiet"
                    aria-label={t("pollRemoveOption")}
                    onClick={() => setOptions((prev) => prev.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            </label>
          ))}
          {options.length < 5 ? (
            <button type="button" className="btn quiet" onClick={() => setOptions((prev) => [...prev, ""])}>
              {t("pollAddOption")}
            </button>
          ) : null}
          <button className="btn primary" type="submit" disabled={busy}>
            {current ? t("pollNew") : t("pollStart")}
          </button>
        </form>
      ) : null}
      {past.length ? (
        <div className="poll-past">
          <span className="lbl">{t("pollPast")}</span>
          {past.map((row) => (
            <div key={row.id} className="rec-row">
              <div className="t">
                <b>{row.question}</b>
                <small>{t("pollVotes", { n: row.total })}</small>
              </div>
              <a className="btn ghost rec-dl" href={pollCsvPath(studioId, row.id)}>
                {t("pollCsv")}
              </a>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function RecordingsPanel({ studioId }: { studioId: string }) {
  const { t, formatDateTime } = useI18n();
  const [data, setData] = useState<RecordingList | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      listRecordings(studioId)
        .then((next) => {
          if (!cancelled) setData(next);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [studioId]);

  const tracks = [...(data?.tracks ?? [])].sort((a, b) => b.startedAt - a.startedAt);
  const polls = data?.polls ?? [];
  const empty = !data?.mixed && !data?.captions && tracks.length === 0 && polls.length === 0;

  return (
    <div className="panel-body stack rec-list">
      {empty ? <p className="empty-chat">{t("isoEmpty")}</p> : null}
      {data?.captions ? (
        <div className="rec-row">
          <div className="t">
            <b>{t("captionsFile")}</b>
            <small>{t("captionsFileHint", { n: data.captions.cues })}</small>
          </div>
          <a className="btn ghost rec-dl" href={captionsDownloadPath(studioId)}>
            {t("isoDownload")}
          </a>
        </div>
      ) : null}
      {polls.map((row) => (
        <div key={row.id} className="rec-row">
          <div className="t">
            <b>{row.question}</b>
            <small>{t("pollVotes", { n: row.total })}</small>
          </div>
          <a className="btn ghost rec-dl" href={pollCsvPath(studioId, row.id)}>
            {t("pollCsv")}
          </a>
        </div>
      ))}
      {data?.mixed?.filename ? (
        <div className="rec-row">
          <div className="t">
            <b>{t("isoMixed")}</b>
            <small>{t("isoMixedHint", { path: data.mixed.filename })}</small>
          </div>
        </div>
      ) : null}
      {tracks.map((track) => (
        <IsoTrackRow key={track.id} studioId={studioId} track={track} t={t} formatDateTime={formatDateTime} />
      ))}
    </div>
  );
}

function IsoTrackRow({
  studioId,
  track,
  t,
  formatDateTime,
}: {
  studioId: string;
  track: IsoTrack;
  t: Translate;
  formatDateTime: (value: number | Date) => string;
}) {
  const kind = track.kind === "screen" ? t("isoKindScreen") : t("isoKindCamera");
  const mb = Math.max(0.1, Math.round((track.bytes / (1024 * 1024)) * 10) / 10);
  return (
    <div className="rec-row">
      <div className="t">
        <b>{t("isoTrackLine", { name: track.name, kind })}</b>
        <small>
          {formatDateTime(track.startedAt)}
          {" · "}
          {t("isoSizeMb", { n: mb })}
          {track.complete ? "" : ` · ${t("isoIncomplete")}`}
        </small>
      </div>
      {track.chunks > 0 ? (
        <a className="btn ghost rec-dl" href={isoDownloadPath(studioId, track.id)}>
          {t("isoDownload")}
        </a>
      ) : null}
    </div>
  );
}

function SettingsPanel({
  studioId,
  studio,
  canInvite,
  onTitle,
  onCaptions,
}: {
  studioId: string;
  studio: PublicStudio;
  canInvite: boolean;
  onTitle: (title: string) => Promise<void>;
  onCaptions: (patch: { on?: boolean; burn?: boolean }) => Promise<void>;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState(studio.title);
  const [inviteEmail, setInviteEmail] = useState("");
  const [members, setMembers] = useState<StudioMember[]>([]);
  const [pending, setPending] = useState<{ email: string }[]>([]);
  const [inviteNote, setInviteNote] = useState("");

  useEffect(() => {
    if (!canInvite) return;
    listCohosts(studioId)
      .then((data) => {
        setMembers(data.members);
        setPending(data.pending);
      })
      .catch(() => undefined);
  }, [studioId, canInvite]);

  async function onInvite(e: FormEvent) {
    e.preventDefault();
    setInviteNote("");
    try {
      await inviteCohost(studioId, inviteEmail);
      setInviteEmail("");
      setInviteNote(t("inviteSent"));
      const data = await listCohosts(studioId);
      setMembers(data.members);
      setPending(data.pending);
    } catch (err) {
      setInviteNote(err instanceof Error ? err.message : t("inviteFailed"));
    }
  }

  return (
    <div className="panel-body stack">
      <div className="lang-field">
        <span>{t("language")}</span>
        <LanguageSwitcher tone="dark" />
      </div>
      <label>
        {t("settingsTitle")}
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <button className="btn primary" type="button" onClick={() => void onTitle(title)}>
        {t("save")}
      </button>
      {captionsReady() ? (
        <>
          <div className="dest">
            <div className="t">
              <b>{t("captions")}</b>
              <small>{t("captionsLead")}</small>
            </div>
            <button
              type="button"
              className={`sw${studio.captions.on ? " on" : ""}`}
              aria-pressed={studio.captions.on}
              aria-label={studio.captions.on ? t("captionsOff") : t("captionsOn")}
              onClick={() => void onCaptions({ on: !studio.captions.on })}
            />
          </div>
          {studio.captions.on ? (
            <div className="dest">
              <div className="t">
                <b>{t("captionsBurn")}</b>
                <small>{t("captionsBurnLead")}</small>
              </div>
              <button
                type="button"
                className={`sw${studio.captions.burn ? " on" : ""}`}
                aria-pressed={studio.captions.burn}
                aria-label={studio.captions.burn ? t("captionsBurnOff") : t("captionsBurnOn")}
                onClick={() => void onCaptions({ burn: !studio.captions.burn })}
              />
            </div>
          ) : null}
        </>
      ) : null}
      {canInvite ? (
        <form className="cohost-form" onSubmit={onInvite}>
          <label>
            {t("inviteCohost")}
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder={t("invitePlaceholder")}
            />
          </label>
          <button className="btn ghost" type="submit">
            {t("invite")}
          </button>
          {inviteNote ? <p className="sent-note">{inviteNote}</p> : null}
          <ul className="cohost-list">
            {members.map((m) => (
              <li key={m.accountId}>
                {t("memberLine", { name: m.name, role: m.role === "owner" ? t("roleOwner") : t("roleCohost") })}
              </li>
            ))}
            {pending.map((p) => (
              <li key={p.email}>{t("pendingLine", { email: p.email })}</li>
            ))}
          </ul>
        </form>
      ) : null}
    </div>
  );
}

function panelLabel(panel: PanelId, t: Translate): string {
  if (panel === "lower-third") return t("panelLowerThird");
  if (panel === "destinations") return t("panelDestinations");
  if (panel === "settings") return t("panelSettings");
  if (panel === "recordings") return t("panelRecordings");
  if (panel === "polls") return t("panelPolls");
  if (panel === "screens") return t("panelScreens");
  return t("panelChat");
}

function panelTitle(panel: PanelId, t: Translate): string {
  return panelLabel(panel, t);
}

function chatSourceLabel(source: string): string {
  if (source === "studio") return "IN";
  if (source === "youtube") return "YT";
  if (source === "twitch") return "TW";
  if (source === "kick") return "KI";
  if (source === "linkedin") return "in";
  if (source === "x") return "X";
  return source.slice(0, 2).toUpperCase();
}

function programClass(layout: LayoutId, n: number): string {
  if (layout === "solo") return "solo";
  if (layout === "screen") return "screen";
  if (n <= 2) return "side";
  if (n <= 4) return "grid4";
  return "grid6";
}

function visibleStage<T>(layout: LayoutId, people: T[]): T[] {
  if (layout === "solo") return people.slice(0, 1);
  return people.slice(0, 6);
}

function mergeStudio(
  prev: StudioView | null,
  next: PublicStudio,
  viewerRole: StudioView["viewerRole"],
): StudioView {
  const merged: StudioView = { ...next, viewerRole };
  if (!prev) return merged;
  return {
    ...merged,
    destinations: next.destinations.map((d) => {
      const old = prev.destinations.find((x) => x.id === d.id);
      return { ...d, url: d.url || old?.url };
    }),
  };
}

function localIsoStreams(
  room: Room,
  originalVideo: MediaStreamTrack | null,
  originalAudio: MediaStreamTrack | null,
): { camera: MediaStream | null; screen: MediaStream | null } {
  const camera = new MediaStream();
  const video =
    originalVideo ?? room.localParticipant.getTrackPublication(Track.Source.Camera)?.track?.mediaStreamTrack ?? null;
  // Talkback is a named clone; ISO records this program mic only.
  const audio =
    originalAudio ?? room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack ?? null;
  if (video && video.readyState === "live") camera.addTrack(video);
  if (audio && audio.readyState === "live") camera.addTrack(audio);
  const screen = new MediaStream();
  const share = room.localParticipant.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack ?? null;
  const shareAudio =
    room.localParticipant.getTrackPublication(Track.Source.ScreenShareAudio)?.track?.mediaStreamTrack ?? null;
  if (share && share.readyState === "live") screen.addTrack(share);
  if (shareAudio && shareAudio.readyState === "live") screen.addTrack(shareAudio);
  return {
    camera: camera.getTracks().length ? camera : null,
    screen: screen.getTracks().length ? screen : null,
  };
}

function ChatIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function RadioIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M16.247 7.761a6 6 0 0 1 0 8.478" />
      <path d="M19.075 4.933a10 10 0 0 1 0 14.134" />
      <path d="M4.925 19.067a10 10 0 0 1 0-14.134" />
      <path d="M7.753 16.239a6 6 0 0 1 0-8.478" />
      <circle cx="12" cy="12" r="2" />
    </svg>
  );
}

function TypeIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M12 4v16" />
      <path d="M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2" />
      <path d="M9 20h6" />
    </svg>
  );
}

function ScreensIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
    </svg>
  );
}

function PollIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M4 19V9" />
      <path d="M10 19V5" />
      <path d="M16 19v-7" />
      <path d="M22 19H2" />
    </svg>
  );
}

function RecordingsIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <rect x="3" y="5" width="18" height="14" rx="2" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M14 17H5" />
      <path d="M19 7h-9" />
      <circle cx="17" cy="17" r="3" />
      <circle cx="7" cy="7" r="3" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </svg>
  );
}

