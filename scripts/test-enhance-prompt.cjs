#!/usr/bin/env node
/**
 * اختبار E2E لنقطة /api/prompt/enhance — زر «تحسين الطلب»
 * يتحقق من:
 *  1) target=image: برومبت عربي → برومبت إنجليزي محسّن يحفظ الفكرة الأساسية
 *  2) حفظ الحديث المقتبس حرفيًا بلهجته (القاعدة الصارمة)
 *  3) target=chat: تحسين الصياغة بالعربية (يبقى بالعربية)
 *  4) حماية الإدخال: برومبت فارغ → 400
 *  5) target=edit: يحفظ شرط عدم تغيير الشخصيات/الملامح
 */
const BASE = process.env.BASE_URL || "http://127.0.0.1:3000";

async function post(body) {
  const r = await fetch(`${BASE}/api/prompt/enhance`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => null) };
}

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
}

(async () => {
  console.log("=== اختبار /api/prompt/enhance ===\n");

  // 1) فارغ → 400
  {
    const { status } = await post({ prompt: "", target: "image" });
    check("برومبت فارغ يرفض 400", status === 400);
  }

  // 2) توليد صورة: فكرة عربية + حديث مقتبس
  {
    console.log("\n[توليد صورة]");
    const { status, data } = await post({
      prompt: 'اجعلني أصافح الرئيس فلان على شاطئ البحر وقت الغروب وأقول "مساء الخير يا رئيسنا"',
      target: "image",
    });
    const t = data?.enhanced || "";
    check("HTTP 200", status === 200);
    check("ناتج غير فارغ", t.length > 30, `len=${t.length}`);
    check("القصة الأساسية محفوظة (شاطئ+غروب+مصافحة)", /handshake|shaking hands|shake/i.test(t) && /beach/i.test(t) && /sunset|golden/i.test(t), t.slice(0, 160));
    check("الحديث المقتبس حرفيًا", t.includes("مساء الخير يا رئيسنا"));
    check("بدون أسوار markdown", !/```/.test(t));
    console.log(`  → provider=${data?.provider}/${data?.model} fallback=${data?.fallback}\n  → ${t.slice(0, 220)}…`);
  }

  // 3) تعديل صورة (حفظ الملامح)
  {
    console.log("\n[تعديل صورة]");
    const { status, data } = await post({
      prompt: "بدل جاكيتي إلى بدلة زرقاء رسمية",
      target: "edit",
    });
    const t = data?.enhanced || "";
    check("HTTP 200", status === 200);
    check("الفكرة محفوظة (بدلة زرقاء)", /navy blue|blue suit/i.test(t));
    check("شرط الحفاظ على البقية/الملامح", /identical|preserv|unchanged|stay/i.test(t));
    console.log(`  → ${t.slice(0, 180)}…`);
  }

  // 4) دردشة: تبقى عربية
  {
    console.log("\n[دردشة]");
    const { status, data } = await post({
      prompt: "ابي اعرف كيف ازيل خلفية صورة بسرعه",
      target: "chat",
    });
    const t = data?.enhanced || "";
    check("HTTP 200", status === 200);
    check("يبقى بالعربية", /[\u0600-\u06FF]/.test(t));
    check("المعنى محفوظ (إزالة خلفية)", /خلفية/.test(t));
    console.log(`  → ${t.slice(0, 160)}`);
  }

  console.log(`\n=== النتيجة: ${pass} نجح / ${fail} فشل ===`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("فشل الاختبار:", e); process.exit(1); });
