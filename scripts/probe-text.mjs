/** Probe the text VLM endpoint for comparison with the image-edit 429. */
const ZAI_MOD = await import("z-ai-web-dev-sdk");
const ZAI = ZAI_MOD.default ?? ZAI_MOD;
const zai = await ZAI.create();

const t0 = Date.now();
try {
  const res = await zai.chat.completions.create({
    messages: [{ role: "user", content: "Reply with exactly one word: ok" }],
  });
  console.log(`[probe-text] OK in ${((Date.now() - t0) / 1000).toFixed(1)}s — reply:`, res?.choices?.[0]?.message?.content?.slice(0, 50));
} catch (e) {
  console.log(`[probe-text] ERROR after ${((Date.now() - t0) / 1000).toFixed(1)}s:`, e?.message?.slice(0, 300));
}
