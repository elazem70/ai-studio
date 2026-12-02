#!/bin/bash
# auto-backup-sync.sh — شبكة أمان ضد فقدان أي عمل أو تعديل (تُنفَّذ كل ساعة)
# الخلفية: بيئة التطوير قد ترتدّ لإصدار أقدم بين الجلسات؛ هذا السكربت يضمن أن:
#   1) أي تغيير محلي غير محفوظ يُلتزم فورًا (commit)
#   2) يُرفع إلى GitHub (push) — نسخة خارجية دائمة
#   3) أي عمل أحدث على GitHub يُسحب ويُدمج محليًا (ضد ارتداد البيئة)
# ملاحظة: بروتوكول نهاية الجلسة (end-session) يبقى مسؤولاً عن التنظيف العميق
# والنسخ الاحتياطية المؤرشفة؛ هذا السكربت شبكة أمان سريعة لا يحذف شيئًا.
cd /home/z/my-project || exit 1
mkdir -p data
LOG=data/auto-backup.log
log() { echo "$(date -Is) $*" >> "$LOG"; }

# ---- 1. التزم أي تغييرات محلية ----
git add -A >/dev/null 2>&1 || true
if ! git diff --cached --quiet 2>/dev/null; then
  if git commit -m "auto-backup: حفظ تلقائي دوري $(date '+%Y-%m-%d %H:%M')" >/dev/null 2>&1; then
    log "OK: التزمت تغييرات محلية"
  else
    log "WARN: فشل الالتزام (غالبًا hook منع ملفات كبيرة) — أُلغيت الترحيل"
    git reset >/dev/null 2>&1
  fi
fi

# ---- 2. ارفع العمل المحلي إلى GitHub ----
if timeout 90 git push origin main >>"$LOG" 2>&1; then
  log "OK: رُفع إلى GitHub"
else
  log "WARN: فشل الرفع — سأفحص الاختلاف مع origin"
fi

# ---- 3. اسحب أي عمل أحدث من GitHub (ضد تراجع البيئة) ----
timeout 60 git fetch origin main >/dev/null 2>&1 || { log "WARN: فشل الاتصال بـ GitHub"; exit 0; }
BEHIND=$(git rev-list --count main..origin/main 2>/dev/null || echo 0)
AHEAD=$(git rev-list --count origin/main..main 2>/dev/null || echo 0)
if [ "$BEHIND" -gt 0 ]; then
  if git merge --no-edit -m "auto-backup: استيراد عمل أحدث من GitHub" origin/main >>"$LOG" 2>&1; then
    log "OK: دمجت $BEHIND التزامًا أحدث من GitHub (محلي-فقط=$AHEAD)"
    timeout 90 git push origin main >>"$LOG" 2>&1 && log "OK: رُفع ناتج الدمج"
  else
    git merge --abort >/dev/null 2>&1
    log "CRITICAL: تعارض دمج — أُلغي الدمج والعمل المحلي محفوظ؛ يلزم دمج يدوي"
  fi
else
  log "OK: متزامن تمامًا (local=$AHEAD فَرْق)"
fi
