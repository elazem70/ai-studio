/**
 * /api/odoo/status — فحص الاتصال بموقع Odoo (قراءة فقط).
 * صلاحيات: admin / assistant / owner — مثل بقية واجهات الإدارة.
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";
import { odooTestConnection } from "@/lib/odoo";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function requireAdmin(req: NextRequest) {
  const token = getSessionToken(req);
  if (!token) return { error: NextResponse.json({ error: "غير مسجل" }, { status: 401 }) };
  const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
  if (!session) return { error: NextResponse.json({ error: "جلسة منتهية" }, { status: 401 }) };
  const admin = await db.user.findUnique({ where: { id: session.value } });
  if (!admin || (admin.role !== "admin" && admin.role !== "assistant" && !admin.isOwner))
    return { error: NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 }) };
  return { admin };
}

export async function GET(req: NextRequest) {
  try {
    const { error } = await requireAdmin(req);
    if (error) return error;
    const status = await odooTestConnection();
    return NextResponse.json({ ok: true, status });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
