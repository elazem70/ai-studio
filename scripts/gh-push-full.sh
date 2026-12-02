#!/bin/bash
# ============================================================
# Push the FULL backup to GitHub (private repo)
# Usage:  bash scripts/gh-push-full.sh <GITHUB_TOKEN> [repo-name]
#
# Pushes .gh-staging (single full-backup commit):
#   code + .env (plaintext keys) + db + data + models (split) + skills
# Also updates .env with GITHUB_TOKEN/GITHUB_BACKUP_REPO so the
# end-session GitHub step works afterwards, and re-commits it.
# ============================================================
set -u
TOKEN="${1:-}"
REPO_NAME="${2:-ai-studio-full-backup}"
S=/home/z/.gh-staging
P=/home/z/my-project
API="https://api.github.com"
H=(-H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

# NOTE: output capture is owned by scripts/gh-run-chain.sh (the wrapper).
# This script must NOT tee/truncate .gh-push.log itself — the old
# `exec > >(tee ...)` here erased the wrapper's header + prepare output.

if [ -z "$TOKEN" ]; then echo "ERROR: token required"; exit 1; fi

echo "[1/6] validate token..."
LOGIN=$(curl -sS "${H[@]}" "$API/user" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('login',''))" 2>/dev/null)
if [ -z "$LOGIN" ]; then echo "FATAL: token invalid (401)"; exit 1; fi
echo "login=$LOGIN"

echo "[2/6] sanity: no file >99MB outside .git..."
BIG=$(find "$S" -type f -size +99M -not -path '*/.git/*' | head -3)
if [ -n "$BIG" ]; then echo "FATAL: oversized files would be rejected by GitHub:"; echo "$BIG"; exit 1; fi
echo "OK"

# REPO_NAME may be "name" or "owner/name". The create API takes a BARE
# name — passing "owner/name" made GitHub sanitize it into a WRONG junk
# repo ("elazem26-ai-studio", seen 2026-10-29). Strip the prefix first,
# and skip the create call entirely when the repo already exists.
CREATE_NAME="$REPO_NAME"
case "$REPO_NAME" in */*) CREATE_NAME="${REPO_NAME##*/}" ;; esac
REPO="$LOGIN/$CREATE_NAME"
case "$REPO_NAME" in
  */*) REPO="$REPO_NAME" ;;  # owner/repo given explicitly
esac
echo "[3/6] ensure repo $REPO (PUBLIC — one-click Codespaces, owner request 2026-10-29)..."
EXIST=$(curl -sS -o /dev/null -w "%{http_code}" "${H[@]}" "$API/repos/$REPO")
if [ "$EXIST" = "200" ]; then
  echo "already exists — using it"
else
  STATUS=$(curl -sS -o /tmp/gh-create.json -w "%{http_code}" "${H[@]}" -X POST "$API/user/repos" \
    -d "{\"name\":\"$CREATE_NAME\",\"private\":false,\"description\":\"AI Studio — one-click Codespaces launch (clean copy, secrets sanitized)\",\"has_wiki\":false,\"has_issues\":false}")
  if [ "$STATUS" = "201" ]; then
    echo "created (public)"
  elif [ "$STATUS" = "422" ]; then
    echo "already exists — using it"
  else
    echo "FATAL: create failed HTTP $STATUS: $(head -c 300 /tmp/gh-create.json)"
    echo "HINT: fine-grained PATs cannot create repos. Create the repo manually (Private) then re-run, or use a classic PAT with repo scope."
    exit 1
  fi
fi

echo "[4/6] update .env with GitHub config (plaintext, per owner request)..."
add_env() {
  grep -q "^$1=" "$P/.env" 2>/dev/null && sed -i "s|^$1=.*|$1=$2|" "$P/.env" || echo "$1=$2" >> "$P/.env"
}
add_env "GITHUB_TOKEN" "$TOKEN"
add_env "GITHUB_BACKUP_REPO" "$REPO"
cp "$P/.env" "$S/.env"
# NEVER push the owner's real keys: repo is public (owner request 2026-10-29).
python3 "$P/scripts/sanitize-staging.py" "$S"
git -C "$S" add .env
git -C "$S" commit -q -m "config: GITHUB_BACKUP_REPO in sanitized .env (secrets stay local)" || true

echo "[5/6] push..."
if ! git -C "$S" rev-parse --verify origin/main >/dev/null 2>&1; then
  echo "first push to this remote — will force (fresh history)"
  FORCE="--force"
else
  # incremental mode: staging history is authoritative, normal push;
  # fall back to force only if remote diverged unexpectedly.
  FORCE=""
fi
git -C "$S" remote remove origin 2>/dev/null
git -C "$S" remote add origin "https://x-access-token:${TOKEN}@github.com/${REPO}.git"
git -C "$S" config http.postBuffer 524288000
git -C "$S" config http.lowSpeedLimit 1000
git -C "$S" config http.lowSpeedTime 60
if git -C "$S" push -u origin main $FORCE 2>&1 | sed "s|x-access-token:[^@]*@|***@|g"; then
  echo "PUSH OK"
else
  if [ -z "$FORCE" ]; then
    echo "normal push failed — retrying with --force..."
    if git -C "$S" push -u origin main --force 2>&1 | sed "s|x-access-token:[^@]*@|***@|g"; then
      echo "PUSH OK (forced)"
    else
      echo "PUSH FAILED — see log above"; exit 1
    fi
  else
    echo "PUSH FAILED — see log above"; exit 1
  fi
fi

echo "[6/6] verify remote..."
CODE=$(curl -sS -o /dev/null -w "%{http_code}" "${H[@]}" "$API/repos/$REPO/branches/main")
echo "remote main branch HTTP: $CODE"
echo "repo url: https://github.com/$REPO (public — secrets sanitized)"

# ---- 6.5 إعادة توجيه وسم الإصدار لرأس الشجرة النقية (2026-12-03):
# خطاف الإصدار في مستودع التطوير يحرّك وسم v<version> إلى التزامات التطوير
# ويدفعه فورًا — فيصير الوسم على GitHub يشير لشجرة تطوير فيها صور المستخدمين
# (var/uploads) وتاريخ غير منقّى. هنا نعيد توجيه وسم الإصدار الحالي إلى HEAD
# الشجرة النقية وندفعه قسرًا، فيظل الرقم دائمًا على رأس الفرع النقي
# (طلب المالك 2026-11-15 «الرقم يظهر دائمًا») دون كشف أي شيء.
STAGE_VER=$(git -C "$S" show HEAD:package.json 2>/dev/null | python3 -c "import sys,json; print(json.load(sys.stdin).get('version',''))" 2>/dev/null || true)
if [ -n "$STAGE_VER" ]; then
  if git -C "$S" tag -f -a "v$STAGE_VER" -m "الإصدار $STAGE_VER — الشجرة النقية المعتمدة" HEAD >/dev/null 2>&1; then
    if git -C "$S" push --force origin "v$STAGE_VER" >/dev/null 2>&1; then
      echo "TAG v$STAGE_VER repointed to clean HEAD and pushed"
    else
      echo "TAG v$STAGE_VER push failed — الرقم قد يتأخر حتى الدفع القادم"
    fi
  fi
fi

echo "ALL-PUSH-DONE"
