#!/usr/bin/env bash
# Poll the AI provider until it recovers (429 clears), then exit 0.
# Usage: scripts/await-provider.sh [max_minutes] [probe_interval_sec]
set -u
MAX_MIN="${1:-40}"
INTERVAL="${2:-180}"
END=$(( $(date +%s) + MAX_MIN * 60 ))
while [ "$(date +%s)" -lt "$END" ]; do
  if timeout 45 node /tmp/test-zai.mjs 2>/dev/null | grep -q CHAT_OK; then
    echo "PROVIDER_RECOVERED $(date '+%H:%M:%S')"
    exit 0
  fi
  echo "still throttled $(date '+%H:%M:%S')"
  sleep "$INTERVAL"
done
echo "TIMEOUT_STILL_THROTTLED"
exit 1
