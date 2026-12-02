import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { resolveDataRoot } from "@/lib/security/resolve-file-path";

/**
 * Shared file serving for /uploads/[file] and /results/[file] — 2026-11-10.
 *
 * Perf fixes that address "المشروع كله بطيء":
 *  1. ?thumb=1 → on-the-fly 512px WebP (with in-memory cache) so UI
 *     thumbnails stop downloading 5–15MB originals.
 *  2. Cache-Control: immutable, 1 year — filenames are unique forever
 *     (timestamp + random), so a cached copy can never go stale.
 *  3. Same multi-root lookup as before (permanent root first, legacy roots after).
 *
 * Security: basename only, extension allow-list, resolved path must stay
 * inside the root (no path traversal).
 */

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".tiff": "image/tiff",
  ".tif": "image/tiff",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".json": "application/json",
  ".txt": "text/plain",
};

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif"]);

const THUMB_EDGE = 512;
const THUMB_QUALITY = 78;
const THUMB_CACHE_MAX = 200;

/** filenames are unique & immutable → safe to cache the resized bytes in RAM */
const thumbCache = new Map<string, Buffer>();

function cachePut(key: string, buf: Buffer): void {
  if (thumbCache.size >= THUMB_CACHE_MAX) {
    // drop the oldest entry (insertion-order Map)
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
  thumbCache.set(key, buf);
}

async function readFromRoots(kind: "uploads" | "results", safeName: string): Promise<Buffer | null> {
  const roots: string[] = [
    await resolveDataRoot(),
    "/home/z/my-project/.next/standalone/data",
    path.join(process.cwd(), "data"),
  ];
  const kindRoots = roots.map((r) => path.resolve(path.join(r, kind)));
  for (let i = 0; i < roots.length; i++) {
    const target = path.resolve(path.join(roots[i], kind, safeName));
    if (!target.startsWith(kindRoots[i] + path.sep)) continue;
    try {
      return await fs.readFile(target);
    } catch (e: unknown) {
      if ((e as { code?: string })?.code !== "ENOENT") throw e;
    }
  }
  /* شبكة الإنقاذ من مرآة الحارس var (بلاغ «فشل تحميل الملابس» 2026-11-16):
   * جلسة قديمة تعرض صورًا حذفها تنظيف data بينما النسخة كاملة في
   * var/uploads — كانت ترجع 404 فتظهر مصغّرات مكسورة. عند العثور في
   * المرآة نُعيد الملف لجذر data القانوني (شفاء ذاتي) ونخدمه منه. */
  const mirrorTarget = path.resolve(path.join("/home/z/my-project/var", kind, safeName));
  const mirrorRoot = path.resolve(path.join("/home/z/my-project/var", kind));
  if (mirrorTarget.startsWith(mirrorRoot + path.sep)) {
    try {
      const buf = await fs.readFile(mirrorTarget);
      try {
        const canonical = path.resolve(path.join(await resolveDataRoot(), kind, safeName));
        await fs.mkdir(path.dirname(canonical), { recursive: true });
        await fs.copyFile(mirrorTarget, canonical);
        console.log(`[serve-data-file] self-healed from mirror: ${kind}/${safeName}`);
      } catch { /* النسخ فشل — نخدم من المرآة مباشرة */ }
      return buf;
    } catch (e: unknown) {
      if ((e as { code?: string })?.code !== "ENOENT") throw e;
    }
  }
  return null;
}

/** 512px WebP preview — cached in RAM. Falls back to the original buffer on any sharp error. */
async function makeThumb(kind: string, safeName: string, buf: Buffer): Promise<Buffer> {
  const key = `${kind}/${safeName}`;
  const hit = thumbCache.get(key);
  if (hit) return hit;
  try {
    const out = await sharp(buf, { animated: false })
      .rotate() // respect EXIF orientation
      .resize(THUMB_EDGE, THUMB_EDGE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: THUMB_QUALITY })
      .toBuffer();
    cachePut(key, out);
    return out;
  } catch {
    return buf;
  }
}

/** Buffer → ArrayBuffer (نسخة واحدة صالحة كـ BodyInit مع أنواع TS الحديثة) */
function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

export async function serveDataFile(
  kind: "uploads" | "results",
  req: NextRequest,
  file: string,
): Promise<NextResponse> {
  try {
    const safeName = path.basename(file);
    if (!safeName || safeName !== file || safeName.includes("..")) {
      return NextResponse.json({ ok: false, error: "Invalid filename" }, { status: 400 });
    }
    const ext = path.extname(safeName).toLowerCase();
    if (!ext || !MIME[ext]) {
      return NextResponse.json({ ok: false, error: "Unsupported file type" }, { status: 400 });
    }

    const buf = await readFromRoots(kind, safeName);
    if (!buf) {
      return NextResponse.json({ ok: false, error: "File not found" }, { status: 404 });
    }

    // ?thumb=1 → small WebP preview (images only; videos/svg/others served as-is)
    const wantThumb = req.nextUrl.searchParams.get("thumb") === "1" && IMAGE_EXTS.has(ext);
    if (wantThumb) {
      const thumb = await makeThumb(kind, safeName, buf);
      return new NextResponse(toArrayBuffer(thumb), {
        status: 200,
        headers: {
          "Content-Type": "image/webp",
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Length": String(thumb.length),
        },
      });
    }

    return new NextResponse(toArrayBuffer(buf), {
      status: 200,
      headers: {
        "Content-Type": MIME[ext],
        // unique immutable filenames → cache for a year (was 1h + revalidate)
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Length": String(buf.length),
      },
    });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Server error" },
      { status: 500 },
    );
  }
}
