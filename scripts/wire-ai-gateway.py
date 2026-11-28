#!/usr/bin/env python3
"""wire-ai-gateway.py — ربط البوابة المركزية في كل ملفات استدعاء z-ai (2026-11-16).
يستبدل إنشاء العميل المستقل بعميل البوابة المشترك (توافقية + تهدئة 429 موحدة)."""
import re, pathlib

ROOT = pathlib.Path("/home/z/my-project")
IMPORT_LINE = 'import { getGatewayZai } from "@/lib/ai-gateway";\n'

# (ملف، النمط القديم، البديل) — إضافات import تُدار آليًا بعد ذلك
edits = [
    # مسارات الصور
    ("src/app/api/images/agent-edit/route.ts",
     'const Z = await import("z-ai-web-dev-sdk"); const zai = await Z.default.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/images/expand/route.ts",
     'const ZAIModule = await import("z-ai-web-dev-sdk");\n    const zai = await ZAIModule.default.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/images/age-transform/route.ts",
     'const ZAI = await import("z-ai-web-dev-sdk");\n    const zai = await ZAI.default.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/images/garment-swap/route.ts",
     'const mod = await import("z-ai-web-dev-sdk");\n      const ZAI = (mod as any).default ?? mod;\n      _zaiClient = await ZAI.create();\n      return _zaiClient;',
     '_zaiClient = await getGatewayZai();\n      return _zaiClient;'),
    ("src/app/api/images/compose-agent/route.ts",
     'const zaiMod = await import("z-ai-web-dev-sdk");\n        const zai = await zaiMod.default.create();',
     'const zai = await getGatewayZai();'),
    # الفيديو
    ("src/app/api/video/compose-video/route.ts",
     'const Z = (await import("z-ai-web-dev-sdk")).default;\n        const zai = await Z.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/video/compose-video/route.ts",
     'const Z = (await import("z-ai-web-dev-sdk")).default;\n      const zai = await Z.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/video/enhance/route.ts",
     'const Z = await import("z-ai-web-dev-sdk");\n      const zai = await Z.default.create();',
     'const zai = await getGatewayZai();'),
    # الصوت (نسخ نصية/تحويل كلام — نفس مزوّد 429)
    ("src/app/api/voice/tts/route.ts",
     'const Z = (await import("z-ai-web-dev-sdk")).default;\n    const zai = await Z.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/voice/asr/route.ts",
     'const Z = (await import("z-ai-web-dev-sdk")).default;\n    const zai = await Z.create();',
     'const zai = await getGatewayZai();'),
    ("src/app/api/tryon/voice-agent/route.ts",
     'const ZAIModule = await import("z-ai-web-dev-sdk");\n    const zai = await ZAIModule.default.create();',
     'const zai = await getGatewayZai();'),
    # المكتبات المشتركة
    ("src/lib/ai-image-edit.ts",
     'const ZAIModule = await import("z-ai-web-dev-sdk");\n  const zai = await ZAIModule.default.create();',
     'const zai = await getGatewayZai();'),
    ("src/lib/composer-engine.ts",
     'const Z = (await import("z-ai-web-dev-sdk")).default;\n  return Z.create();',
     'return getGatewayZai();'),
    ("src/lib/agents/registry.ts",
     'const ZAI = (await import("z-ai-web-dev-sdk")).default;\n      const zai = await ZAI.create();',
     'const zai = await getGatewayZai();'),
    ("src/lib/ai/free-llm.ts",
     'const ZAIModule = await import("z-ai-web-dev-sdk");\n  const zai = await ZAIModule.default.create();',
     'const zai = await getGatewayZai();'),
    ("src/lib/ai/cloud-ai-adapter.ts",
     'const ZAIModule = await import("z-ai-web-dev-sdk");\n    const ZAI = ZAIModule.default;\n    const zai = await ZAI.create();',
     'const zai = await getGatewayZai();'),
]

changed = []
for rel, old, new in edits:
    p = ROOT / rel
    src = p.read_text()
    if old in src:
        p.write_text(src.replace(old, new))
        changed.append(rel)
    else:
        print(f"!! لم أجد النمط في {rel}")

# إضافة import للملفات المعدّلة التي لا تستوردها بعد
for rel in dict.fromkeys(changed):
    p = ROOT / rel
    src = p.read_text()
    if 'ai-gateway' not in src:
        lines = src.split("\n")
        # أدخِل بعد آخر import من "@/lib/..." أو أول import
        idx = 0
        for i, ln in enumerate(lines[:40]):
            if ln.startswith('import ') and ('@/lib/' in ln or '@/' in ln):
                idx = i
        if idx == 0:
            for i, ln in enumerate(lines[:40]):
                if ln.startswith('import '):
                    idx = i
                    break
        lines.insert(idx + 1, IMPORT_LINE.rstrip())
        p.write_text("\n".join(lines))
        print(f"+import {rel}")

print("\n=== الملفات المعدّلة ===")
for rel in dict.fromkeys(changed):
    print(rel)
