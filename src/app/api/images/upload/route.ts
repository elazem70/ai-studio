import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import { logEvent } from "@/lib/logger";
import { resolveDataRoot } from "@/lib/security/resolve-file-path";
import { trackUsage } from "@/lib/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 25 * 1024 * 1024; // 25MB — matches the UI hint
const SAFETY_NET_BYTES = 6 * 1024 * 1024; // >6MB → server-side downscale (rare: client already compresses)
const SAFETY_NET_EDGE = 4096;
const FORMATS: Record<string, { mime: string; ext: string }> = {
  jpeg: { mime: "image/jpeg", ext: "jpg" },
  png: { mime: "image/png", ext: "png" },
  webp: { mime: "image/webp", ext: "webp" },
  tiff: { mime: "image/tiff", ext: "tiff" },
  gif: { mime: "image/gif", ext: "gif" },
  bmp: { mime: "image/bmp", ext: "bmp" },
};

/**
 * POST /api/images/upload — receive an image via multipart FormData("file"),
 * validate it as a REAL image (sharp metadata — never trust client mime),
 * store it under data/uploads/ and return an UploadedImage object that the
 * UI (zustand image-store) stores directly.
 *
 * Perf (2026-11-10 — "رفع الصور بطيء جداً"):
 *  - the CLIENT compresses first (src/lib/upload-client.ts): ≤2048px jpeg/webp
 *  - server safety net: if a >6MB original still arrives (old browser /
 *    compression failed), it is downscaled to ≤4096px once here so storage,
 *    serving and every later processing step stay fast
 *
 * Security:
 *  - filename is generated server-side (no user input ever touches the FS)
 *  - type is sniffed from the decoded image itself
 *  - hard 25MB cap
 */
export async function POST(req: NextRequest) {
  trackUsage("upload");
  try {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "errors.invalidImage" }, { status: 400 });
    }
    const blob = file as File;
    if (blob.size <= 0) {
      return NextResponse.json({ error: "errors.invalidImage" }, { status: 400 });
    }
    if (blob.size > MAX_BYTES) {
      return NextResponse.json({ error: "errors.invalidImage" }, { status: 413 });
    }

    const buf = Buffer.from(await blob.arrayBuffer());

    // Real image validation + dimensions (throws if not a decodable image)
    let meta;
    try {
      meta = await sharp(buf).metadata();
    } catch {
      return NextResponse.json({ error: "errors.invalidImage" }, { status: 400 });
    }
    const fmt = FORMATS[(meta.format || "").toLowerCase()];
    if (!fmt) {
      return NextResponse.json({ error: "errors.invalidImage" }, { status: 415 });
    }

    // Server-side safety net — only for rare >6MB uploads (never for animated gif)
    let out: Buffer<ArrayBufferLike> = buf;
    let outFmt = fmt;
    let width = meta.width ?? 0;
    let height = meta.height ?? 0;
    let note = "";
    if (buf.length > SAFETY_NET_BYTES && meta.format !== "gif") {
      try {
        const alpha = Boolean(meta.hasAlpha);
        const pipeline = sharp(buf)
          .rotate() // bake EXIF orientation
          .resize(SAFETY_NET_EDGE, SAFETY_NET_EDGE, { fit: "inside", withoutEnlargement: true });
        const resized = alpha
          ? await pipeline.toBuffer({ resolveWithObject: true }) // keep container (png/webp) for transparency
          : await pipeline.jpeg({ quality: 85, mozjpeg: true }).toBuffer({ resolveWithObject: true });
        if (resized.data.length < buf.length) {
          out = resized.data;
          width = resized.info.width;
          height = resized.info.height;
          if (!alpha) outFmt = FORMATS.jpeg;
          note = ` (safety-net: ${buf.length}B → ${out.length}B ${outFmt.ext})`;
        }
      } catch {
        out = buf; // never fail an upload because of the optimizer
      }
    }

    // Store under data/uploads/ (created on demand — survives fresh clones)
    const root = await resolveDataRoot();
    const uploadsDir = path.join(root, "uploads");
    await fs.mkdir(uploadsDir, { recursive: true });

    const id = crypto.randomUUID();
    const fileName = `${Date.now().toString(36)}-${crypto
      .randomBytes(6)
      .toString("hex")}.${outFmt.ext}`;
    await fs.writeFile(path.join(uploadsDir, fileName), out);

    // Keep a filesystem-safe original name for display only
    const original = (blob.name || "image").replace(/[\\/\r\n\0]/g, "_").slice(0, 120);

    await logEvent({
      category: "tryon",
      message: `Upload: ${original} → ${fileName} (${width}x${height} ${outFmt.ext}, ${out.length}B)${note}`,
    });

    return NextResponse.json({
      id,
      name: original,
      path: `data/uploads/${fileName}`,
      url: `/uploads/${fileName}`,
      mime: outFmt.mime,
      size: out.length,
      width,
      height,
      format: outFmt.ext,
      uploadedAt: Date.now(),
    });
  } catch (e) {
    await logEvent({
      category: "tryon",
      level: "error",
      message: "Upload failed",
      details: e instanceof Error ? e.message : String(e),
    });
    return NextResponse.json(
      { error: "errors.unknown", message: e instanceof Error ? e.message : "unknown" },
      { status: 500 },
    );
  }
}
