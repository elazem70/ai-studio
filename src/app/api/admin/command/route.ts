import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionToken, hashPassword } from "@/lib/auth";
import { callLLM, type LLMMessage } from "@/lib/ai/free-llm";
import {
  odooTestConnection, odooSearchRead, odooCreate, odooWrite, odooFindContacts,
  sanitizeOdooValues, ODOO_PROBE_MODELS, PARTNER_WRITABLE_FIELDS,
} from "@/lib/odoo";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const token = getSessionToken(req);
    if (!token) return NextResponse.json({ error: "غير مسجل" }, { status: 401 });
    const session = await db.setting.findUnique({ where: { key: `session:${token}` } });
    if (!session) return NextResponse.json({ error: "جلسة منتهية" }, { status: 401 });
    const admin = await db.user.findUnique({ where: { id: session.value } });
    if (!admin || (admin.role !== "admin" && admin.role !== "assistant" && !admin.isOwner))
      return NextResponse.json({ error: "صلاحيات غير كافية" }, { status: 403 });
    const commands = await db.adminCommandLog.findMany({
      orderBy: { createdAt: "desc" }, take: 20,
      select: { id: true, rawCommand: true, action: true, result: true, success: true, createdAt: true },
    });
    return NextResponse.json({ commands });
  } catch (e: any) { return NextResponse.json({ error: e?.message }, { status: 500 }); }
}

interface ParsedCommand { action: string; params: Record<string, any>; confidence: number; }

async function parseCommandWithLLM(rawCommand: string): Promise<ParsedCommand> {
  const systemPrompt = `أنت محلل أوامر إدارية لمشروع "AI Clothing Studio". تحويل أوامر المدير الطبيعية إلى JSON.

الأوامر: send_message, suspend_user, activate_user, delete_user, create_assistant, suspend_assistant, activate_assistant, delete_assistant, restart_service, backup_now, generate_report, list_users, list_assistants, system_status, clear_logs, extend_subscription, odoo_status, odoo_contacts, odoo_query, odoo_add_contact, odoo_edit_contact.

أوامر أودو الكتابية تُستخدم فقط عند طلب صريح بالإنشاء أو التعديل (إضافة/سجل/أنشئ/عدّل/حدّث/احفظ).

أمثلة:
- "اعرض قائمة المستخدمين" → {"action":"list_users","params":{},"confidence":0.95}
- "أنشئ نسخة احتياطية" → {"action":"backup_now","params":{"location":"all"},"confidence":0.95}
- "حالة النظام" → {"action":"system_status","params":{},"confidence":0.95}
- "اعرض قائمة المساعدين" → {"action":"list_assistants","params":{},"confidence":0.95}
- "أنشئ تقرير يومي" → {"action":"generate_report","params":{"type":"daily"},"confidence":0.95}
- "حالة اتصال أودو" أو "هل أودو متصل" → {"action":"odoo_status","params":{},"confidence":0.95}
- "عملاء أودو" أو "جهات الاتصال في أودو" → {"action":"odoo_contacts","params":{"limit":20},"confidence":0.95}
- "ابحث في أودو عن محمد" → {"action":"odoo_contacts","params":{"search":"محمد","limit":20},"confidence":0.9}
- "كم عدد المستخدمين في أودو" → {"action":"odoo_contacts","params":{},"confidence":0.85}
- "أضف عميل في أودو اسمه أحمد إيميله ahmed@mail.com هاتفه 0501234567" → {"action":"odoo_add_contact","params":{"name":"أحمد","email":"ahmed@mail.com","phone":"0501234567"},"confidence":0.95}
- "أنشئ جهة اتصال في أودو اسمها شركة النور مدينة الرياض" → {"action":"odoo_add_contact","params":{"name":"شركة النور","city":"الرياض"},"confidence":0.95}
- "عدّل رقم عميل اسمه محمد في أودو إلى 0512345678" → {"action":"odoo_edit_contact","params":{"search":"محمد","phone":"0512345678"},"confidence":0.9}
- "حدّث إيميل العميل elazem@yahoo.com إلى new@mail.com في أودو" → {"action":"odoo_edit_contact","params":{"search":"elazem@yahoo.com","email":"new@mail.com"},"confidence":0.9}

قواعد أودو الكتابية:
- odoo_add_contact: params فيه name إلزامي، واختياريًا email/phone/city/street/website/function (لا يوجد حقل mobile — الجوال يُكتب في phone).
- odoo_edit_contact: params فيه search (اسم أو إيميل أو هاتف العميل المراد تعديله) وحقول التعديل المطلوبة (email/phone/city/street...). لتغيير الاسم نفسه استخدم rename وليس name.
- إن طلب المدير حذف عميل من أودو: الحذف غير متاح عمدًا — أرجع {"action":"odoo_delete_denied","params":{},"confidence":0.95}

الإخراج: JSON صالح فقط بدون markdown fences.`;
  try {
    const messages: LLMMessage[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: `الأمر: "${rawCommand}"` },
    ];
    const response = await callLLM(messages, { preferProvider: "groq" });
    const raw = response.text || "";
    const clean = raw.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
    const parsed = JSON.parse(clean);
    return { action: parsed.action, params: parsed.params || {}, confidence: parsed.confidence ?? 0.5 };
  } catch {
    const cmd = rawCommand.toLowerCase();
    if (cmd.includes("نسخة") || cmd.includes("backup") || cmd.includes("احتياطية")) return { action: "backup_now", params: { location: "all" }, confidence: 0.6 };
    if (cmd.includes("تقرير") || cmd.includes("report")) return { action: "generate_report", params: { type: "manual" }, confidence: 0.6 };
    if (cmd.includes("تبديل الوجه") || cmd.includes("face-swap")) return { action: "restart_service", params: { service: "face-swap" }, confidence: 0.6 };
    if (cmd.includes("مستخدمين") || cmd.includes("users")) return { action: "list_users", params: {}, confidence: 0.6 };
    if (cmd.includes("مساعدين") || cmd.includes("assistants")) return { action: "list_assistants", params: {}, confidence: 0.6 };
    if (cmd.includes("حالة") || cmd.includes("status")) return { action: "system_status", params: {}, confidence: 0.6 };
    if (cmd.includes("أودو") || cmd.includes("odoo")) {
      if ((cmd.includes("أضف") || cmd.includes("اضف") || cmd.includes("أنشئ") || cmd.includes("انشئ") || cmd.includes("سجل")) &&
          (cmd.includes("عميل") || cmd.includes("جهة") || cmd.includes("contact")))
        return { action: "odoo_add_contact", params: {}, confidence: 0.6 };
      if (cmd.includes("عدّل") || cmd.includes("عدل") || cmd.includes("حدّث") || cmd.includes("حدث") || cmd.includes("غيّر") || cmd.includes("غير"))
        return { action: "odoo_edit_contact", params: {}, confidence: 0.6 };
      if (cmd.includes("عميل") || cmd.includes("عملاء") || cmd.includes("جهات") || cmd.includes("contacts"))
        return { action: "odoo_contacts", params: {}, confidence: 0.6 };
      return { action: "odoo_status", params: {}, confidence: 0.6 };
    }
    return { action: "unknown", params: {}, confidence: 0 };
  }
}

async function executeAction(parsed: ParsedCommand, adminId: string): Promise<{ success: boolean; message: string; reply: string }> {
  const { action, params } = parsed;
  try {
    switch (action) {
      case "list_users": {
        const users = await db.user.findMany({
          select: { id: true, name: true, email: true, phone: true, role: true, isOwner: true, isSuspended: true, createdAt: true },
          orderBy: { createdAt: "desc" }, take: 20,
        });
        const lines = users.map(u => `• ${u.name || "بدون اسم"} — ${u.email || u.phone || "?"} (${u.role}${u.isOwner ? " ★" : ""}${u.isSuspended ? " موقوف" : ""})`).join("\n");
        return { success: true, message: `عرض ${users.length} مستخدم`, reply: `📋 قائمة المستخدمين (${users.length}):\n\n${lines}` };
      }
      case "list_assistants": {
        const asst = await db.assistant.findMany({
          include: { user: { select: { id: true, name: true, email: true, phone: true, role: true, isOwner: true, isSuspended: true, createdAt: true } } },
          orderBy: { createdAt: "desc" }, take: 20,
        });
        const lines = asst.map(a => `• ${a.name} — ${a.user.email || a.user.phone || "?"} (${a.status})`).join("\n");
        return { success: true, message: `عرض ${asst.length} مساعد`, reply: `👥 قائمة المساعدين (${asst.length}):\n\n${lines || "لا يوجد"}` };
      }
      case "system_status": {
        const users = await db.user.count();
        const assistants = await db.assistant.count();
        const subs = await db.subscription.count({ where: { status: "active" } });
        return { success: true, message: "جمعت الإحصائيات", reply: `📊 حالة النظام:\n• المستخدمين: ${users}\n• المساعدين: ${assistants}\n• اشتراكات نشطة: ${subs}\n• وقت التشغيل: ${Math.floor(process.uptime() / 60)} دقيقة` };
      }
      case "backup_now": {
        const base = `http://localhost:${process.env.PORT || 3000}`;
        const r = await fetch(`${base}/api/system/full-backup`, { method: "POST" });
        const d = await r.json();
        if (d.ok) return { success: true, message: `تم إنشاء نسخة في ${d.savedCount} مواقع`, reply: `💾 ✅ تم إنشاء نسخة احتياطية بنجاح في ${d.savedCount} مواقع` };
        return { success: false, message: "فشل النسخ", reply: "❌ فشل إنشاء النسخة الاحتياطية" };
      }
      case "generate_report": {
        const base = `http://localhost:${process.env.PORT || 3000}`;
        const r = await fetch(`${base}/api/agents/report`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: params.type || "manual" }) });
        const d = await r.json();
        if (d.ok) return { success: true, message: "تم إنشاء التقرير", reply: `📊 ✅ تم إنشاء التقرير: ${d.report.title}\n\n${d.report.summary}` };
        return { success: false, message: "فشل إنشاء التقرير", reply: "❌ فشل إنشاء التقرير" };
      }
      case "create_assistant": {
        if (!params.name || !params.password) return { success: false, message: "اسم وكلمة مرور مطلوبان", reply: "❌ اسم وكلمة مرور المساعد مطلوبان" };
        const user = await db.user.create({ data: { name: params.name, email: params.email || null, phone: params.phone || null, passwordHash: hashPassword(params.password), role: "assistant", isVerified: true } });
        await db.assistant.create({ data: { userId: user.id, managedBy: adminId, name: params.name, status: "active" } });
        return { success: true, message: `تم إنشاء المساعد ${params.name}`, reply: `✅ تم إنشاء المساعد "${params.name}" بنجاح` };
      }
      case "send_message": {
        const msgKey = `notify:${params.target || "user"}:${params.targetId || "all"}:${Date.now()}`;
        await db.setting.create({ data: { key: msgKey, value: params.message || "" } });
        return { success: true, message: "تم تسجيل الرسالة", reply: `📨 ✅ تم تسجيل الرسالة للإرسال` };
      }
      case "clear_logs": {
        const days = params.olderThanDays || 30;
        const result = await db.logEntry.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - days * 86400000) } } });
        return { success: true, message: `تم حذف ${result.count} سجل`, reply: `🗑️ ✅ تم حذف ${result.count} سجل أقدم من ${days} يوم` };
      }
      case "suspend_user": {
        if (!params.userId) return { success: false, message: "userId مطلوب", reply: "❌ معرّف المستخدم مطلوب" };
        await db.user.update({ where: { id: params.userId }, data: { isSuspended: true } });
        return { success: true, message: "تم الإيقاف", reply: `🚫 تم إيقاف المستخدم` };
      }
      case "activate_user": {
        if (!params.userId) return { success: false, message: "userId مطلوب", reply: "❌ معرّف المستخدم مطلوب" };
        await db.user.update({ where: { id: params.userId }, data: { isSuspended: false } });
        return { success: true, message: "تم التفعيل", reply: `✅ تم تفعيل المستخدم` };
      }
      case "odoo_status": {
        const st = await odooTestConnection();
        if (!st.configured) return { success: false, message: "إعدادات ناقصة", reply: "🔌 إعدادات Odoo غير مكتملة — يحتاج الرابط والمفتاح" };
        if (!st.connected) return { success: false, message: st.humanError || "فشل الاتصال", reply: `🔌 ❌ فشل الاتصال بـOdoo (${st.url})\n${st.humanError || ""}` };
        const avail = st.availableModels.filter(m => m !== "res.partner" && m !== "res.users" && m !== "res.company");
        return { success: true, message: "Odoo متصل", reply:
          `🔌 ✅ Odoo متصل (${st.url})\n• الشركة: ${st.companyName || "؟"}\n• جهات الاتصال: ${st.contactCount ?? "؟"}\n• المستخدمين: ${st.userCount ?? "؟"}\n• الأقسام المثبتة إضافيًا: ${avail.length ? avail.join(", ") : "لا يوجد (جهات الاتصال فقط)"}\n\nجرّب: "عملاء أودو" لعرض جهات الاتصال` };
      }
      case "odoo_contacts": {
        const limit = Math.min(Number(params.limit) || 20, 100);
        // بحث بالاسم/الإيميل/الهاتف إن طلب المدير اسمًا.
        // ملاحظة: واجهة JSON/2 ترفض OR المتداخل — لذا 3 استعلامات متوازية ودمج بالـid.
        const search = typeof params.search === "string" ? params.search.trim() : "";
        const fields = ["name", "email", "phone", "create_date"];
        let rows: any[] = [];
        if (search) {
          const [byName, byEmail, byPhone] = await Promise.all([
            odooSearchRead("res.partner", { domain: [["name", "ilike", search]], fields, limit }),
            odooSearchRead("res.partner", { domain: [["email", "ilike", search]], fields, limit }),
            odooSearchRead("res.partner", { domain: [["phone", "ilike", search]], fields, limit }),
          ]);
          const firstErr = [byName, byEmail, byPhone].find(r => !r.ok);
          if (firstErr && !byName.ok && !byEmail.ok && !byPhone.ok)
            return { success: false, message: firstErr.humanError || "فشل الاستعلام", reply: `🔌 ❌ ${firstErr.humanError || "فشل الاستعلام من Odoo"}` };
          const seen = new Set<number>();
          for (const r of [byName, byEmail, byPhone]) for (const p of (r.ok ? r.data || [] : [])) {
            if (!seen.has(p.id)) { seen.add(p.id); rows.push(p); }
          }
          rows = rows.slice(0, limit);
        } else {
          const r = await odooSearchRead("res.partner", { fields, limit, order: "id desc" });
          if (!r.ok) return { success: false, message: r.humanError || "فشل الاستعلام", reply: `🔌 ❌ ${r.humanError || "فشل الاستعلام من Odoo"}` };
          rows = r.data || [];
        }
        if (!rows.length) return { success: true, message: "لا نتائج", reply: search ? `📂 لا توجد جهة اتصال مطابقة لـ"${search}" في Odoo` : "📂 لا توجد جهات اتصال في Odoo بعد" };
        const lines = rows.map((p: any) => `• ${p.name || "بدون اسم"}${p.email ? ` — ${p.email}` : ""}${p.phone ? ` — ${p.phone}` : ""}`).join("\n");
        return { success: true, message: `عرض ${rows.length} جهة اتصال من Odoo`, reply: `📂 جهات الاتصال في Odoo (${rows.length}):\n\n${lines}` };
      }
      case "odoo_query": {
        const model = String(params.model || "res.partner");
        if (!/^[a-z][a-z0-9_.]{1,80}$/.test(model)) return { success: false, message: "نموذج غير صالح", reply: "❌ اسم النموذج غير صالح — مثل res.partner" };
        const r = await odooSearchRead(model, { fields: Array.isArray(params.fields) ? params.fields : ["name"], limit: Math.min(Number(params.limit) || 10, 100), domain: Array.isArray(params.domain) ? params.domain : [] });
        if (!r.ok) return { success: false, message: r.humanError || "فشل الاستعلام", reply: `🔌 ❌ ${r.humanError || "فشل الاستعلام من Odoo"}\nالأقسام المتاحة عادة: ${ODOO_PROBE_MODELS.join(", ")}` };
        const rows = r.data || [];
        const lines = rows.map((row: any, i: number) => `• #${row.id ?? i + 1} ${Object.entries(row).filter(([k]) => k !== "id").slice(0, 5).map(([k, v]) => `${k}: ${Array.isArray(v) ? v[1] ?? v[0] ?? "" : v ?? ""}`).join(" | ")}`).join("\n");
        return { success: true, message: `استعلام ${model} من Odoo`, reply: `📂 ${model} (${rows.length} سجل):\n\n${lines || "لا نتائج"}` };
      }
      case "odoo_delete_denied":
        return { success: false, message: "حذف غير متاح", reply: "🔌 🔒 الحذف من Odoo غير متاح من البرنامج عمدًا (أمان لبياناتك). يمكنك الحذف من واجهة Odoo مباشرة، أو اطلب مني تعديل البيانات بدلًا من حذفها." };
      case "odoo_add_contact": {
        const name = String(params.name || "").trim();
        if (!name)
          return { success: false, message: "الاسم مطلوب", reply: "🔌 ✏️ أعطني اسم العميل — مثل: أضف عميل في أودو اسمه أحمد إيميله ahmed@mail.com هاتفه 0501234567" };
        const wanted: Record<string, any> = { name };
        for (const f of PARTNER_WRITABLE_FIELDS) {
          if (f === "name") continue;
          const v = params[f];
          if (typeof v === "string" && v.trim()) wanted[f] = v.trim();
        }
        const { values: safe, rejected } = sanitizeOdooValues("res.partner", wanted);
        if (!safe.name || Object.keys(safe).length < 1)
          return { success: false, message: "لا بيانات صالحة", reply: "🔌 ❌ لا توجد بيانات صالحة للإنشاء" + (rejected.length ? ` (حولت رفض الحقول: ${rejected.join(", ")})` : "") };
        const r = await odooCreate("res.partner", [safe]);
        if (!r.ok) return { success: false, message: r.humanError || "فشل الإنشاء", reply: `🔌 ❌ ${r.humanError || "فشل إنشاء جهة الاتصال في Odoo"}` };
        const newId = Array.isArray(r.data) ? r.data[0] : r.data;
        const details = Object.entries(safe).filter(([k]) => k !== "name").map(([k, v]) => `${k}: ${v}`).join(" | ");
        return { success: true, message: `إنشاء جهة اتصال #${newId}`, reply: `🔌 ✅ تم إضافة العميل «${safe.name}» في Odoo (رقم #${newId})${details ? `\n• ${details}` : ""}${rejected.length ? `\n⚠️ حقول مرفوضة لعدم السماح بها أو صحتها: ${rejected.join(", ")}` : ""}` };
      }
      case "odoo_edit_contact": {
        const search = String(params.search || params.name || "").trim();
        if (!search)
          return { success: false, message: "كلمة البحث مطلوبة", reply: "🔌 ✏️ حدّد العميل المراد تعديله — مثل: عدّل رقم عميل اسمه محمد في أودو إلى 0512345678" };
        const fields = ["name", "email", "phone", "city", "street"];
        const found = await odooFindContacts(search, { fields, limit: 8 });
        if (!found.ok) return { success: false, message: found.humanError || "فشل البحث", reply: `🔌 ❌ ${found.humanError || "فشل البحث في Odoo"}` };
        const candidates = (found.data || []).filter((p: any) => p.id !== 1);
        if (!candidates.length)
          return { success: false, message: "لا نتائج", reply: `🔌 📂 لا توجد جهة اتصال مطابقة لـ"${search}" في Odoo` };
        if (candidates.length > 1) {
          const list = candidates.slice(0, 6).map((p: any) => `• #${p.id} ${p.name || "بدون اسم"}${p.email ? ` — ${p.email}` : ""}`).join("\n");
          return { success: false, message: "نتائج متعددة", reply: `🔌 ⚠️ توجد ${candidates.length} جهات مطابقة لـ"${search}" — حدّد الاسم أو الإيميل بالضبط:\n${list}` };
        }
        const target = candidates[0];
        const edits: Record<string, any> = {};
        for (const f of PARTNER_WRITABLE_FIELDS) {
          if (f === "name" && (params.rename === undefined || String(params.rename).trim() === "")) continue;
          const v = params[f];
          if (typeof v === "string" && v.trim()) edits[f] = v.trim();
        }
        const { values: safe, rejected } = sanitizeOdooValues("res.partner", edits);
        if (!Object.keys(safe).length)
          return { success: false, message: "لا تعديلات", reply: `🔌 ✏️ لم أحدد ما سيُعدل — الحقول المسموحة: ${PARTNER_WRITABLE_FIELDS.join(", ")}\nالهدف: #${target.id} ${target.name}` };
        const wr = await odooWrite("res.partner", [target.id], safe);
        if (!wr.ok) return { success: false, message: wr.humanError || "فشل التعديل", reply: `🔌 ❌ ${wr.humanError || "فشل تعديل جهة الاتصال في Odoo"}` };
        const changes = Object.entries(safe).map(([k, v]) => `${k} → ${v}`).join(" | ");
        return { success: true, message: `تعديل جهة اتصال #${target.id}`, reply: `🔌 ✅ تم تحديث «${target.name}» (#${target.id}) في Odoo:\n• ${changes}${rejected.length ? `\n⚠️ حقول مرفوضة: ${rejected.join(", ")}` : ""}` };
      }
      default: return { success: false, message: "أمر غير مفهوم", reply: `❌ لم أتمكن من فهم الأمر. جرّب: قائمة المستخدمين، نسخة احتياطية، حالة النظام، إنشاء تقرير...` };
    }
  } catch (e: any) { return { success: false, message: e?.message, reply: `❌ خطأ: ${e?.message || "غير معروف"}` }; }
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

    const { command } = (await req.json().catch(() => ({}))) as { command?: string };
    if (!command || !command.trim()) return NextResponse.json({ error: "الأمر مطلوب" }, { status: 400 });

    const parseResult = await parseCommandWithLLM(command.trim());
    if (!parseResult) return NextResponse.json({ error: "تعذر تحليل الأمر" }, { status: 500 });
    const execResult = await executeAction(parseResult, admin.id);

    const logEntry = await db.adminCommandLog.create({
      data: { adminId: admin.id, rawCommand: command, parsedJson: JSON.stringify(parseResult), action: parseResult.action || "unknown", result: execResult.message, success: execResult.success },
    });

    return NextResponse.json({ ok: execResult.success, parsed: parseResult, execution: execResult, logId: logEntry.id, reply: execResult.reply });
  } catch (e: any) { return NextResponse.json({ error: e?.message }, { status: 500 }); }
}
