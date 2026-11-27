import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";
import { addAgentTask, listAgents, type AgentId } from "@/lib/agents/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * توزيع المهام على الوكلاء — طلب المالك 2026-11-11:
 * «وكيل مساعد المدير … ارسال المهام وتوزيعها على الوكلاء ومتابعة تنفيذها».
 *
 * POST /api/agents/dispatch
 * Body: { task: string, targets: AgentId[] | "all" }
 *
 * يضيف المهمة لكل وكيل هدف بحالة "pending"، ويسجّل العملية في AdminCommandLog
 * حتى يتابعها وكيل مساعد المدير في تقاريره الدورية.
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

    const body = await req.json();
    const taskText = String(body.task ?? "").trim();
    if (!taskText) return NextResponse.json({ error: "نص المهمة مطلوب" }, { status: 400 });

    const all = listAgents();
    let targets: AgentId[];
    if (body.targets === "all") {
      targets = all.map((a) => a.id);
    } else if (Array.isArray(body.targets) && body.targets.length > 0) {
      const valid = new Set<string>(all.map((a) => a.id));
      targets = (body.targets as string[]).filter((t) => valid.has(t)) as AgentId[];
      if (targets.length === 0)
        return NextResponse.json({ error: "لا يوجد وكلاء صالحون في الهدف" }, { status: 400 });
    } else {
      return NextResponse.json({ error: "حدد الوكلاء المستهدفين (targets) أو \"all\"" }, { status: 400 });
    }

    const assignedBy = admin.name || (admin.isOwner ? "المدير" : admin.role);
    const dispatched: Array<{ agentId: string; taskId: string }> = [];
    for (const id of targets) {
      const updated = addAgentTask(id, taskText, assignedBy);
      const newTask = updated?.tasks[updated.tasks.length - 1];
      dispatched.push({ agentId: id, taskId: newTask?.id ?? "?" });
    }

    await db.adminCommandLog.create({
      data: {
        adminId: admin.id,
        rawCommand: `توزيع مهمة: ${taskText}`,
        parsedJson: JSON.stringify({ targets }),
        action: "dispatch_task",
        result: `وزّعت على ${dispatched.length} وكيل`,
        success: true,
      },
    });

    return NextResponse.json({
      ok: true,
      message: `تم توزيع المهمة على ${dispatched.length} وكيل — المتابعة عبر تقارير مساعد المدير`,
      dispatched,
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}
