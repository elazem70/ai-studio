import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken, hashPassword, verifyPassword } from "@/lib/auth";
import { trackUsage } from "@/lib/usage";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const user = await db.user.findUnique({
      where: { id: session.value },
      include: { subscription: true, permissions: true },
    });
    if (!user) return NextResponse.json({ error: "المستخدم غير موجود" }, { status: 404 });
    return NextResponse.json({
      id: user.id, name: user.name, username: user.username, email: user.email, phone: user.phone,
      role: user.role, isOwner: user.isOwner, isVerified: user.isVerified, isSuspended: user.isSuspended,
      createdAt: user.createdAt,
      subscription: user.subscription ? {
        plan: user.subscription.plan, status: user.subscription.status,
        expiresAt: user.subscription.expiresAt, priceUSD: user.subscription.priceUSD,
      } : null,
      permissions: user.permissions?.map(p => ({ key: p.key, value: p.value })) || [],
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}

/**
 * تعديل بيانات الحساب الشخصي — طلب المالك 2026-11-11 «اريد لكل مستخدم امكانية
 * تعديل الاسم بالكامل واسم المستخدم والباسورد والايميل ورقم الهاتف وكل البيانات
 * لحسابي الخاص».
 *
 * القواعد:
 *  - كل مستخدم مسجّل الدخول يعدّل حسابه هو فقط (لا يمكن تعديل حساب غيره من هنا —
 *    تعديل الحسابات الأخرى من تبويب إدارة المستخدمين للمدير).
 *  - تغيير كلمة المرور يتطلب إدخال كلمة المرور الحالية الصحيحة.
 *  - تعارض التفرد (بريد/هاتف/اسم مستخدم مع حساب آخر) يعيد رسالة عربية واضحة.
 *  - لا يغير هذا المسار الدور ولا حالة الإيقاف — أمانًا من رفع الصلاحيات ذاتيًا.
 */
export async function PUT(req: NextRequest) {
  try {
    trackUsage("auth");
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية — سجّل الدخول من جديد" }, { status: 401 });
    const me = await db.user.findUnique({ where: { id: session.value } });
    if (!me) return NextResponse.json({ error: "المستخدم غير موجود" }, { status: 404 });
    if (me.isSuspended) return NextResponse.json({ error: "الحساب موقوف — لا يمكن تعديل البيانات" }, { status: 403 });

    const body = await req.json();
    const updateData: Record<string, unknown> = {};

    if (typeof body.name === "string") updateData.name = body.name.trim() || null;
    if (typeof body.username === "string") {
      const u = body.username.trim();
      if (u && !/^[a-zA-Z0-9._-]{3,30}$/.test(u))
        return NextResponse.json(
          { error: "اسم المستخدم: 3-30 حرفًا إنجليزيًا/رقمًا فقط (. _ - مسموحة)" },
          { status: 400 }
        );
      updateData.username = u || null;
    }
    if (typeof body.email === "string") {
      const em = body.email.trim().toLowerCase();
      if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em))
        return NextResponse.json({ error: "صيغة البريد الإلكتروني غير صحيحة" }, { status: 400 });
      updateData.email = em || null;
    }
    if (typeof body.phone === "string") updateData.phone = body.phone.trim() || null;

    // كلمة المرور الجديدة — تتطلب كلمة المرور الحالية
    if (typeof body.password === "string" && body.password.length > 0) {
      if (body.password.length < 4)
        return NextResponse.json({ error: "كلمة المرور الجديدة قصيرة — 4 أحرف على الأقل" }, { status: 400 });
      if (!body.currentPassword || !verifyPassword(String(body.currentPassword), me.passwordHash))
        return NextResponse.json({ error: "كلمة المرور الحالية غير صحيحة" }, { status: 403 });
      updateData.passwordHash = hashPassword(body.password);
    }

    if (Object.keys(updateData).length === 0)
      return NextResponse.json({ error: "لا توجد حقول للتعديل" }, { status: 400 });

    // فحص التفرد مسبقًا مع استثناء الحساب الحالي
    const checks: Array<[string, unknown, string]> = [
      ["email", updateData.email, "البريد الإلكتروني"],
      ["phone", updateData.phone, "رقم الهاتف"],
      ["username", updateData.username, "اسم المستخدم"],
    ];
    for (const [field, value, label] of checks) {
      if (typeof value === "string" && value) {
        const dup = await db.user.findFirst({ where: { [field]: value, NOT: { id: me.id } } });
        if (dup) return NextResponse.json({ error: `${label} مستخدم بالفعل لحساب آخر` }, { status: 409 });
      }
    }

    await db.user.update({ where: { id: me.id }, data: updateData });

    const changed: string[] = [];
    if ("name" in updateData) changed.push("الاسم الكامل");
    if ("username" in updateData) changed.push("اسم المستخدم");
    if ("email" in updateData) changed.push("البريد الإلكتروني");
    if ("phone" in updateData) changed.push("رقم الهاتف");
    if ("passwordHash" in updateData) changed.push("كلمة المرور");

    const fresh = await db.user.findUnique({ where: { id: me.id } });
    return NextResponse.json({
      ok: true,
      message: `تم تحديث: ${changed.join("، ")}`,
      user: {
        id: fresh?.id, name: fresh?.name, username: fresh?.username,
        email: fresh?.email, phone: fresh?.phone, role: fresh?.role, isOwner: fresh?.isOwner,
      },
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "خطأ غير متوقع" }, { status: 500 });
  }
}
