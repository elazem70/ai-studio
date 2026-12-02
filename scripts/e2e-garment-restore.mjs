// REAL end-to-end garment swap test — mirrors the owner's UI flow exactly:
//   source = 2-women photo, ref1 = red bikini, ref2 = blue bikini
//   mapping: person 0 -> ref 0, person 1 -> ref 1, numResults = 1
// Launches the async job on the live server, polls it, saves the result.
import { writeFileSync } from "fs";

const BASE = "http://localhost:3000";
const SOURCE = "/uploads/mwnysqux-984458a04891.jpg"; // 2 women (yellow + pink scarves)
const REF1 = "/uploads/mwnytims-6dcb64e0d175.jpg";   // red bikini
const REF2 = "/uploads/mwnyt7kq-9c9fe175c348.jpg";   // blue bikini

const post = await fetch(`${BASE}/api/images/garment-swap`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    sourcePath: SOURCE,
    garmentPaths: [REF1, REF2],
    mappings: [
      { sourceIndex: 0, refIndex: 0, refImage: 0 },
      { sourceIndex: 1, refIndex: 1, refImage: 1 },
    ],
    numResults: 1,
    async: true,
  }),
});
const start = await post.json().catch(() => ({}));
console.log("POST:", post.status, JSON.stringify(start));
if (!start?.jobId) process.exit(1);

const t0 = Date.now();
let job = null;
while (Date.now() - t0 < 11 * 60 * 1000) {
  await new Promise((r) => setTimeout(r, 5000));
  const r = await fetch(`${BASE}/api/images/garment-swap?jobId=${encodeURIComponent(start.jobId)}`);
  job = await r.json();
  if (job.status === "done" || job.status === "error") break;
  process.stdout.write(`  [${Math.round((Date.now() - t0) / 1000)}s] ${job.status} ${Math.round(job.percent ?? 0)}% ${job.stageLabelEn || job.stageLabelAr || ""}\n`);
}
console.log();
if (job?.status !== "done") {
  console.log("FINAL:", JSON.stringify(job).slice(0, 500));
  process.exit(1);
}
const results = job.results || [];
console.log(`DONE in ${Math.round((Date.now() - t0) / 1000)}s — results: ${results.length}`);
for (const r of results) console.log(`  - ${r.url} (${r.width}x${r.height}, method=${r.method})`);
console.log("APPLIED:", JSON.stringify((job.result ?? {}).applied ?? job.applied ?? []));
const url = results[0]?.url ?? job.result?.url;
if (url) {
  const file = String(url).replace(/^.*\/results\//, "");
  const res = await fetch(`${BASE}/results/${encodeURIComponent(file)}`);
  if (res.ok) {
    const buf = Buffer.from(await res.arrayBuffer());
    writeFileSync("/tmp/e2e-result.png", buf);
    console.log(`SAVED /tmp/e2e-result.png (${Math.round(buf.length / 1024)}KB)`);
  } else {
    console.log("RESULT FETCH FAILED:", res.status, url);
  }
}
console.log(results.length === 1 ? "E2E PASS" : "E2E FAIL (wrong result count)");
