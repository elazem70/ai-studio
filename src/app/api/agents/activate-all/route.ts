import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";
import { listAgents, setAgentEnabled } from "@/lib/agents/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * تنشيط وتفعيل جميع الوكلاء — طلب المالك 2026-11-11:
 * «مهمة اصدار التعليمات وتنشيط وتفعيل اداء جميع الوكلاء».
 *
 * POST /api/agents/activate-all → يفعّل كل الوكلاء المتوقفين
 * POST /api/agents/activate-all  body: { disable: true } → يوقف الكل
 */
export async function POST(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && admin.role !== "assistant" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });

    let disable = false;
    try {
      const body = await req.json();
      disable = body?.disable === true;
    } catch {
      /* جسم فارغ = تفعيل */
    }

    const all = listAgents();
    let changed = 0;
    for (const a of all) {
      if (a.enabled !== !disable) {
        setAgentEnabled(a.id, !disable);
        changed++;
      }
    }

    await db.adminCommandLog.create({
      data: {
        adminId: admin.id,
        rawCommand: disable ? "إيقاف جميع الوكلاء" : "تفعيل جميع الوكلاء",
        parsedJson: JSON.stringify({ disable }),
        action: disable ? "deactivate_all_agents" : "activate_all_agents",
        result: `${changed} وكيل`,
        success: true,
      },
    });

    return NextResponse.json({
      ok: true,
      message: disable ? `تم إيقاف ${changed} وكيل` : `تم تنشيط وتفعيل ${changed} وكيل — الجميع في وضع التشغيل الآن`,
      changed,
      total: all.length,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}
