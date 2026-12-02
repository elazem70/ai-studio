#!/bin/bash
# One-shot garment-swap e2e: ensure server, gen images, run job, poll —
# all inside a single tool call to survive sandbox recycling.
set -u
cd /home/z/my-project

echo "== 1) حالة الخدمات =="
C=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://localhost:3000/login)
echo "3000/login: $C"
if [ "$C" != "200" ]; then
  echo "إعادة تشغيل السيرفر…"
  setsid nohup bash scripts/start-production.sh > /tmp/web-e2e.log 2>&1 < /dev/null &
  for i in $(seq 1 40); do
    sleep 5
    C=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://localhost:3000/login)
    [ "$C" = "200" ] && break
  done
  echo "بعد الانتظار: $C"
  [ "$C" != "200" ] && { echo "FATAL: السيرفر لا يقلع"; exit 1; }
fi

H=$(curl -s -m 5 http://localhost:3030/health | head -c 20)
echo "3030: $H"
case "$H" in
  *ok*true*) : ;;
  *) setsid nohup /home/z/.venv/bin/python3 mini-services/face-swap-pro/server.py > /tmp/fs-e2e.log 2>&1 < /dev/null &
     sleep 40 ;;
esac

echo "== 2) توليد الصور =="
bun scripts/gen-garment-test-images.mjs 2>/dev/null | tail -2
bun scripts/gen-garment-ref-worn.mjs 2>/dev/null | tail -1
ls data/uploads/ | tr '\n' ' '; echo

echo "== 3) إطلاق المهمة (مع إحياء تلقائي) =="
JID=""
for try in 1 2 3 4; do
  C=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://localhost:3000/login)
  if [ "$C" != "200" ]; then
    echo "[try $try] السيرفر ميت ($C) — إحياء…"
    setsid nohup bash scripts/start-production.sh > /tmp/web-e2e.log 2>&1 < /dev/null &
    for i in $(seq 1 40); do
      sleep 5
      C=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://localhost:3000/login)
      [ "$C" = "200" ] && break
    done
    echo "[try $try] بعد الإحياء: $C"
  fi
  JOB=$(curl -s -m 20 -X POST http://localhost:3000/api/images/garment-swap \
    -H "Content-Type: application/json" \
    -d '{"sourcePath":"data/uploads/test-person.jpg","garmentPaths":["data/uploads/test-garment.jpg"],"mappings":[{"sourceIndex":0,"refIndex":0,"refImage":0}],"async":true}')
  RC=$?
  echo "[try $try] POST(rc=$RC): $(echo "$JOB" | head -c 120)"
  JID=$(echo "$JOB" | /home/z/.venv/bin/python3 -c "import json,sys; print(json.load(sys.stdin).get('jobId',''))" 2>/dev/null)
  [ -n "$JID" ] && break
  sleep 5
done
[ -z "$JID" ] && { echo "FATAL: لم تنطلق المهمة بعد 4 محاولات"; exit 1; }
echo "jobId=$JID"

echo "== 4) المراقبة (محاولتان إن مات السيرفر) =="
FINAL=""
for attempt in 1 2; do
  [ -z "$JID" ] && break
  LOST=0
  for i in $(seq 1 50); do
    sleep 10
    R=$(curl -s -m 8 "http://localhost:3000/api/images/garment-swap?jobId=$JID" \
      | /home/z/.venv/bin/python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('status','?'),'|',(d.get('stageAr') or d.get('stage') or '')[:50],'|',(d.get('error') or '')[:50])" 2>/dev/null)
    if [ -z "$R" ]; then
      LOST=$((LOST+1))
      echo "[$i] لا استجابة ($LOST/3)"
      [ "$LOST" -ge 3 ] && { echo "السيرفر مات أثناء المهمة"; break; }
      continue
    fi
    LOST=0
    echo "[$i] $R"
    case "$R" in done*|failed*|error*) break;; esac
  done
  FINAL=$(curl -s -m 8 "http://localhost:3000/api/images/garment-swap?jobId=$JID" 2>/dev/null)
  echo "$FINAL" | rg -q '"status":"(done|error|failed)"' && break
  # المهمة ضاعت مع موت السيرفر — أعد إطلاقها
  echo "== إعادة إطلاق المهمة (محاولة $attempt فشلت) =="
  JID=""
  for try in 1 2 3; do
    C=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://localhost:3000/login)
    if [ "$C" != "200" ]; then
      setsid nohup bash scripts/start-production.sh > /tmp/web-e2e.log 2>&1 < /dev/null &
      for i in $(seq 1 40); do sleep 5; C=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 http://localhost:3000/login); [ "$C" = "200" ] && break; done
    fi
    # أعد توليد الصور إن محت لأن كل إعادة تدوير تمسح data/
    [ -f data/uploads/test-person.jpg ] || bun scripts/gen-garment-test-images.mjs 2>/dev/null | tail -1
    [ -f data/uploads/test-garment.jpg ] || bun scripts/gen-garment-ref-worn.mjs 2>/dev/null | tail -1
    JOB=$(curl -s -m 20 -X POST http://localhost:3000/api/images/garment-swap \
      -H "Content-Type: application/json" \
      -d '{"sourcePath":"data/uploads/test-person.jpg","garmentPaths":["data/uploads/test-garment.jpg"],"mappings":[{"sourceIndex":0,"refIndex":0,"refImage":0}],"async":true}')
    JID=$(echo "$JOB" | /home/z/.venv/bin/python3 -c "import json,sys; print(json.load(sys.stdin).get('jobId',''))" 2>/dev/null)
    [ -n "$JID" ] && { echo "jobId جديد=$JID"; break; }
    sleep 5
  done
done

echo "== 5) النتيجة =="
curl -s -m 8 "http://localhost:3000/api/images/garment-swap?jobId=$JID" \
  | /home/z/.venv/bin/python3 -c "
import json,sys
d=json.load(sys.stdin)
print('status:', d.get('status'))
r=d.get('result') or {}
if isinstance(r, dict): print('result url:', r.get('url'), '| size:', r.get('size'))
print('error:', d.get('error'))
print('message:', (d.get('message') or '')[:100])
"
ls -la data/results/ 2>/dev/null | tail -3
