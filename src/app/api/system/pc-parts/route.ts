import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { requireAdmin } from "@/lib/auth";
import { DOWNLOAD_DIR } from "@/lib/backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/system/pc-parts
 * قائمة أجزاء حزمة الكمبيوتر المقسّمة (AI-Studio-v<ver>.tar.gz.NN.part)
 * الموجودة فعليًا في download/ — تستهلكها نافذة التحميل لعرض "تحميل مقسّم"
 * يصمد أمام انقطاع الاتصال (شكوى 2026-11-13: التحميل ينقطع).
 */
export async function GET(req: Request) {
  const admin = await requireAdmin(req);
  if (!admin) return NextResponse.json({ ok: false, error: "صلاحيات المدير مطلوبة" }, { status: 401 });

  const files = await fs.readdir(DOWNLOAD_DIR).catch(() => [] as string[]);
  const partFiles = files
    .filter((f) => /^AI-Studio-v\d+\.\d+\.\d+\.tar\.gz\.\d{2}\.part$/.test(f))
    .sort();
  const pkg = partFiles[0]?.match(/^(AI-Studio-v\d+\.\d+\.\d+\.tar\.gz)\./)?.[1] ?? null;
  const parts: { name: string; sizeMB: number }[] = [];
  for (const f of partFiles) {
    const st = await fs.stat(path.join(DOWNLOAD_DIR, f)).catch(() => null);
    if (st) parts.push({ name: f, sizeMB: Math.round((st.size / 1048576) * 10) / 10 });
  }
  const totalMB = Math.round(parts.reduce((s, p) => s + p.sizeMB, 0));
  return NextResponse.json(
    { ok: true, pkg, count: parts.length, totalMB, parts },
    { headers: { "Cache-Control": "no-store" } }
  );
}
