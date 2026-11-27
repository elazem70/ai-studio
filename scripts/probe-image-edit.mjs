// Minimal single-call probe for the cloud image-edit endpoint.
// Usage: bun scripts/probe-image-edit.mjs
import ZAI from "z-ai-web-dev-sdk";
import sharp from "sharp";

const tiny = await sharp({
  create: { width: 64, height: 64, channels: 3, background: { r: 40, g: 80, b: 160 } },
})
  .png()
  .toBuffer();

try {
  const zai = await ZAI.create();
  const res = await zai.images.generations.edit({
    prompt: "Change the blue background to plain white. Keep everything else identical.",
    images: [{ url: `data:image/png;base64,${tiny.toString("base64")}` }],
    size: "512x512",
  });
  const b64 = res?.data?.[0]?.base64;
  console.log(b64 && b64.length > 100 ? `EDIT_OK bytes=${b64.length}` : "EDIT_EMPTY");
} catch (e) {
  console.log(`EDIT_FAIL ${String(e?.message ?? e).slice(0, 140)}`);
}
