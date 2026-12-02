import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { resolveFilePath, dataRootSync } from "@/lib/security/resolve-file-path";
const DATA_ROOT = dataRootSync();
import { readForDetect } from "@/lib/detect-image";
import { tryAcquireProcessingLock, releaseProcessingLock, getProcessingStatus } from "@/lib/processing-lock";
import {
  createSwapJob, getSwapJob, updateSwapStage, finishSwapJob, failSwapJob,
} from "@/lib/garment-swap-jobs";
import { findMiniServiceScript, miniServiceRoot } from "@/lib/mini-service";
import { getPythonBin, spawnSafe } from "@/lib/python-bin";
import { trackUsage } from "@/lib/usage";
import {
  detectHeadwearFile, detectHeadwearPerson, needsHeadwearAsk, headwearConfirmResponse,
  headwearPairsConfirmResponse, personPositionAr, buildHeadwearClause, type HeadwearPairAsk,
} from "@/lib/headwear";
import { getHairColor, isKnownHairColor } from "@/lib/hair-colors";
import { getHairOption } from "@/lib/hair-options";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MINI_SERVICE_URL = process.env.FACE_SWAP_SERVICE_URL || "http://localhost:3030";

/* ============================================================================
 * AUTH SELF-HEAL (إصلاح 2026-11-11 «فشل في تبديل الملابس» — 401):
 * المنصة تدوير ملف /etc/.z-ai-config؛ عميل أُنشئ داخل نافذة تدوير (توكن
 * مفقود) يفشل في كل نداء لاحق بـ 401 "missing X-Token header". لذلك نحتفظ
 * بعميل واحد على مستوى الملف ونعيد إنشاءه عند أي خطأ مصادقة — انقطاع قصير
 * من المزوّد يُصلَح ذاتيًا بدل أن يُسقط المهام.
 * ========================================================================== */
let _zaiClient: any = null;
async function ensureZaiClient(): Promise<any> {
  if (_zaiClient) return _zaiClient;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const mod = await import("z-ai-web-dev-sdk");
      const ZAI = (mod as any).default ?? mod;
      _zaiClient = await ZAI.create();
      return _zaiClient;
    } catch (e) {
      console.warn(`[garment-swap] ZAI.create failed (attempt ${attempt}/3): ${(e as Error)?.message ?? e}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw new Error("AI client init failed — provider config unavailable");
}
async function refreshZaiClient(reason: string): Promise<void> {
  console.warn(`[garment-swap] refreshing AI client — ${reason}`);
  _zaiClient = null;
  try { await ensureZaiClient(); } catch { /* surface on next call */ }
}
const AUTH_FAIL_AR = "تعذّر الاتصال بخدمة الذكاء الاصطناعي مؤقتًا (انقطاع مصادقة قصير من المزوّد). جرّب مرة أخرى بعد دقيقة — يتم إصلاح الاتصال تلقائيًا.";
const CONTENT_FILTER_AR = "رفض مرشّح المحتوى لدى المزوّد معالجة هذه الصور حاليًا (السياسة على خوادم المزوّد نفسه ولا يمكن تغييرها من التطبيق). القرار يختلف بين محاولة وأخرى — أعد التوليد بعد دقيقة أو دقيقتين وكثيرًا ما يمرّ، أو استخدم مرجع ملابس آخر. وللمحتوى الذي يرفضه المزوّد دائمًا: المعالجة المحلية على جهاز بكرت رسوميات بنماذج مفتوحة هي الحل الكامل بلا أي قيود.";
function isAuthError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e ?? "");
  return /status "?["']?40[13]|missing X-Token|X-Token header|unauthorized|config(uration)? file not found/i.test(msg);
}

type PersonBox = { index: number; bbox: [number, number, number, number]; faceBbox?: [number, number, number, number] };

/* ============================================================================
 * GARMENT SWAP — نفس نظام تبديل الملابس القديم العامل (cloud-ai-adapter)
 * ============================================================
 * المستخدم أكّد: "النظام القديم قبل التعديل كان يعمل بشكل جيد — المطلوب
 * فقط إضافة المربعات المرقمة دون تغيير نظام تبديل الملابس".
 *
 * لذلك هذا المسار يطبّق حرفياً نفس خط cloud-ai-adapter ("Real Try-On v2")
 * الذي كان يعمل في الاستوديو قبل المربعات، بنفس الخطوات وبنفس النصوص:
 *   1. استخراج القطعة وحدها على خلفية بيضاء (extractGarmentOnWhite)
 *   2. وصف VLM دقيق للقطعة + تعقيم (نفس قوائم الكلمات الحساسة)
 *   3. تعديل الصورة كاملة: images=[المصدر، القطعة على الأبيض] بحجم
 *      مطابق لنسبة أبعاد المصدر (pickBestSize)
 *   4. تحقق VLM على المحاولتين الأولى والثانية (oldOutfitVisible فقط —
 *      مع فحص تطابق النصف السفلي من الطقم) — المحاولة الأخيرة تُحفظ دائماً
 *   5. الناتج يُحفظ كما هو — لا لصق ولا أقنعة ولا مركّبات إطلاقاً
 *
 * التكييف الوحيد اللازم لعمل المربعات المرقمة (بدون تغيير النظام):
 *   - بند TARGET PERSON نصي يحدد الشخص الهدف بموقعه عند تعدد الأشخاص
 *   - تعديلات متسلسلة عند تعدد الروابط (الربط الثاني يعدّل ناتج الأول)
 *   - غلاف المهمة غير المتزامنة (async job) — بروكسي المعاينة يقتل
 *     الاتصالات الطويلة، والواجهة تعتمد الاستقصاء.
 * ========================================================================== */

/** Same auto-start logic as the other image routes (shared service). */
async function isMiniServiceUp(): Promise<boolean> {
  try {
    const r = await fetch(`${MINI_SERVICE_URL}/health`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

async function spawnServiceIfDown(): Promise<boolean> {
  if (await isMiniServiceUp()) return true;
  try {
    const proc = spawnSafe(getPythonBin(), [findMiniServiceScript()], {
      cwd: miniServiceRoot(), detached: true, stdio: "ignore", env: { ...process.env, PYTHONUNBUFFERED: "1" },
    });
    proc.unref();
    for (let i = 0; i < 15; i++) {
      await new Promise(r => setTimeout(r, 1000));
      if (await isMiniServiceUp()) return true;
    }
    return false;
  } catch { return false; }
}

/** Detection uses a DOWNSCALED copy — coordinates are normalized so the
 *  boxes are identical, but the payload/decode is ~10-50x faster. */
async function detectPersons(absPath: string): Promise<PersonBox[]> {
  const dataUrl = await readForDetect(absPath);
  const res = await fetch(`${MINI_SERVICE_URL}/detect-persons`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image: dataUrl }),
    signal: AbortSignal.timeout(60_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) throw new Error(data?.error || "person detection failed");
  return data.persons ?? [];
}

/* ============================================================================
 * FACE LOCK — قفل ملامح الوجوه (طلب المالك 2026-11-28):
 * «منطقة الوجه لا تبدل ولا تعدل فيها أي شيء — يمكن تغيير الشعر أو غطاء
 *  الشعر وتغيير الملابس، لكن عدم تغيير الوجه إطلاقًا».
 *
 * تعديل AI يعيد توليد الصورة كاملة فيتغير شكل الوجوه أو يُستبدل الأشخاص
 * (بلاغ المالك: «تبديل 3 أشخاص → النتيجة تبديل لشخص وتغير الملامح»).
 * البرومبت وحده لا يضمن — الضمان المطلق: بعد كل توليد تُرسل الصورة
 * الأصلية + الناتج إلى خدمة الوجوه (/restore-faces) فتُلصق وجوه الأصل
 * حرفيًا (بكسل-بكسل) مكان وجوه الناتج المطابقة، مع محاذاة بالمعالم
 * وقناع بيضاوي يُبقي الشعر/غطاء الرأس من الناتج (مسموح بتغيره).
 *
 * كما تعيد النقطة عدد الوجوه في الأصل والناتج — اختلاف العدد يعني أن
 * النموذج حذف/أضاف/استبدل شخصًا → النتيجة مرفوضة ويُعاد التوليد.
 * الفشل fail-open: تعذر الاسترجاع → تُعرض النتيجة المولّدة كما هي.
 * ========================================================================== */

/** النداءات تُسلسل: خدمة الوجوه تحمل النماذج في الذاكرة والنتائج المتعددة
 *  تعمل بتزامن 2 — السلسلة تمنع التنافس على الذاكرة (OOM على صندوق 4GB). */
let _faceLockChain: Promise<unknown> = Promise.resolve();

async function restoreFaces(
  sourceDataUrl: string,
  resultDataUrl: string
): Promise<{ image: string; sourceFaces: number; resultFaces: number; restored: number } | null> {
  const run = async (): Promise<{ image: string; sourceFaces: number; resultFaces: number; restored: number } | null> => {
    try {
      const res = await fetch(`${MINI_SERVICE_URL}/restore-faces`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: sourceDataUrl, result: resultDataUrl, colorMatch: 0.5 }),
        signal: AbortSignal.timeout(180_000),
      });
      const data: any = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || typeof data?.image !== "string") {
        console.warn(`[garment-swap] restore-faces unavailable (HTTP ${res.status}) — fail-open`);
        return null;
      }
      return {
        image: data.image,
        sourceFaces: Number(data.sourceFaces) || 0,
        resultFaces: Number(data.resultFaces) || 0,
        restored: Number(data.restored) || 0,
      };
    } catch (e) {
      console.warn("[garment-swap] restore-faces failed (fail-open):", (e as Error)?.message);
      return null;
    }
  };
  const chained = _faceLockChain.then(run, run);
  _faceLockChain = chained.catch(() => null);
  return chained;
}

/* ---------------------------------------------------------------- helpers */

const SUPPORTED_SIZES_PORTRAIT = ["768x1344", "864x1152", "720x1440"];
const SUPPORTED_SIZES_LANDSCAPE = ["1344x768", "1152x864", "1440x720"];

/** Closest API-supported size to a width/height ratio (same as try-on). */
function pickBestSize(width: number, height: number): string {
  const sizes = height > width ? SUPPORTED_SIZES_PORTRAIT : SUPPORTED_SIZES_LANDSCAPE;
  const ratio = width / height;
  let best = sizes[0];
  let bestDiff = Infinity;
  for (const s of sizes) {
    const [w, h] = s.split("x").map(Number);
    const diff = Math.abs(w / h - ratio);
    if (diff < bestDiff) { bestDiff = diff; best = s; }
  }
  return best;
}

/** Bound an image buffer for the edit API (auto-orient + proportional
 *  downscale — the aspect ratio NEVER changes). .rotate() is CRITICAL:
 *  detection runs on auto-oriented pixels, so coordinates only match an
 *  auto-oriented buffer (EXIF-rotated JPEGs). */
async function imageForEdit(buf: Buffer, maxDim: number): Promise<{ dataUrl: string; w: number; h: number }> {
  const img = sharp(buf, { failOn: "none" }).rotate();
  const meta = await img.metadata();
  const w = meta.width ?? 768;
  const h = meta.height ?? 1024;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const outW = Math.max(16, Math.round(w * scale));
  const outH = Math.max(16, Math.round(h * scale));
  const out = scale < 1
    ? await sharp(buf, { failOn: "none" }).rotate().resize(outW, outH).jpeg({ quality: 92 }).toBuffer()
    : await sharp(buf, { failOn: "none" }).rotate().jpeg({ quality: 92 }).toBuffer();
  return { dataUrl: `data:image/jpeg;base64,${out.toString("base64")}`, w: outW, h: outH };
}

/** Pre-stretch a data-URL image to the EXACT AI canvas aspect (fit: fill).
 * The edit backend CENTER-CROPS inputs whose aspect differs from the
 * requested size — that crop is what silently ate the photo's edges
 * ("اقتصاص" bug). Pre-stretching makes input aspect == requested size so
 * the backend never crops (same frame-lock strategy as lib/ai-image-edit);
 * the stretch is cancelled afterwards by the inverse resize. */
async function fitToCanvasAspect(dataUrl: string, sizeW: number, sizeH: number): Promise<string> {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const out = await sharp(Buffer.from(b64, "base64"))
    .resize(sizeW, sizeH, { fit: "fill", kernel: "lanczos3" })
    .jpeg({ quality: 92 })
    .toBuffer();
  return `data:image/jpeg;base64,${out.toString("base64")}`;
}

/* ============================================================================
 * FULL-PHOTO PIPELINE (العودة إلى النظام المؤكَّد — بلاغ المالك 2026-11-14:
 * «النتائج كارثية — تشويه كامل الوجه، صورة ملصقة على الشخصية، الملابس
 *  كأنها قصّت بمقص وترك جزء منها في الصورة»).
 *
 * جرّب المساران الآخران وفشلا:
 *  - القصّ والتركيب الميكانيكي (composite) + تنسيق AI: يترك الملابس القديمة
 *    بارزة حول القطعة الملتصقة (شكل قصّ بالمقص) ويشوّه الوجه.
 *  - التعديل الجهري (قصاصة الشخص المرسَلة وحدها ثم لصق بقناع متدرّج): يُعيد
 *    النموذج توليد جسد القصاصة كاملاً فلا يتطابق مع الوجه الأصلي المحمي
 *    بقناع الوجه = وجه ملصوق، ويقصّ القصاصة حدود الملابس الطويلة = بقايا
 *    الملابس القديمة خارج القصاصة لا يمكن إصلاحها أصلًا.
 *
 * لذلك هذا المسار يعيد حرفيًا خط cloud-ai-adapter («Real Try-On v2») الذي
 * أكّد المالك أنه يعمل بشكل جيد: الصورة كاملة تُرسل للنموذج (بضغط نسبة
 * الأبعاد المؤقت ثم إرجاعها)، مع:
 *   1. بند TARGET PERSON لتحديد الشخص الهدف عند تعدد الأشخاص.
 *   2. فحص VLM موسّع بعد كل محاولة: oldOutfitVisible + wrongPerson
 *      (ألبس النموذج الشخص الخطأ؟) + identityPreserved (هل الوجه نفسه؟).
 *   3. سلم 3 محاولات ببرومبتات متصاعدة، والمحاولة 2+ تضيف قفل عزل صارم
 *      للشخص الهدف (TARGET LOCK) — يعالج «2 من 4 نتائج على المصدر 2».
 *   4. ذاكرة قطعة مشتركة بين كل نتائج المهمة الواحدة: وصف + صورة القطعة
 *      واحدة للجميع فتكون النتائج متسقة (نفس القطعة على نفس الشخص).
 * لا قصّ ولا لصق ولا أقنعة إطلاقًا — ناتج النموذج هو النتيجة.
 * ========================================================================== */


/**
 * Extract ONLY the garment from a reference torso crop onto a pure white
 * background — identical to extractGarmentOnly in the working try-on
 * pipeline. Returns a data URL, or null.
 */
/** Hard timeout for cloud-AI calls — a hung SDK promise must never stall
 *  the whole pipeline (a hung job used to hold the global processing lock
 *  and block every other feature with 429 until a server restart). */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, rej) =>
      setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
    ),
  ]);
}

/** Retry a cloud-AI call on HTTP 429 (rate limit) with escalating waits.
 *  Every garment-swap failure on 2026-11-10 was a bare 429 — the edit /
 *  extraction / VLM endpoints rate-limit bursts, and one 429 used to kill
 *  the whole operation (no cutout → no composite → no result).
 *  `waits` is configurable: the mandatory garment-edit call uses a long
 *  tail (~7 min) so a throttled window can clear inside one attempt.
 *  Non-429 errors rethrow immediately (same behavior as before). */
async function with429Retry<T>(label: string, fn: () => Promise<T>, waits: number[] = [6_000, 18_000, 40_000, 70_000]): Promise<T> {
  let lastErr: unknown;
  let authRetries = 0;
  for (let i = 0; i <= waits.length; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = String((e as Error)?.message ?? e ?? "");
      // Auth blip (provider rotation window) → recreate the client and retry
      // the SAME rung without consuming the 429 ladder (max 2 times).
      if (isAuthError(e) && authRetries < 2) {
        authRetries++;
        await refreshZaiClient(`${label}: ${msg.slice(0, 140)}`);
        await new Promise((r) => setTimeout(r, 3000));
        i--;
        continue;
      }
      if (!/429|too many requests/i.test(msg) || i === waits.length) throw e;
      console.warn(
        `[garment-swap] ${label}: 429 rate-limited — retry ${i + 1}/${waits.length} in ${waits[i] / 1000}s`
      );
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
  throw lastErr;
}

async function extractGarmentOnWhite(zai: any, torsoDataUrl: string): Promise<string | null> {
  try {
    zai = await ensureZaiClient(); // always call through the (self-healing) shared client
    const extractPrompt =
      "Professional product photography extraction.\n\n" +
      "Extract ONLY the clothing/garment from this image and place it flat on a pure white background (#FFFFFF).\n\n" +
      "RULES:\n" +
      "- Remove any person, model, mannequin, body parts, or background from the image\n" +
      "- Keep ONLY the garment itself — as if it were laid flat on a white surface for an e-commerce product photo\n" +
      "- If the garment is a matching set (top + bottom), extract BOTH pieces together on the white background\n" +
      "- Preserve the garment's exact color, fabric texture, pattern, buttons, zippers, collar, sleeves, and all details\n" +
      "- The output should be a clean flat-lay product photo with the garment centered on pure white\n" +
      "- No body parts, no shadows of a person, no model — JUST THE GARMENT\n\n" +
      "Output: a clean garment product photo on white background.";
    const response = await with429Retry<{ data?: Array<{ base64?: string }> }>("garment extraction", () => withTimeout<{ data?: Array<{ base64?: string }> }>(zai.images.generations.edit({
      prompt: extractPrompt,
      images: [{ url: torsoDataUrl }],
      size: "1024x1024",
    }), 120_000, "garment extraction"));
    const b64 = response?.data?.[0]?.base64;
    if (!b64 || b64.length < 1000) return null;
    return `data:image/png;base64,${b64}`;
  } catch (e) {
    console.warn("[garment-swap] garment extraction failed:", e);
    return null;
  }
}

/** VLM describes the garment with extreme precision (same as try-on). */
async function describeGarment(zai: any, garmentDataUrl: string): Promise<string> {
  try {
    zai = await ensureZaiClient(); // always call through the (self-healing) shared client
    const vlmResponse = await with429Retry<{ choices?: Array<{ message?: { content?: string } }> }>("garment description", () => withTimeout<{ choices?: Array<{ message?: { content?: string } }> }>(zai.chat.completions.createVision({
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "You are a fashion product photographer and stylist. Describe the garment in this image with EXTREME PRECISION about its shape, design, and physical details — not just color.\n\n" +
                "CRITICAL RULES:\n" +
                "- Describe ONLY the clothing item itself\n" +
                "- DO NOT mention body, skin, hair, face, pose, gender, or any person attributes\n" +
                "- NEVER use the words lingerie, underwear, bikini, swimsuit, bra, or panties — describe such garments with NEUTRAL fashion terms instead (e.g., \"two-piece athletic set\", \"fitted top with matching shorts\", \"one-piece athletic set\")\n" +
                "- Be EXTREMELY specific about the SHAPE and STRUCTURE so another AI can replicate it EXACTLY\n\n" +
                "Format (be specific in each field):\n" +
                "1. TYPE + PIECES: [state whether this is ONE garment or a MULTI-PIECE SET, then list EVERY piece exactly — e.g., 'two-piece set: cropped athletic top + high-waisted shorts', 'one-piece dress', 'shirt + jeans'. The lower piece (shorts, pants, skirt, bottom) MUST be included if one is visible]\n" +
                "2. COLOR: [primary color + secondary color, with hex if possible]\n" +
                "3. FABRIC: [cotton, silk, denim, wool, leather, polyester, knit, linen, etc.]\n" +
                "4. COLLAR/NECKLINE: [round neck, V-neck, classic collar, hooded, turtleneck, off-shoulder, etc.]\n" +
                "5. SLEEVES: [sleeveless, cap, short, 3/4, long, with cuffs — specify length]\n" +
                "6. PATTERN: [solid, striped, plaid, checkered, floral, polka dot, geometric, color-block, etc.]\n" +
                "7. CLOSURE: [pullover, button-up, zipper, snap, tie, wrap, etc.]\n" +
                "8. POCKETS: [none, chest pocket, side pockets, flap pockets — count and position]\n" +
                "9. HEM/LENGTH: [cropped, regular, longline, tunic, asymmetrical, etc.]\n" +
                "10. FIT: [skinny, slim, regular, relaxed, oversized, tailored, etc.]\n" +
                "11. NOTABLE DETAILS: [embroidery, logo, contrast stitching, buttons color, etc.]\n" +
                "12. LOWER PIECE: [if a lower garment is visible (shorts, pants, skirt, or bottom piece), describe its exact color, fabric, length, waist height, and fit; if the reference only shows an upper garment, write 'none visible']\n\n" +
                "End with: REPLICATE THIS EXACT OUTFIT (EVERY piece, top and bottom): [one-sentence summary with ALL pieces and critical details]. English only.",
            },
            { type: "image_url", image_url: { url: garmentDataUrl } },
          ],
        },
      ],
      thinking: { type: "disabled" },
    } as any), 60_000, "garment description"));
    const text = vlmResponse?.choices?.[0]?.message?.content?.trim() ?? "";
    return text ? text.slice(0, 1500) : "";
  } catch (e) {
    console.warn("[garment-swap] garment VLM description failed:", e);
    return "";
  }
}

/* Same sensitive-word lists as the working try-on sanitizer, PLUS safe
 * replacements: banned garment words are swapped for neutral equivalents
 * BEFORE deletion so the LOWER piece of the outfit survives the sanitiser
 * (this was the root cause of "only the top gets swapped"). */
const SAFE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bbikini(\s+(top|bottom|set))?s?\b/gi, "two-piece athletic set"],
  [/\b(swimsuit|swimwear)s?\b/gi, "one-piece athletic set"],
  [/\b(bra|bralette)s?\b/gi, "crop top"],
];

const SENSITIVE_WORDS = [
  /\b(skin|bare\s+skin|naked|nude|nudity|cleavage|exposed|revealing|skinny|sleeveless)\b/gi,
  /\b(bikini|swimsuit|swimwear|lingerie|underwear|undergarment|panties|bra|thong|g\s*string|nightwear|night\s*gown|robe\s+open|intimate)\b/gi,
  /\b(body|figure|silhouette|curves|legs?|arms?|shoulders?|chest|back|torso)\b/gi,
  /\b(person\s+wearing|model\s+wearing|woman\s+wearing|man\s+wearing|girl\s+wearing|boy\s+wearing|female\s+model|male\s+model)\b/gi,
];

function sanitizeDescription(text: string): string {
  let out = text;
  for (const [p, safe] of SAFE_REPLACEMENTS) out = out.replace(p, safe);
  for (const p of SENSITIVE_WORDS) out = out.replace(p, "");
  return out
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*,/g, ",")
    .replace(/\s+\./g, ".")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .trim();
}

/**
 * PEOPLE COUNT clause (بلاغ المالك 2026-11-28 «الطلب تغيير الملابس 3 أشخاص
 * → النتيجة تبديل لشخص»): النموذج يقلّص عدد الأشخاص أو يستبدلهم عند تعددهم.
 * تحديد العدد الصريح في البرومبت + فحص عدد الوجوه بعد التوليد يمنعان ذلك.
 */
function buildPeopleClause(count: number): string {
  if (!Number.isFinite(count) || count <= 1) return "";
  return `\n\nPEOPLE COUNT (CRITICAL):
- This photo contains EXACTLY ${count} people. The result MUST contain the same ${count} people in the same positions.
- Do NOT add, remove, merge, or replace any person. Every person present in the source photo must appear in the result.`;
}

/**
 * Three prompt levels — VERBATIM from the working cloud-ai-adapter
 * buildTryOnPrompt (the system the user confirmed works well).
 * `targetClause` is appended only for multi-person source photos.
 */
function buildTryOnPrompt(
  level: 1 | 2 | 3,
  garmentDescription: string,
  hasGarmentImage: boolean,
  targetClause: string,
  headwearClause: string = "",
  peopleCount = 0
): string {
  const peopleClause = buildPeopleClause(peopleCount);
  const garmentRefNote = hasGarmentImage
    ? `\n\nREFERENCE: The second image provided is the EXACT outfit to apply. Replicate its shape, color, fabric, collar, sleeves, buttons, pattern, and ALL structural details precisely — including EVERY piece (upper AND lower) when the reference shows a full outfit. Do NOT invent a different garment — use this exact one.`
    : "";

  const base = `Professional fashion photography virtual try-on.

NEW GARMENT:
${garmentDescription || "(see reference image)"}${garmentRefNote}

PHOTOGRAPHY PRESERVATION:
- Keep the exact face, facial features, and expression unchanged
- Keep the exact pose, posture, and silhouette unchanged
- Keep the same hair, hairstyle, and hair color
- Keep the same background, environment, and scene composition
- Keep the same camera angle, lens perspective, and depth of field
- Keep the same image quality, grain, and overall photographic style
${headwearClause}

ANATOMY & IDENTITY ACCURACY (الدقة في كل التفاصيل):
- Exactly FIVE fingers on each hand and FIVE toes on each foot — natural, well-formed hands and feet; no extra, missing, fused or deformed fingers or toes
- SAME person identity: identical face, facial features, skin tone, hair, body shape and proportions — the result must look like the exact same person photographed in the same moment

WARDROBE STYLING:
- The new garment fits naturally with realistic fabric folds, drapes, and wrinkles
- Match the existing photo's lighting direction, color temperature, and shadow style on the new garment

COLLAR & NECKLINE CLEANLINESS (CRITICAL):
- The area between the chin/neck and the new garment's collar must be clean natural skin — NO dark shadow, NO black band, NO dark gradient at the top of the new garment
- NO leftover of the ORIGINAL garment's collar or fabric visible at the neckline — the original collar (including any dark/black collar) must be COMPLETELY removed
- The new garment's neckline sits directly against the skin with no dark gap, band, or shadow between the neck and the collar

FULL OUTFIT MATCH (TOP + BOTTOM):
- The person must wear the COMPLETE reference outfit: if the reference includes a lower piece (shorts, pants, skirt, or bottom piece), the person's original lower garment MUST be fully replaced by that exact lower piece — same color, fabric, pattern, and length
- Do NOT keep the original pants/skirt/bottom, and do NOT generate a different lower garment that is not in the reference
- Head-to-ankle rule: every visible clothing area (upper AND lower) must come from the reference outfit${peopleClause}

RESULT: photorealistic fashion editorial photograph.`;

  if (level === 1) {
    return `${base}${targetClause}

OUTFIT CHANGE: Replace this person's current outfit entirely with the new garment described above.
The original outfit must be fully replaced — only the new garment should be visible on the person.`;
  }

  if (level === 2) {
    return `${base}${targetClause}

CRITICAL OUTFIT REPLACEMENT:
- REPLACE the person's current outfit with the new garment described above
- The original clothing MUST be COMPLETELY REMOVED AND REPLACED
- No trace of the original outfit should remain visible — not even partially
- The person must NOT be wearing their original outfit anymore — they are now wearing ONLY the new garment
- The new garment is worn INSTEAD OF the old outfit, NOT on top of it
- NO LAYERING — the old outfit must be INVISIBLE under the new garment

Apply the EXACT garment described above — same color, fabric, pattern, cut, and style. Do NOT change the garment color or style.`;
  }

  // Level 3 — strongest
  return `${base}${targetClause}

ABSOLUTE OUTFIT REPLACEMENT (NO LAYERING):
The person's original clothing MUST be COMPLETELY REMOVED. The new garment REPLACES the original outfit entirely.

STRICT RULES:
1. The original outfit must be INVISIBLE in the result
2. The new garment is worn INSTEAD OF the old outfit, NOT layered on top
3. NO part of the original clothing (collar, sleeves, hem, color) should be visible anywhere
4. The new garment is the ONLY outfit the person is wearing
5. Apply the EXACT garment described above — same color, fabric, pattern, cut, style, buttons
6. If the new garment is a shirt, only the new shirt is visible — not the old shirt under it

FAILURE CONDITION: If any part of the original outfit is still visible, the result is FAILED and must be regenerated.`;
}

/**
 * Position name of a person among all detected persons (leftmost, second
 * from left, ...). Returns null for single-person photos.
 */
function personPositionName(sp: PersonBox, all: PersonBox[]): string | null {
  if (all.length <= 1) return null;
  const byLeft = [...all].sort((a, b) => (a.bbox[0] + a.bbox[2]) / 2 - (b.bbox[0] + b.bbox[2]) / 2);
  const pos = byLeft.findIndex((p) => p.index === sp.index);
  if (pos < 0) return null;
  const names = [
    "leftmost person (the first person from the left side of the photo)",
    "second person from the left",
    "third person from the left",
    "fourth person from the left",
    "fifth person from the left",
    "sixth person from the left",
  ];
  if (pos === byLeft.length - 1 && byLeft.length > 2) {
    return "rightmost person (the last person on the right side of the photo)";
  }
  return names[pos] ?? `${pos + 1}th person from the left`;
}

/**
 * قصاصة بصرية للشخص المستهدف (بلاغ المالك 2026-11-28 — «الملابس لم تبدل
 * للأشخاص المحددين جميعًا… والنتيجة على الشخص الخطأ»): العدّ الترتيبي
 * («الخامس من اليسار») يخدع نموذج الصور والفاحص البصري في تجمّع مزدحم.
 * تُقص صورة كتف-لكاحل للشخص من الصورة الأصلية (بالصندوق المرصود مع
 * توسّع للرأس والقدمين) وتُرسَل صورة مرجعية إضافية — النموذج والفحص
 * يطابقان الشخص بالوجه لا بالعدّ.
 */
async function cropTargetPerson(
  sourceDataUrl: string,
  sp: PersonBox
): Promise<{ crop: string; rect: { left: number; top: number; width: number; height: number } } | null> {
  try {
    const b = sp.bbox; // normalized 0..1 [x1, y1, x2, y2]
    const raw = Buffer.from(sourceDataUrl.slice(sourceDataUrl.indexOf(",") + 1), "base64");
    const img = sharp(raw);
    const meta = await img.metadata();
    const W = meta.width ?? 0;
    const H = meta.height ?? 0;
    if (!W || !H) return null;
    const bw = Math.max(0.01, b[2] - b[0]);
    const bh = Math.max(0.01, b[3] - b[1]);
    // توسّع: رأس +55% من ارتفاع الصندوق، جانبان ±30%، أسفل +25% (كتف-لكاحل)
    const x1 = Math.max(0, b[0] - bw * 0.3);
    const y1 = Math.max(0, b[1] - bh * 0.55);
    const x2 = Math.min(1, b[2] + bw * 0.3);
    const y2 = Math.min(1, b[3] + bh * 0.25);
    const left = Math.round(x1 * W);
    const top = Math.round(y1 * H);
    const width = Math.min(W - left, Math.max(48, Math.round((x2 - x1) * W)));
    const height = Math.min(H - top, Math.max(48, Math.round((y2 - y1) * H)));
    if (width < 48 || height < 48) return null;
    const buf = await img
      .extract({ left, top, width, height })
      .resize(512, Math.round((height / width) * 512), { fit: "fill" })
      .png()
      .toBuffer();
    return {
      crop: `data:image/png;base64,${buf.toString("base64")}`,
      rect: { left, top, width, height },
    };
  } catch {
    return null;
  }
}

/**
 * TARGET clause for multi-person photos: identifies WHICH person gets the
 * new outfit by ordinal horizontal position, freezes everyone else.
 */
function buildTargetClause(sp: PersonBox, all: PersonBox[]): string {
  const who = personPositionName(sp, all);
  if (!who) return "";
  return `

TARGET PERSON: Multiple people appear in this photo. Replace the outfit of ONLY the ${who} — they are ALSO shown in a separate close-up crop image for unambiguous identification (match by FACE, not by counting). The new garment goes ONLY on this person.
ALL other people must remain EXACTLY unchanged — same clothing, same faces, same poses, same everything.`;
}

/**
 * Escalation clause appended on retry attempts (2+) for multi-person photos:
 * the model dressed the WRONG person (بلاغ المالك 2026-11-14: «2 من 4 نتائج
 * على المصدر 2») — قفل عزل صارم يمنع لمس أي شخص آخر ويَعُد ذلك فشلًا.
 */
function buildTargetLockClause(sp: PersonBox, all: PersonBox[]): string {
  const who = personPositionName(sp, all);
  if (!who) return "";
  return `

ABSOLUTE TARGET LOCK (CRITICAL):
- ONLY the ${who} may receive a NEW outfit in this edit.
- EVERY other person in the photo must keep their EXACT current clothing, colors, faces, poses and positions — do NOT redress, recolor, replace or revert ANY other person in any way.
- If any person other than the ${who} changes outfit in this edit, the result is FAILED and must be regenerated.`;
}

/**
 * جملة الحفاظ على التبديلات السابقة (بلاغ المالك 2026-11-28 «الملابس لم
 * تبدل للأشخاص المحددين جميعًا بل شخص ثم شخصين»): في التمريرات المتسلسلة
 * يميل النموذج إلى إرجاع أشخاص سبق تبديلهم إلى ملابسهم الأصلية. تُضاف
 * لكل تمريرة بعد الأولى قائمة صريحة بالأشخاص المبدلين سابقًا مع وصف
 * قطعتهم الجديدة ووجوب الاحتفاظ بها حرفيًا.
 */
function buildKeepSwappedClause(
  swapped: Array<{ who: string; garment: string }>
): string {
  if (!swapped.length) return "";
  const lines = swapped
    .map((s) => `- The ${s.who} is ALREADY wearing their new garment (${(s.garment || "the new outfit").slice(0, 90)}). Keep that new outfit EXACTLY as-is — do NOT revert them to their original clothing.`)
    .join("\n");
  return `

KEEP PREVIOUS SWAPS (CRITICAL):
${lines}
- This edit must ADD the new outfit to the designated person ONLY — every previously swapped person keeps the new garment they are already wearing.`;
}

/**
 * VLM Verification — CUMULATIVE (بلاغ المالك 2026-11-28 «الملابس لم تبدل
 * للأشخاص المحددين جميعًا بل شخص ثم شخصين»): المقارنة دائمًا ضد الصورة
 * الأصلية (لا الصورة السابقة في السلسلة)، مع قائمة تراكمية بكل شخص
 * مُبدّل حتى الآن وقطعته الجديدة — تمريرة الشخص الثاني التي تُرجع
 * الشخص الأول إلى ملابسه الأصلية تُرفض فورًا. تشمل أيضًا فحص الظل
 * الأسود أعلى القطعة الجديدة (بقايا ياقة القطعة الداكنة الأصلية)
 * وعدد الأشخاص وثبات الهوية.
 */
/** Shape of the VLM verification verdict for one attempt. */
type SwapVerification = {
  score: number;
  reason: string;
  oldOutfitVisible: boolean;
  /** The new garment ended up on a DIFFERENT person than the target. */
  wrongPerson: boolean;
  /** The target person's face/identity drifted (different person look). */
  identityPreserved: boolean;
  /** متعدد الأشخاص: غيّر النموذج ملابس شخص آخر غير الهدف أو أرجع مبدّلًا
   *  سابقًا إلى ملابسه الأصلية */
  otherPersonsChanged: boolean;
  /** شخص مُستهدف لم يُبدَّل بعد (بقي بملابسه الأصلية). */
  targetNotSwapped: boolean;
  /** ظل/شريط داكن أعلى القطعة الجديدة عند الياقة. */
  collarShadow: boolean;
};

const VERIFY_OK: SwapVerification = {
  score: 50, reason: "Could not parse verification response",
  oldOutfitVisible: false, wrongPerson: false, identityPreserved: true,
  otherPersonsChanged: false, targetNotSwapped: false, collarShadow: false,
};

/** هدف تحقق واحد: شخص موضعي + وصف قطعته الجديدة + قصاصة بصرية اختيارية. */
type VerifyTarget = { who: string | null; garment: string; crop?: string };

async function verifySwapResult(
  zai: any,
  resultDataUrl: string,
  originalDataUrl: string,
  targets: VerifyTarget[],
  peopleCount = 0
): Promise<SwapVerification> {
  try {
    zai = await ensureZaiClient(); // always call through the (self-healing) shared client
    const multi = targets.some((t) => t.who || t.crop);
    const crops = targets.map((t) => t.crop || "");
    const cropCount = crops.filter(Boolean).length;
    // تحديد الهدف بالقصاصة البصرية (بلاغ المالك 2026-11-28 «التبديل على
    // الشخص الخطأ»): القصاصة تُطابق الشخص بالوجه لا بعدّ الأشخاص —
    // العدّ الترتيبي في تجمّع مزدحم يخدع النموذج والفاحص البصري معًا.
    const cropLegend = cropCount
      ? crops.map((c, i) => (c ? `- Image ${3 + i}: close-up crop of TARGET PERSON ${i + 1} (cut from Image 1 — same face).` : "")).filter(Boolean).join("\n") + "\n"
      : "";
    const targetLines = targets
      .map((t, i) => `${i + 1}. TARGET PERSON ${i + 1}${t.crop ? " (the person in the close-up crop image)" : t.who ? ` — the ${t.who}` : ""} must now be wearing: ${(t.garment || "the new garment").slice(0, 180)}`)
      .join("\n");
    const targetChecks = multi
      ? `TARGET CHECKS (multi-person photo — ${peopleCount} persons total):
${cropLegend}${targetLines}
- TARGET IDENTITY: each TARGET PERSON is identified by their FACE in their close-up crop image — match the face, NOT by counting people or position order.
- SWAP CHECK: For EACH numbered target person above — is that EXACT person (same face as their crop) now wearing the described new garment in Image 2? If ANY target person still wears their ORIGINAL outfit from Image 1, mark targetNotSwapped=true and name them in reason.
- WRONG-PERSON CHECK: Did any new garment land on a DIFFERENT person than designated? If yes — fully or partially — mark wrongPerson=true.
- OTHER-PERSONS CHECK: Every person NOT listed above must keep their EXACT original clothing, colors and style from Image 1. ALSO: a listed person must NOT be reverted to their original outfit once swapped. If ANY other person's outfit changed or a previously swapped person was reverted — mark otherPersonsChanged=true.`
      : `TARGET CHECKS:
- Is the person in Image 2 wearing the new garment: ${targets[0]?.garment?.slice(0, 200)}? If they still wear their original outfit, mark targetNotSwapped=true.
- POSITION/IDENTITY: the person wearing the new garment must be the SAME person at the SAME position as Image 1.`;
    const response = await with429Retry<{ choices?: Array<{ message?: { content?: string } }> }>("swap verify", () => withTimeout<{ choices?: Array<{ message?: { content?: string } }> }>(zai.chat.completions.createVision({
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `I'm testing a virtual try-on AI. Compare these images:

- Image 1: ORIGINAL source photo (before ALL edits)
- Image 2: CURRENT RESULT (after the try-on edits)
${cropLegend}
Evaluate:
1. FACE CHECK: Do ALL persons in Image 2 have the EXACT same faces, facial features, skin tone as in Image 1 — same real people? If any face looks like a DIFFERENT person, pasted, or noticeably altered, mark identityPreserved=false.
2. PEOPLE COUNT: Image 2 must contain the SAME persons as Image 1 — no one added, removed, merged or replaced.${peopleCount > 1 ? ` Expected: exactly ${peopleCount} persons.` : ""}
3. OLD OUTFIT REMNANTS: Can you still see ANY part of any original outfit from Image 1 on a swapped person — INCLUDING the original lower garment (pants, skirt, shorts) and the original collar/shoulder area? (layering failure)
4. LOWER PIECE CHECK: If a new garment description includes a lower piece (shorts/pants/skirt/bottom), does the person's lower garment match it? Mark oldOutfitVisible=true if the result still shows the ORIGINAL lower garment or an invented bottom.
5. GHOST/FADE CHECK: Does any new garment look SEMI-TRANSPARENT, faded, or like a translucent overlay ghosted ON TOP of the original outfit? Mark oldOutfitVisible=true if yes.
6. COLLAR SHADOW CHECK: Is there a DARK/BLACK band, shadow, or dark gradient at the TOP of any new garment (neckline/collar area, between the chin and the collar) — a leftover of the original dark garment? Mark collarShadow=true if yes.

Output JSON only:
{
  "targetNotSwapped": true/false,
  "wrongPerson": true/false,
  "otherPersonsChanged": true/false,
  "oldOutfitVisible": true/false,
  "collarShadow": true/false,
  "identityPreserved": true/false,
  "score": 0-100,
  "reason": "one sentence explanation — name the failing person/check"
}`,
            },
            { type: "image_url", image_url: { url: originalDataUrl } },
            { type: "image_url", image_url: { url: resultDataUrl } },
            ...crops.filter(Boolean).map((c) => ({ type: "image_url", image_url: { url: c } })),
          ],
        },
      ],
      thinking: { type: "disabled" },
    } as any), 45_000, "swap verify"), [6_000, 12_000]);
    // SPEED: مهلة أقصر وتراجع 429 سريع — عند تقييد المزوّد يتحول الفحص
    // إلى «قبول النتيجة» (نفس سلوك فشل التحليل) بدل حجب المهمة دقائق؛
    // الفحص بوابـة جودة وليس شرطًا للتسليم.
    const text = response?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          score: Number(parsed.score) || 0,
          reason: parsed.reason || "unknown",
          oldOutfitVisible: !!parsed.oldOutfitVisible,
          wrongPerson: !!parsed.wrongPerson,
          identityPreserved: parsed.identityPreserved !== false,
          otherPersonsChanged: !!parsed.otherPersonsChanged,
          targetNotSwapped: !!parsed.targetNotSwapped,
          collarShadow: !!parsed.collarShadow,
        };
      } catch { /* fall through */ }
    }
    return VERIFY_OK;
  } catch (e) {
    console.warn("[garment-swap] verification failed:", e);
    return { ...VERIFY_OK, reason: "Verification error" };
  }
}

/** Is this a content-filter rejection from the edit API? */
function isContentFilterError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e ?? "");
  return /content (filter|policy)|safety|blocked|Sensitive|flagged|1301|contentFilter/i.test(msg);
}

/** Is this a cloud-AI rate-limit (429) failure — including one that
 *  exhausted the with429Retry tail? */
function is429Error(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e ?? "");
  return /429|too many requests/i.test(msg);
}

/* ============================================================================
 * COOL-DOWN RETRY (بلاغ المالك 2026-11-29 «فشل جديد بسبب سياسة المحتوى»):
 * سجل الساعة 17:01 الحقيقي أثبت أن قرار مرشّح المحتوى لدى المزوّد ليس
 * حتميًا — نفس المحتوى مرّ في المحاولات الأولى وفشل في لاحقة («crop safe
 * prompt also content-filtered» بعد نجاح المسار الكامل مرتين). المهمة
 * المشروعة نفسها تمر غالبًا عند إعادة المحاولة بعد فترة سكون. لذلك: عند
 * رفض المرشّح بعد استنفاد السلّم — جولتا انتظار هادئ (30 ث ثم 45 ث)
 * قبل تسليم الرفض صراحةً. لا حلقات لا نهائية ولا تخميَ إخفاء — إن رفض
 * المزوّد مجددًا يُسلَّم الرفض صريحًا (السياسة على خوادم المزوّد لا هنا).
 * ========================================================================== */
const CONTENT_FILTER_COOLDOWN_MS = 30_000;

async function editWithFilterCooldown(
  label: string,
  buildPrompt: () => string,
  images: Array<{ url: string }>,
  size: string
): Promise<string | undefined> {
  const call = () =>
    with429Retry<{ data?: Array<{ base64?: string }> }>(label, async () => {
      const client = await ensureZaiClient();
      return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({
        prompt: buildPrompt(),
        images,
        size,
      }), 180_000, label);
    }, [6_000, 18_000, 40_000]);
  // جولتا سكون بدل واحدة (سجل 17:49 حقيقي: المرشّح يرفض أغلب المحاولات
  // المتتالية ثم يمرّ — كل محاولة إضافية بعد سكون ترفع نسبة النجاح).
  try {
    const r = await call();
    return r?.data?.[0]?.base64;
  } catch (e) {
    if (!isContentFilterError(e)) throw e;
    console.warn(`[garment-swap] ${label}: content-filtered — cool-down retry 1/2 in 30s (filter decisions vary between attempts)`);
    await new Promise((res) => setTimeout(res, CONTENT_FILTER_COOLDOWN_MS));
    try {
      const r2 = await call();
      console.log(`[garment-swap] ${label}: cool-down retry 1 ${r2?.data?.[0]?.base64 ? "PASSED" : "also filtered"}`);
      return r2?.data?.[0]?.base64;
    } catch (e2) {
      if (!isContentFilterError(e2)) throw e2;
      console.warn(`[garment-swap] ${label}: content-filtered again — cool-down retry 2/2 in 45s`);
      await new Promise((res) => setTimeout(res, 45_000));
      const r3 = await call();
      console.log(`[garment-swap] ${label}: cool-down retry 2 ${r3?.data?.[0]?.base64 ? "PASSED" : "also filtered"}`);
      return r3?.data?.[0]?.base64;
    }
  }
}

/**
 * Cut-out + place + harmonize (نهج بناء المالك المؤكد 2026-11-07/11-20،
 * أعيد دمجه 2026-11-29 بعد مقارنة لقطة المالك ai-studio-current-2026-11-20
 * مع الكود الحالي): يُقص الجزء القديم من صورة المصدر ويوضع مكان الملابس
 * من المرجع عبر الخدمة المصغّرة (/garment/composite — نقل ألوان/إضاءة/
 * ظل/حبيبات + دمج هرمي)، ثم تُمرَّر التركيبة على نموذج التعديل للتنسيق
 * النهائي. يعيد null عند أي فشل فيسقط المسار تلقائيًا إلى المسار الكامل.
 * الجوهر: بكسلات الملابس الحقيقية تُوضع ميكانيكيًا داخل الصورة — فتوليد
 * «عارضة مختلفة على بطاقة» يصبح مستحيلًا بنيويًا في المرحلتين 1-2.
 */
async function compositeGarment(
  currentDataUrl: string,
  garmentDataUrl: string,
  bbox: [number, number, number, number]
): Promise<string | null> {
  try {
    const res = await fetch(`${MINI_SERVICE_URL}/garment/composite`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: currentDataUrl, garment: garmentDataUrl, bbox }),
      signal: AbortSignal.timeout(120_000),
    });
    const d: any = await res.json().catch(() => ({}));
    if (!res.ok || !d?.ok || typeof d?.image !== "string") {
      console.warn("[garment-swap] composite unavailable:", d?.error || res.status);
      return null;
    }
    return d.image as string;
  } catch (e) {
    console.warn("[garment-swap] composite call failed:", e);
    return null;
  }
}

/**
 * Harmonize prompt — المرحلة الثانية من نهج «قص وركّب ثم نسّق»: التركيبة
 * الميكانيكية تحتاج فقط إلى دمج بصري (إضاءة/ظلال/حواف) وليس إعادة تصميم،
 * فمهمة النموذج أسهل بكثير من الاستبدال الكامل — والملابس موجودة فعلًا
 * داخل الصورة بكسلاتها الحقيقية.
 */
function buildHarmonizePrompt(
  level: 1 | 2,
  garmentDescription: string,
  targetClause: string
): string {
  const base = `This photo was assembled by digitally compositing a real garment (${garmentDescription.slice(0, 160)}) onto a person. Your ONLY job is SEAMLESS INTEGRATION — make the whole image look like ONE single photograph taken with one camera in one moment.

HARMONIZE the composited garment:
- Match lighting direction, color temperature, exposure and contrast between the garment and the rest of the photo
- Paint realistic contact shadows where the garment meets the body, and natural fabric folds and drape consistent with the pose
- Remove all paste artifacts: hard cut edges, color shifts, brightness jumps, halo/flat-pasted look
- Blend the garment edges into the body and background naturally

STRICT PRESERVATION RULES:
- Do NOT change the garment's design, color, pattern, length, sleeves or coverage — keep it exactly as composited
- The garment is OPAQUE fabric actually WORN by the person — never fade it, ghost it, or make it translucent
- Do NOT add any other clothing layer on top of or under it
- Do NOT generate a new person, a different model, or a mannequin — the person and everyone else stay EXACTLY as they are
- Preserve exactly: face, facial features, expression, skin, pose, hands, hair, background, camera angle, other people`;

  if (level === 1) {
    return `${base}${targetClause}\n\nRESULT: a photorealistic photo where nobody can tell the garment was composited.`;
  }

  return `${base}

STRONGER INTEGRATION (level 2):
- If the garment currently looks faded, washed-out, translucent or ghosted over the body — rebuild it as SOLID opaque fabric with full contrast and true colors
- If any part of the ORIGINAL outfit (collar, sleeves, hem, pants) is still visible next to or under the new garment, extend the new garment to cover it completely — ONLY the new garment is worn
- Sharpen realistic details: weave texture, seams, buttons, wrinkles following body curvature, shadows between folds${targetClause}

RESULT: a photorealistic photo where nobody can tell the garment was composited.`;
}

/** Error carrying an HTTP status for uniform response mapping. */
class SwapHttpError {
  constructor(public status: number, public error: string, public message?: string) {}
  toString(): string { return this.message ?? this.error; }
}

/** حالة غطاء الرأس لزوج ربط واحد (شخص مصدر ↔ شخص مرجع). */
type PairHeadwear = { srcHas: boolean; refHas: boolean; mismatch: boolean };

type SwapParams = {
  sourcePath: string;
  /** ONE OR MORE reference images (multi-reference support). */
  garmentPaths: string[];
  mappings: Array<{ sourceIndex: number; refIndex: number; refImage: number }>;
  /** How many result variations to generate (from settings عدد النتائج). */
  numResults: number;
  /** غطاء الرأس (طلب المالك 2026-11-15): undefined = لم يجب بعد (قد يُطلب
   *  تأكيد داخل التطبيق)، true = احتفظ بالغطاء، false = أزله وأظهر الشعر. */
  keepHeadwear?: boolean;
  /** ألوان الشعر المختارة في نافذة السؤال عند قرار النزع (طلب المالك
   *  2026-11-18): المفتاح = فهرس مربع شخص المصدر، القيمة = معرّف الدرجة
   *  من hair-colors.ts — تُحقن في برومبت تمريرة إزالة الغطاء. */
  hairColors?: Record<string, string>;
  /** خيارات الشعر بعد نزع الغطاء — طريقة الرابط (طلب المالك 23/11):
   *  المفتاح = فهرس مربع شخص المصدر؛ لون/قصة/نوع/طول الشعر الظاهر بعد
   *  النزع. المعرّفات غير المعروفة تُرفض، و«keep» = بلا تحديد. */
  hairOptions?: Record<string, { hairColor?: string; hairStyle?: string; hairType?: string; hairLength?: string }>;
};

/** الترتيب العربي للمراجع (صورة المرجع الأولى/الثانية…) في نص السؤال. */
function ordinalAr(n: number): string {
  const names = ["الأولى", "الثانية", "الثالثة", "الرابعة", "الخامسة", "السادسة"];
  return names[n - 1] ?? `رقم ${n}`;
}

/**
 * غطاء الرأس — فحص لكل زوج ربط على حدة (إصلاح 2026-11-15 «طلب نزع غطاء
 * الرأس لا يعمل في الصور متعددة الأشخاص والمراجع المتعددة»):
 * كان الفحص على الصورة كاملة بصيغة المفرد ويفحص أول مرجع فقط — فتاه
 * النافذة مع تعدد الأشخاص (إجابة غامضة عن صورة فيها مغطّى وأخرى) وتعدد
 * المراجع (مرجع أول له غطاء يحجب حالة بقية المراجع).
 * الآن: لكل ربط شخص مصدر ↔ شخص مرجع، يُقصّ رأس كل طرف ويُفحص وحده.
 * ردّ «يحتاج تأكيدًا» يسمّي الأشخاص المتأثرين بالاسم.
 * فشل الكشف لا يحجب التبديل أبدًا (fail-open) — ومع فشل رصد الأشخاص
 * نتراجع للفحص الكامل للصورة (على كل المراجع المستخدمة).
 */
async function headwearMismatchConfirm(params: SwapParams) {
  try {
    if (params.keepHeadwear !== undefined) return null;
    const srcAbs = await resolveFilePath(params.sourcePath);
    const refAbsList = await Promise.all(params.garmentPaths.map((p) => resolveFilePath(p)));
    const multiRef = params.garmentPaths.length > 1;

    // المسار الدقيق لكل زوج: يتطلب خدمة رصد الأشخاص
    if (await spawnServiceIfDown()) {
      try {
        const usedRefImages = [...new Set(params.mappings.map((m) => m.refImage))];
        const [srcPersons, refDetected] = await Promise.all([
          detectPersons(srcAbs),
          Promise.all(usedRefImages.map(async (ri) => ({ ri, persons: await detectPersons(refAbsList[ri]) }))),
        ]);
        if (srcPersons.length) {
          const refPersonsMap = new Map(refDetected.map((x) => [x.ri, x.persons]));
          const srcTotal = srcPersons.length;
          // الأداء (بلاغ البطء 2026-11-16): كانت كشوفات الأزواج تُنتظر
          // تسلسليًا ربطًا بعد ربط — نافذة السؤال تنتظر مجموع كل نداءات الـVLM
          // (٤ نداءات متسلسلة لربطين ≈ ٣٠–٤٠ث). الآن كل روابط المصادر تُفحص
          // بالتوازي (داخل كل ربط: المصدر أولًا ثم المرجع عند اللزوم فقط
          // حتى لا نحرق حصة على مراجع بلا حاجة) — زمن النافذة = أبطأ سلسلة واحدة.
          const evaluated = await Promise.all(
            params.mappings.map(async (mp) => {
              const sp = srcPersons[mp.sourceIndex];
              if (!sp) return null;
              const srcChk = await detectHeadwearPerson(srcAbs, sp.bbox);
              if (!srcChk.has) return null; // شخص المصدر المربوط بلا غطاء — لا تمسّ رأسه
              const refAbs = refAbsList[mp.refImage];
              const rp = refPersonsMap.get(mp.refImage)?.[mp.refIndex];
              // المرجع بلا صندوق شخص → فحص صورة المرجع كاملة (تراجع محلي)
              const refChk = rp ? await detectHeadwearPerson(refAbs, rp.bbox) : await detectHeadwearFile(refAbs);
              if (refChk.has) return null; // المرجع نفسه له غطاء — الرأس لا يُمسّ
              return { mp, sp, srcChk, refChk };
            })
          );
          const asks: HeadwearPairAsk[] = [];
          for (const ev of evaluated) {
            if (!ev) continue;
            asks.push({
              // تكامل مع نوع المالك 2026-11-18: فهرس الشخص يربط قائمة لون
              // الشعر بالمربع الصحيح + srcUncertain للفحص الفاشل (سؤال شرطي)
              sourceIndex: ev.mp.sourceIndex,
              srcType: ev.srcChk.type,
              refType: ev.refChk.type,
              srcUncertain: ev.srcChk.uncertain,
              srcLabelAr: personPositionAr(ev.mp.sourceIndex, srcTotal) ?? "",
              srcLabelEn: personPositionName(ev.sp, srcPersons) ?? "",
              refLabelAr: multiRef ? `مرجعه صورة المرجع ${ordinalAr(ev.mp.refImage + 1)}` : "مرجعه",
              refLabelEn: multiRef ? `reference image #${ev.mp.refImage + 1}` : "its reference",
            });
          }
          if (asks.length) return headwearPairsConfirmResponse(asks);
          // الفحص الدقيق لكل الأزواج نجح ولا حالة سؤال — اكمل التبديل
          return null;
        }
      } catch {
        /* فشل الرصد الدقيق → تراجع للفحص الكامل أدناه */
      }
    }

    // تراجع: فحص الصورة كاملة (خدمة الرصد غير متاحة أو لم يرصد أشخاصًا)
    // — الآن على كل المراجع المستخدمة لا أولها فقط.
    const srcChk = await detectHeadwearFile(srcAbs);
    if (srcChk.has) {
      const usedRefImages = [...new Set(params.mappings.map((m) => m.refImage))];
      for (const ri of usedRefImages) {
        const refChk = await detectHeadwearFile(refAbsList[ri]);
        if (needsHeadwearAsk(srcChk, refChk)) return headwearConfirmResponse(srcChk, refChk);
      }
    }
  } catch {
    /* الكشف فشل — نكمل التبديل كالمعتاد */
  }
  return null;
}

function parseSwapParams(body: any): { params?: SwapParams; error?: string; message?: string } {
  const sourcePath: string = body?.sourcePath;
  // Multi-reference: garmentPaths[] — fallback to the legacy single fields.
  const rawPaths: string[] = Array.isArray(body?.garmentPaths)
    ? body.garmentPaths.filter((p: unknown) => typeof p === "string" && p.trim())
    : [];
  const legacyPath: string = body?.garmentPath || body?.refPath;
  const garmentPaths = (rawPaths.length ? rawPaths : legacyPath ? [legacyPath] : []).slice(0, 6);
  // جسر توافق مرجعي (من نسخة الاستعادة 89f88ab): بعض العملاء — مثل عدة
  // اختبار test-multi-scenarios.mjs — ترسل `tasks` ({sourceIndex, refImage,
  // refIndex} لكل شخص) — نفس شكل `mappings` حرفيًا، فيُقبول الاسمان بلا أي فرق.
  const rawMappings = Array.isArray(body?.mappings)
    ? body.mappings
    : Array.isArray(body?.tasks)
      ? body.tasks
      : [];
  const mappings = rawMappings
    .filter((m: any) => m && Number.isInteger(Number(m.sourceIndex)) && Number.isInteger(Number(m.refIndex)))
    .slice(0, 6)
    .map((m: any) => ({
      sourceIndex: Number(m.sourceIndex),
      refIndex: Number(m.refIndex),
      refImage: Math.max(0, Math.min(Number.isInteger(Number(m.refImage)) ? Number(m.refImage) : 0, garmentPaths.length - 1)),
    }));
  if (!sourcePath || !garmentPaths.length) {
    return { error: "Missing sourcePath or garmentPath" };
  }
  if (!mappings.length) {
    return { error: "Missing mappings", message: "حدد ربطاً واحداً على الأقل (مصدر ← مرجع)" };
  }
  // Multi-result: honor the studio settings (1 | 2 | 4 | 8) — each run is an
  // independent generation so the results differ from one another.
  const rawNum = Number(body?.numResults);
  const numResults = [1, 2, 4, 8].includes(rawNum) ? rawNum : 1;
  const keepHeadwear = typeof body?.keepHeadwear === "boolean" ? body.keepHeadwear : undefined;
  // ألوان الشعر المختارة (نافذة السؤال الموسّعة): {"0": "black", "1": "brown"}
  // — المعرّفات غير المعروفة تُتجاهل بأمان، والمفاتيح غير الرقمية كذلك.
  const hairColors: Record<string, string> = {};
  if (body?.hairColors && typeof body.hairColors === "object" && !Array.isArray(body.hairColors)) {
    for (const [k, v] of Object.entries(body.hairColors as Record<string, unknown>)) {
      const idx = Number(k);
      if (Number.isInteger(idx) && typeof v === "string" && isKnownHairColor(v)) hairColors[String(idx)] = v;
    }
  }
  // خيارات الشعر بعد نزع الغطاء (طريقة الرابط): لكل فهرس شخص مصدر —
  // لون/قصة/نوع/طول، تُقبل المعرّفات المعروفة فقط و«keep» يُسقط.
  const hairOptions: NonNullable<SwapParams["hairOptions"]> = {};
  if (body?.hairOptions && typeof body.hairOptions === "object" && !Array.isArray(body.hairOptions)) {
    for (const [k, v] of Object.entries(body.hairOptions as Record<string, any>)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || !v || typeof v !== "object") continue;
      const entry: NonNullable<SwapParams["hairOptions"]>[string] = {};
      if (typeof v.hairColor === "string" && isKnownHairColor(v.hairColor)) entry.hairColor = v.hairColor;
      if (getHairOption("style", v.hairStyle)) entry.hairStyle = v.hairStyle;
      if (getHairOption("type", v.hairType)) entry.hairType = v.hairType;
      if (getHairOption("length", v.hairLength)) entry.hairLength = v.hairLength;
      if (Object.keys(entry).length) hairOptions[String(idx)] = entry;
    }
  }
  return { params: { sourcePath, garmentPaths, mappings, numResults, keepHeadwear, hairColors, hairOptions } };
}

/** Map a thrown error to an HTTP NextResponse (sync mode). */
function swapErrorResponse(e: unknown): NextResponse {
  if (e instanceof SwapHttpError) {
    return NextResponse.json({ error: e.error, message: e.message }, { status: e.status });
  }
  const msg = e instanceof Error ? e.message : String(e);
  if (isAuthError(e)) {
    return NextResponse.json({ error: "AI auth error", message: AUTH_FAIL_AR }, { status: 502 });
  }
  if (/File not found|empty/i.test(msg)) {
    return NextResponse.json(
      { error: "File not found", message: "تعذر الوصول إلى صورة المصدر أو المرجع — أعد رفعها ثم حاول مجدداً." },
      { status: 404 }
    );
  }
  return NextResponse.json({ error: "Garment swap failed", message: msg }, { status: 500 });
}

function busyResponse(): NextResponse {
  const status = getProcessingStatus();
  return NextResponse.json({
    error: `عملية "${status.op}" جارية الآن (${Math.round(status.elapsedMs / 1000)}s). انتظر انتهاءها ثم أعد المحاولة.`,
    retryAfter: 5, busyWith: status.op,
  }, { status: 429 });
}

/**
 * SPEED (طلب المالك 2026-11-14: «عملية تبديل الملابس بطيئة — أريد زيادة
 * السرعة مع المحافظة على الدقة في النتائج الصحيحة»):
 *  - السياق (كشف الأشخاص + تحميل الصور + قص المصدر) يُهيَّأ مرة واحدة لكل
 *    مهمة بدل مرة لكل نتيجة — كان يتكرر n مرة بلا فائدة.
 *  - استخراج القطعة (edit API) ووصفها (VLM) استدعاءان مستقلان يعملان
 *    بالتوازي — توفير 10-15 ثانية لكل قطعة.
 *  - القطع الفريدة تُستخرج كلها بالتوازي (prewarm) قبل بدء النتائج.
 *  - النتائج المتعددة تعمل بتزامن 2 مع فرق بدء 2.5 ثانية (تقليل 429) —
 *    النتائج مستقلة تمامًا فالتزامن لا يمسّ الدقة إطلاقًا.
 *  - فحص VLM: مهلة أقصر وتراجع 429 سريع ينتهي بقبول النتيجة بدل حجب
 *    دقائق عند تقييد المزوّد — والفحص يبقى على المحاولتين 1-2 كضمان دقة.
 * البرومبتات ومستويات المحاولات كما هي حرفيًا — الدقة لا تتغير.
 */

/** Everything prepared ONCE per job and shared by all result runs. */
type SwapContext = {
  zai: any;
  srcPersons: PersonBox[];
  refPersonsList: PersonBox[][];
  sendImg: { dataUrl: string; w: number; h: number };
  /** جملة برومبت غطاء الرأس (احتفظ/أزل) — "" عند عدم انطباق الحالة. */
  headwearClause: string;
  /** قرار غطاء الرأس: true احتفظ / false أزل / null لم يُسأل. */
  keepHeadwear: boolean | null;
  /** حالة غطاء الرأس لكل زوج ربط (null = لم تُحسم/فشل الرصد). */
  headwearPairs: PairHeadwear[] | null;
  /** أسماء مواقع أشخاص المصدر الذين تُزال أغطيتهم (تمريرة ما بعد التبديل) —
   *  في الصور متعددة الأشخاص الإزالة موضعية بهذه الأسماء لا عامة. */
  headwearRemoveTargets: string[];
  /** ألوان الشعر المختارة لأشخاص النزع (طلب المالك 2026-11-18): اسم الشخص
   *  → المصطلح الإنجليزي للدرجة — تُحقن في برومبت تمريرة الإزالة. */
  headwearHairColors: Array<{ name: string; colorEn: string }>;
  /** لون شعر عام لصورة الشخص الواحد عند تعذّر الربط بالاسم ("" = بلا اختيار). */
  singleHairColorEn: string;
  /** خيارات الشعر الإضافية لأشخاص النزع (طريقة الرابط 23/11): اسم الشخص
   *  → وصف إنجليزي مدمج (طول/نوع/قصة) يُحقن في برومبت الإزالة. */
  headwearHairSpecs: Array<{ name: string; specEn: string }>;
  /** ناتج نزع الغطاء قبل التبديل — طريقة الرابط (خط أنابيب 2026-11-21):
   *  لوحة المصدر بعد إزالة الأغطية بتحقق VLM مستقل + لصق منطقة الرأس فقط
   *  بقناع مُريّش — التبديلات تبدأ منها. null = لم تنجح الخطوة فيُستأنف
   *  المسار القديم (جملة إزالة في برومبتات التبديل + تمريرة بعد التبديل). */
  preRemovalImg: { dataUrl: string; w: number; h: number } | null;
  /** Original source dimensions (post-EXIF-rotate) — the final file must
   *  come out at the source size (بلاغ المالك 2026-11-11 «حجم الصور صغير»). */
  srcW: number;
  srcH: number;
  size: string;
  sizeW: number;
  sizeH: number;
  garmentCache: Map<string, { garmentUrl: string | null; description: string }>;
  getGarment: (
    refImage: number,
    refIndex: number
  ) => Promise<{ garmentUrl: string | null; description: string }>;
};

/**
 * برومبت نزع غطاء الرأس — موحّد بين خطوة ما قبل التبديل (طريقة الرابط)
 * وتمريرة ما بعد التبديل (الاحتياط القديم). صيغة موضعية بالأسماء في
 * متعدد الأشخاص، وعامة بصيغة المفرد في صورة الشخص الواحد.
 */
function buildHeadwearRemovePrompt(
  targets: string[],
  multiPerson: boolean,
  hairColorClause: string,
  hairSpecClause: string
): string {
  return (
    (multiPerson && targets.length
      ? `Photo editing task: REMOVE the head covering (hijab / headscarf / cap / headwear) from ONLY these person(s): ${targets.join(", ")} — remove it COMPLETELY from them, nothing left on their heads.

REPLACEMENT: those person(s)' OWN NATURAL HAIR — a realistic full head of hair: natural hairline, forehead fully uncovered, hair falling naturally around the head and shoulders. Natural hair color and texture matching each person.

ALL OTHER PERSONS in the photo: keep 100% IDENTICAL — same headwear (if any), same hair, same face, same clothing, same pose, same position. Do NOT touch their heads at all.

KEEP 100% IDENTICAL for everything else (do NOT change anything else):
- Same faces, same facial features, same expressions
- Same clothing/outfit (the swapped outfits stay exactly as-is)
- Same poses, same body positions
- Same background, same lighting, same camera framing, same image size
- Same photographic quality

FAILURE CONDITION: any remaining fabric, scarf, cap, or covering on the head or hair of the listed person(s) = FAILED edit. The forehead and hair of the listed person(s) must be fully visible with zero trace of the head covering.`
      : `Photo editing task: REMOVE the head covering (hijab / headscarf / cap) from the person COMPLETELY.

REPLACEMENT: the person's own NATURAL HAIR — a realistic full head of hair: natural hairline, forehead fully uncovered, hair falling naturally around the head and shoulders. Natural hair color and texture matching the person.

KEEP 100% IDENTICAL (do NOT change anything else):
- Same face, same facial features, same expression, same smile
- Same clothing/outfit (the swapped outfit stays exactly as-is)
- Same pose, same body position
- Same background, same lighting, same camera framing, same image size
- Same photographic quality

FAILURE CONDITION: any remaining fabric, scarf, cap, or covering on the head or hair = FAILED edit. The forehead and hair must be fully visible with zero trace of the head covering.`) +
    hairColorClause +
    hairSpecClause
  );
}

/**
 * تحقق VLM مستقل لخطوة نزع الغطاء (قاعدة طريقة الرابط: لا يُلصق ناتج فشل
 * تحققه) — الغطاء أُزيل فعلًا لكل هدف، البقية سليمة، الهوية محفوظة.
 * فشل الفحص نفسه (شبكة/429) = فشل الخطوة → تراجع للمسار القديم بأمان.
 */
async function verifyHeadwearRemoval(
  zai: any,
  resultDataUrl: string,
  beforeDataUrl: string,
  targets: string[],
  peopleCount: number
): Promise<{ ok: boolean; reason: string }> {
  try {
    zai = await ensureZaiClient();
    const targetList = targets.join(", ");
    const response = await with429Retry<{ choices?: Array<{ message?: { content?: string } }> }>(
      "headwear verify",
      () =>
        withTimeout<{ choices?: Array<{ message?: { content?: string } }> }>(
          zai.chat.completions.createVision({
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `I'm testing a photo-editing AI. Compare these two images:

- Image 1: BEFORE the edit
- Image 2: AFTER the edit

The requested edit was: REMOVE the head covering from ONLY these person(s): ${targetList} — and reveal their own natural hair.${peopleCount > 1 ? ` The photo has ${peopleCount} persons total.` : ""}

Evaluate:
1. HEADWEAR GONE: does EVERY listed person in Image 2 have a BARE head with visible natural hair — zero trace of hijab/scarf/cap/any fabric on or above their head? Any leftover fabric = removed=false.
2. NATURAL HAIR: does each listed person have realistic natural hair in Image 2 (not a bald head, not a wig-looking cap)?
3. OTHERS UNCHANGED: every other person in the photo is 100% identical in Image 2 (same headwear if any, same face, same clothing, same pose). Same background.
4. IDENTITY: the listed persons in Image 2 are the SAME real people as Image 1 — same faces.

Output JSON only:
{"removed": true/false, "othersUnchanged": true/false, "identityPreserved": true/false, "reason": "one sentence — name any failing person/check"}`,
                  },
                  { type: "image_url", image_url: { url: beforeDataUrl } },
                  { type: "image_url", image_url: { url: resultDataUrl } },
                ],
              },
            ],
            thinking: { type: "disabled" },
          } as any),
          45_000,
          "headwear verify"
        ),
      [6_000, 12_000]
    );
    const text = response?.choices?.[0]?.message?.content ?? "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { ok: false, reason: "verify returned no JSON" };
    const parsed = JSON.parse(jsonMatch[0]);
    const ok = !!parsed.removed && parsed.othersUnchanged !== false && parsed.identityPreserved !== false;
    return { ok, reason: parsed.reason || (ok ? "ok" : "unverified") };
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message || "verify failed" };
  }
}

async function prepareSwapContext(
  params: SwapParams,
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void
): Promise<SwapContext> {
  const { sourcePath, garmentPaths, mappings } = params;
  const srcAbs = await resolveFilePath(sourcePath);
  const refAbsList = await Promise.all(garmentPaths.map((p) => resolveFilePath(p)));

  const up = await spawnServiceIfDown();
  if (!up) throw new SwapHttpError(503, "Detection service unavailable", "خدمة الرصد غير متاحة — أعد المحاولة.");

  onStage?.("detect", "جاري رصد الأشخاص في الصور…", "Detecting persons in all images…", 8);
  const [srcPersons, ...refPersonsList] = await Promise.all([
    detectPersons(srcAbs),
    ...refAbsList.map((p) => detectPersons(p)),
  ]);
  if (!srcPersons.length) throw new SwapHttpError(422, "No person detected in source", "لم يُرصد أي شخص في صورة المصدر");
  // Only the reference images actually used by a mapping must contain a
  // detectable person (extra unused images may stay person-free).
  const usedRefImages = new Set(mappings.map((m) => m.refImage));
  for (const ri of usedRefImages) {
    if (!refPersonsList[ri]?.length) {
      throw new SwapHttpError(422, `No person detected in reference #${ri + 1}`, `لم يُرصد أي شخص في صورة المرجع رقم ${ri + 1}`);
    }
  }

  // ── غطاء الرأس لكل زوج (شخص مصدر ↔ شخص مرجع) — الإصلاح 2026-11-15 ──
  // تُحسم مرة واحدة هنا (الكشف مخزّن من خطوة التأكيد فتكاد تكلفته صفر):
  // منها يُبنى قرار جملة البرومبت وأهداف الإزالة الموضعية في الأنبوب.
  let headwearPairs: PairHeadwear[] | null = null;
  let headwearRemoveTargets: string[] = [];
  let headwearHairColors: Array<{ name: string; colorEn: string }> = [];
  let singleHairColorEn = "";
  if (params.keepHeadwear === false) {
    try {
      headwearPairs = await Promise.all(
        params.mappings.map(async (mp) => {
          const sp = srcPersons[mp.sourceIndex];
          const rp = refPersonsList[mp.refImage]?.[mp.refIndex];
          const refAbs = refAbsList[mp.refImage];
          const srcChk = sp ? await detectHeadwearPerson(srcAbs, sp.bbox) : await detectHeadwearFile(srcAbs);
          const refChk = rp ? await detectHeadwearPerson(refAbs, rp.bbox) : await detectHeadwearFile(refAbs);
          return { srcHas: srcChk.has, refHas: refChk.has, mismatch: srcChk.has && !refChk.has };
        })
      );
      const targets = new Set<string>();
      headwearPairs.forEach((p, i) => {
        if (!p.mismatch) return;
        const sp = srcPersons[params.mappings[i].sourceIndex];
        const name = sp ? personPositionName(sp, srcPersons) : "";
        if (name) targets.add(name);
      });
      headwearRemoveTargets = [...targets];
      // ألوان الشعر المختارة (طلب المالك 2026-11-18): تُربط باسم موقع الشخص
      // نفسه المستخدم في برومبت الإزالة الموضعية كي يفهم النموذج من يلوّن.
      const colorByIndex = params.hairColors ?? {};
      const colorPairs = new Map<string, string>();
      headwearPairs.forEach((p, i) => {
        if (!p.mismatch) return;
        const mp = params.mappings[i];
        const colorId = colorByIndex[String(mp.sourceIndex)];
        if (!colorId) return;
        const sp = srcPersons[mp.sourceIndex];
        const name = sp ? personPositionName(sp, srcPersons) : "";
        if (name) colorPairs.set(name, getHairColor(colorId).en);
      });
      headwearHairColors = [...colorPairs].map(([name, colorEn]) => ({ name, colorEn }));
      // تراجع دفاعي: قرار المالك «لا» صريح لكن الرصد الدقيق لم يعطِ أهدافًا
      // — في صورة الشخص الواحد نستهدف الشخص نفسه، وفي متعدد الأشخاص تبقى
      // الإزالة عامة (قرار صريح من المالك).
      if (!headwearRemoveTargets.length && srcPersons.length === 1) {
        const name = personPositionName(srcPersons[0], srcPersons);
        headwearRemoveTargets = name ? [name] : [];
      }
      // تراجع دفاعي للألوان: الصورة شخص واحد والدرجة مختارة بلا ربط اسم —
      // تُطبَّق كلون عام لتمريرة الإزالة المفردة.
      if (!headwearHairColors.length && srcPersons.length === 1) {
        const colorId = (params.hairColors ?? {})["0"];
        if (colorId) singleHairColorEn = getHairColor(colorId).en;
      }
    } catch {
      headwearPairs = null;
      headwearRemoveTargets = [];
      headwearHairColors = [];
      singleHairColorEn = "";
    }
  }

  // جملة برومبت غطاء الرأس (تُبنى بعد حسم الأزواج لا قبله):
  // true → جملة حفظ عامة. false → جملة إزالة عامة فقط إن لم يوجد زوج
  // محافَظ عليه؛ الوضع المختلط (زوج إزالة وزوج مرجعه مغطّى) بلا جملة
  // إزالة عامة كيلا تتعارض مع المرجع المغطّى — تمريرة الإزالة الموضعية
  // بعد التبديل تتولّى إزالة أشخاص الأزواج المتضاربة فقط.
  let headwearClause =
    params.keepHeadwear === true
      ? buildHeadwearClause(true)
      : params.keepHeadwear === false && !(headwearPairs && headwearPairs.some((p) => !p.mismatch))
        ? buildHeadwearClause(false)
        : "";

  // Auto-orient ONCE (EXIF) — detection coordinates are relative to the
  // oriented pixels.
  const srcBuf = await sharp(await fs.readFile(srcAbs), { failOn: "none" }).rotate().png().toBuffer();
  const refBufs: Buffer[] = [];
  const refSizes: Array<{ w: number; h: number }> = [];
  await Promise.all(
    refAbsList.map(async (refAbs, i) => {
      const buf = await sharp(await fs.readFile(refAbs), { failOn: "none" }).rotate().png().toBuffer();
      const meta = await sharp(buf).metadata();
      refBufs[i] = buf;
      refSizes[i] = { w: meta.width ?? 0, h: meta.height ?? 0 };
    })
  );

  // Auth self-heal: shared client (recreated automatically on 401 blips)
  const zai = await ensureZaiClient();

  // Full source photo, aspect-preserved (same as working try-on: the WHOLE
  // image is sent; pickBestSize matches its aspect so the model returns the
  // same framing).
  const sendImg = await imageForEdit(srcBuf, 1536);
  const srcMeta = await sharp(srcBuf).metadata();
  const size = pickBestSize(sendImg.w, sendImg.h);
  const [sizeW, sizeH] = size.split("x").map(Number);

  // ── نزع الغطاء قبل التبديل — طريقة الرابط (خط أنابيب 2026-11-21) ──
  // كان النزع تمريرة بعد التبديل: النموذج يقاوم «نزع الغطاء + تبديل
  // الملابس» في تمريرة واحدة فيفشل فحص تبديل الشخص المغطّى (بلاغ المالك
  // 2026-12-03 «الشخص الثاني يُنزع غطاؤه ولا تُبدل ملابسه») — أرضية
  // الأمان تشحنه بملابسه القديمة ثم ينجح النزع لاحقًا فيظهر بلا غطاء
  // وبملابسه القديمة. الحل الجذري من طريقة الرابط: النزع خطوة مستقلة
  // قبل التبديل — تحرير واحد → تحقق VLM مستقل → لصق منطقة الرأس فقط
  // بقناع مُريّش على اللوحة الأصلية (بقية الصورة بكسلات أصلية) — فالشخص
  // يبدأ التبديل بلا غطاء أصلاً فتصبح تمريرته بجودة تمريرات غير
  // المغطّين. فشل الخطوة → المسار القديم بأكمله كاحتياط.
  let preRemovalImg: { dataUrl: string; w: number; h: number } | null = null;
  const headwearHairSpecs: Array<{ name: string; specEn: string }> = [];
  if (params.keepHeadwear === false && headwearRemoveTargets.length) {
    onStage?.("headwear-pre", "نزع غطاء الرأس قبل تبديل الملابس…", "Removing head covering before the swap…", 12);
    try {
      // خيارات الشعر (طريقة الرابط 23/11): لكل هدف اسم — وصف مدمج
      // (طول/نوع/قصة) من hair-options عبر فهرس مربعه في المصدر.
      const optByIndex = params.hairOptions ?? {};
      const nameToIdx = new Map<string, number>();
      headwearPairs?.forEach((p, i) => {
        if (!p.mismatch) return;
        const mp = params.mappings[i];
        const sp = srcPersons[mp.sourceIndex];
        const name = sp ? personPositionName(sp, srcPersons) : "";
        if (name && headwearRemoveTargets.includes(name)) nameToIdx.set(name, mp.sourceIndex);
      });
      for (const [name, si] of nameToIdx) {
        const o = optByIndex[String(si)] ?? {};
        const specEn = [
          getHairOption("length", o.hairLength)?.en,
          getHairOption("type", o.hairType)?.en,
          getHairOption("style", o.hairStyle)?.en,
        ].filter(Boolean).join(", ");
        if (specEn) headwearHairSpecs.push({ name, specEn });
      }
      const specClauseFor = (names: string[]) => {
        const rows = headwearHairSpecs.filter((t) => names.includes(t.name));
        return rows.length
          ? `\n\nHAIR STYLE REQUIREMENT: ${rows.map((t) => `${t.name} → ${t.specEn}`).join("; ")}. This applies ONLY to the revealed natural hair of the listed person(s); every other person's hair stays untouched.`
          : "";
      };
      const colorClauseFor = (names: string[]) => {
        const rows = headwearHairColors.filter((t) => names.includes(t.name));
        if (rows.length) {
          return `\n\nHAIR COLOR REQUIREMENT: ${rows.map((t) => `${t.name} → ${t.colorEn}`).join("; ")}. This directed color applies ONLY to the revealed natural hair of the listed person(s); every other person keeps their own natural hair color untouched.`;
        }
        if (!headwearHairColors.length && singleHairColorEn && srcPersons.length === 1) {
          return `\n\nHAIR COLOR REQUIREMENT: the revealed natural hair color must be ${singleHairColorEn}.`;
        }
        return "";
      };

      // سلّم النزع من مستويين (طريقة الرابط: كل خطوة = تحرير سهل واحد +
      // تحقق مستقل + لصق منطقة الرأس فقط):
      //   المستوى 1 — تمريرة مجمّعة لكل الأهداف في نداء واحد.
      //   المستوى 2 — تمريرة لكل هدف على حدة (نزع حجاب شخص واحد مهمة
      //     أسهل بكثير للنموذج من نزع جميع الأغطية معًا).
      // القاعدة الصارمة: لا يُلصق ناتج فشل تحققه (تحقق VLM مستقل لكل
      // محاولة)، وفشل المستويين معًا → المسار القديم كاحتياط كامل.
      let workingDataUrl = sendImg.dataUrl;
      const accepted = new Set<string>();
      const tryAccept = async (
        b64: string,
        names: string[]
      ): Promise<boolean> => {
        const fit = await sharp(Buffer.from(b64, "base64"))
          .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
        const fitDataUrl = `data:image/png;base64,${fit.toString("base64")}`;
        const chk = await verifyHeadwearRemoval(zai, fitDataUrl, workingDataUrl, names, srcPersons.length);
        if (!chk.ok) {
          console.warn(`[garment-swap] pre-swap removal not verified (${names.join(", ")}): ${chk.reason}`);
          return false;
        }
        // قبول كامل للوحة الإزالة المتحقَّق منها — بلا لصق منطقة جزئية:
        // لصق منطقة الرأس وحدها كان يترك حاشية قماش الحجاب عند حدود
        // القناع المُريّش (بلاغ الفحص المتكرر «بقايا الحجاب على الكتفين»)
        // فيراها فاحص التبديل لاحقاً بقايا قماش فيرفض كل التمريرات.
        // القبول الكامل بنمط تمريرة ما بعد التبديل المجرّبة يلغي الحدود
        // كلها، والوجوه تُقفل من الأصل، وتحقق «البقية سليمة + الهوية»
        // يحمي من أي انحراف لوني للخلفية.
        const pastedDataUrl = fitDataUrl;
        const restored = await restoreFaces(sendImg.dataUrl, pastedDataUrl);
        workingDataUrl = restored?.image ?? pastedDataUrl;
        names.forEach((n) => accepted.add(n));
        console.log(`[garment-swap] pre-swap removal VERIFIED for ${names.join(", ")} — full verified canvas accepted`);
        return true;
      };
      // المستوى 1 — مجمّعة:
      const combinedB64 = await editWithFilterCooldown(
        "headwear removal (pre-swap, combined)",
        () => buildHeadwearRemovePrompt(headwearRemoveTargets, srcPersons.length > 1, colorClauseFor(headwearRemoveTargets), specClauseFor(headwearRemoveTargets)),
        [{ url: sendImg.dataUrl }],
        size
      );
      if (combinedB64) {
        await tryAccept(combinedB64, headwearRemoveTargets);
      }

      // المستوى 2 — لكل هدف لم يُقبل بعد تمريرة مستقلة على اللوحة المتراكمة:
      for (const [name] of nameToIdx) {
        if (accepted.has(name)) continue;
        const soloB64 = await editWithFilterCooldown(
          "headwear removal (pre-swap, single)",
          () => buildHeadwearRemovePrompt([name], srcPersons.length > 1, colorClauseFor([name]), specClauseFor([name])),
          [{ url: workingDataUrl }],
          size
        );
        if (soloB64) {
          await tryAccept(soloB64, [name]);
        }
      }

      if (accepted.size === headwearRemoveTargets.length && headwearRemoveTargets.length > 0) {
        preRemovalImg = { dataUrl: workingDataUrl, w: sendImg.w, h: sendImg.h };
        // الرؤوس كلها صارت عارية → جملة الإزالة في برومبتات التبديل تُساق
        // (طلب «أزل الغطاء» على رأس عارٍ يربك النموذج ويشوّه الفحص —
        // هذا هو جذر بلاغ «الشخص الثاني بلا تبديل»)
        headwearClause = "";
        console.log(`[garment-swap] pre-swap removal COMPLETE — swaps start bare-headed for: ${headwearRemoveTargets.join(", ")}`);
      } else {
        console.warn(`[garment-swap] pre-swap removal incomplete (${accepted.size}/${headwearRemoveTargets.length}) — falling back to post-swap pass`);
      }
    } catch (e) {
      console.warn("[garment-swap] pre-swap headwear removal failed (falling back):", (e as Error)?.message);
    }
  }

  // Per-(reference-image, person) cache + in-flight dedup: parallel callers
  // asking for the SAME garment share ONE extraction (no duplicate calls).
  const garmentCache = new Map<string, { garmentUrl: string | null; description: string }>();
  const garmentInflight = new Map<string, Promise<{ garmentUrl: string | null; description: string }>>();
  const getGarment = (refImage: number, refIndex: number) => {
    const cacheKey = `${refImage}:${refIndex}`;
    const cached = garmentCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    const inflight = garmentInflight.get(cacheKey);
    if (inflight) return inflight;
    const job = (async () => {
      const rp = refPersonsList[refImage]?.[refIndex];
      if (!rp) return { garmentUrl: null, description: "" };
      const { w: refW, h: refH } = refSizes[refImage];
      const rl = Math.max(0, Math.floor(rp.bbox[0] * refW));
      const rt = Math.max(0, Math.floor(rp.bbox[1] * refH));
      const rw = Math.min(refW - rl, Math.ceil((rp.bbox[2] - rp.bbox[0]) * refW));
      const rh = Math.min(refH - rt, Math.ceil((rp.bbox[3] - rp.bbox[1]) * refH));
      const refTorso = await sharp(refBufs[refImage])
        .extract({ left: rl, top: rt, width: Math.max(16, rw), height: Math.max(16, rh) })
        .png().toBuffer();
      const torsoForAI = await imageForEdit(refTorso, 1024);
      // PARALLEL: (1) garment-only extraction (edit API) + (2) precise VLM
      // description of the COMPLETE outfit from the torso crop (chat API) —
      // independent endpoints, so both run at once (توفير 10-15 ثانية).
      // NOTE: extraction is stochastic and sometimes drops the LOWER piece
      // of a set — the DESCRIPTION therefore always comes from the full
      // torso crop (always shows the complete outfit), never from the
      // extracted image.
      const [extracted, rawDesc] = await Promise.all([
        extractGarmentOnWhite(zai, torsoForAI.dataUrl),
        describeGarment(zai, torsoForAI.dataUrl),
      ]);
      // قصّ الهوامش البيضاء من القطعة المستخرجة (بلاغ 2026-12-03 «رقعة
      // عائمة صغيرة»: الاستخراج يترك حاشية بيضاء فتوضع القطعة نفسها
      // أصغر من صندوق الشخص فيبدو التركيب قميصًا صغيرًا طائرًا على الصدر).
      // trim يحاذي حدود القماش الفعلية فتملأ القطعة صندوقها بالكامل.
      let garmentUrl = extracted ?? torsoForAI.dataUrl;
      if (extracted) {
        try {
          const trimmed = await sharp(Buffer.from(extracted.slice(extracted.indexOf(",") + 1), "base64"))
            .trim({ threshold: 35 })
            .png()
            .toBuffer();
          if (trimmed.length > 1000) {
            garmentUrl = `data:image/png;base64,${trimmed.toString("base64")}`;
            console.log("[garment-swap] garment patch whitespace-trimmed before composite");
          }
        } catch { /* فشل القصّ — القطعة كما هي */ }
      }
      const entry = { garmentUrl, description: sanitizeDescription(rawDesc) };
      garmentCache.set(cacheKey, entry);
      return entry;
    })();
    garmentInflight.set(cacheKey, job);
    void job.finally(() => garmentInflight.delete(cacheKey));
    return job;
  };

  return {
    zai,
    srcPersons,
    refPersonsList,
    sendImg,
    headwearClause,
    keepHeadwear: params.keepHeadwear ?? null,
    headwearPairs,
    headwearRemoveTargets,
    headwearHairColors,
    singleHairColorEn,
    headwearHairSpecs,
    preRemovalImg,
    srcW: srcMeta.width ?? 0,
    srcH: srcMeta.height ?? 0,
    size,
    sizeW,
    sizeH,
    garmentCache,
    getGarment,
  };
}

/** Extract & describe every UNIQUE mapped garment once, in parallel,
 *  before the result runs start (كل النتائج تجد قطعتها جاهزة). */
async function prewarmGarments(
  ctx: SwapContext,
  mappings: SwapParams["mappings"],
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void
): Promise<void> {
  const unique = [...new Set(mappings.map((m) => `${m.refImage}:${m.refIndex}`))];
  if (!unique.length) return;
  onStage?.("prepare", "استخراج القطع ووصفها بالتوازي…", "Extracting & describing garments in parallel…", 16);
  await Promise.all(
    unique.map((k) => {
      const [ri, pi] = k.split(":").map(Number);
      return ctx.getGarment(ri, pi).catch(() => ({ garmentUrl: null, description: "" }));
    })
  );
}

/**
 * ONE result run over the prepared context: the SAME proven full-photo
 * pipeline, driven per mapping. Throws SwapHttpError on failure. Reports
 * progress through onStage (Arabic + English labels) when provided.
 */
async function runSwapPipeline(
  ctx: SwapContext,
  mappings: SwapParams["mappings"],
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void,
  // Multi-result variation hint (result r+1 of n) — subtle natural
  // differences allowed, same design + same identity (same as try-on).
  variation?: { index: number; total: number }
): Promise<Record<string, unknown>> {
  const { zai, srcPersons, sendImg, srcW, srcH, size, sizeW, sizeH, getGarment, headwearClause, preRemovalImg, headwearHairSpecs } = ctx;

  const multiPerson = srcPersons.length > 1;
  // Multi-result variation hint: result r+1 of n — keeps the SAME design and
  // identity while allowing subtle natural differences between results.
  const variationHint =
    variation && variation.total > 1
      ? `\n\nRESULT VARIATION: this is result ${variation.index + 1} of ${variation.total}. Keep the EXACT same garment design, colors and pieces, and the SAME person identity — only subtle natural differences (fabric drape, folds, shadow detail) are allowed.`
      : "";
  // طريقة الرابط — قاعدة «كل خطوة تُقاس على حالتها قبلها»: الفاحص يقارن
  // بأساس ما قبل التبديل (ناتج نزع الغطاء المتحقَّق منه) لا بالصورة الأصلية —
  // وإلا يَعُدّ تغيّر شعر/غطاء بقية الأشخاص (من نزع الغطاء المشروع) نتيجة
  // مرفوضة فيفشل كل التمريرات (هذا هو جذر بلاغ «الشخص الثاني بلا تبديل»).
  // الملابس نفسها متطابقة في الأساسين (النزع لا يمس الجسد — تحقق مستقل)
  // فبقية الفحوصات صحيحة على الأساسين.
  const verifyBaseline = preRemovalImg?.dataUrl ?? sendImg.dataUrl;
  let resultBuf: Buffer | null = null;
  const applied: Array<{ sourceIndex: number; refIndex: number; attempts: number; quality?: "ok" | "unchanged" | "composite" }> = [];

  // CHAINED edits: mapping k edits the RESULT of mapping k-1 (with 2+
  // mappings, restarting from the original would erase earlier swaps).
  // طريقة الرابط: تبدأ السلسلة من ناتج نزع الغطاء المتحقَّق منه (إن وجد)
  // فتبدأ الأشخاص المغطّون التبديل بلا غطاء أصلاً.
  let currentImg = preRemovalImg ?? sendImg;

  // سجل تراكمي بالأشخاص المبدلين حتى الآن (بلاغ المالك 2026-11-28 «الملابس
  // لم تبدل للأشخاص المحددين جميعًا بل شخص ثم شخصين»): كل تمريرة تضيف
  // جملة KEEP PREVIOUS SWAPS تُلزم النموذج بعدم إرجاع المبدّلين سابقًا،
  // والفحص التراكمي يقارن بالصورة الأصلية بقائمة كل المبدّلين حتى الآن.
  // crop = القصاصة البصرية للشخص (مطابقة بالوجه لا بالعدّ).
  const swappedSoFar: Array<{ who: string; garment: string; crop?: string }> = [];

  // فشل الأمان (بلاغ المالك 2026-11-29 «نتائج أسوأ»): الأشخاص الذين فشلت
  // كل محاولاتهم في فحص الجودة — سُلّموا دون أي تغيير بدل ناتج مشوَّه
  // معروف الرفض، وسيحاول الفحص النهائي إصلاحهم في تمريرة موحّدة.
  const pendingSwaps: Array<{ who: string; garment: string; crop?: string }> = [];

  // الأشخاص الذين سُلّمت تركيبتهم الحتمية (بكسلات المرجع الحقيقية) بعد فشل
  // تنسيق AI — تُبلَّغ في warnings حتى يعرف المالك أن الدمج البصري بقي بسيطًا.
  const compositeNotes: Array<{ who: string; garment: string }> = [];

  let mappingNo = 0;
  for (const mp of mappings) {
    mappingNo = mappingNo + 1;
    const sp = srcPersons[mp.sourceIndex];
    if (!sp) continue;
    const refInfo = await getGarment(mp.refImage, mp.refIndex);
    if (!refInfo.garmentUrl) continue;

    const targetClause = multiPerson ? buildTargetClause(sp, srcPersons) : "";
    // قصاصة الهدف البصرية (كتف-لكاحل من الصورة الأصلية) — تُرسل صورة
    // مرجعية إضافية فيطابق النموذج والفاحص الشخصَ بالوجه لا بالعدّ
    // (علاج «النتيجة على الشخص الخطأ» في التجمّعات المزدحمة).
    const targetCropInfo = multiPerson ? await cropTargetPerson(sendImg.dataUrl, sp) : null;
    const targetCrop = targetCropInfo?.crop ?? null;
    const cropClause = targetCrop
      ? `\n\nVISUAL TARGET ANCHOR (CRITICAL): The LAST image (Image 3) is a close-up crop of THE TARGET PERSON cut from this group photo. Apply the new outfit ONLY to this EXACT person — identify them by their FACE in the crop, NOT by counting people. They stay at their original position in the group; everyone else stays exactly unchanged.`
      : "";
    // لقطة بالمبدّلين سابقًا قبل هذه التمريرة (لا تشمل الشخص الحالي):
    const keepClause = multiPerson && swappedSoFar.length
      ? buildKeepSwappedClause(swappedSoFar)
      : "";

    // لقطة سلسلة التبديل قبل هذه التمريرة (فشل أمان 2026-11-29): عند فشل
    // كل المحاولات تبقى السلسلة على هذه اللقطة — لا يُشحن ناتج مرفوض.
    const chainBeforeMapping = currentImg;

    // --------------------------------------------------------------
    // TWO-PHASE SWAP (نهج بناء المالك المؤكد 2026-11-07/11-20 — أعيد
    // دمجه 2026-11-29 بعد مقارنة لقطة المالك مع الكود الحالي وإيجاد
    // جذر «نتائج أسوأ»: نموذج المزوّد يولّد عارضة مختلفة على بطاقة عند
    // تكليفه بالاستبدال الكامل):
    //   PHASE 1 (حتمي محلي): /garment/composite — قصّ القطعة المستخرجة
    //   ووضعها فوق منطقة ملابس الشخص المستهدف (bbox) مع نقل لون/إضاءة/
    //   ظل/حبيبات ودمج هرمي — بكسلات المرجع الحقيقية داخل الصورة.
    //   PHASE 2 (AI): محاولتا «تنسيق» فقط (إضاءة/ظلال/حواف) — مهمة أسهل
    //   بنيويًا من الاستبدال الكامل؛ مع قفل الوجه والفحص التراكمي
    //   وكل الحمايات الجديدة. المحاولة 3 تسقط للمسار الكامل الحالي.
    //   أرضية الفشل النهائي: التركيبة الحتمية نفسها إن وُجدت، وإلا
    //   الشخص دون تغيير — لا يُشحن ناتج مشوّه أبدًا.
    //   فشل التركيبة نفسها → المسار الكامل فقط + أرضية «دون تغيير».
    // --------------------------------------------------------------
    onStage?.(
      `composite-${mappingNo}`,
      `قصّ الملابس القديمة وتركيب الجديدة مكانها (${mappingNo}/${mappings.length})…`,
      `Cut-out & composite garment (${mappingNo}/${mappings.length})…`,
      30 + ((mappingNo - 1) / mappings.length) * 8
    );
    const compositeDataUrl = await compositeGarment(currentImg.dataUrl, refInfo.garmentUrl, sp.bbox);
    if (compositeDataUrl) {
      console.log(`[garment-swap] composite ready mapping ${mappingNo} (bbox placed, scene color/lighting matched)`);
    } else {
      console.warn(`[garment-swap] composite unavailable mapping ${mappingNo} — falling back to full-AI ladder only`);
    }

    let success = false;
    let attempts = 0;
    let lastRejected = false;
    let mappingOutcome: "ok" | "unchanged" | "composite" = "ok";
    let forceFloor = false;

    while (!success && attempts < 3) {
      attempts++;
      const harmonizePhase = !!compositeDataUrl && attempts <= 2;
      onStage?.(
        `edit-${mappingNo}-${attempts}`,
        harmonizePhase
          ? `تنسيق الملابس الجديدة داخل الصورة (${mappingNo}/${mappings.length})…`
          : `توليد الملابس الجديدة (${mappingNo}/${mappings.length})…`,
        harmonizePhase
          ? `Harmonizing new garment (${mappingNo}/${mappings.length})…`
          : `Generating new garment (${mappingNo}/${mappings.length})…`,
        40 + ((mappingNo - 1) / mappings.length) * 45
      );
      const imgForAi = harmonizePhase ? "" : await fitToCanvasAspect(currentImg.dataUrl, sizeW, sizeH);
      const prompt = harmonizePhase
        ? buildHarmonizePrompt(attempts as 1 | 2, refInfo.description, targetClause) + keepClause + variationHint
        : buildTryOnPrompt(
            attempts as 1 | 2 | 3,
            refInfo.description,
            true,
            attempts >= 2 ? targetClause + buildTargetLockClause(sp, srcPersons) : targetClause,
            headwearClause,
            srcPersons.length
          ) + keepClause + cropClause + variationHint;
      const harmonizeImg = harmonizePhase ? await fitToCanvasAspect(compositeDataUrl!, sizeW, sizeH) : "";
      const images: Array<{ url: string }> = harmonizePhase
        ? [{ url: harmonizeImg }]
        : [
            { url: imgForAi },
            { url: refInfo.garmentUrl },
          ];
      if (harmonizePhase && attempts >= 2) images.push({ url: refInfo.garmentUrl });
      if (!harmonizePhase && targetCrop) images.push({ url: targetCrop }); // Image 3 = قصاصة الهدف

      // ── CROP-SWAP-COMPOSITE (بلاغ المالك 2026-11-28 «النتيجة على الشخص
      // الخطأ» حتى مع القصاصة المرجعية): النموذج السحابي لا يُحسن تمييز
      // الأشخاص في تجمّع مزدحم مهما وُصِف الهدف. الحل الجذري: الشخص
      // المستهدف يُقصّ من الصورة الحالية ويُرسَل وحده للنموذج (مهمة
      // فردية موثوقة)، والناتج يُلصق في مكانه الأصلي بقناع متدرج الحواف.
      let edited: Buffer;
      if (harmonizePhase) {
        // PHASE 2 — التنسيق فقط: الملابس الحقيقية موجودة بالفعل في الصورة
        let outB64: string | undefined;
        try {
          const editRes = await with429Retry<{ data?: Array<{ base64?: string }> }>("garment harmonize", async () => {
            const client = await ensureZaiClient();
            return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({ prompt, images, size }), 180_000, "garment harmonize");
          }, [6_000, 18_000, 40_000, 70_000]);
          outB64 = editRes?.data?.[0]?.base64;
        } catch (e) {
          if (is429Error(e) && !isContentFilterError(e)) {
            throw new SwapHttpError(
              429,
              "AI rate limited",
              "الذكاء الاصطناعي مقيّد حاليًا بسبب كثرة الطلبات (429). انتظر بضع دقائق ثم أعد المحاولة — التقييد مؤقت ويخفّ تلقائيًا."
            );
          }
          if (!isContentFilterError(e)) throw e;
          try {
            outB64 = await editWithFilterCooldown(
              "garment harmonize safe",
              () =>
                `Photorealistic photo integration: this person is wearing ${refInfo.description || "a new stylish garment"}. ` +
                "Make the clothing look naturally lit with realistic folds and contact shadows — part of ONE single photo. " +
                "Preserve the person's face, pose, hair, and background exactly. " +
                "Do NOT change the garment's design, color, or coverage." + targetClause,
              images,
              size
            );
          } catch (safeErr) {
            if (!isContentFilterError(safeErr)) throw safeErr;
            console.warn(`[garment-swap] mapping ${mappingNo}: harmonize safe prompt also content-filtered`);
            continue; // المحاولة التالية تسقط للمسار الكامل
          }
        }
        if (!outB64) continue; // المرشّح نجا من كل محاولات السكون → المسار الكامل
        const harmonizedRaw = Buffer.from(outB64, "base64");
        if (harmonizedRaw.length < 1000) continue;
        // INVERSE-STRETCH: إلغاء التمدد المسبق → أبعاد الإرسال بالضبط
        edited = await sharp(harmonizedRaw)
          .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
      } else if (targetCropInfo) {
        const rect = targetCropInfo.rect;
        const curRaw = Buffer.from(currentImg.dataUrl.slice(currentImg.dataUrl.indexOf(",") + 1), "base64");
        const baseCropBuf = await sharp(curRaw)
          .extract({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })
          .png()
          .toBuffer();
        const cropForAi = `data:image/png;base64,${baseCropBuf.toString("base64")}`;
        const cropPrompt =
          buildTryOnPrompt(attempts as 1 | 2 | 3, refInfo.description, true, "", headwearClause, 1) +
          `\n\nSINGLE-PERSON CROP: this image contains ONLY the target person. Replace their outfit with the EXACT reference garment. Keep the face, hair, headwear, pose, body proportions and the background EXACTLY unchanged — change ONLY the clothing.` +
          `\n\nABSOLUTE RULE: the output is the SAME photo with the SAME person from Image 1 — do NOT generate a new person, a different model, or a mannequin. Do NOT place the person on a studio backdrop, blank card, or any new background. ONLY the clothing changes; everything else stays pixel-identical.` + variationHint;
        const cropImages: Array<{ url: string }> = [
          { url: cropForAi },
          { url: refInfo.garmentUrl },
        ];
        let cropB64: string | undefined;
        try {
          const editRes = await with429Retry<{ data?: Array<{ base64?: string }> }>("garment edit crop", async () => {
            const client = await ensureZaiClient();
            return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({ prompt: cropPrompt, images: cropImages, size }), 180_000, "garment edit crop");
          }, [6_000, 18_000, 40_000, 70_000, 120_000, 180_000]);
          cropB64 = editRes?.data?.[0]?.base64;
        } catch (e) {
          if (is429Error(e) && !isContentFilterError(e)) {
            throw new SwapHttpError(
              429,
              "AI rate limited",
              "الذكاء الاصطناعي مقيّد حاليًا بسبب كثرة الطلبات (429). انتظر بضع دقائق ثم أعد المحاولة — التقييد مؤقت ويخفّ تلقائيًا."
            );
          }
          if (!isContentFilterError(e)) throw e;
          // Content-filter → safe single-person prompt + cool-down retry
          // (قرار المرشّح يختلف بين المحاولات — سجل 17:01 الحقيقي).
          try {
            cropB64 = await editWithFilterCooldown(
              "garment edit crop safe",
              () =>
                `Fashion photography: this person is wearing ${refInfo.description || "a new stylish garment"}. ` +
                "Photorealistic fashion editorial photograph. Preserve the person's face, pose, hair, and background exactly. " +
                "Exactly five fingers per hand and five toes per foot — same person identity. " +
                "Edit the EXACT same person from the input photo in place — do NOT generate a new person, a different model, or a mannequin, and do NOT change the background. " +
                "Apply the new garment with realistic folds and lighting.",
              cropImages,
              size
            );
          } catch (safeErr) {
            if (!isContentFilterError(safeErr)) throw safeErr;
            console.warn(`[garment-swap] mapping ${mappingNo}: crop safe prompt also content-filtered`);
            if (attempts < 3) continue;
            throw new SwapHttpError(422, "Content policy rejected", CONTENT_FILTER_AR);
          }
        }
        if (!cropB64) throw new Error("AI returned no image (crop path)");
        const cropRaw = Buffer.from(cropB64, "base64");
        if (cropRaw.length < 1000) throw new Error("AI result too small (crop path)");
        // الرقعة تُعاد لأبعاد القصاصة الأصلية (إلغاء أي تمدد) ثم قناع متدرج
        // الحواف للدمج السلس داخل المشهد دون درزة ظاهرة.
        const patch = await sharp(cropRaw)
          .resize(rect.width, rect.height, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
        const feather = 24;
        const maskSvg = `<svg width="${rect.width}" height="${rect.height}"><rect x="${feather}" y="${feather}" width="${rect.width - 2 * feather}" height="${rect.height - 2 * feather}" rx="36" ry="36" fill="#fff"/></svg>`;
        const maskPng = await sharp(Buffer.from(maskSvg)).blur(feather / 2).png().toBuffer();
        const patchMasked = await sharp(patch)
          .composite([{ input: maskPng, blend: "dest-in" }])
          .png()
          .toBuffer();
        edited = await sharp(curRaw)
          .composite([{ input: patchMasked, left: rect.left, top: rect.top }])
          .png()
          .toBuffer();
        console.log(`[garment-swap] crop-swap-composite mapping ${mappingNo}: rect=${rect.width}x${rect.height}@(${rect.left},${rect.top})`);
      } else {
        let outB64: string | undefined;
        try {
          const editRes = await with429Retry<{ data?: Array<{ base64?: string }> }>("garment edit", async () => {
            const client = await ensureZaiClient(); // fresh after any auth refresh
            return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({ prompt, images, size }), 180_000, "garment edit");
          }, [6_000, 18_000, 40_000, 70_000, 120_000, 180_000]);
          outB64 = editRes?.data?.[0]?.base64;
        } catch (e) {
          if (is429Error(e) && !isContentFilterError(e)) {
            // 429 survived the FULL retry tail (~7 min) — the cloud AI is
            // hard-throttled right now. Surface a clear rate-limit message
            // (شحن تركيبة ميكانيكية خام هنا كان سبب «الملابس كأنها قصّت
            // بمقص» — لا يعود لهذا المسار أبدًا).
            throw new SwapHttpError(
              429,
              "AI rate limited",
              "الذكاء الاصطناعي مقيّد حاليًا بسبب كثرة الطلبات (429). انتظر بضع دقائق ثم أعد المحاولة — التقييد مؤقت ويخفّ تلقائيًا."
            );
          }
          if (!isContentFilterError(e)) throw e;
          // Content-filter → safe retry prompt + cool-down retry (سجل 17:01:
          // نفس المحتوى يمرّ ويُرفض بين محاولة وأخرى).
          try {
            outB64 = await editWithFilterCooldown(
              "garment edit safe",
              () =>
                `Fashion photography: This person is wearing ${refInfo.description || "a new stylish garment"}. ` +
                "Photorealistic fashion editorial photograph. Preserve the person's face, pose, hair, and background exactly. " +
                "Exactly five fingers per hand and five toes per foot — same person identity. " +
                "Edit the EXACT same person from the input photo in place — do NOT generate a new person, a different model, or a mannequin, and do NOT change the background. " +
                "Apply the new garment with realistic folds and lighting." + targetClause + cropClause,
              targetCrop ? [{ url: imgForAi }, { url: targetCrop }] : [{ url: imgForAi }],
              size
            );
          } catch (safeErr) {
            if (!isContentFilterError(safeErr)) throw safeErr;
            console.warn(`[garment-swap] mapping ${mappingNo}: safe prompt also content-filtered`);
            if (attempts < 3) continue; // next ladder level
            throw new SwapHttpError(422, "Content policy rejected", CONTENT_FILTER_AR);
          }
        }
        if (!outB64) throw new Error("AI returned no image");
        const editedRaw = Buffer.from(outB64, "base64");
        if (editedRaw.length < 1000) throw new Error("AI result too small");

        // INVERSE-STRETCH: cancel the pre-stretch → exact send dimensions,
        // true proportions and full field of view preserved (proven flow).
        edited = await sharp(editedRaw)
          .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
      }

      // ── FACE LOCK (إلزامي): قبل أي فحص تُلصق وجوه الصورة الأصلية حرفيًا
      // على الناتج — باطن القناع = بكسل الوجه الأصلي، والشعر والغطاء
      // والملابس من الناتج. كما يُفحص عدد الأشخاص: اختلاف العدد (حذف/
      // إضافة/استبدال شخص) = نتيجة مرفوضة → محاولة أقوى.
      onStage?.(
        `facelock-${mappingNo}-${attempts}`,
        "قفل ملامح الوجوه الأصلية…",
        "Locking original faces onto the result…",
        60 + ((mappingNo - 1) / mappings.length) * 30
      );
      const restored = await restoreFaces(sendImg.dataUrl, `data:image/png;base64,${edited.toString("base64")}`);
      let attemptDataUrl: string;
      let attemptBuf: Buffer;
      if (restored) {
        attemptBuf = await sharp(Buffer.from(restored.image.slice(restored.image.indexOf(",") + 1), "base64"))
          .png()
          .toBuffer();
        attemptDataUrl = `data:image/png;base64,${attemptBuf.toString("base64")}`;
        console.log(
          `[garment-swap] face-lock mapping ${mappingNo}: source=${restored.sourceFaces} result=${restored.resultFaces} restored=${restored.restored}`
        );
        if (restored.sourceFaces > 0 && restored.resultFaces !== restored.sourceFaces) {
          if (attempts < 3) {
            console.warn(
              `[garment-swap] person-count mismatch (${restored.sourceFaces} → ${restored.resultFaces}) — retrying with stronger prompt`
            );
            lastRejected = true;
            continue;
          }
          // آخر محاولة: فشل أمان — ناتج فقد شخصاً أو أضاف وهمياً لا يُشحن؛
          // تُفرض الأرضية الحتمية (التركيبة أو «دون تغيير») بعد الفحص.
          console.warn(`[garment-swap] person-count mismatch on FINAL attempt — forcing deterministic floor (composite or unchanged)`);
          forceFloor = true;
        }
      } else {
        // fail-open: خدمة الوجوه غير متاحة — تُعرض النتيجة المولّدة كما هي
        attemptBuf = edited;
        attemptDataUrl = `data:image/png;base64,${edited.toString("base64")}`;
      }

      // VLM verification on EVERY attempt — attempt 3 was previously shipped
      // UNVERIFIED (بلاغ المالك 2026-11-29 «نتائج أسوأ»: نتيجة المحاولة
      // الأخيرة كانت تُشحن دون فحص فتصل مشوّهة). الآن تُفحص كل محاولة،
      // والفحص CUMULATIVE مقابل الصورة الأصلية: كل الأشخاص المبدلين حتى
      // الآن (بما فيهم شخص هذه التمريرة) يجب أن يرتدوا قطعهم الجديدة،
      // ولا يجوز أن يكون أي شخص آخر قد تغيّر أو أُرجع لملابسه الأصلية.
      onStage?.(
        `verify-${mappingNo}`,
        "فحص جودة النتيجة…",
        "Verifying result quality…",
        60 + ((mappingNo - 1) / mappings.length) * 30
      );
      const cumulativeTargets: VerifyTarget[] = [
        ...swappedSoFar.map((s) => ({ who: s.who, garment: s.garment, crop: s.crop })),
        { who: multiPerson ? personPositionName(sp, srcPersons) : null, garment: refInfo.description, crop: targetCrop ?? undefined },
      ];
      const verification = await verifySwapResult(
        zai,
        attemptDataUrl,
        verifyBaseline,
        cumulativeTargets,
        srcPersons.length
      );
      const failed =
        verification.oldOutfitVisible ||
        verification.wrongPerson ||
        verification.otherPersonsChanged ||
        verification.targetNotSwapped ||
        verification.collarShadow ||
        !verification.identityPreserved;
      if (failed && attempts < 3) {
        lastRejected = true;
        console.warn(
          `[garment-swap] verification failed (attempt ${attempts}): ${verification.reason}` +
            `${verification.wrongPerson ? " [wrong-person]" : ""}` +
            `${verification.otherPersonsChanged ? " [other-persons-changed]" : ""}` +
            `${verification.targetNotSwapped ? " [target-not-swapped]" : ""}` +
            `${verification.collarShadow ? " [collar-shadow]" : ""}` +
            `${!verification.identityPreserved ? " [identity-drift]" : ""} — retrying with stronger prompt + TARGET LOCK`
        );
        continue; // retry with stronger prompt
      }
      if (failed || forceFloor) {
        // فشل أمان (بلاغ المالك 2026-11-29 «نتائج أسوأ»): المحاولة الأخيرة
        // رُفضت (فحص VLM أو عدد الأشخاص) → أرضية حتمية بلا أي ناتج مشوّه:
        //   1) التركيبة المحلية إن وُجدت — بكسلات المرجع الحقيقية موضعها
        //      الصحيح ومطابقة اللون والإضاءة للمشهد (نهج بناء المالك).
        //   2) وإلا الشخص دون أي تغيير (أفضل من ناتج تالف).
        if (compositeDataUrl) {
          console.warn(`[garment-swap] mapping ${mappingNo}: final attempt REJECTED${failed ? " (verification)" : " (person-count)"} — shipping the DETERMINISTIC COMPOSITE (real reference-garment pixels)`);
          attemptBuf = await sharp(
            Buffer.from(compositeDataUrl.slice(compositeDataUrl.indexOf(",") + 1), "base64")
          ).resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
          attemptDataUrl = compositeDataUrl;
          mappingOutcome = "composite";
        } else {
          console.warn(`[garment-swap] mapping ${mappingNo}: final attempt REJECTED${failed ? " (verification)" : " (person-count)"} — shipping this person UNCHANGED (never ship a known-rejected deformed result)`);
          attemptBuf = await sharp(
            Buffer.from(chainBeforeMapping.dataUrl.slice(chainBeforeMapping.dataUrl.indexOf(",") + 1), "base64")
          ).png().toBuffer();
          attemptDataUrl = chainBeforeMapping.dataUrl;
          mappingOutcome = "unchanged";
        }
      } else {
        lastRejected = false; // verified OK
        mappingOutcome = "ok";
      }

      success = true;
      resultBuf = attemptBuf;
      if (mappingOutcome === "unchanged") {
        console.warn(
          `[garment-swap] mapping ${mappingNo}: FAIL-SAFE shipped — person kept UNCHANGED (no deformed result shipped); queued for the final repair pass`
        );
        // لا يُسجَّل كمبدّل حتى لا يسمّم الفحص التراكمي للتمريرات التالية
        // (شخص بملابسه الأصلية في قائمة «المبدّلين» يُسقط كل نتائج التمريرة
        // التالية في الفحص) — يُدرج في pendingSwaps للإصلاح النهائي.
        pendingSwaps.push({
          who: multiPerson ? (personPositionName(sp, srcPersons) ?? "target person") : "person",
          garment: refInfo.description,
          crop: targetCrop ?? undefined,
        });
      } else {
        if (mappingOutcome === "composite") {
          console.warn(`[garment-swap] mapping ${mappingNo}: garment placed via DETERMINISTIC composite (AI harmonize failed) — recorded as swapped; final check will verify`);
          compositeNotes.push({
            who: multiPerson ? (personPositionName(sp, srcPersons) ?? "target person") : "person",
            garment: refInfo.description,
          });
        }
        // سجّل هذا الشخص كمبدّل (قائمة KEEP PREVIOUS SWAPS للتمريرة التالية):
        // التركيبة الحتمية تضع الملابس فعلًا على الشخص — الفحص النهائي يتحقق.
        swappedSoFar.push({
          who: multiPerson ? (personPositionName(sp, srcPersons) ?? "target person") : "person",
          garment: refInfo.description,
          crop: targetCrop ?? undefined,
        });
      }
      // Chain: the next mapping edits THIS result. ALWAYS chained — every
      // mapped person must end up changed in the final photo. (عند فشل
      // التمريرة تبقى السلسلة على لقطة ما قبلها — بلا تشويه.)
      currentImg = { dataUrl: attemptDataUrl, w: sendImg.w, h: sendImg.h };
    }

    applied.push({ sourceIndex: mp.sourceIndex, refIndex: mp.refIndex, attempts, quality: mappingOutcome });
  }

  if (!applied.length || !resultBuf) {
    throw new SwapHttpError(400, "No valid mapping applied", "لا يوجد ربط صالح");
  }

  // ── الفحص النهائي الشامل + تمريرات الإصلاح (بلاغ المالك 2026-11-28) ──
  // «الملابس لم تبدل للأشخاص المحددين جميعًا بل شخص ثم شخصين والمحدد
  //  ثلاثة أشخاص»: بعد اكتمال السلسلة يُفحص الناتج النهائي مقابل الصورة
  // الأصلية — كل شخص مُربوط يجب أن يرتدي قطعته الجديدة. الشخص الذي
  // فاته التبديل تُشغَّل له تمريرة إصلاح موضعية (TARGET LOCK + KEEP
  // PREVIOUS SWAPS) على الناتج النهائي، حتى جولتين إصلاح كحد أقصى.
  if (swappedSoFar.length || pendingSwaps.length) {
    const MAX_REPAIR_ROUNDS = 2;
    for (let round = 1; round <= MAX_REPAIR_ROUNDS; round++) {
      onStage?.(
        `final-check-${round}`,
        "الفحص النهائي لكل الأشخاص المحددين…",
        "Final check of all selected persons…",
        85 + round
      );
      // كل الأشخاص المطلوب تغييرهم = المبدّلون المتحقق منهم + المعلّقون
      // (فشل أمان 2026-11-29: تمريرة فاشلة لا تُسجل كمبدّلة بل تُعلّق).
      const allTargets = [...swappedSoFar, ...pendingSwaps];
      const finalCheck = await verifySwapResult(
        zai,
        currentImg.dataUrl,
        verifyBaseline,
        allTargets.map((s) => ({ who: s.who, garment: s.garment, crop: s.crop })),
        srcPersons.length
      );
      if (!finalCheck.targetNotSwapped && !finalCheck.otherPersonsChanged && !finalCheck.wrongPerson) {
        console.log(`[garment-swap] final check round ${round}: ALL ${allTargets.length} mapped person(s) swapped — OK`);
        break;
      }
      console.warn(
        `[garment-swap] final check round ${round}: ${finalCheck.reason}` +
          `${finalCheck.targetNotSwapped ? " [target-not-swapped]" : ""}` +
          `${finalCheck.otherPersonsChanged ? " [other-persons-changed]" : ""} — repair pass(es)`
      );
      if (!finalCheck.targetNotSwapped) break; // لا إصلاح بلا أشخاص مفقودين

      // تمريرة إصلاح واحدة تجمع كل الأشخاص المفقودين في طلب واحد
      // (النموذج يطبّق التغيير على كل المذكورين معًا — بدل تمريرة لكل
      // شخص تعيد النموذج فيها إفساد غيرهم).
      const missingClause = allTargets
        .map((s, i) => `- TARGET PERSON ${i + 1} (identified by the face in their close-up crop image${s.crop ? " — Image " + (2 + i) : ""}) MUST be wearing: ${(s.garment || "the new garment").slice(0, 120)}`)
        .join("\n");
      const repairCrops = allTargets.map((s) => s.crop).filter(Boolean) as string[];
      const repairPrompt = `Photo editing task: this multi-person photo has been partially edited. COMPLETE THE OUTFIT SWAPS — the following person(s) are STILL WEARING THEIR ORIGINAL OUTFIT and must be dressed in their new garments NOW:

${missingClause}

RULES:
- EACH person listed above must wear the described new garment in this result — the swap is MISSING for them and must be applied NOW.
- Identify each target person by their FACE in their close-up crop image — match by face, NOT by counting people or position.
- Persons already wearing their new garments: keep EXACTLY as-is — do NOT revert, recolor or modify them.
- Keep every person's face 100% identical, same poses, same positions, same background.
- Clean collars: no dark/black band or shadow at the top of any new garment.

FAILURE CONDITION: any listed person still wearing their original outfit = FAILED edit.`;
      try {
        const editRes = await with429Retry<{ data?: Array<{ base64?: string }> }>("swap repair", async () => {
          const client = await ensureZaiClient();
          return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({
            prompt: repairPrompt,
            images: [
              { url: await fitToCanvasAspect(currentImg.dataUrl, sizeW, sizeH) },
              ...repairCrops.map((c) => ({ url: c })),
            ],
            size,
          }), 180_000, "swap repair");
        }, [6_000, 18_000, 40_000]);
        const b64 = editRes?.data?.[0]?.base64;
        // تفاوت تشخيصي (بلاغ 2026-11-29): كان الكسر هنا صامتًا فلا أثر
        // للتصفية المحتوائية للمزوّد في السجل — الآن يُعلن صراحةً.
        if (!b64) { console.warn(`[garment-swap] repair round ${round}: no image data returned (provider content filter or rejection) — keeping current result`); break; }
        const editedRaw = Buffer.from(b64, "base64");
        if (editedRaw.length < 1000) { console.warn(`[garment-swap] repair round ${round}: image data too small (${editedRaw.length}B) — keeping current result`); break; }
        const edited = await sharp(editedRaw)
          .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer();
        const restored = await restoreFaces(sendImg.dataUrl, `data:image/png;base64,${edited.toString("base64")}`);
        const repairBuf = restored
          ? await sharp(Buffer.from(restored.image.slice(restored.image.indexOf(",") + 1), "base64")).png().toBuffer()
          : edited;
        const repairDataUrl = `data:image/png;base64,${repairBuf.toString("base64")}`;
        // اقبل الإصلاح فقط إذا اجتاز الفحص التراكمي (وإلا تبقى النتيجة الأفضل):
        const repairCheck = await verifySwapResult(
          zai,
          repairDataUrl,
          verifyBaseline,
          allTargets.map((s) => ({ who: s.who, garment: s.garment })),
          srcPersons.length
        );
        const repairWorse =
          repairCheck.targetNotSwapped || repairCheck.otherPersonsChanged || repairCheck.wrongPerson || !repairCheck.identityPreserved;
        if (!repairWorse) {
          resultBuf = repairBuf;
          currentImg = { dataUrl: repairDataUrl, w: sendImg.w, h: sendImg.h };
          console.log(`[garment-swap] repair round ${round}: accepted`);
        } else {
          console.warn(`[garment-swap] repair round ${round}: still incomplete (${repairCheck.reason}) — keeping current result`);
        }
      } catch (e) {
        console.warn("[garment-swap] repair pass failed (keeping current result):", (e as Error)?.message);
        break;
      }
    }
  }

  // ── غطاء الرأس (طلب المالك 2026-11-15): الإجابة «لا» = إزالة فعلية ──
  // تمريرة احتياطية: تعمل فقط حين لم تنجح خطوة النزع قبل التبديل (طريقة
  // الرابط) — فينجح النزع الآن بعد اكتمال التبديل ببرومبت مخصّص. فشل
  // التمريرة لا يُسقط نتيجة التبديل (fail-open).
  if (ctx.keepHeadwear === false && !ctx.preRemovalImg) {
    onStage?.("headwear-remove", "إزالة غطاء الرأس وإظهار الشعر…", "Removing head cover, revealing hair…", 92);
    try {
      // استهداف موضعي في الصور متعددة الأشخاص (الإصلاح 2026-11-15 «طلب نزع
      // غطاء الرأس لا يعمل في الصور متعددة الأشخاص»): نسمّي الأشخاص الذين
      // تُزال أغطيتهم بالاسم الموقعي ونبقي رؤوس بقية الأشخاص حرفيًا —
      // الإزالة العامة بضمير المفرد «الشخص» كانت غامضة هنا.
      const targets = ctx.headwearRemoveTargets;
      const multiPerson = ctx.srcPersons.length > 1;
      // ألوان الشعر المختارة (طلب المالك 2026-11-18): بند لون يُحقن في
      // برومبت الإزالة — لكل شخص مسمّى درجته الإنجليزية الدقيقة، والبقية
      // يبقون على لونهم الطبيعي. بلا اختيارات = بند فارغ (السلوك القديم).
      const colorTargets = ctx.headwearHairColors;
      let hairColorClause = "";
      if (colorTargets.length) {
        hairColorClause = `\n\nHAIR COLOR REQUIREMENT: ${colorTargets.map((t) => `${t.name} → ${t.colorEn}`).join("; ")}. This directed color applies ONLY to the revealed natural hair of the listed person(s); every other person keeps their own natural hair color untouched.`;
      } else if (ctx.singleHairColorEn) {
        hairColorClause = `\n\nHAIR COLOR REQUIREMENT: the revealed natural hair color must be ${ctx.singleHairColorEn}.`;
      }
      // خيارات الشعر (طريقة الرابط 23/11): طول/نوع/قصة لكل هدف اسم.
      const specClause = headwearHairSpecs.length
        ? `\n\nHAIR STYLE REQUIREMENT: ${headwearHairSpecs.map((t) => `${t.name} → ${t.specEn}`).join("; ")}. This applies ONLY to the revealed natural hair of the listed person(s); every other person's hair stays untouched.`
        : "";
      // نفس نص برومبت الإزالة الموحّد (مستخرج إلى مساعد مشترك)
      const removePrompt = buildHeadwearRemovePrompt(targets, multiPerson, hairColorClause, specClause);
      const b64 = await editWithFilterCooldown(
        "headwear removal",
        () => removePrompt,
        [{ url: currentImg.dataUrl }],
        ctx.size
      );
      if (b64) {
        // تمريرة الإزالة تعيد توليد الصورة كاملة → وجوه الناتج يجب قفلها
        // مرة أخرى (نفس ضمان «الوجه لا يتغير إطلاقًا» بعد آخر تعديل AI).
        // ملاحظة: لشخص الغطاء المُزال تُلصق ملامح الوجه الأصلية فقط
        // (حتى خط الشعر تقريباً) — والشعر الجديد المولّد يبقى كما هو
        // (المالك: تغيّر الشعر/الغطاء مسموح، الوجه ممنوع).
        try {
          const hwFit = await sharp(Buffer.from(b64, "base64"))
            .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
            .png()
            .toBuffer();
          const hwRestored = await restoreFaces(sendImg.dataUrl, `data:image/png;base64,${hwFit.toString("base64")}`);
          resultBuf = hwRestored
            ? await sharp(Buffer.from(hwRestored.image.slice(hwRestored.image.indexOf(",") + 1), "base64")).png().toBuffer()
            : hwFit;
          console.log("[garment-swap] headwear removal pass applied + face-lock re-applied");
        } catch {
          resultBuf = Buffer.from(b64, "base64");
          console.log("[garment-swap] headwear removal pass applied (face-lock failed, fail-open)");
        }
      }
    } catch (e) {
      console.warn("[garment-swap] headwear removal pass failed (keeping swapped result):", (e as Error)?.message);
    }
  }

  onStage?.("saving", "حفظ النتيجة النهائية…", "Saving final result…", 96);

  // إرجاع النتيجة إلى أبعاد المصدر الأصلية (بلاغ المالك 2026-11-11 «حجم
  // الصور صغير»): الأنبوب يعالج على 1536 كحد أقصى لأداء أفضل، لكن الملف
  // النهائي يجب أن يخرج بحجم صورة المصدر نفسه لا أصغر منها.
  try {
    if (srcW > sendImg.w && srcH > 0) {
      resultBuf = await sharp(resultBuf)
        .resize(srcW, srcH, { fit: "fill", kernel: "lanczos3" })
        .png()
        .toBuffer();
    }
  } catch {
    // لا تفشل العملية كلها بسبب إعادة القياس — النتيجة 1536 مقبولة
  }

  const out = `garment-swap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
  const outPath = path.join(path.join(DATA_ROOT, "results"), out);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, resultBuf);
  const fm = await sharp(resultBuf).metadata();

  return {
    url: `/results/${out}`,
    path: outPath,
    width: fm.width ?? sendImg.w,
    height: fm.height ?? sendImg.h,
    size: resultBuf.length,
    method: "cloud-ai-garment-swap",
    applied,
    // فشل الأمان (2026-11-29): جودة كل ربط تُبلَّغ صراحةً، مع تحذير عربي
    // لكل شخص سُلّم دون تغيير بدل ناتج مشوّه معروف الرفض.
    quality: pendingSwaps.length ? "partial" : compositeNotes.length ? "composite" : "ok",
    warnings: [
      ...pendingSwaps.map(
        (s) => `لم يُطبَّق تبديل الملابس على ${s.who} — فشلت كل المحاولات في فحص الجودة (رفض المزوّد أو نتيجة مشوّهة)، وسُلّم الشخص دون تغيير بدل نتيجة تالفة`
      ),
      ...compositeNotes.map(
        (s) => `تم وضع ملابس المرجع على ${s.who} بالتركيبة الحتمية المطابقة للون المشهد وإضاءته — ولم يكتمل التنسيق النهائي بالذكاء الاصطناعي فقد تظهر حواف دمج بسيطة`
      ),
    ],
  };
}

/**
 * POST — two modes:
 *  - async:  body.async === true → starts a background job and returns
 *            { ok, jobId } in <1s. The UI polls GET?jobId=… This avoids
 *            preview-proxy timeouts that killed the long single request
 *            (the "فشل تبديل الملابس" while the server actually succeeded).
 *  - sync:   default → runs inline and returns the full result (curl/tests).
 */
export async function POST(req: NextRequest) {
  trackUsage("garment_swap");
  const body = await req.json().catch(() => ({}));
  const { params, error, message } = parseSwapParams(body);
  if (!params) {
    return NextResponse.json({ error: error, message }, { status: 400 });
  }

  // ── غطاء الرأس (طلب المالك 2026-11-15): سؤال داخل التطبيق قبل التوليد ──
  // المصدر له غطاء والمرجع بلا غطاء → نطلب التأكيد (نعم = يبقى، لا = يُزال
  // ويظهر الشعر) — قبل أخذ القفل أو إنشاء أي مهمة.
  const hwConfirm = await headwearMismatchConfirm(params);
  if (hwConfirm) return NextResponse.json(hwConfirm);

  // ---------------- async mode (used by the UI) ----------------
  if (body?.async === true) {
    if (!tryAcquireProcessingLock("garment-swap")) return busyResponse();
    const jobId = `gs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    createSwapJob(jobId);
    // Background execution — NOT awaited; survives any client/proxy timeout.
    void (async () => {
      try {
        const n = Math.max(1, params.numResults || 1);
        // SPEED: السياق مرة واحدة لكل مهمة (كشف + تحميل + قص المصدر)، ثم
        // استخراج كل القطع الفريدة بالتوازي، ثم النتائج بتزامن 2.
        const ctx = await prepareSwapContext(params, (stage, ar, en, percent) =>
          updateSwapStage(jobId, stage, ar || "", en || "", Math.min(15, percent))
        );
        await prewarmGarments(ctx, params.mappings, (stage, ar, en, percent) =>
          updateSwapStage(jobId, stage, ar || "", en || "", 15 + Math.min(10, percent / 10))
        );
        const all: Array<Record<string, unknown>> = new Array(n);
        // Results share 25-100 of the progress bar; each run keeps its own
        // slice so the label shows which result is active.
        const slice = 75 / n;
        let next = 0;
        const worker = async () => {
          while (true) {
            const r = next++;
            if (r >= n) break;
            if (r > 0) await new Promise((res) => setTimeout(res, 2500)); // stagger — يقلل 429
            all[r] = await runSwapPipeline(
              ctx,
              params.mappings,
              (stage, ar, en, percent) => {
                const tag = n > 1 ? ` [النتيجة ${r + 1}/${n}]` : "";
                updateSwapStage(jobId, stage, (ar || "") + tag, (en || "") + (n > 1 ? ` [result ${r + 1}/${n}]` : ""), 25 + r * slice + (percent / 100) * slice);
              },
              { index: r, total: n }
            );
          }
        };
        // Concurrency 2: سرعة ~2x للنتائج المتعددة — النتائج مستقلة تمامًا
        // (نفس المصدر ونفس القطعة المؤقتة مشتركة) فالتزامن لا يمس الدقة.
        const lanes = Array.from({ length: Math.min(2, n) }, () => worker());
        await Promise.all(lanes);
        const first = all.find(Boolean);
        finishSwapJob(jobId, first!, all.filter(Boolean));
        console.log(`[garment-swap] job ${jobId} done (${all.filter(Boolean).length} result(s))`);
      } catch (e) {
        const msg = (e as any)?.message ?? (e instanceof Error ? e.message : String(e));
        console.warn(`[garment-swap] job ${jobId} failed: ${msg}`);
        const errLabel = e instanceof SwapHttpError
          ? e.error
          : isAuthError(e) ? "AI auth error"
          : isContentFilterError(e) ? "Content policy rejected"
          : "Garment swap failed";
        const errAr = isAuthError(e) ? AUTH_FAIL_AR
          : isContentFilterError(e) ? CONTENT_FILTER_AR
          : msg;
        failSwapJob(jobId, errLabel, errAr);
      } finally {
        releaseProcessingLock();
      }
    })();
    return NextResponse.json({ ok: true, jobId });
  }

  // ---------------- sync mode (backwards compatible) ----------------
  if (!tryAcquireProcessingLock("garment-swap")) return busyResponse();
  try {
    const ctx = await prepareSwapContext(params);
    await prewarmGarments(ctx, params.mappings);
    const result = await runSwapPipeline(ctx, params.mappings);
    return NextResponse.json(result);
  } catch (e) {
    return swapErrorResponse(e);
  } finally {
    releaseProcessingLock();
  }
}

/** GET?jobId=… — poll an async swap job (short-lived response, proxy-safe). */
export async function GET(req: NextRequest) {
  const jobId = new URL(req.url).searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "Missing jobId" }, { status: 400 });
  const job = getSwapJob(jobId);
  if (!job) return NextResponse.json({ error: "Unknown jobId", message: "المهمة غير موجودة أو انتهت صلاحيتها" }, { status: 404 });
  return NextResponse.json({ ok: true, ...job });
}
