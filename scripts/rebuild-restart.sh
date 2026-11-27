#!/bin/bash
# rebuild-restart.sh — بناء آمن + إعادة تشغيل كاملة بالترتيب المعتمد
# (3000 → تحقق 200 → watchdog أخيرًا وهو يقلع 3030/3031 عبر الحارس)
cd /home/z/my-project
echo "== قتل العمليات =="
pkill -f watchdog 2>/dev/null
pkill -f guardian 2>/dev/null
pkill -f "server.py" 2>/dev/null
pkill -f "next-server" 2>/dev/null
pkill -f "standalone/server.js" 2>/dev/null
sleep 2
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

echo "== watchdog أخيرًا =="
( setsid nohup bash scripts/watchdog.sh > /tmp/watchdog.log 2>&1 & )
sleep 22
echo "p3030=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3030/health --max-time 8) p3031=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3031/health --max-time 8)"
echo "== تم =="
