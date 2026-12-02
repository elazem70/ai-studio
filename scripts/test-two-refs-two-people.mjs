// اختبار بلاغ المالك 2026-12-03 بالضبط:
//   مصدر = امرأتان محجّبتان + مرجعان مختلفان (كل شخص مرجعه الخاص)
//   + keepHeadwear=false (نزع الغطاء) → الفحص: هل تبدل كلتا المرأتين؟
// الاستخدام: node scripts/test-two-refs-two-people.mjs [ROUND]
import ZAI from "z-ai-web-dev-sdk";
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = "/home/z/my-project";
const API = "http://localhost:3000/api/images/garment-swap";
const REVIEW_DIR = "/home/z/my-project/data/review-rounds";
const ROUND = process.argv[2] || "1";

const zai = await ZAI.create();

function withTimeout(p, ms, label) {
  return Promise.race([
    Promise.resolve(p),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timeout`)), ms)),
  ]);
}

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

const JUDGE_PROMPT = `You are an independent strict QA judge. Compare SOURCE (image 1) and RESULT (image 2) of an AI clothing-swap on a TWO-PERSON photo. Answer ONLY JSON:
{"person1Swapped":bool,"person2Swapped":bool,"headwearRemoved1":bool,"headwearRemoved2":bool,"facesPreserved":bool,"peopleCount":int,"overall":"pass|partial|fail","reason":"one short sentence"}

Rules:
- SOURCE has TWO women side by side wearing hijabs (one black hijab, one navy-blue hijab) and modest long dresses (gray and beige).
- The requested edit: BOTH women get their hijabs removed (natural hair revealed) AND each gets her OWN new outfit — one woman must end up in a SAGE-GREEN embroidered long dress, the other in a MUSTARD-YELLOW long dress.
- person1Swapped: is one of the women wearing the sage-green embroidered dress (NOT her original gray/beige outfit)?
- person2Swapped: is the OTHER woman wearing the mustard-yellow dress (NOT her original gray/beige outfit)?
- headwearRemoved1/2: is each woman's hijab gone (natural hair visible) with no fabric remnant above/on the head?
- facesPreserved: each woman in RESULT is the SAME person as in SOURCE (same face). peopleCount must be 2.

NOTE: partial results (only one woman swapped) = overall "partial" with the failing flag explained in reason.`;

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

// أصول المالك الحقيقية (بلاغ 2026-12-03 بالضبط — مصدر محجّبتان + مرجعان)
const REAL = {
  source: "data/uploads/T2R-source.jpg", // 2-person: hijab black+navy, gray+beige dresses (ملك حقيقي)
  ref1: "data/uploads/T2R-ref1.jpg",   // sage-green embroidered maxi (ملك حقيقي)
  ref2: "data/uploads/T2R-ref2.jpg",   // mustard-yellow maxi (ملك حقيقي)
};

async function postJob() {
  const body = {
    sourcePath: REAL.source,
    garmentPaths: [REAL.ref1, REAL.ref2],
    mappings: [
      { sourceIndex: 0, refImage: 0, refIndex: 0 },
      { sourceIndex: 1, refImage: 1, refIndex: 0 },
    ],
    numResults: 1,
    keepHeadwear: false,
    async: true,
  };
  for (let a = 1; a <= 2; a++) {
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(j).slice(0, 200)}`);
      return j;
    } catch (e) {
      console.warn(`  post attempt ${a} failed: ${String(e).slice(0, 140)}`);
      if (a === 2) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function pollTask(jobId, maxMs = 900_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await new Promise((r) => setTimeout(r, 10_000));
    try {
      const r = await fetch(`${API}?jobId=${encodeURIComponent(jobId)}`);
      const j = await r.json();
      const st = j.status;
      if (st === "done" || st === "success" || st === "error" || st === "failed") return j;
      process.stdout.write(`  [${Math.round((Date.now() - t0) / 1000)}s] ${j.labelAr ?? st} ${j.percent ?? 0}%\n`);
    } catch (e) {
      console.warn(`  poll error: ${String(e).slice(0, 80)}`);
    }
  }
  return { status: "timeout" };
}

// ─── main ───
const roundDir = path.join(REVIEW_DIR, `two-refs-r${ROUND}`);
await fs.mkdir(roundDir, { recursive: true });
await fs.mkdir(path.join(ROOT, "data/uploads"), { recursive: true });

const srcFile = path.join(ROOT, REAL.source);
const ref1File = path.join(ROOT, REAL.ref1);
const ref2File = path.join(ROOT, REAL.ref2);
for (const f of [srcFile, ref1File, ref2File]) {
  await fs.access(f);
}
console.log("== using OWNER's real assets ==");
console.log("  source:", REAL.source);
console.log("  ref1:", REAL.ref1);
console.log("  ref2:", REAL.ref2);

console.log("== posting job (2 mappings, 2 refs, keepHeadwear=false) ==");
const job = await postJob();
console.log("  job:", JSON.stringify(job).slice(0, 300));
const taskId = job.jobId ?? job.taskId ?? job.id;
if (!taskId) {
  console.error("NO jobId — direct response?", JSON.stringify(job).slice(0, 600));
  process.exit(1);
}

const done = await pollTask(taskId);
console.log("== final status ==", JSON.stringify(done).slice(0, 400));

const resultUrl =
  done?.result?.results?.[0]?.url ??
  done?.result?.url ??
  done?.results?.[0]?.url ??
  done?.url;
if (!resultUrl) {
  console.error("NO result URL. Full:", JSON.stringify(done).slice(0, 1200));
  process.exit(1);
}

const outPng = path.join(roundDir, "result.png");
const res = await fetch(resultUrl.startsWith("http") ? resultUrl : `http://localhost:3000${resultUrl}`);
await fs.writeFile(outPng, Buffer.from(await res.arrayBuffer()));
console.log("  result saved:", outPng);

console.log("== independent VLM judge ==");
const verdict = await judge(srcFile, outPng);
console.log("VERDICT:", JSON.stringify(verdict, null, 1));

await fs.writeFile(
  path.join(roundDir, "report.json"),
  JSON.stringify({ taskId, verdict, resultUrl }, null, 2)
);
console.log("== report written ==");
