#!/bin/bash
# أدوات الصور — اختبار حقيقي لكل خدمة ذكاء اصطناعي (المجموعة الثقيلة)
# الاستخدام: test-tools-ai.sh [اسم_اختبار ...] — بلا وسائط = الكل
set -u
WANT=("$@")
want() { local n="$1"; [ ${#WANT[@]} -eq 0 ] && return 0; local w; for w in "${WANT[@]}"; do [ "$w" = "$n" ] && return 0; done; return 1; }
C=/tmp/gs-test-cookies.txt
BASE=http://localhost:3000
SRC="/uploads/mx21shvw-d5252b3c4bc1.jpg"
OUT=/home/z/my-project/data/test-outputs
mkdir -p $OUT
R=$OUT/report-ai.json
echo "{}" > $R

login() {
  rm -f $C
  curl -s -c $C -X POST $BASE/api/auth/login -H 'Content-Type: application/json' \
    -d '{"username":"mohamed","password":"1970"}' >/dev/null
}
post() { # name endpoint body [timeout]
  local name="$1" ep="$2" body="$3" to="${4:-300}"
  echo "--- $name ---"
  date +%T
  curl -s -b $C --max-time "$to" -X POST "$BASE$ep" -H 'Content-Type: application/json' -d "$body" -o /tmp/t.json -w "%{http_code}\n"
  date +%T
  python3 - "$name" "$R" <<'PY'
import json,sys
name, rpath = sys.argv[1], sys.argv[2]
try: d = json.load(open('/tmp/t.json'))
except Exception as e: d = {"error": f"bad-json: {e}"}
ok = (d.get('error') is None and d.get('needsConfirmation') is None and ('url' in d or 'path' in d))
rec = {"ok": ok, "method": d.get('method'), "canvas": d.get('canvas') or d.get('aiCanvasSize'), "width": d.get('width'), "height": d.get('height'), "error": d.get('error') or d.get('message'), "url": d.get('url')}
rep = json.load(open(rpath)); rep[name] = rec; json.dump(rep, open(rpath,'w'), indent=1, ensure_ascii=False)
print(json.dumps(rec, ensure_ascii=False)[:240])
PY
}
poll_task() { # id max_polls
  local id="$1" n="${2:-60}"
  for i in $(seq 1 "$n"); do
    sleep 3
    curl -s -b $C "$BASE/api/task/status?id=$id" -o /tmp/t2.json
    ST=$(python3 -c "import json;print(json.load(open('/tmp/t2.json')).get('status',''))")
    if [ "$ST" = "done" ] || [ "$ST" = "error" ]; then break; fi
  done
  python3 -c "
import json;d=json.load(open('/tmp/t2.json'))
r=d.get('result') or {}
print(json.dumps({'status':d.get('status'),'url':r.get('url'),'method':r.get('method'),'error':d.get('error')}, ensure_ascii=False)[:200])
"
}

login
want enhance-hd && post enhance-hd    /api/images/enhance "{\"sourcePath\":\"$SRC\",\"quality\":\"hd\",\"keepHeadwear\":true}" 400
want enhance-fhd && post enhance-fhd   /api/images/enhance "{\"sourcePath\":\"$SRC\",\"quality\":\"fullHd\",\"keepHeadwear\":true}" 400
want colorize && post colorize      /api/images/colorize "{\"sourcePath\":\"$SRC\",\"keepHeadwear\":true}" 400
want restore && post restore       /api/images/restore "{\"sourcePath\":\"$SRC\",\"keepHeadwear\":true}" 400
want faceretouch && post faceretouch   /api/images/face-retouch "{\"sourcePath\":\"$SRC\",\"smoothness\":50,\"keepHeadwear\":true}" 400
want expand && post expand        /api/images/expand "{\"sourcePath\":\"$SRC\",\"direction\":\"all\",\"percentage\":20}" 400
want changebg && post changebg      /api/images/change-background "{\"sourcePath\":\"$SRC\",\"mode\":\"description\",\"backgroundDescription\":\"a soft blurred garden background\",\"keepHeadwear\":true}" 400
want removebg && post removebg      /api/images/remove-background "{\"sourcePath\":\"$SRC\",\"backgroundColor\":\"#ffffff\",\"keepHeadwear\":true}" 400
want removeobj && post removeobj     /api/images/remove-object "{\"sourcePath\":\"$SRC\",\"objectDescription\":\"the earrings\",\"keepHeadwear\":true}" 400
want style-anime && post style-anime   /api/images/style-transform "{\"image\":\"$SRC\",\"style\":\"anime\",\"keepHeadwear\":true}" 400
want age-elderly && post age-elderly   /api/images/age-transform "{\"image\":\"$SRC\",\"age\":\"elderly\",\"keepHeadwear\":true}" 400

echo "--- ai-generate ---"
date +%T
curl -s -b $C --max-time 60 -X POST $BASE/api/images/ai-generate -H 'Content-Type: application/json' \
  -d '{"prompt":"a red apple on a wooden table, photorealistic","aspectRatio":"1:1"}' -o /tmp/t.json -w "%{http_code}\n"
JID=$(python3 -c "import json;print(json.load(open('/tmp/t.json')).get('jobId',''))")
echo "jobId=$JID"
if [ -n "$JID" ]; then
  for i in $(seq 1 80); do
    sleep 3
    curl -s -b $C "$BASE/api/images/ai-generate?jobId=$JID" -o /tmp/t2.json
    ST=$(python3 -c "import json;d=json.load(open('/tmp/t2.json'));print(d.get('status',''))")
    if [ "$ST" = "done" ] || [ "$ST" = "error" ] || [ "$ST" = "failed" ]; then break; fi
  done
  python3 - <<'PY'
import json
d = json.load(open('/tmp/t2.json'))
r = d.get('result') or d
ok = d.get('status') in ('done','succeeded') and bool(r.get('url') or r.get('path'))
rec = {"ok": ok, "status": d.get('status'), "url": r.get('url') or r.get('path'), "error": d.get('error') or d.get('message')}
rep = json.load(open('/home/z/my-project/data/test-outputs/report-ai.json')); rep['ai-generate'] = rec
json.dump(rep, open('/home/z/my-project/data/test-outputs/report-ai.json','w'), indent=1, ensure_ascii=False)
print(json.dumps(rec, ensure_ascii=False)[:240])
PY
fi
date +%T

echo "--- headwear-hair (hair-color black) ---"
date +%T
curl -s -b $C --max-time 60 -X POST $BASE/api/images/headwear-hair -H 'Content-Type: application/json' \
  -d "{\"action\":\"hair-color\",\"sourcePath\":\"$SRC\",\"colorId\":\"black\"}" -o /tmp/t.json -w "%{http_code}\n"
TASKID=$(python3 -c "import json;print(json.load(open('/tmp/t.json')).get('taskId',''))")
echo "taskId=$TASKID"
if [ -n "$TASKID" ]; then
  poll_task "$TASKID" 80 > /tmp/t3.json
  python3 - <<'PY'
import json
d = json.loads(open('/tmp/t3.json').read().strip().splitlines()[-1])
rep = json.load(open('/home/z/my-project/data/test-outputs/report-ai.json')); rep['headwear-hair'] = d
json.dump(rep, open('/home/z/my-project/data/test-outputs/report-ai.json','w'), indent=1, ensure_ascii=False)
print(json.dumps(d, ensure_ascii=False)[:240])
PY
fi
date +%T
echo "=== AI GROUP DONE ==="
python3 -c "
import json
rep = json.load(open('/home/z/my-project/data/test-outputs/report-ai.json'))
fails = [k for k,v in rep.items() if not v.get('ok')]
print('PASS:', len(rep)-len(fails), ' FAIL:', fails)
"