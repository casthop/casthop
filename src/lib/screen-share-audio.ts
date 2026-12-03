import { Track } from "livekit-client";
import { screenShareGain } from "../../worker/screen-share-audio";
import type { ScreenShareAudio } from "../../worker/types";

export { screenShareAudioOf, screenShareGain, DEFAULT_SCREEN_SHARE_AUDIO } from "../../worker/screen-share-audio";

/** Tab/system audio is not a voice. Keep AEC/NS/AGC off the published track. */
export const SCREEN_SHARE_AUDIO_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  voiceIsolation: false,
  // Exclude the sharer's mic from system audio so it is not captured twice.
  restrictOwnAudio: true,
} as const;

export const SCREEN_SHARE_CAPTURE = {
  audio: SCREEN_SHARE_AUDIO_CONSTRAINTS,
  systemAudio: "include" as const,
};

/** DTX is for speech; shared video/game audio should not gap. */
export const SCREEN_SHARE_AUDIO_PUBLISH = {
  dtx: false,
  red: false,
} as const;

export function markProgramAudio(track: MediaStreamTrack): void {
  try {
    track.contentHint = "music";
  } catch {
    /* contentHint is optional */
  }
}

export type ScreenShareGainHandle = {
  rawId: string;
  outId: string;
  setGain: (volume: number, muted: boolean) => void;
  close: () => void;
};

/** Sharer-side tap. Mix is also applied in the compositor so mute is not trusted to this client. */
export function tapScreenShareGain(
  raw: MediaStreamTrack,
  initialGain: number,
): { track: MediaStreamTrack; handle: ScreenShareGainHandle } {
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(new MediaStream([raw]));
  const gain = ctx.createGain();
  gain.gain.value = initialGain;
  const dest = ctx.createMediaStreamDestination();
  src.connect(gain).connect(dest);
  if (ctx.state === "suspended") void ctx.resume();
  const track = dest.stream.getAudioTracks()[0];
  if (!track) {
    src.disconnect();
    gain.disconnect();
    void ctx.close();
    throw new Error("screen share audio tap failed");
  }
  markProgramAudio(track);
  return {
    track,
    handle: {
      rawId: raw.id,
      outId: track.id,
      setGain(volume, muted) {
        gain.gain.value = screenShareGain(volume, muted);
      },
      close() {
        try {
          src.disconnect();
        } catch {
          /* already gone */
        }
        try {
          gain.disconnect();
        } catch {
          /* already gone */
        }
        void ctx.close();
      },
    },
  };
}

/** Program/studio playback. ScreenShareAudio uses the host mix; other audio stays at unity. */
export function applyScreenShareMix(
  el: HTMLMediaElement,
  source: Track.Source | string,
  mix: ScreenShareAudio,
): void {
  const audio = el as HTMLAudioElement;
  if (source === Track.Source.ScreenShareAudio) {
    audio.volume = screenShareGain(mix.volume, mix.muted);
    audio.muted = mix.muted;
    return;
  }
  audio.volume = 1;
  audio.muted = false;
}
