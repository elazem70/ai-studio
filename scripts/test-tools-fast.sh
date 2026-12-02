#!/bin/bash
# أدوات الصور — اختبار حقيقي لكل زر (المجموعة السريعة: sharp/upload/convert/upscale)
set -u
C=/tmp/gs-test-cookies.txt
BASE=http://localhost:3000
SRC="/uploads/mx21shvw-d5252b3c4bc1.jpg"
OUT=/home/z/my-project/data/test-outputs
mkdir -p $OUT
R=$OUT/report-fast.json
echo "{}" > $R

login() {
  rm -f $C
  curl -s -c $C -X POST $BASE/api/auth/login -H 'Content-Type: application/json' \
    -d '{"username":"mohamed","password":"1970"}' >/dev/null
}
post() { # name endpoint body
  local name="$1" ep="$2" body="$3"
  echo "--- $name ---"
  curl -s -b $C -X POST "$BASE$ep" -H 'Content-Type: application/json' -d "$body" -o /tmp/t.json -w "%{http_code}\n"
  python3 - "$name" "$R" <<'PY'
import json,sys
name, rpath = sys.argv[1], sys.argv[2]
d = json.load(open('/tmp/t.json'))
ok = ('error' not in d) and ('url' in d or 'path' in d)
rec = {"ok": ok, "method": d.get('method'), "width": d.get('width'), "height": d.get('height'), "error": d.get('error') or d.get('message'), "url": d.get('url')}
rep = json.load(open(rpath)); rep[name] = rec; json.dump(rep, open(rpath,'w'), indent=1, ensure_ascii=False)
print(json.dumps(rec, ensure_ascii=False)[:220])
PY
}

login
post crop        /api/images/crop       "{\"sourcePath\":\"$SRC\",\"left\":10,\"top\":10,\"width\":120,\"height\":150}"
post rotate      /api/images/rotate     "{\"sourcePath\":\"$SRC\",\"angle\":90}"
post flip        /api/images/flip       "{\"sourcePath\":\"$SRC\",\"direction\":\"horizontal\"}"
post sharpen     /api/images/sharpen    "{\"sourcePath\":\"$SRC\",\"amount\":40}"
post blur        /api/images/blur       "{\"sourcePath\":\"$SRC\",\"radius\":2}"
post filters     /api/images/filters    "{\"sourcePath\":\"$SRC\",\"filter\":\"grayscale\"}"
post watermark   /api/images/watermark  "{\"sourcePath\":\"$SRC\",\"text\":\"TEST WM\",\"opacity\":0.5,\"position\":\"bottom-right\"}"
post coloradjust /api/images/color-adjust "{\"sourcePath\":\"$SRC\",\"brightness\":10,\"contrast\":5,\"saturation\":8,\"hue\":0,\"temperature\":0,\"tint\":0,\"vibrance\":0,\"exposure\":0}"
post upscale2K   /api/images/upscale    "{\"sourcePath\":\"$SRC\",\"target\":\"twoK\"}"

# upload (multipart)
echo "--- upload ---"
cp /home/z/my-project/data/uploads/mx21shvw-d5252b3c4bc1.jpg /tmp/upload-test.jpg
curl -s -b $C -X POST $BASE/api/images/upload -F "file=@/tmp/upload-test.jpg" -o /tmp/t.json -w "%{http_code}\n"
python3 - <<'PY'
import json
d = json.load(open('/tmp/t.json'))
ok = 'path' in d and 'url' in d
print(json.dumps({"ok": ok, "path": d.get('path'), "width": d.get('width'), "height": d.get('height'), "error": d.get('error') or d.get('message')}, ensure_ascii=False)[:220])
rep = json.load(open('/home/z/my-project/data/test-outputs/report-fast.json'))
rep['upload'] = {"ok": ok, "path": d.get('path'), "error": d.get('error') or d.get('message')}
json.dump(rep, open('/home/z/my-project/data/test-outputs/report-fast.json','w'), indent=1, ensure_ascii=False)
PY

# convert (raw byte body — the UI sends xhr.send(File) = raw bytes, NOT multipart)
echo "--- convert (webp) ---"
curl -s -b $C --max-time 120 -X POST "$BASE/api/images/convert?filename=test.jpg&size=24000&targetFormat=webp&quality=high&upscale=1&sharpen=1&denoise=0&colorEnhance=0&boost=0&normalize=0" --data-binary @/tmp/upload-test.jpg -H "Content-Type: application/octet-stream" -o /tmp/t.json -w "%{http_code}\n"
TASKID=$(python3 -c "import json;print(json.load(open('/tmp/t.json')).get('taskId',''))")
echo "taskId=$TASKID"
if [ -n "$TASKID" ]; then
  for i in $(seq 1 60); do
    sleep 2
    curl -s -b $C "$BASE/api/task/status?id=$TASKID" -o /tmp/t2.json
    ST=$(python3 -c "import json;d=json.load(open('/tmp/t2.json'));print(d.get('status',''))")
    if [ "$ST" = "done" ] || [ "$ST" = "error" ]; then break; fi
  done
  python3 - <<'PY'
import json
d = json.load(open('/tmp/t2.json'))
ok = d.get('status') == 'done' and bool(d.get('result',{}).get('url') or d.get('result',{}).get('path'))
print(json.dumps({"ok": ok, "status": d.get('status'), "result": {k: d.get('result',{}).get(k) for k in ('url','width','height','format','method')}, "error": d.get('error')}, ensure_ascii=False)[:260])
rep = json.load(open('/home/z/my-project/data/test-outputs/report-fast.json'))
rep['convert'] = {"ok": ok, "status": d.get('status'), "error": d.get('error'), "url": (d.get('result') or {}).get('url')}
json.dump(rep, open('/home/z/my-project/data/test-outputs/report-fast.json','w'), indent=1, ensure_ascii=False)
PY
fi
echo "=== FAST GROUP DONE ==="
python3 -c "
import json
rep = json.load(open('/home/z/my-project/data/test-outputs/report-fast.json'))
fails = [k for k,v in rep.items() if not v.get('ok')]
print('PASS:', len(rep)-len(fails), ' FAIL:', fails)
"