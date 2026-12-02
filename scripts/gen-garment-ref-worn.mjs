// Regenerate the garment reference as a model WEARING the dress (matches
// the owner's real usage — the pipeline requires a detectable person).
// Usage: bun scripts/gen-garment-ref-worn.mjs
import ZAI from "z-ai-web-dev-sdk";
import { promises as fs } from "fs";

const zai = await ZAI.create();
const res = await zai.images.generations.create({
  prompt:
    "Full-body studio photograph of a woman standing facing the camera wearing an elegant sleeveless knee-length red dress with a round neckline, plain light-gray studio background, soft even lighting, realistic photography.",
  size: "768x1024",
});
const b64 = res?.data?.[0]?.base64;
if (!b64 || b64.length < 1000) throw new Error("no image");
await fs.writeFile("/home/z/my-project/data/uploads/test-garment.jpg", Buffer.from(b64, "base64"));
console.log(`OK test-garment.jpg bytes=${b64.length}`);
