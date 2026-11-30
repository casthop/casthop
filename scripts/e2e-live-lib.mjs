/**
 * Go Live → MediaMTX wait/retry for scripts/e2e-live.mjs.
 *
 * Failed CI (casthop/casthop run 46332738758 attempt 1): egress was "service ready"
 * and Chrome logged START_RECORDING, then the capture/encode handler wedged.
 * MediaMTX never got a publisher; StopEgress 408'd. A new handler on retry recovers.
 */

/** First wait after Go Live. A healthy publish lands well under this; a wedged handler never does. */
export const RTMP_WAIT_FIRST_SEC = 20;
/** Second wait after killing the hung egress handler and clicking Go Live again. */
export const RTMP_WAIT_RETRY_SEC = 90;

export function rtmpWaitSeconds(attempt) {
  return attempt === 0 ? RTMP_WAIT_FIRST_SEC : RTMP_WAIT_RETRY_SEC;
}

/** Keep the AAC check: an RTMP socket that exists but has no audio is not playing. */
export function rtmpPlaying(code, out) {
  return code === 0 && typeof out === "string" && out.includes("aac");
}

export async function waitForRtmp(probe, seconds, sleep) {
  for (let i = 0; i < seconds; i++) {
    if (await probe()) return true;
    if (i < seconds - 1) await sleep(1000);
  }
  return false;
}

/**
 * wantLive=false is written before StopEgress. Restart the container in parallel
 * so a wedged handler does not sit on the 15s RPC timeout.
 */
export async function recoverWedgedEgress(hooks) {
  const stopping = hooks.stopLive();
  await hooks.sleep(400);
  try {
    await hooks.restartEgress();
  } catch (err) {
    hooks.log?.(`egress restart failed: ${err instanceof Error ? err.message : err}`);
  }
  await hooks.waitReady();
  await stopping;
}
