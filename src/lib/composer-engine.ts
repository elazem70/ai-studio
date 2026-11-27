/**
 * Composer Engine — المحرك المشترك لوكيل «إضافة محتوى إلى الصورة» ووكيل «توليد الفيديو من الصور».
 *
 * المسؤوليات:
 *   1. تحميل صور الأشخاص وتصغيرها (data URLs آمنة للترميز).
 *   2. وصف الأشخاص عبر VLM (لتحسين المشهد: الجنس/الشعر/الملابس/البنية).
 *   3. تحليل سمات الأشخاص عبر genderage (جنس/عمر/عدد الوجوه في كل صورة).
 *   4. تخطيط المشهد عبر LLM → وصف إنجليزي احترافي + مقاس + بحث عن مشاهير
 *      مع قواعد صارمة: لا تغيير للجنس/الفئة العمرية لأي شخص.
 *   5. البحث عن صور مرجعية لشخصيات مذكورة بالاسم (زai.images.search).
 *   6. بناء المشهد عبر محرك تعديل الصور (عدة صور معًا) مع سقوط احتياطي.
 *   7. قفل الملامح: كشف وجوه النتيجة عبر 3030 ثم مطابقة ذكية (جنس/عمر/موقع)
 *      لكل شخص بوجهه الصحيح — وجه الرجل لجسد الرجل ووجه المرأة لجسد المرأة.
 *
 * كل الدوال محصّنة: أي فشل في مرحلة اختيارية لا يُسقط الخط كاملاً.
 */

import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { logEvent } from "@/lib/logger";
import { dataRootSync } from "@/lib/security/resolve-file-path";

const SWAP_SERVICE = "http://localhost:3030";
const LAMA_SERVICE = "http://localhost:3031";

/** تحرير ذاكرة LaMa (~1.2GB) قبل التبديل الثقيل / إعادة إحمائها بعده */
async function lamaControl(action: "unload" | "warm"): Promise<void> {
  try {
    await fetch(`${LAMA_SERVICE}/${action}`, { method: action === "unload" ? "POST" : "GET", signal: AbortSignal.timeout(5000) });
  } catch {
    /* غير حرج */
  }
}

export const COMPOSE_SIZES = ["1024x1024", "768x1344", "864x1152", "1344x768", "1152x864", "1440x720", "720x1440"] as const;
export type ComposeSize = (typeof COMPOSE_SIZES)[number];

export interface PersonImage {
  /** مصدر الصورة: مسار مطلق على القرص (فارغ لصور البحث) */
  path: string;
  /** دور الشخص في المشهد */
  role: "source" | "reference" | "searched";
  /** اسم اختياري (شخصية مشهورة مثلاً) */
  name?: string;
  /** وصف VLM اختياري (الجنس/الشعر/الملابس...) */
  desc?: string;
  /** data URL جاهز (صور البحث تُحمّل مباشرة دون مسار) */
  dataUrl?: string;
}

export interface ScenePlan {
  prompt: string;
  size: ComposeSize;
  /** بحث عن صور أشخاص مذكورين بالاسم وغير مرفوعين */
  searches: { name: string; query: string }[];
  understanding: string;
  provider: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function getZai() {
  const Z = (await import("z-ai-web-dev-sdk")).default;
  return Z.create();
}

// ============================================================
// جدولة استدعاءات توليد/تعديل الصور — ضد ازدحام المزوّد (429)
// مشكلة متكررة: استدعاءات متوازية من عدة صفحات تفجّر حد المزوّد.
// الحل: تنفيذ متسلسل (استدعاء واحد في كل لحظة) + فترة تهدئة بعد كل 429
// بحيث ينتظر الاستدعاء التالي بدل أن يفشل هو الآخر فورًا.
// ============================================================
let imgEditChain: Promise<unknown> = Promise.resolve();
let imgEditCooldownUntil = 0;

function serializeImageEdit<T>(fn: () => Promise<T>): Promise<T> {
  const run = imgEditChain.then(async () => {
    const wait = imgEditCooldownUntil - Date.now();
    if (wait > 0) await sleep(wait);
    return fn();
  });
  imgEditChain = run.catch(() => undefined);
  return run;
}

function markRateLimit(cooldownMs: number) {
  // التهدئة تُمدَّد فقط (لا تُقصَّر) — آخر استدعاء فاشل يحمي ما بعده
  const until = Date.now() + cooldownMs;
  if (until > imgEditCooldownUntil) imgEditCooldownUntil = until;
}

export function isContentFilter(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return m.includes("1301") || m.includes("contentFilter") || m.includes("不安全") || m.includes("敏感内容");
}

export function isRateLimit(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  return m.includes("429") || m.toLowerCase().includes("too many requests") || m.includes("请求过快");
}

function extractJson(text: string): Record<string, unknown> | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

/** تحميل صورة شخص وتصغيرها إلى data URL (≤1024px) — يمنع OOM ويقصّر الرفع */
export async function loadPersonDataUrl(p: string): Promise<string> {
  const buf = await fs.readFile(p);
  const out = await sharp(buf)
    .rotate()
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  return `data:image/jpeg;base64,${out.toString("base64")}`;
}

// ============================================================
// 1.5) تحليل سمات الأشخاص — الجنس/العمر/عدد الوجوه (genderage على 3030)
// ============================================================

export interface PersonTraits {
  /** "male" | "female" — من نموذج genderage أو من وصف VLM كاحتياط */
  gender: "male" | "female" | null;
  /** العمر التقديري بالسنوات */
  age: number | null;
  /** كم وجهًا كُشف في صورة الشخص نفسها (1 = صورة شخص واحد) */
  faces: number;
  /** مصدر التحليل — للتشخيص فقط */
  src: "genderage" | "genderage+vlm-desc" | "vlm-desc" | "none";
}

/**
 * مصالحة سمات genderage مع وصف VLM — إصلاح خلل تصنيف الأطفال (2026-11-09):
 * نموذج genderage في buffalo_l يبالغ في عمر الأطفال بشكل كبير (طفل 6 سنوات
 * يُقدَّر 17–24 سنة!) لأنه دُرّب أساسًا على وجوه البالغين. الوصف البصري (VLM)
 * يرى الجسم كاملًا والطول والقوام فهو أدق بكثير في الفئة العمرية للأطفال.
 * القاعدة: إن قال الوصف «طفل/بيبي/ولد صغير/بنت صغيرة/مراهق» بينما قال
 * genderage بالغًا — نثق بالوصف ونُسقّط العمر إلى سقف الفئة الصحيحة،
 * وكذلك العمر الصريح (< 18) في الوصف يتغلب على تقدير genderage المبالغ.
 * هذا يمنع: (1) وصف الطفل «MAN ~24y» في مشهد التوليد، (2) مطابقة وجه الطفل
 * بجسد رجل شاب في قفل الملامح.
 */
export function reconcileTraitsWithDesc(t: PersonTraits, desc?: string): PersonTraits {
  if (!desc || !t) return t;
  const d = desc.toLowerCase();
  const vlm = parseTraitsFromDesc(desc);
  const capAge = (max: number): number => (t.age == null ? max : Math.min(t.age, max));
  let touched = false;
  if (/\b(baby|infant|toddler)\b/.test(d)) {
    t.age = Math.min(t.age ?? 2, 3);
    touched = true;
  } else if (/\b(little (girl|boy)|young (girl|boy)|small (girl|boy)|kid)\b/.test(d)) {
    t.age = capAge(9);
    touched = true;
  } else if (/\b(child|childish)\b/.test(d)) {
    t.age = capAge(11);
    touched = true;
  } else if (/\b(teenage (girl|boy)|teenager|teen|adolescent)\b/.test(d)) {
    t.age = capAge(17);
    touched = true;
  } else if (/\b(girl|boy)\b/.test(d) && vlm.age != null && vlm.age < 16) {
    // «boy/girl» وحدهما مع عمر VLM طفولي — الأطفال غالبًا (البالغ يوصف man/woman)
    t.age = capAge(Math.min(13, vlm.age));
    touched = true;
  }
  // عمر صريح طفولي في الوصف يتغلب على genderage المبالغ (مع مراعاة السقف أعلاه)
  if (vlm.age != null && vlm.age < 18 && (t.age == null || t.age > vlm.age)) {
    if (t.age == null || t.age >= 18 || vlm.age < 13) t.age = vlm.age;
    touched = true;
  }
  // جنس الوصف يكسر التعادل إن فشل genderage في تحديده
  if (!t.gender && vlm.gender) {
    t.gender = vlm.gender;
    touched = true;
  }
  if (touched && t.src === "genderage") t.src = "genderage+vlm-desc";
  return t;
}

/** استخراج السمات من وصف VLM النصي (احتياط عند تعذر خدمة الوجوه) */
export function parseTraitsFromDesc(desc?: string): PersonTraits {
  const d = (desc ?? "").toLowerCase();
  let gender: "male" | "female" | null = null;
  if (/\b(female|woman|women|girl|lady|she is|her hair)\b/.test(d)) gender = "female";
  else if (/\b(male|man|men|boy|guy|beard|mustache|moustache|he is)\b/.test(d)) gender = "male";
  // الأطفال: كلمات صريحة أولاً ثم أي عمر مذكور < 13
  let age: number | null = null;
  const m = d.match(/\b(\d{1,2})\s*(?:years?\s*old|yrs?|y\b|-year-old|سنة)/) ?? d.match(/(?:age[d]?\s*(?:of\s*)?)(\d{1,2})\b/);
  if (m) {
    const v = Number(m[1]);
    if (v >= 1 && v <= 99) age = v;
  }
  if (/\b(baby|infant|toddler|بيبي|رضيع)\b/.test(d)) age = age ?? 2;
  else if (/\b(child|kid|childish|طفل|طفلة)\b/.test(d)) age = age ?? 8;
  else if (/\b(little girl|little boy)\b/.test(d)) age = age ?? 7;
  if (age !== null && age < 13 && gender === null) {
    if (/\b(boy)\b/.test(d)) gender = "male";
    else if (/\b(girl)\b/.test(d)) gender = "female";
  }
  return { gender, age, faces: 1, src: "vlm-desc" };
}

/** تسمية عربية للفئة العمرية/الجنسية (رجل/امرأة/مراهق/ولد/بنت/بيبي) */
export function ageCategoryAr(gender: "male" | "female" | null, age: number | null): string {
  const male = gender === "male";
  const female = gender === "female";
  if (age != null && age < 3) return male ? "بيبي (ولد)" : female ? "بيبي (بنت)" : "بيبي";
  if (age != null && age < 13) return male ? "ولد" : female ? "بنت" : "طفل";
  if (age != null && age < 18) return male ? "مراهق" : female ? "مراهقة" : "مراهق";
  return male ? "رجل" : female ? "امرأة" : "";
}

/** تسمية عربية مختصرة للشخص حسب سماته (لعرضها للمستخدم) */
export function personLabelAr(t: PersonTraits | undefined, name: string | undefined, i: number): string {
  const n = name ? `«${name}»` : `الشخص ${i + 1}`;
  if (!t || (!t.gender && t.age == null)) return n;
  const g = ageCategoryAr(t.gender, t.age);
  const a = t.age != null ? ` ~${t.age} سنة` : "";
  return `${n} (${g}${a})`.replace(" ()", "");
}

/**
 * تحليل كل صورة شخص عبر خدمة الوجوه (/detect على 3030 — نموذج genderage
 * المدمج في buffalo_l): الجنس والعمر التقديري وعدد الوجوه في الصورة.
 * تنفيذ متوازٍ محدود (2 في كل مرة) حتى لا يزحم CPU الصندوق الصغير.
 * لا يُسقط شيئًا عند الفشل — يعود لتحليل وصف VLM إن وُجد.
 */
export async function analyzePersonTraits(dataUrls: string[], descs?: string[]): Promise<PersonTraits[]> {
  const out: PersonTraits[] = dataUrls.map(() => ({ gender: null, age: null, faces: 0, src: "none" }));
  if (!dataUrls.length) return out;

  const detectOne = async (url: string): Promise<PersonTraits | null> => {
    try {
      const res = await fetch(`${SWAP_SERVICE}/detect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: url }),
        signal: AbortSignal.timeout(30_000),
      });
      const d: any = await res.json().catch(() => null);
      const faces: any[] = Array.isArray(d?.faces) ? d.faces : [];
      if (!faces.length) return null;
      const g = faces[0]?.gender === "male" || faces[0]?.gender === "female" ? faces[0].gender : null;
      const a = Number.isFinite(Number(faces[0]?.age)) && Number(faces[0]?.age) > 0 ? Number(faces[0].age) : null;
      return { gender: g, age: a, faces: faces.length, src: "genderage" };
    } catch {
      return null;
    }
  };

  // مجموعات من اثنين بالتوازي — توزيع عادل على نوى CPU المحدودة
  for (let i = 0; i < dataUrls.length; i += 2) {
    const batch = dataUrls.slice(i, i + 2);
    const rs = await Promise.all(batch.map(detectOne));
    for (let j = 0; j < rs.length; j++) {
      const idx = i + j;
      if (rs[j]) out[idx] = reconcileTraitsWithDesc(rs[j]!, descs?.[idx]);
      else {
        const fb = parseTraitsFromDesc(descs?.[idx]);
        if (fb.gender || fb.age !== null) out[idx] = fb;
      }
    }
  }
  return out;
}

// ============================================================
// 1.6) المطابقة الذكية — وجه كل شخص في المشهد حسب الجنس/العمر/الموقع
// ============================================================

/** وجه مرصود في المشهد (مختصر من /detect) */
export interface SceneFace {
  index: number;
  /** تمركز أفقي طبيعي 0..1 (0 = أقصى اليسار) */
  cx: number;
  gender: "male" | "female" | null;
  age: number | null;
}

/**
 * مطابقة الأشخاص بالوجوه المكتشفة بخوارزمية أقل كلفة جشعة (greedy min-cost):
 *   - جنس مختلف = عقوبة قاسية (500) — هذا ما يمنع «وجه المرأة على جسد الرجل».
 *   - قرب العمر = مكافأة تدريجية (يميز الولد عن الرجل والبيبي).
 *   - ترتيب اليسار→اليمين = كسر تعادل خفيف فقط (يبقي السلوك القديم عند التساوي).
 * تعيد result[personIdx] = faceIndex (أو -1 إن لم يُطابَق).
 */
export function matchFacesToPeople(faces: SceneFace[], traits: PersonTraits[]): number[] {
  const result = traits.map(() => -1);
  if (!faces.length || !traits.length) return result;

  // رتبة كل وجه حسب التمركز الأفقي (يسار→يمين) لكسر التعادل
  const byCx = [...faces].sort((a, b) => a.cx - b.cx);
  const faceRank = new Map<number, number>();
  byCx.forEach((f, r) => faceRank.set(f.index, r));

  type Pair = { cost: number; p: number; f: number };
  const pairs: Pair[] = [];
  for (let p = 0; p < traits.length; p++) {
    const tp = traits[p];
    for (const f of faces) {
      let cost = 0;
      if (tp.gender && f.gender) {
        if (tp.gender !== f.gender) cost += 500; // جنس مختلف — يُحظر عمليًا
        else cost -= 2; // تطابق جنس — مكافأة بسيطة
      } else if (tp.gender && !f.gender) {
        cost += 25; // جنس الشخص معروف ووجه المشهد مجهول — أفضلية الوجوه المعروفة
      }
      if (tp.age != null && f.age != null) {
        cost += Math.min(40, Math.abs(tp.age - f.age)) * 0.6; // 0..24
      }
      const pos = Math.abs((faceRank.get(f.index) ?? 0) - p) * 0.8;
      cost += pos;
      pairs.push({ cost, p, f: f.index });
    }
  }
  pairs.sort((a, b) => a.cost - b.cost || a.p - b.p || a.f - b.f);

  const usedP = new Set<number>();
  const usedF = new Set<number>();
  for (const { cost, p, f } of pairs) {
    if (usedP.has(p) || usedF.has(f)) continue;
    // عقوبة الجنس القاسية: تجاوزها مسموح فقط إذا لم يبق وجه بديل مطابق
    if (cost >= 500) {
      const hasBetter = traits.some(
        (t, q) => !usedP.has(q) && t.gender && t.gender === traits[p].gender && faces.some((ff) => ff.gender === t.gender)
      );
      if (hasBetter) continue;
    }
    usedP.add(p);
    usedF.add(f);
    result[p] = f;
  }
  return result;
}

// ============================================================
// 2) وصف الأشخاص عبر VLM (best-effort)
// ============================================================

/** وصف موجز لكل شخص (سطر لكل صورة، بنفس الترتيب) — فارغ عند أي فشل */
export async function describePeople(dataUrls: string[]): Promise<string[]> {
  if (!dataUrls.length) return [];
  try {
    const zai = await getZai();
    const content: any[] = [
      {
        type: "text",
        text:
          `You are assisting a photo-composition director. For EACH person photo (in order), output ONE short line in English that MUST start with the estimated gender and age in this exact format: ` +
          `"MALE, ~35y" or "FEMALE, ~28y" or "MALE CHILD, ~7y" or "FEMALE BABY, ~2y" (a dash and a space after it). ` +
          `CRITICAL age rule: judge age from the WHOLE body (height, build, proportions), not the face alone. ` +
          `Anyone under ~13 MUST be labeled "CHILD" (boy/girl), under ~4 "BABY", ~13-17 "TEEN" — never label a child as an adult even if the face looks mature. ` +
          `Be precise about gender (man/woman/boy/girl/baby) — it is used to match each person to the right body in the generated scene. ` +
          `After the dash add: hair style & color, facial hair (if any), clothing style & colors, body build, skin tone. ` +
          `Never guess identity or name. Output ONLY a JSON array of ${dataUrls.length} strings, no markdown.`,
      },
      ...dataUrls.map((url) => ({ type: "image_url", image_url: { url } })),
    ];
    const response = await zai.chat.completions.createVision({
      messages: [{ role: "user", content }],
      thinking: { type: "disabled" },
    } as never);
    const text = response?.choices?.[0]?.message?.content?.toString?.() ?? "";
    const m = text.match(/\[[\s\S]*\]/);
    if (m) {
      const arr = JSON.parse(m[0]);
      if (Array.isArray(arr)) {
        return dataUrls.map((_, i) => (typeof arr[i] === "string" ? arr[i].slice(0, 220) : ""));
      }
    }
  } catch (e) {
    await logEvent({ category: "tryon", level: "debug", message: "describePeople failed (non-fatal)", details: e instanceof Error ? e.message : String(e) });
  }
  return dataUrls.map(() => "");
}

// ============================================================
// 3) تخطيط المشهد عبر LLM
// ============================================================

/**
 * يحوّل طلب المستخدم (أي لغة، غالبًا عربي) إلى خطة توليد:
 * وصف إنجليزي احترافي للمشهد + مقاس + استعلامات بحث عن أشخاص مذكورين بالاسم.
 */
export async function planScene(opts: {
  instruction: string;
  people: { role: string; name?: string; desc?: string; gender?: "male" | "female" | null; age?: number | null }[];
  poses: string[];
  userSize?: string;
  mode: "compose" | "edit";
}): Promise<ScenePlan> {
  const userSize = (COMPOSE_SIZES as readonly string[]).includes(opts.userSize ?? "")
    ? (opts.userSize as ComposeSize)
    : null;

  // تسمية فئة الجنس/العمر لكل شخص — تُبنى من تحليل genderage (الأدق) أو وصف VLM
  const ageCategory = (g: "male" | "female" | null, a: number | null): string => {
    if (a != null && a < 3) return g === "female" ? "baby girl" : g === "male" ? "baby boy" : "baby";
    if (a != null && a < 13) return g === "female" ? "little girl" : g === "male" ? "little boy" : "child";
    if (a != null && a < 18) return g === "female" ? "teenage girl" : g === "male" ? "teenage boy" : "teenager";
    if (g === "female") return "WOMAN";
    if (g === "male") return "MAN";
    return "person";
  };
  const personTags = opts.people.map((p, i) => {
    const cat = ageCategory(p.gender ?? null, p.age ?? null);
    const ageTxt = p.age != null ? `, ~${p.age}y` : "";
    return `person ${i + 1} = ${cat}${ageTxt}`;
  });

  const sys = [
    "You are an expert AI photo-composition director working inside an image generation pipeline.",
    opts.mode === "compose"
      ? `You will receive a request (any language, likely Arabic) to combine ${Math.max(1, opts.people.length)} REAL person(s) from provided photos into ONE hyper-realistic photo of a described scene (wedding, handshake with a president/artist, beach trip...).`
      : "You will receive a request to CHANGE the scene/pose/outfit in an existing photo that already contains the same people.",
    "",
    "Output ONLY valid JSON (no markdown, no commentary) with keys:",
    '  "understanding": جملة-جملتان بالعربية: ماذا فهمت من الطلب — واذكر صراحةً من الرجل ومن المرأة/الطفل حسب التحليل',
    '  "prompt": a detailed ENGLISH instruction for the image model (see rules),',
    `  "size": one of ${JSON.stringify(COMPOSE_SIZES)},`,
    '  "searches": [ {"name": "اسم الشخصية المذكورة", "query": "English portrait search query"} ] — ONLY for named public figures the user mentioned who are NOT among the provided photos (e.g. "الرئيس فلان", "الفنان فلان"). Empty array if none.',
    "",
    "Rules for prompt:",
    "- ALWAYS start with 'Ultra realistic professional photograph'.",
    "- People from provided photos are referred to as: " +
      (opts.people.length
        ? opts.people.map((p, i) => `person ${i + 1} (${p.role}${p.desc ? `: ${p.desc}` : ""})`).join(", ")
        : "the people in the photo"),
    personTags.length ? `- Verified gender/age analysis of the provided photos (ground truth, from a face-analysis model): ${personTags.join("; ")}.` : "",
    "- GENDER IS LOCKED: each person must appear in the scene with the SAME gender and age category as their own photo above. NEVER put a woman's face on a man's body or vice versa, never change anyone into the opposite gender, and never age/de-age anyone.",
    '- When the user says "الرجل/الرجلان/الولد/المرأة/البنت/البيبي" (the man/the boy/the woman...), resolve it to the person(s) whose analyzed gender/age matches — do NOT guess.',
    "- For searched/mentioned public figures: describe them as 'person N (the named public figure found in its own provided photo)' — their real face comes from that photo.",
    "- ALWAYS include: 'keep the exact same face, facial features and identity of every person unchanged, photorealistic, natural skin texture'.",
    "- Translate every user detail: scene, clothing, hair, background, time of day, weather, mood.",
    "- State the EXACT number of people, their gender (men/women/children) and their relative positions (who is on the left/right/center).",
    opts.poses.length
      ? `- The user explicitly selected these POSES — they are mandatory: ${opts.poses.join(" | ")}. Fold each pose into the scene description precisely (bodies, arms, heads).`
      : "",
    "- Add composition details: framing, camera angle, depth of field, warm natural lighting, consistent shadows.",
    "- Never mention collages or side-by-side sheets — the result is ONE scene with everyone together.",
    "- Keep it under 130 words.",
    "Rules for size:",
    userSize
      ? `- The user explicitly chose size ${userSize} → always use "${userSize}".`
      : "- Choose the closest aspect ratio for the scene (wedding/landscape → 1344x768 or 1152x864, portrait → 768x1344 or 864x1152, square → 1024x1024).",
  ]
    .filter(Boolean)
    .join("\n");

  const userMsg =
    (opts.people.length
      ? `Provided people (in order): ${opts.people
          .map((p, i) => `${i + 1}. ${p.role}${p.name ? ` "${p.name}"` : ""}${p.gender ? ` [${p.gender}${p.age != null ? `, ~${p.age}y` : ""}]` : ""}${p.desc ? ` — ${p.desc}` : ""}`)
          .join("; ")}\n`
      : "") +
    `User request: "${opts.instruction}"\nOutput the JSON now.`;

  let fallbackPrompt = "";
  try {
    const zai = await getZai();
    const cr = await zai.chat.completions.create({
      messages: [
        { role: "assistant", content: sys },
        { role: "user", content: userMsg },
      ],
      thinking: { type: "disabled" },
    });
    const raw = cr?.choices?.[0]?.message?.content?.toString?.() ?? "";
    const j = extractJson(raw);
    if (j) {
      const prompt = typeof j.prompt === "string" ? j.prompt.trim() : "";
      const size = typeof j.size === "string" && (COMPOSE_SIZES as readonly string[]).includes(j.size) ? (j.size as ComposeSize) : null;
      const searches = Array.isArray(j.searches)
        ? (j.searches as any[])
            .filter((s) => s && typeof s.query === "string" && s.query.trim())
            .map((s) => ({ name: String(s.name ?? s.query).slice(0, 80), query: String(s.query).slice(0, 120) }))
            .slice(0, 3)
        : [];
      if (prompt) {
        return {
          prompt: prompt.slice(0, 950),
          size: size ?? userSize ?? "1344x768",
          searches,
          understanding: typeof j.understanding === "string" ? j.understanding.slice(0, 300) : "",
          provider: "llm",
        };
      }
    }
    fallbackPrompt = raw.slice(0, 400);
  } catch (e) {
    await logEvent({ category: "tryon", level: "warn", message: "planScene LLM failed → fallback prompt", details: e instanceof Error ? e.message : String(e) });
  }

  // سقوط احتياطي: وصف مباشر من نص المستخدم
  const poseTxt = opts.poses.length ? ` Poses: ${opts.poses.join(", ")}.` : "";
  return {
    prompt:
      `Ultra realistic professional photograph. ${opts.instruction}.${poseTxt} ` +
      `Keep the exact same face, facial features and identity of every person unchanged, photorealistic, natural skin texture, warm natural lighting, professional composition.`.slice(0, 950),
    size: userSize ?? "1344x768",
    searches: [],
    understanding: fallbackPrompt ? "" : "",
    provider: "fallback",
  };
}

// ============================================================
// 4) البحث عن صور مرجعية لشخصيات بالاسم (مشاهير)
// ============================================================

/** يبحث عن صورة بورتريه واقعية لكل استعلام ويعيدها data URL (best-effort) */
export async function searchPortraits(searches: { name: string; query: string }[]): Promise<PersonImage[]> {
  const out: PersonImage[] = [];
  if (!searches.length) return out;
  let zai: Awaited<ReturnType<typeof getZai>> | null = null;
  try {
    zai = await getZai();
  } catch {
    return out;
  }
  for (const s of searches.slice(0, 3)) {
    try {
      const res = await zai!.images.search.create({ query: `${s.query} face portrait high resolution photo`, count: 5, gl: "sa", rank: true });
      const items = (res?.results ?? []).filter((r) => {
        const w = Number(r.original_width ?? 0);
        const h = Number(r.original_height ?? 0);
        return w >= 250 && h >= 250;
      });
      for (const item of items.slice(0, 2)) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 15000);
          const fr = await fetch(item.original_url, { signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; AIStudio/1.0)" } });
          clearTimeout(t);
          if (!fr.ok) continue;
          const buf = Buffer.from(await fr.arrayBuffer());
          if (buf.length < 8_000) continue; // صورة صغيرة جدًا/عنصر تزييني
          const png = await sharp(buf)
            .rotate()
            .resize({ width: 900, height: 900, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 90 })
            .toBuffer();
          out.push({
            path: "",
            role: "searched",
            name: s.name,
            desc: `real photo of ${s.name}`,
            dataUrl: `data:image/jpeg;base64,${png.toString("base64")}`,
          });
          break; // صورة واحدة كافية لكل شخصية
        } catch {
          /* جرّب الرابط التالي */
        }
      }
    } catch (e) {
      await logEvent({ category: "tryon", level: "debug", message: `portrait search failed for "${s.name}"`, details: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

// ============================================================
// 5) بناء المشهد (محرك التعديل متعدد الصور)
// ============================================================

/**
 * استدعاء محرك تعديل الصور مع إعادة محاولة عند 429:
 * متسلسل عبر serializeImageEdit + انتظار 15/30/45/60/90ث (حتى ~4 دقائق)
 * مع تهيئة عشوائية ±15% وتهدئة مشتركة تحمي الاستدعاءات التالية.
 */
export async function callImageEdit(
  zai: Awaited<ReturnType<typeof getZai>>,
  images: { url: string }[],
  prompt: string,
  size: string,
  onRetry?: (attempt: number) => void
): Promise<any> {
  const WAITS = [15000, 30000, 45000, 60000, 90000];
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= WAITS.length; attempt++) {
    try {
      return await serializeImageEdit(() => (zai.images.generations.edit as any)({ prompt, images, size }));
    } catch (e) {
      lastErr = e;
      if (!isRateLimit(e) || attempt === WAITS.length) throw e;
      const jitter = 0.85 + Math.random() * 0.3; // ±15%
      const wait = Math.round(WAITS[attempt] * jitter);
      markRateLimit(wait);
      onRetry?.(attempt + 1);
      await sleep(wait);
    }
  }
  throw lastErr;
}

/**
 * بناء المشهد من صور الأشخاص + الوصف.
 * مسار 1: كل الصور معًا في استدعاء واحد. مسار 2: لوحة جانبية ثم تحرير.
 * يعيد PNG buffer + اسم الطريقة.
 */
export async function composeScene(opts: {
  dataUrls: string[];
  prompt: string;
  size: string;
  onRetry?: (attempt: number) => void;
}): Promise<{ buffer: Buffer; method: string }> {
  const zai = await getZai();
  const p =
    `${opts.prompt}\n` +
    `- The people come from the provided photos; place ALL of them together in the SAME scene.\n` +
    `- CHANGE clothing/hairstyle exactly as the scene requires while keeping every FACE and identity exactly identical.\n` +
    `- Match lighting and perspective, seamless natural result, no borders, no collage.`;

  let er: any = null;
  let method = "";
  try {
    er = await callImageEdit(zai, opts.dataUrls.map((url) => ({ url })), p, opts.size, opts.onRetry);
    method = "multi-image-compose";
  } catch (e) {
    if (!isContentFilter(e)) throw e;
    er = null;
  }

  // سقوط احتياطي 1: إعادة صياغة آمنة
  if (!er?.data?.[0]?.base64) {
    try {
      const cr = await zai.chat.completions.create({
        messages: [
          {
            role: "assistant",
            content:
              "Reword image-edit instructions for a strict safety filter. Replace woman/man/girl/boy with 'person', remove words about face, age, body, skin, attractiveness. Keep the scene meaning. Output ONLY the reworded instruction.",
          },
          { role: "user", content: opts.prompt },
        ],
        thinking: { type: "disabled" },
      });
      const pp = cr?.choices?.[0]?.message?.content?.toString?.()?.trim?.() ?? "";
      if (pp) {
        er = await callImageEdit(
          zai,
          opts.dataUrls.map((url) => ({ url })),
          `Apply this edit: ${pp}. Preserve identity of every person. No seams, no borders.`,
          opts.size,
          opts.onRetry
        );
        method = "safety-reworded";
      }
    } catch {
      /* يُتابع للسقوط التالي */
    }
  }

  // سقوط احتياطي 2: لوحة جانبية (كل الصور في صف واحد) ثم تحرير صورة واحدة
  if (!er?.data?.[0]?.base64) {
    const H = 1024;
    const bufs: Buffer[] = [];
    for (const url of opts.dataUrls.slice(0, 4)) {
      const raw = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
      bufs.push(await sharp(raw).resize({ height: H, fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 1 } }).png().toBuffer());
    }
    const metas = await Promise.all(bufs.map((b) => sharp(b).metadata()));
    const totalW = metas.reduce((a, m) => a + (m.width ?? 512), 0);
    let left = 0;
    const comps: any[] = [];
    for (let i = 0; i < bufs.length; i++) {
      comps.push({ input: bufs[i], left, top: 0 });
      left += metas[i].width ?? 512;
    }
    const combined = await sharp({ create: { width: totalW, height: H, channels: 3, background: { r: 255, g: 255, b: 255 } } })
      .composite(comps)
      .png()
      .toBuffer();
    const sheetUrl = `data:image/png;base64,${combined.toString("base64")}`;
    const sheetPrompt =
      `${opts.prompt}\n` +
      `- This reference sheet shows ${bufs.length} different people side by side (in order). ` +
      `Create ONE realistic photo containing ALL of them together in the described scene — not a side-by-side collage.\n` +
      `- Preserve each person's exact face and identity from the sheet.`;
    try {
      er = await callImageEdit(zai, [{ url: sheetUrl }], sheetPrompt, opts.size, opts.onRetry);
      method = "side-by-side-compose";
    } catch (e2) {
      if (isRateLimit(e2)) {
        throw new Error(
          "خدمة توليد الصور مشغولة الآن بسبب كثرة الطلبات — انتظر دقيقة أو دقيقتين ثم أعد إرسال الطلب نفسه"
        );
      }
      throw e2;
    }
  }

  const b64 = er?.data?.[0]?.base64;
  if (!b64) throw new Error("تعذر توليد المشهد — جرّب صياغة أبسط للطلب");
  const buffer = Buffer.from(b64, "base64");
  const meta = await sharp(buffer).metadata();
  if (!meta.width || !meta.height) throw new Error("ناتج غير صالح من محرك الصور");
  return { buffer, method };
}

// ============================================================
// 6) قفل الملامح — حفظ إلزامي لوجوه الأشخاص الحقيقية
// ============================================================

async function swapServiceFetch(endpoint: string, body: any, timeoutMs = 120_000): Promise<any> {
  const res = await fetch(`${SWAP_SERVICE}${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error ?? `swap-service HTTP ${res.status}`);
  }
  return data;
}

export interface LockReport {
  detected: number;
  locked: number;
  note: string;
  buffer: Buffer;
  /** تفاصيل المطابقة الذكية (شخص → وجه المشهد) لعرضها في الدردشة */
  matches?: { person: number; face: number; label: string }[];
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** انتظار جهوزية خدمة الوجوه (قد تكون قيد إعادة التشغيل بعد OOM) */
async function waitForSwapService(maxWaitMs = 45_000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < maxWaitMs) {
    try {
      const res = await fetch(`${SWAP_SERVICE}/health`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      /* لم تجهز بعد */
    }
    await sleepMs(3000);
  }
  return false;
}

/** وصف جانبي عربي لتمركز الوجه في المشهد (يسار/وسط/يمين) */
function sideAr(cx: number): string {
  return cx < 0.34 ? "يسار" : cx < 0.67 ? "الوسط" : "يمين";
}

/** تسمية عربية لوجه المشهد حسب جنسه وعمره وتمركزه (مع فئات الأطفال) */
function faceLabelAr(f: SceneFace): string {
  const g = ageCategoryAr(f.gender, f.age) || "وجه";
  const a = f.age != null ? ` ~${f.age}س` : "";
  return `${g}${a} (${sideAr(f.cx)})`;
}

/**
 * كشف الوجوه في الصورة المولّدة ثم تبديل كل وجه بالوجه الحقيقي للشخص المقابل.
 *
 * المطابقة الذكية (بديل الترتيب الأعمى يسار→يمين):
 *   1. تحليل كل صورة شخص عبر genderage (جنس/عمر) — أو وصف VLM كاحتياط.
 *   2. كشف وجوه المشهد مع جنسها وعمرها (نفس النموذج).
 *   3. مطابقة أقل كلفة: جنس مختلف محظور عمليًا + قرب العمر + كسر تعادل بالتمركز.
 *   نتيجة: وجه الرجل يذهب لجسد الرجل ووجه المرأة لجسد المرأة حتى لو غيّر
 *   مولّد الصور ترتيب الأشخاص في المشهد.
 *
 * إدارة الذاكرة (صندوق 4GB): عملية التبديل بوضع HQ تستهلك ~2.2GB وقد
 * يقتل النظام العملية بـ OOM — لذا نعمل على نسخة مصغرة (≤1152px) ونعيد
 * المحاولة بعد أن يعيد الحارس تشغيل الخدمة. الفشل غير مسقط: الصورة
 * المولّدة تحاول أصلًا حفظ الملامح والقفل طبقة ضمان إضافية.
 */
export async function lockIdentities(opts: {
  sceneBuffer: Buffer;
  persons: { dataUrl: string; name?: string; desc?: string; traits?: PersonTraits }[];
  onProgress?: (locked: number, total: number) => void;
}): Promise<LockReport> {
  const persons = opts.persons.filter((p) => !!p.dataUrl);
  const meta = await sharp(opts.sceneBuffer).metadata();
  if (!persons.length || !meta.width) {
    return { detected: 0, locked: 0, note: "لا توجد صور أشخاص لقفل الملامح", buffer: opts.sceneBuffer };
  }
  if (!(await waitForSwapService())) {
    return { detected: 0, locked: 0, note: "خدمة الوجوه غير متاحة حاليًا — الصورة معروضة كما وُلّدت (المحرك يحافظ على الملامح أصلًا)", buffer: opts.sceneBuffer };
  }

  // تنسيق الذاكرة: تفريغ LaMa قبل التبديل (يحمي من OOM) — يعود للتحميل الكسول لاحقًا
  await lamaControl("unload");

  // نسخة عمل مصغرة لتخفيف الذاكرة (التبديل بوضع HQ يصل 2.2GB على الصور الكبيرة)
  const needDownscale = Math.max(meta.width, meta.height) > 1152;
  const workBuffer = needDownscale
    ? await sharp(opts.sceneBuffer)
        .resize({ width: 1152, height: 1152, fit: "inside" })
        .png()
        .toBuffer()
    : opts.sceneBuffer;
  let current = `data:image/png;base64,${workBuffer.toString("base64")}`;

  try {
    const det = await swapServiceFetch("/detect", { image: current }, 90_000);
    const faces: any[] = Array.isArray(det?.faces) ? det.faces : [];
    if (!faces.length) {
      return { detected: 0, locked: 0, note: "لم تُكتشف وجوه في النتيجة — تم عرض الصورة كما وُلّدت", buffer: opts.sceneBuffer };
    }

    // وجوه المشهد + سماتها (جنس/عمر/تمركز) — genderage يأتي جاهزًا من /detect
    const sceneFaces: SceneFace[] = faces.map((f: any) => {
      const bb = Array.isArray(f.bboxPx) ? f.bboxPx : null;
      const cx = typeof f.cx === "number"
        ? f.cx
        : bb
          ? (Number(bb[0]) + Number(bb[2])) / 2 / Math.max(1, Number(det?.width) || 1)
          : 0.5;
      const g = f.gender === "male" || f.gender === "female" ? f.gender : null;
      const a = Number.isFinite(Number(f.age)) && Number(f.age) > 0 ? Number(f.age) : null;
      return { index: Number(f.index ?? 0), cx, gender: g, age: a };
    });

    // سمات الأشخاص: المحللة مسبقًا، وإلا تحليل الآن (genderage ثم وصف VLM احتياطًا)
    const missing = persons.map((p, i) => (p.traits ? null : i)).filter((i): i is number => i !== null);
    let inlineTraits: PersonTraits[] = [];
    if (missing.length) {
      // أزواج (فهرس، رابط) مع تجاهل أي dataUrl مفقودة — حفظ توافق الفهارس بين المصفوفات
      const pairs = missing
        .map((i) => ({ i, url: persons[i].dataUrl }))
        .filter((p): p is { i: number; url: string } => Boolean(p.url));
      const got = await analyzePersonTraits(
        pairs.map((p) => p.url),
        pairs.map((p) => persons[p.i].desc ?? ""),
      );
      inlineTraits = new Array(persons.length).fill(null);
      pairs.forEach((p, k) => { inlineTraits[p.i] = got[k]; });
    }
    const traits: PersonTraits[] = persons.map((p, i) =>
      p.traits ?? inlineTraits[i] ?? { gender: null, age: null, faces: 0, src: "none" }
    );

    // المطابقة الذكية: result[personIdx] = faceIndex
    const matched = matchFacesToPeople(sceneFaces, traits);
    const swapOrder = matched
      .map((faceIdx, personIdx) => ({ faceIdx, personIdx }))
      .filter((m) => m.faceIdx >= 0)
      .sort((a, b) => sceneFaces.find((f) => f.index === a.faceIdx)!.cx - sceneFaces.find((f) => f.index === b.faceIdx)!.cx);

    const count = swapOrder.length;
    let locked = 0;
    const matches: { person: number; face: number; label: string }[] = [];
    for (const { faceIdx, personIdx } of swapOrder) {
      const face = sceneFaces.find((f) => f.index === faceIdx)!;
      let done = false;
      for (let attempt = 0; attempt < 2 && !done; attempt++) {
        try {
          const r = await swapServiceFetch("/swap", { source: current, face: persons[personIdx].dataUrl, sourceIndex: faceIdx });
          const out = String(r?.result ?? "");
          if (out.startsWith("data:image")) {
            current = out;
            locked++;
            done = true;
            matches.push({ person: personIdx, face: faceIdx, label: `${personLabelAr(traits[personIdx], persons[personIdx].name, personIdx)} → ${faceLabelAr(face)}` });
            opts.onProgress?.(locked, count);
          }
        } catch (e) {
          await logEvent({
            category: "tryon",
            level: "debug",
            message: `identity-lock person ${personIdx}→face ${faceIdx} attempt ${attempt + 1} failed`,
            details: e instanceof Error ? e.message : String(e),
          });
          if (attempt === 0) {
            // غالبًا OOM قتل الخدمة — ننتظر إحياء الحارس ثم نكمل من آخر صورة محفوظة
            await waitForSwapService(60_000);
          }
        }
      }
    }
    const gendered = traits.some((t) => t.gender) && sceneFaces.some((f) => f.gender);
    const matchTxt = matches.length && gendered ? ` — مطابقة ذكية: ${matches.map((m) => m.label).join("، ")}` : "";
    const note =
      locked === 0
        ? "تعذر قفل الملامح تلقائيًا (خدمة الوجوه مشغولة بالذاكرة) — الصورة معروضة كما وُلّدت والمحرك يحافظ على الملامح أصلًا"
        : locked < count
          ? `تم قفل ${locked} من ${count} وجوه بالملامح الحقيقية${matchTxt}`
          : `تم قفل جميع الوجوه (${locked}) بالملامح الحقيقية${matchTxt}`;
    const buffer =
      locked > 0
        ? await sharp(Buffer.from(current.slice(current.indexOf(",") + 1), "base64"))
            .png()
            .toBuffer()
        : opts.sceneBuffer;
    return { detected: faces.length, locked, note, buffer, matches };
  } catch (e) {
    await logEvent({ category: "tryon", level: "debug", message: "identity-lock skipped", details: e instanceof Error ? e.message : String(e) });
    return { detected: 0, locked: 0, note: "قفل الملامح غير متاح حاليًا (خدمة الوجوه مشغولة) — الصورة معروضة كما وُلّدت", buffer: opts.sceneBuffer };
  } finally {
    // إعادة إحماء LaMa ليعود مزيل الكائنات جاهزًا (تحميل كسول في الخلفية)
    await lamaControl("warm");
  }
}

// ============================================================
// 7) تحسين جودة الصورة (زر «تحسين الجودة»)
// ============================================================

export async function enhanceImageBuffer(buf: Buffer): Promise<Buffer> {
  const meta = await sharp(buf).metadata();
  const targetW = Math.min(2400, Math.round((meta.width ?? 1024) * 1.6));
  return sharp(buf)
    .resize({ width: targetW, withoutEnlargement: false })
    .sharpen({ sigma: 1.1 })
    .normalize()
    .modulate({ saturation: 1.06, brightness: 1.02 })
    .png()
    .toBuffer();
}

/** حفظ نتيجة في data/results — عبر dataRootSync الثابت (cwd الخادم المستقل
 *  يشير إلى .next/standalone الذي يُمحى عند كل بناء — لهذا تختفي النتائج) */
export async function saveResult(buffer: Buffer, prefix: string, ext = "png"): Promise<string> {
  const resultsRoot = path.join(dataRootSync(), "results");
  await fs.mkdir(resultsRoot, { recursive: true });
  const name = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  await fs.writeFile(path.join(resultsRoot, name), buffer);
  return name;
}
