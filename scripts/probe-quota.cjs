#!/usr/bin/env node
/** probe-quota.cjs — مسبار تعافي حصة المزوّد: نداء نصي أدنى كل 3 دقائق.
 *  يخرج 0 عند نجاح أول نداء (الحصة عادت)، و1 بعد استنفاد محاولاته. */
const mod = require("/home/z/my-project/node_modules/z-ai-web-dev-sdk");
const ZAI = mod.default ?? mod;
const tries = Number(process.argv[2] || 3);
const gapMs = 3 * 60 * 1000;

(async () => {
  for (let i = 1; i <= tries; i++) {
    try {
      const zai = await ZAI.create();
      const r = await zai.chat.completions.create({
        messages: [{ role: "user", content: "reply with the single word ok" }],
        thinking: { type: "disabled" },
      });
      const ok = /ok/i.test(r?.choices?.[0]?.message?.content ?? "");
      console.log(`[${new Date().toISOString().slice(11, 19)}] محاولة ${i}: الحصة عادت (${ok ? "ok" : "رد غير متوقع لكن النداء نجح"})`);
      process.exit(0);
    } catch (e) {
      const m = String(e?.message ?? e).slice(0, 80);
      console.log(`[${new Date().toISOString().slice(11, 19)}] محاولة ${i}: لا تزال مقيّدة — ${m}`);
      if (i < tries) await new Promise((r) => setTimeout(r, gapMs));
    }
  }
  process.exit(1);
})();
