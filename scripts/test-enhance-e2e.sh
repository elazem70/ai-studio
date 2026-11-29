#!/bin/bash
# E2E test — image tools: enhance (the user complaint)
# Verifies whether the AI model is actually used or silently skipped.
set -u
cd /home/z/my-project
C=/tmp/gs-test-cookies.txt
BASE=http://localhost:3000

echo "=== LOGIN ==="
rm -f $C
curl -s -c $C -X POST $BASE/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"mohamed","password":"1970"}' | head -c 200
echo ""

SRC="/uploads/mx21shvw-d5252b3c4bc1.jpg"
echo "=== ENHANCE hd (watch method field) ==="
date +%T
curl -s -b $C -X POST $BASE/api/images/enhance \
  -H 'Content-Type: application/json' \
  -d "{\"sourcePath\":\"$SRC\",\"quality\":\"hd\",\"keepHeadwear\":true}" \
  -o /tmp/test-enhance.json -w "HTTP %{http_code} in %{time_total}s\n"
date +%T
python3 -c "
import json
d = json.load(open('/tmp/test-enhance.json'))
print(json.dumps(d, indent=1, ensure_ascii=False)[:800])
"
