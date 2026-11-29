import { bytesToB64Url, sha256hex, timingSafeEqual } from "./security";

export const GUEST_INVITE_DEFAULT_TTL_HOURS = 24;
export const GUEST_INVITE_TTL_HOURS = [1, 24, 168] as const;
export const MAX_GUEST_INVITES = 32;
export const GUEST_INVITE_TOKEN_BYTES = 18;
export const GUEST_INVITE_STORE_KEY = "guest-invites";

export type GuestInvite = {
  id: string;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  usedBy: string | null;
  revokedAt: number | null;
};

export type GuestInviteStore = {
  openLink: boolean;
  invites: GuestInvite[];
};

export type PublicGuestInvite = {
  id: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
  revoked: boolean;
};

export function emptyGuestInviteStore(): GuestInviteStore {
  return { openLink: true, invites: [] };
}

export function parseInviteTtlHours(value: unknown): number | null {
  if (value == null || value === "") return GUEST_INVITE_DEFAULT_TTL_HOURS;
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isInteger(n)) return null;
  return (GUEST_INVITE_TTL_HOURS as readonly number[]).includes(n) ? n : null;
}

export function parseInviteToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  if (token.length < 16 || token.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null;
  return token;
}

export function isInviteTokenHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function randomInviteToken(): string {
  const buf = new Uint8Array(GUEST_INVITE_TOKEN_BYTES);
  crypto.getRandomValues(buf);
  return bytesToB64Url(buf);
}

export async function hashInviteToken(token: string): Promise<string> {
  return sha256hex(token);
}

export function findInviteByHash(invites: GuestInvite[], hash: string): GuestInvite | null {
  let found: GuestInvite | null = null;
  for (const invite of invites) {
    if (timingSafeEqual(invite.tokenHash, hash)) found = invite;
  }
  return found;
}

export function guestInviteIsLive(row: GuestInvite, now = Date.now()): boolean {
  return !row.revokedAt && !row.usedBy && now < row.expiresAt;
}

export function liveGuestInvites(invites: GuestInvite[], now = Date.now()): GuestInvite[] {
  return invites.filter((row) => guestInviteIsLive(row, now));
}

export function guestJoinUrl(origin: string, studioId: string, token?: string): string {
  const base = `${origin.replace(/\/$/, "")}/join/${studioId}`;
  return token ? `${base}?i=${token}` : base;
}

export function publicGuestInvite(row: GuestInvite): PublicGuestInvite {
  return {
    id: row.id,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    used: Boolean(row.usedBy),
    revoked: Boolean(row.revokedAt),
  };
}
