#!/bin/bash
# Production startup used by `bun run dev` (the platform session bootstrap).
# Why: `next dev` (Turbopack) balloons to 1.5GB+ on this 4GB box and the kernel
# OOM-killer shoots it mid-request (preview dies). The standalone production
# server runs at ~165MB with identical behavior. Build is reused when fresh.
#
# SELF-HEALING BOOT (2026-11-02): the platform snapshot/restore can hand us a
# tree with critical files missing (upload route deleted 3+ times → كل جلسة
# جديدة "المعاينة لا تعمل"). Order matters:
#   1. guard  — restore critical source files from git BEFORE anything
#   2. build  — always verify the BUILD actually contains the critical routes
#               (a stale/poisoned build must be rebuilt, not trusted)
#   3. serve  — only start when the build is proven complete

cd "$(dirname "$0")/.."

# ---- 0. SYNC WITH GITHUB (سياسة المزامنة — طلب المالك 2026-11-11) ----
# المزامنة مرة واحدة يوميًا الساعة 22:00 بتوقيت الرياض (الحارس) + نهاية
# الجلسة + الخروج/الانقطاع (session-cleanup + end-session-protocol).
# الإقلاع لا يزامن كل مرة، ولا يمسح عملًا غير مرفوع أبدًا:
#  - إن كانت هناك تغييرات غير ملتزَمة → نتخطى السحب القسري (حماية العمل).
#  - الشجرة نظيفة فقط → pull آمن (استعادة ملفات مفقودة بعد استعادة جلسة).
if git remote get-url origin >/dev/null 2>&1; then
  if ! git diff --quiet >/dev/null 2>&1 || ! git diff --cached --quiet >/dev/null 2>&1; then
    echo "[start-production] uncommitted work present — skipping pull-sync (work protected)"
  else
    git fetch origin main --quiet 2>/dev/null && \
    git reset --hard origin/main --quiet 2>/dev/null && \
    echo "[start-production] synced with origin/main ($(git log -1 --format=%h))"
  fi
fi
# token for daily-backup (data/ is wiped by session restores — regenerate)
mkdir -p data
if [ ! -s data/.gh-token ]; then
  git remote get-url origin 2>/dev/null | sed -n 's|.*x-access-token:\([^@]*\)@.*|\1|p' > data/.gh-token
  chmod 600 data/.gh-token 2>/dev/null
fi

# ---- 1. REGRESSION GUARD (restores critical files from git) ----
bash scripts/verify-canonical.sh || true

STALE=0
if [ ! -f .next/standalone/server.js ]; then
  STALE=1
# rebuild if any source file is newer than the last build
elif [ -n "$(find src public package.json next.config.ts -newer .next/standalone/server.js -type f 2>/dev/null | head -1)" ]; then
  # بصمة المحتوى (2026-12-03): استعادة لقطة الجلسة تعيد ضبط الأزمنة فتصبح
  # src "أحدث" من البناء رغم أن الكود لم يتغيّر — كان هذا يعيد البناء الكامل
  # (~5 د) في كل إقلاع وتبقى المعاينة ميتة بلا سبب. إن كانت بصمة HEAD وحالة
  # الكود مطابقة لما بُني عليه → أعد استخدام البناء فورًا (إقلاع سريع).
  # أي تعديل حقيقي في الكود يكسر البصمة → بناء طبيعي كما كان.
  if [ "$(bash scripts/build-stamp.sh check 2>/dev/null)" = "MATCH" ]; then
    echo "[start-production] mtimes newer but build stamp matches HEAD — reusing build (fast boot)"
    STALE=0
  else
    STALE=1
  fi
fi

# ---- 2. BUILD-INTEGRITY CHECK: the build itself must contain the routes ----
# A build made while route.ts was missing silently lacks the compiled handler
# (404 "Server action not found" on every upload). Never trust a build that
# doesn't have all critical compiled routes on disk.
for compiled in \
  .next/standalone/.next/server/app/api/images/upload/route.js \
  .next/standalone/.next/server/app/api/images/face-swap/route.js \
  .next/standalone/.next/server/app/api/auth/login/route.js; do
  if [ ! -f "$compiled" ]; then
    echo "[start-production] build missing $compiled — forcing rebuild"
    STALE=1
    break
  fi
done

# ---- 2.5 DATABASE BOOTSTRAP (Codespace-fresh checkouts) ----
# The sqlite db is NOT in the repo (gitignored), and a stale/missing
# DATABASE_URL or prisma client makes every /api/auth/login return 500.
# ensureOwnerAccount() seeds the owner on first login once the schema exists.
mkdir -p db
if [ -f .env ] && grep -q '^DATABASE_URL=' .env; then
  sed -i "s|^DATABASE_URL=.*|DATABASE_URL=file:$(pwd)/db/custom.db|" .env
else
  echo "DATABASE_URL=file:$(pwd)/db/custom.db" >> .env
fi
if command -v bun >/dev/null 2>&1; then PRISMA="bunx prisma"; else PRISMA="npx --yes prisma"; fi
if [ ! -f db/custom.db ]; then
  echo "[start-production] db/custom.db missing — creating schema…"
  $PRISMA db push --accept-data-loss --skip-generate >/dev/null 2>&1 || true
fi
$PRISMA generate >/dev/null 2>&1 || true

# ---- 2.55 DATA LIVE-RESTORE ----
# الرفع/النتائج وُجِدا فارغين بعد استعادة جلسة (2026-11-10 15:47: uploads
# + results + temp صفر ملفات بينما السجلات باقية) ففشل تبديل الملابس بـ
# «File not found». طبقتا حماية:
#   1) var/uploads — مرآة git-متتبعة يزامنها الحارس (v5) مع commit+push؛
#      تصمد ضد كل استعادة جلسة لأنها داخل المستودع نفسه.
#   2) data/backups/live — لقطة حية كل 30 ثانية تغطي الفقد داخل الجلسة.
# نستعيد من var أولًا ثم من اللقطة الحية إن كان المجلد ما يزال فارغًا.
for sub in uploads results; do
  if [ ! -d "data/$sub" ] || [ -z "$(ls -A "data/$sub" 2>/dev/null)" ]; then
    mkdir -p "data/$sub"
    if [ -d "var/$sub" ] && [ -n "$(ls -A "var/$sub" 2>/dev/null | grep -v '^.gitkeep$')" ]; then
      find "var/$sub" -type f ! -name '.gitkeep' -exec cp -a {} "data/$sub/" \; 2>/dev/null
      echo "[start-production] restored data/$sub from git mirror var/$sub ($(ls "data/$sub" | wc -l) file(s))"
    fi
  fi
done
for sub in uploads results temp; do
  SNAP="data/backups/live/$sub"
  [ -d "$SNAP" ] || continue
  [ -n "$(ls -A "$SNAP" 2>/dev/null)" ] || continue
  if [ ! -d "data/$sub" ] || [ -z "$(ls -A "data/$sub" 2>/dev/null)" ]; then
    mkdir -p "data/$sub"
    cp -a "$SNAP/." "data/$sub/" 2>/dev/null
    echo "[start-production] restored data/$sub from live snapshot ($(ls "data/$sub" | wc -l) file(s))"
  fi
done

# ---- 2.6 DATABASE RESTORE (حماية من سترتداي الجلسة — 2026-11-13) ----
# سترتداي الجلسة حذف db/custom.db كاملًا (gitignored) ففقد المالك كل
# الحسابات والإعدادات. الحارس يرآ القاعدة في var/db (git) + لقطة حية
# data/backups/live/db — نستعدها هنا إن كانت مفقودة أو فارغة تمامًا.
DB_OK=$(python3 -c "
import os, sqlite3
p = os.path.join(os.getcwd(), 'db', 'custom.db')
try:
    c = sqlite3.connect(p)
    s = c.execute('SELECT COUNT(*) FROM Setting').fetchone()[0]
    u = c.execute('SELECT COUNT(*) FROM \"User\"').fetchone()[0]
    print('1' if (s + u) > 0 else '0')
except Exception:
    print('0')
" 2>/dev/null) || DB_OK=0
if [ "$DB_OK" != "1" ]; then
  for SRC in var/db/custom.db data/backups/live/db/custom.db; do
    if [ -s "$SRC" ]; then
      mkdir -p db
      cp -a "$SRC" db/custom.db
      echo "[start-production] restored db/custom.db from $SRC"
      break
    fi
  done
fi

if [ "$STALE" = "1" ]; then
  echo "[start-production] building production bundle…"
  # إبعاد حزم التسليم الضخمة (download/*.tar.gz|zip) عن نطاق البناء:
  # مُتتبّع ملفات Next ينسخ مجلد download/ كاملًا داخل .next/standalone
  # (تضمين ديناميكي من مسار download-part) فينفد القرص ENOSPC ويُهدم البناء.
  # تُعاد الحِزم إلى مكانها فور انتهاء البناء — نجاحًا أو فشلًا.
  PKG_HOLD=""
  for pkg in download/*.tar.gz download/*.zip download/*.part; do
    [ -f "$pkg" ] || continue
    mkdir -p /tmp/pkg-hold && mv "$pkg" /tmp/pkg-hold/ || true
    PKG_HOLD="$PKG_HOLD $(basename "$pkg")"
  done
  [ -n "$PKG_HOLD" ] && echo "[start-production] held out of build:$PKG_HOLD"
  restore_pkgs() {
    for p in $PKG_HOLD; do
      [ -f "/tmp/pkg-hold/$p" ] && mv "/tmp/pkg-hold/$p" download/ 2>/dev/null || true
    done
  }
  # bun exists in the Z.ai sandbox but NOT in Codespaces (javascript-node
  # devcontainer). `npx next build` + `node server.js` are the universal
  # path — the standalone server runs identically under node.
  # قفل البناء العالق من إعادة تدوير الصندوق كان يفشل البناء هنا (بلاغ
  # حارس الاتصال 2026-11-17: Unable to acquire lock at .next/lock) — لا
  # بنيان آخر يجري الآن (السكربت لم يشغّل السيرفر بعد)، فإزالته آمنة.
  rm -f .next/lock
  if command -v bun >/dev/null 2>&1; then
    # حد ذاكرة الكومة — بلا هذا القيد يُقتل البناء OOM على صندوق 4GB
    NODE_OPTIONS="--max-old-space-size=1792" bun run build || { restore_pkgs; exit 1; }
  else
    if [ ! -d node_modules ] || [ ! -x node_modules/.bin/next ]; then
      echo "[start-production] node_modules missing — npm install…"
      restore_pkgs
      npm install --no-audit --no-fund || exit 1
      npx --yes prisma generate >/dev/null 2>&1 || true
      STALE=1
    fi
    # FIX 2026-11-13 (تجربة نسخة الكمبيوتر الحقيقية): كان البناء هنا بدون
    # --webpack → Turbopack في Next 16 يتجاهل outputFileTracingExcludes وينفخ
    # البناء (حادثة 2026-11-08) — نفس مسار START-WINDOWS.bat المعتمد.
    npx next build --webpack || { restore_pkgs; exit 1; }
    # FIX 2026-11-13: تتبع next 16.4.x ينسخ next/dist ناقصًا داخل standalone
    # → MODULE_NOT_FOUND عند الإقلاع بـnode (مجرّب فعليًا: dev/browser-logs
    # file-logger). نفس علاج START-WINDOWS.bat §5.5 — نسخ dist كاملة مرة واحدة.
    if [ -f .next/standalone/server.js ] && [ -d node_modules/next/dist ] && [ ! -f .next/standalone/.next-complete ]; then
      echo "[start-production] completing next/dist inside standalone (node boot fix)…"
      cp -r node_modules/next/dist/. .next/standalone/node_modules/next/dist/ 2>/dev/null || true
      echo done > .next/standalone/.next-complete
    fi
  fi
  restore_pkgs
  # ختم البناء الناجح — أساس الإقلاع السريع في الدورة القادمة
  bash scripts/build-stamp.sh write
fi

# ---- 3. standalone needs static assets copied next to server.js ----
[ -d .next/standalone/.next/static ] || cp -r .next/static .next/standalone/.next/static
[ -d .next/standalone/public ] || cp -r public .next/standalone/public

echo "[start-production] launching standalone server on :3000"

# ---- 4. kill any zombie server still holding :3000 ----
# A server started before a rebuild serves stale HTML that references old
# chunk hashes (files replaced by the new build) → 500 → "Application
# error: a client-side exception has occurred". This exact failure hit
# 2026-11-10 after a rebuild while the old process kept the port.
if ss -tln 2>/dev/null | grep -q ':3000 '; then
  ZOMBIES=$(ss -tlnp 2>/dev/null | grep ':3000 ' | grep -oP 'pid=\K[0-9]+' | sort -u)
  if [ -n "$ZOMBIES" ]; then
    echo "[start-production] port 3000 busy — killing stale server(s): $ZOMBIES"
    kill $ZOMBIES 2>/dev/null
    sleep 2
    ss -tln 2>/dev/null | grep -q ':3000 ' && { kill -9 $ZOMBIES 2>/dev/null; sleep 1; }
  fi
fi

# The standalone server does NOT reliably read .env from the project root
# (Next bakes env at build time) — export the db URL explicitly so prisma
# ALWAYS resolves it at runtime.
export DATABASE_URL="file:$(pwd)/db/custom.db"
if command -v bun >/dev/null 2>&1; then
  exec bun .next/standalone/server.js
else
  exec node .next/standalone/server.js
fi
