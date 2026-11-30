/** LiveKit already reports 0–1 levels and connection quality. Studio UI only. */

export type MicAlertKind = "ended" | "silent" | "clipping";

export type MicSample = {
  now: number;
  unmuted: boolean;
  hasLiveTrack: boolean;
  audioLevel: number;
};

export type MicWatchState = {
  seenLiveTrack: boolean;
  lastSoundAt: number | null;
  unmutedAt: number | null;
  clippingSince: number | null;
};

export const SILENCE_MS = 3500;
export const CLIP_MS = 800;
export const SILENCE_LEVEL = 0.015;
export const CLIP_LEVEL = 0.92;
export const METER_UI_MS = 80;
export const WATCH_TICK_MS = 80;

export function emptyMicWatch(): MicWatchState {
  return { seenLiveTrack: false, lastSoundAt: null, unmutedAt: null, clippingSince: null };
}

export function tickMicWatch(prev: MicWatchState, sample: MicSample): { watch: MicWatchState; alert: MicAlertKind | null } {
  const seenLiveTrack = prev.seenLiveTrack || sample.hasLiveTrack;
  if (!sample.unmuted) {
    return {
      watch: { seenLiveTrack, lastSoundAt: null, unmutedAt: null, clippingSince: null },
      alert: null,
    };
  }
  if (!sample.hasLiveTrack) {
    return {
      watch: { seenLiveTrack, lastSoundAt: null, unmutedAt: null, clippingSince: null },
      alert: seenLiveTrack ? "ended" : null,
    };
  }
  const unmutedAt = prev.unmutedAt ?? sample.now;
  const heard = sample.audioLevel >= SILENCE_LEVEL;
  const lastSoundAt = heard ? sample.now : prev.lastSoundAt;
  const clippingSince = sample.audioLevel >= CLIP_LEVEL ? (prev.clippingSince ?? sample.now) : null;
  let alert: MicAlertKind | null = null;
  if (clippingSince != null && sample.now - clippingSince >= CLIP_MS) alert = "clipping";
  else if ((lastSoundAt ?? unmutedAt) + SILENCE_MS <= sample.now) alert = "silent";
  return { watch: { seenLiveTrack, lastSoundAt, unmutedAt, clippingSince }, alert };
}

export function connectionIssue(quality: string): "poor" | "lost" | null {
  if (quality === "poor") return "poor";
  if (quality === "lost") return "lost";
  return null;
}

export function meterWidth(level: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  return level >= 1 ? 1 : level;
}

export function shouldPaintMeter(lastPaintAt: number, now: number): boolean {
  return now - lastPaintAt >= METER_UI_MS;
}

export type NamedMicAlert = { identity: string; name: string; kind: MicAlertKind };

export function alertsKey(alerts: readonly NamedMicAlert[]): string {
  return alerts.map((row) => `${row.identity}:${row.kind}`).join("|");
}

export function micSampleFrom(opts: {
  unmuted: boolean;
  audioLevel: number;
  publication?: { isMuted: boolean; track?: { mediaStreamTrack?: { readyState: string } | null } | null };
}): Omit<MicSample, "now"> {
  const track = opts.publication?.track?.mediaStreamTrack;
  return {
    unmuted: opts.unmuted,
    hasLiveTrack: Boolean(opts.publication && !opts.publication.isMuted && track && track.readyState === "live"),
    audioLevel: opts.audioLevel,
  };
}

export type StoppableTrack = { stop: () => void };

/** After replaceTrack: stop the old mic. On failure: stop the new raw and return the old one. */
export function commitMicOriginal<T extends StoppableTrack>(ok: boolean, next: T, prev: T | null): T | null {
  if (ok) {
    if (prev && prev !== next) prev.stop();
    return next;
  }
  if (next !== prev) next.stop();
  return prev;
}
