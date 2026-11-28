/* Decisive test: run /restore-faces on the STUDIO result. If the pipeline
   already restored faces, the output will be nearly identical (MAD ~0-3 in
   face interiors). If not, we'll see a big change => pipeline skipped it. */
const fs = require("fs");
const DIR = "/home/z/my-project/download/face-lock-test";

async function main() {
  const src = "data:image/png;base64," + fs.readFileSync(`${DIR}/source-3people.png`).toString("base64");
  const res = "data:image/png;base64," + fs.readFileSync(`${DIR}/final-result-1.png`).toString("base64");
  const r = await fetch("http://127.0.0.1:3030/restore-faces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: src, result: res, colorMatch: 0.5 }),
    signal: AbortSignal.timeout(180000),
  });
  const d = await r.json();
  console.log(`HTTP ${r.status}`, `sourceFaces=${d.sourceFaces}`, `resultFaces=${d.resultFaces}`, `restored=${d.restored}`);
  if (d.ok) {
    fs.writeFileSync(`${DIR}/final-result-1-recheck.png`, Buffer.from(d.image.slice(d.image.indexOf(",") + 1), "base64"));
    console.log("saved final-result-1-recheck.png");
  }
}
main().catch(e => { console.error(e); process.exit(1); });
