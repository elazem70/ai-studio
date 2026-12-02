/**
 * Smart Generation Engine v1 — "يقرأ ← يحلل ← يفكر ← يولّد ← يدقّق"
 *
 * Built 2026-10-30 per owner request: the Image-Tools generator produced the
 * same flat look every time because the raw user text went straight to the
 * image model with zero interpretation. This engine adds a real creative
 * pipeline around BOTH the image and the video generators:
 *
 *   1. READING   — normalize the request (any language, incl. Arabic slang)
 *   2. ANALYSIS  — the smartest configured LLM breaks the request down
 *                  (subject, setting, composition, lighting, mood, style…)
 *   3. THINKING  — the same LLM writes a rich professional English prompt
 *                  + negative prompt + picks style & aspect ratio
 *   4. GENERATION— image: Pollinations/Flux with the enriched prompt
 *                  video: z-ai CogVideoX-3 via zai.video.generations.create
 *   5. REVIEW    — a VLM scores the result against the understood intent;
 *                  a low score triggers ONE smarter retry with the critique
 *                  baked into the prompt.
 *
 * The "smartest model" question is answered by callLLM() (free-llm.ts):
 * it walks the user-configured providers (Groq / Gemini / OpenRouter /
 * Cerebras / Mistral / Cohere / Cloudflare / NVIDIA / GitHub) and always
 * falls back to the built-in z-ai GLM — with a smartness-based ordering
 * defined here so reasoning-heavy providers go first.
 */

import { callLLM, getConfiguredProviders, type LLMProvider } from "@/lib/ai/free-llm";
import { getGatewayZai } from "@/lib/ai-gateway";
import { execFile } from "child_process";
import { generateImageBase64 } from "@/lib/ai/pollinations";
import { logEvent } from "@/lib/logger";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { dataRootSync } from "@/lib/security/resolve-file-path";

// FIX 2026-11-28 (اختبار كل الأدوات): كان المسار process.cwd()-نسبي — في
// build standalone يعمل الخادم من .next/standalone فتُحفظ نتائج التوليد
// الذكي في .next/standalone/data/results (مرآة تُمسح مع كل بناء) بدل
// data/results القانوني. توحيد الجذر مع بقية الأدوات عبر dataRootSync().
const RESULTS_ROOT = path.join(dataRootSync(), "results");

// ============================================================
// Types
// ============================================================

export type GenerationKind = "image" | "video";
export type AspectRatio = "1:1" | "16:9" | "9:16" | "4:3" | "3:4";

// ============================================================
// خيارات إنتاج الفيديو (طلب المالك 2026-11-16): أسلوب الإنتاج +
// حركة الكاميرا + الإضاءة — تُمرَّر للتفكير وتُلحق بالبرومبت ضمانًا.
// «واقعي» = الأشخاص يظهرون كبشر حقيقيين (طلب المالك الصريح).
// ============================================================

export type VideoProductionStyle =
  | "natural"        // طبيعي
  | "realistic"      // واقعي — أشخاص حقيقيون
  | "cinematic"      // سينمائي
  | "documentary"    // وثائقي
  | "dramatic"       // درامي
  | "anime"          // أنيمي
  | "3d"             // ثلاثي الأبعاد
  | "fantasy"        // فانتازيا
  | "neon"           // نيون مستقبلي
  | "warm"           // دافئ
  | "bw"             // أبيض وأسود
  | "commercial"     // إعلاني
  | "dreamy";        // حالم ناعم

export type VideoCameraMove =
  | "auto" | "static" | "dolly-in" | "dolly-out" | "tracking"
  | "orbit" | "aerial" | "handheld" | "pan";

export type VideoLighting =
  | "auto" | "natural-light" | "golden-hour" | "neon-light"
  | "dramatic-light" | "soft-light" | "studio" | "night";

export interface VideoProductionOptions {
  style?: VideoProductionStyle;
  camera?: VideoCameraMove;
  lighting?: VideoLighting;
}

/** وسوم احترافية إنجليزية تُلحق بالبرومبت ضمانًا حتى لو تجاهلها نموذج التفكير */
export const PROD_STYLE_TAGS: Record<VideoProductionStyle, string> = {
  natural: "natural organic look, true-to-life colors, unstyled everyday feel, lifelike textures",
  realistic: "photorealistic live-action footage, REAL HUMANS with natural skin texture, pores and imperfections, genuine facial features, true human proportions and anatomy, shot on a real cinema camera, indistinguishable from real-life video",
  cinematic: "cinematic film look, filmic color grading, shallow depth of field, anamorphic 35mm lens, dramatic professional framing",
  documentary: "documentary style, handheld realism, natural light, candid framing, muted true-to-life colors",
  dramatic: "high-contrast dramatic look, deep shadows, bold rim lighting, intense emotional mood",
  anime: "anime style, cel-shaded 2D animation, vivid colors, expressive characters, Japanese animation aesthetic",
  "3d": "3D rendered animation look, polished CGI, soft global illumination, glossy materials",
  fantasy: "epic fantasy style, magical atmosphere, rich saturated colors, otherworldly scenery, volumetric light",
  neon: "futuristic neon style, cyberpunk city glow, magenta and cyan rim light, reflective wet surfaces, night atmosphere",
  warm: "warm golden palette, soft amber tones, cozy inviting mood",
  bw: "black and white, classic monochrome film look, high tonal contrast, timeless",
  commercial: "polished commercial advertising look, clean bright lighting, crisp product-grade detail, premium feel",
  dreamy: "dreamy soft look, pastel palette, gentle glow bloom, ethereal hazy atmosphere",
};

export const PROD_CAMERA_TAGS: Record<VideoCameraMove, string> = {
  auto: "",
  static: "locked static camera on a tripod, steady framing, no camera movement",
  "dolly-in": "slow dolly-in camera movement, gradually pushing toward the subject",
  "dolly-out": "slow dolly-out camera movement, gradually pulling back to reveal the scene",
  tracking: "smooth lateral tracking shot following the subject",
  orbit: "smooth orbital camera movement circling around the subject",
  aerial: "sweeping aerial drone shot, high elevated perspective",
  handheld: "subtle handheld camera movement, organic lifelike sway",
  pan: "smooth horizontal panning shot across the scene",
};

export const PROD_LIGHTING_TAGS: Record<VideoLighting, string> = {
  auto: "",
  "natural-light": "natural daylight lighting",
  "golden-hour": "golden hour sunset lighting, warm rim light, long soft shadows",
  "neon-light": "neon lighting, colorful practical lights, glowing signs",
  "dramatic-light": "dramatic low-key lighting, strong contrast, chiaroscuro",
  "soft-light": "soft diffused lighting, gentle shadows, flattering wraparound light",
  studio: "clean studio lighting, controlled key and fill lights, seamless backdrop",
  night: "night scene lighting, moonlight and practical lights, deep blue ambience",
};

/**
 * يبني كتلة وسوم الإنتاج من الخيارات المختارة (تتجاهل "auto" والقيم الفارغة)
 * وتقوّي البرومبت السلبي لأسلوب «واقعي» حتى لا يظهر البشر رسومًا أو بلاستيكية.
 */
export function productionTagBlock(p?: VideoProductionOptions): { positive: string; negative: string } {
  if (!p) return { positive: "", negative: "" };
  const parts: string[] = [];
  if (p.style && p.style in PROD_STYLE_TAGS) parts.push(PROD_STYLE_TAGS[p.style]);
  if (p.camera && p.camera in PROD_CAMERA_TAGS && PROD_CAMERA_TAGS[p.camera]) parts.push(PROD_CAMERA_TAGS[p.camera]);
  if (p.lighting && p.lighting in PROD_LIGHTING_TAGS && PROD_LIGHTING_TAGS[p.lighting]) parts.push(PROD_LIGHTING_TAGS[p.lighting]);
  const negative =
    p.style === "realistic"
      ? "cartoon, anime, cgi, 3d render, illustration, plastic skin, doll-like faces, waxy skin, distorted anatomy, extra limbs"
      : "";
  return { positive: parts.join(", "), negative };
}

export interface SmartAnalysis {
  /** What the model understood from the request (Arabic, for the UI) */
  understanding: string;
  /** The analysis breakdown (Arabic, short) — subject/setting/light/… */
  analysis: string;
  /** The reasoning summary that led to the creative decisions (Arabic) */
  reasoning: string;
  /** Rich professional English prompt fed to the image/video model */
  enhancedPrompt: string;
  /** What to avoid */
  negativePrompt: string;
  /** Detected/chosen visual style */
  style: string;
  /** Chosen aspect ratio */
  aspectRatio: AspectRatio;
  /** Which provider did the thinking (transparency for the UI) */
  provider: string;
}

export interface SmartImageResult {
  ok: boolean;
  path: string;
  url: string;
  width: number;
  height: number;
  analysis: SmartAnalysis;
  attempts: number;
  critique: { score: number; note: string } | null;
  provider: string;
  imageModel: string;
  errorMessage?: string;
}

// ============================================================
// Provider ordering — smartest first (for the THINK step)
// ============================================================

/** Rough reasoning-capability ranking of the free providers. */
const SMARTNESS_ORDER: LLMProvider[] = [
  "google",     // Gemini 2.x — strong multimodal reasoning
  "openrouter", // user-selectable model (can be very strong)
  "groq",       // fast Llama 3.x 70b class
  "mistral",
  "cerebras",
  "cohere",
  "cloudflare",
  "github",     // retired, last resort among externals
  "zai",        // built-in GLM — final safety net (callLLM appends anyway)
];

/**
 * Pick the smartest CONFIGURED provider as the preferred thinker.
 * Falls back to undefined → callLLM uses its own order + z-ai safety net.
 */
export async function pickSmartestProvider(): Promise<LLMProvider | undefined> {
  try {
    const configured = await getConfiguredProviders();
    const ranked = SMARTNESS_ORDER.filter((p) => configured.includes(p));
    return ranked[0];
  } catch {
    return undefined;
  }
}

// ============================================================
// STEP 1-3: READ → ANALYZE → THINK
// ============================================================

const ANALYSIS_SYSTEM_PROMPT = `You are a world-class creative director and prompt engineer for AI image and video generation.

You receive a user request (often in Arabic, sometimes casual or vague). You must:

1. UNDERSTAND it (read between the lines — resolve ambiguity into the most likely professional interpretation).
2. ANALYZE the required visual: subject, action, environment, composition, camera, lighting, color palette, mood, style.
3. THINK and make creative decisions that make the result look professional (lighting scheme, lens, depth, composition rules like rule-of-thirds, quality tags).
4. OUTPUT one enhanced English prompt ready for a diffusion model (image) or a video model (camera motion + scene dynamics for video).

STRICT output — a single JSON object, no markdown fences, no commentary:
{
  "understanding": "جملة-جملتان بالعربية: ماذا فهمت من الطلب",
  "analysis": "سطران بالعربية: تفكيك الطلب (العنصر/المكان/الإضاءة/المزاج...)",
  "reasoning": "سطر بالعربية: لماذا اخترت هذه القرارات الإبداعية",
  "enhancedPrompt": "one rich professional English prompt (60-110 words) — concrete nouns, camera + lighting + composition + style tags, no abstract filler",
  "negativePrompt": "short English negative prompt (worst quality, artifacts, extra limbs, watermark ... as relevant)",
  "style": "photorealistic | cinematic | anime | 3d-render | digital-art | watercolor | product-shot",
  "aspectRatio": "1:1 | 16:9 | 9:16 | 4:3 | 3:4"
}

Rules for enhancedPrompt:
- For video: describe the SCENE + CAMERA MOVEMENT (slow dolly-in, orbit, handheld...) + motion of subjects + pacing. Single continuous shot.
- Never mention "AI", "prompt", or the word "enhanced".
- Keep the user's core intent EXACTLY; enrich around it, never replace it.`;

function extractJson(text: string): Record<string, unknown> | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

const ASPECTS: AspectRatio[] = ["1:1", "16:9", "9:16", "4:3", "3:4"];

/** Bounded LRU for analyzeRequest results (PERF cache — see analyzeRequest). */
const ANALYSIS_CACHE = new Map<string, SmartAnalysis>();
const ANALYSIS_CACHE_MAX = 60;
function analysisCachePut(key: string, value: SmartAnalysis): void {
  if (ANALYSIS_CACHE.has(key)) ANALYSIS_CACHE.delete(key);
  ANALYSIS_CACHE.set(key, value);
  if (ANALYSIS_CACHE.size > ANALYSIS_CACHE_MAX) {
    const oldest = ANALYSIS_CACHE.keys().next().value;
    if (oldest !== undefined) ANALYSIS_CACHE.delete(oldest);
  }
}

/**
 * READ + ANALYZE + THINK — turns any user request into a professional
 * generation plan. Never throws: on any failure it returns a honest
 * minimal plan built from the raw prompt so generation can proceed.
 */
export async function analyzeRequest(
  userPrompt: string,
  kind: GenerationKind,
  aspectHint?: AspectRatio,
  production?: VideoProductionOptions
): Promise<SmartAnalysis> {
  // PERF CACHE (2026-11-16): the READ→ANALYZE→THINK LLM step costs 3-10s.
  // Re-running the SAME request (user retries, tweaks seed, duplicate
  // submit, post-processing re-reads the prompt) must not pay that again —
  // the analysis is deterministic input → cache by exact request identity.
  // Quality is IDENTICAL (same plan reused, not a cheaper plan). Bounded
  // LRU (60) keeps memory negligible on the 3GB box.
  const cacheKey = JSON.stringify([userPrompt, kind, aspectHint ?? "", production ?? null]);
  const cached = ANALYSIS_CACHE.get(cacheKey);
  if (cached) return cached;

  const tags = productionTagBlock(production);
  const fallback: SmartAnalysis = {
    understanding: userPrompt.slice(0, 200),
    analysis: kind === "video" ? "طلب فيديو — تحويل مباشر بدون تفكير إضافي." : "طلب صورة — تحويل مباشر بدون تفكير إضافي.",
    reasoning: "تعذّر تشغيل خطوة التفكير، تم استخدام الطلب كما هو.",
    enhancedPrompt: tags.positive ? `${userPrompt}. Production style: ${tags.positive}.` : userPrompt,
    negativePrompt: tags.negative
      ? `worst quality, low quality, blurry, watermark, text artifacts, ${tags.negative}`
      : "worst quality, low quality, blurry, watermark, text artifacts",
    style: production?.style || "photorealistic",
    aspectRatio: aspectHint ?? "1:1",
    provider: "none",
  };

  const prefer = await pickSmartestProvider();
  try {
    const prodPrefs =
      production && (production.style || production.camera || production.lighting)
        ? `USER PRODUCTION PREFERENCES (apply them STRICTLY — they override your own style choice):\n` +
          (production.style ? `STYLE: ${production.style} (${PROD_STYLE_TAGS[production.style]})\n` : "") +
          (production.camera && production.camera !== "auto" ? `CAMERA MOVEMENT: ${production.camera} (${PROD_CAMERA_TAGS[production.camera]})\n` : "") +
          (production.lighting && production.lighting !== "auto" ? `LIGHTING: ${production.lighting} (${PROD_LIGHTING_TAGS[production.lighting]})\n` : "")
        : "";
    const res = await callLLM(
      [
        { role: "system", content: ANALYSIS_SYSTEM_PROMPT },
        {
          role: "user",
          content: `KIND: ${kind === "video" ? "VIDEO (short single-shot clip)" : "IMAGE"}\n` +
            (aspectHint ? `USER ASPECT PREFERENCE: ${aspectHint} (respect it)\n` : "") +
            prodPrefs +
            `REQUEST:\n${userPrompt.trim()}`,
        },
      ],
      { preferProvider: prefer, temperature: 0.6, maxTokens: 900 }
    );

    const json = extractJson(res.text);
    if (!json) {
      const fb = { ...fallback, provider: res.provider };
      analysisCachePut(cacheKey, fb);
      return fb;
    }

    const enhancedPrompt = String(json.enhancedPrompt || "").trim() || fallback.enhancedPrompt;
    const rawAspect = String(json.aspectRatio || "") as AspectRatio;
    const base = kind === "video" ? `${enhancedPrompt} (single continuous shot, smooth natural motion)` : enhancedPrompt;
    const result: SmartAnalysis = {
      understanding: String(json.understanding || fallback.understanding).slice(0, 400),
      analysis: String(json.analysis || fallback.analysis).slice(0, 500),
      reasoning: String(json.reasoning || fallback.reasoning).slice(0, 400),
      // ضمان أسلوب الإنتاج: تُلحق الوسوم دائمًا حتى لو اختصرها نموذج التفكير
      enhancedPrompt: tags.positive ? `${base}. Production style: ${tags.positive}.` : base,
      negativePrompt: tags.negative
        ? `${String(json.negativePrompt || fallback.negativePrompt).slice(0, 240)}, ${tags.negative}`.slice(0, 300)
        : String(json.negativePrompt || fallback.negativePrompt).slice(0, 300),
      style: production?.style || String(json.style || fallback.style).slice(0, 40),
      aspectRatio: ASPECTS.includes(rawAspect) ? rawAspect : (aspectHint ?? "1:1"),
      provider: res.provider,
    };
    analysisCachePut(cacheKey, result);
    return result;
  } catch (e) {
    console.warn("[smart-generation] analysis failed:", e instanceof Error ? e.message : e);
    return fallback;
  }
}

// ============================================================
// STEP 5: REVIEW (VLM critique of a generated IMAGE)
// ============================================================

async function critiqueImage(
  dataUrl: string,
  understanding: string,
  enhancedPrompt: string
): Promise<{ score: number; note: string; fix: string }> {
  try {
    const zai = await getSharedZaiClient();
    const response = await zai.chat.completions.createVision({
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Rate this generated image against the creative intent.

INTENT: ${understanding.slice(0, 300)}
PROMPT USED: ${enhancedPrompt.slice(0, 300)}

Score 0-100 on: prompt fidelity, professional quality (lighting/composition/detail), absence of artifacts.
Output JSON only: {"score": 0-100, "note": "one short sentence", "fix": "if score<70: one concrete English instruction to fix the biggest problem, else empty string"}`,
            },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      thinking: { type: "disabled" },
    } as never);
    const text = response.choices?.[0]?.message?.content ?? "";
    const json = extractJson(text);
    if (json) {
      return {
        score: Math.max(0, Math.min(100, Number(json.score) || 0)),
        note: String(json.note || "").slice(0, 200),
        fix: String(json.fix || "").slice(0, 200),
      };
    }
  } catch (e) {
    console.warn("[smart-generation] critique failed:", e instanceof Error ? e.message : e);
  }
  return { score: 75, note: "تعذر التدقيق الآلي — قبول النتيجة.", fix: "" };
}

// ============================================================
// FULL VIDEO PIPELINE (async job style — generation takes minutes)
// ============================================================

// ============================================================
// VIDEO RENDER OPTIONS (2026-11 owner request):
// duration 5s→1h, display method, speed, size, format, voice-over
// ============================================================

/** Display method for the generated clip */
export type VideoDisplayMethod = "normal" | "loop" | "pingpong";
/** Voice character for the audio track */
export type VideoVoiceCharacter = "woman" | "man" | "girl" | "boy" | "narrator-m" | "narrator-f" | "deep-m";
/** Narration language / dialect (drives the script the LLM writes) */
export type VideoVoiceLanguage =
  | "ar-msa" | "ar-egy" | "ar-gulf" | "ar-levant" | "ar-iraq" | "ar-morocco" | "ar-yemen" | "ar-sudan"
  | "en" | "fr" | "tr" | "es" | "de" | "ur" | "custom";

export interface VideoVoiceOptions {
  enabled: boolean;
  character: VideoVoiceCharacter;
  language: VideoVoiceLanguage;
  /** Custom language label when language === "custom" */
  customLanguage?: string;
  /** Speech text — if empty, the LLM writes a narration script from the prompt */
  text?: string;
  /** TTS speech rate 0.5–2.0 */
  speechSpeed?: number;
}

export interface VideoRenderOptions {
  /** Target duration in seconds (5 … 3600) */
  durationSec?: number;
  displayMethod?: VideoDisplayMethod;
  /** Playback speed multiplier (0.25 / 0.5 / 0.75 / 1 / 1.5 / 2 / 4) */
  speed?: number;
  /** Display size: "480p" | "720p" | "1080p" | "2k" | "4k" */
  resolution?: string;
  /** Output container: "mp4" | "webm" | "mov" | "avi" | "mkv" | "gif" */
  format?: string;
  voice?: VideoVoiceOptions;
  /** أسلوب الإنتاج + حركة الكاميرا + الإضاءة (طلب المالك 2026-11-16) */
  production?: VideoProductionOptions;
}

export interface SmartVideoJob {
  jobId: string;
  status: "thinking" | "generating" | "downloading" | "post" | "done" | "error";
  percent: number;
  /** Server-side stage key for the UI (progress.* label keys) */
  stage: string;
  stageLabelAr: string;
  stageLabelEn: string;
  analysis: SmartAnalysis | null;
  model: string;
  taskId: string | null;
  backend?: string;
  result: { url: string; remoteUrl: string; coverUrl: string; sizeMB: number } | null;
  errorMessage?: string;
  startedAt: number;
  updatedAt: number;
  /** Gateway-poll throttle: last time we actually queried the backend */
  lastGatewayQueryAt?: number;
  /** Retry countdown info for the UI (when create is backing off a 429) */
  retryNote?: string;
  /** Chosen render options (duration / method / speed / size / format / voice) */
  renderOptions?: VideoRenderOptions;
  /** Info note about the audio track (which voice / language was used) */
  audioNote?: string;
  /** True once post-processing (duration/speed/size/format/audio) finished */
  postDone?: boolean;
}

type VideoJobGlobal = { smartVideoJobs?: Map<string, SmartVideoJob> };
const g = globalThis as unknown as VideoJobGlobal;
if (!g.smartVideoJobs) g.smartVideoJobs = new Map();
export const smartVideoJobs: Map<string, SmartVideoJob> = g.smartVideoJobs;

const STAGES = {
  thinking: { key: "thinking", ar: "القراءة والتحليل والتفكير…", en: "Reading, analyzing & thinking…", percent: 12 },
  generating: { key: "generating", ar: "توليد الفيديو (CogVideoX-3)…", en: "Generating video (CogVideoX-3)…", percent: 55 },
  downloading: { key: "downloading", ar: "تنزيل الفيديو وتجهيزه…", en: "Downloading & preparing video…", percent: 90 },
  post: { key: "post", ar: "تجهيز المدة والسرعة والحجم والصوت…", en: "Applying duration, speed, size & audio…", percent: 94 },
  done: { key: "done", ar: "تم", en: "Done", percent: 100 },
  error: { key: "error", ar: "فشل", en: "Failed", percent: 100 },
} as const;

function setStage(job: SmartVideoJob, s: keyof typeof STAGES) {
  const st = STAGES[s];
  job.status = s as SmartVideoJob["status"];
  job.stage = st.key;
  job.stageLabelAr = st.ar;
  job.stageLabelEn = st.en;
  job.percent = st.percent;
  job.updatedAt = Date.now();
}

/**
 * Video task backends:
 *   1. ZHIPU_API_KEY (env or DB llm:zhipu_key) → the PUBLIC z.ai/Zhipu open
 *      platform (open.bigmodel.cn) — cogvideox-3 via REST, works ANYWHERE
 *      including Codespaces. Get a free key at https://open.bigmodel.cn.
 *   2. The built-in z-ai SDK (internal gateway) — only reachable from the
 *      Z.ai sandbox / local server environment.
 */
async function zhipuApiKey(): Promise<string> {
  const env = process.env?.ZHIPU_API_KEY?.trim() || "";
  if (env) return env;
  try {
    const { db } = await import("@/lib/db");
    const row = await db.setting.findUnique({ where: { key: "llm:zhipu_key" } }).catch(() => null);
    return row?.value?.trim() || "";
  } catch {
    return "";
  }
}

/** Detect a 429 rate-limit error from the z-ai SDK / fetch. */
function is429(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return m.includes("429") || m.toLowerCase().includes("too many requests");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * PERF: one shared z-ai client per process (2026-11-16).
 * The SDK's create() does env/transport setup on EVERY call — five call
 * sites here each paid that cost per generation step. The client is
 * stateless for our usage, so caching it shaves ~0.1-0.3s off every
 * image/video generation step without changing behavior.
 */
type ZaiClient = {
  images: { generations: Record<string, (o: unknown) => Promise<unknown>> };
  video: { generations: Record<string, (o: unknown) => Promise<unknown>> };
  chat: { completions: Record<string, (o: unknown) => Promise<any>> };
  async: { result: { query: (taskId: string) => Promise<unknown> } };
};
type ZaiGlobal = { __smartGenZaiClient?: Promise<ZaiClient> };
const zg = globalThis as unknown as ZaiGlobal;
export function getSharedZaiClient(): Promise<ZaiClient> {
  /* 2026-11-16: عبر البوابة المركزية — عميل واحد + توافقية وتهدئة 429
   * مشتركة مع كل الخدمات (كانت هنا نسخة مستقلة تُغذّي عاصفة الخنق). */
  return getGatewayZai() as unknown as Promise<ZaiClient>;
}

async function createVideoTask(prompt: string): Promise<{ taskId: string; backend: string }> {
  const zhipu = await zhipuApiKey();
  if (zhipu) {
    const res = await fetch("https://open.bigmodel.cn/api/paas/v4/videos/generations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${zhipu}` },
      body: JSON.stringify({ model: "cogvideox-3", prompt }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      throw new Error(`Zhipu video API ${res.status}: ${t.slice(0, 160)}`);
    }
    const data = (await res.json()) as { id?: string; task_id?: string };
    const taskId = data?.id || data?.task_id;
    if (!taskId) throw new Error("Zhipu video API did not return a task id");
    return { taskId, backend: "zhipu-public" };
  }

  // z-ai internal gateway — it rate-limits video creates (429), so retry
  // patiently with backoff inside the background job (the client is polling,
  // nobody is waiting on this request).
  const zai = await getSharedZaiClient();
  const DELAYS = [0, 12_000, 25_000, 45_000];
  for (let attempt = 0; attempt < DELAYS.length; attempt++) {
    if (DELAYS[attempt]) await sleep(DELAYS[attempt]);
    try {
      const createRes = (await zai.video.generations.create({ prompt } as never)) as {
        id?: string; task_id?: string; taskId?: string;
      };
      const taskId = createRes?.id || createRes?.task_id || createRes?.taskId;
      if (!taskId) throw new Error("لم يُرجع مولّد الفيديو معرّف مهمة");
      if (attempt > 0) console.log(`[smart-generation] video create succeeded on retry ${attempt}`);
      return { taskId, backend: "zai-internal" };
    } catch (e) {
      if (is429(e)) {
        console.warn(`[smart-generation] video create 429 (attempt ${attempt + 1}/${DELAYS.length}) — backing off`);
        continue;
      }
      throw e; // non-rate-limit errors fail fast
    }
  }
  throw new Error(
    "مولّد الفيديو مشغول حالياً (تم تجاوز حد معدل الطلبات). انتظر دقيقة واحدة ثم أعد المحاولة. / Video generator is rate-limited (429) after retries — wait a minute and try again."
  );
}

async function queryVideoTask(taskId: string, backend: string): Promise<{
  status: string;
  videoUrl?: string;
  coverUrl?: string;
}> {
  if (backend === "zhipu-public") {
    const zhipu = await zhipuApiKey();
    const res = await fetch(`https://open.bigmodel.cn/api/paas/v4/async-result/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${zhipu}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Zhipu poll ${res.status}`);
    const data = (await res.json()) as {
      task_status?: string;
      video_result?: Array<{ url?: string; cover_image_url?: string }>;
    };
    return {
      status: String(data?.task_status || "").toUpperCase(),
      videoUrl: data?.video_result?.[0]?.url,
      coverUrl: data?.video_result?.[0]?.cover_image_url,
    };
  }

  const zai = await getSharedZaiClient();
  const q = (await zai.async.result.query(taskId)) as {
    task_status?: string;
    video_result?: Array<{ url?: string; cover_image_url?: string }>;
  };
  return {
    status: String(q?.task_status || "").toUpperCase(),
    videoUrl: q?.video_result?.[0]?.url,
    coverUrl: q?.video_result?.[0]?.cover_image_url,
  };
}

// ============================================================
// POST-PROCESSING (2026-11): duration 5s→1h · display method ·
// speed · resolution · format · voice-over (TTS by character)
// ============================================================

function clampNumber(v: unknown, min: number, max: number, dflt: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

function runFfmpeg(args: string[], timeoutMs = 30 * 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, _so, se) => {
      if (err) reject(new Error(`ffmpeg: ${String(se).slice(-400) || err.message}`));
      else resolve();
    });
  });
}

/** Build the atempo chain for audio speed (each node supports 0.5–2.0). */
function atempoChain(speed: number): string {
  const nodes: string[] = [];
  let remaining = speed;
  while (remaining > 2.0 + 1e-6) { nodes.push("atempo=2.0"); remaining /= 2.0; }
  while (remaining < 0.5 - 1e-6) { nodes.push("atempo=0.5"); remaining *= 2.0; }
  nodes.push(`atempo=${remaining.toFixed(4)}`);
  return nodes.join(",");
}

/** Target pixel height per resolution key. */
const RES_HEIGHT: Record<string, number> = { "480p": 480, "720p": 720, "1080p": 1080, "2k": 1440, "4k": 2160 };

/** ffmpeg encoder args per output container (matches video/convert route). */
const OUT_ENCODERS: Record<string, string[]> = {
  mp4: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"],
  webm: ["-c:v", "libvpx", "-b:v", "2M", "-c:a", "libopus", "-b:a", "96k"],
  mov: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "128k"],
  avi: ["-c:v", "mpeg4", "-q:v", "5", "-c:a", "libmp3lame", "-b:a", "128k"],
  mkv: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "128k"],
  gif: ["-c:v", "gif", "-loop", "0"],
};

/** Voice character → z-ai TTS voice id (tongtong/chuichui/xiaochen/jam/kazi/douji/luodo). */
const VOICE_MAP: Record<VideoVoiceCharacter, string> = {
  woman: "tongtong",
  girl: "chuichui",
  man: "xiaochen",
  boy: "douji",
  "narrator-m": "jam",
  "narrator-f": "luodo",
  "deep-m": "kazi",
};

const LANG_LABEL: Record<VideoVoiceLanguage, string> = {
  "ar-msa": "الفصحى",
  "ar-egy": "العربية المصرية",
  "ar-gulf": "العربية الخليجية",
  "ar-levant": "العربية الشامية",
  "ar-iraq": "العربية العراقية",
  "ar-morocco": "العربية المغربية (الدارجة)",
  "ar-yemen": "العربية اليمنية",
  "ar-sudan": "العربية السودانية",
  en: "English",
  fr: "Français",
  tr: "Türkçe",
  es: "Español",
  de: "Deutsch",
  ur: "اردو",
  custom: "custom",
};

/** Ask the smartest configured LLM for a short narration script (fallback: fixed template). */
async function writeNarrationScript(prompt: string, lang: VideoVoiceLanguage, custom: string | undefined): Promise<string> {
  const langName = lang === "custom" ? (custom || "the language of the prompt") : LANG_LABEL[lang];
  try {
    const sys = `You are a professional video narrator/scriptwriter. The user generated a video with this idea: "${prompt.slice(0, 500)}".
Write a SHORT voice-over narration script (2–4 sentences, max 400 characters) in ${langName}.
Match the video's mood. Output ONLY the narration text itself — no quotes, no headers, no explanations.`;
    const out = await callLLM([{ role: "user", content: sys }]);
    const text = String(out?.text || "").trim().replace(/^["'«]|["'»]$/g, "");
    if (text) return text.slice(0, 1000);
  } catch { /* fall through to template */ }
  // Template fallback in Arabic/English
  if (lang.startsWith("ar")) return `شاهد هذا المشهد: ${prompt.slice(0, 180)}`;
  return `Watch this scene: ${prompt.slice(0, 180)}`;
}

/** Generate one TTS wav via the z-ai SDK with 429 backoff. Returns null on failure. */
async function generateTTSWav(text: string, voice: string, speed: number): Promise<Buffer | null> {
  const DELAYS = [0, 15_000, 30_000, 60_000];
  for (let attempt = 0; attempt < DELAYS.length; attempt++) {
    if (DELAYS[attempt]) await sleep(DELAYS[attempt]);
    try {
      const zai = await getSharedZaiClient();
      const res = await (zai as any).audio.tts.create({
        input: text.slice(0, 1000),
        voice,
        speed: Math.min(2, Math.max(0.5, speed)),
        response_format: "wav",
        stream: false,
      });
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(new Uint8Array(ab));
      if (buf.length > 2000) return buf;
    } catch (e) {
      if (is429(e)) { console.warn(`[smart-generation] TTS 429 (attempt ${attempt + 1}/${DELAYS.length})`); continue; }
      console.warn("[smart-generation] TTS failed:", e instanceof Error ? e.message : e);
      return null;
    }
  }
  return null;
}

/**
 * Render the final deliverable from the base CogVideoX clip:
 *   1. duration (loop / ping-pong until durationSec, 5s…1h)
 *   2. display method (normal | loop | pingpong)
 *   3. speed (setpts + atempo)
 *   4. resolution scale
 *   5. voice-over: narration script → TTS (character voice) → mux (loop to fit)
 *   6. container format (gif drops audio)
 * Runs in the background; job is updated when finished. On failure the
 * base clip is delivered as-is with a warning note.
 */
async function postProcessSmartVideo(job: SmartVideoJob, baseFile: string): Promise<void> {
  const o = job.renderOptions || {};
  const base = path.join(RESULTS_ROOT, baseFile);
  const dur = Math.min(3600, Math.max(5, Math.round(o.durationSec || 5)));
  const speed = [0.25, 0.5, 0.75, 1, 1.5, 2, 4].includes(Number(o.speed)) ? Number(o.speed) : 1;
  const method = (o.displayMethod || "normal") as VideoDisplayMethod;
  const res = RES_HEIGHT[o.resolution || "720p"] || 720;
  const fmt = (o.format || "mp4") as keyof typeof OUT_ENCODERS;
  const voice = o.voice || { enabled: false, character: "woman" as VideoVoiceCharacter, language: "ar-msa" as VideoVoiceLanguage, speechSpeed: 1 };

  setStage(job, "post");
  job.updatedAt = Date.now();

  try {
    // ---------- PASS 1a: one cycle (pingpong if chosen) with speed + scale ----------
    const tmpCycle = path.join(RESULTS_ROOT, `smart-video-cycle-${job.jobId}.mp4`);
    const vfTail = [
      ...(speed !== 1 ? [`setpts=PTS/${speed}`] : []),
      `scale=-2:${res}:flags=lanczos`,
    ];
    let args1: string[];
    if (method === "pingpong") {
      args1 = [
        "-i", base,
        "-filter_complex",
        `split[a][b];[b]reverse[rb];[a][rb]concat=n=2:v=1:a=0[vout]${vfTail.length ? `;[vout]${vfTail.join(",")}[vout2]` : ""}`,
        "-map", vfTail.length ? "[vout2]" : "[vout]",
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        tmpCycle,
      ];
    } else {
      args1 = [
        "-i", base,
        ...(vfTail.length ? ["-vf", vfTail.join(",")] : []),
        "-map", "0:v:0",
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        tmpCycle,
      ];
    }
    await runFfmpeg(args1, 20 * 60_000);

    // ---------- PASS 1b: loop the cycle to the exact requested duration ----------
    const tmpSilent = path.join(RESULTS_ROOT, `smart-video-tmp-${job.jobId}.mp4`);
    if (dur > 0) {
      await runFfmpeg([
        "-stream_loop", "-1", "-i", tmpCycle,
        "-t", String(dur),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        tmpSilent,
      ], 60 * 60_000);
      await fs.unlink(tmpCycle).catch(() => {});
    } else {
      await fs.rename(tmpCycle, tmpSilent).catch(() => {});
    }

    // ---------- PASS 2: voice-over (TTS) + mux into target format ----------
    let finalName = `smart-video-${Date.now()}.${fmt}`;
    let finalPath = path.join(RESULTS_ROOT, finalName);
    let audioNote = "";

    const enc = OUT_ENCODERS[fmt] || OUT_ENCODERS.mp4;
    if (voice.enabled && fmt !== "gif") {
      const script = (voice.text && voice.text.trim())
        ? voice.text.trim().slice(0, 1000)
        : await writeNarrationScript(job.analysis?.enhancedPrompt || "", voice.language, voice.customLanguage);
      const ttsBuf = await generateTTSWav(script, VOICE_MAP[voice.character] || "tongtong", voice.speechSpeed || 1);
      if (ttsBuf) {
        const wavPath = path.join(RESULTS_ROOT, `smart-video-tts-${job.jobId}.wav`);
        await fs.writeFile(wavPath, ttsBuf);
        const atempo = atempoChain(voice.speechSpeed || 1);
        const args2 = [
          "-i", tmpSilent, "-i", wavPath,
          "-filter_complex",
          `[1:a]${atempo}[sp];[sp]aloop=loop=-1:size=2e9[vo];[vo]atrim=0:${dur},afade=t=out:st=${Math.max(0, dur - 0.8)}:d=0.8[aout]`,
          "-map", "0:v:0", "-map", "[aout]",
          ...enc,
          "-t", String(dur),
          finalPath,
        ];
        await runFfmpeg(args2, 60 * 60_000);
        await fs.unlink(wavPath).catch(() => {});
        audioNote = `صوت: ${voice.character} · ${voice.language === "custom" ? voice.customLanguage : LANG_LABEL[voice.language]}`;
      } else {
        // TTS unavailable → deliver silent video in the requested format
        const argsSilent = ["-i", tmpSilent, ...enc.filter((a) => a !== "-c:a" && a !== "aac" && a !== "libopus" && a !== "libmp3lame" && !/^-b:a$/.test(a) && !/^(128|96)k$/.test(a)), finalPath];
        await runFfmpeg(argsSilent, 60 * 60_000).catch(async () => {
          await fs.copyFile(tmpSilent, finalPath);
        });
        audioNote = "تعذر توليد الصوت (حد معدل الطلبات) — الفيديو صامت.";
      }
    } else if (fmt === "gif") {
      const argsGif = ["-i", tmpSilent, "-loop", "0", finalPath];
      await runFfmpeg(argsGif, 60 * 60_000);
    } else {
      await fs.copyFile(tmpSilent, finalPath);
    }

    await fs.unlink(tmpSilent).catch(() => {});
    const st = await fs.stat(finalPath);
    const keepBase = dur > 60 || fmt !== "mp4" || speed !== 1 || res !== 720; // keep base for small defaults
    if (!keepBase) await fs.unlink(base).catch(() => {});

    job.result = {
      url: `/results/${finalName}`,
      remoteUrl: job.result?.remoteUrl || "",
      coverUrl: job.result?.coverUrl || "",
      sizeMB: Math.round((st.size / 1024 / 1024) * 10) / 10,
    };
    job.audioNote = audioNote || undefined;
    job.postDone = true;
    setStage(job, "done");
    await logEvent({
      category: "system",
      message: `Smart video post-processing OK: ${finalName} (${dur}s, ${speed}x, ${o.resolution}, ${fmt}, voice=${voice.enabled ? voice.character : "off"})`,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[smart-generation] post-processing failed:", msg);
    // Deliver the base clip rather than nothing
    try {
      if (!job.result) {
        job.result = {
          url: `/results/${baseFile}`,
          remoteUrl: "", coverUrl: "",
          sizeMB: Math.round(((await fs.stat(base)).size / 1024 / 1024) * 10) / 10,
        };
      }
      job.audioNote = "تعذّر تطبيق بعض خيارات العرض — تم تسليم الفيديو الأساسي.";
      job.postDone = true;
      setStage(job, "done");
    } catch {
      job.errorMessage = "فشل تجهيز الفيديو النهائي: " + msg.slice(0, 200);
      setStage(job, "error");
    }
  }
}

/**
 * Start the smart video pipeline (non-blocking):
 *   [1-3] analysis runs inline (a few seconds) so the UI can already show
 *         what the model understood, then the CogVideoX-3 task starts and
 *         the client polls GET ?jobId= (see pollSmartVideoJob).
 */
export async function startSmartVideoJob(opts: {
  prompt: string;
  aspectRatio?: AspectRatio;
} & VideoRenderOptions): Promise<SmartVideoJob> {
  const jobId = `vid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  // أسلوب الإنتاج: تحقق صارم من القيم المسموحة (بقية القيم تُسقط بصمت)
  const prodKeys = <K extends Record<string, unknown>>(map: K, v: unknown): keyof K | undefined =>
    v && Object.keys(map).includes(String(v)) ? (String(v) as keyof K) : undefined;
  const production: VideoProductionOptions | undefined = opts.production
    ? {
        style: prodKeys(PROD_STYLE_TAGS, opts.production.style) as VideoProductionStyle | undefined,
        camera: prodKeys(PROD_CAMERA_TAGS, opts.production.camera) as VideoCameraMove | undefined,
        lighting: prodKeys(PROD_LIGHTING_TAGS, opts.production.lighting) as VideoLighting | undefined,
      }
    : undefined;
  const renderOptions: VideoRenderOptions = {
    production,
    durationSec: clampNumber(opts.durationSec, 5, 3600, 5),
    displayMethod: ("normal|loop|pingpong".includes(String(opts.displayMethod)) && opts.displayMethod) || "normal",
    speed: [0.25, 0.5, 0.75, 1, 1.5, 2, 4].includes(Number(opts.speed)) ? Number(opts.speed) : 1,
    resolution: ["480p", "720p", "1080p", "2k", "4k"].includes(String(opts.resolution)) ? String(opts.resolution) : "720p",
    format: ["mp4", "webm", "mov", "avi", "mkv", "gif"].includes(String(opts.format)) ? String(opts.format) : "mp4",
    voice: opts.voice && typeof opts.voice === "object" ? {
      enabled: !!opts.voice.enabled,
      character: ("woman|man|girl|boy|narrator-m|narrator-f|deep-m".includes(String(opts.voice.character)) && opts.voice.character) || "woman",
      language: (String(opts.voice.language || "ar-msa")) as VideoVoiceLanguage,
      customLanguage: typeof opts.voice.customLanguage === "string" ? opts.voice.customLanguage.slice(0, 60) : undefined,
      text: typeof opts.voice.text === "string" ? opts.voice.text.slice(0, 2000) : undefined,
      speechSpeed: clampNumber(opts.voice.speechSpeed, 0.5, 2, 1),
    } : { enabled: false, character: "woman", language: "ar-msa", speechSpeed: 1 },
  };
  const job: SmartVideoJob = {
    jobId,
    status: "thinking",
    percent: 5,
    stage: "thinking",
    stageLabelAr: STAGES.thinking.ar,
    stageLabelEn: STAGES.thinking.en,
    analysis: null,
    model: "cogvideox-3",
    taskId: null,
    result: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    renderOptions,
  };
  smartVideoJobs.set(jobId, job);

  void (async () => {
    try {
      // [1-3] READ → ANALYZE → THINK (مع خيارات الإنتاج: الأسلوب/الكاميرا/الإضاءة)
      job.analysis = await analyzeRequest(opts.prompt, "video", opts.aspectRatio, production);

      // [4] GENERATE — CogVideoX-3 (Zhipu public API or built-in gateway)
      setStage(job, "generating");
      job.retryNote = "جارٍ بدء مهمة الفيديو… (إن كان المولّد مشغولاً سنُعيد المحاولة تلقائياً)";
      const { taskId, backend } = await createVideoTask(job.analysis.enhancedPrompt);
      job.retryNote = undefined;
      job.taskId = taskId;
      job.backend = backend;

      await logEvent({
        category: "system",
        message: `Smart video gen started: ${taskId} (thinker=${job.analysis.provider}, backend=${backend})`,
        details: job.analysis.enhancedPrompt.slice(0, 160),
      });
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      const unreachable =
        raw.includes("fetch failed") || raw.includes("internal-api") || raw.includes("ENOTFOUND") || raw.includes("ETIMEDOUT");
      if (unreachable) {
        job.errorMessage =
          "مولّد الفيديو الداخلي غير متاح من هذه البيئة (يعمل داخل بيئة Z.ai والخادم المحلي). الحل: أضف مفتاح ZHIPU_API_KEY مجاني من open.bigmodel.cn في صفحة المفاتيح أو متغير البيئة، وسيعمل من أي مكان.";
      } else if (is429(e)) {
        job.errorMessage =
          "مولّد الفيديو مشغول الآن — تم تجاوز حد معدل الطلبات مؤقتاً. انتظر دقيقة واحدة ثم اضغط توليد مرة أخرى.";
      } else {
        job.errorMessage = raw;
      }
      setStage(job, "error");
      await logEvent({
        category: "system", level: "error",
        message: "Smart video gen failed to start",
        details: raw,
      });
    }
  })();

  return job;
}

/**
 * Poll one smart-video job; advances the z-ai task and, on SUCCESS,
 * downloads the mp4 into data/results so it is served locally
 * (the remote URL expires).
 */
export async function pollSmartVideoJob(jobId: string): Promise<SmartVideoJob | undefined> {
  const job = smartVideoJobs.get(jobId);
  if (!job) return undefined;

  // Throttle gateway queries: the client polls every ~4s, but the backend
  // (z-ai gateway / Zhipu) only needs (and allows) far fewer queries.
  // Answer intermediate polls from the cached job state instead.
  // PERF (2026-11-16): 8s → 6s — completion is noticed ~2s sooner on
  // average; poll errors/429s are tolerated downstream so this is safe.
  const GATEWAY_MIN_INTERVAL = 6000;
  if (job.status === "generating" && job.taskId) {
    const since = Date.now() - (job.lastGatewayQueryAt ?? 0);
    if (since < GATEWAY_MIN_INTERVAL) {
      return job; // too soon — serve cached state, no gateway call
    }
    job.lastGatewayQueryAt = Date.now();
    try {
      const q = await queryVideoTask(job.taskId, job.backend || "zai-internal");
      const st = q.status;

      if (st === "SUCCESS" && q.videoUrl) {
        setStage(job, "downloading");
        const remote = q.videoUrl;
        const cover = q.coverUrl || "";
        // download locally (remote URL expires)
        const res = await fetch(remote);
        if (!res.ok) throw new Error(`تنزيل الفيديو فشل (HTTP ${res.status})`);
        const buf = Buffer.from(await res.arrayBuffer());
        await fs.mkdir(RESULTS_ROOT, { recursive: true });
        const fileName = `smart-video-base-${Date.now()}.mp4`;
        await fs.writeFile(path.join(RESULTS_ROOT, fileName), buf);

        const baseSizeMB = Math.round((buf.length / 1024 / 1024) * 10) / 10;
        job.result = {
          url: `/results/${fileName}`,
          remoteUrl: remote,
          coverUrl: cover,
          sizeMB: baseSizeMB,
        };
        await logEvent({
          category: "system",
          message: `Smart video base clip OK: ${fileName} (${baseSizeMB}MB, ${Math.round((Date.now() - job.startedAt) / 1000)}s) — starting post-processing`,
        });
        // [5] POST — duration/method/speed/size/format/voice-over in background
        void postProcessSmartVideo(job, fileName);
      } else if (st === "FAILED" || st === "ERROR") {
        job.errorMessage = "فشل مولّد الفيديو في إنتاج المقطع — جرّب وصفاً آخر.";
        setStage(job, "error");
      } else {
        // still processing — gentle progress creep for the UI
        job.percent = Math.min(88, job.percent + 2);
        job.updatedAt = Date.now();
      }
    } catch (e) {
      // transient polling errors are tolerated (incl. gateway 429s); log softly
      const msg = e instanceof Error ? e.message : String(e);
      if (msg && !msg.includes("429")) {
        console.warn("[smart-generation] video poll error:", msg);
      }
    }
  }

  return job;
}

const ASPECT_DIMS: Record<AspectRatio, [number, number]> = {
  "1:1": [1024, 1024],
  "16:9": [1344, 768],
  "9:16": [768, 1344],
  "4:3": [1152, 864],
  "3:4": [864, 1152],
};

/**
 * Generate one image:
 *   1st choice — z-ai CogView (built-in SDK, no key, works in Codespaces;
 *                this is the same engine the try-on pipeline uses).
 *   fallback  — Pollinations/Flux (free; 402s/429s under load).
 */
async function generateImageOnce(opts: {
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  seed?: number;
}): Promise<{ dataUrl: string; engine: string }> {
  // --- z-ai CogView (primary) ---
  try {
    const zai = await getSharedZaiClient();
    const fullPrompt = opts.negative
      ? `${opts.prompt}\n\nAVOID: ${opts.negative}`
      : opts.prompt;
    const res = (await zai.images.generations.create({
      prompt: fullPrompt,
      size: `${opts.width}x${opts.height}`,
    } as never)) as { data?: Array<{ base64?: string }> };
    const b64 = res?.data?.[0]?.base64;
    if (b64) {
      return { dataUrl: `data:image/png;base64,${b64}`, engine: "zai-cogview" };
    }
  } catch (e) {
    console.warn("[smart-generation] z-ai image failed, trying pollinations:", e instanceof Error ? e.message : e);
  }
  // --- Pollinations (fallback) ---
  const gen = await generateImageBase64({
    prompt: opts.prompt,
    negative: opts.negative,
    width: opts.width,
    height: opts.height,
    seed: opts.seed,
    model: "flux",
  });
  return { dataUrl: gen.dataUrl, engine: "pollinations-flux" };
}

// ============================================================
// FULL IMAGE PIPELINE (async job — mirrors the video pipeline).
// Why: the old synchronous POST ran 20-70s+; preview proxies cut
// long requests and return an HTML error page, so the client got
// `res.json()` → "Unexpected token '<'… is not valid JSON".
// Jobs return a jobId instantly and the client polls instead.
// ============================================================

export type SmartImageStage = "thinking" | "generating" | "reviewing" | "done" | "error";

export interface SmartImageJob {
  jobId: string;
  status: SmartImageStage;
  percent: number;
  stage: string;
  stageLabelAr: string;
  stageLabelEn: string;
  prompt: string;
  analysis: SmartAnalysis | null;
  result: SmartImageResult | null;
  errorMessage?: string;
  startedAt: number;
  updatedAt: number;
}

type ImageJobGlobal = { smartImageJobs?: Map<string, SmartImageJob> };
const gi = globalThis as unknown as ImageJobGlobal;
if (!gi.smartImageJobs) gi.smartImageJobs = new Map();
export const smartImageJobs: Map<string, SmartImageJob> = gi.smartImageJobs;

const IMG_STAGES = {
  thinking: { key: "thinking", ar: "القراءة والتحليل والتفكير…", en: "Reading, analyzing & thinking…", percent: 15 },
  generating: { key: "generating", ar: "توليد الصورة…", en: "Generating image…", percent: 55 },
  reviewing: { key: "reviewing", ar: "تدقيق النتيجة وتقييمها…", en: "Reviewing & scoring…", percent: 85 },
  done: { key: "done", ar: "تم", en: "Done", percent: 100 },
  error: { key: "error", ar: "فشل", en: "Failed", percent: 100 },
} as const;

function setImgStage(job: SmartImageJob, s: keyof typeof IMG_STAGES) {
  const st = IMG_STAGES[s];
  job.status = s as SmartImageStage;
  job.stage = st.key;
  job.stageLabelAr = st.ar;
  job.stageLabelEn = st.en;
  job.percent = st.percent;
  job.updatedAt = Date.now();
}

/** Start the smart image pipeline in the background; poll with pollSmartImageJob. */
export function startSmartImageJob(opts: {
  prompt: string;
  aspectRatio?: AspectRatio;
  seed?: number;
}): SmartImageJob {
  const jobId = `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const job: SmartImageJob = {
    jobId,
    status: "thinking",
    percent: 5,
    stage: "thinking",
    stageLabelAr: IMG_STAGES.thinking.ar,
    stageLabelEn: IMG_STAGES.thinking.en,
    prompt: opts.prompt,
    analysis: null,
    result: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
  };
  smartImageJobs.set(jobId, job);
  void runSmartImagePipeline(job, opts);
  return job;
}

/** Core pipeline — mutates the job in place (never throws). */
async function runSmartImagePipeline(
  job: SmartImageJob,
  opts: { prompt: string; aspectRatio?: AspectRatio; seed?: number }
): Promise<void> {
  const startedAt = Date.now();
  let attempt = 0;
  let critique: { score: number; note: string; fix: string } | null = null;
  let lastError: string | undefined;
  const maxAttempts = 2;

  try {
    // [1-3] READ → ANALYZE → THINK
    const analysis = await analyzeRequest(opts.prompt, "image", opts.aspectRatio);
    job.analysis = analysis;

    const [w, h] = ASPECT_DIMS[analysis.aspectRatio] ?? ASPECT_DIMS["1:1"];
    let imageEngine = "zai-cogview";

    while (attempt < maxAttempts) {
      attempt++;
      const promptForModel =
        attempt === 1
          ? analysis.enhancedPrompt
          : `${analysis.enhancedPrompt}. IMPORTANT FIX FROM REVIEW: ${critique?.fix || "improve overall quality"}`;

      try {
        setImgStage(job, "generating");
        const gen = await generateImageOnce({
          prompt: promptForModel,
          negative: analysis.negativePrompt,
          width: w,
          height: h,
          seed: opts.seed !== undefined ? opts.seed + attempt : undefined,
        });
        imageEngine = gen.engine;

        // [5] REVIEW — VLM scoring; one smart retry max
        setImgStage(job, "reviewing");
        critique = await critiqueImage(gen.dataUrl, analysis.understanding, analysis.enhancedPrompt);

        const shouldRetry = critique.score < 70 && critique.fix && attempt < maxAttempts;
        if (shouldRetry) {
          await logEvent({
            category: "system",
            message: `Smart image gen: attempt ${attempt} scored ${critique.score} — retrying with fix`,
            details: critique.fix,
          });
          continue;
        }

        // Save the accepted image
        await fs.mkdir(RESULTS_ROOT, { recursive: true });
        const fileName = `smart-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
        const outPath = path.join(RESULTS_ROOT, fileName);
        const png = await sharp(Buffer.from(gen.dataUrl.slice(gen.dataUrl.indexOf(",") + 1), "base64")).png().toBuffer();
        await fs.writeFile(outPath, png);
        const meta = await sharp(png).metadata();

        await logEvent({
          category: "system",
          message: `Smart image gen OK: ${fileName} (attempts=${attempt}, score=${critique.score}, thinker=${analysis.provider})`,
          durationMs: Date.now() - startedAt,
        });

        job.result = {
          ok: true,
          path: `data/results/${fileName}`,
          url: `/results/${fileName}`,
          width: meta.width ?? w,
          height: meta.height ?? h,
          analysis,
          attempts: attempt,
          critique: { score: critique.score, note: critique.note },
          provider: analysis.provider,
          imageModel: imageEngine,
        };
        setImgStage(job, "done");
        return;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        console.warn(`[smart-generation] image attempt ${attempt} failed:`, lastError);
        if (attempt >= maxAttempts) break;
        setImgStage(job, "generating"); // retry
      }
    }

    await logEvent({
      category: "system", level: "error",
      message: "Smart image gen failed (all attempts)",
      details: lastError,
    });
    job.result = {
      ok: false,
      path: "", url: "", width: 0, height: 0,
      analysis,
      attempts: attempt,
      critique,
      provider: analysis.provider,
      imageModel: "zai-cogview",
      errorMessage: lastError || "فشل التوليد بعد كل المحاولات",
    };
    job.errorMessage = lastError || "فشل التوليد بعد كل المحاولات";
    setImgStage(job, "error");
  } catch (e) {
    // Safety net — the pipeline itself should never throw
    job.errorMessage = e instanceof Error ? e.message : String(e);
    setImgStage(job, "error");
  }
}

/** Poll a smart-image job (cheap: reads the in-memory map only). */
export async function pollSmartImageJob(jobId: string): Promise<SmartImageJob | undefined> {
  return smartImageJobs.get(jobId);
}
