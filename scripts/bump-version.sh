#!/bin/bash
# bump-version.sh — محرك ترقيم الإصدارات الموحد (2026-11-09)
# المصدر الرسمي للإصدار: package.json → "version"
# كل التسميات الديناميكية تقرأ منه مباشرة (backup.ts → AI-Studio-v<version>.tar.gz).
#
# الاستخدام:
#   bump-version.sh <major|minor|patch> [--dry-run]      ترقية يدوية صريحة
#   bump-version.sh classify "نص رسالة الالتزام" [--dry-run]  تصنيف رسالة فقط
#
# قواعد المالك (2026-11-09): major عند تعديل جوهري، minor عند ميزة جديدة.
# الإصلاحات الصغيرة/الصيانة لا ترفع الرقم (قرار المالك).
# قاعدة المالك (2026-11-15): سقف الرقم الثاني هو 10 — عند بلوغ الإصدار x.10.z
# فإن أي ترقيم بعده (minor أو patch أو major) ينتقل إلى (x+1).0.0
# مثال: 6.10.0 ← 7.0.0، ثم تبدأ سلسلة 7 من 7.0.0 حتى 7.10.0 ← 8.0.0.
set -u
P="$(cd "$(dirname "$0")/.." && pwd)"
cd "$P"
PKG="package.json"

cur() { node -p "require('./$PKG').version" 2>/dev/null || sed -nE 's/.*"version": *"([^"]+)".*/\1/p' "$PKG" | head -1; }

bump() { # bump <x.y.z> <major|minor|patch> → يطبع الرقم الجديد
  local v="$1" t="$2" a b c
  a=${v%%.*}; rest=${v#*.}; b=${rest%%.*}; c=${rest#*.}
  # قاعدة سقف الرقم الثاني (المالك 2026-11-15): عند b>=10 أي ترقيم → (a+1).0.0
  if [ "${b:-0}" -ge 10 ] 2>/dev/null; then
    echo "$((a+1)).0.0"
    return
  fi
  case "$t" in
    major) echo "$((a+1)).0.0" ;;
    minor) echo "$a.$((b+1)).0" ;;
    patch) echo "$a.$b.$((c+1))" ;;
  esac
}

apply() { # apply <old> <new> — تعديل سطري دقيق (بلا إعادة تنسيق الملف)
  sed -i "s/\"version\": *\"$1\"/\"version\": \"$2\"/" "$PKG"
  [ "$(cur)" = "$2" ] || { echo "ERROR: apply failed ($1 → $2)" >&2; return 1; }
}

MODE="${1:-}"
case "$MODE" in
  classify)
    MSG="${2:-}"
    DRY="${3:-}"
    OLD=$(cur)
    t="none"
    # تجاوز صريح بالبادئة
    case "$MSG" in
      major:*|MAJOR:*) t="major" ;;
      minor:*|MINOR:*) t="minor" ;;
    esac
    # تعديل جوهري (درجة أولى على الكلمة المفتاحية)
    if [ "$t" = "none" ] && echo "$MSG" | grep -qiE "جوهرية|جوهري|breaking|rewrite|إعادة كتابة|إعادة بناء كاملة|MAJOR"; then
      t="major"
    fi
    # ميزة جديدة — عبارة صريحة فقط (بلاغ المالك 2026-11-16: كلمة الدعمِ
    # المجردة كانت ترفع الرقم مع كل إصلاح يذكرها عابرًا مثل «دعم الفرع»)
    if [ "$t" = "none" ] && echo "$MSG" | grep -qiE "ميزة|feat|feature|إضافة أداة|إضافة ميزة|إضافة دعم|دعم جديد|MINOR"; then
      t="minor"
    fi
    if [ "$t" = "none" ]; then
      echo "no-bump (old=$OLD)"
      exit 0
    fi
    NEW=$(bump "$OLD" "$t")
    if [ "$DRY" = "--dry-run" ]; then
      echo "$OLD → $NEW ($t) [dry]"
    else
      apply "$OLD" "$NEW" && echo "$OLD → $NEW ($t)"
    fi
    ;;
  next)
    # قرار المالك 2026-11-30 — مخطط عشري لأي تحديث أو تعديل:
    # الثالث +1؛ عند بلوغه 10 وإضافة جديدة يصفر ويرفع الثاني؛
    # وعند بلوغ الثاني 10 وإضافة جديدة يصفر ويرفع الأول.
    # أمثلة: 6.2.10 → 6.3.0 · 6.3.10 → 6.4.0 · 6.10.10 → 7.0.0
    DRY="${2:-}"
    OLD=$(cur)
    a=${OLD%%.*}; rest=${OLD#*.}; b=${rest%%.*}; c=${rest#*.}
    c=$((c+1))
    if [ "$c" -gt 10 ]; then c=0; b=$((b+1)); fi
    if [ "$b" -gt 10 ]; then b=0; a=$((a+1)); fi
    NEW="$a.$b.$c"
    if [ "$DRY" = "--dry-run" ]; then
      echo "$OLD → $NEW (next) [dry]"
    else
      apply "$OLD" "$NEW" && echo "$OLD → $NEW (next)"
    fi
    ;;
  major|minor|patch)
    DRY="${2:-}"
    OLD=$(cur)
    NEW=$(bump "$OLD" "$MODE")
    if [ "$DRY" = "--dry-run" ]; then
      echo "$OLD → $NEW ($MODE) [dry]"
    else
      apply "$OLD" "$NEW" && echo "$OLD → $NEW ($MODE)"
    fi
    ;;
  *)
    echo "usage: bump-version.sh <major|minor|patch> [--dry-run]"
    echo "       bump-version.sh classify \"<commit subject>\" [--dry-run]"
    echo "current: $(cur)"
    exit 1
    ;;
esac
