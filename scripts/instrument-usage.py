#!/usr/bin/env python3
"""تتبع الاستخدام: تعشيق آلي لمسارات API الخدمية مع trackUsage().

يضيف لكل ملف route.ts خدمي:
  1) import { trackUsage } from "@/lib/usage";  بعد آخر import
  2) trackUsage("<key>") كأول سطر داخل export async function POST

قواعد التسمية:
  - /api/images/<tool>  → image_<tool>  مع استثناءات مسماة كبرى الخدمات
  - /api/video/<op>     → video_<op>
  - استثناءات: tryon/generate → garment_swap ، auth/login|register → auth
  - تُتخطى المسارات الإدارية/الداخلية (agents, admin, system, logs...)
"""
import re
from pathlib import Path

ROOT = Path("/home/z/my-project/src/app/api")

NAMED = {
    ("images", "garment-swap"): "garment_swap",
    ("images", "face-swap"): "face_swap",
    ("images", "expand"): "image_expand",
    ("images", "convert"): "image_convert",
    ("images", "upload"): "upload",
    ("video", "enhance"): "video_enhance",
    ("video", "convert"): "video_convert",
    ("video", "trim"): "video_trim",
    ("video", "split"): "video_split",
    ("video", "face-swap"): "video_face_swap",
    ("video", "ai-generate"): "video_ai",
    ("video", "compose-video"): "video_compose",
    ("voice", "asr"): "voice_asr",
    ("voice", "tts"): "voice_tts",
    ("prompt", "enhance"): "prompt_enhance",
    ("chat",): "chat",
    ("auth", "login"): "auth",
    ("auth", "register"): "auth",
    ("tryon", "generate"): "garment_swap",
}

SKIP_DIRS = {
    "agents", "admin", "system", "logs", "models", "projects",
    "subscriptions", "proxy", "llm-keys", "reset-cache",
}
SKIP_LEAF = {"clear-all", "clear", "export", "preview", "cancel", "status", "frame-detect"}

IMPORT_RE = re.compile(r'^import[\s\S]*?from\s*["\'][^"\']+["\'];', re.M)
POST_RE = re.compile(r'(export async function POST\s*\([^)]*\)\s*(?::\s*[^{\n]+)?\{\n)')

changed = []
for f in sorted(ROOT.rglob("route.ts")):
    rel = f.relative_to(ROOT).with_suffix("")
    parts = rel.parts
    if not parts or parts[-1] != "route":
        # مسار متداخل مثل video/merge/finalize — آخر جزء ليس route
        parts = parts if parts[-1] != "route" else parts
    # مسار فعلي: parts مثل ("images","blur","route")
    seg = [p for p in parts if p != "route"]
    if not seg:
        continue
    area = seg[0]
    if area in SKIP_DIRS:
        continue
    key = NAMED.get(tuple(seg))
    if key is None:
        leaf = seg[-1] if len(seg) > 1 else None
        if leaf is None or leaf in SKIP_LEAF or seg[0] in ("auth", "tryon", "task"):
            continue
        if area == "images":
            key = f"image_{leaf.replace('-', '_')}"
        elif area == "video":
            key = f"video_{leaf.replace('-', '_')}"
        else:
            continue

    src = f.read_text()
    if "trackUsage" in src:
        continue
    m_imp = list(IMPORT_RE.finditer(src))
    if not m_imp:
        print(f"SKIP (no import): {f}")
        continue
    m_post = POST_RE.search(src)
    if not m_post:
        print(f"SKIP (no POST): {f}  key={key}")
        continue
    imp_line = f'\nimport {{ trackUsage }} from "@/lib/usage";'
    new_src = src[:m_imp[-1].end()] + imp_line + src[m_imp[-1].end():]
    m2 = POST_RE.search(new_src)
    new_src = new_src[:m2.end()] + f'  trackUsage("{key}");\n' + new_src[m2.end():]
    f.write_text(new_src)
    changed.append((str(f.relative_to("/home/z/my-project")), key))

for path, key in changed:
    print(f"OK {key:20s} {path}")
print(f"\nTotal instrumented: {len(changed)}")
