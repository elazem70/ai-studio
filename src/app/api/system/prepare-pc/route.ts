import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { requireAdmin } from "@/lib/auth";
import { buildPCPackage, getAppVersion, DOWNLOAD_DIR } from "@/lib/backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/system/prepare-pc
 * Ensures the versioned PC package (download/AI-Studio-v<version>.tar.gz)
 * exists — builds it in the background when missing.
 *
 * FIX 2026-11-08 ("زر تشغيل من الكمبيوتر لا يجهّز الحزمة"): the button
 * used to hard-fail with "الحزمة غير جاهزة" when the file was absent.
 * Now the button polls this endpoint; the package self-builds once and
 * the download starts automatically when ready.
 */
let building = false;
let lastError = "";
let lastStartedAt = 0;

function buildInBackground() {
  building = true;
  lastError = "";
  lastStartedAt = Date.now();
  buildPCPackage()
    .then(() => {
      building = false;
    })
    .catch((e) => {
      building = false;
      lastError = String(e?.message || e).slice(-300);
    });
}

export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ ok: false, error: "صلاحيات المدير مطلوبة" }, { status: 401 });

  const version = await getAppVersion();
  const file = path.join(DOWNLOAD_DIR, `AI-Studio-v${version}.tar.gz`);
  const st = await fs.stat(file).catch(() => null);
  if (st && st.size > 0) {
    return NextResponse.json({
      ok: true, ready: true, building: false,
      file: `AI-Studio-v${version}.tar.gz`, sizeMB: Math.round(st.size / 1048576),
    });
  }
  if (building) {
    return NextResponse.json({
      ok: true, ready: false, building: true,
      elapsedSec: Math.round((Date.now() - lastStartedAt) / 1000),
      error: lastError || undefined,
    });
  }
  // stale failure older than 60s → allow a fresh attempt
  if (lastError && Date.now() - lastStartedAt < 60_000) {
    return NextResponse.json({ ok: false, ready: false, building: false, error: lastError });
  }
  buildInBackground();
  return NextResponse.json({ ok: true, ready: false, building: true, elapsedSec: 0 });
}
