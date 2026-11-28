import sharp from "sharp";
import { readForDetect } from "./detect-image";
import { getGatewayZai, isSustainedThrottle } from "./ai-gateway";

/**
 * headwear.ts — كشف غطاء الرأس وقاعدة السؤال داخل التطبيق (طلب المالك
 * 2026-11-15): إذا كانت صورة المصدر عليها غطاء رأس (حجاب/طاقية/كاب/شماغ…
 * والخ) والمرجع بلا غطاء، تسأل التطبيق «هل تريد الاحتفاظ بغطاء الرأس؟ نعم/لا»
 * — نعم = النتيجة بنفس الغطاء حرفيًا، لا = النتيجة بلا غطاء ويظهر الشعر
 * الطبيعي. القاعدة معمّمة على كل الخدمات التوليدية التي تغيّر مظهر الشخص.
 *
 * الإصلاح 2026-11-15 (بلاغ المالك «طلب نزع غطاء الرأس لا يعمل في الصور
 * متعددة الأشخاص والمراجع المتعددة»):
 *  - الفحص الكامل للصورة صار بصيغة الجمع: يكفي أن يرتدي شخص واحد غطاءً
 *    ليعود has=true — كان السؤال بصيغة المفرد فيعود إجابة خاطئة عند
 *    تعدد الأشخاص (مُغطّى بلا غطاء + مُغطّى بغطاء).
 *  - كشف جديد لكل شخص على حدة detectHeadwearPerson: يقصّ منطقة رأس الشخص
 *    المربوط (من صندوق رصد الشخص) ويفحصها وحدها — هذا هو المعتمد في
 *    تبديل الملابس متعدد الأشخاص/المراجع حيث كل ربط شخص↔شخص.
 *
 * الكشف عبر VLM (createVision) على نسخة مصغّرة سريعة، مع ذاكرة مؤقتة
 * لكل مسار ملف (TTL 30 دقيقة) حتى لا يتكرر كلفة الاستدعاء على نفس الصورة.
 */

export type HeadwearCheck = {
  has: boolean;
  type: string;
  /** تعذر الفحص الآلي (خنق/انقطاع استُنفدت محاولاته) — الإصلاح الجذري
   *  2026-11-16 (بلاغ المالك المتكرر «الرسالة تختفي»): بدل الفشل الصامت
   *  failed-open الذي يُسقط السؤال نهائيًا، نعلم النداء بأن الفحص لم يتم
   *  فيظل السؤال يظهر دائمًا بصيغة شرطية. */
  uncertain?: boolean;
};

const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 400;
const cache = new Map<string, { at: number; value: HeadwearCheck }>();

/** عميل VLM عبر البوابة المركزية (توافقية + تهدئة 429 مشتركة + شفاء مصادقة
 *  داخل ai-gateway — لا نكرر منطق الشفاء هنا بعد الآن). */
async function getZai(): Promise<any> {
  return getGatewayZai();
}

function cacheGet(key: string): HeadwearCheck | null {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  if (hit) cache.delete(key);
  return null;
}
function cacheSet(key: string, value: HeadwearCheck) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

/** برومبت الفحص — صيغة مفرد (قصاصة رأس شخص واحد) أو جمع (صورة كاملة). */
function checkPrompt(plural: boolean): string {
  const who = plural
    ? "Look at ALL the people in this photo. Is ANY ONE of them wearing or having anything covering their HEAD or HAIR"
    : "Look at the person in this photo. Is anything worn or covering their HEAD or HAIR";
  const rule = plural
    ? "Answer true if AT LEAST ONE person wears a head covering; answer false ONLY if NO person has any head covering (every head bare with visible natural hair).\n" +
      "A bare head with visible natural hair = NO headwear. Glasses, earrings, or neck scarves that leave hair fully visible do NOT count."
    : "A bare head with visible natural hair = NO headwear. Glasses, earrings, or neck scarves that leave hair fully visible do NOT count.";
  return (
    `${who} — hijab, headscarf, taqiyah/kufi cap, baseball cap, hat, shemagh/keffiyeh, turban, bandana, helmet, medical head cover, hood pulled up, wig, or any similar head covering?\n` +
    `${rule}\n` +
    'Answer ONLY with strict JSON, nothing else: {"headwear": true|false, "type": "<short english name or empty string>"}'
  );
}

/**
 * تشغيل فحص VLM على أي صورة dataURL مع تخزين اختياري.
 * إصلاح 2026-11-15 (بلاغ «النافذة لا تظهر»): الفشل الآمن كان يلتقط كل خطأ
 * حتى 429 حد الاستخدام — فيختفي السؤال بصمت عند الضغط على الحساب. الآن
 * نعيد المحاولة على 429/انقطاع الشبكة قبل الفشل الآمن (تدرج 15/30/45ث).
 * إصلاح ثانٍ 2026-11-15 (نفس جذر بلاغ «النافذة لا تظهر بتعدد الأشخاص»):
 * عميلة SDK كانت تُخزَّن للأبد — إن أُنشئت داخل نافذة تدوير توكن المنصة
 * (/etc/.z-ai-config يعاد كتابته دوريًا) تبقى بلا X-Token وتفشل كل نداء
 * لاحق بـ 401 «missing X-Token header» فشلًا مفتوحًا صامتًا — فتختفي نافذة
 * تأكيد نزع الغطاء نهائيًا في الصور متعددة الأشخاص. الآن عند أي خطأ
 * مصادقة نُسقط العميلة وننشئ واحدة جديدة (قراءة config حديثة) ونعيد
 * نفس الدرجة (بحد 2 مرات) — نفس نمط AUTH SELF-HEAL في garment-swap.
 */
// الأداء (بلاغ «المعالجة بطيئة جدًا» 2026-11-16): السلم كان ٥ درجات (~5.5 د)
// — عند خنق المزوّد ينتظر السؤال دقائق قبل الظهور بينما التوليد نفسه سيُخنق
// بعده أصلًا. البوابة المركزية (ai-gateway) تتكفل الآن بالخنق داخليًا بتهدئة
// مشتركة قصيرة، فأصبح هذا السلم احتياطًا أخيرًا فقط: درجتان (~12ث) ثم
// uncertain=true فتظهر الرسالة فورًا بصيغة شرطية بدل انتظار دقائق.
const HW_RETRY_WAITS = [3_000, 5_000];
const RETRYABLE = /429|too many requests|rate.?limit|timeout|etimedout|econnreset|network|socket hang up|fetch failed/i;

async function checkDataUrl(dataUrl: string, plural: boolean, cacheKey?: string): Promise<HeadwearCheck> {
  if (cacheKey) {
    const hit = cacheGet(cacheKey);
    if (hit) return hit;
  }
  const call = async (): Promise<any> => {
    const zai = await getZai();
    return zai.chat.completions.createVision({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: checkPrompt(plural) },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      thinking: { type: "disabled" },
    } as any);
  };

  let lastErr: unknown = null;
  let authRetries = 0;
  for (let attempt = 0; attempt <= HW_RETRY_WAITS.length; attempt++) {
    try {
      const res = await call();
      const text: string = res?.choices?.[0]?.message?.content?.trim() ?? "";
      const m = text.match(/\{[\s\S]*\}/);
      let parsed: any = null;
      if (m) {
        try { parsed = JSON.parse(m[0]); } catch { /* fallthrough */ }
      }
      if (!parsed) {
        // fallback: نعم/لا في النص
        const yes = /\btrue\b|yes|نعم/i.test(text);
        const no = /\bfalse\b|no\b|لا\b/i.test(text);
        parsed = { headwear: yes && !no, type: "" };
      }
      const value: HeadwearCheck = { has: !!parsed.headwear, type: String(parsed.type || "").slice(0, 40) };
      if (cacheKey) cacheSet(cacheKey, value);
      return value;
    } catch (e) {
      lastErr = e;
      const msg = String((e as Error)?.message ?? e ?? "");
      /* تحت خنق مطوّل (حصة مستنفدة — قاطع دارة البوابة مسلّح) أي انتظار
       * عديم الجدوى: النافذة تتجدد بالوقت لا بالمحاولات — نرد uncertain
       * فورًا بدل حرق 3+5ث × كل كشف × كل ربط (بلاغ «فشل وتأخير»
       * 2026-11-16: مرحلة الكشف وحدها كانت تحرق دقائق قبل فشل المهمة). */
      if (isSustainedThrottle()) {
        console.warn(`[headwear] sustained throttle — skipping detection retries`);
        break;
      }
      // 429/انقطاع → إعادة محاولة قبل الفشل الآمن؛ أخطاء أخرى → فشل فوري
      if (attempt < HW_RETRY_WAITS.length && RETRYABLE.test(msg)) {
        console.warn(`[headwear] detection retryable (${msg.slice(0, 120)}) — retry ${attempt + 1}/${HW_RETRY_WAITS.length} in ${HW_RETRY_WAITS[attempt] / 1000}s`);
        await new Promise((r) => setTimeout(r, HW_RETRY_WAITS[attempt]));
        continue;
      }
      break;
    }
  }
  /* الإصلاح الجذري 2026-11-16 (بلاغ المالك المتكرر «رسالة نزع غطاء الرأس
   * تختفي»): استُنفدت المحاولات (خنق 429 مطوّل/انقطاع) — كان الرد
   * has=false بصمت فيختفي السؤال نهائيًا ثم يبدأ التوليد وحده. الآن
   * نرد uncertain=true: النداءات التي تعتمد على needsHeadwearAsk تُظهر
   * السؤال بصيغة شرطية («إن كان المصدر عليه غطاء…») — الرسالة لا تختفي
   * أبدًا مهما تعطل الكشف. لا نخزّنها في الكاش (النتيجة ليست يقينية). */
  console.warn(`[headwear] detection UNCERTAIN after retries: ${String((lastErr as Error)?.message ?? lastErr ?? "").slice(0, 140)}`);
  return { has: false, type: "", uncertain: true };
}

/**
 * هل يرتدي أي شخص في الصورة غطاء رأس؟ (حجاب، طرحة، طاقية، كاب، قبعة،
 * شماغ، عمامة، باندا/ربطة، خوذة، غطاء طبي…) — يقرأ الملف من القرص مباشرة.
 * صيغة الجمع: تعمل بشكل صحيح مع صور الأشخاص المتعددة (الإصلاح 2026-11-15).
 */
export async function detectHeadwearFile(absPath: string): Promise<HeadwearCheck> {
  return checkDataUrl(await readForDetect(absPath, 896), true, `file:${absPath}`);
}

/**
 * كشف غطاء الرأس لشخص واحد بعينه داخل صورة قد تحوي عدة أشخاص (الإصلاح
 * 2026-11-15): يقصّ منطقة الرأس والكتفين العلويتين من صندوق رصد الشخص
 * (bbox معياري 0..1) ثم يفحص القصاصة وحدها. هذه هي الطريقة المعتمدة في
 * تبديل الملابس متعدد الأشخاص/المراجع — كل ربط يُفحص لشخصه المربوط فقط،
 * فلا تتأثر النتيجة بأشخاص آخرين في الصورة (بمغطّى أو بلا غطاء).
 */
export async function detectHeadwearPerson(
  absPath: string,
  bbox: [number, number, number, number]
): Promise<HeadwearCheck> {
  const [x1, y1, x2, y2] = bbox;
  const key = `person:${absPath}:${x1.toFixed(3)},${y1.toFixed(3)},${x2.toFixed(3)},${y2.toFixed(3)}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  try {
    const buf = await sharp(await (await import("fs/promises")).readFile(absPath), { failOn: "none" })
      .rotate() // EXIF — إحداثيات الرصد على البكسلات المُدارة
      .png()
      .toBuffer();
    const meta = await sharp(buf).metadata();
    const W = meta.width ?? 0;
    const H = meta.height ?? 0;
    if (!W || !H) return { has: false, type: "" };
    // منطقة الرأس: أعلى ~45% من صندوق الشخص مع هامش جانبي علوي 15% —
    // يضمن ظهور الغطاء كاملًا (حجاب يغطي الكتفين أحيانًا) دون جسد بعيد.
    const px1 = Math.max(0, Math.floor((x1 - 0.15 * (x2 - x1)) * W));
    const py1 = Math.max(0, Math.floor((y1 - 0.03 * (y2 - y1)) * H));
    const px2 = Math.min(W, Math.ceil((x2 + 0.15 * (x2 - x1)) * W));
    const py2 = Math.min(H, Math.ceil((y1 + 0.45 * (y2 - y1)) * H));
    const cw = Math.max(16, px2 - px1);
    const ch = Math.max(16, py2 - py1);
    const crop = await sharp(buf)
      .extract({ left: px1, top: py1, width: cw, height: ch })
      .resize(896, 896, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
    return checkDataUrl(`data:image/jpeg;base64,${crop.toString("base64")}`, false, key);
  } catch {
    return { has: false, type: "" };
  }
}

/**
 * هل تنطبق حالة السؤال؟ مبدأ عام:
 * - خدمة بمصدر + مرجع (تبديل ملابس): السؤال فقط إذا المصدر له غطاء
 *   والمرجع بلا غطاء — يعني التوليد سيمسّ منطقة الرأس.
 * - خدمة توليدية من صورة واحدة (تحويل ستايل/عمر): السؤال إذا المصدر له غطاء.
 */
export function needsHeadwearAsk(source: HeadwearCheck, reference?: HeadwearCheck): boolean {
  /* الرسالة لا تختفي أبدًا (إصلاح 2026-11-16): تعذّر فحص المصدر = نسأل
   * أيضًا (صيغة شرطية) — ما لم يكن المرجع مؤكد الغطاء (لن يُمسّ الرأس). */
  if (source.uncertain) {
    if (!reference) return true;
    return !reference.has || reference.uncertain === true;
  }
  if (!source.has) return false;
  if (reference) return !reference.has || reference.uncertain === true;
  return true;
}

/** جملة البرومبت حسب اختيار المالك — تُلحق ببرومبت أي خدمة توليدية. */
export function buildHeadwearClause(keep: boolean): string {
  if (keep) {
    return `

HEAD COVER PRESERVATION (CRITICAL):
- The person wears a head covering (hijab / cap / headwear) in the source photo — it MUST REMAIN in the result EXACTLY as-is
- Same type, same color, same shape, same coverage, same fabric folds — do NOT alter it in any way
- Do NOT reveal ANY hair — hair stays fully covered exactly like the source
- The outfit/style change applies to BODY clothing only, NEVER to the head covering
- Removing or modifying the head covering = FAILED result`;
  }
  return `

HEAD COVER REMOVAL (CRITICAL):
- REMOVE the head covering (hijab / cap / headwear) completely — it must NOT appear anywhere in the result
- Reveal the person's NATURAL HAIR: realistic, full, matching their hairline, natural hair color and texture, naturally falling like an ordinary person with bare hair
- The transition from forehead to hair must look natural and photorealistic
- No cap, hijab, scarf, band, or any headwear may remain in the result
- Keeping any part of the head covering = FAILED result`;
}

/** اسم موقع الشخص بالعربية (للسؤال داخل التطبيق). */
export function personPositionAr(pos: number, total: number): string | null {
  if (total <= 1) return null;
  const names = [
    "الشخص في أقصى اليسار (أول شخص من اليسار)",
    "الشخص الثاني من اليسار",
    "الشخص الثالث من اليسار",
    "الشخص الرابع من اليسار",
    "الشخص الخامس من اليسار",
    "الشخص السادس من اليسار",
  ];
  if (pos === total - 1) return "الشخص في أقصى اليمين (آخر شخص على اليمين)";
  return names[pos] ?? `الشخص رقم ${pos + 1} من اليسار`;
}

/** نص السؤال داخل التطبيق (وليس نافذة متصفح). */
export const HEADWEAR_QUESTION = {
  ar: (srcType: string, hasReference: boolean, refType: string = "") =>
    hasReference
      ? `صورة المصدر عليها غطاء رأس${srcType ? ` (${srcType})` : ""} وصورة المرجع بلا غطاء — هل تريد الاحتفاظ بغطاء الرأس في النتيجة؟`
      : `صورة المصدر عليها غطاء رأس${srcType ? ` (${srcType})` : ""} — هل تريد الاحتفاظ بغطاء الرأس في النتيجة؟`,
  en: (srcType: string, hasReference: boolean, refType: string = "") =>
    hasReference
      ? `The source photo has a head cover${srcType ? ` (${srcType})` : ""} but the reference has none — keep the head cover in the result?`
      : `The source photo has a head cover${srcType ? ` (${srcType})` : ""} — keep the head cover in the result?`,
};

/** رد needsConfirmation الموحّد لكل الخدمات.
 *  إصلاح 2026-11-16: حالة «تعذّر الفحص الآلي» تعيد السؤال بصيغة شرطية
 *  بدل إسقاطه — رسالة غطاء الرأس تظهر دائمًا (طلب المالك الصريح). */
export function headwearConfirmResponse(source: HeadwearCheck, reference?: HeadwearCheck) {
  const uncertain = !!source.uncertain;
  const ar = uncertain
    ? `لم نتمكن من فحص صورة المصدر آليًا لحظة الطلب${reference ? " والمرجع بلا غطاء رأس" : ""}. إن كانت صورة المصدر عليها غطاء رأس (حجاب/كاب/شماغ…)، هل تريد الاحتفاظ به في النتيجة؟ — «نعم» يُبقيه كما هو، و«لا» يزيله ويُظهر الشعر الطبيعي إن وُجد.`
    : HEADWEAR_QUESTION.ar(source.type, !!reference, reference?.type ?? "");
  const en = uncertain
    ? `We could not automatically check the source photo${reference ? " (reference has no head cover)" : ""}. If the source has a head cover (hijab/cap/scarf…), keep it in the result? — Yes keeps it as-is, No removes it and reveals natural hair if present.`
    : HEADWEAR_QUESTION.en(source.type, !!reference, reference?.type ?? "");
  return {
    ok: false,
    needsConfirmation: true,
    uncertain,
    /** وسم الخدمة — الواجهة تعرض منتقي لون الشعر لخدمة تبديل الملابس فقط
     *  (طلب المالك 2026-11-18). */
    service: "garment-swap",
    sourceHeadwear: source,
    referenceHeadwear: reference ?? null,
    questionAr: ar,
    questionEn: en,
  };
}

/* ============================================================================
 * أسئلة الأزواج لكل شخص (الإصلاح 2026-11-15 — الصور متعددة الأشخاص والمراجع
 * المتعددة): السؤال يسمّي الأشخاص المتأثرين بالاسم (الشخص الثاني من اليسار…)
 * بدل إجابة غامضة عن كل الصورة.
 * ========================================================================== */

export type HeadwearPairAsk = {
  /** فهرس الشخص في المصدر (المربع = الفهرس + 1) — يربط قائمة لون الشعر
   *  بالمربع الصحيح (طلب المالك 2026-11-18). */
  sourceIndex: number;
  srcType: string;
  refType: string;
  /** تسمية موقع الشخص في المصدر — "" لصورة الشخص الواحد. */
  srcLabelAr: string;
  srcLabelEn: string;
  /** تسمية المرجع المربوط (صورة المرجع الأولى/الثانية…) — "" إن كان مرجعًا واحدًا. */
  refLabelAr: string;
  refLabelEn: string;
  /** تعذّر فحص غطاء رأس المصدر آليًا — السؤال يظهر بصيغة شرطية (2026-11-16). */
  srcUncertain?: boolean;
};

function pairListAr(pairs: HeadwearPairAsk[]): string {
  return pairs
    .map((p) => {
      const who = p.srcLabelAr || "صورة المصدر";
      const ref = p.refLabelAr ? ` — ${p.refLabelAr}` : "";
      if (p.srcUncertain)
        return `${who} ربما يرتدي غطاء رأس (تعذّر فحصه آليًا)${ref}`;
      return `${who} يرتدي غطاء رأس${p.srcType ? ` (${p.srcType})` : ""}${ref}`;
    })
    .join("؛ ");
}
function pairListEn(pairs: HeadwearPairAsk[]): string {
  return pairs
    .map((p) => {
      const who = p.srcLabelEn || "the source photo";
      const ref = p.refLabelEn ? ` (ref: ${p.refLabelEn})` : "";
      if (p.srcUncertain)
        return `${who} may wear a head cover (auto-check unavailable)${ref}`;
      return `${who} wears a head cover${p.srcType ? ` (${p.srcType})` : ""}${ref}`;
    })
    .join("; ");
}

/** رد needsConfirmation لحالة أزواج متعددة (تبديل الملابس متعدد الأشخاص/المراجع). */
export function headwearPairsConfirmResponse(pairs: HeadwearPairAsk[]) {
  const anyUncertain = pairs.some((p) => p.srcUncertain);
  const ar = anyUncertain
    ? `رصدنا ربطًا قد يمسّ منطقة رأس شخص مغطّى بمرجع بلا غطاء: ${pairListAr(pairs)} — إن كان الغطاء فعلًا على رأسه، هل تريد الاحتفاظ به في النتيجة؟`
    : `رصدنا غطاء رأس مرتبطًا بمرجع بلا غطاء: ${pairListAr(pairs)} — هل تريد الاحتفاظ بغطاء الرأس في النتيجة؟`;
  const en = anyUncertain
    ? `A mapping may touch the head area of a possibly covered person: ${pairListEn(pairs)} — if it is indeed covered, keep the head cover in the result?`
    : `Head cover(s) mapped to bare-headed reference(s): ${pairListEn(pairs)} — keep the head cover in the result?`;
  return {
    ok: false,
    needsConfirmation: true,
    uncertain: anyUncertain,
    service: "garment-swap",
    pairs,
    sourceHeadwear: { has: true, type: pairs[0]?.srcType ?? "" },
    referenceHeadwear: { has: false, type: pairs[0]?.refType ?? "" },
    questionAr: ar,
    questionEn: en,
  };
}
