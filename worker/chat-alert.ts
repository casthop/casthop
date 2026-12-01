import type { ChatAlert } from "./types";

export function chatAlertMarker(alert: ChatAlert | undefined | null): string {
  if (!alert) return "";
  return [alert.amount, alert.tier].filter((v): v is string => Boolean(v?.trim())).join(" · ");
}

/** Overlay / log text when the platform did not send a comment. */
export function chatAlertFallback(alert: ChatAlert): string {
  const marker = chatAlertMarker(alert);
  if (alert.kind === "superChat") return marker ? `Super Chat ${marker}` : "Super Chat";
  if (alert.kind === "superSticker") return marker ? `Super Sticker ${marker}` : "Super Sticker";
  if (alert.kind === "member") return marker ? `Member · ${marker}` : "New member";
  if (alert.kind === "giftedMembership") return marker ? `Gifted ${marker}` : "Gifted membership";
  if (alert.kind === "sub") return marker ? `Subscribed · ${marker}` : "Subscribed";
  return marker ? `${marker} bits` : "Bits";
}

export function composePinFrom(pin: { name: string; text: string; alert?: ChatAlert }): { name: string; text: string } {
  const extra = chatAlertMarker(pin.alert);
  return { name: extra ? `${pin.name} · ${extra}` : pin.name, text: pin.text };
}

export function clipAlertField(value: string, max = 40): string {
  return value.trim().slice(0, max);
}
