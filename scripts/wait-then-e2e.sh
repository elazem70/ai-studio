#!/bin/bash
# wait-then-e2e.sh — ينتظر تحرر قفل garment-swap (جلسة المالك الحية) ثم يشغل E2E
# المسبار: POST بربط صغير يرجع needsConfirmation أو busy — لا يشغل مهمة ثقيلة.
cd /home/z/my-project
PAYLOAD='{"sourcePath":"data/uploads/hw-multi-source.jpg","garmentPaths":["data/uploads/hw-multi-hijabi.jpg","data/uploads/hw-multi-bare.jpg"],"mappings":[{"sourceIndex":0,"refIndex":0,"refImage":"data/uploads/hw-multi-hijabi.jpg"},{"sourceIndex":1,"refIndex":1,"refImage":"data/uploads/hw-multi-bare.jpg"}],"numResults":1}'
for i in $(seq 1 30); do
  R=$(curl -s -m 90 -X POST http://localhost:3000/api/images/garment-swap \
      -H "Content-Type: application/json" -d "$PAYLOAD")
  if echo "$R" | grep -q '"busyWith"'; then
    echo "[$(date +%H:%M:%S)] مشغول (محاولة $i/30) — انتظار 45ث"
    sleep 45
  else
    echo "[$(date +%H:%M:%S)] القفل حر — إطلاق E2E"
    echo "$R" | head -c 300; echo
    exec node scripts/test-headwear-multi-e2e.cjs
  fi
done
echo "انتهت المهلة 30×45ث — القفل ما زال مشغولًا"
exit 1
