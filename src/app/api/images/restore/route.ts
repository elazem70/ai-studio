import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { logEvent } from "@/lib/logger";
import { resolveFilePath, dataRootSync } from "@/lib/security/resolve-file-path";
const DATA_ROOT = dataRootSync();
import { aiEditFrameLocked } from "@/lib/ai-image-edit";
import { detectHeadwearFile, needsHeadwearAsk, buildHeadwearClause, headwearConfirmResponse } from "@/lib/headwear";
import { trackUsage } from "@/lib/usage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RESULTS_ROOT = path.join(DATA_ROOT, "results");
export async function POST(req: NextRequest) {
  trackUsage("image_restore");
  const body = await req.json().catch(() => ({}));
  if (!body.sourcePath) return NextResponse.json({ error: "Missing sourcePath" }, { status: 400 });
  try { body.sourcePath = await resolveFilePath(body.sourcePath); } catch { return NextResponse.json({ error: "Source not found" }, { status: 404 }); }
  // غطاء الرأس (تعميم 2026-11-15): المصدر له غطاء → اسأل احتفاظ/إزالة قبل الترميم
  const keepHw = body.keepHeadwear;
  if (keepHw === undefined || keepHw === null) {
    const hwSrc = await detectHeadwearFile(body.sourcePath);
    if (needsHeadwearAsk(hwSrc)) return NextResponse.json(headwearConfirmResponse(hwSrc));
  }
  const hwClause = keepHw == null ? "" : buildHeadwearClause(keepHw === true);
  await fs.mkdir(RESULTS_ROOT, { recursive: true });
  try {
    const prompt = `Restore this old, damaged, or deteriorated photograph. Remove scratches, dust spots, tears, creases, stains, water damage. Repair faded colors — restore natural tones. Reduce excessive grain. Fix cracks. Sharpen blurry faces. Restore contrast. Preserve the composition and the FULL field of view EXACTLY — do not crop, zoom, or shift the frame. DO NOT change composition, pose, identity. DO NOT add new elements. DO NOT modernize. RESULT: A restored version looking clean and well-preserved.${hwClause}`;
    // Frame-locked: keeps the source's exact dimensions and field of view
    // (the old fixed 1024x1024 canvas made the backend crop a 4:3 photo).
    const result = await aiEditFrameLocked({ sourcePath: body.sourcePath, prompt, edgeLock: false });
    const buffer = result.buffer;
    const outName = `restored-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    const outPath = path.join(RESULTS_ROOT, outName);
    await fs.writeFile(outPath, buffer);
    await logEvent({ category: "tryon", message: `Restored: ${result.width}x${result.height}, canvas=${result.canvas}` });
    return NextResponse.json({ url: `/results/${outName}`, path: outPath, width: result.width, height: result.height, size: buffer.length, method: "ai-restore", canvas: result.canvas });
  } catch (e) {
    await logEvent({ category: "tryon", level: "error", message: "Restore failed", details: e instanceof Error ? e.message : String(e) });
    return NextResponse.json({ error: "Restore failed", message: e instanceof Error ? e.message : "unknown" }, { status: 500 });
  }
}
