/**
 * test-headwear-multi-e2e.cjs — اختبار E2E حقيقي لإصلاح «طلب نزع غطاء الرأس
 * لا يعمل في الصور متعددة الأشخاص والمراجع المتعددة» (بلاغ المالك 2026-11-15).
 *
 * السيناريو:
 *  1) توليد صور حقيقية: حجابية + سائحة شعر ظاهر + مرجع ثانٍ بلا غطاء
 *     (يتخطى التوليد إن وُجدت الملفات — توفير 429).
 *  2) تركيب مصدر متعدد الأشخاص (الحجابية يسارًا + السائحة يمينًا).
 *  3) اختبار أ (النافذة): ربطان (شخص 0→مرجع أ، شخص 1→مرجع ب) بلا قرار
 *     → يجب أن تعود needsConfirmation والسؤال يسمّي الشخص الحجابي.
 *  4) اختبار ب (المنفي السلبي): ربط الشخص السائح فقط (شخص 1) — الشخص
 *     الحجابي متفرج غير مربوط → يجب ألا تظهر النافذة أبدًا (هذا كان
 *     جوهر البلاغ: الفحص الكامل كان يُظهر النافذة خطأً أو يفشل).
 *  5) اختبار ج (التنفيذ): نفس ربطي اختبار أ مع keepHeadwear=false →
 *     مهمة فعلية → النتيجة النهائية: الحجابية بلا حجاب وشعرها ظاهر،
 *     والسائحة بقي شعرها الطبيعي.
 */
const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
const fs = require("fs");
const sharp = require("sharp");

const BASE = "http://localhost:3000";
const UP = "/home/z/my-project/data/uploads";

const log = (...a) => console.log(...a);
let failures = 0;
function check(name, ok, extra = "") {
  if (ok) log(`  ✅ ${name}`);
  else { failures++; log(`  ❌ ${name} ${extra}`); }
}

async function gen(zai, prompt, out) {
  const p = `${UP}/${out}`;
  // استعادة ذاتية من مرآة var/uploads — عمليات دورية تمسح data/uploads
  if ((!fs.existsSync(p) || fs.statSync(p).size < 20000) && fs.existsSync(`/home/z/my-project/var/uploads/${out}`)) {
    fs.copyFileSync(`/home/z/my-project/var/uploads/${out}`, p);
  }
  if (fs.existsSync(p) && fs.statSync(p).size > 20000) { log(`  ↩  ${out} موجود — تخطي التوليد`); return; }
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await zai.images.generations.create({ prompt, size: "768x1344" });
      const b64 = res?.data?.[0]?.base64;
      if (!b64) throw new Error("no image body");
      fs.writeFileSync(p, Buffer.from(b64, "base64"));
      log(`  🖼  ${out}`);
      return;
    } catch (e) {
      const retryAfter = /429|Too many/i.test(e.message);
      if (attempt === 6 || !retryAfter) throw e;
      log(`  ⏳ 429 على ${out} — انتظار 45ث (محاولة ${attempt}/6)`);
      await new Promise((r) => setTimeout(r, 45000));
    }
  }
}

const JOBID_FILE = "/home/z/my-project/data/e2e-last-jobid.txt";

async function post(body) {
  // إعادة محاولة عند «مشغول» أو انقطاع شبكة عابر — جلسة المالك أو خنق المزوّد
  for (let attempt = 1; attempt <= 15; attempt++) {
    let r, d;
    try {
      r = await fetch(`${BASE}/api/images/garment-swap`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      d = await r.json().catch(() => ({}));
    } catch (e) {
      log(`  ⏳ fetch failed (${String(e?.message ?? e).slice(0, 60)}) — انتظار 15ث (محاولة ${attempt}/15)`);
      await new Promise((res) => setTimeout(res, 15000));
      continue;
    }
    if (d?.jobId) fs.writeFileSync(JOBID_FILE, String(d.jobId)); // استئناف عند انقطاع المهلة
    if (d?.busyWith) {
      log(`  ⏳ الخادم مشغول بـ"${d.busyWith}" (${Math.round((d.elapsedMs ?? 0) / 1000)}s) — انتظار 45ث (محاولة ${attempt}/15)`);
      await new Promise((res) => setTimeout(res, 45000));
      continue;
    }
    return { status: r.status, d };
  }
  return { status: 429, d: { error: "busy after 15 retries" } };
}

async function waitJob(jobId, maxMs = 8 * 60 * 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 5000));
    const r = await fetch(`${BASE}/api/images/garment-swap?jobId=${jobId}`);
    const j = await r.json().catch(() => ({}));
    if (j?.status === "done") return j;
    if (j?.status === "error") throw new Error(`job failed: ${j.error} — ${j.message}`);
    process.stdout.write(`  … ${j?.stageLabelAr || j?.stage || ""} ${j?.percent ?? 0}%\r`);
  }
  throw new Error("job timeout");
}

/** فحص VLM للنتيجة النهائية: من بالحجاب ومن بلا غطاء. */
async function verifyResult(resultUrl) {
  const zai = await ZAI.create();
  const imgPath = resultUrl.startsWith("http") ? resultUrl : `${BASE}${resultUrl}`;
  const buf = Buffer.from(await (await fetch(imgPath)).arrayBuffer());
  const small = await sharp(buf).resize(896, 896, { fit: "inside" }).jpeg({ quality: 90 }).toBuffer();
  const res = await zai.chat.completions.createVision({
    messages: [{
      role: "user",
      content: [
        { type: "text", text:
          "This photo shows one or two women. Answer ONLY strict JSON: " +
          '{"leftWomanHeadwear": true|false, "leftWomanHairVisible": true|false, ' +
          '"rightWomanHeadwear": true|false, "twoWomen": true|false, "note": "<short>"} — ' +
          "leftWoman = person on the LEFT half, rightWoman = person on the RIGHT half. " +
          "Headwear means hijab/scarf/cap covering hair. HairVisible = natural hair clearly visible." },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${small.toString("base64")}` } },
      ],
    }],
    thinking: { type: "disabled" },
  });
  const text = res?.choices?.[0]?.message?.content?.trim() ?? "";
  const m = text.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : JSON.parse(text);
}

async function main() {
  fs.mkdirSync(UP, { recursive: true });
  const zai = await ZAI.create();

  // وضع الاستئناف: RESUME_JOB=<id> — استطلاع مهمة بدأت سابقًا والتحقق من نتيجتها فقط
  if (process.env.RESUME_JOB) {
    const job = await waitJob(process.env.RESUME_JOB, 12 * 60 * 1000);
    const url = job?.result?.url;
    check("نتيجة نهائية موجودة (استئناف)", !!url, JSON.stringify(job?.result || {}).slice(0, 200));
    log(`  النتيجة: ${url}`);
    log("5) التحقق البصري من النتيجة (VLM):");
    const v = await verifyResult(url);
    log(`  ${JSON.stringify(v)}`);
    check("المرأة اليسرى (الحجابية) بلا حجاب الآن", v.leftWomanHeadwear === false, `leftWomanHeadwear=${v.leftWomanHeadwear}`);
    check("شعر اليسرى ظاهر", v.leftWomanHairVisible === true, `leftWomanHairVisible=${v.leftWomanHairVisible}`);
    check("اليمنى بلا غطاء رأس (بقيت سائحة الشعر)", v.rightWomanHeadwear === false, `rightWomanHeadwear=${v.rightWomanHeadwear}`);
    log(failures === 0 ? "\n🎉 فحوص الاستئناف نجحت" : `\n💥 فشل ${failures} فحص/فحوص`);
    process.exit(failures === 0 ? 0 : 1);
  }

  log("1) توليد الصور الحقيقية…");
  await gen(zai,
    "Realistic photo of a woman wearing a dark green hijab (headscarf fully covering her hair and neck) and a beige cardigan, standing against a plain wall, natural lighting, sharp focus, single person only, full upper body",
    "hw-multi-hijabi.jpg");
  await gen(zai,
    "Realistic photo of a woman with long fully visible dark wavy hair, no hat, no headscarf, wearing a simple white blouse, standing against a plain wall, natural lighting, single person only, full upper body",
    "hw-multi-bare.jpg");
  await gen(zai,
    "Realistic fashion catalog photo of an elegant red long-sleeve midi dress worn by a woman with fully visible long black hair, no hat, no headscarf, studio background, single person only",
    "hw-multi-ref2.jpg");

  // تركيب المصدر متعدد الأشخاص: حجابية (يسار) + سائحة (يمين)
  const srcPath = `${UP}/hw-multi-source.jpg`;
  if (!fs.existsSync(srcPath) || fs.statSync(srcPath).size < 20000) {
    const left = await sharp(`${UP}/hw-multi-hijabi.jpg`).resize(768, 1344).toBuffer();
    const right = await sharp(`${UP}/hw-multi-bare.jpg`).resize(768, 1344).toBuffer();
    await sharp({ create: { width: 1536, height: 1344, channels: 3, background: "#ffffff" } })
      .composite([{ input: left, left: 0, top: 0 }, { input: right, left: 768, top: 0 }])
      .jpeg({ quality: 92 })
      .toFile(srcPath);
  }
  log("  🖼  hw-multi-source.jpg (مصدر بشخصين)");

  const SOURCE = "data/uploads/hw-multi-source.jpg";
  const REF_A = "data/uploads/hw-multi-bare.jpg";   // مرجع أ بلا غطاء (أبيض)
  const REF_B = "data/uploads/hw-multi-ref2.jpg";   // مرجع ب بلا غطاء (أحمر)
  const PHASES = (process.env.PHASES || "abc").toLowerCase();
  const has = (p) => PHASES.includes(p);

  // ── اختبار أ: النافذة مع ربطين ومرجعين ──────────────────────────
  if (!has("a")) log("(تخطي اختبار أ)");
  log("2) اختبار أ — نافذة التأكيد (ربطان: شخص0→مرجعأ، شخص1→مرجعب):");
  const a = has("a") ? await post({
    sourcePath: SOURCE,
    garmentPaths: [REF_A, REF_B],
    mappings: [
      { sourceIndex: 0, refIndex: 0, refImage: 0 },
      { sourceIndex: 1, refIndex: 0, refImage: 1 },
    ],
    numResults: 1,
    async: true,
  }) : { d: { skipped: true } };
  if (has("a")) {
  check("needsConfirmation=true", a.d?.needsConfirmation === true, JSON.stringify(a.d).slice(0, 200));
  check("questionAr موجود ويذكر الشخص", typeof a.d?.questionAr === "string" && a.d.questionAr.includes("الشخص"), a.d?.questionAr || "");
  check("يذكر الحجابية (أقصى اليسار)", /أقصى اليسار/.test(a.d?.questionAr || ""), a.d?.questionAr || "");
  check("pairs مصفوفة غير فارغة", Array.isArray(a.d?.pairs) && a.d.pairs.length >= 1);
  log(`  السؤال: ${a.d?.questionAr}`);
  }

  // ── اختبار ب: المنفي السلبي — ربط السائحة فقط (الحجابية متفرج) ──
  log("3) اختبار ب — لا نافذة عند ربط الشخص السائح فقط:");
  const b = has("b") ? await post({
    sourcePath: SOURCE,
    garmentPaths: [REF_A],
    mappings: [{ sourceIndex: 1, refIndex: 0, refImage: 0 }],
    numResults: 1,
    async: true,
  }) : { d: { skipped: true } };
  if (has("b")) check("لا needsConfirmation (ربط شخص بلا غطاء)", b.d?.needsConfirmation !== true, JSON.stringify(b.d).slice(0, 160));

  // ملاحظة: القفل المعالج مشغول الآن بمهمة اختبار ب — ننتظر انتهاءها
  if (has("b") && b.d?.jobId) { try { await waitJob(b.d.jobId, 8 * 60 * 1000); log("  (مهمة اختبار ب اكتملت — قُفل المعالجة تحرر)"); } catch (e) { log(`  (مهمة اختبار ب: ${e.message})`); } }
  else await new Promise((r) => setTimeout(r, 15000));

  // ── اختبار ج: التنفيذ الفعلي بالإجابة «لا» ──────────────────────
  if (!has("c")) { log(failures === 0 ? "\n🎉 المراحل المطلوبة نجحت" : `\n💥 فشل ${failures} فحص/فحوص`); process.exit(failures === 0 ? 0 : 1); }
  log("4) اختبار ج — التنفيذ مع keepHeadwear=false:");
  const c = await post({
    sourcePath: SOURCE,
    garmentPaths: [REF_A, REF_B],
    mappings: [
      { sourceIndex: 0, refIndex: 0, refImage: 0 },
      { sourceIndex: 1, refIndex: 0, refImage: 1 },
    ],
    numResults: 1,
    keepHeadwear: false,
    async: true,
  });
  check("المهمة انطلقت (jobId)", !!c.d?.jobId, JSON.stringify(c.d).slice(0, 160));
  if (!c.d?.jobId) throw new Error("no jobId");
  const job = await waitJob(c.d.jobId);
  const url = job?.result?.url;
  check("نتيجة نهائية موجودة", !!url, JSON.stringify(job?.result || {}).slice(0, 200));
  log(`  النتيجة: ${url}`);

  log("5) التحقق البصري من النتيجة (VLM):");
  const v = await verifyResult(url);
  log(`  ${JSON.stringify(v)}`);
  check("المرأة اليسرى (الحجابية) بلا حجاب الآن", v.leftWomanHeadwear === false, `leftWomanHeadwear=${v.leftWomanHeadwear}`);
  check("شعر اليسرى ظاهر", v.leftWomanHairVisible === true, `leftWomanHairVisible=${v.leftWomanHairVisible}`);
  check("اليمنى بلا غطاء رأس (بقيت سائحة الشعر)", v.rightWomanHeadwear === false, `rightWomanHeadwear=${v.rightWomanHeadwear}`);

  log(failures === 0 ? "\n🎉 كل فحوص الاختبار الثلاثة نجحت" : `\n💥 فشل ${failures} فحص/فحوص`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
