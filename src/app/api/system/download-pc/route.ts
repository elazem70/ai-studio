import { NextResponse } from "next/server";
import { promises as fs, createReadStream } from "fs";
import path from "path";
import { Readable } from "stream";
import { requireAdmin } from "@/lib/auth";
import { getAppVersion, DOWNLOAD_DIR } from "@/lib/backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/system/download-pc
 * Serves the complete PC package: AI-Studio-v<version>.tar.gz
 * (~770MB: code + db + .env + models + one-click launchers).
 * Button 3 of the Quick-Launch set ("تشغيل من الكمبيوتر").
 *
 * FIX 2026-11-13 (التحميل ينقطع): دعم استئناف التحميل عبر HTTP Range —
 * المتصفح عند إعادة المحاولة وcurl -C - يكملان من نقطة التوقف بدل البدء
 * من الصفر (805MB تعني أن أي انقطاع كان يهمل كل ما سبقه).
 */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ ok: false, error: "صلاحيات المدير مطلوبة" }, { status: 401 });

  const version = await getAppVersion();
  const file = path.join(DOWNLOAD_DIR, `AI-Studio-v${version}.tar.gz`);

  try {
    const stat = await fs.stat(file);
    const size = stat.size;
    const baseHeaders: Record<string, string> = {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="AI-Studio-v${version}.tar.gz"`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      ETag: `"pc-${version}-${size}-${Math.round(stat.mtimeMs)}"`,
    };
    const invalid = () =>
      new NextResponse(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${size}` },
      });

    const range = req.headers.get("range");
    if (range) {
      const m = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!m || (m[1] === "" && m[2] === "")) return invalid();
      let start: number;
      let end: number;
      if (m[1] === "") {
        // suffix form: last N bytes
        const n = Math.min(parseInt(m[2], 10), size);
        start = size - n;
        end = size - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] === "" ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start >= size || end < start) return invalid();
      const stream = createReadStream(file, { start, end });
      return new NextResponse(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${size}`,
          "Content-Length": String(end - start + 1),
        },
      });
    }

    const stream = createReadStream(file);
    return new NextResponse(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: { ...baseHeaders, "Content-Length": String(size) },
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: `حزمة الكمبيوتر غير موجودة بعد. اضغط "إنهاء الجلسة" لبنائها، أو استخدم "تحميل النسخة الحالية".`,
      },
      { status: 404 }
    );
  }
}
