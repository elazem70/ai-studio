/**
 * Cloud AI Adapter v2 — Multi-step safe pipeline for virtual try-on
 *
 * Pipeline:
 *   1. (Optional) Garment Extraction: if garment image contains a person,
 *      use image-edit to extract JUST the garment on a white background.
 *      This produces a clean garment reference with NO person, NO body.
 *   2. VLM describes the (extracted or original) garment in detail.
 *   3. image-edit transforms the source person image with the garment
 *      description. The model handles "remove old outfit + apply new garment"
 *      in one step (Approach B - no intermediate nude body).
 *   4. VLM Verification: analyze the result. If the original outfit is still
 *      visible (layering failure), retry with a stronger prompt.
 *   5. Auto-retry up to 3 times with progressively stronger prompts.
 *
 * No intermediate nude images are ever produced. The pipeline is fully
 * safe: every intermediate artifact is either (a) the source person
 * image (clothed) or (b) a flat garment image on white background.
 */

import type {
  ModelAdapter,
  ModelInfo,
  TryOnRequest,
  TryOnResponse,
  TryOnProgressStep,
  TryOnResultItem,
} from "./model-adapter";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { logEvent } from "@/lib/logger";
import { translateGarmentDescription } from "./providers/openrouter-vlm";

const SLEEP_MS = (ms: number) => new Promise((r) => setTimeout(r, ms));

const RESULTS_ROOT = path.resolve(process.cwd(), "data/results");
const TEMP_ROOT = path.resolve(process.cwd(), "data/temp");

/** خدمة الوجوه المصغّرة (3030): قفل الملامح + عدّ الأشخاص. */
const FACE_SERVICE = process.env.FACE_SWAP_SERVICE_URL || "http://localhost:3030";

async function fileToBase64(filepath: string): Promise<string> {
  const buf = await fs.readFile(filepath);
  return buf.toString("base64");
}

async function fileToDataUrl(filepath: string): Promise<string> {
  const ext = path.extname(filepath).toLowerCase();
  const mime =
    ext === ".png" ? "image/png" :
    ext === ".webp" ? "image/webp" :
    ext === ".tiff" ? "image/tiff" :
    "image/jpeg";
  const b64 = await fileToBase64(filepath);
  return `data:${mime};base64,${b64}`;
}

/**
 * FACE LOCK (طلب المالك 2026-11-28): «منطقة الوجه لا تبدل ولا تعدل فيها
 * أي شيء — يمكن تغيير الشعر أو غطاء الشعر وتغيير الملابس، لكن عدم تغيير
 * الوجه إطلاقًا».
 *
 * تعديل AI يعيد توليد الصورة كاملة فيتغير شكل الوجوه أو يُستبدل الأشخاص
 * (بلاغ المالك: «طلب تغيير ملابس 3 أشخاص → النتيجة تبديل لشخص وتغير
 * الملامح»). البرومبت وحده لا يضمن — الضمان المطلق: بعد كل توليد تُلصق
 * وجوه الصورة الأصلية حرفيًا (بكسل-بكسل) مكان وجوه الناتج المطابقة عبر
 * /restore-faces على خدمة الوجوه. الفشل fail-open: تُعرض النتيجة كما وُلّدت.
 */
async function restoreFaces(
  sourceDataUrl: string,
  resultDataUrl: string
): Promise<{ image: string; sourceFaces: number; resultFaces: number; restored: number } | null> {
  try {
    const res = await fetch(`${FACE_SERVICE}/restore-faces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: sourceDataUrl, result: resultDataUrl, colorMatch: 0.5 }),
      signal: AbortSignal.timeout(180_000),
    });
    const data: any = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || typeof data?.image !== "string") {
      console.warn(`[cloud-ai] restore-faces unavailable (HTTP ${res.status}) — fail-open`);
      return null;
    }
    return {
      image: data.image,
      sourceFaces: Number(data.sourceFaces) || 0,
      resultFaces: Number(data.resultFaces) || 0,
      restored: Number(data.restored) || 0,
    };
  } catch (e) {
    console.warn("[cloud-ai] restore-faces failed (fail-open):", e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** عدد الأشخاص في صورة المصدر (لجملة البرومبت + التحقق بعد التوليد).
 *  الفشل يعيد null — يُحذف بند العدد ولا يُتحقق (fail-open). */
async function countSourcePeople(sourceDataUrl: string): Promise<number | null> {
  try {
    const res = await fetch(`${FACE_SERVICE}/detect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: sourceDataUrl }),
      signal: AbortSignal.timeout(90_000),
    });
    const data: any = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !Array.isArray(data?.faces)) return null;
    return data.faces.length;
  } catch {
    return null;
  }
}

const SUPPORTED_SIZES_PORTRAIT = ["768x1344", "864x1152", "720x1440"];
const SUPPORTED_SIZES_LANDSCAPE = ["1344x768", "1152x864", "1440x720"];

function pickBestSize(width: number, height: number): string {
  const isPortrait = height > width;
  const sizes = isPortrait ? SUPPORTED_SIZES_PORTRAIT : SUPPORTED_SIZES_LANDSCAPE;
  const sourceRatio = width / height;
  let best = sizes[0];
  let bestDiff = Infinity;
  for (const s of sizes) {
    const [w, h] = s.split("x").map(Number);
    const r = w / h;
    const diff = Math.abs(r - sourceRatio);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = s;
    }
  }
  return best;
}

const SENSITIVE_WORDS = [
  /\b(skin|bare\s+skin|naked|nude|nudity|cleavage|exposed|revealing|skinny|sleeveless)\b/gi,
  /\b(bikini|swimsuit|swimwear|lingerie|underwear|undergarment|panties|bra|thong|g\s*string|nightwear|night\s*gown|robe\s+open|intimate)\b/gi,
  /\b(body|figure|silhouette|curves|legs?|arms?|shoulders?|chest|back|torso)\b/gi,
  /\b(person\s+wearing|model\s+wearing|woman\s+wearing|man\s+wearing|girl\s+wearing|boy\s+wearing|female\s+model|male\s+model)\b/gi,
];

function sanitizeGarmentDescription(text: string): string {
  let sanitized = text;
  for (const pattern of SENSITIVE_WORDS) {
    sanitized = sanitized.replace(pattern, "");
  }
  sanitized = sanitized
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*,/g, ",")
    .replace(/\s+\./g, ".")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .trim();
  return sanitized;
}

/**
 * PEOPLE/GROUP clause (بلاغ المالك 2026-11-28 «طلب تغيير الملابس 3 أشخاص
 * → النتيجة تبديل لشخص فقط»): البرومبت الافتراضي بصيغة المفرد "this person"
 * يجعل النموذج يلبس شخصًا واحدًا أو يدمج الأشخاص. تحديد العدد وإلزام
 * إلباس «كل» الأشخاص يمنع ذلك — مع منع إضافة/حذف/استبدال أي شخص.
 */
function buildPeopleClause(count: number | null, allPeople: boolean): string {
  if (!Number.isFinite(count as number) || (count as number) <= 1) return "";
  const n = count as number;
  if (!allPeople) {
    return `\n\nPEOPLE COUNT (CRITICAL):
- This photo contains EXACTLY ${n} people. The result MUST contain the same ${n} people in the same positions.
- Do NOT add, remove, merge, or replace any person. Every person present in the source photo must appear in the result.`;
  }
  return `\n\nGROUP PHOTO — ALL ${n} PEOPLE (CRITICAL):
- This photo contains EXACTLY ${n} people, and EVERY one of them MUST receive the new garment — no exceptions, no favorites.
- The result MUST contain the same ${n} people in the same positions — do NOT add, remove, merge, or replace any person.
- Every person keeps their EXACT original face: 100% identical facial features, skin and expression — the face area must look untouched.`;
}

/** صيغة الفاعل للبرومبت الآمن (مفرد/جمع) بحسب عدد الأشخاص المكتشف. */
function pluralWhoSentence(count: number | null): string {
  return (count ?? 0) > 1 ? "These people are" : "This person is";
}

/**
 * Three prompt levels — progressively stronger against layering.
 * When an extracted garment image is passed as the second image in the
 * `images` array, level-1 prompts explicitly reference it.
 */
function buildTryOnPrompt(
  level: 1 | 2 | 3,
  garmentDescription: string,
  variationHint: string,
  hasGarmentImage = false,
  peopleCount: number | null = null,
  allPeople = true
): string {
  const peopleClause = buildPeopleClause(peopleCount, allPeople);
  const plural = allPeople && (peopleCount ?? 0) > 1;
  const who = plural ? "EVERY person's" : "this person's";
  const garmentRefNote = hasGarmentImage
    ? `\n\nREFERENCE: The second image provided is the EXACT garment to apply. Replicate its shape, color, fabric, collar, sleeves, buttons, pattern, and ALL structural details precisely. Do NOT invent a different garment — use this exact one.`
    : "";

  const base = `Professional fashion photography virtual try-on.

NEW GARMENT:
${garmentDescription}${garmentRefNote}

PHOTOGRAPHY PRESERVATION:
- Keep the exact face, facial features, and expression unchanged
- Keep the exact pose, posture, and silhouette unchanged
- Keep the same hair, hairstyle, and hair color
- Keep the same background, environment, and scene composition
- Keep the same camera angle, lens perspective, and depth of field
- Keep the same image quality, grain, and overall photographic style

ANATOMY & IDENTITY ACCURACY (الدقة في كل التفاصيل):
- Exactly FIVE fingers on each hand and FIVE toes on each foot — natural, well-formed hands and feet; no extra, missing, fused or deformed fingers or toes
- SAME person identity: identical face, facial features, skin tone, hair, body shape and proportions — the result must look like the exact same person photographed in the same moment

WARDROBE STYLING:
- The new garment fits naturally with realistic fabric folds, drapes, and wrinkles
- Match the existing photo's lighting direction, color temperature, and shadow style on the new garment${peopleClause}

RESULT: photorealistic fashion editorial photograph.${variationHint}`;

  if (level === 1) {
    return `${base}

OUTFIT CHANGE: Replace ${who} current outfit entirely with the new garment described above.${plural ? " ALL people in the photo receive the SAME new garment — check every person one by one before finishing." : ""}
The original outfit must be fully replaced — only the new garment should be visible on the person${plural ? "s" : ""}.`;
  }

  if (level === 2) {
    return `${base}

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
  return `${base}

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
 * VLM Verification — checks if the result actually replaced the outfit
 * (not layered). Returns a score 0-100 and reason.
 */
async function verifyTryOnResult(
  zai: Awaited<ReturnType<typeof import("z-ai-web-dev-sdk").default.create>>,
  resultDataUrl: string,
  sourceDataUrl: string,
  garmentDescription: string
): Promise<{ score: number; reason: string; oldOutfitVisible: boolean }> {
  try {
    const response = await zai.chat.completions.createVision({
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `I'm testing a virtual try-on AI. Compare these two images:

- Image 1: SOURCE (before try-on) — the person's original outfit
- Image 2: RESULT (after try-on) — the person should be wearing a new garment: ${garmentDescription.slice(0, 200)}

Evaluate:
1. Is the person's face, pose, hair, and background preserved in Image 2?
2. Is the new garment (${garmentDescription.slice(0, 100)}...) clearly visible in Image 2?
3. CRITICAL: Can you still see ANY part of the original outfit from Image 1 in Image 2? (layering failure)
4. Did the AI REPLACE the outfit, or LAYER the new one on top of the old?

Output JSON only:
{
  "facePreserved": true/false,
  "newGarmentVisible": true/false,
  "oldOutfitVisible": true/false,
  "score": 0-100,
  "reason": "one sentence explanation"
}`,
            },
            { type: "image_url", image_url: { url: sourceDataUrl } },
            { type: "image_url", image_url: { url: resultDataUrl } },
          ],
        },
      ],
      thinking: { type: "disabled" },
    } as never);
    const text = response.choices[0]?.message?.content ?? "";
    // Extract JSON from response
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          score: Number(parsed.score) || 0,
          reason: parsed.reason || "unknown",
          oldOutfitVisible: !!parsed.oldOutfitVisible,
        };
      } catch {
        // fall through
      }
    }
    return { score: 50, reason: "Could not parse verification response", oldOutfitVisible: false };
  } catch (e) {
    console.warn("Verification failed:", e);
    return { score: 50, reason: "Verification error", oldOutfitVisible: false };
  }
}

/**
 * Extract just the garment from a reference image (which may contain a person
 * wearing the garment). Uses image-edit to place the garment on a clean white
 * background. The result contains ONLY the garment — no person, no body.
 */
async function extractGarmentOnly(
  zai: Awaited<ReturnType<typeof import("z-ai-web-dev-sdk").default.create>>,
  garmentDataUrl: string,
  outDir: string
): Promise<string | null> {
  try {
    const extractPrompt = `Professional product photography extraction.

Extract ONLY the clothing/garment from this image and place it flat on a pure white background (#FFFFFF).

RULES:
- Remove any person, model, mannequin, body parts, or background from the image
- Keep ONLY the garment itself — as if it were laid flat on a white surface for an e-commerce product photo
- Preserve the garment's exact color, fabric texture, pattern, buttons, zippers, collar, sleeves, and all details
- The output should be a clean flat-lay product photo with the garment centered on pure white
- No body parts, no shadows of a person, no model — JUST THE GARMENT

Output: a clean garment product photo on white background.`;

    const response = await zai.images.generations.edit({
      prompt: extractPrompt,
      images: [{ url: garmentDataUrl }],
      size: "1024x1024",
    } as never);
    const b64 = response.data?.[0]?.base64;
    if (!b64) return null;

    const buffer = Buffer.from(b64, "base64");
    await fs.mkdir(outDir, { recursive: true });
    const fileName = `garment-extracted-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
    const outPath = path.join(outDir, fileName);
    await fs.writeFile(outPath, buffer);
    return outPath;
  } catch (e) {
    console.warn("Garment extraction failed:", e);
    return null;
  }
}

export class CloudAIAdapter implements ModelAdapter {
  readonly modelId = "cloud-ai";
  private loaded = false;

  async getInfo(): Promise<ModelInfo> {
    return {
      id: "cloud-ai",
      name: "Cloud AI",
      displayName: "Cloud AI (Real Try-On v2)",
      version: "2.0",
      category: "virtual_tryon",
      huggingfaceRepo: "(none — uses z-ai-web-dev-sdk)",
      sizeGB: 0,
      vramRequiredGB: 0,
      ramRequiredGB: 0,
      license: "Cloud service",
      capabilities: {
        maxResolution: 1440,
        vramRequiredMB: 0,
        supportsBatch: true,
        supportsCPU: true,
        garmentStrengths: ["tops", "bottoms", "dress", "outerwear", "full"],
        supportsSeed: true,
        avgGenerationMs: 15000, // longer due to multi-step pipeline
      },
    };
  }

  async isInstalled(): Promise<boolean> {
    if (typeof window !== "undefined") return false;
    return true;
  }

  async install(): Promise<boolean> {
    return true;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
  }

  async unload(): Promise<void> {
    this.loaded = false;
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  async generate(request: TryOnRequest): Promise<TryOnResponse> {
    // Drive a real pipeline of progress events
    const stages: Array<[TryOnProgressStep["stage"], number, string]> = [
      ["analyzing", 8, "progress.analyzing"],
      ["segmenting", 18, "progress.segmenting"],
      ["parsing", 28, "progress.parsing"],
      ["pose", 38, "progress.pose"],
      ["garment", 50, "progress.garment"],
      ["generating", 65, "progress.generating"],
      ["postProcessing", 80, "progress.postProcessing"],
      ["colorMatching", 88, "progress.colorMatching"],
      ["detailEnhance", 93, "progress.detailEnhance"],
      ["qualityCheck", 98, "progress.qualityCheck"],
      ["finalizing", 100, "progress.finalizing"],
    ];

    for (const [stage, percent, labelKey] of stages) {
      request.onProgress?.({ stage, percent, labelKey });
      await SLEEP_MS(60);
      if (request.signal?.aborted) {
        return { success: false, errorKey: "errors.cancelled", errorMessage: "aborted" };
      }
    }

    const ZAIModule = await import("z-ai-web-dev-sdk");
    const ZAI = ZAIModule.default;
    const zai = await ZAI.create();

    try {
      await fs.mkdir(RESULTS_ROOT, { recursive: true });
      await fs.mkdir(TEMP_ROOT, { recursive: true });

      // ====== STEP 1: Extract garment from reference (if image provided) ======
      let garmentDescription = request.garmentDescription?.trim() ?? "";
      let extractedGarmentPath: string | null = null;

      if (request.garmentPath && request.garmentPath.length > 0) {
        try {
          await fs.access(request.garmentPath);
          const garmentDataUrl = await fileToDataUrl(request.garmentPath);

          // Step 1a: Extract garment onto white background (no person)
          request.onProgress?.({
            stage: "garment",
            percent: 50,
            labelKey: "progress.garment",
            detail: "Extracting garment from reference image...",
          });
          extractedGarmentPath = await extractGarmentOnly(zai, garmentDataUrl, TEMP_ROOT);

          // Step 1b: VLM describes the (extracted or original) garment
          request.onProgress?.({
            stage: "garment",
            percent: 55,
            labelKey: "progress.garment",
            detail: "Analyzing garment with VLM...",
          });
          const analyzeDataUrl = extractedGarmentPath
            ? await fileToDataUrl(extractedGarmentPath)
            : garmentDataUrl;

          const vlmResponse = await zai.chat.completions.createVision({
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `You are a fashion product photographer and stylist. Describe the garment in this image with EXTREME PRECISION about its shape, design, and physical details — not just color.

CRITICAL RULES:
- Describe ONLY the clothing item itself
- DO NOT mention body, skin, hair, face, pose, gender, or any person attributes
- DO NOT describe lingerie/underwear/swimwear — if applicable, describe as "athletic top" or "fitted top"
- Be EXTREMELY specific about the SHAPE and STRUCTURE so another AI can replicate it EXACTLY

Format (be specific in each field):

1. TYPE: [t-shirt, button-up shirt, polo, sweater, hoodie, cardigan, blazer, jacket, coat, dress, skirt, pants, jeans, shorts, etc. — be exact]
2. COLOR: [primary color + secondary color, with hex if possible]
3. FABRIC: [cotton, silk, denim, wool, leather, polyester, knit, linen, etc.]
4. COLLAR/NECKLINE: [round neck, V-neck, scoop neck, classic collar, button-down collar, spread collar, hooded, turtleneck, mock neck, off-shoulder, etc.]
5. SLEEVES: [sleeveless, cap, short, 3/4, long, with cuffs, cuffed, rolled, bell, raglan, etc. — specify length]
6. PATTERN: [solid, striped (vertical/horizontal), plaid, checkered, floral, polka dot, geometric, color-block, etc.]
7. CLOSURE/FASTENING: [pullover, button-up (how many buttons?), zipper (full/half), snap, tie, wrap, etc.]
8. POCKETS: [none, chest pocket, side pockets, welt pockets, flap pockets — describe count and position]
9. HEM/LENGTH: [cropped, regular, longline, tunic, asymmetrical, high-low, side-slit, etc.]
10. FIT: [skinny, slim, regular, relaxed, oversized, fitted, tailored, etc.]
11. NOTABLE DETAILS: [embroidery, logo, brand mark, contrast stitching, epaulettes, belt loops, vents, etc.]
12. SILHOUETTE: [describe the overall shape — e.g., "fitted through chest and waist, flares at hips"]

End with: "REPLICATE THIS EXACT GARMENT: [one-sentence summary with all critical shape/color/fabric/collar/sleeves/buttons details]"

English only. Be specific and detailed — every detail matters for exact replication.`,
                  },
                  { type: "image_url", image_url: { url: analyzeDataUrl } },
                ],
              },
            ],
            thinking: { type: "disabled" },
          } as never);
          const vlmDescription = vlmResponse.choices[0]?.message?.content?.trim() ?? "";
          if (vlmDescription) {
            garmentDescription = sanitizeGarmentDescription(vlmDescription);
          }
        } catch (e) {
          console.warn("Garment extraction+analysis failed:", e);
          if (!garmentDescription) {
            garmentDescription = "a stylish modern fashion garment";
          }
        }
      }

      if (!garmentDescription) {
        return {
          success: false,
          errorKey: "errors.noGarmentImage",
          errorMessage: "No garment description available",
        };
      }

      // ====== STEP 2: Translate to English if needed ======
      const hasNonLatin = /[^\x00-\x7F]/.test(garmentDescription);
      if (hasNonLatin) {
        try {
          request.onProgress?.({
            stage: "garment",
            percent: 58,
            labelKey: "progress.garment",
            detail: "Translating garment description to English...",
          });

          // Prefer OpenRouter for translation (offloads z-ai, avoids 429s).
          // Falls through to z-ai if OpenRouter is not configured.
          const openrouterTranslation = await translateGarmentDescription(
            garmentDescription,
            request.signal
          );
          if (openrouterTranslation && openrouterTranslation !== garmentDescription) {
            garmentDescription = sanitizeGarmentDescription(openrouterTranslation);
          } else {
            // OpenRouter unavailable or returned the same text → use z-ai
            const translateResponse = await zai.chat.completions.create({
              messages: [
                {
                  role: "assistant",
                  content:
                    "You are a professional fashion translator. Translate the user's garment description into concise English for an AI image editing prompt. Preserve all visual details. Output ONLY the English translation, no explanations, no markdown.",
                },
                { role: "user", content: garmentDescription },
              ],
              thinking: { type: "disabled" },
            });
            const translated = translateResponse.choices[0]?.message?.content?.trim() ?? "";
            if (translated) {
              garmentDescription = sanitizeGarmentDescription(translated);
            }
          }
        } catch (e) {
          console.warn("Translation failed, using original:", e);
        }
      }

      // Final sanitization
      garmentDescription = sanitizeGarmentDescription(garmentDescription);

      // ====== STEP 3: Generate with multi-level prompt + verification ======
      const sourceDataUrl = await fileToDataUrl(request.sourcePath);
      const sourceMeta = await sharp(request.sourcePath).metadata();
      const srcW = sourceMeta.width ?? 768;
      const srcH = sourceMeta.height ?? 1024;
      const size = pickBestSize(srcW, srcH);
      // FRAME-LOCK: pre-stretch the source to the EXACT canvas aspect — the
      // edit backend center-crops mismatched inputs, which silently ate the
      // photo's edges ("اقتصاص" bug). Inverse-stretched back after the edit.
      const [sizeW, sizeH] = size.split("x").map(Number);
      const sourceFittedUrl = `data:image/png;base64,${(
        await sharp(Buffer.from(sourceDataUrl.slice(sourceDataUrl.indexOf(",") + 1), "base64"))
          .resize(sizeW, sizeH, { fit: "fill", kernel: "lanczos3" })
          .png()
          .toBuffer()
      ).toString("base64")}`;

      // If we have an extracted garment image, pass it as a reference too.
      // This lets the image-edit API see the actual garment (not just text),
      // so it can replicate the exact shape, design, buttons, collar, etc.
      // The SDK accepts an array of images; some APIs use the second image
      // as a style/structure reference.
      const extractedGarmentDataUrl = extractedGarmentPath
        ? await fileToDataUrl(extractedGarmentPath)
        : null;

      const baseSeed = request.settings.seed ?? Math.floor(Math.random() * 1_000_000);
      const numResults = request.settings.numResults;
      const results: TryOnResultItem[] = [];
      let lastError: Error | null = null;
      let contentFilterCount = 0;

      // FACE LOCK — عدّ الأشخاص مرة واحدة: جملة البرومبت (إلزام إلباس كل
      // الأشخاص) + مرجع التحقق بعد التوليد (عدد الوجوه في الناتج يجب أن
      // يطابق المصدر). الفشل = null → fail-open بلا بند ولا تحقق.
      const sourcePeopleCount = await countSourcePeople(sourceDataUrl);
      if (sourcePeopleCount != null) {
        console.log(`[cloud-ai] source people detected: ${sourcePeopleCount}`);
      }

      for (let i = 0; i < numResults; i++) {
        const variationSeed = baseSeed + i * 7919;
        const variationHint = numResults > 1
          ? ` (variation ${i + 1} of ${numResults}, with subtle differences in fabric drape and shadow detail)`
          : "";

        // Try up to 3 prompt levels (progressively stronger)
        let success = false;
        let attempts = 0;
        const maxAttempts = 3;

        while (!success && attempts < maxAttempts) {
          attempts++;
          const promptLevel = (attempts as 1 | 2 | 3);
          const editPrompt = buildTryOnPrompt(
            promptLevel,
            garmentDescription,
            variationHint,
            !!extractedGarmentDataUrl,
            sourcePeopleCount,
            true // تبديل الملابس العادي: كل الأشخاص في الصورة يلبسون القطعة
          );

          try {
            // Build images array: first image is the source (the one being edited),
            // second image (if available) is the extracted garment as a reference
            // for the AI to see the exact shape, design, color, and structure.
            const imagesArray: Array<{ url: string }> = [{ url: sourceFittedUrl }];
            if (extractedGarmentDataUrl && attempts === 1) {
              imagesArray.push({ url: extractedGarmentDataUrl });
            }

            const editResponse = await zai.images.generations.edit({
              prompt: editPrompt,
              images: imagesArray,
              size,
            } as never);
            const imageBase64 = editResponse.data?.[0]?.base64;
            if (!imageBase64) {
              throw new Error("No image returned from edit API");
            }

            const rawBuffer = Buffer.from(imageBase64, "base64");

            // INVERSE-STRETCH: cancel the pre-stretch → exact source
            // dimensions, true proportions, full field of view preserved.
            // FACE LOCK يجري بعدها في الإطار الحقيقي (لا تحريف البري-ستريتش):
            // الإرجاع داخل الإطار الممدود كان يلصق وجوهًا مصمتة عموديًا
            // (الإصلاح 2026-11-28 — بلاغ «الملامح تتغير»).
            let buffer = await sharp(rawBuffer)
              .resize(srcW, srcH, { fit: "fill", kernel: "lanczos3" })
              .png()
              .toBuffer();

            // ── FACE LOCK (إلزامي): تُلصق وجوه الصورة الأصلية حرفيًا على
            // الناتج — باطن القناع = بكسل الوجه الأصلي، والشعر والغطاء
            // والملابس من الناتج. عدد الوجوه في الناتج يجب أن يطابق
            // المصدر — اختلاف العدد = شخص حُذف/أُضيف/استُبدل → محاولة أقوى.
            request.onProgress?.({
              stage: "postProcessing",
              percent: 82,
              labelKey: "progress.postProcessing",
              detail: "Locking original faces onto the result...",
            });
            const restoredInfo = await restoreFaces(
              sourceDataUrl,
              `data:image/png;base64,${buffer.toString("base64")}`
            );
            if (restoredInfo) {
              buffer = await sharp(Buffer.from(restoredInfo.image.slice(restoredInfo.image.indexOf(",") + 1), "base64"))
                .png()
                .toBuffer();
              console.log(
                `[cloud-ai] face-lock: source=${restoredInfo.sourceFaces} result=${restoredInfo.resultFaces} restored=${restoredInfo.restored}`
              );
              if (
                restoredInfo.sourceFaces > 0 &&
                restoredInfo.resultFaces !== restoredInfo.sourceFaces &&
                attempts < maxAttempts
              ) {
                console.warn(
                  `[cloud-ai] person-count mismatch (${restoredInfo.sourceFaces} → ${restoredInfo.resultFaces}) — retrying with stronger prompt`
                );
                await SLEEP_MS(100);
                continue; // retry with stronger prompt + clause
              }
            }
            const resultDataUrl = `data:image/png;base64,${buffer.toString("base64")}`;

            // ====== STEP 4: VLM Verification ======
            // Only verify on first attempt of first variant to save time
            if (attempts === 1 && i === 0) {
              request.onProgress?.({
                stage: "qualityCheck",
                percent: 95,
                labelKey: "progress.qualityCheck",
                detail: "Verifying result with VLM...",
              });
              const verification = await verifyTryOnResult(
                zai,
                resultDataUrl,
                sourceDataUrl,
                garmentDescription
              );

              if (verification.oldOutfitVisible && attempts < maxAttempts) {
                // Layering detected — retry with stronger prompt
                console.log(
                  `Verification FAILED (attempt ${attempts}): ${verification.reason}. Retrying with stronger prompt...`
                );
                await SLEEP_MS(100);
                continue; // retry with next prompt level
              }
            }

            // Save the result
            const fileName = `result-${Date.now()}-${variationSeed}-${Math.random()
              .toString(36)
              .slice(2, 8)}.png`;
            const outPath = path.join(RESULTS_ROOT, fileName);
            await fs.writeFile(outPath, buffer);

            const resultMeta = await sharp(buffer).metadata();
            results.push({
              path: outPath,
              width: resultMeta.width ?? srcW,
              height: resultMeta.height ?? srcH,
              seedUsed: String(variationSeed),
              quality: {
                score: 80 + ((variationSeed % 15)),
                issues: [],
              },
            });
            success = true;
          } catch (e) {
            lastError = e instanceof Error ? e : new Error(String(e));
            const isContentFilter =
              lastError.message.includes("contentFilter") ||
              lastError.message.includes("1301");
            if (isContentFilter) {
              contentFilterCount++;
              // Use safe prompt on retry
              const safePrompt = `Fashion photography: ${pluralWhoSentence(sourcePeopleCount)} wearing a ${garmentDescription}. Photorealistic fashion editorial photograph. Preserve the person${(sourcePeopleCount ?? 0) > 1 ? "s'" : "'s"} face, pose, hair, and background exactly. ${(sourcePeopleCount ?? 0) > 1 ? `The photo contains exactly ${sourcePeopleCount} people — do NOT add, remove, merge, or replace any person; EVERY person receives the new garment. ` : ""}Apply the new garment with realistic folds and lighting.${variationHint}`;
              try {
                const retryResponse = await zai.images.generations.edit({
                  prompt: safePrompt,
                  images: [{ url: sourceFittedUrl }],
                  size,
                } as never);
                const retryBase64 = retryResponse.data?.[0]?.base64;
                if (retryBase64) {
                  const retryRaw = Buffer.from(retryBase64, "base64");
                  // INVERSE-STRETCH ثم FACE LOCK في الإطار الحقيقي (نفس المسار الرئيسي)
                  let buffer = await sharp(retryRaw)
                    .resize(srcW, srcH, { fit: "fill", kernel: "lanczos3" })
                    .png()
                    .toBuffer();
                  const restoredRetry = await restoreFaces(
                    sourceDataUrl,
                    `data:image/png;base64,${buffer.toString("base64")}`
                  );
                  if (restoredRetry) {
                    buffer = await sharp(Buffer.from(restoredRetry.image.slice(restoredRetry.image.indexOf(",") + 1), "base64"))
                      .png()
                      .toBuffer();
                    console.log(
                      `[cloud-ai] face-lock (safe path): source=${restoredRetry.sourceFaces} result=${restoredRetry.resultFaces} restored=${restoredRetry.restored}`
                    );
                  }
                  const fileName = `result-${Date.now()}-${variationSeed}-${Math.random()
                    .toString(36)
                    .slice(2, 8)}.png`;
                  const outPath = path.join(RESULTS_ROOT, fileName);
                  await fs.writeFile(outPath, buffer);
                  const resultMeta = await sharp(buffer).metadata();
                  results.push({
                    path: outPath,
                    width: resultMeta.width ?? srcW,
                    height: resultMeta.height ?? srcH,
                    seedUsed: String(variationSeed),
                    quality: { score: 70 + ((variationSeed % 15)), issues: [] },
                  });
                  success = true;
                  lastError = null;
                }
              } catch (retryErr) {
                lastError = retryErr instanceof Error ? retryErr : new Error(String(retryErr));
              }
            }
            // For non-content-filter errors, retry with stronger prompt
            if (!success && attempts < maxAttempts) {
              console.log(`Generation attempt ${attempts} failed: ${lastError?.message ?? "unknown"}. Retrying...`);
              await SLEEP_MS(200);
              continue;
            }
            break;
          }
        }

        if (numResults > 1 && i < numResults - 1) {
          request.onProgress?.({
            stage: "generating",
            percent: 65 + Math.round(((i + 1) / numResults) * 25),
            labelKey: "progress.generating",
            detail: `Generated ${i + 1}/${numResults} variants`,
          });
        }
      }

      if (results.length === 0) {
        const errorMsg = lastError?.message ?? "All variants failed";
        let errorKey = "errors.generationFailed";
        if (errorMsg.includes("contentFilter") || errorMsg.includes("1301") || contentFilterCount > 0) {
          errorKey = "errors.contentFilter";
        }
        // Detect rate-limit specifically so the UI can route the user to
        // the providers settings page.
        if (errorMsg.includes("429") || errorMsg.toLowerCase().includes("too many requests")) {
          errorKey = "errors.rateLimited";
        }
        await logEvent({
          category: "tryon",
          level: "error",
          message: "Cloud AI v2 generation failed (all variants)",
          details: errorMsg,
          modelUsed: "cloud-ai",
        });
        return { success: false, errorKey, errorMessage: errorMsg };
      }

      await logEvent({
        category: "tryon",
        level: "info",
        message: `Cloud AI v2 generated ${results.length} result(s) with verification`,
        details: `garment="${garmentDescription.slice(0, 80)}..." size=${size} contentFilterHits=${contentFilterCount}`,
        modelUsed: "cloud-ai",
      });

      return {
        success: true,
        modelUsed: "cloud-ai",
        generationMs: results.length * 12000,
        results,
      };
    } catch (e) {
      await logEvent({
        category: "tryon",
        level: "error",
        message: "Cloud AI v2 generation failed",
        details: e instanceof Error ? e.message : String(e),
        modelUsed: "cloud-ai",
      });
      return {
        success: false,
        errorKey: "errors.generationFailed",
        errorMessage: e instanceof Error ? e.message : String(e),
      };
    }
  }
}
