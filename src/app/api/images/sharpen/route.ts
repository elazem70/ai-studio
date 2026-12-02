import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { logEvent } from "@/lib/logger";
import { resolveFilePath, dataRootSync } from "@/lib/security/resolve-file-path";
import { trackUsage } from "@/lib/usage";
const DATA_ROOT = dataRootSync();
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const RESULTS_ROOT = path.join(DATA_ROOT, "results");
export async function POST(req: NextRequest) {
  trackUsage("image_sharpen");
  const body = await req.json().catch(() => ({}));
  if (!body.sourcePath) return NextResponse.json({ error: "Missing sourcePath" }, { status: 400 });
  try { body.sourcePath = await resolveFilePath(body.sourcePath); } catch { return NextResponse.json({ error: "Source not found" }, { status: 404 }); }
  await fs.mkdir(RESULTS_ROOT, { recursive: true });
  const amount = Math.min(5, Math.max(0.1, body.amount ?? 1.5));
  try {
    const buffer = await sharp(body.sourcePath).sharpen({ sigma: amount, m1: Math.max(1, amount * 0.8), m2: Math.max(1.5, amount * 1.6) }).png({ quality: 92 }).toBuffer();
    const outName = `sharpen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    const outPath = path.join(RESULTS_ROOT, outName);
    await fs.writeFile(outPath, buffer);
    // أبعاد الناتج — الواجهة (updateImage) تحتاجهما لتحديث الصورة والتاريخ
    const meta = await sharp(buffer).metadata();
    await logEvent({ category: "tryon", message: `Sharpened sigma=${amount}` });
    return NextResponse.json({ url: `/results/${outName}`, path: outPath, size: buffer.length, width: meta.width, height: meta.height, amount, method: "sharp-sharpen" });
  } catch (e) { return NextResponse.json({ error: "Sharpen failed", message: e instanceof Error ? e.message : "unknown" }, { status: 500 }); }
}
