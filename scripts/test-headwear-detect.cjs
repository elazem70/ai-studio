/**
 * test-headwear-detect.mjs — اختبار مباشر لدالة كشف غطاء الرأس
 * عبر نفس مسار الخادم: يستدعي نقطة فحص مستقلة? لا — يعيد تنفيذ نفس
 * منطق src/lib/headwear.ts محليًا لمعرفة ماذا يرجع الكشف.
 */
const fs = require("fs");
const path = require("path");

async function main() {
  const mod = await import("/home/z/my-project/.next/standalone/node_modules/next/dist/compiled/... /noop.js").catch(() => null);
  const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
  const zai = await ZAI.create();

  const files = [
    "/home/z/my-project/data/uploads/test-hijabi-source.jpg",
    "/home/z/my-project/data/uploads/test-no-cover-ref.jpg",
  ];
  for (const f of files) {
    const buf = fs.readFileSync(f);
    const dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
    const res = await zai.chat.completions.createVision({
      messages: [{
        role: "user",
        content: [
          { type: "text", text: 'Is anything covering the person\'s head or hair (hijab, cap, scarf, hat)? Bare head with visible hair = NO. Answer ONLY strict JSON: {"headwear": true|false, "type": "<name or empty>"}' },
          { type: "image_url", image_url: { url: dataUrl } },
        ],
      }],
      thinking: { type: "disabled" },
    });
    console.log(path.basename(f), "→", res?.choices?.[0]?.message?.content?.trim()?.slice(0, 120));
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });
