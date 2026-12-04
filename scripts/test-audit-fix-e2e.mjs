/* التجربة الحقيقية بعد الإصلاح: نفس سيناريو البلاغ —
   مصدر شخصان + مرجعان (أزرق/أحمر) → كل شخص يرتدي مرجعه كاملًا. */
import fs from "fs";
import path from "path";

const API = "http://localhost:3000/api/images/garment-swap";
const OUT = "/home/z/my-project/data/review-rounds";
const SOURCE = "/uploads/mx94aw1g-34b3466147e6.jpg";
const REF1 = "/uploads/mx94boox-5d95627b05e2.jpg"; // أزرق → الشخص الأول
const REF2 = "/uploads/mx94c5tr-0c8310f024d2.jpg"; // أحمر → الشخص الثاني

async function pollJob(jobId, maxMs = 20 * 60 * 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 6000));
    try {
      const j = await fetch(`${API}?jobId=${jobId}`).then((r) => r.json());
      if (j.status === "done" || j.status === "error" || j.status === "failed") return j;
      process.stdout.write(`  [${Math.round((Date.now() - t0) / 1000)}s] ${j.stageLabelAr ?? j.status} ${j.percent ?? 0}%\n`);
    } catch { /* polling hiccup */ }
  }
  return { status: "timeout" };
}

async function main() {
  const post = await fetch(API, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sourcePath: SOURCE,
      garmentPaths: [REF1, REF2],
      mappings: [
        { sourceIndex: 0, refImage: 0, refIndex: 0 },
        { sourceIndex: 1, refImage: 1, refIndex: 0 },
      ],
      numResults: 1,
      keepHeadwear: true,
      async: true,
    }),
  }).then((r) => r.json());
  console.log("post:", JSON.stringify(post).slice(0, 200));
  if (!post.jobId) { console.error("NO JOB ID"); process.exit(1); }

  const j = await pollJob(post.jobId);
  console.log("final:", JSON.stringify(j).slice(0, 700));
  const url = j?.result?.url;
  if (!url) { console.error("NO RESULT"); process.exit(1); }
  const buf = Buffer.from(await (await fetch(`http://localhost:3000${url}`)).arrayBuffer());
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `audit-fix-p1.png`);
  fs.writeFileSync(file, buf);
  console.log("SAVED:", file, buf.length, "bytes");
  // معلومات الجودة والتحذيرات من نتيجة المهمة
  const res = j?.result ?? {};
  console.log("quality:", res.quality, "| applied:", JSON.stringify(res.applied ?? []));
  console.log("warnings:", JSON.stringify(res.warnings ?? []));
}
main().catch((e) => { console.error(e); process.exit(1); });
