import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";
import { completeAgentTask, getPendingTasksSummary, removeAgentTask, type AgentId } from "@/lib/agents/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * متابعة تنفيذ المهام الموزّعة — طلب المالك 2026-11-11.
 *
 * GET  /api/agents/tasks          → كل المهام المعلقة عبر الوكلاء
 * POST /api/agents/tasks          → { agentId, taskId, action: "done" | "remove" }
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

    return NextResponse.json({ pending: getPendingTasksSummary() });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && admin.role !== "assistant" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });

    const body = await req.json();
    const { agentId, taskId, action } = body;
    if (!agentId || !taskId || !["done", "remove"].includes(action))
      return NextResponse.json({ error: "حدد agentId و taskId و action (done|remove)" }, { status: 400 });

    const updated =
      action === "done" ? completeAgentTask(agentId as AgentId, taskId) : removeAgentTask(agentId as AgentId, taskId);
    if (!updated) return NextResponse.json({ error: "الوكيل غير موجود" }, { status: 404 });

    return NextResponse.json({
      ok: true,
      message: action === "done" ? "تم تسجيل إنجاز المهمة" : "تم حذف المهمة",
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}
