import { isHostIdentity } from "../../worker/security";

/** LiveKit track name. The compositor, clips, ISO, and 9:16 mix skip this. */
export const TALKBACK_TRACK_NAME = "talkback";

export type TalkbackSession = { from: string; to: string };

export function isTalkbackName(name: string | undefined): boolean {
  return name === TALKBACK_TRACK_NAME;
}

/** Audio that may go into the program, stream, mixed recording, clips, and 9:16. */
export function isProgramAudioTrack(
  track: { kind?: string; name?: string },
  pub?: { trackName?: string },
): boolean {
  const kind = track.kind;
  if (kind && kind !== "audio") return false;
  return !isTalkbackName(pub?.trackName || track.name);
}

export function programAudioTracks<T extends { kind?: string; name?: string }>(tracks: readonly T[]): T[] {
  return tracks.filter((track) => isProgramAudioTrack(track));
}

/** First live program mic; a talkback clone is never chosen, even if listed. */
export function pickIsoCameraAudio<T extends { name?: string }>(candidates: Array<T | null | undefined>): T | null {
  for (const item of candidates) {
    if (!item || isTalkbackName(item.name)) continue;
    return item;
  }
  return null;
}

export function shouldHearTalkback(
  talkback: TalkbackSession | null | undefined,
  myIdentity: string,
  publisherIdentity: string,
): boolean {
  if (!talkback || !myIdentity || !publisherIdentity) return false;
  return talkback.to === myIdentity && talkback.from === publisherIdentity && isHostIdentity(publisherIdentity);
}

export type EnabledTrack = { enabled: boolean };

/** Silence program/ISO/caption mic tracks while talkback uses a clone. */
export function muteTracks<T extends EnabledTrack>(tracks: Array<T | null | undefined>): Array<{ track: T; enabled: boolean }> {
  const out: Array<{ track: T; enabled: boolean }> = [];
  const seen = new Set<T>();
  for (const track of tracks) {
    if (!track || seen.has(track)) continue;
    seen.add(track);
    out.push({ track, enabled: track.enabled });
    track.enabled = false;
  }
  return out;
}

export function restoreTracks<T extends EnabledTrack>(saved: Array<{ track: T; enabled: boolean }>): void {
  for (const row of saved) row.track.enabled = row.enabled;
}
