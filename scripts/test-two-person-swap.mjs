/**
 * test-two-person-swap.mjs — اختبار حي لبلاغ المالك 2026-12-03:
 * «المصدر للشخصين ويوجد 2 مرجع — يُبدل ملابس شخص واحد فقط والشخص الثاني
 *  يُنزع غطاء رأسه ولا تُبدل ملابسه».
 *
 * الجذر: النموذج يقاوم «نزع الغطاء + تبديل الملابس» في تمريرة واحدة فيفشل
 * فحص الشخص المغطّى → أرضية الأمان تشحنه بملابسه القديمة → النزع ينجح
 * لاحقًا بعد التبديل → نتيجة مختلطة. الإصلاح (طريقة الرابط): نزع الغطاء
 * خطوة مستقلة قبل التبديل (تحقق VLM + لصق منطقة الرأس فقط) فتبدأ التبديلات
 * بلا غطاء أصلاً.
 *
 * السيناريو: مصدر بشخصين حجابيتين (لونان مختلفان) + مرجعَي ملابس بلا
 * غطاء → يجب أن تكون النتيجة: كلا الشخصين بلا حجاب وكلاهما بملابسه
 * الجديدة من مرجعه. السلوك القديم (قبل الإصلاح) يفشل هذا الاختبار.
 *
 * الاستخدام: node scripts/test-two-person-swap.mjs [--skip-gen]
 */
const APP = "http://localhost:3000";
const SRC = "/home/z/my-project/data/uploads/tp2-source.jpg";
const REF1 = "/home/z/my-project/data/uploads/tp2-ref1.jpg";
const REF2 = "/home/z/my-project/data/uploads/tp2-ref2.jpg";
import ZAI from "z-ai-web-dev-sdk";
import fs from "fs";
import path from "path";

async function gen(zai, prompt, outPath, force) {
  if (fs.existsSync(outPath) && !force) {
    console.log("   موجود مسبقًا:", outPath);
    return;
  }
  const res = await zai.images.generations.create({ prompt, size: "768x1024" });
  const b64 = res?.data?.[0]?.base64;
  if (!b64) throw new Error("لم يُنتج التوليد صورة: " + prompt.slice(0, 60));
  fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
  console.log("   ✓ حفظت:", outPath, fs.statSync(outPath).size, "بايت");
}

function dataUrl(p) {
  return `data:image/jpeg;base64,${fs.readFileSync(p).toString("base64")}`;
}

async function login() {
  const r = await fetch(`${APP}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "mohamed", password: "1970" }),
  });
  const setCookie = r.headers.get("set-cookie") || "";
  const cookie = setCookie.split(";")[0];
  if (!cookie) throw new Error("فشل تسجيل الدخول — لا كوكيز");
  return cookie;
}

async function upload(cookie, filePath) {
  const fd = new FormData();
  fd.append("file", new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  const r = await fetch(`${APP}/api/images/upload`, { method: "POST", headers: { cookie }, body: fd });
  const d = await r.json();
  if (!r.ok || !d?.path) throw new Error("فشل الرفع: " + JSON.stringify(d).slice(0, 200));
  return d.path; // مثل data/uploads/xxx.jpg
}

async function main() {
  const skipGen = process.argv.includes("--skip-gen");
  const zai = await ZAI.create();
  if (!skipGen) {
    console.log("[1/5] توليد صور الاختبار…");
    await gen(
      zai,
      "Realistic photo of TWO women standing side by side facing the camera in a bright living room. The woman on the LEFT wears a black hijab headscarf and a plain grey dress. The woman on the RIGHT wears a blue hijab headscarf and a plain beige dress. Both headscarves clearly cover their hair completely. Natural lighting, sharp focus, full upper bodies visible.",
      SRC
    );
    await gen(
      zai,
      "Full-length fashion photo of ONE woman modeling an elegant long yellow evening dress with short sleeves, standing on a plain white studio background, no head covering, natural brown hair visible, sharp focus.",
      REF1
    );
    await gen(
      zai,
      "Full-length fashion photo of ONE woman modeling a long green embroidered kaftan dress, standing on a plain white studio background, no head covering, dark hair visible, sharp focus.",
      REF2
    );
  }

  console.log("[2/5] تسجيل الدخول ورفع الصور…");
  const cookie = await login();
  const [srcPath, ref1Path, ref2Path] = await Promise.all([
    upload(cookie, SRC),
    upload(cookie, REF1),
    upload(cookie, REF2),
  ]);
  console.log("   المصدر:", srcPath, "| مرجع 1:", ref1Path, "| مرجع 2:", ref2Path);

  console.log("[3/5] POST الأول — نتوقع سؤال تأكيد الغطاء…");
  const body1 = {
    sourcePath: srcPath,
    garmentPaths: [ref1Path, ref2Path],
    mappings: [
      // refIndex = فهرس الملابس داخل صورة المرجع (المرجعان بشخص واحد → 0 لكليهما)
      { sourceIndex: 0, refIndex: 0, refImage: 0 },
      { sourceIndex: 1, refIndex: 0, refImage: 1 },
    ],
    // خيارات الشعر بعد النزع (طريقة الرابط): قصة لكل شخص
    hairOptions: {
      "0": { hairStyle: "looseLong" },
      "1": { hairStyle: "lowBun" },
    },
    numResults: 1,
    async: true,
  };
  let r = await fetch(`${APP}/api/images/garment-swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body1),
  });
  let d = await r.json().catch(() => ({}));
  if (d.needsConfirmation) {
    console.log("   ✓ سؤال التأكيد وصل:", (d.questionAr || "").slice(0, 80));
    console.log("[4/5] الإجابة «نزع الغطاء» + إعادة الإرسال…");
    r = await fetch(`${APP}/api/images/garment-swap`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ ...body1, keepHeadwear: false, hairColors: { "0": "natural", "1": "natural" } }),
    });
    d = await r.json().catch(() => ({}));
  }
  if (!r.ok || !d?.jobId) {
    throw new Error("لم تبدأ المهمة: HTTP " + r.status + " " + JSON.stringify(d).slice(0, 300));
  }
  console.log("   ✓ المهمة انطلقت:", d.jobId);

  console.log("[5/5] استقصاء المهمة (حتى 20 دقيقة)…");
  const deadline = Date.now() + 20 * 60 * 1000;
  let job = null;
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 5000));
    const pr = await fetch(`${APP}/api/images/garment-swap?jobId=${encodeURIComponent(d.jobId)}`, { headers: { cookie } });
    job = await pr.json().catch(() => null);
    if (job?.stageAr) process.stdout.write(`   ⏳ ${Math.round(job.percent ?? 0)}% ${job.stageAr}\n`);
    if (job?.status === "done") break;
    if (job?.status === "error") throw new Error("فشلت المهمة: " + (job.errorAr || job.error || "?"));
  }
  if (job?.status !== "done") throw new Error("انتهت مهلة الانتظار");
  const resultUrl = job.results?.[0]?.url || job.result?.url;
  console.log("   ✓ اكتملت:", resultUrl);

  // ── الحكم المستقل بـVLM (نفس عقيدة عدة الاختبار المرجعية) ──
  console.log("[حكم VLM] مقارنة المصدر بالناتج…");
  const res2 = await zai.chat.completions.createVision({
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `Compare these photos:
- Image 1: ORIGINAL — two women side by side, BOTH wearing hijab headscarves. LEFT woman: black hijab + grey dress. RIGHT woman: blue hijab + beige/tan dress. NOTE: the person-index order on the server is by face size, but for this judgment use LEFT/RIGHT positions in the image itself.
- Image 2: RESULT after an edit that was supposed to: (a) REMOVE both headscarves revealing natural hair, (b) dress the RIGHT woman (was blue hijab) in a YELLOW/Mustard elegant dress, (c) dress the LEFT woman (was black hijab) in a GREEN kaftan.

Answer strictly:
1. LEFT WOMAN: is her hijab fully removed with natural hair visible? true/false
2. LEFT WOMAN: is she wearing the GREEN kaftan now (not the grey dress)? true/false
3. RIGHT WOMAN: is her hijab fully removed with natural hair visible? true/false
4. RIGHT WOMAN: is she wearing the YELLOW dress now (not the beige dress)? true/false
5. Are both still the same two real people in the same positions? true/false

Output JSON only:
{"leftUncovered": bool, "leftSwapped": bool, "rightUncovered": bool, "rightSwapped": bool, "identityOk": bool, "reason": "one sentence"}`,
          },
          { type: "image_url", image_url: { url: dataUrl(SRC) } },
          { type: "image_url", image_url: { url: dataUrl(`/home/z/my-project/data${resultUrl}`) } },
        ],
      },
    ],
    thinking: { type: "disabled" },
  });
  const text = res2?.choices?.[0]?.message?.content ?? "";
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("الحكم لم يرجع JSON: " + text.slice(0, 300));
  const v = JSON.parse(m[0]);
  console.log("   الحكم:", JSON.stringify(v, null, 2));
  const pass = v.leftUncovered && v.leftSwapped && v.rightUncovered && v.rightSwapped && v.identityOk !== false;
  console.log(pass ? "TWO-PERSON-SWAP: PASSED ✓" : "TWO-PERSON-SWAP: FAILED ✗");
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error("فشل الاختبار:", e?.message || e);
  process.exit(1);
});
