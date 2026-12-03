#!/bin/bash
# build-stamp.sh — ختم محتوى البناء (2026-12-03: علاج «المعاينة لا تعمل»
# بعد كل إعادة تدوير للبيئة).
#
# المشكلة: استعادة لقطة الجلسة تعيد ضبط أزمنة الملفات فتصبح src أحدث من
# .next/standalone/server.js → start-production.sh يعيد البناء الكامل
# (~5 دقائق) في كل إقلاع رغم أن الكود لم يتغير — نافذة معاينة ميتة بلا سبب.
#
# الحل: بعد بناء ناجح نكتب بصمة المحتوى (HEAD + حالة الملفات المتتبعة +
# الملفات المصدرية غير المتتبعة). عند الإقلاع إن كانت البصمة مطابقة
# تُعاد استخدام البناء فورًا بغض النظر عن الأزمنة. أي تعديل حقيقي في
# الكود (ملتزم أو لا) يكسر البصمة → بناء طبيعي.
#
# الاستخدام:
#   scripts/build-stamp.sh write   # بعد بناء ناجح
#   scripts/build-stamp.sh check   # يطبع MATCH أو MISMATCH
set -u
cd "$(dirname "$0")/.."

STAMP=".next/standalone/.build-stamp"

compute_signature() {
  local head_sha tracked untracked
  head_sha="$(git rev-parse HEAD 2>/dev/null || echo no-git)"
  # حالة الملفات المتتبعة بلا مجلدات الرفع/الوسائط (upload/ و var/ تُعاد
  # stage تلقائيًا في خطافات الجلسة فتكسر البصمة بلا أي تغيير في الكود —
  # والبناء لا يقرأ منها شيئًا أصلًا).
  tracked="$(git status --porcelain --untracked-files=no 2>/dev/null | grep -vE 'upload/|var/' | sort | sha256sum | cut -c1-16)"
  untracked="$(git ls-files --others --exclude-standard -- src public 2>/dev/null | sort | sha256sum | cut -c1-16)"
  echo "HEAD=${head_sha}|TRACKED=${tracked}|UNTRACKED=${untracked}"
}

case "${1:-check}" in
  write)
    mkdir -p .next/standalone 2>/dev/null
    compute_signature > "$STAMP" 2>/dev/null && echo "[build-stamp] written: $(cat "$STAMP")"
    ;;
  check)
    [ -f "$STAMP" ] || { echo MISMATCH; exit 0; }
    [ "$(compute_signature)" = "$(cat "$STAMP")" ] && echo MATCH || echo MISMATCH
    ;;
  *) echo "usage: $0 write|check"; exit 1 ;;
esac
