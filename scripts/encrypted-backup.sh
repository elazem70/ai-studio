#!/bin/bash
# encrypted-backup.sh — نسخة احتياطية مشفّرة متعددة المواقع (2026-11-10)
# مستدعاة من src/lib/agents/registry.ts (مهمة الوكيل: backup-eng)
# البُنى التي يقرؤها الوكيل من المخرجات (إلزامية):
#   "Locations: X/5"        ← عدد المواقع التي وصلتها النسخة فعليًا
#   "Encrypted size: ..."   ← حجم الملف المشفّر
# المفتاح: data/.backup-key (يُولَّد أول مرة — 32 بايت عشوائية، صلاحيات 600)
set -u
P="$(cd "$(dirname "$0")/.." && pwd)"
cd "$P"

KEY_FILE="$P/data/.backup-key"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="ai-studio-backup-$STAMP.tar.gz"
ENC="$ARCHIVE.enc"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ---- المفتاح ----
mkdir -p "$(dirname "$KEY_FILE")"
if [ ! -s "$KEY_FILE" ]; then
  openssl rand -hex 32 > "$KEY_FILE" 2>/dev/null || head -c 64 /dev/urandom | xxd -p -c 64 > "$KEY_FILE"
  chmod 600 "$KEY_FILE"
fi

# ---- الأرشفة (جوهر المشروع فقط — بلا وسائط الجلسات ولا node_modules) ----
tar czf "$WORK/$ARCHIVE" \
  --exclude='node_modules' --exclude='.next' --exclude='.git' \
  --exclude='data/uploads' --exclude='data/results' --exclude='download' \
  --exclude='*.tar.gz' --exclude='*.enc' --exclude='server.log' --exclude='dev.log' \
  src scripts public prisma db mini-services tests skills \
  package.json bun.lock next.config.ts tailwind.config.ts tsconfig.json \
  postcss.config.mjs eslint.config.mjs components.json requirements.txt \
  2>/dev/null || true

if [ ! -s "$WORK/$ARCHIVE" ]; then
  echo "ERROR: archive creation failed"
  exit 1
fi

# ---- التشفير (AES-256 + PBKDF2) ----
openssl enc -aes-256-cbc -pbkdf2 -iter 100000 \
  -in "$WORK/$ARCHIVE" -out "$WORK/$ENC" -pass file:"$KEY_FILE" || {
  echo "ERROR: encryption failed"; exit 1;
}
SIZE_HUMAN="$(du -h "$WORK/$ENC" | cut -f1)"

# ---- التوزيع إلى 5 مواقع ----
LOCATIONS=(
  "/home/z/.local/share/ai-studio/backups"
  "/var/tmp/ai-studio-backups"
  "/tmp/ai-studio-backups"
  "/home/z/.cache/ai-studio-backups"
  "/home/z/my-project/download"
)
OK_COUNT=0
for loc in "${LOCATIONS[@]}"; do
  mkdir -p "$loc" 2>/dev/null || continue
  if cp "$WORK/$ENC" "$loc/$ENC" 2>/dev/null; then
    OK_COUNT=$((OK_COUNT + 1))
    # إبقاء آخر 5 نسخ في كل موقع
    ls -1t "$loc"/ai-studio-backup-*.enc 2>/dev/null | tail -n +6 | xargs -r rm -f 2>/dev/null
  fi
done

echo "Encrypted size: $SIZE_HUMAN ($ENC)"
echo "Locations: $OK_COUNT/5"
if [ "$OK_COUNT" -ge 4 ]; then
  echo "OK: encrypted backup distributed"
  exit 0
else
  echo "WARN: fewer than 4 locations reachable"
  exit 1
fi
