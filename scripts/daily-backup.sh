#!/bin/bash
# daily-backup.sh — نسخة احتياطية يومية تلقائية (2026-11-09، محدّث 2026-11-10)
# أربع طبقات: رفع GitHub + حزمة git bundle + أرشيف مصدر نقي + رفع النسخة إلى GitHub Releases.
# ذكية القرص: لا تعيد إنشاء الحزم إذا لم يتغير الكود، وتدوير يحذف الأقدم.
set -u

# ===== خيارات (قابلة للتعديل) =====
# رفع النسخة الاحتياطية (bundle + أرشيف المصدر) إلى GitHub Releases — حماية في مكانين مستقلين:
GH_UPLOAD="${GH_UPLOAD:-1}"   # 1 = مفعّل (افتراضي) | 0 = معطّل
GH_KEEP="${GH_KEEP:-14}"      # الاحتفاظ بآخر N إصدارات backup على GitHub (حذف الأقدم تلقائيًا)
# ==================================
P="$(cd "$(dirname "$0")/.." && pwd)"
cd "$P"
DATE=$(TZ=Asia/Riyadh date +%Y-%m-%d)
LOG="data/backup-cron.log"
mkdir -p download data
log() { echo "[$(TZ=Asia/Riyadh date '+%F %T')] $*" >> "$LOG"; }

# ---- 1. رفع أي عمل غير محفوظ إلى GitHub (بنمط الالتزام التلقائي المعتمد في المستودع) ----
if ! git diff --quiet HEAD 2>/dev/null || [ -n "$(git status --porcelain 2>/dev/null | head -1)" ]; then
  git add -A
  git commit -m "daily auto-backup $DATE — حفظ تلقائي لعمل الجلسة" >/dev/null 2>&1 || true
  log "uncommitted work committed"
fi
CUR_HASH=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
if timeout 120 git push origin main >/dev/null 2>&1; then
  log "push OK ($CUR_HASH)"
else
  # قد يكون البعيد محدثًا أصلاً = نفس الحالة؛ نتحقق بدل الافتراض بالفشل
  timeout 60 git fetch origin >/dev/null 2>&1
  if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main 2>/dev/null || echo x)" ]; then
    log "push skipped — remote already at $CUR_HASH"
  else
    log "push FAILED — needs manual attention (diverged)"
  fi
fi

# ---- 2. حزمة git bundle — تُنشأ فقط عند تغيّر HEAD (توفير ~83MB/يوم) ----
HASH_FILE="data/.last-bundle-hash"
LATEST="download/AI-Studio-git-backup-latest.bundle"
if [ -f "$HASH_FILE" ] && [ "$(cat "$HASH_FILE")" = "$CUR_HASH" ] && [ -f "$LATEST" ]; then
  log "bundle unchanged — skip"
else
  if git bundle create "$LATEST" --all >/dev/null 2>&1 && git bundle verify "$LATEST" >/dev/null 2>&1; then
    # نسخة مؤرخة للتدوير + نسخة latest ثابتة لسهولة الاستعادة
    cp -f "$LATEST" "download/AI-Studio-git-backup-$DATE.bundle"
    echo "$CUR_HASH" > "$HASH_FILE"
    log "bundle OK ($CUR_HASH)"
  else
    rm -f "$LATEST"
    log "bundle FAILED"
  fi
fi

# ---- 3. أرشيف المصدر النقي (بلا node_modules/.next/أسرار/وسائط) — يوميًا، وزنه ~2MB ----
SRC="download/AI-Studio-source-backup-$DATE.tar.gz"
tar -czf "$SRC" \
  --exclude='node_modules' --exclude='.next' --exclude='.git' \
  --exclude='download' --exclude='upload' --exclude='data/backups' \
  --exclude='mini-services/face-swap-pro/models' --exclude='*.onnx' \
  --exclude='*.part' --exclude='.env' --exclude='.z-ai-config' \
  --exclude='data/.gh-token' --exclude='.gh-lock' --exclude='*.pem' --exclude='*.log' \
  . >/dev/null 2>&1 && [ -s "$SRC" ] && log "source archive OK ($(du -sh "$SRC" | cut -f1))" || log "source archive FAILED"

# ---- 4. رفع النسخة إلى GitHub Releases (خيار GH_UPLOAD) — مكان حماية ثانٍ مستقل ----
gh_release_backup() {
  GH_TOKEN="$(head -1 data/.gh-token 2>/dev/null)"
  if [ -z "$GH_TOKEN" ]; then
    GH_TOKEN="$(git remote get-url origin 2>/dev/null | sed -E 's|.*x-access-token:([^@]+)@.*|\1|')"
    [ -n "$GH_TOKEN" ] && { printf '%s' "$GH_TOKEN" > data/.gh-token; chmod 600 data/.gh-token; }
  fi
  if [ -z "$GH_TOKEN" ]; then log "gh release FAILED: no token"; return 1; fi
  REPO="$(git remote get-url origin 2>/dev/null | sed -E 's|.*github.com[:/]([^/]+/[^.]+)(\.git)?$|\1|')"
  [ -z "$REPO" ] && { log "gh release FAILED: no repo"; return 1; }
  API="https://api.github.com"
  H=(-H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json")
  TAG="backup-$DATE"
  BUNDLE="download/AI-Studio-git-backup-latest.bundle"
  SRCARC="download/AI-Studio-source-backup-$DATE.tar.gz"
  [ -s "$BUNDLE" ] && [ -s "$SRCARC" ] || { log "gh release FAILED: missing artifacts"; return 1; }

  # هل الإصدار موجود اليوم ومعه الأصول كاملة؟ (تجنب إعادة الرفع عند إعادة التشغيل)
  EXISTING="$(curl -s "${H[@]}" "$API/repos/$REPO/releases/tags/$TAG")"
  if echo "$EXISTING" | python3 -c "import sys,json; d=json.load(sys.stdin); a=d.get('assets',[]); sys.exit(0 if (d.get('tag_name') and {x['name'] for x in a} >= {'AI-Studio-git-backup-latest.bundle','AI-Studio-source-backup-'+d['tag_name'][7:]+'.tar.gz'}) else 1)" 2>/dev/null; then
    # بلاغ المالك 2026-11-16 (مع الصورة): الاحتياطية بـprerelease=false كانت
    # تسرق موضع «Latest» في الصفحة الرئيسية فيظهر اسم النسخة الاحتياطية بدل
    # رقم الإصدار — نضمن هنا أن كل احتياطية موجودة pre-release.
    REL_ID="$(echo "$EXISTING" | python3 -c "import sys,json; print(json.load(sys.stdin).get('id',''))" 2>/dev/null)"
    [ -n "$REL_ID" ] && curl -s "${H[@]}" -X PATCH "$API/repos/$REPO/releases/$REL_ID" -d '{"prerelease":true}' >/dev/null
    log "gh release unchanged — skip ($TAG assets=2)"
    return 0
  fi

  REL_ID="$(echo "$EXISTING" | python3 -c "import sys,json; print(json.load(sys.stdin).get('id',''))" 2>/dev/null)"
  if [ -z "$REL_ID" ]; then
    RESP="$(curl -s "${H[@]}" -X POST "$API/repos/$REPO/releases" -d "{\"tag_name\":\"$TAG\",\"target_commitish\":\"main\",\"name\":\"نسخة احتياطية يومية — $DATE\",\"body\":\"نسخة احتياطية تلقائية يومية (bundle + أرشيف المصدر بلا أسرار/وسائط).\",\"draft\":false,\"prerelease\":true}")"
    REL_ID="$(echo "$RESP" | python3 -c "import sys,json; print(json.load(sys.stdin).get('id',''))" 2>/dev/null)"
    [ -z "$REL_ID" ] && { log "gh release FAILED: create $(echo "$RESP" | head -c 120)"; return 1; }
  fi

  ok=0
  for f in "$BUNDLE" "$SRCARC"; do
    N="$(basename "$f")"
    # حذف أصل قديم بنفس الاسم إن وجد (لتجنب تعارض 422)
    echo "$EXISTING" | python3 -c "import sys,json; d=json.load(sys.stdin); [print(a['id']) for a in d.get('assets',[]) if a['name']=='$N']" 2>/dev/null | while read -r aid; do
      [ -n "$aid" ] && curl -s "${H[@]}" -X DELETE "$API/repos/$REPO/releases/assets/$aid" >/dev/null
    done
    CTYPE="application/octet-stream"; [ "${N##*.}" = "gz" ] && CTYPE="application/gzip"
    CODE="$(curl -s -o /tmp/gh-bkp-resp.json -w '%{http_code}' "${H[@]}" -H "Content-Type: $CTYPE" --data-binary @"$f" --max-time 600 "https://uploads.github.com/repos/$REPO/releases/$REL_ID/assets?name=$N")"
    if [ "$CODE" = "201" ]; then ok=$((ok+1)); else log "gh release FAILED: upload $N code=$CODE $(head -c 120 /tmp/gh-bkp-resp.json)"; fi
  done
  [ "$ok" = "2" ] && log "gh release OK ($TAG assets=2 → $REPO)" && return 0
  return 1
}
if [ "$GH_UPLOAD" = "1" ]; then
  gh_release_backup || true
  # تدوير إصدارات backup القديمة على GitHub: الاحتفاظ بآخر GH_KEEP فقط
  if [ "$GH_UPLOAD" = "1" ]; then
    TOKEN="$(head -1 data/.gh-token 2>/dev/null)"
    REPO="$(git remote get-url origin 2>/dev/null | sed -E 's|.*github.com[:/]([^/]+/[^.]+)(\.git)?$|\1|')"
    [ -n "$TOKEN" ] && [ -n "$REPO" ] && {
    curl -s -H "Authorization: Bearer $TOKEN" "https://api.github.com/repos/$REPO/releases?per_page=100" | python3 -c "
import sys,json
keep=int('$GH_KEEP')
d=[r for r in json.load(sys.stdin) if r.get('tag_name','').startswith('backup-')]
for r in sorted(d, key=lambda x: x['tag_name'], reverse=True)[keep:]:
    print(r['id'], r['tag_name'])
" 2>/dev/null | while read -r rid rtag; do
      [ -n "$rid" ] && curl -s -H "Authorization: Bearer $TOKEN" -X DELETE "https://api.github.com/repos/$REPO/releases/$rid" >/dev/null && log "gh release rotated — deleted $rtag"
    done
    }
  fi
else
  log "gh release disabled (GH_UPLOAD=0)"
fi

# ---- 5. تدوير: الاحتفاظ بآخر 6 حزم bundle وآخر 10 أرشيفات مصدر فقط ----
ls -1t download/AI-Studio-git-backup-20*.bundle 2>/dev/null | tail -n +7 | xargs -r rm -f
ls -1t download/AI-Studio-source-backup-20*.tar.gz 2>/dev/null | tail -n +11 | xargs -r rm -f

FREE=$(df -h / | awk 'NR==2{print $4}')
log "done — free disk: $FREE"
echo "backup done: push=$([ -f "$HASH_FILE" ] && cat "$HASH_FILE") | bundle=$(ls -1t download/AI-Studio-git-backup-20*.bundle 2>/dev/null | head -1) | free=$FREE"
