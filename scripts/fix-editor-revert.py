#!/usr/bin/env python3
"""Surgical revert of the headwear-confirm wrapper in garment-editor-panel.tsx.

Replaces lines around the startSwap POST (wrapper -> direct fetch) by exact
line numbers, verifying the expected anchors first. Safe to re-run.
"""
import io, sys

P = "/home/z/my-project/src/components/garment-editor/garment-editor-panel.tsx"
src = io.open(P, encoding="utf-8").read()

NEW_BLOCK = (
    '      // عاد التدفق القديم المجرّب (نسخة 2026-11-08): POST مباشر بلا سؤال\n'
    '      // غطاء الرأس ولا بوابات — الخط القديم هو المرجع المعتمد.\n'
    '      const r = await fetch("/api/images/garment-swap", {\n'
    '        method: "POST",\n'
    '        headers: { "Content-Type": "application/json" },\n'
    '        body: JSON.stringify({\n'
    '          // الصورة المفعّلة بالدائرة هي من يُبدَّل عليها الملابس:\n'
    '          // النتيجة عند تفعيل دائرة النتيجة، وإلا صورة المصدر\n'
    '          sourcePath: resultActive && result ? result.url : (source!.path || source!.url),\n'
    '          garmentPath: reference.path || reference.url,\n'
    '          mappings,\n'
    '          async: true,\n'
    '        }),\n'
    '      });\n'
    '      const d = await r.json().catch(() => ({}));\n'
)

if 'const r = await fetch("/api/images/garment-swap"' in src:
    print("ALREADY-REVERTED")
    sys.exit(0)

lines = src.split("\n")
# locate anchor: the line containing postWithHeadwearConfirm + garment-swap
idx = next(i for i, l in enumerate(lines) if "postWithHeadwearConfirm" in l and "garment-swap" in l)
# walk: comment lines above (2 lines), body until `});`, then cancel-return, r/d lines
start = idx - 2  # includes the two Arabic comment lines above
assert "غطاء الرأس" in lines[start] and "postWithHeadwearConfirm" in lines[idx], "anchors moved"
# find the closing `});` of the call
close = idx
while not lines[close].strip() == "});":
    close += 1
end = close + 3  # +1 cancel-return, +2 `const r = hw.r;`, +3 `const d = hw.d;`
assert "hw" in lines[close + 1] and "hw.r" in lines[close + 2] and "hw.d" in lines[close + 3], (
    "unexpected tail: %r %r %r" % (lines[close+1], lines[close+2], lines[close+3])
)
new_lines = lines[:start] + NEW_BLOCK.split("\n")[:-1] + lines[end + 1:]
io.open(P, "w", encoding="utf-8").write("\n".join(new_lines))
print("OK: replaced lines %d-%d" % (start + 1, end + 1))
