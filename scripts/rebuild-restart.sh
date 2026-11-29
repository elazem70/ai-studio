#!/bin/bash
# rebuild-restart.sh — بناء آمن + إعادة تشغيل كاملة بالترتيب المعتمد
# (3000 → تحقق 200 → watchdog أخيرًا وهو يقلع 3030/3031 عبر الحارس)
#
# 2026-11-30 إصلاح سباق التشغيل: كان السكربت يقتل بالأسماء (next-server /
# standalone/server.js) بينما العملية الفعلية على 3000 قد تكون "bun server.js"
# — لا تطابق! فكانت العملية القديمة تبقى تحمل المنفذ، والخادم الجديد يفشل
# بـ EADDRINUSE بصمت، بينما يظهر p3000=200 من العملية القديمة بالكود القديم.
# الآن: قتل حسب المنفذ (صاحب الـ listen) + انتظار تحرّره + تحقق أن الـ PID
# الجديد هو فعلاً من استمع على 3000 بعد الإقلاع.
cd /home/z/my-project

# pid صاحب منفذ الاستماع (يقرأ ss مباشرة — لا يعتمد على اسم العملية)
port_pid() {
  ss -tlnp "sport = :$1" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | sort -u | head -1
}
kill_port() {
  local port=$1 pids
  pids=$(ss -tlnp "sport = :$port" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | sort -u)
  if [ -n "$pids" ]; then
    echo "قتل منفذ $port: pid(s)=$pids"
    kill $pids 2>/dev/null
    sleep 3
    pids=$(ss -tlnp "sport = :$port" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | sort -u)
    [ -n "$pids" ] && { echo "إجبار kill -9: $pids"; kill -9 $pids 2>/dev/null; sleep 1; }
  fi
}

echo "== قتل العمليات =="
pkill -f watchdog 2>/dev/null
pkill -f guardian 2>/dev/null
pkill -f "server.py" 2>/dev/null
pkill -f "next-server" 2>/dev/null
pkill -f "standalone/server.js" 2>/dev/null
# الإصلاح الحاسم: اقتل صاحب المنفذ مهما كان اسمه (bun server.js / node / ...)
kill_port 3000
sleep 1
LEFT=$(port_pid 3000)
[ -n "$LEFT" ] && { echo "خطأ: منفذ 3000 ما زال مشغولاً بـ pid=$LEFT — توقف"; exit 1; }
ps aux | grep -E "next-server|guardian|watchdog|server\.py" | grep -v grep | wc -l

echo "== بناء =="
rm -f .next/lock
NODE_OPTIONS="--max-old-space-size=1792" bun run build > /tmp/build.log 2>&1
RC=$?
echo "build_rc=$RC"
tail -2 /tmp/build.log
[ $RC -ne 0 ] && exit 1

echo "== تشغيل 3000 =="
( setsid nohup node .next/standalone/server.js > /tmp/next3000.log 2>&1 & )
sleep 8
C3000=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3000 --max-time 10)
echo "p3000=$C3000"
[ "$C3000" != "200" ] && { echo "3000 لم يجهز — توقف"; exit 1; }
# تحقق أن من يستمع الآن هو خادم جديد فعلاً (وليس بقايا عملية قديمة)
NEWPID=$(port_pid 3000)
if rg -q "EADDRINUSE" /tmp/next3000.log 2>/dev/null; then
  echo "خطأ: EADDRINUSE في سجل الإقلاع — الخادم القديم ما زال على المنفذ — توقف"
  exit 1
fi
echo "p3000_newpid=$NEWPID"

echo "== watchdog أخيرًا =="
( setsid nohup bash scripts/watchdog.sh > /tmp/watchdog.log 2>&1 & )
sleep 22
echo "p3030=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3030/health --max-time 8) p3031=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3031/health --max-time 8)"
echo "== تم =="
