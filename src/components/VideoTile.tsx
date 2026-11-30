import { useEffect, useRef, useState } from "react";
import type { Participant, TrackPublication } from "livekit-client";
import { ParticipantEvent, Track } from "livekit-client";
import { useI18n } from "../i18n";
import { TileAudioStatus } from "./AudioMonitor";

// Publications exist before the MediaStreamTrack is subscribed; listen so we attach then.
const VIDEO_EVENTS = [
  ParticipantEvent.TrackSubscribed,
  ParticipantEvent.TrackUnsubscribed,
  ParticipantEvent.TrackPublished,
  ParticipantEvent.TrackUnpublished,
  ParticipantEvent.LocalTrackPublished,
  ParticipantEvent.LocalTrackUnpublished,
  ParticipantEvent.TrackMuted,
  ParticipantEvent.TrackUnmuted,
] as const;

function videoPublication(
  participant: Participant | undefined,
  prefer?: "camera" | "screen",
): TrackPublication | undefined {
  if (!participant) return undefined;
  const cam = participant.getTrackPublication(Track.Source.Camera);
  const screen = participant.getTrackPublication(Track.Source.ScreenShare);
  if (prefer === "camera") return cam;
  if (prefer === "screen") return screen;
  return screen?.track ? screen : cam;
}

export function TalkbackHoldButton({
  label,
  pressed,
  onHold,
  onRelease,
  className,
  children,
}: {
  label: string;
  pressed: boolean;
  onHold: () => void;
  onRelease: () => void;
  className?: string;
  children: string;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        // Real pointers keep capture so release still fires if the cursor leaves the button.
        // Synthesized pointerdown (tests, some AT) has no active pointer id.
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* no capture; pointerup / keyup still end talkback */
        }
        onHold();
      }}
      onPointerUp={onRelease}
      onPointerCancel={onRelease}
      onLostPointerCapture={onRelease}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.repeat) return;
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onHold();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onRelease();
        }
      }}
      onBlur={onRelease}
    >
      {children}
    </button>
  );
}

export function VideoTile({
  participant,
  label,
  local,
  muted,
  tone,
  booth,
  prefer,
  talkback,
  onHover,
  monitor,
}: {
  participant?: Participant;
  label: string;
  local?: boolean;
  muted?: boolean;
  tone?: "cam1" | "cam2" | "cam3";
  booth?: boolean;
  prefer?: "camera" | "screen";
  talkback?: { pressed: boolean; label: string; text: string; onHold: () => void; onRelease: () => void };
  onHover?: (inside: boolean) => void;
  monitor?: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLVideoElement>(null);
  const [tile, setTile] = useState({ hasVideo: false, micOff: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let attached: TrackPublication["track"];

    const sync = () => {
      const pub = videoPublication(participant, prefer);
      const track = pub?.track;
      if (attached !== track) {
        attached?.detach(el);
        attached = track;
        if (track) track.attach(el);
        else el.srcObject = null;
      }
      setTile({
        hasVideo: Boolean(track && !pub?.isMuted),
        micOff: Boolean(participant && !participant.isMicrophoneEnabled),
      });
    };

    sync();
    if (!participant) {
      return () => {
        attached?.detach(el);
        el.srcObject = null;
      };
    }

    for (const ev of VIDEO_EVENTS) participant.on(ev, sync);
    return () => {
      for (const ev of VIDEO_EVENTS) participant.off(ev, sync);
      attached?.detach(el);
      el.srcObject = null;
    };
  }, [participant, prefer]);

  return (
    <div
      className={["tile", tone, booth ? "booth" : ""].filter(Boolean).join(" ")}
      onPointerEnter={() => onHover?.(true)}
      onPointerLeave={() => onHover?.(false)}
    >
      <video ref={ref} autoPlay playsInline muted={local || muted} aria-label={label} />
      {!tile.hasVideo && booth ? (
        <div className="person" aria-hidden="true">
          <div className="head" />
          <div className="body" />
        </div>
      ) : null}
      {!tile.hasVideo && !booth ? (
        <div className="silhouette" aria-hidden="true">
          <svg viewBox="0 0 80 80">
            <circle cx="40" cy="30" r="16" />
            <ellipse cx="40" cy="72" rx="28" ry="22" />
          </svg>
        </div>
      ) : null}
      <span className={booth ? "name" : "tag"}>{label}</span>
      {talkback ? (
        <TalkbackHoldButton
          className="talkback-btn"
          label={talkback.label}
          pressed={talkback.pressed}
          onHold={talkback.onHold}
          onRelease={talkback.onRelease}
        >
          {talkback.text}
        </TalkbackHoldButton>
      ) : null}
      {booth && tile.micOff ? (
        <span className="muted" title={t("micOff")}>
          <svg className="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 19v3" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <rect x="9" y="2" width="6" height="13" rx="3" />
            <path d="m2 2 20 20" />
          </svg>
          <span className="sr-only">{t("micOff")}</span>
        </span>
      ) : null}
      {monitor ? <TileAudioStatus participant={participant} name={label} /> : null}
    </div>
  );
}

export function MediaTile({ video, label }: { video: HTMLVideoElement; label: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = host.current;
    if (!box) return;
    video.playsInline = true;
    video.muted = false;
    video.style.position = "static";
    video.style.left = "auto";
    box.insertBefore(video, box.firstChild);
    return () => {
      video.remove();
    };
  }, [video]);
  return (
    <div className="tile booth cam1 media" ref={host}>
      <span className="name">{label}</span>
    </div>
  );
}

export function LocalPreview({ stream, label }: { stream: MediaStream | null; label?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <div className="tile">
      <video ref={ref} autoPlay playsInline muted />
      {!stream && (
        <div className="silhouette" aria-hidden="true">
          <svg viewBox="0 0 80 80">
            <circle cx="40" cy="30" r="16" />
            <ellipse cx="40" cy="72" rx="28" ry="22" />
          </svg>
        </div>
      )}
      {label ? <span className="tag">{label}</span> : null}
    </div>
  );
}
