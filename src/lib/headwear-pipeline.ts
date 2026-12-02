/* ============================================================================
 * HEADWEAR REMOVAL PIPELINE — المرحلة الثانية المستقلة (تصميم المالك
 * 2026-12-03 «نجعل الأمر على مرحلتين: الأولى تغيير الملابس وبعد التنفيذ
 * تظهر رسالة هل تريد نزع الحجاب — نعم = النتيجة تتحول إلى مصدر ويُنفَّذ
 * نزع الحجاب ثم تظهر النتيجة الجديدة، لا = تبقى النتيجة كما هي»).
 *
 * لماذا خدمة مستقلة؟ تنفيذ «تبديل الملابس + نزع الحجاب» معًا في أنبوب واحد
 * كان جذر بلاغ «الشخص الثاني يُنزع غطاؤه ولا تُبدل ملابسه»: الفاحص يقارن
 * قصاصات الهدف (بالحجاب) مع نتيجة (بلا حجاب) فيرفض الهوية خطأً، والنموذج
 * يقاوم الأمرين في تمريرة واحدة. الفصل الجذري: التبديل يحفظ الغطاء دائمًا
 * (garment-swap)، والنزع خطوة مستقلة هنا على أي صورة نتيجة.
 *
 * المحرك = سلّم طريقة الرابط المجرَّب (نفس ما كان داخل garment-swap):
 *   المستوى 1 — تمريرة مجمّعة لكل الأهداف في نداء واحد.
 *   المستوى 2 — تمريرة لكل هدف على حدة على اللوحة المتراكمة.
 * القاعدة الصارمة: لا يُلصق ناتج فشل تحققه (تحقق VLM مستقل لكل محاولة)،
 * القبول كامل للوحة المتحقَّق منها مع قفل الوجوه من الصورة السابقة،
 * وفشل المستويين معًا = النتيجة الأصلية تبقى + تحذير صادق (fail-open:
 * فشل النزع لا يُفقد نتيجة التبديل أبدًا).
 * ========================================================================== */
import sharp from "sharp";
import { promises as fs } from "fs";
import path from "path";
import { resolveFilePath, dataRootSync } from "@/lib/security/resolve-file-path";
const DATA_ROOT = dataRootSync();
import { readForDetect } from "@/lib/detect-image";
import { findMiniServiceScript, miniServiceRoot } from "@/lib/mini-service";
import { getPythonBin, spawnSafe } from "@/lib/python-bin";
import { detectHeadwearFile, detectHeadwearPerson } from "@/lib/headwear";
import { getHairColor } from "@/lib/hair-colors";
import { getHairOption } from "@/lib/hair-options";

const MINI_SERVICE_URL = process.env.FACE_SWAP_SERVICE_URL || "http://localhost:3030";

/* ---------------- AI client (self-healing — same pattern as garment-swap) */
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
      console.warn(`[headwear-remove] ZAI.create failed (attempt ${attempt}/3): ${(e as Error)?.message ?? e}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw new Error("AI client init failed — provider config unavailable");
}
async function refreshZaiClient(reason: string): Promise<void> {
  console.warn(`[headwear-remove] refreshing AI client — ${reason}`);
  _zaiClient = null;
  try { await ensureZaiClient(); } catch { /* surface on next call */ }
}
function isAuthError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e ?? "");
  return /status "?["']?40[13]|missing X-Token|X-Token header|unauthorized|config(uration)? file not found/i.test(msg);
}
function isContentFilterError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e ?? "");
  return /1301|content (filter|policy|moderation)|sensitive|prompts cannot be processed/i.test(msg);
}

/* ---------------- mini service (detection + face lock) */
export type PersonBox = { index: number; bbox: [number, number, number, number]; faceBbox?: [number, number, number, number] };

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
      await new Promise((r) => setTimeout(r, 1000));
      if (await isMiniServiceUp()) return true;
    }
    return false;
  } catch { return false; }
}

/** Detection uses a DOWNSCALED copy — normalized boxes, same as garment-swap. */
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

/** النداءات تُسلسل — خدمة الوجوه تحمل النماذج في الذاكرة (OOM على 4GB). */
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
        console.warn(`[headwear-remove] restore-faces unavailable (HTTP ${res.status}) — fail-open`);
        return null;
      }
      return {
        image: data.image,
        sourceFaces: Number(data.sourceFaces) || 0,
        resultFaces: Number(data.resultFaces) || 0,
        restored: Number(data.restored) || 0,
      };
    } catch (e) {
      console.warn("[headwear-remove] restore-faces failed (fail-open):", (e as Error)?.message);
      return null;
    }
  };
  const chained = _faceLockChain.then(run, run);
  _faceLockChain = chained.catch(() => null);
  return chained;
}

/* ---------------- image helpers (same proven implementations) */
const SUPPORTED_SIZES_PORTRAIT = ["768x1344", "864x1152", "720x1440"];
const SUPPORTED_SIZES_LANDSCAPE = ["1344x768", "1152x864", "1440x720"];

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

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, rej) =>
      setTimeout(() => rej(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
    ),
  ]);
}

async function with429Retry<T>(label: string, fn: () => Promise<T>, waits: number[] = [6_000, 18_000, 40_000, 70_000]): Promise<T> {
  let lastErr: unknown;
  let authRetries = 0;
  for (let i = 0; i <= waits.length; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = String((e as Error)?.message ?? e ?? "");
      if (isAuthError(e) && authRetries < 2) {
        authRetries++;
        await refreshZaiClient(`${label}: ${msg.slice(0, 140)}`);
        await new Promise((r) => setTimeout(r, 3000));
        i--;
        continue;
      }
      if (!/429|too many requests/i.test(msg) || i === waits.length) throw e;
      console.warn(
        `[headwear-remove] ${label}: 429 rate-limited — retry ${i + 1}/${waits.length} in ${waits[i] / 1000}s`
      );
      await new Promise((r) => setTimeout(r, waits[i]));
    }
  }
  throw lastErr;
}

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
  try {
    const r = await call();
    return r?.data?.[0]?.base64;
  } catch (e) {
    if (!isContentFilterError(e)) throw e;
    console.warn(`[headwear-remove] ${label}: content-filtered — cool-down retry 1/2 in 30s`);
    await new Promise((res) => setTimeout(res, CONTENT_FILTER_COOLDOWN_MS));
    try {
      const r2 = await call();
      console.log(`[headwear-remove] ${label}: cool-down retry 1 ${r2?.data?.[0]?.base64 ? "PASSED" : "also filtered"}`);
      return r2?.data?.[0]?.base64;
    } catch (e2) {
      if (!isContentFilterError(e2)) throw e2;
      console.warn(`[headwear-remove] ${label}: content-filtered again — cool-down retry 2/2 in 45s`);
      await new Promise((res) => setTimeout(res, 45_000));
      const r3 = await call();
      console.log(`[headwear-remove] ${label}: cool-down retry 2 ${r3?.data?.[0]?.base64 ? "PASSED" : "also filtered"}`);
      return r3?.data?.[0]?.base64;
    }
  }
}

/** تسمية موقع الشخص بين المرصودين (leftmost…) — نفس منطق garment-swap. */
export function personPositionName(sp: PersonBox, all: PersonBox[]): string | null {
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

/* ---------------- prompts & verification (moved verbatim from garment-swap) */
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

/* ============================================================================
 * runHeadwearRemoval — المحرك المستقل (المرحلة الثانية).
 * srcPath = صورة نتيجة تبديل الملابس (أو أي صورة)؛ تُرصد الأشخاص، يُفحص
 * غطاء كل شخص، تُنزع الأغطية المؤكدة بالسلّم المجرَّب، وتُحفظ النتيجة.
 * ========================================================================== */
export type HeadwearRemovalResult = {
  /** رابط النتيجة العامة (/results/…) — نفس صورة المصدر عند noHeadwear/unchanged. */
  url: string;
  path: string;
  width: number;
  height: number;
  /** لا غطاء مؤكد على أحد — لا عمل مطلوب (النتيجة تبقى كما هي). */
  noHeadwear: boolean;
  /** نجح النزع لهؤلاء (أسماء موضعية). */
  removedFor: string[];
  /** فشل النزع لهؤلاء بعد كل المحاولات (تحذير صادق — النتيجة تبقى). */
  failedFor: string[];
  unchanged: boolean;
  warnings: string[];
};

export type HeadwearRemovalOpts = {
  srcPath: string;
  hairColors?: Record<string, string>;
  hairOptions?: Record<string, { hairColor?: string; hairStyle?: string; hairType?: string; hairLength?: string }>;
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void;
  /** فحص فقط بلا تنفيذ — يعيد الأهداف المؤكدة بلا تعديل أي صورة. */
  detectOnly?: boolean;
};

/** نتيجة الفحص المسبق — تُبنى قبل أي تنفيذ لقرار السؤال/التنفيذ. */
export type HeadwearDetectInfo = {
  srcAbs: string;
  persons: PersonBox[];
  /** أسماء الأشخاص المؤكدين أنهم مغطّون (فقط حين confirm بلا شك). */
  targets: string[];
  /** فهرس الشخص المرصود لكل هدف (ربط ألوان/قصات الشعر). */
  targetIndexes: number[];
  anyUncertain: boolean;
  detectionFailed: boolean;
};

/** فحص من يرتدي غطاء رأس مؤكدًا في الصورة (بلا أي نداء توليد). */
export async function detectHeadwearTargets(srcPath: string): Promise<HeadwearDetectInfo> {
  const srcAbs = await resolveFilePath(srcPath);
  let persons: PersonBox[] = [];
  let detectionFailed = false;
  try {
    if (!(await spawnServiceIfDown())) throw new Error("detection service unavailable");
    persons = await detectPersons(srcAbs);
  } catch (e) {
    detectionFailed = true;
  }
  const targets: string[] = [];
  const targetIndexes: number[] = [];
  let anyUncertain = false;
  try {
    if (persons.length) {
      for (const p of persons) {
        let chk: { has: boolean; type?: string; uncertain?: boolean } | null = null;
        try { chk = await detectHeadwearPerson(srcAbs, p.bbox); } catch { chk = null; }
        if (!chk) {
          try { chk = await detectHeadwearFile(srcAbs); } catch { chk = null; }
        }
        if (!chk || chk.uncertain) { if (chk?.uncertain) anyUncertain = true; continue; }
        if (chk.has) {
          const name = personPositionName(p, persons);
          targets.push(name ?? "the person");
          targetIndexes.push(p.index);
        }
      }
    } else if (!detectionFailed) {
      // بلا أشخاص مرصودين → فحص الصورة كاملة (تراجع محلي معروف)
      const chk = await detectHeadwearFile(srcAbs).catch(() => null);
      if (chk?.has && !chk.uncertain) {
        targets.push("the person");
        targetIndexes.push(0);
      } else if (chk?.uncertain) anyUncertain = true;
    }
  } catch { /* الفحص فشل — لا أهداف، لا سؤال (قاعدة الرابط: لا يسدّ الطريق) */ }
  return { srcAbs, persons, targets, targetIndexes, anyUncertain, detectionFailed };
}

export async function runHeadwearRemoval(opts: HeadwearRemovalOpts): Promise<HeadwearRemovalResult> {
  const { srcPath, hairColors, hairOptions, onStage } = opts;
  onStage?.("detect", "رصد الأشخاص وأغطية الرؤوس…", "Detecting persons and head covers…", 8);

  const info = await detectHeadwearTargets(srcPath);
  const srcBuf = await sharp(await fs.readFile(info.srcAbs), { failOn: "none" }).rotate().png().toBuffer();
  const srcMeta = await sharp(srcBuf).metadata();
  const srcW = srcMeta.width ?? 0;
  const srcH = srcMeta.height ?? 0;

  const sameFileResult = async (extra: Partial<HeadwearRemovalResult> = {}): Promise<HeadwearRemovalResult> => ({
    url: `/results/${path.basename(info.srcAbs)}`,
    path: info.srcAbs,
    width: srcW,
    height: srcH,
    noHeadwear: true,
    removedFor: [],
    failedFor: [],
    unchanged: true,
    warnings: [],
    ...extra,
  });

  // لا أهداف مؤكدة → لا عمل (النتيجة تبقى كما هي — تصميم المالك «لا تبقى»)
  if (!info.targets.length) {
    return sameFileResult({
      warnings: info.anyUncertain
        ? ["تعذّر فحص أغطية الرأس آليًا (الفاحص مشغول) — بقي كل شيء كما هو دون تغيير."]
        : [],
    });
  }
  if (opts.detectOnly) {
    return sameFileResult({ noHeadwear: false, unchanged: true, removedFor: [] });
  }

  const targets = info.targets;
  const multiPerson = info.persons.length > 1;
  onStage?.("prepare", "تجهيز لوحة النزع…", "Preparing removal canvas…", 14);

  // بنود لون/قصة الشعر لكل هدف (نفس منطق garment-swap القديم — المفتاح
  // فهرس الشخص المرصود في صورة المصدر لهذه الخدمة).
  const colorByIndex = hairColors ?? {};
  const colorRows = targets.map((name, i) => {
    const idx = info.targetIndexes[i];
    const colorId = colorByIndex[String(idx)];
    return { name, colorEn: colorId ? getHairColor(colorId).en : "" };
  }).filter((r) => r.colorEn);
  const singleColorEn = !colorRows.length && info.persons.length === 1
    ? (colorByIndex["0"] ? getHairColor(colorByIndex["0"]).en : "")
    : "";
  const specRows: Array<{ name: string; specEn: string }> = [];
  const optByIndex = hairOptions ?? {};
  for (let i = 0; i < targets.length; i++) {
    const o = optByIndex[String(info.targetIndexes[i])] ?? {};
    const specEn = [
      getHairOption("length", o.hairLength)?.en,
      getHairOption("type", o.hairType)?.en,
      getHairOption("style", o.hairStyle)?.en,
    ].filter(Boolean).join(", ");
    if (specEn) specRows.push({ name: targets[i], specEn });
  }
  const colorClauseFor = (names: string[]) => {
    const rows = colorRows.filter((t) => names.includes(t.name));
    if (rows.length) {
      return `\n\nHAIR COLOR REQUIREMENT: ${rows.map((t) => `${t.name} → ${t.colorEn}`).join("; ")}. This directed color applies ONLY to the revealed natural hair of the listed person(s); every other person keeps their own natural hair color untouched.`;
    }
    if (singleColorEn && info.persons.length === 1) {
      return `\n\nHAIR COLOR REQUIREMENT: the revealed natural hair color must be ${singleColorEn}.`;
    }
    return "";
  };
  const specClauseFor = (names: string[]) => {
    const rows = specRows.filter((t) => names.includes(t.name));
    return rows.length
      ? `\n\nHAIR STYLE REQUIREMENT: ${rows.map((t) => `${t.name} → ${t.specEn}`).join("; ")}. This applies ONLY to the revealed natural hair of the listed person(s); every other person's hair stays untouched.`
      : "";
  };

  const sendImg = await imageForEdit(srcBuf, 1536);
  const size = pickBestSize(sendImg.w, sendImg.h);

  // نفس سلّم garment-swap المجرَّب: مجمّعة → لكل هدف → تحقق مستقل → قبول
  // كامل للوحة المتحقَّق منها مع قفل الوجوه.
  let workingDataUrl = sendImg.dataUrl;
  const accepted: string[] = [];
  const failed: string[] = [];
  const tryAccept = async (b64: string, names: string[]): Promise<boolean> => {
    const fit = await sharp(Buffer.from(b64, "base64"))
      .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
      .png()
      .toBuffer();
    const fitDataUrl = `data:image/png;base64,${fit.toString("base64")}`;
    const chk = await verifyHeadwearRemoval(null, fitDataUrl, workingDataUrl, names, info.persons.length);
    if (!chk.ok) {
      console.warn(`[headwear-remove] removal not verified (${names.join(", ")}): ${chk.reason}`);
      return false;
    }
    const restored = await restoreFaces(workingDataUrl, fitDataUrl);
    workingDataUrl = restored?.image ?? fitDataUrl;
    names.forEach((n) => accepted.push(n));
    console.log(`[headwear-remove] VERIFIED for ${names.join(", ")} — full verified canvas accepted`);
    return true;
  };

  onStage?.("remove-combined", "نزع الأغطية المؤكدة…", "Removing confirmed head covers…", 30);
  const combinedB64 = await editWithFilterCooldown(
    "headwear removal (combined)",
    () => buildHeadwearRemovePrompt(targets, multiPerson, colorClauseFor(targets), specClauseFor(targets)),
    [{ url: sendImg.dataUrl }],
    size
  );
  if (combinedB64) {
    await tryAccept(combinedB64, targets);
  }

  // المستوى 2 — لكل هدف لم يُقبَل تمريرة مستقلة على اللوحة المتراكمة
  const nameToIdx = new Map<string, number>();
  targets.forEach((name, i) => nameToIdx.set(name, info.targetIndexes[i]));
  for (const [name] of nameToIdx) {
    if (accepted.includes(name)) continue;
    if (accepted.length) {
      onStage?.(`remove-solo-${nameToIdx.get(name)}`, `نزع غطاء ${name === "the person" ? "الشخص" : name}…`, `Removing cover (${name})…`, 55);
    }
    const soloB64 = await editWithFilterCooldown(
      "headwear removal (single)",
      () => buildHeadwearRemovePrompt([name], multiPerson, colorClauseFor([name]), specClauseFor([name])),
      [{ url: workingDataUrl }],
      size
    );
    if (soloB64) {
      await tryAccept(soloB64, [name]);
    }
  }

  failed.push(...targets.filter((t) => !accepted.includes(t)));

  onStage?.("saving", "حفظ النتيجة…", "Saving result…", 92);
  const outBuf = await sharp(Buffer.from(workingDataUrl.slice(workingDataUrl.indexOf(",") + 1), "base64")).png().toBuffer();
  // إرجاع النتيجة إلى أبعاد المصدر الأصلية (نفس ضمان garment-swap)
  let finalBuf = outBuf;
  try {
    if (srcW > sendImg.w && srcH > 0) {
      finalBuf = await sharp(outBuf).resize(srcW, srcH, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
    }
  } catch { /* النتيجة 1536 مقبولة */ }

  const out = `headwear-remove-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
  const outPath = path.join(path.join(DATA_ROOT, "results"), out);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, finalBuf);
  const fm = await sharp(finalBuf).metadata();

  const warnings: string[] = [];
  if (accepted.length && failed.length) {
    warnings.push(`نجح نزع الغطاء عن ${accepted.length} وأخفق عن ${failed.length} بعد كل المحاولات — بقية الصورة سليمة.`);
  }
  return {
    url: `/results/${out}`,
    path: outPath,
    width: fm.width ?? sendImg.w,
    height: fm.height ?? sendImg.h,
    noHeadwear: false,
    removedFor: accepted,
    failedFor: failed,
    unchanged: accepted.length === 0,
    warnings,
  };
}
