// تجارب حقيقية متعددة السيناريوهات + حكم مستقل صارم لكل نتيجة.
// يولّد المصادر والمراجع بالذكاء الاصطناعي، يشغّل تبديل الملابس عبر API
// الحقيقي، ينزّل النتائج، ثم يحكم عليها بحكم VLM مستقل (لا يستخدم نفس
// برومبتات الـpipeline) ويكتب تقرير JSON.
//
// المصدر: عدة الاختبار المرجعية من نسخة الاستعادة (commit 89f88ab،
// المستودع ai-studio-full-backup) — مكيّفة لمسار هذا المشروع:
//   1) REVIEW_DIR أصبح تحت data/ (مجلد تشغيلي مستثنى من git).
//   2) الحالة D (صورة المالك الحقيقية): إن لم توجد الملفات الحقيقية
//      تُولَّد لقطة ليلية مكافئة ببرومبت واضح بدل الفشل.
//
// الاستخدام:
//   node scripts/test-multi-scenarios.mjs [ROUND]          الجولة كاملة (A-D)
//   CASE=A node scripts/test-multi-scenarios.mjs 1         سيناريو واحد فقط
import ZAI from "z-ai-web-dev-sdk";
import fs from "node:fs/promises";
import path from "node:path";

// الجذر القانوني للبيانات (dataRootSync في resolve-file-path.ts) — لا يعتمد
// على cwd الخادم الذي قد يكون داخل .next/standalone بعد إعادة البناء.
const ROOT = "/home/z/my-project";
// المسار قابل للاختيار (طلب المالك 2026-12-04): الافتراضي المطوّر،
// وSWAP_API=http://localhost:3000/api/images/garment-swap-classic يجرّب النسخة القديمة المجرّبة.
const API = process.env.SWAP_API || "http://localhost:3000/api/images/garment-swap";
const REVIEW_DIR = "/home/z/my-project/data/review-rounds";
const ROUND = process.argv[2] || "1";

const zai = await ZAI.create();

async function gen(prompt, size, file) {
  for (let a = 1; a <= 3; a++) {
    try {
      const res = await withTimeout(
        zai.images.generations.create({ prompt, size, numImages: 1 }),
        180_000,
        `gen ${file}`
      );
      const b64 = res?.data?.[0]?.base64;
      if (!b64) throw new Error("no base64");
      await fs.writeFile(path.join(ROOT, "data/uploads", file), Buffer.from(b64, "base64"));
      console.log(`  gen ok: ${file}`);
      return;
    } catch (e) {
      console.warn(`  gen ${file} attempt ${a} failed: ${String(e).slice(0, 120)}`);
      if (a === 3) throw e;
      await new Promise((r) => setTimeout(r, 8000));
    }
  }
}

function withTimeout(p, ms, label) {
  return Promise.race([
    Promise.resolve(p),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timeout`)), ms)),
  ]);
}

const CASES_ALL = [
  {
    id: "A-single-dress",
    sourcePrompt:
      "Realistic indoor photo of ONE woman standing in a living room facing the camera, smiling, long dark hair, wearing a plain grey t-shirt and plain blue jeans, arms relaxed at her sides, natural light.",
    sourceSize: "768x1344",
    refPrompt:
      "Realistic photo of ONE woman standing facing the camera wearing an elegant long black evening gown with long sleeves and a modest neckline, arms relaxed at her sides, neutral studio background.",
    refSize: "768x1344",
    tasks: [{ sourceIndex: 0, refImage: 0, refIndex: 0 }],
  },
  {
    id: "B-two-night-bikini",
    sourcePrompt:
      "Realistic nighttime garden party photo of TWO women standing side by side facing the camera, both smiling, one with long black hair wearing a plain blue bikini, one with dark red hair wearing a plain red bikini, green bushes behind them, natural casual snapshot, both arms relaxed and fully visible at their sides.",
    sourceSize: "1344x768",
    refPrompt:
      "Realistic photo of ONE woman standing facing the camera wearing an elegant colorful embroidered long dress with long sleeves and a high neckline, her dark hair visible, arms relaxed at her sides, garden background.",
    refSize: "768x1024",
    tasks: [
      { sourceIndex: 0, refImage: 0, refIndex: 0 },
      { sourceIndex: 1, refImage: 0, refIndex: 0 },
    ],
  },
  {
    id: "C-man-suit",
    sourcePrompt:
      "Realistic daytime street photo of ONE man standing facing the camera, short hair, wearing a plain white t-shirt and plain jeans, arms relaxed at his sides, blurred city background.",
    sourceSize: "864x1152",
    refPrompt:
      "Realistic photo of ONE man standing facing the camera wearing a navy blue formal business suit jacket with matching trousers, white shirt and dark tie, arms relaxed at his sides, neutral background.",
    refSize: "768x1024",
    tasks: [{ sourceIndex: 0, refImage: 0, refIndex: 0 }],
  },
  {
    // صورة المالك الحقيقية (لقطة الليل) — المصدر ملف جاهز لا يُولَّد.
    // تكييف هذا المشروع: إن لم توجد الملفات الحقيقية تُولَّد لقطة ليلية
    // مكافئة (مصدران شخصان ليلًا) حتى تعمل الحالة في أي بيئة.
    id: "D-real-night",
    sourcePrompt: "(real file exists — skipped)",
    sourcePromptFallback:
      "Realistic nighttime garden photo of TWO women standing side by side facing the camera, both smiling, wearing plain summer tops and long skirts, warm string lights behind them, natural casual snapshot, both fully visible from head to knees.",
    sourceSize: "768x1024",
    refPrompt:
      "Realistic photo of ONE woman standing facing the camera wearing an elegant long teal embroidered dress with long sleeves and a high neckline, her dark hair visible, arms relaxed at her sides, garden background.",
    refSize: "768x1024",
    tasks: [
      { sourceIndex: 0, refImage: 0, refIndex: 0 },
      { sourceIndex: 1, refImage: 0, refIndex: 0 },
    ],
  },
];
const CASES = process.env.CASE ? CASES_ALL.filter((c) => c.id.startsWith(process.env.CASE)) : CASES_ALL;

const JUDGE_PROMPT = `You are an independent strict QA judge. Compare SOURCE (image 1) and RESULT (image 2) of an AI clothing-swap.
Answer ONLY JSON:
{"anatomyOk":bool,"oldOutfitGone":bool,"facesPreserved":bool,"framingPreserved":bool,"singleLayer":bool,"overall":"pass|fail","reason":"one short sentence"}

Rules:
- anatomyOk: EVERY person's arms, hands, fingers, legs, shoulders and neck in RESULT are natural — no melted/fused/stretched/duplicated/missing limbs, no deformed hands. Extra scrutiny on hands and arms.
- oldOutfitGone: no visible part of each person's ORIGINAL outfit from SOURCE remains in RESULT (unless it is pants/trousers that were NOT part of the swap target AND look intentional — judge conservatively but flag obvious leftovers like a bikini strap, old collar, old sleeve).
- facesPreserved: each person in RESULT is the SAME person as in SOURCE (same face features). Count the people: RESULT must have the SAME number of people as SOURCE.
- framingPreserved: RESULT framing/zoom/crop is the same as SOURCE — no zoom-in, no cropping tighter, same body parts visible.
- singleLayer: no ghost/translucent/floating pasted garment; exactly ONE clothing layer per person, looks like one real photo.`;

async function judge(sourcePath, resultPath) {
  const srcUrl = `data:image/jpeg;base64,${(await fs.readFile(sourcePath)).toString("base64")}`;
  const resUrl = `data:image/jpeg;base64,${(await fs.readFile(resultPath)).toString("base64")}`;
  for (let a = 1; a <= 2; a++) {
    try {
      const r = await withTimeout(
        zai.chat.completions.createVision({
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: JUDGE_PROMPT + (a > 1 ? "\nOutput VALID JSON only." : "") },
                { type: "image_url", image_url: { url: srcUrl } },
                { type: "image_url", image_url: { url: resUrl } },
              ],
            },
          ],
          thinking: { type: "disabled" },
        }),
        90_000,
        "judge"
      );
      const text = r?.choices?.[0]?.message?.content ?? "";
      const m = /\{[\s\S]*\}/.exec(text)?.[0];
      if (m) return JSON.parse(m.replace(/,\s*([}\]])/g, "$1"));
      console.warn(`  judge attempt ${a}: unparseable — ${text.slice(0, 100)}`);
    } catch (e) {
      console.warn(`  judge attempt ${a} failed: ${String(e).slice(0, 100)}`);
    }
  }
  return { overall: "unjudged", reason: "judge failed" };
}

async function postJob(caseDef) {
  const post = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      async: true,
      sourcePath: `data/uploads/${caseDef.id}-source.jpg`,
      garmentPaths: [`data/uploads/${caseDef.id}-ref.jpg`],
      // الاسمان معًا: المسار المطوّر يقرأ tasks والمسار الكلاسيكي (النسخة القديمة)
      // يقرأ mappings — نفس الحقول فلا تعارض.
      mappings: caseDef.tasks,
      tasks: caseDef.tasks,
      numResults: 1,
    }),
  });
  return post.json();
}

async function pollJob(jobId) {
  for (let i = 0; i < 130; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const st = await fetch(`${API}?jobId=${jobId}`).then((r) => r.json());
    if (st.status === "done") return st;
    if (st.status === "failed") return st;
    if (i % 6 === 0) console.log(`  [${jobId}] ${st.status} — ${(st.stageAr || st.stage || "").slice(0, 40)}`);
  }
  return { status: "timeout" };
}

async function genIfMissing(caseDef, kind, file) {
  try {
    const st = await fs.stat(path.join(ROOT, "data/uploads", file));
    if (st.size > 10000) {
      console.log(`  reuse existing: ${file}`);
      return;
    }
  } catch { /* غير موجود — ولّد */ }
  // تكييف: الحالة D تستعمل الملفات الحقيقية إن وُجدت، وإلا البرومبت البديل.
  const prompt =
    kind === "source" && caseDef.sourcePromptFallback ? caseDef.sourcePromptFallback : kind === "source" ? caseDef.sourcePrompt : caseDef.refPrompt;
  await gen(prompt, kind === "source" ? caseDef.sourceSize : caseDef.refSize, file);
}

await fs.mkdir(REVIEW_DIR, { recursive: true });
await fs.mkdir(path.join(ROOT, "data/uploads"), { recursive: true });
const report = [];
for (const c of CASES) {
  console.log(`\n=== CASE ${c.id} ===`);
  await genIfMissing(c, "source", `${c.id}-source.jpg`);
  await genIfMissing(c, "ref", `${c.id}-ref.jpg`);

  const job = await postJob(c);
  if (!job.jobId) {
    report.push({ case: c.id, error: JSON.stringify(job).slice(0, 200) });
    continue;
  }
  console.log(`  jobId: ${job.jobId}`);
  const done = await pollJob(job.jobId);
  if (done.status !== "done") {
    report.push({ case: c.id, error: done.status, detail: JSON.stringify(done).slice(0, 300) });
    continue;
  }
  const resultUrl = done.results?.[0]?.url ?? done.result?.url;
  const resultPath = path.join(ROOT, "data", resultUrl.replace(/^\//, ""));
  const localCopy = path.join(REVIEW_DIR, `${ROUND}-${c.id}.jpg`);
  await fs.copyFile(resultPath, localCopy);
  const meta = done.results?.[0] ?? done.result ?? {};
  const applied = done.applied ?? [];
  const verdict = await judge(path.join(ROOT, "data/uploads", `${c.id}-source.jpg`), resultPath);
  console.log(`  verdict: ${JSON.stringify(verdict)}`);
  report.push({
    case: c.id,
    resultUrl,
    dims: `${meta.width}x${meta.height}`,
    applied: applied.map((a) => ({ i: a.sourceIndex, attempts: a.attempts, ms: a.msTotal, status: a.status })),
    verdict,
  });
}
await fs.writeFile(path.join(REVIEW_DIR, `round-${ROUND}-report.json`), JSON.stringify(report, null, 2));
console.log("\nROUND SUMMARY:");
for (const r of report) {
  console.log(
    `  ${r.case}: ${r.verdict?.overall ?? r.error} — ${r.verdict?.reason ?? ""}` +
      (r.applied ? ` [${r.applied.map((a) => `p${a.i}:att${a.attempts}/${Math.round((a.ms || 0) / 1000)}s`).join(", ")}]` : "")
  );
}
