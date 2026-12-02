#!/usr/bin/env python3
"""Extract the 3 expand helpers (lines 288..end-of-buildFeatheredCenter) into src/lib/expand-utils.ts."""
route = "/home/z/my-project/src/app/api/images/expand/route.ts"
lib = "/home/z/my-project/src/lib/expand-utils.ts"
script = "/home/z/my-project/scripts/test-expand-fallback.ts"

lines = open(route).read().split("\n")

# --- start: line 288 (1-based) = "/**" doc comment of buildPaddedBase ---
start_idx = 287
assert lines[start_idx] == "/**", repr(lines[start_idx])

# --- end: closing "}" of buildFeatheredCenter by brace counting ---
fc_idx = next(i for i, l in enumerate(lines) if l.startswith("export async function buildFeatheredCenter"))
depth = 0
end_idx = None
for m in range(fc_idx, len(lines)):
    depth += lines[m].count("{") - lines[m].count("}")
    if m > fc_idx and depth == 0 and lines[m].strip() == "}":
        end_idx = m
        break
assert end_idx is not None

block = lines[start_idx : end_idx + 1]
block_text = "\n".join(block)
# safety assertions: only the 3 helpers move
assert "NextRequest" not in block_text and "NextResponse" not in block_text
assert "export async function buildPaddedBase" in block_text
assert "export async function featherEdges" in block_text
assert "export async function buildFeatheredCenter" in block_text
assert "toneMatch" not in block_text
# strip the two relocation comments
block_text = block_text.replace("// Exported for the local fallback-quality test script (scripts/test-expand-fallback.ts)\n", "")
block_text = block_text.replace("// Exported for the local fallback-quality test script\n", "")
block_text = block_text.rstrip() + "\n"

lib_header = '''import sharp from "sharp";

/**
 * Expansion fallback compositor helpers — moved out of
 * src/app/api/images/expand/route.ts (2026-11-10).
 *
 * Why: Next.js App Router route files may only export HTTP handlers +
 * config; extra exports break the generated type check. They still need
 * to be importable by scripts/test-expand-fallback.ts (quality test).
 */

'''
open(lib, "w").write(lib_header + block_text)

# --- route: remove block, collapse the blank gap, add import ---
new_lines = lines[:start_idx] + lines[end_idx + 1 :]
out = "\n".join(new_lines)
out = out.replace(
    'import { pickAiCanvasSize } from "@/lib/ai-image-edit";',
    'import { pickAiCanvasSize } from "@/lib/ai-image-edit";\n'
    'import { buildPaddedBase, featherEdges, buildFeatheredCenter } from "@/lib/expand-utils";',
    1,
)
# collapse 3+ consecutive blank lines left by the removal
while "\n\n\n\n" in out:
    out = out.replace("\n\n\n\n", "\n\n\n")
open(route, "w").write(out)

# --- test script: point at the new lib ---
s = open(script).read()
s = s.replace(
    'import { buildPaddedBase } from "../src/app/api/images/expand/route";',
    'import { buildPaddedBase } from "../src/lib/expand-utils";',
)
open(script, "w").write(s)
print(f"OK: moved route lines {start_idx + 1}..{end_idx + 1} ({end_idx - start_idx + 1} lines)")
