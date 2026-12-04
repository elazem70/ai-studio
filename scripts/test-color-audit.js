/* اختبار الفحص اللوني الحتمي v2 — يطابق منطق route.ts الجديد:
   إعادة كشف الأشخاص على صورة النتيجة + قصّ التداخل الأفقي للصناديق. */
const path = require("path");
const fs = require("fs");
const wasm = require(path.join(process.cwd(), "node_modules/sharp"));

const SRC = "/home/z/my-project/data/uploads/mx94aw1g-34b3466147e6.jpg";
const RES_A = "/home/z/my-project/data/results/garment-swap-1796397090911-vzlexk.png";
const RES_B = "/home/z/my-project/data/results/garment-swap-1796397106355-0eor0j.png";

function rgbToColorFamily(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d <= 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.13) return l < 0.16 ? "black" : l > 0.86 ? "white" : "gray";
  let h;
  if (max === rn) h = 60 * (((gn - bn) / d) % 6);
  else if (max === gn) h = 60 * ((bn - rn) / d + 2);
  else h = 60 * ((rn - gn) / d + 4);
  if (h < 0) h += 360;
  if (l < 0.32 && h >= 14 && h <= 52) return "brown";
  if (l >= 0.55 && (h >= 315 || h < 18)) return "pink";
  if (h >= 340 || h < 16) return "red";
  if (h < 46) return "orange";
  if (h < 68) return "yellow";
  if (h < 160) return "green";
  if (h < 196) return "cyan";
  if (h < 252) return "blue";
  if (h < 290) return "purple";
  if (h < 315) return "magenta";
  return "pink";
}

async function detectPersonsDataUrl(file) {
  const b64 = fs.readFileSync(file).toString("base64");
  const ext = file.endsWith(".png") ? "png" : "jpeg";
  const res = await fetch("http://localhost:3030/detect-persons", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: `data:image/${ext};base64,${b64}` }),
  }).then(r => r.json());
  return res.persons || [];
}

function clipOverlappingBoxes(persons) {
  const sorted = [...persons].sort(
    (a, b) => (a.bbox[0] + a.bbox[2]) / 2 - (b.bbox[0] + b.bbox[2]) / 2
  );
  const out = sorted.map(p => ({ ...p, bbox: [...p.bbox] }));
  for (let i = 0; i < out.length - 1; i++) {
    const a = out[i], b = out[i + 1];
    const mid = ((a.bbox[0] + a.bbox[2]) / 2 + (b.bbox[0] + b.bbox[2]) / 2) / 2;
    if (a.bbox[2] > mid) a.bbox[2] = mid;
    if (b.bbox[0] < mid) b.bbox[0] = mid;
  }
  return out;
}

async function hueHistRegion(file, bbox) {
  const img = wasm(file);
  const meta = await img.metadata();
  const W = meta.width, H = meta.height;
  const [nx1, ny1, nx2, ny2] = bbox;
  const x1 = Math.max(0, Math.floor(Math.min(nx1, nx2) * W));
  const x2 = Math.min(W, Math.ceil(Math.max(nx1, nx2) * W));
  const y1 = Math.max(0, Math.floor((ny1 + 0.30 * (ny2 - ny1)) * H));
  const y2 = Math.min(H, Math.ceil((ny1 + 0.72 * (ny2 - ny1)) * H));
  const { data } = await img.clone()
    .extract({ left: x1, top: y1, width: x2 - x1, height: y2 - y1 })
    .resize(56, 56, { fit: "fill" })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const hist = {};
  const px = data.length / 4;
  for (let i = 0; i < px; i++) {
    if (data[i * 4 + 3] < 40) continue;
    const fam = rgbToColorFamily(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    hist[fam] = (hist[fam] || 0) + 1;
  }
  const total = Object.values(hist).reduce((a, b) => a + b, 0);
  if (!total) return null;
  for (const k of Object.keys(hist)) hist[k] = hist[k] / total;
  return hist;
}

function histOverlap(a, b) { let s = 0; for (const k of Object.keys(a)) s += Math.min(a[k], b[k] || 0); return s; }
function topFamilies(h, n = 2) { return Object.entries(h).sort((x, y) => y[1] - x[1]).slice(0, n).map(([fam, share]) => ({ fam, share })); }

async function audit(baseline, resultFile, srcPersons, refHists) {
  const preBoxes = clipOverlappingBoxes(srcPersons);
  const detected = await detectPersonsDataUrl(resultFile);
  const postBoxes = detected.length === srcPersons.length ? clipOverlappingBoxes(detected) : [];
  console.log(`  re-detected on result: ${detected.length} person(s)${postBoxes.length ? " (usable)" : " → fallback to source boxes"}`);
  const flags = [];
  for (let i = 0; i < srcPersons.length; i++) {
    const preBox = preBoxes[i]?.bbox;
    const postBox = postBoxes[i]?.bbox || preBox;
    const pre = await hueHistRegion(baseline, preBox);
    const post = await hueHistRegion(resultFile, postBox);
    if (!pre || !post) { flags.push({ i, detail: "unmeasured" }); continue; }
    const overlap = histOverlap(pre, post);
    const stillOriginal = overlap >= 0.68;
    const refTop = topFamilies(refHists[i], 2);
    const trackable = refTop.filter(t => !["black", "gray", "white"].includes(t.fam));
    const missingRef = trackable.length > 0 && Math.max(...trackable.map(t => post[t.fam] || 0)) < 0.10;
    let foreignRef = null;
    const refFams = new Set(refTop.map(t => t.fam));
    for (let oi = 0; oi < refHists.length; oi++) {
      if (oi === i) continue;
      const ofam = topFamilies(refHists[oi], 1)[0];
      if (refFams.has(ofam.fam)) continue;
      const preShare = pre[ofam.fam] || 0, postShare = post[ofam.fam] || 0;
      if (postShare >= 0.12 && postShare - preShare >= 0.08) foreignRef = `P${oi} (${ofam.fam} ${(postShare * 100).toFixed(0)}% was ${(preShare * 100).toFixed(0)}%)`;
    }
    flags.push({
      i, overlap: (overlap * 100).toFixed(0) + "%", stillOriginal, missingRef, foreignRef,
      postTop: topFamilies(post, 5).map(t => `${t.fam} ${(t.share * 100).toFixed(0)}%`).join(", "),
    });
  }
  return flags;
}

async function main() {
  const srcPersons = await detectPersonsDataUrl(SRC);
  console.log("source persons:", srcPersons.length, srcPersons.map(p => p.bbox.map(v => +v.toFixed(2)).join(",")).join(" | "));
  // مرجع المصغّرة (تقريب بالألوان المعروفة — نفس دالة route تتولد من الرقعة المستخرجة)
  const refHists = [
    { blue: 0.72, white: 0.12, cyan: 0.08, gray: 0.08 },   // P0 → REF 1 أزرق
    { red: 0.62, orange: 0.20, white: 0.10, gray: 0.08 },  // P1 → REF 2 أحمر
  ];
  for (const [name, file] of [["RESULT A (كان: P0 فستان فهد مولّد / P1 مرجع 2 ✓)", RES_A], ["RESULT B (كان: P0 خليط مرجعين / P1 لم يُبدَّل)", RES_B]]) {
    console.log(`\n===== ${name} =====`);
    const flags = await audit(SRC, file, srcPersons, refHists);
    for (const f of flags) {
      const bad = f.stillOriginal || f.missingRef || f.foreignRef;
      console.log(`P${f.i}: overlap=${f.overlap} stillOriginal=${f.stillOriginal} missingRef=${f.missingRef} foreignRef=${f.foreignRef || "-"} → ${bad ? "🚩 FLAGGED" : "clean"}`);
      console.log(`   post band: ${f.postTop}`);
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
