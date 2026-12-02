import { dataRootSync } from "@/lib/security/resolve-file-path";
const DATA_ROOT = dataRootSync();
import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { trackUsage } from "@/lib/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 3600;

const SESSIONS = path.join(DATA_ROOT, "sessions");

/**
 * POST /api/video/merge/upload   (2026-11-28 — مسار مفقود أُنشئ أثناء فحص
 * الأدوات بعد الدمج: الواجهة ترسل ملفات الدمج إلى هذا العنوان
 * (video-editor-panel doUploadMergeFile) بينما الشجرة تملك finalize فقط،
 * فكان الدمج يفشل دائمًا بـ 404 ثم «Session not found»).
 *
 * Query params:
 *   sessionId: merge-<ts>-<rand> من الواجهة
 *   index:     ترتيب المقطع (1-based) — يحسم ترتيب files.txt
 *   filename:  اسم الملف الأصلي (يُنقّى)
 *   size:      الحجم الكلي (للتحقق)
 * Body: raw video bytes (streamed to disk)
 *
 * يكتب الملف باسم "<index>-<safeName>" ويسجّل الاسم في files.txt بالترتيب
 * حسب index (يُعاد بناؤه من أسماء الملفات الموجودة — لا يهتم بترتيب الوصول).
 */
export async function POST(req: NextRequest) {
  trackUsage("video_merge_upload");
  const url = new URL(req.url);
  const sessionId = (url.searchParams.get("sessionId") || "").trim();
  const index = parseInt(url.searchParams.get("index") || "0", 10);
  const rawFilename = url.searchParams.get("filename") || `clip-${index || 1}.mp4`;
  const expectedSize = parseInt(url.searchParams.get("size") || "0", 10);

  if (!sessionId || !/^merge-[A-Za-z0-9_-]{4,80}$/.test(sessionId)) {
    return NextResponse.json({ error: "Missing or invalid sessionId" }, { status: 400 });
  }
  if (!index || index < 1 || index > 200) {
    return NextResponse.json({ error: "Missing or invalid index" }, { status: 400 });
  }

  // تنقية اسم الملف: احتفاظ بالحروف/الأرقام/الشرطات فقط + حد طول
  const safeName = rawFilename.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || `clip-${index}.mp4`;
  const sessionDir = path.join(SESSIONS, sessionId);
  const target = path.join(sessionDir, `${index}-${safeName}`);

  // حماية path traversal: الهدف يجب أن يبقى داخل مجلد الجلسة
  if (!path.resolve(target).startsWith(path.resolve(sessionDir) + path.sep)) {
    return NextResponse.json({ error: "Invalid filename" }, { status: 400 });
  }

  try {
    await fs.mkdir(sessionDir, { recursive: true });

    // سقف الحجم — 2GB لكل مقطع (تجميع فيديو محلي)
    const MAX = 2 * 1024 * 1024 * 1024;
    if (expectedSize > MAX) {
      return NextResponse.json({ error: "File too large (max 2GB)" }, { status: 413 });
    }

    const buf = Buffer.from(await req.arrayBuffer());
    if (!buf.length) {
      return NextResponse.json({ error: "Empty body" }, { status: 400 });
    }
    if (expectedSize > 0 && Math.abs(buf.length - expectedSize) > expectedSize * 0.02 + 1024) {
      return NextResponse.json(
        { error: `Size mismatch: got ${buf.length}, expected ${expectedSize}` },
        { status: 400 }
      );
    }
    await fs.writeFile(target, buf);

    // files.txt بالترتيب حسب index — يُعاد بناؤه كاملًا من الملفات الموجودة
    const entries = (await fs.readdir(sessionDir)).filter((f) => f !== "files.txt");
    entries.sort((a, b) => {
      const ia = parseInt(a.split("-", 1)[0] || "0", 10);
      const ib = parseInt(b.split("-", 1)[0] || "0", 10);
      return ia - ib || a.localeCompare(b);
    });
    await fs.writeFile(path.join(sessionDir, "files.txt"), entries.join("\n"), "utf-8");

    return NextResponse.json({
      ok: true,
      sessionId,
      index,
      saved: `${index}-${safeName}`,
      bytes: buf.length,
      totalFiles: entries.length,
    });
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    return NextResponse.json({ error: "Merge upload failed", message: msg }, { status: 500 });
  }
}
