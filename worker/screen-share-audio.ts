import type { ScreenShareAudio } from "./types";

export const DEFAULT_SCREEN_SHARE_AUDIO: ScreenShareAudio = { volume: 1, muted: false };

export function screenShareAudioOf(value: ScreenShareAudio | null | undefined): ScreenShareAudio {
  if (!value) return { ...DEFAULT_SCREEN_SHARE_AUDIO };
  return {
    volume: clampVolume(value.volume),
    muted: Boolean(value.muted),
  };
}

export function screenShareGain(volume: number, muted: boolean): number {
  return muted ? 0 : clampVolume(volume);
}

export function parseScreenShareAudio(
  body: Record<string, unknown>,
  current: ScreenShareAudio,
): ScreenShareAudio | null {
  const next = screenShareAudioOf(current);
  let touched = false;
  if ("volume" in body) {
    if (typeof body.volume !== "number" || !Number.isFinite(body.volume)) return null;
    next.volume = clampVolume(body.volume);
    touched = true;
  }
  if ("muted" in body) {
    if (typeof body.muted !== "boolean") return null;
    next.muted = body.muted;
    touched = true;
  }
  return touched ? next : null;
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.min(1, Math.max(0, volume));
}
