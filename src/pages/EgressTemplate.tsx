import { useEffect, useRef } from "react";
import { RemoteTrackPublication, Room, RoomEvent, Track, type TrackPublication } from "livekit-client";
import { pickComposeBackend, VERT_H, VERT_W } from "../lib/compositor";
import { startProgramCompose, type ProgramCompose } from "../lib/program-compose";
import { getStudio, sendEgressBeat } from "../lib/api";
import { startLiveProgramBuffer } from "../lib/live-program-buffer";
import { isTalkbackName } from "../lib/talkback";
import {
  holdScreenView,
  isHoldMediaName,
  shouldAttachProgramAudio,
  shouldComposeVideoTrack,
} from "../../worker/hold-screen";
import { CaptionTracker } from "../lib/caption-overlay";
import { egressLayoutMode, isPortraitLayout, shouldWriteLiveBuffer } from "../lib/egress-layout";
import { composePinFrom } from "../../worker/chat-alert";
import { HEARTBEAT_BEAT_MS } from "../../worker/egress";
import { applyScreenShareMix } from "../lib/screen-share-audio";
import { screenShareAudioOf } from "../../worker/screen-share-audio";
import type { LayoutMode } from "../lib/wasm";

/**
 * Headless compositor. LiveKit Egress Chrome loads this URL and waits for
 * console.log("START_RECORDING") before capturing the tab to RTMP + file.
 *
 * Audio tracks are attached unmuted so tab capture includes program sound,
 * including ScreenShareAudio (tab/system audio, published with voice processing off).
 * Host volume/mute for ScreenShareAudio is applied here so the mix is not trusted
 * to the sharer's browser. Video is composed on a Worker + OffscreenCanvas when
 * the browser allows it. A hold screen drops camera/mic from this tab mix without
 * unpublishing the room.
 */
export function EgressTemplate() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const q = new URLSearchParams(location.search);
    const url = q.get("url");
    const token = q.get("token");
    const initialLayout = (q.get("layout") || "grid").toLowerCase();
    const portrait = isPortraitLayout(initialLayout);
    const writesLiveBuffer = shouldWriteLiveBuffer(initialLayout);
    const layout: LayoutMode = egressLayoutMode(initialLayout);
    const outW = portrait ? VERT_W : 1280;
    const outH = portrait ? VERT_H : 720;
    canvas.width = outW;
    canvas.height = outH;
    const backend = pickComposeBackend();
    const room = new Room({ adaptiveStream: false, dynacast: false });
    const audios: HTMLMediaElement[] = [];
    const videoEls: HTMLVideoElement[] = [];
    const composed = new Set<string>();
    let compose: ProgramCompose | null = null;
    let liveBuffer: { stop: () => void; addAudio: (el: HTMLMediaElement) => void } | null = null;
    let cancelled = false;
    let holdActive = false;
    let shareMix = screenShareAudioOf(null);

    const trackId = (track: Track) => track.sid ?? track.mediaStreamTrack.id;

    const applyShareMixToAttached = () => {
      for (const participant of [room.localParticipant, ...room.remoteParticipants.values()]) {
        for (const pub of participant.trackPublications.values()) {
          if (pub.kind !== Track.Kind.Audio) continue;
          const track = pub.track;
          if (!track) continue;
          for (const el of track.attachedElements) applyScreenShareMix(el, pub.source, shareMix);
        }
      }
    };

    const attachAudio = (track: Track) => {
      if (track.attachedElements.length) {
        applyScreenShareMix(track.attachedElements[0], track.source, shareMix);
        return;
      }
      const el = track.attach() as HTMLMediaElement;
      el.autoplay = true;
      el.muted = false;
      (el as HTMLAudioElement).volume = 1;
      applyScreenShareMix(el, track.source, shareMix);
      el.style.position = "absolute";
      el.style.width = "0";
      el.style.height = "0";
      el.style.opacity = "0";
      document.body.appendChild(el);
      audios.push(el);
      liveBuffer?.addAudio(el);
      void el.play().catch(() => undefined);
    };

    const detachAudio = (track: Track) => {
      track.detach().forEach((el) => {
        (el as HTMLMediaElement).muted = true;
        (el as HTMLAudioElement).volume = 0;
        el.remove();
      });
    };

    const attachVideo = (track: Track, trackName?: string) => {
      if (!compose) return;
      const id = trackId(track);
      if (composed.has(id)) return;
      const role = isHoldMediaName(trackName) ? "hold" : track.source === Track.Source.ScreenShare ? "main" : "cam";
      if (compose.thread === "worker") {
        compose.addSource(id, track.mediaStreamTrack, role);
        composed.add(id);
        return;
      }
      const el = track.attach() as HTMLVideoElement;
      el.autoplay = true;
      el.playsInline = true;
      el.muted = true;
      el.width = 640;
      el.height = 360;
      el.style.position = "absolute";
      el.style.left = "-9999px";
      document.body.appendChild(el);
      videoEls.push(el);
      compose.addSource(id, el, role);
      composed.add(id);
    };

    const detachVideo = (track: Track) => {
      const id = trackId(track);
      if (composed.has(id)) {
        compose?.removeSource(id);
        composed.delete(id);
      }
      track.detach().forEach((el) => el.remove());
    };

    const syncPub = (pub: TrackPublication) => {
      const remote = pub instanceof RemoteTrackPublication ? pub : null;
      if (isTalkbackName(pub.trackName)) {
        remote?.setSubscribed(false);
        return;
      }
      const name = pub.trackName;
      if (pub.kind === Track.Kind.Audio) {
        const want = shouldAttachProgramAudio({ holdActive, kind: "audio", name });
        remote?.setSubscribed(want);
        const track = pub.track;
        if (!track) return;
        if (want) attachAudio(track);
        else detachAudio(track);
        return;
      }
      if (pub.kind !== Track.Kind.Video) return;
      const want = shouldComposeVideoTrack({ holdActive, kind: "video", name });
      remote?.setSubscribed(want);
      const track = pub.track;
      if (!track) return;
      if (want) attachVideo(track, name);
      else detachVideo(track);
    };

    const syncAll = () => {
      for (const participant of [room.localParticipant, ...room.remoteParticipants.values()]) {
        for (const pub of participant.trackPublications.values()) syncPub(pub);
      }
    };

    const attach = (track: Track, trackName?: string) => {
      if (!compose) return;
      if (track.kind === Track.Kind.Audio) {
        if (!shouldAttachProgramAudio({ holdActive, kind: "audio", name: trackName })) return;
        attachAudio(track);
        return;
      }
      if (track.kind !== Track.Kind.Video) return;
      if (!shouldComposeVideoTrack({ holdActive, kind: "video", name: trackName })) return;
      attachVideo(track, trackName);
    };

    const detach = (track: Track) => {
      detachVideo(track);
      detachAudio(track);
    };

    const fromToken = templateFromToken(token);
    const studioId = fromToken.room;
    const egressId = q.get("egressId") || fromToken.egressId;
    const captions = new CaptionTracker();

    const applyStudio = (s: Awaited<ReturnType<typeof getStudio>>) => {
      const next: LayoutMode = portrait
        ? "portrait"
        : s.layout === "solo" || s.layout === "side" || s.layout === "screen"
          ? s.layout
          : "grid";
      const hold = holdScreenView(s.holdScreens);
      const nextHold = Boolean(hold);
      compose?.setMeta(
        next,
        s.bannerTitle || s.title || "Casthop",
        s.bannerSubtitle || "live",
        s.pinnedChat ? composePinFrom(s.pinnedChat) : null,
        captions.view(s.captions, s.captionLine, Date.now()),
        s.poll?.showOnStream
          ? { question: s.poll.question, options: s.poll.options, total: s.poll.total }
          : null,
        hold ? { kind: hold.kind, title: hold.title, countdownTo: hold.countdownTo } : null,
      );
      shareMix = screenShareAudioOf(s.screenShareAudio);
      applyShareMixToAttached();
      if (nextHold !== holdActive) {
        holdActive = nextHold;
        syncAll();
      }
    };

    const pullMeta = () => {
      if (!studioId) return;
      void getStudio(studioId).then(applyStudio);
      if (token && egressId) void sendEgressBeat(studioId, token, egressId).catch(() => undefined);
    };

    void (async () => {
      compose = await startProgramCompose({
        canvas,
        backend,
        mode: layout,
        title: "Casthop",
        subtitle: "live",
        width: outW,
        height: outH,
      });
      if (cancelled) {
        compose.stop();
        return;
      }
      if (studioId) {
        try {
          applyStudio(await getStudio(studioId));
        } catch {
          /* first meta comes from the interval */
        }
      }
      room.on(RoomEvent.TrackPublished, (pub) => syncPub(pub));
      room.on(RoomEvent.TrackSubscribed, (track, pub) => {
        if (isTalkbackName(pub.trackName)) {
          pub.setSubscribed(false);
          return;
        }
        attach(track, pub.trackName);
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => detach(track));
      const signalReady = () => console.log("START_RECORDING");
      if (url && token) {
        void room.connect(url, token).then(signalReady).then(() => {
          if (!cancelled && studioId && writesLiveBuffer) {
            liveBuffer = startLiveProgramBuffer({ canvas, audios, studioId, token });
          }
        }).catch((err) => {
          console.error("egress template connect", err);
        });
      } else {
        signalReady();
      }
    })();

    const metaTimer = window.setInterval(pullMeta, HEARTBEAT_BEAT_MS);

    return () => {
      cancelled = true;
      window.clearInterval(metaTimer);
      liveBuffer?.stop();
      compose?.stop();
      room.disconnect();
      videoEls.forEach((v) => v.remove());
      audios.forEach((a) => a.remove());
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      width={1280}
      height={720}
      style={{
        margin: 0,
        width: "100vw",
        height: "100vh",
        background: "#0b0b0d",
        display: "block",
      }}
    />
  );
}

function templateFromToken(token: string | null): { room: string | null; egressId: string | null } {
  if (!token) return { room: null, egressId: null };
  try {
    const payload = token.split(".")[1];
    if (!payload) return { room: null, egressId: null };
    const json = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as {
      sub?: unknown;
      video?: { room?: unknown };
    };
    const room = typeof json.video?.room === "string" ? json.video.room : null;
    const egressId = typeof json.sub === "string" && json.sub ? json.sub : null;
    return { room, egressId };
  } catch {
    return { room: null, egressId: null };
  }
}
