#!/usr/bin/env bash
# =============================================================================
# test-triple-swap.sh — الاختبار الموثّق لإعادة تبديل الملابس الثلاثي (API-level)
#
# السياق (worklog 2026-11-27/28): بلاغ المالك «الملابس لم تبدل للأشخاص المحددين
# جميعاً» + «ظل أسود أعلى الجبة». السيناريو: صورة تجمّع بـ6 أشخاص، تحديد 3:
#   • المرأة الطويلة (معطف أحمر + غطاء أسود) ← الفستان الأحمر  (sourceIndex 0 —
#     أكبر وجه في الصورة؛ الغطاء الأسود يبقى عبر keepHeadwear:true)
#   • المرأة بالحجاب الأحمر ← الجينز الأزرق (sourceIndex 1)
#   • الولد الأوسط بالمعطف الكحلي ← الهودي الأخضر (sourceIndex 3)
# الترتيب = الأكبر وجهاً أولاً (_detect_sorted في server.py — نفس ترتيب
# /detect-persons الذي يعرضه الواجهة). ملف المراجع: data/uploads/ref-*-worn.png
#
# بروتوكول 429 (موثّق في worklog): قبل الإطلاق مسحة دنيا واحدة
# (scripts/probe-image-edit.mjs). إن فشلت → لا إطلاق (خروج برمز 2).
# إن نجحت → إطلاق فوري ثم استقصاء حتى done/error.
#
# الاستخدام:
#   bash scripts/test-triple-swap.sh [--skip-probe]
# المخرجات: /tmp/triple-swap-<jobId>.json + طباعة الحالة النهائية
# =============================================================================
set -u
cd "$(dirname "$0")/.."
APP="http://localhost:3000"
JAR="$(mktemp)"
SKIP_PROBE="${1:-}"

echo "== 1) فحص الخدمات =="
curl -sf -o /dev/null "$APP/login" || { echo "FATAL: الخادم الرئيسي لا يستجيب على 3000"; exit 3; }
curl -sf http://localhost:3030/health | grep -q '"swap_ready":true' || { echo "FATAL: خدمة الوجه غير جاهزة (inswapper)"; exit 3; }
echo "OK: الخادم 3000 + face-swap جاهزة"

echo "== 2) تسجيل الدخول (mohamed) =="
LOGIN_CODE=$(curl -s -o "$JAR.login" -w '%{http_code}' -c "$JAR" -H 'Content-Type: application/json' \
  -d '{"username":"mohamed","password":"1970"}' "$APP/api/auth/login")
[ "$LOGIN_CODE" = "200" ] || { echo "FATAL: فشل تسجيل الدخول ($LOGIN_CODE): $(cat "$JAR.login" | head -c 300)"; exit 3; }
echo "OK: جلسة موثّقة"

echo "== 3) المسحة الدنيا لمزوّد الصور =="
if [ "$SKIP_PROBE" != "--skip-probe" ]; then
  if ! node scripts/probe-image-edit.mjs > "$JAR.probe" 2>&1; then
    echo "PROBE-429: المزوّد ما زال مقيّداً — لا إطلاق (بروتوكول العمل). التفاصيل:"
    grep -m1 'probe\] ERROR\|status 429' "$JAR.probe" || tail -3 "$JAR.probe"
    exit 2
  fi
  echo "PROBE-OK: المزوّد يقبل التوليد — إطلاق المهمة الحقيقية"
else
  echo "--skip-probe: تجاوز المسحة بطلب صريح"
fi

echo "== 4) إطلاق مهمة التبديل الثلاثي (async) =="
JOB_RESP="$JAR.job"
POST_CODE=$(curl -s -o "$JOB_RESP" -w '%{http_code}' -b "$JAR" -H 'Content-Type: application/json' \
  --max-time 120 -d @- "$APP/api/images/garment-swap" <<'JSON'
{
  "sourcePath": "data/uploads/mwza8z7m-07042cd50ba4.jpg",
  "garmentPaths": [
    "data/uploads/ref-red-dress-worn.png",
    "data/uploads/ref-blue-denim-worn.png",
    "data/uploads/ref-green-hoodie-worn.png"
  ],
  "mappings": [
    { "sourceIndex": 0, "refIndex": 0, "refImage": 0 },
    { "sourceIndex": 1, "refIndex": 0, "refImage": 1 },
    { "sourceIndex": 3, "refIndex": 0, "refImage": 2 }
  ],
  "numResults": 1,
  "keepHeadwear": true,
  "async": true
}
JSON
)
echo "POST → $POST_CODE: $(cat "$JOB_RESP" | head -c 400)"
JOB_ID=$(python3 -c "import json,sys; print(json.load(open('$JOB_RESP')).get('jobId',''))" 2>/dev/null)
[ -n "$JOB_ID" ] || { echo "FATAL: لم يُحصل jobId — أوقف قبل الاستقصاء"; exit 4; }
echo "JOB: $JOB_ID"

echo "== 5) الاستقصاء (حتى 15 دقيقة) =="
for i in $(seq 1 90); do
  sleep 10
  STATUS_JSON=$(curl -s -b "$JAR" "$APP/api/images/garment-swap?jobId=$JOB_ID")
  STATUS=$(echo "$STATUS_JSON" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('status') or d.get('state') or '?')" 2>/dev/null)
  STAGE=$(echo "$STATUS_JSON" | python3 -c "import json,sys; d=json.load(sys.stdin); print((d.get('stage') or d.get('stageAr') or '')[:80])" 2>/dev/null)
  echo "  [$((i*10))s] status=$STATUS stage=$STAGE"
  case "$STATUS" in
    done|succeeded|success|completed)
      echo "DONE"; echo "$STATUS_JSON" > "/tmp/triple-swap-$JOB_ID.json"
      python3 -c "import json; d=json.load(open('/tmp/triple-swap-$JOB_ID.json')); print(json.dumps(d, ensure_ascii=False, indent=1)[:2000])"
      exit 0 ;;
    error|failed)
      echo "FAILED"; echo "$STATUS_JSON" > "/tmp/triple-swap-$JOB_ID.json"
      echo "$STATUS_JSON" | head -c 600; exit 5 ;;
  esac
done
echo "TIMEOUT: المهمة لم تكتمل خلال 15 دقيقة — jobId=$JOB_ID (استقصِه يدوياً)"
exit 6
