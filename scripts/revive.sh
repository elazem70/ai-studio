#!/bin/bash
# revive.sh — أمر الإحياء الواحد (للمالك: من الهاتف يرسل «أحي المشروع» فيُنفَّذ هذا السكربت)
# يعيد المشروع للعمل من أي حالة: قاعدة بيانات مفقودة، ملفات محذوفة، بناء ناقص، خدمات ميتة.
# آمن للتشغيل المتكرر. الاستخدام: bash /home/z/my-project/scripts/revive.sh
cd "$(dirname "$0")/.."
SPAWN=/home/z/.venv/bin/python3/scripts
PY=/home/z/.venv/bin/python3
[ -x "$PY" ] || PY=python3

echo "== 1) إصلاح أضرار التدوير =="
[ -f var/db/custom.db ] && [ ! -f db/custom.db ] && mkdir -p db && cp var/db/custom.db db/custom.db && echo "- القاعدة استُعيدت من المرآة"
mkdir -p data/uploads data/results data/backups/live/uploads data/backups/live/results scripts/test-assets
# سجل إحياء الويب — مسار مطلق في /tmp (بروتوكول الحارس 2026-11-28):
# daemon-spawn.py يعمل chdir("/") قبل فتح السجل فالمسار النسبي ينكسر.
touch /tmp/web-restart.log data/web-restart.log
D=$(git status --porcelain 2>/dev/null | awk '$1=="D"{print $2}')
[ -n "$D" ] && echo "$D" | xargs git checkout -- && echo "- ملفات متتبعة استُعادت: $(echo "$D" | wc -l)"

echo "== 2) فحص الخدمات =="
code3000=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:3000/)
ok3030=$(curl -s --max-time 4 http://localhost:3030/health | grep -c '"ok":true')
ok3031=$(curl -s --max-time 4 http://localhost:3031/health | grep -c '"ok":true')
echo "قبل: 3000=$code3000/3030=$ok3030/3031=$ok3031"

echo "== 3) إحياء الميت =="
if [ "$code3000" != "200" ]; then
  echo "- إحياء 3000 (يعيد البناء ذاتيًا إن لزم)..."
  $PY scripts/daemon-spawn.py /tmp/web-restart.log bash scripts/start-production.sh
  for i in $(seq 1 36); do
    sleep 5
    code3000=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:3000/)
    [ "$code3000" = "200" ] && break
  done
fi
[ "$ok3030" = "0" ] && { echo "- إحياء 3030..."; $PY scripts/daemon-spawn.py /tmp/face-swap-pro.log $PY mini-services/face-swap-pro/server.py; sleep 8; }
[ "$ok3031" = "0" ] && { echo "- إحياء 3031..."; $PY scripts/daemon-spawn.py /tmp/object-remover.log $PY mini-services/object-remover/server.py; sleep 8; }

echo "== 4) الحارس المحلي =="
bash scripts/watchdog.sh

echo "== النتيجة النهائية =="
echo "3000=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 http://localhost:3000/)/3030=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' http://localhost:3030/health)/3031=$(curl -s --max-time 4 -o /dev/null -w '%{http_code}' http://localhost:3031/health)"
