#!/bin/bash
# install-version-hook.sh — تثبيت خطّاف الترقيم التلقائي (2026-11-09)
# ينسخ scripts/git-hook-post-commit إلى .git/hooks/post-commit
# ويضمن عمله بعد أي clone/استعادة (يدوية مرة واحدة لكل نسخة جديدة).
set -u
P="$(cd "$(dirname "$0")/.." && pwd)"
cd "$P"
# المسار الفعّال في هذا المستودع: core.hooksPath = scripts/git-hooks
# (git يتجاهل .git/hooks تمامًا عندما تكون core.hooksPath مضبوطة)
HOOKS_DIR=$(git config core.hooksPath 2>/dev/null || echo ".git/hooks")
mkdir -p "$HOOKS_DIR" .git/hooks
cp scripts/git-hook-post-commit "$HOOKS_DIR/post-commit"
cp scripts/git-hook-post-commit .git/hooks/post-commit   # احتياط للاستنساخ الافتراضي
chmod +x "$HOOKS_DIR/post-commit" .git/hooks/post-commit scripts/git-hook-post-commit scripts/bump-version.sh
bash -n "$HOOKS_DIR/post-commit" || { echo "✗ hook syntax error"; exit 1; }
echo "installed to: $HOOKS_DIR/post-commit (active) + .git/hooks/post-commit (fallback)"
# التحقق: التزام فارغ برسالة بلا كلمات مفتاحية يجب ألا يغيّر الإصدار
BEFORE=$(node -p "require('./package.json').version")
git commit --allow-empty -m "test: hook install sanity check" >/dev/null 2>&1 || true
AFTER=$(node -p "require('./package.json').version")
if [ "$BEFORE" = "$AFTER" ]; then
  echo "✓ hook installed and verified (no-bump path OK, version=$AFTER)"
else
  echo "✗ hook misbehaving — version changed $BEFORE → $AFTER on a plain commit"
  exit 1
fi
