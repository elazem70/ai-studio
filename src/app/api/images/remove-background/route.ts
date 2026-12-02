import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { logEvent } from "@/lib/logger";
import { resolveFilePath, dataRootSync } from "@/lib/security/resolve-file-path";
const DATA_ROOT = dataRootSync();
import { aiEditFrameLocked } from "@/lib/ai-image-edit";
import { trackUsage } from "@/lib/usage";
import { detectHeadwearFile, needsHeadwearAsk, headwearConfirmResponse, buildHeadwearClause } from "@/lib/headwear";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RESULTS_ROOT = path.join(DATA_ROOT, "results");
export async function POST(req: NextRequest) {
  trackUsage("image_remove_background");
  const body = await req.json().catch(() => ({}));
  if (!body.sourcePath) return NextResponse.json({ error: "Missing sourcePath" }, { status: 400 });
  try { body.sourcePath = await resolveFilePath(body.sourcePath); } catch { return NextResponse.json({ error: "Source not found" }, { status: 404 }); }
  await fs.mkdir(RESULTS_ROOT, { recursive: true });
  const bgColor = body.backgroundColor ?? "#ffffff";
  // ── غطاء الرأس (تعميم المالك 2026-11-15 على كل الخدمات التوليدية): قبل
  // التوليد نفحص المصدر؛ إن عليه غطاء (حجاب/طاقية/كاب…) نرسل
  // needsConfirmation فيسأل التطبيق داخليًا «هل تريد الاحتفاظ بغطاء الرأس؟»
  // نعم = يبقى الغطاء حرفيًا مع إزالة الخلفية، لا = يُزال ويظهر الشعر الطبيعي.
  const keepHeadwear = typeof body?.keepHeadwear === "boolean" ? body.keepHeadwear : undefined;
  if (keepHeadwear === undefined) {
    try {
      const chk = await detectHeadwearFile(body.sourcePath);
      if (needsHeadwearAsk(chk)) return NextResponse.json(headwearConfirmResponse(chk));
    } catch { /* فشل الكشف لا يحجب الخدمة */ }
  }
  const headwearClause = keepHeadwear === undefined ? "" : buildHeadwearClause(keepHeadwear);
  try {
    const prompt = `Remove the background from this photo. Keep ONLY the main subject (person, object, or product). Replace the background with a solid ${bgColor} color. 

CRITICAL: 1. Identify the main subject 2. Remove ALL background 3. Place subject on solid ${bgColor} 4. Keep subject's edges clean — no halo, no leftover background 5. Preserve subject exactly — face, body, clothing, shadows from subject 6. Keep the exact same framing and full field of view — do not crop or zoom${headwearClause}`;

    // Frame-locked: no backend center-crop, result at the source's exact
    // dimensions. edgeLock=false — the background (i.e. the border bands)
    // legitimately changes here.
    const result = await aiEditFrameLocked({ sourcePath: body.sourcePath, prompt, edgeLock: false });
    const buffer = result.buffer;
    const srcW = result.width, srcH = result.height;
    const outName = `no-bg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    const outPath = path.join(RESULTS_ROOT, outName);
    await fs.writeFile(outPath, buffer);
    await logEvent({ category: "tryon", message: `Background removed (AI)` });
    return NextResponse.json({ url: `/results/${outName}`, path: outPath, width: srcW, height: srcH, size: buffer.length, method: "ai-remove-bg", backgroundColor: bgColor });
  } catch (e) { await logEvent({ category: "tryon", level: "error", message: "Remove BG failed", details: e instanceof Error ? e.message : String(e) }); return NextResponse.json({ error: "Remove BG failed", message: e instanceof Error ? e.message : "unknown" }, { status: 500 }); }
}
