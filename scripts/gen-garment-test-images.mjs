// Generate two realistic test images (person + garment reference) for the
// garment-swap e2e verification, saving them into data/uploads/.
// Usage: bun scripts/gen-garment-test-images.mjs
import ZAI from "z-ai-web-dev-sdk";
import { promises as fs } from "fs";
import path from "path";

const ROOT = "/home/z/my-project/data/uploads";

async function gen(zai, prompt, outFile) {
  const res = await zai.images.generations.create({ prompt, size: "768x1024" });
  const b64 = res?.data?.[0]?.base64;
  if (!b64 || b64.length < 1000) throw new Error(`no image for ${outFile}`);
  const p = path.join(ROOT, outFile);
  await fs.writeFile(p, Buffer.from(b64, "base64"));
  console.log(`OK ${outFile} bytes=${b64.length}`);
}

const zai = await ZAI.create();
await gen(
  zai,
  "Full-body studio photograph of a woman standing facing the camera, wearing a plain long-sleeve gray sweater and blue jeans, neutral gray studio background, soft even lighting, realistic photography, natural pose with arms relaxed at her sides.",
  "test-person.jpg"
);
await gen(
  zai,
  "E-commerce product photo of a single elegant red dress laid flat on a pure white background, sleeveless knee-length red dress with a round neckline, centered, crisp studio lighting, no model, no person, just the garment.",
  "test-garment.jpg"
);
