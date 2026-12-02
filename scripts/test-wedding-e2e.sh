#!/bin/bash
# E2E test: wedding-dress swap (same inputs as the failed 2c6brk job)
# Validates the fail-safe shipping fix (no deformed results).
set -e
BASE=http://127.0.0.1:3000
CJ=/tmp/gs-test-cookies.txt

echo "== login =="
curl -s -c "$CJ" -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{"username":"mohamed","password":"1970"}' | head -c 200; echo

echo "== start swap job =="
RESP=$(curl -s -b "$CJ" -X POST "$BASE/api/images/garment-swap" \
  -H 'Content-Type: application/json' \
  -d '{
    "sourcePath": "/uploads/mx1yexpl-2f7c205bbe98.jpg",
    "garmentPaths": ["/uploads/mx1yf4id-4ecf5d37b349.jpg"],
    "mappings": [{"sourceIndex": 0, "refIndex": 0, "refImage": 0}],
    "numResults": 1,
    "async": true,
    "keepHeadwear": true
  }')
echo "$RESP"
JOBID=$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin).get('jobId',''))")
if [ -z "$JOBID" ]; then echo "NO_JOBID"; exit 1; fi
echo "jobId=$JOBID"

echo "== poll =="
for i in $(seq 1 60); do
  sleep 15
  S=$(curl -s -b "$CJ" "$BASE/api/images/garment-swap?jobId=$JOBID")
  STATUS=$(echo "$S" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('status','?'))" 2>/dev/null || echo "?")
  STAGE=$(echo "$S" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('stageLabelAr') or d.get('stage') or '')" 2>/dev/null || echo "")
  echo "[$i] status=$STATUS stage=$STAGE"
  if [ "$STATUS" = "done" ] || [ "$STATUS" = "failed" ]; then
    echo "== final =="
    echo "$S" | python3 -m json.tool | head -n 60
    break
  fi
done
