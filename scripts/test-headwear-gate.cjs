/**
 * test-headwear-gate.mjs — اختبار حقيقي لنافذة غطاء الرأس المعمّمة:
 * 1) توليد صورة واقعية لامرأة بحجاب
 * 2) POST /api/images/agent-edit بدون قرار → نتوقع needsConfirmation
 * 3) POST مع keepHeadwear=true → نتوقع بدء المهمة (taskId)
 */
const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
const fs = require("fs");

async function main() {
  const outPath = "/home/z/my-project/data/uploads/hw-test-hijab.jpg";
  if (!fs.existsSync(outPath)) {
    const zai = await ZAI.create();
    console.log("[1/3] توليد صورة حقيقية لامرأة بحجاب…");
    const res = await zai.images.generations.create({
      prompt: "Realistic portrait photo of a young woman wearing a black hijab headscarf, standing in a living room, natural lighting, sharp focus, single person only",
      size: "768x1024",
    });
    const b64 = res?.data?.[0]?.base64;
    if (!b64) throw new Error("لم يُنتج التوليد صورة");
    fs.mkdirSync("/home/z/my-project/data/uploads", { recursive: true });
    fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
    console.log("   ✓ حفظت:", outPath, fs.statSync(outPath).size, "بايت");
  } else {
    console.log("[1/3] الصورة موجودة مسبقًا");
  }

  const body = { sourcePath: "data/uploads/hw-test-hijab.jpg", instruction: "اجعل الخلفية زرقاء", wholeImage: true };
  console.log("[2/3] POST بدون قرار — نتوقع needsConfirmation…");
  const r1 = await fetch("http://localhost:3000/api/images/agent-edit", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d1 = await r1.json();
  console.log("   needsConfirmation:", d1.needsConfirmation);
  console.log("   السؤال:", (d1.questionAr || "").slice(0, 90));
  if (!d1.needsConfirmation) throw new Error("فشل: الخادم لم يطلب تأكيد غطاء الرأس");
  if (!d1.sourceHeadwear?.has) throw new Error("فشل: الكشف لم يتعرف على الغطاء");
  console.log("   نوع الغطاء المكتشف:", d1.sourceHeadwear.type || "(نوع عام)");

  console.log("[3/3] POST مع keepHeadwear=true — نتوقع بدء المهمة…");
  const r2 = await fetch("http://localhost:3000/api/images/agent-edit", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, keepHeadwear: true }),
  });
  const d2 = await r2.json();
  if (!d2.taskId) throw new Error("فشل: لم تبدأ المهمة مع keepHeadwear=true — " + JSON.stringify(d2).slice(0, 200));
  console.log("   ✓ taskId:", d2.taskId, "— المهمة انطلقت والشرط الأهم: الغطاء سيُحافَظ عليه");

  console.log("HEADWEAR-GATE: PASSED ✓");
}

main().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
