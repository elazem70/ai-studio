#!/bin/bash
# Compare every tarball file against the current project, classify each.
# Output: /tmp/diff-report.txt with sections + per-file line-diff sizes.
TARB=/tmp/studio-1120
PROJ=/home/z/my-project
OUT=/tmp/diff-report.txt
: > "$OUT"

cd "$TARB" || exit 1
# all regular files in tarball, relative paths
find . -type f | sed 's|^\./||' | sort > /tmp/tarball-files.txt

same=0; diff=0; only_tar=0
while IFS= read -r rel; do
  t="$TARB/$rel"; p="$PROJ/$rel"
  if [ ! -e "$p" ]; then
    only_tar=$((only_tar+1))
    echo "ONLY_IN_TARBALL | $rel | $(stat -c%s "$t") bytes | tarball_mtime=$(stat -c%y "$t" | cut -d. -f1)" >> "$OUT"
  elif cmp -s "$t" "$p"; then
    same=$((same+1))
  else
    diff=$((diff+1))
    lines=$(diff "$t" "$p" 2>/dev/null | grep -c '^[<>]')
    echo "DIFFERENT | $rel | tarball_mtime=$(stat -c%y "$t" | cut -d. -f1) | proj_mtime=$(stat -c%y "$p" | cut -d. -f1) | diff_lines=$lines | tar_size=$(stat -c%s "$t") proj_size=$(stat -c%s "$p")" >> "$OUT"
  fi
done < /tmp/tarball-files.txt

echo "" >> "$OUT"
echo "SUMMARY: same=$same different=$diff only_in_tarball=$only_tar total_tarball=$(wc -l < /tmp/tarball-files.txt)" >> "$OUT"

# also: files present in project src/ or scripts/ but missing from tarball (project-newer additions)
cd "$PROJ"
for d in src scripts public prisma mini-services; do
  find "$d" -type f | while IFS= read -r rel; do
    [ -e "$TARB/$rel" ] || echo "ONLY_IN_PROJECT | $rel | proj_mtime=$(stat -c%y "$rel" | cut -d. -f1)" >> "$OUT"
  done
done
echo "report written to $OUT"
