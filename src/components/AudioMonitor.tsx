import { useEffect, useRef, useState } from "react";
import type { Participant } from "livekit-client";
import { ParticipantEvent, Track } from "livekit-client";
import { useI18n } from "../i18n";
import {
  WATCH_TICK_MS,
  alertsKey,
  connectionIssue,
  emptyMicWatch,
  meterWidth,
  micSampleFrom,
  shouldPaintMeter,
  tickMicWatch,
  type MicAlertKind,
  type NamedMicAlert,
} from "../lib/audio-monitor";

const TRACK_EVENTS = [
  ParticipantEvent.TrackMuted,
  ParticipantEvent.TrackUnmuted,
  ParticipantEvent.TrackPublished,
  ParticipantEvent.TrackUnpublished,
  ParticipantEvent.TrackSubscribed,
  ParticipantEvent.TrackUnsubscribed,
  ParticipantEvent.LocalTrackPublished,
  ParticipantEvent.LocalTrackUnpublished,
] as const;

function sampleNow(participant: Participant, now: number) {
  return {
    now,
    ...micSampleFrom({
      unmuted: participant.isMicrophoneEnabled,
      audioLevel: participant.audioLevel,
      publication: participant.getTrackPublication(Track.Source.Microphone),
    }),
  };
}

export function TileAudioStatus({
  participant,
  compact,
  name,
}: {
  participant?: Participant;
  compact?: boolean;
  name?: string;
}) {
  const { t } = useI18n();
  const fillRef = useRef<HTMLSpanElement>(null);
  const meterRef = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState<{ alert: MicAlertKind | null; link: "poor" | "lost" | null }>({
    alert: null,
    link: null,
  });

  useEffect(() => {
    const fill = fillRef.current;
    const meter = meterRef.current;
    if (!participant || !fill || !meter) {
      setNote({ alert: null, link: null });
      return;
    }
    let watch = emptyMicWatch();
    let lastPaint = 0;
    let alert: MicAlertKind | null = null;
    let link: "poor" | "lost" | null = connectionIssue(participant.connectionQuality);

    const paint = (level: number) => {
      fill.style.transform = `scaleX(${meterWidth(level)})`;
      meter.setAttribute("aria-valuenow", String(Math.round(meterWidth(level) * 100)));
    };

    const tick = () => {
      const now = performance.now();
      const sample = sampleNow(participant, now);
      const next = tickMicWatch(watch, sample);
      watch = next.watch;
      const nextLink = connectionIssue(participant.connectionQuality);
      if (shouldPaintMeter(lastPaint, now) || lastPaint === 0) {
        lastPaint = now;
        paint(sample.audioLevel);
      }
      if (next.alert !== alert || nextLink !== link) {
        alert = next.alert;
        link = nextLink;
        setNote({ alert, link });
      }
    };

    tick();
    const timer = window.setInterval(tick, WATCH_TICK_MS);
    participant.on(ParticipantEvent.IsSpeakingChanged, tick);
    participant.on(ParticipantEvent.ConnectionQualityChanged, tick);
    for (const ev of TRACK_EVENTS) participant.on(ev, tick);
    return () => {
      window.clearInterval(timer);
      participant.off(ParticipantEvent.IsSpeakingChanged, tick);
      participant.off(ParticipantEvent.ConnectionQualityChanged, tick);
      for (const ev of TRACK_EVENTS) participant.off(ev, tick);
    };
  }, [participant]);

  if (!participant) return null;
  const alertText =
    note.alert === "ended"
      ? t("micAlertEndedShort")
      : note.alert === "silent"
        ? t("micAlertSilentShort")
        : note.alert === "clipping"
          ? t("micAlertClippingShort")
          : "";
  const linkText = note.link === "lost" ? t("connLost") : note.link === "poor" ? t("connPoor") : "";

  return (
    <div className={compact ? "audio-status compact" : "audio-status"}>
      <div
        ref={meterRef}
        className="mic-meter"
        role="meter"
        aria-label={name ? t("micLevelNamed", { name }) : t("micLevel")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
      >
        <span className="mic-meter-fill" ref={fillRef} />
      </div>
      {linkText ? <span className="audio-note">{linkText}</span> : null}
      {alertText ? <span className="audio-note warn">{alertText}</span> : null}
    </div>
  );
}

export function MicAlerts({
  people,
  onChangeMic,
  requested,
}: {
  people: Array<{ identity: string; name: string; participant?: Participant }>;
  onChangeMic: (identity: string, name: string) => void;
  requested: ReadonlySet<string>;
}) {
  const { t } = useI18n();
  const [alerts, setAlerts] = useState<NamedMicAlert[]>([]);
  const peopleRef = useRef(people);
  peopleRef.current = people;

  useEffect(() => {
    const watches = new Map<string, ReturnType<typeof emptyMicWatch>>();
    const tick = () => {
      const now = performance.now();
      const next: NamedMicAlert[] = [];
      for (const person of peopleRef.current) {
        const participant = person.participant;
        if (!participant) continue;
        const prev = watches.get(person.identity) ?? emptyMicWatch();
        const result = tickMicWatch(prev, sampleNow(participant, now));
        watches.set(person.identity, result.watch);
        if (result.alert) next.push({ identity: person.identity, name: person.name, kind: result.alert });
      }
      setAlerts((cur) => (alertsKey(cur) === alertsKey(next) ? cur : next));
    };
    tick();
    const timer = window.setInterval(tick, WATCH_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  if (!alerts.length) return null;
  return (
    <ul className="mic-alerts" role="status">
      {alerts.map((row) => {
        const text =
          row.kind === "ended"
            ? t("micAlertEnded", { name: row.name })
            : row.kind === "silent"
              ? t("micAlertSilent", { name: row.name })
              : t("micAlertClipping", { name: row.name });
        const asked = requested.has(row.identity);
        return (
          <li key={row.identity}>
            <span>{text}</span>
            <button type="button" className="act" onClick={() => onChangeMic(row.identity, row.name)}>
              {asked ? t("micChangeAsked") : t("changeMic")}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
