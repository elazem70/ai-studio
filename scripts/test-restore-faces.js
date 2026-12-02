/* Test /restore-faces: generate edited image (faces changed), restore, compare. */
const fs = require("fs");
const path = require("path");

const DIR = "/home/z/my-project/download/face-lock-test";
const SERVICE = "http://127.0.0.1:3030";

async function main() {
  const ZAI = (await import("z-ai-web-dev-sdk")).default;
  const zai = await ZAI.create();

  const srcPath = path.join(DIR, "source-3people.png");
  const srcB64 = fs.readFileSync(srcPath).toString("base64");
  const srcUrl = `data:image/png;base64,${srcB64}`;

  // 1) Simulate the buggy AI clothing edit (same call the studio makes)
  console.log("[1] AI edit (clothing change)…");
  const editPrompt =
    "Professional fashion photography virtual try-on. Change the outfits of ALL three people to matching red knitted sweaters. " +
    "Keep the exact face, facial features, and expression unchanged. Keep the same hair, background, pose. " +
    "RESULT: photorealistic fashion editorial photograph.";
  const editRes = await zai.images.generations.edit({
    prompt: editPrompt,
    images: [{ url: srcUrl }],
    size: "1024x1024",
  });
  const editedB64 = editRes?.data?.[0]?.base64;
  if (!editedB64) throw new Error("edit returned nothing");
  const editedPath = path.join(DIR, "edited-no-lock.png");
  fs.writeFileSync(editedPath, Buffer.from(editedB64, "base64"));
  console.log("    saved edited-no-lock.png");

  // 2) Restore faces via the new service endpoint
  console.log("[2] /restore-faces …");
  const t0 = Date.now();
  const r = await fetch(`${SERVICE}/restore-faces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: srcUrl, result: `data:image/png;base64,${editedB64}`, colorMatch: 0.5 }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await r.json().catch(() => null);
  console.log(`    HTTP ${r.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (!r.ok || !data?.ok) {
    console.error("restore failed:", JSON.stringify(data).slice(0, 500));
    process.exit(1);
  }
  console.log(`    sourceFaces=${data.sourceFaces} resultFaces=${data.resultFaces} restored=${data.restored}`);
  console.log("    matches:", JSON.stringify(data.matches));
  const imgB64 = data.image.slice(data.image.indexOf(",") + 1);
  fs.writeFileSync(path.join(DIR, "restored.png"), Buffer.from(imgB64, "base64"));
  console.log("    saved restored.png");
  console.log("DONE");
}

main().catch((e) => { console.error(e); process.exit(1); });
