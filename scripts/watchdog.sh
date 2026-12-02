#!/bin/bash
# watchdog.sh — (v3, 2026-11-11) مُطلِق وكيل مراقبة السيرفر.
#
# تاريخيًا كان هذا السكربت حلقة مراقبة مستقلة تُشغَّل يدويًا كل جلسة. النتيجة:
# حلقتان (هذا + scripts/face-swap-guardian.py) تعيدان التشغيل معًا → سباقات
# EADDRINUSE، والأهم: الحارس لم يكن يعمل إطلاقًا في بعض الجلسات فسأل المالك
# «لماذا لم يعيد وكيل المراقبة التشغيل؟».
#
# الآن: هذا السكربت مجرد مُطلِق آمن للتشغيل المتكرر — يشغّل الحارس v7 إن لم
# يكن يعمل (flock dedupe داخل الحارس نفسه)، والحارس هو المالك الوحيد للمراقبة:
#   - فحص عميق للويب :3000 (HTML + ملفات chunks — يلتقط «client-side exception»)
#   - منافذ :3030 (face-swap) و :3031 (object-remover)
#   - سلّم إصلاح: إعادة تشغيل → إعادة بناء كاملة عند فشل التشغيل مرتين
#   - كل فعل يُسجَّل في LogEntry فيظهر في لوحة الوكلاء وتقريرها
# الاستخدام: setsid nohup bash scripts/watchdog.sh > /tmp/watchdog.log 2>&1 &
# (كما يُقلع تلقائيًا مع كل إقلاع ويب عبر src/instrumentation-node.ts)

cd "$(dirname "$0")/.."

PY=/home/z/.venv/bin/python3
[ -x "$PY" ] || PY=python3

# إن كان الحارس يحمل القفل فلا تفعل شيئًا — مهمٌ ألا نطلق نسخة ثانية
if python3 - <<'EOF'
import fcntl, os, sys
fd = os.open("data/guardian.lock", os.O_CREAT | os.O_RDWR, 0o644)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    os.close(fd)  # أغلق فورًا — القفل حر
    sys.exit(0)   # 0 = الحارس غير موجود
except OSError:
    sys.exit(1)   # 1 = قفل محجوز — الحارس يعمل
EOF
then
  echo "[watchdog $(date +%H:%M:%S)] guardian not running — spawning v7"
  setsid nohup "$PY" scripts/face-swap-guardian.py >> /tmp/watchdog.log 2>&1 < /dev/null &
  sleep 1
else
  echo "[watchdog $(date +%H:%M:%S)] guardian already running — nothing to do"
fi
