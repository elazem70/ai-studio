/**
 * /api/odoo/query — استعلام قراءة عام على نماذج Odoo (JSON/2 search_read).
 * قراءة فقط: search_read / search_count — لا إنشاء ولا تعديل ولا حذف.
 * صلاحيات: admin / assistant / owner.
 *
 * Body: { model: "res.partner", domain?: [...], fields?: [...], limit?: 20, order?: "id desc" }
 */
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken } from "@/lib/auth";
import { odooSearchRead, odooSearchCount } from "@/lib/odoo";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MODEL_RE = /^[a-z][a-z0-9_.]{1,80}$/;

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

    const { model, domain, fields, limit, order, method } = (await req.json().catch(() => ({}))) as {
      model?: string; domain?: any[]; fields?: string[]; limit?: number; order?: string; method?: string;
    };
    if (!model || !MODEL_RE.test(model.trim()))
      return NextResponse.json({ ok: false, error: "اسم نموذج Odoo غير صالح — مثل res.partner" }, { status: 400 });

    if (method === "search_count") {
      const r = await odooSearchCount(model.trim(), Array.isArray(domain) ? domain : []);
      return NextResponse.json({ ok: r.ok, data: r.data, humanError: r.humanError, status: r.status }, { status: r.ok ? 200 : 502 });
    }

    const r = await odooSearchRead(model.trim(), {
      domain: Array.isArray(domain) ? domain : [],
      fields: Array.isArray(fields) && fields.length ? fields.slice(0, 20) : ["name"],
      limit: typeof limit === "number" ? limit : 20,
      order: typeof order === "string" && /^[\w ,]+$/.test(order) ? order : undefined,
    });
    return NextResponse.json({ ok: r.ok, data: r.data, humanError: r.humanError, status: r.status }, { status: r.ok ? 200 : 502 });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message }, { status: 500 });
  }
}
