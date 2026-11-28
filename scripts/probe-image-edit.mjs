/**
 * Direct probe of the provider image-edit endpoint.
 * Purpose: capture the RAW error (message/body) that the app classifies as
 * "AI rate limited" — to see if the 429 carries a retry-after/reset hint.
 */
import sharp from "sharp";

const ZAI_MOD = await import("z-ai-web-dev-sdk");
const ZAI = ZAI_MOD.default ?? ZAI_MOD;
const zai = await ZAI.create();

// tiny 128x128 white png as input
const buf = await sharp({
  create: { width: 128, height: 128, channels: 3, background: "#ffffff" },
}).png().toBuffer();
const dataUrl = "data:image/png;base64," + buf.toString("base64");

console.log("[probe] calling images.generations.edit …");
const t0 = Date.now();
try {
  const res = await zai.images.generations.edit({
    prompt: "Replace the white background with a light blue background. Keep everything else unchanged.",
    images: [{ url: dataUrl }],
    size: "512x512",
  });
  const b64 = res?.data?.[0]?.base64;
  console.log(`[probe] OK in ${((Date.now() - t0) / 1000).toFixed(1)}s — result bytes: ${b64 ? b64.length : 0}`);
} catch (e) {
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[probe] ERROR after ${secs}s`);
  console.log("[probe] name:", e?.name);
  console.log("[probe] message:", e?.message);
  console.log("[probe] status:", e?.status ?? e?.statusCode ?? e?.response?.status);
  const body = e?.response?.data ?? e?.body ?? e?.details;
  console.log("[probe] body:", typeof body === "object" ? JSON.stringify(body).slice(0, 1500) : String(body).slice(0, 1500));
  console.log("[probe] full-json:", JSON.stringify(e, Object.getOwnPropertyNames(e)).slice(0, 2000));
  process.exit(2); // النتيجة للبوابة: رمز 2 = المزوّد مقيّد (لا إطلاق)
}
process.exit(0);
