import { NextResponse } from "next/server";
import { promises as fs, createReadStream } from "fs";
import path from "path";
import { Readable } from "stream";
import { requireAdmin } from "@/lib/auth";
import { PROJECT_ROOT } from "@/lib/project-root";
import { DOWNLOAD_DIR } from "@/lib/backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PUBLIC_DIR = path.join(PROJECT_ROOT, "public");

/**
 * GET /api/system/download-part/<name>
 * Streams archive parts and the combine scripts — read from disk AT
 * REQUEST TIME.
 *
 * Sources:
 *   public/    → full-archive parts (ai-studio-complete.tar.gz.NN.part)
 *                + combine-parts.(sh|bat) + combine-pc.(sh|bat)
 *   download/  → PC package parts (AI-Studio-v<ver>.tar.gz.NN.part)
 *                FIX 2026-11-13 (التحميل ينقطع): حزمة الكمبيوتر 805MB تُقسَّم
 *                إلى أجزاء ~90MB تُحمَّل منفصلة وتُدمج بـ combine-pc.bat.
 *
 * Why not link to /<name> directly: the Next standalone server scans public/
 * once at startup, so parts written AFTER the server booted 404 forever.
 */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ ok: false, error: "صلاحيات المدير مطلوبة" }, { status: 401 });

  const { name } = await params;
  // strict allow-list — no path traversal, only archive parts + combine scripts
  if (!/^(ai-studio-complete\.tar\.gz\.\d{2}\.part|combine-parts\.(sh|bat)|combine-pc\.(sh|bat)|AI-Studio-v\d+\.\d+\.\d+\.tar\.gz\.\d{2}\.part)$/.test(name)) {
    return NextResponse.json({ ok: false, error: "ملف غير معروف" }, { status: 400 });
  }

  // PC package parts live in download/ (next to the full package —
  // NOT in public/ so they never enter backups or future archives)
  const pcPart = /^AI-Studio-v\d+\.\d+\.\d+\.tar\.gz\.\d{2}\.part$/.test(name);
  const file = path.join(pcPart ? DOWNLOAD_DIR : PUBLIC_DIR, name);
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) throw new Error("not a file");
    const stream = createReadStream(file);
    const readable = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    return new NextResponse(readable, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Content-Length": String(stat.size),
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ ok: false, error: "الجزء غير موجود — أعد فتح نافذة النسخة الكاملة لإعادة البناء" }, { status: 404 });
  }
}
