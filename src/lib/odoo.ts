/**
 * Odoo JSON/2 API client — الربط الرسمي مع موقع Odoo للمالك.
 *
 * المصدر: المالك زوّد المفتاح (نوع oak — Odoo API Key) ورابط الموقع
 * https://ai-studio-pro.odoo.com — الواجهة المدعومة: POST /json/2/{model}/{method}
 * مع ترويسة Authorization: bearer <key> (تم التحقق فعليًا 2026-11-16:
 * res.partner ردّ ببيانات حقيقية).
 *
 * تخزين الإعدادات (بالأولوية):
 *   1. متغيرات البيئة ODOO_URL / ODOO_MCP_KEY (السيرفر المستقل)
 *   2. جدول Setting: odoo_url / odoo_mcp_key (من لوحة التحكم أو سكربت)
 *
 * الصلاحيات: قراءة للجميع (المدير/المساعد) — والكتابة (إنشاء/تعديل جهات الاتصال)
 * مُفعّلة بطلب المالك 2026-11-16 على نماذج محدودة بقوائم أمان صارمة (بدون حذف).
 */
import { db } from "@/lib/db";

export interface OdooConfig { url: string; key: string; source: "env" | "db" | "none"; }

export async function getOdooConfig(): Promise<OdooConfig> {
  const envUrl = process.env.ODOO_URL?.trim();
  const envKey = process.env.ODOO_MCP_KEY?.trim();
  if (envUrl && envKey) return { url: envUrl.replace(/\/+$/, ""), key: envKey, source: "env" };
  const [urlRow, keyRow] = await Promise.all([
    db.setting.findUnique({ where: { key: "odoo_url" } }),
    db.setting.findUnique({ where: { key: "odoo_mcp_key" } }),
  ]);
  const url = envUrl || urlRow?.value?.trim() || "";
  const key = envKey || keyRow?.value?.trim() || "";
  return { url: url.replace(/\/+$/, ""), key, source: envUrl || envKey ? "env" : url && key ? "db" : "none" };
}

export interface OdooResult<T = any> {
  ok: boolean; status?: number; data?: T; error?: string;
  /** رسالة عربية قصيرة للاستخدام في ردود المساعد */
  humanError?: string;
}

const ODOO_TIMEOUT_MS = 15000;

function humanizeError(status: number, body: any): string {
  if (status === 401) return "المفتاح مرفوض من Odoo (401) — أعد إنشاء المفتاح من إعدادات المستخدم في Odoo";
  if (status === 403) return "المفتاح لا يملك صلاحية الوصول لهذا القسم (403)";
  if (status === 404) return `القسم/النموذج غير موجود في Odoo (404)${body?.message ? `: ${body.message}` : ""}`;
  return `خطأ من Odoo (${status})${body?.message ? `: ${body.message}` : ""}`;
}

/** استدعاء JSON/2 عام — method مثل search_read / search_count */
export async function odooCall<T = any>(
  model: string, method: string, payload: Record<string, any> = {},
): Promise<OdooResult<T>> {
  const cfg = await getOdooConfig();
  if (!cfg.url || !cfg.key)
    return { ok: false, error: "missing_config", humanError: "إعدادات Odoo غير مكتملة — يحتاج الرابط والمفتاح" };
  try {
    const res = await fetch(`${cfg.url}/json/2/${model}/${method}`, {
      method: "POST",
      headers: { Authorization: `bearer ${cfg.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(ODOO_TIMEOUT_MS),
    });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
    if (!res.ok) {
      return { ok: false, status: res.status, error: typeof body === "object" ? body?.message || body?.name : String(body), humanError: humanizeError(res.status, body) };
    }
    return { ok: true, status: res.status, data: body as T };
  } catch (e: any) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    return { ok: false, error: e?.message, humanError: timeout ? "انتهت مهلة الاتصال بـOdoo (15 ثانية)" : `تعذر الوصول إلى Odoo: ${e?.message}` };
  }
}

/** بحث قراءة: search_read على أي نموذج */
export async function odooSearchRead(
  model: string, opts: { domain?: any[]; fields?: string[]; limit?: number; order?: string; offset?: number } = {},
): Promise<OdooResult<any[]>> {
  return odooCall<any[]>(model, "search_read", {
    domain: opts.domain ?? [],
    fields: opts.fields ?? ["name"],
    limit: Math.min(Math.max(opts.limit ?? 20, 1), 100),
    ...(opts.order ? { order: opts.order } : {}),
    ...(opts.offset ? { offset: opts.offset } : {}),
  });
}

export async function odooSearchCount(model: string, domain: any[] = []): Promise<OdooResult<number>> {
  return odooCall<number>(model, "search_count", { domain });
}

/* ==== الكتابة: إنشاء وتعديل — نماذج وحقول محدودة بقوائم أمان ==== */

/** النماذج المسموح الكتابة عليها — جهات الاتصال فقط حاليًا */
export const ODOO_WRITE_MODELS = ["res.partner"] as const;

/** الحقول المسموح إنشاؤها/تعديلها على res.partner — بدون mobile (أُزيل في Odoo 20: الجوال في phone) وبدون حقول محاسبية */
export const PARTNER_WRITABLE_FIELDS = [
  "name", "email", "phone", "street", "city", "zip", "website", "function", "comment",
] as const;

/** تنظيف القيم: يرفض الحقول غير المسموحة والقيم الفارغة — يعيد القيم الآمنة وقائمة المرفوض */
export function sanitizeOdooValues(
  model: string, values: Record<string, any>,
): { values: Record<string, any>; rejected: string[] } {
  if (!ODOO_WRITE_MODELS.includes(model as (typeof ODOO_WRITE_MODELS)[number]))
    return { values: {}, rejected: [] };
  const safe: Record<string, any> = {};
  const rejected: string[] = [];
  for (const [k, v] of Object.entries(values || {})) {
    if (!PARTNER_WRITABLE_FIELDS.includes(k as (typeof PARTNER_WRITABLE_FIELDS)[number])) {
      if (k !== "name") rejected.push(k);
      continue;
    }
    const s = typeof v === "string" ? v.trim().slice(0, 200) : v;
    if (s === "" || s === null || s === undefined || s === false) continue;
    if (k === "email" && typeof s === "string" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) { rejected.push(k); continue; }
    safe[k] = s;
  }
  return { values: safe, rejected };
}

/** إنشاء سجل أو أكثر — vals_list بنمط Odoo 20 (تم التحقق: يعيد قائمة الأرقام التسلسلية) */
export async function odooCreate(
  model: string, valsList: Record<string, any>[],
): Promise<OdooResult<number[]>> {
  return odooCall<number[]>(model, "create", { vals_list: valsList });
}

/** تعديل سجلات بأرقامها — write(ids, vals) (تم التحقق: يعيد true) */
export async function odooWrite(
  model: string, ids: number[], vals: Record<string, any>,
): Promise<OdooResult<boolean>> {
  return odooCall<boolean>(model, "write", { ids, vals });
}

/** البحث عن جهة اتصال بالاسم/الإيميل/الهاتف مع دمج النتائج — للأوامر التحريرية */
export async function odooFindContacts(
  search: string, opts: { fields?: string[]; limit?: number } = {},
): Promise<OdooResult<any[]>> {
  const fields = opts.fields ?? ["name", "email", "phone", "city"];
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
  const s = search.trim();
  if (!s) return { ok: true, data: [] };
  const results = await Promise.all([
    odooSearchRead("res.partner", { domain: [["name", "ilike", s]], fields, limit }),
    odooSearchRead("res.partner", { domain: [["email", "ilike", s]], fields, limit }),
    odooSearchRead("res.partner", { domain: [["phone", "ilike", s]], fields, limit }),
  ]);
  const firstErr = results.find((r) => !r.ok);
  if (firstErr) return { ok: false, error: firstErr.error, humanError: firstErr.humanError, status: firstErr.status };
  const seen = new Set<number>();
  const merged: any[] = [];
  for (const r of results) for (const row of r.data || []) {
    if (!seen.has(row.id)) { seen.add(row.id); merged.push(row); }
  }
  return { ok: true, data: merged.slice(0, limit) };
}

/** النماذج التي نجرب وجودها — تُعرض في الحالة والأقسام المتاحة */
export const ODOO_PROBE_MODELS = [
  "res.partner", "res.users", "res.company",          // جهات الاتصال — متاحة دائمًا
  "product.template", "sale.order", "account.move",   // مبيعات/محاسبة
  "crm.lead", "project.task", "helpdesk.ticket",      // CRM/مشاريع/دعم
] as const;

export interface OdooStatus {
  configured: boolean; source: string; url: string;
  connected: boolean; humanError?: string;
  companyName?: string; companyCount?: number;
  contactCount?: number; userCount?: number;
  availableModels: string[]; unavailableModels: string[];
}

/** فحص الاتصال الكامل — يُستخدم في /api/odoo/status وأمر المساعد odoo_status */
export async function odooTestConnection(): Promise<OdooStatus> {
  const cfg = await getOdooConfig();
  const base: OdooStatus = {
    configured: Boolean(cfg.url && cfg.key), source: cfg.source, url: cfg.url || "",
    connected: false, availableModels: [], unavailableModels: [],
  };
  if (!base.configured) return { ...base, humanError: "إعدادات Odoo غير مكتملة — يحتاج الرابط والمفتاح" };

  const companies = await odooSearchRead("res.company", { fields: ["name"], limit: 5 });
  if (!companies.ok) return { ...base, humanError: companies.humanError };

  base.connected = true;
  base.companyCount = Array.isArray(companies.data) ? companies.data.length : 0;
  base.companyName = companies.data?.[0]?.name || undefined;

  const [contacts, users] = await Promise.all([
    odooSearchCount("res.partner"),
    odooSearchCount("res.users"),
  ]);
  base.contactCount = contacts.ok ? contacts.data : undefined;
  base.userCount = users.ok ? users.data : undefined;

  // استكشاف الأقسام المثبتة (404 = التطبيق غير مثبت)
  const probes = await Promise.all(
    ODOO_PROBE_MODELS.map(async (m) => {
      const r = await odooSearchRead(m, { fields: ["id"], limit: 1 });
      return [m, r.ok] as const;
    }),
  );
  for (const [m, ok] of probes) (ok ? base.availableModels : base.unavailableModels).push(m);
  return base;
}
