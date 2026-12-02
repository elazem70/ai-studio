#!/usr/bin/env bash
# fix-nonversion-prerelease.sh — إصلاح لمرة واحدة (بلاغ المالك 2026-11-16 مع
# الصورة): خانة «Latest» في الصفحة الرئيسية كانت تعرض «احتياطية يومية» بدل
# رقم الإصدار — لأن نسخ الاحتياط (backup-*) ونظائفها (clean-*) نُشرت
# بـprerelease=false. GitHub يعطي «Latest» لأحدث إصدار غير مسودة وغير
# pre-release. هذا السكربت يجعل كل Release وسمه لا يبدأ بـv+رقم pre-release
# فتخلو الخانة لرقم الإصدار دائمًا. آمن للتكرار (idempotent).
set -u
cd "$(git rev-parse --show-toplevel 2>/dev/null || echo /home/z/my-project)"
TOKEN="$(head -1 data/.gh-token 2>/dev/null || true)"
[ -z "$TOKEN" ] && { echo "لا توكن — توقف"; exit 1; }
REPO="$(git remote get-url origin 2>/dev/null | sed -E 's|.*github.com[:/]([^/]+/[^.]+)(\.git)?$|\1|')"
[ -z "$REPO" ] && REPO="elazem26/ai-studio"
H=(-H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json")

curl -s "${H[@]}" "https://api.github.com/repos/$REPO/releases?per_page=100" | python3 -c "
import sys, json
rels = json.load(sys.stdin)
out = []
for r in rels:
    tag = r.get('tag_name', '')
    if not tag.startswith('v') or not tag[1:2].isdigit():
        out.append((r['id'], tag, r.get('prerelease')))
print(json.dumps(out))
" > /tmp/nonver-rels.json

COUNT=0
while IFS=$'\t' read -r rid tag waspre; do
  [ -z "$rid" ] && continue
  if [ "$waspre" = "True" ]; then
    echo "skip (already pre-release): $tag"
    continue
  fi
  CODE=$(curl -s -o /dev/null -w '%{http_code}' "${H[@]}" -X PATCH \
    "https://api.github.com/repos/$REPO/releases/$rid" -d '{"prerelease":true}')
  echo "patched $tag → prerelease=true (HTTP $CODE)"
  COUNT=$((COUNT+1))
done < <(python3 -c "
import json
for rid, tag, pre in json.load(open('/tmp/nonver-rels.json')):
    print(f'{rid}\t{tag}\t{pre}')
")

echo "patched_count=$COUNT"
# التحقق النهائي: من هو Latest الآن؟
curl -s "${H[@]}" "https://api.github.com/repos/$REPO/releases/latest" | python3 -c "
import sys, json
r = json.load(sys.stdin)
print('Latest الآن:', r.get('tag_name'), '| draft:', r.get('draft'), '| prerelease:', r.get('prerelease'))
"
