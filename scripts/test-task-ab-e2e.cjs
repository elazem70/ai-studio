/**
 * test-task-ab-e2e.cjs — اختبار E2E يجمع المهمتين:
 *   A) تحقيق المطلوب على كل النتائج (4/8): كل نتيجة تُبديل ملابس + نزع حجاب
 *      + لون الشعر المطلوب، بلا نسخ متطابقة (فحص فرق بكسلي زوجي).
 *   B) قائمة لون الشعر مرتبطة برقم المربع: hairColors {"0":"fireRed"}
 *      يُطبَّق على شعر مربع الحجابية بعد النزع فقط (المربع السائح طبيعي).
 *
 * السيناريو: مصدر بشخصين (حجابية يسارًا + سائحة يمينًا)، مرجع أ (بلا غطاء)
 * ومرجع ب (بلا غطاء) — keepHeadwear=false، عدد النتائج 4.
 *
 * التشغيل: node scripts/test-task-ab-e2e.cjs [numResults=4]
 */
const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
const sharp = require("sharp");
const fs = require("fs");

const BASE = "http://localhost:3000";
const UP = "/home/z/my-project/data/uploads";
const SOURCE = "data/uploads/hw-multi-source.jpg";
const REF_A = "data/uploads/hw-multi-bare.jpg";
const REF_B = "data/uploads/hw-multi-ref2.jpg";
const N = Number(process.argv[2] ?? 4);
const HAIR = "fireRed"; // أحمر ناري — عائلة red في فحص البوابة

let failures = 0;
function check(name, ok, extra = "") {
  if (ok) console.log(`  PASS ${name}`);
  else { failures++; console.log(`  FAIL ${name} ${extra}`); }
}

async function post(body) {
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
      console.log(`  wait: fetch failed (${String(e?.message ?? e).slice(0, 60)}) — retry ${attempt}/15`);
      await new Promise((res) => setTimeout(res, 15000));
      continue;
    }
    if (d?.busyWith) {
      console.log(`  wait: server busy "${d.busyWith}" — retry ${attempt}/15`);
      await new Promise((res) => setTimeout(res, 45000));
      continue;
    }
    return d;
  }
  throw new Error("server busy after 15 retries");
}

async function waitJob(jobId, maxMs = 14 * 60 * 1000) {
  const t0 = Date.now();
  let last = "";
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 5000));
    const r = await fetch(`${BASE}/api/images/garment-swap?jobId=${jobId}`);
    const j = await r.json().catch(() => ({}));
    const line = `${j?.stageLabelAr || j?.stage || ""} ${j?.percent ?? 0}%`;
    if (line !== last) { console.log(`  [${Math.round((Date.now() - t0) / 1000)}s] ${line}`); last = line; }
    if (j?.status === "done") return j;
    if (j?.status === "error") throw new Error(`job failed: ${j.error} — ${j.message}`);
  }
  throw new Error("job timeout");
}

/** فحص VLM لنتيجة واحدة: الغطاء + ظهور الشعر + لون الشعر (عائلة). */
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
          "This photo may show two women side by side. Answer ONLY strict JSON: " +
          '{"leftWomanHeadwear": true|false, "leftWomanHairVisible": true|false, ' +
          '"leftWomanHairColor": "<black|brown|blonde|gray|red|pink|purple|blue|green|other>", ' +
          '"rightWomanHeadwear": true|false, "rightWomanHairVisible": true|false, ' +
          '"rightWomanHairColor": "<black|brown|blonde|gray|red|pink|purple|blue|green|other>", ' +
          '"twoWomen": true|false, "note": "<short>"} — ' +
          "leftWoman = person on the LEFT half, rightWoman = person on the RIGHT half. " +
          "Headwear means hijab/scarf/cap covering hair. HairColor = DOMINANT HAIR color (not eyebrows, not clothing)." },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${small.toString("base64")}` } },
      ],
    }],
    thinking: { type: "disabled" },
  });
  const text = res?.choices?.[0]?.message?.content?.trim() ?? "";
  const m = text.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : JSON.parse(text);
}

/** فرق بكسلي متوسط بين نتيجتين (0-255) — كشف النسخ المتطابقة. */
async function pairDiff(urlA, urlB) {
  const load = async (u) => {
    const p = u.startsWith("http") ? u : `${BASE}${u}`;
    const buf = Buffer.from(await (await fetch(p)).arrayBuffer());
    return sharp(buf).rotate().removeAlpha().resize(256, 256, { fit: "fill" }).raw().toBuffer();
  };
  const [a, b] = await Promise.all([load(urlA), load(urlB)]);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

async function main() {
  for (const f of [`${UP}/hw-multi-source.jpg`, `${UP}/hw-multi-bare.jpg`, `${UP}/hw-multi-ref2.jpg`]) {
    if (!fs.existsSync(f) || fs.statSync(f).size < 20000) throw new Error(`missing test image: ${f}`);
  }
  console.log(`POST: numResults=${N}, keepHeadwear=false, hairColors={"0":"${HAIR}"}`);
  const d = await post({
    sourcePath: SOURCE,
    garmentPaths: [REF_A, REF_B],
    mappings: [
      { sourceIndex: 0, refIndex: 0, refImage: 0 },
      { sourceIndex: 1, refIndex: 0, refImage: 1 },
    ],
    numResults: N,
    keepHeadwear: false,
    hairColors: { "0": HAIR },
    async: true,
  });
  if (!d?.jobId) throw new Error(`no jobId: ${JSON.stringify(d).slice(0, 200)}`);
  console.log(`  jobId=${d.jobId}`);
  const job = await waitJob(d.jobId);
  const results = job.results || [];
  console.log(`DONE — results: ${results.length} / ${N}`);
  check(`عدد النتائج = ${N}`, results.length === N, `got ${results.length}`);

  const urls = results.filter(Boolean).map((r) => r.url);
  for (const r of results) {
    if (!r) { check("نتيجة غير فارغة", false, "null slot"); continue; }
    if (r.consistencyFallback) console.log(`  note [${r.url}]: ${r.consistencyFallback}`);
  }

  // ── المهمة A: كل نتيجة تحقق المطلوب ──
  console.log(`\nVLM verification of ${urls.length} results (Task A):`);
  for (let i = 0; i < urls.length; i++) {
    const v = await verifyResult(urls[i]);
    console.log(`  [${i + 1}] ${JSON.stringify(v)}`);
    check(`[${i + 1}] الحجابية بلا غطاء`, v.leftWomanHeadwear === false, `leftWomanHeadwear=${v.leftWomanHeadwear}`);
    check(`[${i + 1}] شعرها ظاهر`, v.leftWomanHairVisible === true, `leftWomanHairVisible=${v.leftWomanHairVisible}`);
    check(`[${i + 1}] لون شعرها أحمر (المهمة B)`, v.leftWomanHairColor === "red", `leftWomanHairColor=${v.leftWomanHairColor}`);
    check(`[${i + 1}] السائحة بلا غطاء (طبيعي)`, v.rightWomanHeadwear === false, `rightWomanHeadwear=${v.rightWomanHeadwear}`);
  }

  // ── المهمة A: لا نسخ متطابقة ──
  console.log(`\npairwise pixel diff (near-0 = identical copy):`);
  let identicalPairs = 0, pairs = 0;
  for (let i = 0; i < urls.length; i++) {
    for (let k = i + 1; k < urls.length; k++) {
      const diff = await pairDiff(urls[i], urls[k]);
      pairs++;
      const same = diff < 1.0;
      if (same) identicalPairs++;
      console.log(`  [${i + 1} vs ${k + 1}] meanDiff=${diff.toFixed(2)} ${same ? "IDENTICAL!" : "distinct"}`);
    }
  }
  check("لا نسخ متطابقة بين النتائج", identicalPairs === 0, `${identicalPairs}/${pairs} pairs identical`);

  console.log(failures === 0
    ? `\nALL CHECKS PASSED (Task A + Task B, N=${N})`
    : `\n${failures} check(s) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
