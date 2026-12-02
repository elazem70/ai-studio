import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** أسماء عربية للخدمات في التقرير */
const SERVICE_LABELS: Record<string, string> = {
  garment_swap: "تبديل الملابس",
  face_swap: "تبديل الوجوه",
  upload: "رفع الصور",
  chat: "المحادثة الذكية",
  auth: "تسجيل الدخول/الحسابات",
  prompt_enhance: "تحسين الأوامر",
  voice_asr: "الصوت — تحويل كلام لنص",
  voice_tts: "الصوت — تحويل نص لكلام",
  image_expand: "توسيع الصور",
  image_convert: "تحويل صيغ الصور",
};

function labelFor(key: string): string {
  if (SERVICE_LABELS[key]) return SERVICE_LABELS[key];
  if (key.startsWith("image_")) return "أدوات الصور — " + key.slice(6).replace(/_/g, " ");
  if (key.startsWith("video_")) return "أدوات الفيديو — " + key.slice(6).replace(/_/g, " ");
  return key;
}

/**
 * تقرير الاستخدام — طلب المالك 2026-11-11:
 * «تقرير الاستخدام للمشروع واستخدام كل خدمة والخدمة الأكثر استخدامًا».
 *
 * GET /api/admin/usage-report?days=14
 *  - totals:    استخدام كل خدمة (طلبات، نجاح/خطأ، متوسط مدة) + مجموع المشروع
 *  - mostUsed:  الخدمة الأكثر استخدامًا
 *  - daily:     سلسلة يومية لآخر N يوم (افتراضي 14)
 *  - project:   إحصاءات عامة (مستخدمون، جلسات، نتائج، سجلات)
 */
export async function GET(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && admin.role !== "assistant" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });

    const url = new URL(req.url);
    const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get("days") || "14", 10)));

    const rows = await db.usageStat.findMany({ orderBy: [{ date: "desc" }] });

    // ===== تجميع لكل خدمة =====
    const perService = new Map<string, { requests: number; success: number; errors: number; totalMs: number; lastUsed: string | null }>();
    for (const r of rows) {
      const e = perService.get(r.serviceKey) ?? { requests: 0, success: 0, errors: 0, totalMs: 0, lastUsed: null };
      e.requests += r.sessionCount;
      e.success += r.successCount;
      e.errors += r.errorCount;
      e.totalMs += r.totalMs;
      if (!e.lastUsed || r.date > e.lastUsed) e.lastUsed = r.date;
      perService.set(r.serviceKey, e);
    }
    const services = Array.from(perService.entries())
      .map(([key, v]) => ({
        key,
        label: labelFor(key),
        requests: v.requests,
        success: v.success,
        errors: v.errors,
        avgMs: v.requests > 0 ? Math.round(v.totalMs / v.requests) : 0,
        lastUsed: v.lastUsed,
      }))
      .sort((a, b) => b.requests - a.requests);

    const totalRequests = services.reduce((s, x) => s + x.requests, 0);
    const mostUsed = services[0] ?? null;

    // ===== سلسلة يومية =====
    const dayKeys: string[] = [];
    const now = Date.now() + 3 * 3600 * 1000; // توقيت الرياض
    for (let i = days - 1; i >= 0; i--) {
      dayKeys.push(new Date(now - i * 86400_000).toISOString().slice(0, 10));
    }
    const byDayService = new Map<string, Map<string, number>>(); // date -> service -> count
    for (const r of rows) {
      if (!byDayService.has(r.date)) byDayService.set(r.date, new Map());
      const m = byDayService.get(r.date)!;
      m.set(r.serviceKey, (m.get(r.serviceKey) ?? 0) + r.sessionCount);
    }
    const daily = dayKeys.map((date) => {
      const m = byDayService.get(date);
      const total = m ? Array.from(m.values()).reduce((a, b) => a + b, 0) : 0;
      const top = m ? Array.from(m.entries()).sort((a, b) => b[1] - a[1])[0] : null;
      return { date, total, topService: top ? labelFor(top[0]) : null, topCount: top ? top[1] : 0 };
    });

    // ===== إحصاءات المشروع =====
    const [totalUsers, admins, assistants, suspendedUsers, activeSessions, totalResults, logCount] = await Promise.all([
      db.user.count(),
      db.user.count({ where: { role: "admin" } }),
      db.user.count({ where: { role: "assistant" } }),
      db.user.count({ where: { isSuspended: true } }),
      db.setting.count({ where: { key: { startsWith: "session:" } } }),
      db.result.count(),
      db.logEntry.count(),
    ]);

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      totals: {
        requests: totalRequests,
        services: services.length,
        success: services.reduce((s, x) => s + x.success, 0),
        errors: services.reduce((s, x) => s + x.errors, 0),
      },
      mostUsed,
      services,
      daily,
      project: { totalUsers, admins, assistants, suspendedUsers, activeSessions, totalResults, logCount },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}
