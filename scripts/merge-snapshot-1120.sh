#!/bin/bash
# Merge owner snapshot (2026-11-20) into current project.
# Policy decided by content-diff analysis:
#   - take tarball for files where tarball is newer/missing (owner work Nov 15-20)
#   - keep project for files this sandbox improved after Nov 20 (protected set)
set -e
TARB=/tmp/studio-1120
PROJ=/home/z/my-project
cd "$PROJ"

TAKE_DIFFERENT=(
  "package.json"
  "prisma/schema.prisma"
  "scripts/bump-version.sh"
  "scripts/daily-backup.sh"
  "scripts/end-session-protocol.ts"
  "scripts/gh-release.cjs"
  "scripts/git-hooks/post-commit"
  "scripts/start-production.sh"
  "scripts/test-multi-result-swap.mjs"
  "src/app/api/admin/command/route.ts"
  "src/app/api/ai-health/route.ts"
  "src/app/api/images/age-transform/route.ts"
  "src/app/api/images/agent-edit/route.ts"
  "src/app/api/images/compose-agent/route.ts"
  "src/app/api/images/expand/route.ts"
  "src/app/api/images/face-swap/route.ts"
  "src/app/api/system/heartbeat/route.ts"
  "src/app/api/tryon/voice-agent/route.ts"
  "src/app/api/video/ai-generate/route.ts"
  "src/app/api/video/compose-video/route.ts"
  "src/app/api/video/enhance/route.ts"
  "src/app/api/voice/asr/route.ts"
  "src/app/api/voice/tts/route.ts"
  "src/components/content-composer/composer-chat.tsx"
  "src/components/content-composer/store.ts"
  "src/components/garment-editor/garment-editor-panel.tsx"
  "src/components/image-tools/image-tools-panel.tsx"
  "src/components/shared/chat-agent.tsx"
  "src/components/shared/headwear-confirm-dialog.tsx"
  "src/components/studio/control-bar.tsx"
  "src/components/video-editor/ai-video-card.tsx"
  "src/components/video-editor/video-editor-panel.tsx"
  "src/lib/agents/registry.ts"
  "src/lib/ai-image-edit.ts"
  "src/lib/ai/catvton-adapter.ts"
  "src/lib/ai/demo-generator.ts"
  "src/lib/ai/free-llm.ts"
  "src/lib/ai/smart-generation.ts"
  "src/lib/composer-engine.ts"
  "src/lib/ffmpeg-tools.ts"
  "src/lib/garment-swap-jobs.ts"
  "src/lib/headwear-client.ts"
  "src/lib/headwear.ts"
  "src/lib/security/resolve-file-path.ts"
  "src/lib/serve-data-file.ts"
  "src/stores/headwear-store.ts"
)

count=0
# 1) everything ONLY in tarball (new additions)
while IFS= read -r rel; do
  mkdir -p "$PROJ/$(dirname "$rel")"
  cp -a "$TARB/$rel" "$PROJ/$rel"
  count=$((count+1))
done < <(grep '^ONLY_IN_TARBALL' /tmp/diff-report.txt | cut -d'|' -f2 | sed 's/^ *//;s/ *$//')

# 2) DIFFERENT files where tarball is newer
for rel in "${TAKE_DIFFERENT[@]}"; do
  cp -a "$TARB/$rel" "$PROJ/$rel"
  count=$((count+1))
done

echo "copied $count files"

# 3) database: tarball db is the rich one (owner account + odoo keys); current db is empty
cp -a "$TARB/db/custom.db" "$PROJ/db/custom.db"
mkdir -p "$PROJ/var/db"
cp -a "$TARB/db/custom.db" "$PROJ/var/db/custom.db"
echo "db restored from owner snapshot"

# 4) .env — both have only DATABASE_URL; keep current (protect runtime value)
echo "env: kept current (identical key set)"
