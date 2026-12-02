/**
 * gen-headwear-test.mjs — توليد صورة مصدر بحجاب + مرجع بلا غطاء رأس
 * لاختبار سؤال غطاء الرأس الحقيقي (طلب المالك 2026-11-15).
 */
const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
const fs = require("fs");

async function gen(zai, prompt, out) {
  const res = await zai.images.generations.create({
    prompt,
    size: "768x1344",
  });
  const b64 = res?.data?.[0]?.base64;
  if (!b64) throw new Error("no image: " + out);
  fs.writeFileSync(`/home/z/my-project/data/uploads/${out}`, Buffer.from(b64, "base64"));
  console.log(`saved: ${out} ${Math.round(b64.length * 0.75 / 1024)}KB`);
}

async function main() {
  const zai = await ZAI.create();
  await gen(
    zai,
    "Realistic photo of a woman wearing a navy blue hijab (headscarf fully covering her hair) and a gray sweater, standing in a living room, natural lighting, sharp focus, single person only, full upper body visible",
    "test-hijabi-source.jpg"
  );
  await gen(
    zai,
    "Realistic fashion catalog photo of a red elegant long-sleeve midi dress worn by a woman with fully visible long dark hair, no hat, no headscarf, studio background, natural lighting, single person only",
    "test-no-cover-ref.jpg"
  );
}
main().catch((e) => { console.error(e.message); process.exit(1); });
