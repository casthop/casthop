/**
 * Where the on-device caption runtime and model are loaded from.
 * Files are same-origin unless the deployer points these at their own host. See the docs.
 */
export type CaptionAssets = { runtimeUrl: string; runtimeBase: string; modelBase: string; model: string };

export type CaptionEnv = {
  BASE_URL?: string;
  VITE_CAPTION_RUNTIME_URL?: string;
  VITE_CAPTION_RUNTIME_BASE?: string;
  VITE_CAPTION_MODEL_BASE?: string;
  VITE_CAPTION_MODEL?: string;
};

function baseUrl(base: string): string {
  const normalized = base || "/";
  return new URL(normalized.endsWith("/") ? normalized : `${normalized}/`, document.baseURI).toString();
}

export function captionAssets(env?: CaptionEnv): CaptionAssets {
  const root = `${baseUrl(env?.BASE_URL || import.meta.env.BASE_URL || "/")}captions/`;
  return {
    runtimeUrl: env?.VITE_CAPTION_RUNTIME_URL || import.meta.env.VITE_CAPTION_RUNTIME_URL || `${root}transformers.min.js`,
    runtimeBase: env?.VITE_CAPTION_RUNTIME_BASE || import.meta.env.VITE_CAPTION_RUNTIME_BASE || root,
    modelBase: env?.VITE_CAPTION_MODEL_BASE || import.meta.env.VITE_CAPTION_MODEL_BASE || `${root}models/`,
    model: env?.VITE_CAPTION_MODEL || import.meta.env.VITE_CAPTION_MODEL || "whisper-tiny.en",
  };
}

/**
 * True when Settings should show caption controls: a VITE_CAPTION_* URL is set,
 * or the default runtime + model were present in public/captions at build time.
 */
export function captionsReady(
  env?: CaptionEnv,
  filesOnDisk = typeof __CASTHOP_CAPTION_FILES__ !== "undefined" && Boolean(__CASTHOP_CAPTION_FILES__),
): boolean {
  if (filesOnDisk) return true;
  if (env) {
    return Boolean(
      env.VITE_CAPTION_RUNTIME_URL || env.VITE_CAPTION_RUNTIME_BASE || env.VITE_CAPTION_MODEL_BASE || env.VITE_CAPTION_MODEL,
    );
  }
  return Boolean(
    import.meta.env.VITE_CAPTION_RUNTIME_URL ||
      import.meta.env.VITE_CAPTION_RUNTIME_BASE ||
      import.meta.env.VITE_CAPTION_MODEL_BASE ||
      import.meta.env.VITE_CAPTION_MODEL,
  );
}
