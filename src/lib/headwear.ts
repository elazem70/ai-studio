import sharp from "sharp";
import { readForDetect } from "./detect-image";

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

export type HeadwearCheck = { has: boolean; type: string };

const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 400;
const cache = new Map<string, { at: number; value: HeadwearCheck }>();

let _zaiClient: any = null;
async function getZai(): Promise<any> {
  if (_zaiClient) return _zaiClient;
  const mod = await import("z-ai-web-dev-sdk");
  const ZAI = (mod as any).default ?? mod;
  _zaiClient = await ZAI.create();
  return _zaiClient;
}

/* AUTH SELF-HEAL — نفس نمط garment-swap (إصلاح 2026-11-11): عميلة أُنشئت
 * داخل نافذة تدوير /etc/.z-ai-config تبقى بلا توكن وتفشل بـ 401 للأبد.
 * عند أي خطأ مصادقة نُسقطها وننشئ واحدة جديدة (قراءة config حديثة). */
async function refreshZaiClient(reason: string): Promise<void> {
  console.warn(`[headwear] refreshing AI client — ${reason}`);
  _zaiClient = null;
  try { await getZai(); } catch { /* يظهر عند النداء التالي */ }
}
function isAuthError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e ?? "");
  return /status "?["']?40[13]|missing X-Token|X-Token header|unauthorized|config(uration)? file not found/i.test(msg);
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
// بعده أصلًا. الآن ٣ درجات (~2 د): ينجو من خنق عابر ولا يعطّل المستخدم.
const HW_RETRY_WAITS = [20_000, 40_000, 60_000];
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
      // خطأ مصادقة (نافذة تدوير توكن المنصة) → إسقاط العميلة المخزّنة وإنشاء
      // واحدة جديدة ثم إعادة نفس الدرجة دون استهلاك سلم 429 (بحد 2 مرات)
      if (authRetries < 2 && isAuthError(e)) {
        authRetries++;
        await refreshZaiClient(`detection: ${msg.slice(0, 140)}`);
        await new Promise((r) => setTimeout(r, 3000));
        attempt--; // إعادة نفس الدرجة
        continue;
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
  // استُنفدت المحاولات → الكشف فشل → لا نحجب الخدمة ولا نسأل (سلوك آمن افتراضي)
  console.warn(`[headwear] detection failed-open after retries: ${String((lastErr as Error)?.message ?? lastErr ?? "").slice(0, 140)}`);
  return { has: false, type: "" };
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
  if (!source.has) return false;
  if (reference) return !reference.has;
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

/** رد needsConfirmation الموحّد لكل الخدمات. */
export function headwearConfirmResponse(source: HeadwearCheck, reference?: HeadwearCheck) {
  return {
    ok: false,
    needsConfirmation: true,
    sourceHeadwear: source,
    referenceHeadwear: reference ?? null,
    questionAr: HEADWEAR_QUESTION.ar(source.type, !!reference, reference?.type ?? ""),
    questionEn: HEADWEAR_QUESTION.en(source.type, !!reference, reference?.type ?? ""),
  };
}

/* ============================================================================
 * أسئلة الأزواج لكل شخص (الإصلاح 2026-11-15 — الصور متعددة الأشخاص والمراجع
 * المتعددة): السؤال يسمّي الأشخاص المتأثرين بالاسم (الشخص الثاني من اليسار…)
 * بدل إجابة غامضة عن كل الصورة.
 * ========================================================================== */

export type HeadwearPairAsk = {
  srcType: string;
  refType: string;
  /** تسمية موقع الشخص في المصدر — "" لصورة الشخص الواحد. */
  srcLabelAr: string;
  srcLabelEn: string;
  /** تسمية المرجع المربوط (صورة المرجع الأولى/الثانية…) — "" إن كان مرجعًا واحدًا. */
  refLabelAr: string;
  refLabelEn: string;
};

function pairListAr(pairs: HeadwearPairAsk[]): string {
  return pairs
    .map((p) => {
      const who = p.srcLabelAr || "صورة المصدر";
      const ref = p.refLabelAr ? ` — ${p.refLabelAr}` : "";
      return `${who} يرتدي غطاء رأس${p.srcType ? ` (${p.srcType})` : ""}${ref}`;
    })
    .join("؛ ");
}
function pairListEn(pairs: HeadwearPairAsk[]): string {
  return pairs
    .map((p) => {
      const who = p.srcLabelEn || "the source photo";
      const ref = p.refLabelEn ? ` (ref: ${p.refLabelEn})` : "";
      return `${who} wears a head cover${p.srcType ? ` (${p.srcType})` : ""}${ref}`;
    })
    .join("; ");
}

/** رد needsConfirmation لحالة أزواج متعددة (تبديل الملابس متعدد الأشخاص/المراجع). */
export function headwearPairsConfirmResponse(pairs: HeadwearPairAsk[]) {
  const ar = `رصدنا غطاء رأس مرتبطًا بمرجع بلا غطاء: ${pairListAr(pairs)} — هل تريد الاحتفاظ بغطاء الرأس في النتيجة؟`;
  const en = `Head cover(s) mapped to bare-headed reference(s): ${pairListEn(pairs)} — keep the head cover in the result?`;
  return {
    ok: false,
    needsConfirmation: true,
    pairs,
    sourceHeadwear: { has: true, type: pairs[0]?.srcType ?? "" },
    referenceHeadwear: { has: false, type: pairs[0]?.refType ?? "" },
    questionAr: ar,
    questionEn: en,
  };
}
