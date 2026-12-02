#!/bin/bash
# Live E2E test of the regional garment-swap pipeline (one result).
cd /home/z/my-project/.next/standalone
setsid nohup env PORT=3000 HOSTNAME=0.0.0.0 DATABASE_URL="file:/home/z/my-project/db/custom.db" node server.js >> /home/z/my-project/data/web-fg.log 2>&1 < /dev/null &
for i in $(seq 1 20); do sleep 2; code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 4 http://localhost:3000/ 2>/dev/null); if [ "$code" = "200" ]; then echo "web 200 after ~$((i*2))s"; break; fi; done
if [ "$code" != "200" ]; then echo "WEB FAILED code=$code"; tail -5 /home/z/my-project/data/web-fg.log; exit 1; fi

SRC="/uploads/mwggfws7-a4e571fcee22.jpg"
REF="/uploads/mwggez8c-ddff108c47d6.jpg"
RESP=$(curl -s --max-time 20 -X POST http://localhost:3000/api/images/garment-swap \
  -H "Content-Type: application/json" \
  -d "{\"sourcePath\":\"$SRC\",\"garmentPaths\":[\"$REF\"],\"mappings\":[{\"sourceIndex\":0,\"refIndex\":0,\"refImage\":0}],\"numResults\":1,\"async\":true}")
echo "POST resp: $RESP"
JOB=$(echo "$RESP" | sed -n 's/.*"jobId":"\([^"]*\)".*/\1/p')
if [ -z "$JOB" ]; then echo "NO JOB ID — pipeline rejected the request"; exit 1; fi
echo "job=$JOB — polling…"
for i in $(seq 1 90); do
  sleep 4
  ST=$(curl -s --max-time 8 "http://localhost:3000/api/images/garment-swap?jobId=$JOB")
  STATUS=$(echo "$ST" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')
  if [ "$STATUS" = "done" ]; then
    echo "DONE after ~$((i*4))s"
    echo "$ST" | head -c 600; echo
    URL=$(echo "$ST" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p' | head -1)
    echo "result url: $URL"
    curl -s -o /dev/null -w "result fetch: %{http_code} (%{size_download} bytes)\n" "http://localhost:3000$URL"
    exit 0
  fi
  if [ "$STATUS" = "error" ]; then echo "JOB ERROR: $ST"; exit 1; fi
done
echo "TIMEOUT polling"
