import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken, hashPassword } from "@/lib/auth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * تعديل بيانات أي مستخدم — طلب المالك 2026-11-11 «إدارة عمليات التسجيل:
 * صلاحيات غير محدودة للمدير — تعديل اسم المستخدم والاسم الكامل والباسورد
 * والإيميل ورقم الهاتف، ويشمل جميع المستخدمين والمدراء والمساعدين».
 *
 * القواعد:
 *  - يُعدّل فقط من دوره admin أو isOwner.
 *  - التعديل يشمل كل الحسابات: users + admins + assistants.
 *  - الاستثناء الوحيد: حساب المالك (isOwner) لا يُعدَّل إلا من المالك نفسه
 *    (حماية من قفل المشروع بالكامل).
 *  - تعارض التفرد (بريد/هاتف/اسم مستخدم) يعيد رسالة عربية واضحة.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية — التعديل للمدير فقط" }, { status: 403 });

    const target = await db.user.findUnique({ where: { id } });
    if (!target) return NextResponse.json({ error: "المستخدم غير موجود" }, { status: 404 });
    if (target.isOwner && !admin.isOwner)
      return NextResponse.json({ error: "لا يمكن تعديل حساب المالك إلا من المالك نفسه" }, { status: 403 });

    const body = await req.json();
    const updateData: Record<string, unknown> = {};

    // بيانات الحساب النصية — يشمل المدراء والمساعدين وكل المستخدمين
    if (typeof body.name === "string") updateData.name = body.name.trim() || null;
    if (typeof body.username === "string") {
      const u = body.username.trim();
      updateData.username = u || null;
    }
    if (typeof body.email === "string") updateData.email = body.email.trim().toLowerCase() || null;
    if (typeof body.phone === "string") updateData.phone = body.phone.trim() || null;
    if (typeof body.password === "string" && body.password.length > 0) {
      if (body.password.length < 4)
        return NextResponse.json({ error: "كلمة المرور قصيرة — 4 أحرف على الأقل" }, { status: 400 });
      updateData.passwordHash = hashPassword(body.password);
    }
    if (body.role && ["user", "admin", "assistant"].includes(body.role)) updateData.role = body.role;
    if (typeof body.isSuspended === "boolean") updateData.isSuspended = body.isSuspended;
    if (typeof body.isVerified === "boolean") updateData.isVerified = body.isVerified;

    if (Object.keys(updateData).length === 0)
      return NextResponse.json({ error: "لا توجد حقول للتعديل" }, { status: 400 });

    // فحص التفرد مسبقًا برسائل واضحة
    const checks: Array<[string, unknown, string]> = [
      ["email", updateData.email, "البريد الإلكتروني"],
      ["phone", updateData.phone, "رقم الهاتف"],
      ["username", updateData.username, "اسم المستخدم"],
    ];
    for (const [field, value, label] of checks) {
      if (typeof value === "string" && value) {
        const dup = await db.user.findFirst({ where: { [field]: value, NOT: { id } } });
        if (dup) return NextResponse.json({ error: `${label} مستخدم بالفعل لحساب آخر` }, { status: 409 });
      }
    }

    await db.user.update({ where: { id }, data: updateData });
    const changedLabels: string[] = [];
    if ("name" in updateData) changedLabels.push("الاسم");
    if ("username" in updateData) changedLabels.push("اسم المستخدم");
    if ("email" in updateData) changedLabels.push("البريد");
    if ("phone" in updateData) changedLabels.push("الهاتف");
    if ("passwordHash" in updateData) changedLabels.push("كلمة المرور");
    if ("role" in updateData) changedLabels.push("الدور");
    if ("isSuspended" in updateData) changedLabels.push("الإيقاف");
    if ("isVerified" in updateData) changedLabels.push("التأكيد");
    return NextResponse.json({ ok: true, message: `تم تحديث: ${changedLabels.join("، ")}` });
  } catch (e: any) {
    if (e?.code === "P2002") return NextResponse.json({ error: "قيمة مكررة — البريد/الهاتف/اسم المستخدم موجود مسبقًا" }, { status: 409 });
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });

    const target = await db.user.findUnique({ where: { id } });
    if (!target) return NextResponse.json({ error: "المستخدم غير موجود" }, { status: 404 });
    if (target.isOwner) return NextResponse.json({ error: "لا يمكن حذف حساب المالك" }, { status: 403 });
    await db.user.delete({ where: { id } });
    return NextResponse.json({ ok: true, message: "تم الحذف" });
  } catch (e: any) { return NextResponse.json({ error: e?.message }, { status: 500 }); }
}
