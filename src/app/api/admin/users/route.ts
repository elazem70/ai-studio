import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken, hashPassword } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** قائمة كل المستخدمين — admin/assistant/owner */
export async function GET(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && admin.role !== "assistant" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });
    const users = await db.user.findMany({
      select: { id: true, name: true, username: true, email: true, phone: true, role: true, isOwner: true, isSuspended: true, isVerified: true, createdAt: true, updatedAt: true,
        subscription: { select: { plan: true, status: true, expiresAt: true } } },
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json({ users, total: users.length });
  } catch (e: any) { return NextResponse.json({ error: e?.message }, { status: 500 }); }
}

/**
 * إدارة عمليات التسجيل — إنشاء مستخدم جديد من المدير مباشرة (طلب 2026-11-11).
 * المدير (admin/owner) فقط. الحساب يُنشأ مؤكدًا وفعّالًا بلا OTP.
 */
export async function POST(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });

    const body = await req.json();
    const { name, username, email, phone, password, role } = body;
    if (!password || String(password).length < 4)
      return NextResponse.json({ error: "كلمة المرور قصيرة — 4 أحرف على الأقل" }, { status: 400 });
    if (!email && !phone && !username)
      return NextResponse.json({ error: "مطلوب بريد أو هاتف أو اسم مستخدم واحد على الأقل" }, { status: 400 });

    const dup = await db.user.findFirst({
      where: {
        OR: [
          email ? { email: String(email).toLowerCase() } : {},
          phone ? { phone: String(phone) } : {},
          username ? { username: String(username) } : {},
        ].filter((o) => Object.keys(o).length > 0),
      },
    });
    if (dup) {
      const field = dup.email && email && dup.email === String(email).toLowerCase()
        ? "البريد الإلكتروني"
        : dup.phone && phone && dup.phone === String(phone)
          ? "رقم الهاتف"
          : "اسم المستخدم";
      return NextResponse.json({ error: `${field} مستخدم بالفعل لحساب آخر` }, { status: 409 });
    }

    const validRoles = ["user", "admin", "assistant"];
    const safeRole = role && validRoles.includes(role) ? role : "user";

    const user = await db.user.create({
      data: {
        name: name ? String(name) : null,
        username: username ? String(username) : null,
        email: email ? String(email).toLowerCase() : null,
        phone: phone ? String(phone) : null,
        passwordHash: hashPassword(String(password)),
        role: safeRole,
        isVerified: true,
        isSuspended: false,
      },
      select: { id: true, name: true, username: true, email: true, phone: true, role: true, createdAt: true },
    });
    // منح الصلاحيات القياسية للأدوات
    const allPerms = ["studio", "face_swap", "image_tools", "image_convert", "video_enhance", "video_split", "video_trim", "video_merge", "video_convert"];
    await db.permission.createMany({ data: allPerms.map((key) => ({ userId: user.id, key, value: true })) });

    return NextResponse.json({ ok: true, user, message: "تم إنشاء المستخدم" });
  } catch (e: any) {
    if (e?.code === "P2002") return NextResponse.json({ error: "قيمة مكررة — البريد/الهاتف/اسم المستخدم موجود مسبقًا" }, { status: 409 });
    return NextResponse.json({ error: e?.message }, { status: 500 });
  }
}
