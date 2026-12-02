#!/usr/bin/env node
/**
 * test-uniform-results.cjs — اختبار حقيقي لميزة «تحقيق المطلوب على كل
 * النتائج + لون الشعر لكل مربع» (طلب المالك 2026-11-18).
 *
 * يرسل مهمة 4 نتائج على صورة المرأتين (الأولى محجبة) مع:
 *  - ربطين: مربع 1 ← الملابس الحمراء، مربع 2 ← الملابس الحمراء
 *  - قرار نزع الغطاء + لون شعر المربع 1 = أسود
 * ثم يستقصي المهمة ويطبع لكل نتيجة: هل الربطان applied+verified، وهل
 * تحققت البوابة (consistencyFallback = فارغ يفيد بالاجتياز من أول مرة).
 *
 * التشغيل: node scripts/test-uniform-results.cjs [عدد النتائج]
 * شرط العمل: حصة المزوّد متاحة (وليس 429) — شغّل scripts/probe-quota.cjs 1 أولًا.
 */
const BASE = "http://localhost:3000";
const N = Number(process.argv[2] || 4);

const BODY = {
  sourcePath: "data/uploads/hw-multi-source.jpg",
  garmentPaths: ["data/uploads/hw-multi-ref2.jpg"],
  mappings: [
    { sourceIndex: 0, refIndex: 0, refImage: 0 },
    { sourceIndex: 1, refIndex: 0, refImage: 0 },
  ],
  numResults: [1, 2, 4, 8].includes(N) ? N : 4,
  keepHeadwear: false,
  hairColors: { "0": "black" }, // المربع 1: شعر أسود (المربع 2 بلا غطاء أصلًا)
  async: true,
};

async function main() {
  console.log(`▸ إرسال مهمة ${BODY.numResults} نتائج (نزع الغطاء + شعر أسود للمربع 1)...`);
  const r = await fetch(`${BASE}/api/images/garment-swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(BODY),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d?.jobId) {
    console.error(`✗ فشل بدء المهمة (HTTP ${r.status}): ${d?.message || d?.error || "?"}`);
    if (r.status === 429) console.error("  المزوّد مقيّد الآن — انتظر تجدد الحصة ثم أعد المحاولة.");
    process.exit(1);
  }
  const jobId = d.jobId;
  console.log(`▸ المهمة ${jobId} — بدء الاستقصاء...`);
  const t0 = Date.now();
  let job = null;
  while (Date.now() - t0 < 25 * 60 * 1000) {
    await new Promise((res) => setTimeout(res, 4000));
    const pr = await fetch(`${BASE}/api/images/garment-swap?jobId=${jobId}`);
    const pj = await pr.json().catch(() => ({}));
    if (pj?.status === "running") {
      console.log(`  ${(Math.round((Date.now() - t0) / 1000))}s | ${pj.percent}% | ${pj.stageLabelAr || ""}`);
      continue;
    }
    job = pj;
    break;
  }
  if (!job || job.status !== "done") {
    console.error(`✗ المهمة لم تكتمل: ${job?.message || job?.error || "انتهت المهلة"}`);
    process.exit(1);
  }
  const results = job.results || (job.result ? [job.result] : []);
  console.log(`\n✓ اكتملت المهمة — ${results.length} نتيجة في ${Math.round((Date.now() - t0) / 1000)} ثانية`);
  let allGood = true;
  results.forEach((res, i) => {
    const report = res.mappingReport || [];
    const applied = report.filter((m) => m.applied && m.verified).length;
    const fb = res.consistencyFallback || "";
    const ok = applied === BODY.mappings.length && !fb;
    if (!ok) allGood = false;
    console.log(`\n  نتيجة ${i + 1}: ${res.url}`);
    report.forEach((m) => console.log(`    ربط ${m.mappingNo} (مربع ${m.sourceIndex + 1}): applied=${m.applied} verified=${m.verified} attempts=${m.attempts}${m.lastReason ? ` — ${String(m.lastReason).slice(0, 60)}` : ""}`));
    if (fb) console.log(`    ⚠ بوابة المتطلبات: ${fb}`);
    else console.log(`    ✓ حقّقت المطلوب (الملابس على كل المربوطين + الشعر/الحجاب حسب الطلب)`);
  });
  console.log(allGood ? "\n✅ كل النتائج حقّقت المطلوب" : "\n⚠ بعض النتائج تحتاج مراجعة — انظر التحذيرات أعلاه");
  process.exit(allGood ? 0 : 2);
}

main().catch((e) => { console.error("✗", e?.message ?? e); process.exit(1); });
