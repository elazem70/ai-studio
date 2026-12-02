/**
 * test-headwear-permanent.cjs — اختبار حي بعد الإصلاح الجذري 2026-11-16:
 * 1) توليد صورة لامرأة بحجاب (إن لم توجد)
 * 2) POST /api/images/agent-edit → يجب needsConfirmation=true ونوع الغطاء
 * 3) قياس زمن الكشف (كان ينتظر سلوم 20/40/60ث عند الخنق — الآن البوابة تنسّق)
 */
const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
const fs = require("fs");

const OUT = "/home/z/my-project/data/uploads/hw-test-hijab.jpg";

async function main() {
  if (!fs.existsSync(OUT)) {
    console.log("[1/3] توليد صورة حقيقية لامرأة بحجاب…");
    const zai = await ZAI.create();
    const res = await zai.images.generations.create({
      prompt: "Realistic portrait photo of a young woman wearing a black hijab headscarf, standing in a living room, natural lighting, sharp focus, single person only",
      size: "768x1024",
    });
    const b64 = res?.data?.[0]?.base64;
    if (!b64) throw new Error("لم يُنتج التوليد صورة");
    fs.mkdirSync("/home/z/my-project/data/uploads", { recursive: true });
    fs.writeFileSync(OUT, Buffer.from(b64, "base64"));
    console.log("   ✓ حفظت:", OUT, fs.statSync(OUT).size, "بايت");
  } else {
    console.log("[1/3] الصورة موجودة مسبقًا");
  }

  const body = { sourcePath: "data/uploads/hw-test-hijab.jpg", instruction: "اجعل الخلفية زرقاء", wholeImage: true };
  console.log("[2/3] POST بدون قرار — يجب needsConfirmation=true…");
  const t0 = Date.now();
  const r1 = await fetch("http://localhost:3000/api/images/agent-edit", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const d1 = await r1.json();
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log("   زمن الكشف:", dt + "s");
  console.log("   needsConfirmation:", d1.needsConfirmation);
  console.log("   uncertain:", d1.uncertain ?? false);
  console.log("   sourceHeadwear:", JSON.stringify(d1.sourceHeadwear));
  console.log("   السؤال:", (d1.questionAr || d1.error || "").slice(0, 120));

  if (d1.needsConfirmation === true && d1.sourceHeadwear?.has === true) {
    console.log("✓ نجاح كامل: الرسالة ظهرت والكشف عرّف الغطاء");
  } else if (d1.needsConfirmation === true && d1.uncertain === true) {
    console.log("✓ نجاح جزئي: الكشف تعذر لكن الرسالة ظهرت (failed-closed يعمل)");
    process.exitCode = 2;
  } else {
    console.log("✗ فشل: لا needsConfirmation");
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error("ERR:", e.message); process.exitCode = 1; });
