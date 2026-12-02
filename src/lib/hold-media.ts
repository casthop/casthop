/** Local image or looping video used as a hold-screen background. */

export const HOLD_MEDIA_MAX_BYTES = 256 * 1024 * 1024;
export const HOLD_MEDIA_MAX_LABEL = "256 MB";
export const HOLD_IMAGE_MAX_BYTES = 12 * 1024 * 1024;
export const HOLD_MEDIA_VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export const HOLD_MEDIA_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export const HOLD_MEDIA_VIDEO_EXTS = [".mp4", ".webm"] as const;
export const HOLD_MEDIA_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp", ".gif"] as const;

export type HoldMediaReject = "type" | "size" | "empty";
export type HoldMediaKind = "image" | "video";

export type HoldMediaHandle = {
  kind: HoldMediaKind;
  stream: MediaStream;
  play: () => Promise<void>;
  stop: () => void;
};

type CaptureVideo = HTMLVideoElement & { captureStream?: (fps?: number) => MediaStream };
type CaptureCanvas = HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream };

function hasExt(name: string, exts: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return exts.some((ext) => lower.endsWith(ext));
}

export function holdMediaKind(file: Pick<File, "name" | "type">): HoldMediaKind | null {
  const type = file.type;
  if ((HOLD_MEDIA_VIDEO_TYPES as readonly string[]).includes(type) || hasExt(file.name, HOLD_MEDIA_VIDEO_EXTS)) {
    return "video";
  }
  if ((HOLD_MEDIA_IMAGE_TYPES as readonly string[]).includes(type) || hasExt(file.name, HOLD_MEDIA_IMAGE_EXTS)) {
    return "image";
  }
  return null;
}

export function validateHoldMedia(file: Pick<File, "name" | "type" | "size">): HoldMediaReject | null {
  if (file.size <= 0) return "empty";
  const kind = holdMediaKind(file);
  if (!kind) return "type";
  const max = kind === "image" ? HOLD_IMAGE_MAX_BYTES : HOLD_MEDIA_MAX_BYTES;
  if (file.size > max) return "size";
  return null;
}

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

function openHoldVideo(file: File): HoldMediaHandle {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = url;
  video.playsInline = true;
  video.preload = "auto";
  video.controls = false;
  video.loop = true;
  video.muted = false;
  video.volume = 1;
  video.setAttribute("playsinline", "");
  video.style.position = "absolute";
  video.style.left = "-9999px";
  document.body.appendChild(video);

  const ctx = new AudioContext();
  const dest = ctx.createMediaStreamDestination();
  try {
    const src = ctx.createMediaElementSource(video);
    src.connect(dest);
    src.connect(ctx.destination);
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
    kind: "video",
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
      await video.play();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(url);
      out.getTracks().forEach((track) => track.stop());
      captured.getTracks().forEach((track) => track.stop());
      void ctx.close();
    },
  };
}

function openHoldImage(file: File): HoldMediaHandle {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  const canvas = document.createElement("canvas") as CaptureCanvas;
  canvas.style.position = "absolute";
  canvas.style.left = "-9999px";
  document.body.appendChild(canvas);

  let stopped = false;
  let timer = 0;
  let captured: MediaStream | null = null;
  const out = new MediaStream();

  function paint(): void {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return;
    const scale = Math.min(1, 1920 / Math.max(w, h));
    const cw = Math.max(2, Math.round(w * scale));
    const ch = Math.max(2, Math.round(h * scale));
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, cw, ch);
  }

  return {
    kind: "image",
    stream: out,
    play: async () => {
      if (stopped) return;
      if (!img.complete || !img.naturalWidth) {
        await new Promise<void>((resolve, reject) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => reject(new Error("Could not decode that file")), { once: true });
        });
      }
      paint();
      if (typeof canvas.captureStream !== "function") {
        canvas.remove();
        URL.revokeObjectURL(url);
        throw new Error("captureStream is not available");
      }
      captured = canvas.captureStream(5);
      const videoTrack = captured.getVideoTracks()[0];
      if (videoTrack) {
        try {
          videoTrack.contentHint = "detail";
        } catch {
          /* ignore */
        }
        out.addTrack(videoTrack);
      }
      timer = window.setInterval(paint, 1000);
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (timer) window.clearInterval(timer);
      canvas.remove();
      URL.revokeObjectURL(url);
      out.getTracks().forEach((track) => track.stop());
      captured?.getTracks().forEach((track) => track.stop());
    },
  };
}

export function openHoldMedia(file: File): HoldMediaHandle {
  const kind = holdMediaKind(file);
  if (kind === "image") return openHoldImage(file);
  if (kind === "video") return openHoldVideo(file);
  throw new Error("unsupported hold media");
}
