#!/bin/bash
# auto-restore.sh — استعادة ذاتية لحزمة سطح المكتب (2026-11-10)
# مستدعاة من /api/system/restore-backup بـ: bash auto-restore.sh --force
# تبحث عن أحدث نسخة ai-studio-backup-*.tar.gz (أو أي tar.gz) في:
#   extracted/backups  ← حيث تضع الحزمة نسخها المرفقة
#   extracted/scripts/safe-restore
#   extracted/public
# وتستعيدها إلى مجلد المشروع الجذر (ال أب من extracted).
set -u
EXTRACTED="/home/z/my-project/extracted"
TARGET="/home/z/my-project"
FORCE="${1:-}"

log() { echo "[auto-restore] $*"; }

# ---- ابحث عن أحدث أرشيف ----
NEWEST=""
for dir in "$EXTRACTED/backups" "$EXTRACTED/scripts/safe-restore" "$EXTRACTED/public"; do
  [ -d "$dir" ] || continue
  # ai-studio-backup أولًا (النسخ الرسمية) ثم أي tar.gz صالح
  candidate="$(ls -1t "$dir"/ai-studio-backup-*.tar.gz "$dir"/*.tar.gz 2>/dev/null | head -1)"
  if [ -n "$candidate" ] && [ "$(stat -c %s "$candidate" 2>/dev/null || echo 0)" -gt 1000 ]; then
    NEWEST="$candidate"
    break
  fi
done

if [ -z "$NEWEST" ]; then
  log "no backup archive found — nothing to restore"
  exit 0
fi

log "restoring: $(basename "$NEWEST") ($(du -h "$NEWEST" | cut -f1))"

# ---- الاستعادة: أعضاء الأرشيف فقط (لا مسارات مطلقة، لا .. ) ----
if tar tzf "$NEWEST" 2>/dev/null | grep -qE '(^|/)\.\./|^\s*/'; then
  log "REFUSED: archive contains unsafe paths"
  exit 1
fi

if [ "$FORCE" != "--force" ]; then
  log "dry-run OK (pass --force to apply)"
  exit 0
fi

# نسخة أمان من الحالة الحالية قبل الكتابة فوقها
SAFETY="$EXTRACTED/backups/pre-restore-$(date +%Y%m%d-%H%M%S).tar.gz"
mkdir -p "$EXTRACTED/backups" 2>/dev/null
tar czf "$SAFETY" \
  --exclude='node_modules' --exclude='.next' --exclude='.git' \
  --exclude='data/uploads' --exclude='data/results' \
  --exclude='download' --exclude='*.tar.gz' --exclude='*.enc' \
  src scripts public package.json next.config.ts tsconfig.json prisma db \
  2>/dev/null || true

# الاستعادة الفعلية — فقط المجلدات المشمولة في النسخ الاحتياطية
tar xzf "$NEWEST" -C "$TARGET" \
  --exclude='node_modules' --exclude='.next' --exclude='.git' \
  --exclude='data/uploads' --exclude='data/results' \
  2>/dev/null || { log "ERROR: extraction failed"; exit 1; }

log "OK: restored into $TARGET (safety copy: $(basename "$SAFETY"))"
exit 0
