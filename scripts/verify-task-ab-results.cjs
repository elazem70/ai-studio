/**
 * verify-task-ab-results.cjs — تحقق مستقل من نتائج مهمة gs-1795021231342-7v5ggl:
 *   المهمة A: كل نتيجة تحقق المطلوب (نزع حجاب + شعر ظاهر) + لا نسخ متطابقة.
 *   المهمة B: لون شعر الحجابية (المربع 1) أحمر ناري (fireRed).
 */
const ZAI = require("z-ai-web-dev-sdk").default ?? require("z-ai-web-dev-sdk");
const sharp = require("sharp");

const BASE = "http://localhost:3000";
const URLS = [
  "/results/garment-swap-1795022587277-xpu7ls.png",
  "/results/garment-swap-1795022566500-kaky9v.png",
  "/results/garment-swap-1795022712218-cj3o2u.png",
  "/results/garment-swap-1795022725836-c5st38.png",
];

let failures = 0;
function check(name, ok, extra = "") {
  if (ok) console.log(`  PASS ${name}`);
  else { failures++; console.log(`  FAIL ${name} ${extra}`); }
}

async function withRetry(fn, label, attempts = 6) {
  for (let a = 1; a <= attempts; a++) {
    try { return await fn(); }
    catch (e) {
      const throttled = /429|Too many/i.test(String(e?.message ?? e));
      if (a === attempts || !throttled) throw e;
      console.log(`  wait: 429 on ${label} — ${a * 40}s (attempt ${a}/${attempts})`);
      await new Promise((r) => setTimeout(r, a * 40000));
    }
  }
}

async function verify(url, i) {
  const zai = await ZAI.create();
  const buf = Buffer.from(await (await fetch(`${BASE}${url}`)).arrayBuffer());
  const small = await sharp(buf).resize(896, 896, { fit: "inside" }).jpeg({ quality: 90 }).toBuffer();
  const res = await withRetry(() => zai.chat.completions.createVision({
    messages: [{
      role: "user",
      content: [
        { type: "text", text:
          "This photo may show two women side by side. Answer ONLY strict JSON: " +
          '{"leftWomanHeadwear": true|false, "leftWomanHairVisible": true|false, ' +
          '"leftWomanHairColor": "<black|brown|blonde|gray|red|pink|purple|blue|green|other>", ' +
          '"rightWomanHeadwear": true|false, "rightWomanHairVisible": true|false, ' +
          '"rightWomanHairColor": "<black|brown|blonde|gray|red|pink|purple|blue|green|other>", ' +
          '"twoWomen": true|false, "note": "<short>"} — ' +
          "leftWoman = person on the LEFT half, rightWoman = person on the RIGHT half. " +
          "Headwear means hijab/scarf/cap covering hair. HairColor = DOMINANT HAIR color (not eyebrows, not clothing)." },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${small.toString("base64")}` } },
      ],
    }],
    thinking: { type: "disabled" },
  }), `vision ${i}`);
  const text = res?.choices?.[0]?.message?.content?.trim() ?? "";
  const m = text.match(/\{[\s\S]*\}/);
  const v = m ? JSON.parse(m[0]) : JSON.parse(text);
  console.log(`[${i}] ${JSON.stringify(v)}`);
  check(`[${i}] الحجابية بلا غطاء`, v.leftWomanHeadwear === false, `got ${v.leftWomanHeadwear}`);
  check(`[${i}] شعرها ظاهر`, v.leftWomanHairVisible === true, `got ${v.leftWomanHairVisible}`);
  check(`[${i}] لون شعرها أحمر (المهمة B)`, v.leftWomanHairColor === "red", `got ${v.leftWomanHairColor}`);
  check(`[${i}] السائحة بلا غطاء`, v.rightWomanHeadwear === false, `got ${v.rightWomanHeadwear}`);
}

async function pairDiff(aUrl, bUrl) {
  const load = async (u) => {
    const buf = Buffer.from(await (await fetch(`${BASE}${u}`)).arrayBuffer());
    return sharp(buf).rotate().removeAlpha().resize(256, 256, { fit: "fill" }).raw().toBuffer();
  };
  const [a, b] = await Promise.all([load(aUrl), load(bUrl)]);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

async function main() {
  console.log(`VLM verification of ${URLS.length} results:`);
  for (let i = 0; i < URLS.length; i++) await verify(URLS[i], i + 1);

  console.log(`\npairwise pixel diff (near-0 = identical copy):`);
  let identical = 0, pairs = 0;
  for (let i = 0; i < URLS.length; i++) {
    for (let k = i + 1; k < URLS.length; k++) {
      const d = await pairDiff(URLS[i], URLS[k]);
      pairs++;
      if (d < 1.0) identical++;
      console.log(`  [${i + 1} vs ${k + 1}] meanDiff=${d.toFixed(2)} ${d < 1.0 ? "IDENTICAL!" : "distinct"}`);
    }
  }
  check("لا نسخ متطابقة بين النتائج", identical === 0, `${identical}/${pairs} identical`);
  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} check(s) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
