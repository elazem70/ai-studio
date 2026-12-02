// اختبار التصميم الثنائي المرحلة (تصميم المالك 2026-12-03):
//   المرحلة 1: تبديل الملابس فقط (keepHeadwear:true) → الحجاب يبقى
//   المرحلة 2: سؤال النزع (needsConfirmation) → نعم → النتيجة تصبح مصدرًا
//              لـ /api/images/headwear-remove → النتيجة الجديدة
// الاستخدام: node scripts/test-two-phase.mjs
import ZAI from "z-ai-web-dev-sdk";
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = "/home/z/my-project";
const REVIEW_DIR = "/home/z/my-project/data/review-rounds";
const zai = await ZAI.create();

const REAL = {
  source: "data/uploads/T2R-source.jpg", // محجّبتان (ملك حقيقي)
  ref1: "data/uploads/T2R-ref1.jpg",     // sage-green embroidered maxi
  ref2: "data/uploads/T2R-ref2.jpg",     // mustard-yellow maxi
};

function withTimeout(p, ms, label) {
  return Promise.race([Promise.resolve(p), new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timeout`)), ms))]);
}

async function judge(srcPath, resPath, phase) {
  const src = `data:image/jpeg;base64,${(await fs.readFile(srcPath)).toString("base64")}`;
  const res = `data:image/png;base64,${(await fs.readFile(resPath)).toString("base64")}`;
  const phaseText = phase === 1
    ? `The requested edit (PHASE 1 = CLOTHES ONLY): both women keep their hijabs EXACTLY as in source; one woman gets a sage-green embroidered long dress, the other gets a mustard-yellow long dress.`
    : `The requested edit (PHASE 2 on an already-swapped image): REMOVE both hijabs revealing natural hair; clothing stays the swapped outfits (sage-green + mustard-yellow).`;
  for (let a = 1; a <= 2; a++) {
    try {
      const r = await withTimeout(
        zai.chat.completions.createVision({
          messages: [{ role: "user", content: [
            { type: "text", text: `You are a strict QA judge. Compare SOURCE (image1) and RESULT (image2). ${phaseText}\nAnswer ONLY JSON: {"leftClothes":"sage|mustard|original|other","rightClothes":"sage|mustard|original|other","hijabLeft":bool,"hijabRight":bool,"facesOk":bool,"peopleCount":int,"overall":"pass|partial|fail","reason":"short"}` },
            { type: "image_url", image_url: { url: src } },
            { type: "image_url", image_url: { url: res } },
          ]}],
          thinking: { type: "disabled" },
        }),
        90_000, "judge"
      );
      const m = /\{[\s\S]*\}/.exec(r?.choices?.[0]?.message?.content ?? "")?.[0];
      if (m) return JSON.parse(m.replace(/,\s*([}\]])/g, "$1"));
    } catch (e) { console.warn(`  judge a${a}: ${String(e).slice(0, 90)}`); }
  }
  return { overall: "unjudged" };
}

async function pollJob(api, jobId, maxMs = 720_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 6000));
    const r = await fetch(`${api}?jobId=${encodeURIComponent(jobId)}`).catch(() => null);
    if (!r || !r.ok) continue;
    const j = await r.json().catch(() => ({}));
    if (j.status === "done" || j.status === "error" || j.status === "failed") return j;
    process.stdout.write(`  [${Math.round((Date.now() - t0) / 1000)}s] ${j.stageLabelAr ?? j.status} ${j.percent ?? 0}%\n`);
  }
  return { status: "timeout" };
}

// ─── المرحلة 1: تبديل الملابس فقط ───
console.log("== PHASE 1: swap only (keepHeadwear=true) ==");
const p1 = await fetch("http://localhost:3000/api/images/garment-swap", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    sourcePath: REAL.source,
    garmentPaths: [REAL.ref1, REAL.ref2],
    mappings: [
      { sourceIndex: 0, refImage: 0, refIndex: 0 },
      { sourceIndex: 1, refImage: 1, refIndex: 0 },
    ],
    numResults: 1,
    keepHeadwear: true,
    async: true,
  }),
});
const p1j = await p1.json();
console.log("  post:", JSON.stringify(p1j).slice(0, 160));
if (!p1j.jobId) { console.error("NO jobId — abort"); process.exit(1); }
const j1 = await pollJob("http://localhost:3000/api/images/garment-swap", p1j.jobId);
console.log("  final:", JSON.stringify(j1).slice(0, 300));
const u1 = j1?.result?.url;
if (!u1) { console.error("PHASE 1 NO RESULT"); process.exit(1); }
const buf1 = Buffer.from(await (await fetch(`http://localhost:3000${u1}`)).arrayBuffer());
const p1File = path.join(REVIEW_DIR, "two-phase-p1.png");
await fs.mkdir(REVIEW_DIR, { recursive: true });
await fs.writeFile(p1File, buf1);

// فحص الرابط: needsConfirmation متوقع (الحجاب موجود)
console.log("== PHASE 2 check: headwear-remove detect (expect needsConfirmation) ==");
const p2a = await fetch("http://localhost:3000/api/images/headwear-remove", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sourcePath: u1 }),
});
const p2aj = await p2a.json();
console.log("  detect:", JSON.stringify(p2aj).slice(0, 320));

// قرار «نزعه» = إعادة الإرسال بـ keepHeadwear:false
console.log("== PHASE 2 run: keepHeadwear=false ==");
const p2b = await fetch("http://localhost:3000/api/images/headwear-remove", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ sourcePath: u1, keepHeadwear: false, async: true }),
});
const p2bj = await p2b.json();
console.log("  post:", JSON.stringify(p2bj).slice(0, 160));
if (!p2bj.jobId) { console.error("PHASE 2 NO jobId"); process.exit(1); }
const j2 = await pollJob("http://localhost:3000/api/images/headwear-remove", p2bj.jobId);
console.log("  final:", JSON.stringify(j2).slice(0, 400));
const u2 = j2?.result?.url;
if (!u2) { console.error("PHASE 2 NO RESULT"); process.exit(1); }
const buf2 = Buffer.from(await (await fetch(`http://localhost:3000${u2}`)).arrayBuffer());
const p2File = path.join(REVIEW_DIR, "two-phase-p2.png");
await fs.writeFile(p2File, buf2);

// ─── الحكم المستقل على المرحلتين ───
console.log("== JUDGE phase 1 (clothes swapped, hijab KEPT) ==");
const v1 = await judge(REAL.source.replace("data/", "data/"), p1File, 1);
console.log("P1:", JSON.stringify(v1));
console.log("== JUDGE phase 2 (hijab REMOVED, clothes stay swapped) ==");
const v2 = await judge(p1File, p2File, 2);
console.log("P2:", JSON.stringify(v2));

await fs.writeFile(path.join(REVIEW_DIR, "two-phase-report.json"), JSON.stringify({ phase1: { url: u1, verdict: v1 }, phase2: { url: u2, verdict: v2 } }, null, 2));
console.log("== report saved ==");
