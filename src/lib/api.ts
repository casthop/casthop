import type {
  ApiTokenScope,
  LayoutId,
  PublicApiToken,
  PublicClip,
  PublicDestination,
  PublicPoll,
  PublicReplay,
  PublicStudio,
  RecordingList,
  ReplayVisibility,
  StudioMember,
  StudioRecord,
  ViewerRole,
} from "../../worker/types";
import { seg } from "./path-segment";

export type { ApiTokenScope, PublicApiToken, PublicClip, PublicPoll, PublicReplay, PublicStudio, PublicDestination, RecordingList, ReplayVisibility, StudioMember, StudioRecord, ViewerRole };

/** `cohostInvite`: the signed-in viewer has a co-host invite for this studio to accept. */
export type StudioView = PublicStudio & { viewerRole: ViewerRole; cohostInvite?: boolean };

export type AccountMe = {
  id: string;
  email: string | null;
  name: string;
  githubId: string | null;
};

function headers(extra?: HeadersInit): HeadersInit {
  return {
    "Content-Type": "application/json",
    ...(extra ?? {}),
  };
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: headers(init?.headers),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `${res.status} ${path}`);
  }
  return data;
}

export function getMe() {
  return api<AccountMe>("/api/auth/me");
}

export function requestMagicLink(email: string) {
  return api<{ ok: true; devLogin?: string }>("/api/auth/magic-link", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export function logout() {
  return api<{ ok: true }>("/api/auth/logout", { method: "POST" });
}

export function listStudios() {
  return api<{ studios: StudioRecord[] }>("/api/studios");
}

export function createStudio(title: string) {
  return api<{ id: string; title: string; role: "owner"; hostUrl: string; guestUrl: string }>("/api/studios", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
}

export function listApiTokens() {
  return api<{ tokens: PublicApiToken[] }>("/api/tokens");
}

export function createApiToken(label: string, scope: ApiTokenScope) {
  return api<PublicApiToken & { token: string }>("/api/tokens", {
    method: "POST",
    body: JSON.stringify({ label, scope }),
  });
}

export async function revokeApiToken(id: string) {
  return api<{ ok: true }>(`/api/tokens/${seg(id)}`, { method: "DELETE" });
}

// Wrappers that build a path with `seg` are async so an invalid id rejects
// instead of throwing before the caller has a promise to `.catch`.
export async function getStudio(id: string) {
  return api<StudioView>(`/api/studios/${seg(id)}`);
}

export async function sendEgressBeat(id: string, token: string, egressId: string) {
  return api<{ ok: true }>(`/api/studios/${seg(id)}/egress-beat`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ egressId }),
  });
}

/** `studioId` asks whether that studio shows YouTube chat. */
export function getConfig(studioId?: string) {
  return api<{
    livekitUrl: string;
    maxOnStage: number;
    github: boolean;
    signin: "external" | "default";
    signedIn: boolean;
    x: boolean;
    destinationChat: { youtube: boolean; x: boolean };
  }>(studioId ? `/api/config?studio=${encodeURIComponent(studioId)}` : "/api/config");
}

export function getHealth() {
  return api<{ ok: boolean; livekit: { ok: boolean } }>("/api/health");
}

export async function mintToken(
  id: string,
  body: { name: string; role: "host" | "guest"; identity?: string; guestSecret?: string; invite?: string },
) {
  return api<{
    token: string;
    identity: string;
    name: string;
    role: "host" | "guest";
    url: string;
    canPublish: boolean;
    expiresIn: number;
    guestSecret?: string;
  }>(`/api/studios/${seg(id)}/token`, { method: "POST", body: JSON.stringify(body) });
}

export type StageResult = PublicStudio & { warning?: string };

export async function setTalkback(id: string, identity: string, on: boolean) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/talkback`, {
    method: "POST",
    body: JSON.stringify({ identity, on }),
  });
}

export async function setMicChange(
  id: string,
  body: { identity: string; on: boolean; guestSecret?: string },
) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/mic-change`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function setStage(id: string, identity: string, on: boolean) {
  return api<StageResult>(`/api/studios/${seg(id)}/stage`, {
    method: "POST",
    body: JSON.stringify({ identity, on }),
  });
}

export async function setLayout(id: string, layout: LayoutId) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/layout`, {
    method: "POST",
    body: JSON.stringify({ layout }),
  });
}

export async function setScreenShareAudio(id: string, patch: { volume?: number; muted?: boolean }) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/screen-share-audio`, {
    method: "POST",
    body: JSON.stringify(patch),
  });
}

export async function setDestinations(id: string, destinations: PublicDestination[]) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/destinations`, {
    method: "POST",
    body: JSON.stringify({ destinations }),
  });
}

export function xConnectPath(id: string) {
  return `/api/studios/${seg(id)}/x/connect`;
}

export async function setXAccount(id: string, body: { disconnect?: true; chatOption?: number }) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/x`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function setBanner(id: string, patch: { title?: string; bannerTitle?: string; bannerSubtitle?: string }) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/banner`, {
    method: "POST",
    body: JSON.stringify(patch),
  });
}

export async function setHoldScreen(
  id: string,
  patch: {
    kind?: "starting" | "brb" | "thanks" | null;
    title?: string;
    countdownTo?: number | null;
    autoSwitch?: boolean;
    saveOnly?: boolean;
  },
) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/hold-screen`, {
    method: "POST",
    body: JSON.stringify(patch),
  });
}

export async function setLive(id: string, live: boolean) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/live`, {
    method: "POST",
    body: JSON.stringify({ live }),
  });
}

export async function setSeparateRecordings(id: string, separateRecordings: boolean) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/iso-pref`, {
    method: "POST",
    body: JSON.stringify({ separateRecordings }),
  });
}

export function setCaptions(id: string, settings: { on?: boolean; burn?: boolean }) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/captions`, {
    method: "POST",
    body: JSON.stringify(settings),
  });
}

export function captionsDownloadPath(studioId: string): string {
  return `/api/studios/${seg(studioId)}/recordings/captions.vtt`;
}

/** Words only. The audio never leaves this browser. */
export function sendCaption(
  id: string,
  auth: { identity: string; guestSecret?: string },
  line: { text: string; durationMs: number; ageMs: number },
) {
  return api<{ ok: boolean; accepted: boolean }>(`/api/studios/${seg(id)}/captions/text`, {
    method: "POST",
    body: JSON.stringify({ ...line, identity: auth.identity, guestSecret: auth.guestSecret }),
  });
}

export async function listRecordings(id: string) {
  return api<RecordingList>(`/api/studios/${seg(id)}/recordings`);
}

export function isoDownloadPath(studioId: string, trackId: string): string {
  return `/api/studios/${seg(studioId)}/recordings/iso/${seg(trackId)}`;
}

export async function sendChat(
  id: string,
  body: { text: string; identity?: string; guestSecret?: string },
) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/chat`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function pinChat(id: string, chatId: string | null) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/pin`, {
    method: "POST",
    body: JSON.stringify({ chatId }),
  });
}

export async function createPoll(id: string, body: { question: string; options: string[] }) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/polls`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function updatePoll(id: string, pollId: string, body: { end?: boolean; show?: boolean }) {
  return api<PublicStudio>(`/api/studios/${seg(id)}/polls/${seg(pollId)}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function listPolls(id: string) {
  return api<{ polls: PublicPoll[] }>(`/api/studios/${seg(id)}/polls`);
}

export function pollCsvPath(studioId: string, pollId: string) {
  return `/api/studios/${seg(studioId)}/polls/${seg(pollId)}/csv`;
}

export type PublicGuestInvite = {
  id: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
  revoked: boolean;
};

export async function listGuestInvites(id: string) {
  return api<{ openLink: boolean; invites: PublicGuestInvite[]; guestUrl: string }>(`/api/studios/${seg(id)}/guest-invites`);
}

export async function createGuestInvite(id: string, ttlHours?: number) {
  return api<{ id: string; url: string; expiresAt: number }>(`/api/studios/${seg(id)}/guest-invites`, {
    method: "POST",
    body: JSON.stringify(ttlHours == null ? {} : { ttlHours }),
  });
}

export async function setOpenGuestLink(id: string, openLink: boolean) {
  return api<{ openLink: boolean }>(`/api/studios/${seg(id)}/guest-invites`, {
    method: "PATCH",
    body: JSON.stringify({ openLink }),
  });
}

export async function revokeGuestInvite(id: string, inviteId: string) {
  return api<{ ok: true }>(`/api/studios/${seg(id)}/guest-invites/${seg(inviteId)}`, { method: "DELETE" });
}

export async function listCohosts(id: string) {
  return api<{ members: StudioMember[]; pending: { id: string; email: string }[] }>(`/api/studios/${seg(id)}/cohosts`);
}

export async function inviteCohost(id: string, email: string) {
  return api<{ ok: true; pending: true; email: string }>(`/api/studios/${seg(id)}/cohosts`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function acceptCohostInvite(id: string) {
  return api<{ ok: true }>(`/api/studios/${seg(id)}/cohosts/accept`, { method: "POST" });
}

export async function removeCohost(id: string, accountId: string) {
  return api<{ ok: true }>(`/api/studios/${seg(id)}/cohosts/${seg(accountId)}`, { method: "DELETE" });
}

export async function setReplayVisibility(studioId: string, replayId: string, visibility: ReplayVisibility) {
  return api<PublicReplay>(`/api/studios/${seg(studioId)}/replays/${seg(replayId)}`, {
    method: "PATCH",
    body: JSON.stringify({ visibility }),
  });
}

export async function getReplay(replayId: string) {
  return api<PublicReplay>(`/api/replays/${seg(replayId)}`);
}

export async function createClip(studioId: string, seconds: 30 | 60) {
  return api<PublicClip>(`/api/studios/${seg(studioId)}/clips`, {
    method: "POST",
    body: JSON.stringify({ seconds }),
  });
}

export async function listClips(studioId: string) {
  return api<{ clips: PublicClip[] }>(`/api/studios/${seg(studioId)}/clips`);
}

export async function getClip(clipId: string) {
  return api<PublicClip>(`/api/clips/${seg(clipId)}`);
}

export async function setClipVisibility(studioId: string, clipId: string, visibility: ReplayVisibility) {
  return api<PublicClip>(`/api/studios/${seg(studioId)}/clips/${seg(clipId)}`, {
    method: "PATCH",
    body: JSON.stringify({ visibility }),
  });
}
