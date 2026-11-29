/** Host file playback. Decode in a <video>, capture the decoder clock, not the display. */

export const MEDIA_CLIP_MAX_BYTES = 256 * 1024 * 1024;
export const MEDIA_CLIP_GAIN = 0.75;
export const MEDIA_CLIP_TYPES = ["video/mp4", "video/webm"] as const;
export const MEDIA_CLIP_EXTS = [".mp4", ".webm"] as const;
export const MEDIA_CLIP_MAX_LABEL = "256 MB";

export type MediaClipReject = "type" | "size" | "empty";

export function validateMediaClip(file: Pick<File, "name" | "type" | "size">): MediaClipReject | null {
  if (file.size <= 0) return "empty";
  if (file.size > MEDIA_CLIP_MAX_BYTES) return "size";
  const name = file.name.toLowerCase();
  const extOk = MEDIA_CLIP_EXTS.some((ext) => name.endsWith(ext));
  const typeOk = (MEDIA_CLIP_TYPES as readonly string[]).includes(file.type);
  if (!typeOk && !extOk) return "type";
  return null;
}

export function mediaClipLabel(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").trim();
  return (base || "Media").slice(0, 48);
}

/** Median interval near 1/fps, used by tests and MEASUREMENTS.md. */
export function clipPacingOk(intervalsMs: readonly number[], fps = 30, slack = 0.35): boolean {
  if (intervalsMs.length < 8) return false;
  const target = 1000 / fps;
  const sorted = [...intervalsMs].sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return Math.abs(mid - target) <= target * slack;
}

export type MediaClipHandle = {
  video: HTMLVideoElement;
  stream: MediaStream;
  play: () => Promise<void>;
  pause: () => void;
  stop: () => void;
  playing: () => boolean;
};

type CaptureVideo = HTMLVideoElement & { captureStream?: (fps?: number) => MediaStream };

function captureDecodedStream(video: CaptureVideo): MediaStream {
  if (typeof video.captureStream !== "function") {
    throw new Error("captureStream is not available");
  }
  try {
    return video.captureStream(0);
  } catch {
    return video.captureStream();
  }
}

export function openMediaClip(file: File): MediaClipHandle {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = url;
  video.playsInline = true;
  video.preload = "auto";
  video.controls = false;
  video.loop = false;
  video.muted = false;
  video.volume = 1;
  video.setAttribute("playsinline", "");
  video.style.position = "absolute";
  video.style.left = "-9999px";
  document.body.appendChild(video);

  const ctx = new AudioContext();
  const gain = ctx.createGain();
  gain.gain.value = MEDIA_CLIP_GAIN;
  const dest = ctx.createMediaStreamDestination();
  try {
    const src = ctx.createMediaElementSource(video);
    src.connect(gain);
    gain.connect(dest);
    gain.connect(ctx.destination);
  } catch {
    /* captureStream audio below */
  }

  let captured: MediaStream;
  try {
    captured = captureDecodedStream(video);
  } catch (err) {
    video.remove();
    URL.revokeObjectURL(url);
    void ctx.close();
    throw err;
  }
  const out = new MediaStream();
  const videoTrack = captured.getVideoTracks()[0];
  if (videoTrack) {
    try {
      videoTrack.contentHint = "motion";
    } catch {
      /* ignore */
    }
    out.addTrack(videoTrack);
  }
  const audioTrack = dest.stream.getAudioTracks()[0] ?? captured.getAudioTracks()[0];
  if (audioTrack) out.addTrack(audioTrack);

  let stopped = false;

  return {
    video,
    stream: out,
    play: async () => {
      if (stopped) return;
      if (ctx.state === "suspended") await ctx.resume();
      if (video.readyState < 2) {
        await new Promise<void>((resolve, reject) => {
          const ok = () => resolve();
          const fail = () => reject(new Error("Could not decode that file"));
          video.addEventListener("loadeddata", ok, { once: true });
          video.addEventListener("error", fail, { once: true });
        });
      }
      if (video.ended || (video.duration > 0 && video.currentTime >= video.duration - 0.05)) {
        video.currentTime = 0;
      }
      await video.play();
    },
    pause: () => {
      video.pause();
    },
    playing: () => !stopped && !video.paused && !video.ended,
    stop: () => {
      if (stopped) return;
      stopped = true;
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(url);
      out.getTracks().forEach((t) => t.stop());
      captured.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
