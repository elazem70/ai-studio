#!/usr/bin/env node
/**
 * test-odoo-integration.cjs — اختبار E2E لتكامل Odoo بعد النشر.
 * 1) ينشئ جلسة اختبار مؤقتة للمالك في قاعدة البيانات (وتحذف في النهاية)
 * 2) GET /api/odoo/status → اتصال + أقسام متاحة
 * 3) POST /api/odoo/query (res.partner) → بيانات حقيقية
 * 4) POST /api/admin/command "عملاء أودو" → المساعد يعرض جهات الاتصال
 * 5) بحث بالاسم "mohamed" عبر المساعد
 * الخروج: 0 = كل الاختبارات نجحت
 */
const http = require("http");
const { execSync } = require("child_process");
const crypto = require("crypto");

const BASE = "http://127.0.0.1:3000";
let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log(`  ✓ ${name}${extra ? " — " + extra : ""}`); }
  else { FAIL++; console.log(`  ✗ ${name}${extra ? " — " + extra : ""}`); }
}

function req(method, path, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(BASE + path, {
      method,
      headers: {
        ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let buf = "";
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        let json = null; try { json = JSON.parse(buf); } catch {}
        resolve({ status: res.statusCode, json, text: buf.slice(0, 400) });
      });
    });
    r.on("error", reject);
    r.setTimeout(30000, () => r.destroy(new Error("timeout")));
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  // ---- جلسة اختبار مؤقتة للمالك ----
  const owner = execSync(`python3 -c "
import sqlite3
c = sqlite3.connect('db/custom.db')
row = c.execute('SELECT id FROM \\\"User\\\" WHERE isOwner=1 LIMIT 1').fetchone()
print(row[0] if row else '')
"`).toString().trim();
  if (!owner) { console.log("✗ لا يوجد مستخدم مالك في القاعدة"); process.exit(1); }
  const TOKEN = crypto.randomBytes(24).toString("hex");
  execSync(`python3 -c "
import sqlite3
c = sqlite3.connect('db/custom.db')
c.execute('INSERT INTO Setting (key, value, updatedAt) VALUES (?, ?, CURRENT_TIMESTAMP)', ('session:${TOKEN}', '${owner}'))
c.commit()
"`);
  console.log(`مowner id=${owner} — جلسة اختبار جاهزة`);

  try {
    // ---- 1) الحالة ----
    console.log("\n[1] GET /api/odoo/status");
    const st = await req("GET", "/api/odoo/status", null, TOKEN);
    ok("HTTP 200", st.status === 200, `got ${st.status}`);
    const status = st.json?.status;
    ok("configured", status?.configured === true);
    ok("connected", status?.connected === true, status?.humanError || "");
    ok("الرابط صحيح", status?.url === "https://ai-studio-pro.odoo.com", status?.url);
    ok("الشركة", status?.companyName === "AI Studio pro", status?.companyName);
    ok("عدد جهات الاتصال", typeof status?.contactCount === "number", String(status?.contactCount));
    ok("res.partner متاح", (status?.availableModels || []).includes("res.partner"));

    // ---- 2) استعلام مباشر ----
    console.log("\n[2] POST /api/odoo/query (res.partner)");
    const q = await req("POST", "/api/odoo/query", { model: "res.partner", fields: ["name", "email"], limit: 5, order: "id asc" }, TOKEN);
    ok("HTTP 200", q.status === 200, `got ${q.status}`);
    ok("بيانات حقيقية", Array.isArray(q.json?.data) && q.json.data.length > 0, `${q.json?.data?.length || 0} صف`);
    ok("أول جهة", q.json?.data?.[0]?.name === "AI Studio pro", JSON.stringify(q.json?.data?.[0]));

    // نموذج غير مثبت → رسالة عربية مفهومة
    const bad = await req("POST", "/api/odoo/query", { model: "sale.order" }, TOKEN);
    ok("نموذج غير مثبت → 502 + رسالة عربية", bad.status === 502 && /غير موجود/.test(bad.json?.humanError || ""), bad.json?.humanError || "");

    // نموذج خبيث → 400
    const evil = await req("POST", "/api/odoo/query", { model: "res.partner; DROP" }, TOKEN);
    ok("رفض نموذج غير صالح", evil.status === 400);

    // ---- 3) المساعد: عملاء أودو ----
    console.log("\n[3] POST /api/admin/command — 'عملاء أودو'");
    const c1 = await req("POST", "/api/admin/command", { command: "عملاء أودو" }, TOKEN);
    ok("HTTP 200", c1.status === 200, `got ${c1.status}`);
    ok("الأمر odoo_contacts", c1.json?.parsed?.action === "odoo_contacts", c1.json?.parsed?.action);
    ok("الرد يحوي جهات حقيقية", /AI Studio pro|mohamed/.test(c1.json?.reply || ""), (c1.json?.reply || "").split("\n")[0]);

    // ---- 4) المساعد: حالة أودو ----
    console.log("\n[4] POST /api/admin/command — 'حالة اتصال أودو'");
    const c2 = await req("POST", "/api/admin/command", { command: "حالة اتصال أودو" }, TOKEN);
    ok("الأمر odoo_status", c2.json?.parsed?.action === "odoo_status", c2.json?.parsed?.action);
    ok("الرد يؤكد الاتصال", /متصل/.test(c2.json?.reply || ""), (c2.json?.reply || "").split("\n")[0]);

    // ---- 5) المساعد: بحث بالاسم ----
    console.log("\n[5] POST /api/admin/command — 'ابحث في أودو عن mohamed'");
    const c3 = await req("POST", "/api/admin/command", { command: "ابحث في أودو عن mohamed" }, TOKEN);
    ok("الأمر odoo_contacts مع بحث", c3.json?.parsed?.action === "odoo_contacts" && !!c3.json?.parsed?.params?.search,
      `${c3.json?.parsed?.action} search=${JSON.stringify(c3.json?.parsed?.params?.search)}`);
    ok("النتيجة تحوي mohamed", /mohamed/.test(c3.json?.reply || ""), (c3.json?.reply || "").split("\n").slice(0, 2).join(" | "));

    // ---- 6) بدون توكن → 401 ----
    const noauth = await req("GET", "/api/odoo/status", null, null);
    ok("حماية 401 بدون توكن", noauth.status === 401);
  } finally {
    execSync(`python3 -c "
import sqlite3
c = sqlite3.connect('db/custom.db')
c.execute('DELETE FROM Setting WHERE key=?', ('session:${TOKEN}',))
c.commit()
"`);
    console.log("\n(حذفت جلسة الاختبار المؤقتة)");
  }

  console.log(`\nالنتيجة: ${PASS} نجح / ${FAIL} فشل`);
  process.exit(FAIL ? 1 : 0);
})().catch((e) => { console.error("خطأ عام:", e.message); process.exit(1); });
