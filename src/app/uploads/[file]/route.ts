import { NextRequest, NextResponse } from "next/server";
import { serveDataFile } from "@/lib/serve-data-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /uploads/[file] — serve an uploaded file from data/uploads/.
 * ?thumb=1 → 512px WebP preview (RAM-cached) for fast UI thumbnails.
 * Implementation shared with /results/[file] in src/lib/serve-data-file.ts.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  return serveDataFile("uploads", req, file);
}
