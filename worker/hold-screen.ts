import type { HoldScreenKind, HoldScreens } from "./types";

export const HOLD_SCREEN_KINDS = ["starting", "brb", "thanks"] as const;
export const HOLD_MEDIA_TRACK_NAME = "hold-media";
export const HOLD_MEDIA_AUDIO_TRACK_NAME = "hold-media-audio";

const TITLE_MAX = 40;
const COUNTDOWN_MAX_SPAN_MS = 48 * 60 * 60 * 1000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export function isHoldScreenKind(value: unknown): value is HoldScreenKind {
  return value === "starting" || value === "brb" || value === "thanks";
}

export function isHoldMediaName(name: string | undefined): boolean {
  return name === HOLD_MEDIA_TRACK_NAME || name === HOLD_MEDIA_AUDIO_TRACK_NAME;
}

export function defaultHoldScreens(): HoldScreens {
  return {
    active: null,
    titles: {
      starting: "Starting soon",
      brb: "Be right back",
      thanks: "Thanks for watching",
    },
    countdownTo: null,
    autoSwitch: false,
    countdownArmed: false,
  };
}

export type HoldScreenView = {
  kind: HoldScreenKind;
  title: string;
  countdownTo: number | null;
  autoSwitch: boolean;
  countdownArmed: boolean;
};

export function holdScreenView(screens: HoldScreens | null | undefined): HoldScreenView | null {
  if (!screens?.active) return null;
  const kind = screens.active;
  const starting = kind === "starting";
  return {
    kind,
    title: screens.titles[kind],
    countdownTo: starting ? screens.countdownTo : null,
    autoSwitch: starting ? screens.autoSwitch : false,
    countdownArmed: starting ? screens.countdownArmed : false,
  };
}

export function remainingMs(now: number, countdownTo: number | null | undefined): number | null {
  if (countdownTo == null || !Number.isFinite(countdownTo)) return null;
  return Math.max(0, Math.floor(countdownTo - now));
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = String(s).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${m}:${ss}`;
}

export function shouldAutoSwitchToStage(view: HoldScreenView | null | undefined, now: number): boolean {
  if (!view || view.kind !== "starting" || !view.autoSwitch || !view.countdownArmed) return false;
  if (view.countdownTo == null) return false;
  return now >= view.countdownTo;
}

/** Program audio the compositor may attach. Cameras/mics stay in the room. */
export function shouldAttachProgramAudio(opts: {
  holdActive: boolean;
  kind?: string;
  name?: string;
}): boolean {
  if (opts.kind && opts.kind !== "audio") return false;
  if (opts.name === "talkback") return false;
  if (isHoldMediaName(opts.name)) return opts.holdActive;
  return !opts.holdActive;
}

export function shouldComposeVideoTrack(opts: {
  holdActive: boolean;
  kind?: string;
  name?: string;
}): boolean {
  if (opts.kind && opts.kind !== "video") return false;
  if (isHoldMediaName(opts.name)) return opts.holdActive;
  return !opts.holdActive;
}

function cleanTitle(value: string): string {
  return value.replace(CONTROL_CHARS, "").trim().slice(0, TITLE_MAX);
}

function armCountdown(next: HoldScreens, prev: HoldScreens, now: number): boolean {
  if (next.active !== "starting" || !next.autoSwitch || next.countdownTo == null) return false;
  if (next.countdownTo > now) return true;
  const countdownChanged = next.countdownTo !== prev.countdownTo;
  if (countdownChanged) return false;
  return prev.countdownArmed;
}

export function parseHoldScreenPatch(
  body: Record<string, unknown>,
  current: HoldScreens,
  now: number,
): HoldScreens | null {
  const next: HoldScreens = {
    active: current.active,
    titles: { ...current.titles },
    countdownTo: current.countdownTo,
    autoSwitch: current.autoSwitch,
    countdownArmed: current.countdownArmed,
  };
  let touched = false;

  if ("kind" in body && body.saveOnly !== true) {
    touched = true;
    if (body.kind === null) next.active = null;
    else if (isHoldScreenKind(body.kind)) next.active = body.kind;
    else return null;
  } else if ("kind" in body && body.saveOnly === true && body.kind !== null && !isHoldScreenKind(body.kind)) {
    return null;
  }

  if ("title" in body) {
    const titleKind = isHoldScreenKind(body.kind) ? body.kind : next.active;
    if (!titleKind || typeof body.title !== "string") return null;
    const title = cleanTitle(body.title);
    if (!title) return null;
    next.titles[titleKind] = title;
    touched = true;
  }

  if ("countdownTo" in body) {
    touched = true;
    if (body.countdownTo === null) next.countdownTo = null;
    else if (typeof body.countdownTo === "number" && Number.isFinite(body.countdownTo)) {
      const at = Math.floor(body.countdownTo);
      if (at > now + COUNTDOWN_MAX_SPAN_MS || at < now - COUNTDOWN_MAX_SPAN_MS) return null;
      next.countdownTo = at;
    } else return null;
  }

  if ("autoSwitch" in body) {
    if (typeof body.autoSwitch !== "boolean") return null;
    next.autoSwitch = body.autoSwitch;
    touched = true;
  }

  if (!touched) return null;
  next.countdownArmed = armCountdown(next, current, now);
  return next;
}

export function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
