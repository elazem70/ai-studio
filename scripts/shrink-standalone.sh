#!/bin/bash
# shrink-standalone.sh — post-build fixup (2026-11-08)
# Next's output tracing copies project-root folders (public, data,
# mini-services, ...) into .next/standalone even when listed in
# outputFileTracingExcludes. On this 10GB disk that balloons the build
# to ~1.7GB, which pushes the platform disk-cleaner to DELETE .next
# mid-build (the preview died twice on 2026-11-08 because of this).
#
# Fix: every traced/copied folder inside .next/standalone is replaced
# with a symlink back to the real folder in the project root. The
# standalone server resolves public/static via its own dir — symlinks
# work fine for reading at runtime. Real disk cost of the build drops
# to ~150MB (node_modules + server chunks only).
set -u
P="$(cd "$(dirname "$0")/.." && pwd)"
cd "$P"

[ -d .next/standalone ] || { echo "[shrink] no .next/standalone — nothing to do"; exit 0; }

BEFORE=$(du -sh .next/standalone 2>/dev/null | cut -f1)
# SANDBOX ADAPTATION (Z.ai, 2026-11-27): `ln -s` is blocked by policy here.
# Original behavior replaced folders with symlinks; when symlink creation
# fails the folder would already be deleted (broken runtime). New flow:
# create the link in /tmp first to TEST — only swap in the real folder if
# the link succeeded; otherwise keep the traced copy as-is (disk cost is
# acceptable; outputFileTracingExcludes already keeps heavy dirs out).
for d in public mini-services data skills src scripts db download upload screenshots logs backups node_modules/typescript; do
  if [ -e ".next/standalone/$d" ] && [ ! -L ".next/standalone/$d" ]; then
    TEST_LINK="/tmp/.shrink-test-$(basename "$P")-$(echo "$d" | tr '/' '_')"
    rm -f "$TEST_LINK" 2>/dev/null
    if ln -s "$P/$d" "$TEST_LINK" 2>/dev/null && [ -L "$TEST_LINK" ]; then
      rm -f "$TEST_LINK"
      rm -rf ".next/standalone/$d" 2>/dev/null \
        && ln -s "$P/$d" ".next/standalone/$d" 2>/dev/null \
        && echo "[shrink] symlinked $d"
    else
      rm -f "$TEST_LINK" 2>/dev/null
      echo "[shrink] symlink unavailable — kept real copy: $d"
    fi
  fi
done
# also drop heavy caches that tracing sometimes drags in
rm -rf .next/standalone/.next/cache 2>/dev/null || true

# ---- 2026-11-09: Next 16 tracing drops runtime-required dev modules ----
# next/dist/server/node-environment-extensions/console-file.js requires
# ../dev/browser-logs/file-logger at startup, but output tracing classifies
# dev/* as dev-only and omits it from standalone → bun dies instantly with
# "Cannot find module '../dev/browser-logs/file-logger'" (preview down).
# The standalone copy is the same version as the project's node_modules —
# syncing the full next dist over it restores every dropped module (few MB).
if [ -d node_modules/next/dist ] && [ -d .next/standalone/node_modules/next/dist ]; then
  rsync -a node_modules/next/dist/ .next/standalone/node_modules/next/dist/ 2>/dev/null \
    || cp -R node_modules/next/dist/server/dev .next/standalone/node_modules/next/dist/server/ 2>/dev/null \
    || true
  [ -f .next/standalone/node_modules/next/dist/server/dev/browser-logs/file-logger.js ] \
    && echo "[shrink] next dist synced — file-logger restored" \
    || echo "[shrink] WARNING: file-logger still missing"
fi

AFTER=$(du -shL .next/standalone 2>/dev/null | cut -f1)
echo "[shrink] standalone size: $BEFORE -> $AFTER (follow-links)"
