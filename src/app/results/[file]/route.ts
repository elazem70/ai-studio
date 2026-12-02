import { NextRequest, NextResponse } from "next/server";
import { serveDataFile } from "@/lib/serve-data-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /results/[file] — serve a generated/result file from data/results/.
 * ?thumb=1 → 512px WebP preview (RAM-cached) for fast UI thumbnails.
 * Implementation shared with /uploads/[file] in src/lib/serve-data-file.ts.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  return serveDataFile("results", req, file);
}
