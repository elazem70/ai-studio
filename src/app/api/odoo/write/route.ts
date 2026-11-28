/**
 * /api/odoo/write — إنشاء وتعديل جهات الاتصال في Odoo (بطلب المالك 2026-11-16).
 * أمان:
 *   - صلاحيات: admin / assistant / owner فقط (مثل بقية واجهات Odoo).
 *   - النماذج محدودة بـ ODOO_WRITE_MODELS (res.partner فقط).
 *   - الحقول محدودة بـ PARTNER_WRITABLE_FIELDS (بدون حقول محاسبية أو صلاحيات).
 *   - لا حذف (unlink غير متاح عبر هذا المسار).
 *
 * Body: { action: "create" | "write", model: "res.partner",
 *          values: { name, email?, phone?, city?, street?... }
 *          ids?: number[]  (للكتابة فقط — أرقام السجلات) }
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";
import {
  odooCreate, odooWrite, sanitizeOdooValues,
  ODOO_WRITE_MODELS, PARTNER_WRITABLE_FIELDS,
} from "@/lib/odoo";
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

export async function POST(req: NextRequest) {
  try {
    const { error } = await requireAdmin(req);
    if (error) return error;

    const { action, model, values, ids } = (await req.json().catch(() => ({}))) as {
      action?: string; model?: string; values?: Record<string, any>; ids?: number[];
    };
    if (action !== "create" && action !== "write")
      return NextResponse.json({ ok: false, error: "الإجراء يجب أن يكون create أو write" }, { status: 400 });
    const m = (model || "res.partner").trim();
    if (!ODOO_WRITE_MODELS.includes(m as (typeof ODOO_WRITE_MODELS)[number]))
      return NextResponse.json(
        { ok: false, error: `الكتابة مسموحة فقط على: ${ODOO_WRITE_MODELS.join(", ")}` }, { status: 400 });

    if (!values || typeof values !== "object")
      return NextResponse.json({ ok: false, error: "القيم values مطلوبة ككائن" }, { status: 400 });

    if (action === "create") {
      const { values: safe, rejected } = sanitizeOdooValues(m, values);
      if (!safe.name)
        return NextResponse.json(
          { ok: false, error: "اسم جهة الاتصال name مطلوب للإنشاء", rejectedFields: rejected }, { status: 400 });
      const r = await odooCreate(m, [safe]);
      if (!r.ok)
        return NextResponse.json({ ok: false, humanError: r.humanError, error: r.error, status: r.status }, { status: 502 });
      const newId = Array.isArray(r.data) ? r.data[0] : r.data;
      return NextResponse.json({ ok: true, ids: Array.isArray(r.data) ? r.data : [newId], rejectedFields: rejected });
    }

    // write
    const idList = Array.isArray(ids) ? ids.filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!idList.length)
      return NextResponse.json(
        { ok: false, error: "أرقام السجلات ids مطلوبة للتعديل — ابحث أولًا عبر /api/odoo/query" }, { status: 400 });
    const { values: safe, rejected } = sanitizeOdooValues(m, values);
    if (!Object.keys(safe).length)
      return NextResponse.json(
        { ok: false, error: `لا يوجد حقل صالح للتعديل — المسموح: ${PARTNER_WRITABLE_FIELDS.join(", ")}`, rejectedFields: rejected },
        { status: 400 });
    const r = await odooWrite(m, idList, safe);
    if (!r.ok)
      return NextResponse.json({ ok: false, humanError: r.humanError, error: r.error, status: r.status }, { status: 502 });
    return NextResponse.json({ ok: true, ids: idList, updated: r.data, rejectedFields: rejected });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
