#!/usr/bin/env bash
# Wait for bun run dev + compose (LiveKit, Egress, MediaMTX).
# :9090 is Egress health_port ("service ready"). :7980 is the Chrome template
# server. :1935 is MediaMTX RTMP. Chrome tab capture is still per-job; the e2e
# script retries Go Live if RTMP never appears.
set -euo pipefail

app="${APP_URL:-http://127.0.0.1:5173}"
tries="${WAIT_TRIES:-90}"
log="${DEV_LOG:-/tmp/casthop-dev.log}"

http_up() {
  curl -s -o /dev/null --max-time 2 "$1"
}

tcp_up() {
  timeout 2 bash -c "echo >/dev/tcp/$1/$2" 2>/dev/null
}

for _ in $(seq 1 "$tries"); do
  if curl -sf "${app}/api/health" >/dev/null \
    && http_up http://127.0.0.1:7880 \
    && http_up http://127.0.0.1:9090 \
    && http_up http://127.0.0.1:7980 \
    && tcp_up 127.0.0.1 1935; then
    exit 0
  fi
  sleep 2
done

echo "timeout waiting for app/livekit/egress/mediamtx"
cat "$log" || true
docker compose logs || true
exit 1
