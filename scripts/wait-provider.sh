#!/bin/bash
# Wait for the provider quota window to open, then exit 0 immediately.
# Probes with a minimal 1-call chat ping (separate process — does not
# touch the web server's gateway state). Max ~8.5 minutes.
cd /home/z/my-project
for i in $(seq 1 7); do
  OUT=$(timeout 60 bun scripts/probe-provider.ts 2>&1 | grep -E 'PROBE_OK|PROBE_FAIL' | head -1)
  echo "[probe $i $(date '+%H:%M:%S')] $OUT"
  case "$OUT" in
    *PROBE_OK*) echo "PROVIDER OPEN"; exit 0;;
  esac
  sleep 12
done
echo "PROVIDER STILL CLOSED"
exit 1
