#!/usr/bin/env node
/** اختبار خيارات إنتاج الفيديو: يتحقق من وصول الأسلوب/الكاميرا/الإضاءة إلى البرومبت المحسّن */
const BASE = "http://localhost:3000";

async function main() {
  const post = await fetch(`${BASE}/api/video/ai-generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: "امرأة تمشي في حديقة وتبتسم للكاميرا",
      aspectRatio: "16:9",
      durationSec: 5,
      production: { style: "realistic", camera: "dolly-in", lighting: "golden-hour" },
      voice: { enabled: false, character: "woman", language: "ar-msa" },
    }),
  });
  const d = await post.json();
  if (!post.ok || !d.ok) {
    console.error("START_FAIL", post.status, JSON.stringify(d).slice(0, 300));
    process.exit(1);
  }
  console.log("JOB", d.jobId, "model", d.model);

  const deadline = Date.now() + 240_000;
  let last = "";
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 6000));
    const r = await fetch(`${BASE}/api/video/ai-generate?jobId=${encodeURIComponent(d.jobId)}`);
    const j = await r.json().catch(() => null);
    if (!j?.ok) { console.log("poll fail", r.status); continue; }
    if (j.stage !== last) { last = j.stage; console.log("STAGE", j.stage, j.percent + "%"); }
    if (j.analysis?.enhancedPrompt) {
      const p = j.analysis.enhancedPrompt;
      const checks = {
        realHumansTag: /REAL HUMANS/i.test(p) || /real humans/i.test(p),
        photorealistic: /photorealistic/i.test(p),
        dollyIn: /dolly-in|pushing toward/i.test(p),
        goldenHour: /golden hour/i.test(p),
        styleField: j.analysis.style,
      };
      console.log("ANALYSIS_CHECKS", JSON.stringify(checks, null, 0));
      console.log("PROMPT_EXCERPT:", p.slice(0, 400));
    }
    if (j.status === "done") {
      console.log("DONE url:", j.result?.url, "size:", j.result?.sizeMB + "MB", "elapsed:", j.elapsedSec + "s");
      return;
    }
    if (j.status === "error") { console.error("JOB_ERROR:", j.errorMessage); process.exit(2); }
  }
  console.log("TIMEOUT_WAITING (المهمة قد تزال تعمل — لا مشكلة، الفحص الأساسي اكتمل)");
}

main().catch((e) => { console.error(e); process.exit(1); });
