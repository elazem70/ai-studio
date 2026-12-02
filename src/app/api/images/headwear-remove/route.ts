/* ============================================================================
 * HEADWEAR REMOVE — نزع غطاء الرأس كخدمة مستقلة (تصميم المالك 2026-12-03
 * «نجعل الأمر على مرحلتين: الأولى تغيير الملابس، وبعد التنفيذ تظهر رسالة
 * هل تريد نزع الحجاب — لا = النتيجة تبقى كما هي، نعم = النتيجة تتحول إلى
 * مصدر وتُنفَّذ خطوات نزع الحجاب ثم تظهر النتيجة الجديدة»).
 *
 * POST { sourcePath, hairColors?, hairOptions?, keepHeadwear?, async? }
 *   1) فحص مجاني (رصد أشخاص + غطاء لكل رأس):
 *      - لا أغطية مؤكدة (أو فشل الفحص) → { ok, noHeadwear: true, url } —
 *        النتيجة تبقى كما هي بلا أي سؤال (قاعدة الرابط: لا يسدّ الطريق).
 *      - keepHeadwear === true → نفس الرد (المالك اختار الاحتفاظ).
 *      - keepHeadwear === undefined && أهداف → { needsConfirmation } —
 *        نافذة السؤال داخل التطبيق (بعد ظهور نتيجة التبديل).
 *   2) keepHeadwear === false → التنفيذ الفعلي (سلّم النزع المجرَّب مع
 *      تحقق VLM مستقل + قفل الوجوه) — async (jobId) أو متزامن.
 * GET ?jobId — استقصاء المهمة (نفس نمط garment-swap).
 * ========================================================================== */
import { NextRequest, NextResponse } from "next/server";
import { trackUsage } from "@/lib/usage";
import { tryAcquireProcessingLock, releaseProcessingLock } from "@/lib/processing-lock";
import {
  createSwapJob, getSwapJob, updateSwapStage, finishSwapJob, failSwapJob,
} from "@/lib/garment-swap-jobs";
import {
  detectHeadwearTargets, runHeadwearRemoval,
  type HeadwearRemovalResult,
} from "@/lib/headwear-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** رد «لا عمل» — النتيجة تبقى كما هي (no-op): نفس رابط الصورة المصدر. */
function noOpResponse(srcPath: string, notes: string[] = [], noHeadwear = true) {
  return NextResponse.json({
    ok: true,
    noHeadwear,
    unchanged: true,
    // المسار العام للصورة كما هو — الواجهة تُبقي نتيجتها الحالية
    url: srcPath.startsWith("/results/") || srcPath.startsWith("/uploads/") ? srcPath : undefined,
    removedFor: [],
    failedFor: [],
    warnings: notes,
  });
}

/** رد نافذة السؤال (نفس عقد headwearPairsConfirmResponse لكن بخدمتنا
 *  وسؤال ما بعد النتيجة — يظهر فقط حين غطاء مؤكد بلا شك). */
function confirmResponse(asks: Array<{ sourceIndex: number; labelAr: string; labelEn: string }>, anyUncertain: boolean) {
  const listAr = asks.map((p) => p.labelAr).join("، ");
  const listEn = asks.map((p) => p.labelEn).join(", ");
  return NextResponse.json({
    ok: false,
    needsConfirmation: true,
    uncertain: anyUncertain,
    service: "headwear-remove",
    pairs: asks.map((p) => ({ sourceIndex: p.sourceIndex })),
    questionAr: `ظهر غطاء رأس في النتيجة على: ${listAr} — هل تريد نزعه وإظهار الشعر الطبيعي؟ «الاحتفاظ» تبقي النتيجة كما هي تمامًا.`,
    questionEn: `The result shows a head cover on: ${listEn} — remove it and reveal natural hair? “Keep cover” leaves the result exactly as-is.`,
  });
}

export async function POST(req: NextRequest) {
  trackUsage("headwear_remove");
  const body = await req.json().catch(() => ({}));
  const sourcePath = typeof body?.sourcePath === "string" ? body.sourcePath : "";
  if (!sourcePath) {
    return NextResponse.json(
      { error: "Missing sourcePath", message: "أرسل رابط صورة النتيجة (sourcePath)" },
      { status: 400 }
    );
  }
  const keepHeadwear = typeof body?.keepHeadwear === "boolean" ? body.keepHeadwear : undefined;
  const hairColors: Record<string, string> = {};
  if (body?.hairColors && typeof body.hairColors === "object" && !Array.isArray(body.hairColors)) {
    for (const [k, v] of Object.entries(body.hairColors as Record<string, unknown>)) {
      if (typeof v === "string") hairColors[String(Number(k))] = v;
    }
  }
  const hairOptions: Record<string, { hairColor?: string; hairStyle?: string; hairType?: string; hairLength?: string }> = {};
  if (body?.hairOptions && typeof body.hairOptions === "object" && !Array.isArray(body.hairOptions)) {
    for (const [k, v] of Object.entries(body.hairOptions as Record<string, any>)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || !v || typeof v !== "object") continue;
      const entry: Record<string, string> = {};
      if (typeof v.hairColor === "string") entry.hairColor = v.hairColor;
      if (typeof v.hairStyle === "string") entry.hairStyle = v.hairStyle;
      if (typeof v.hairType === "string") entry.hairType = v.hairType;
      if (typeof v.hairLength === "string") entry.hairLength = v.hairLength;
      if (Object.keys(entry).length) hairOptions[String(idx)] = entry;
    }
  }

  // ── الفحص المجاني قبل أي سؤال أو تنفيذ ──
  let info;
  try {
    info = await detectHeadwearTargets(sourcePath);
  } catch (e) {
    // فشل الفحص كليًا (ملف مفقود…) — لا يسدّ الطريق: النتيجة تبقى كما هي
    return NextResponse.json(
      { ok: false, error: "Detection failed", message: (e as Error)?.message ?? "فشل فحص الصورة" },
      { status: 500 }
    );
  }

  if (!info.targets.length || keepHeadwear === true) {
    // لا غطاء مؤكد (أو المالك اختار الاحتفاظ) → لا سؤال ولا تنفيذ
    return noOpResponse(
      sourcePath,
      info.detectionFailed
        ? ["تعذّر رصد الأشخاص — بقي كل شيء كما هو."]
        : info.anyUncertain
          ? ["تعذّر فحص أغطية الرأس آليًا — بقي كل شيء كما هو."]
          : []
    );
  }

  // السؤال يظهر فقط حين غطاء مؤكد بلا شك (قاعدة الرابط: التعذّر لا يسدّ)
  if (keepHeadwear === undefined) {
    const asks = info.targets.map((name, i) => ({
      sourceIndex: info.targetIndexes[i],
      labelAr: info.persons.length > 1 ? `المربع رقم ${info.targetIndexes[i] + 1}` : "الشخص",
      labelEn: info.persons.length > 1 ? `box ${info.targetIndexes[i] + 1}` : "the person",
      name,
    }));
    return confirmResponse(asks, info.anyUncertain);
  }

  // ── التنفيذ (keepHeadwear === false) ──
  const run = async (
    onStage?: (stage: string, ar: string, en: string, percent: number) => void
  ): Promise<HeadwearRemovalResult> =>
    runHeadwearRemoval({ srcPath: sourcePath, hairColors, hairOptions, onStage });

  if (body?.async === true) {
    if (!tryAcquireProcessingLock("headwear-remove")) {
      return NextResponse.json(
        { error: "Busy", busyWith: "operation", message: "عملية أخرى قيد التنفيذ — انتظر انتهاءها ثم أعد المحاولة." },
        { status: 429 }
      );
    }
    const jobId = `hw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    createSwapJob(jobId);
    void (async () => {
      try {
        const result = await run((stage, ar, en, percent) => updateSwapStage(jobId, stage, ar, en, percent));
        finishSwapJob(jobId, result as unknown as Record<string, unknown>, [result as unknown as Record<string, unknown>]);
        console.log(`[headwear-remove] job ${jobId} done (removed: ${result.removedFor.join(", ") || "none"}, failed: ${result.failedFor.join(", ") || "none"})`);
      } catch (e) {
        const msg = (e as any)?.message ?? String(e);
        console.warn(`[headwear-remove] job ${jobId} failed: ${msg}`);
        failSwapJob(jobId, "Headwear removal failed", msg);
      } finally {
        releaseProcessingLock();
      }
    })();
    return NextResponse.json({ ok: true, jobId });
  }

  // متزامن (اختبارات curl) — نفس القفل
  if (!tryAcquireProcessingLock("headwear-remove")) {
    return NextResponse.json(
      { error: "Busy", busyWith: "operation", message: "عملية أخرى قيد التنفيذ." },
      { status: 429 }
    );
  }
  try {
    const result = await run();
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json(
      { error: "Headwear removal failed", message: (e as Error)?.message ?? String(e) },
      { status: 500 }
    );
  } finally {
    releaseProcessingLock();
  }
}

/** GET?jobId — استقصاء المهمة (نفس نمط garment-swap، رد قصير آمن للبروكسي). */
export async function GET(req: NextRequest) {
  const jobId = new URL(req.url).searchParams.get("jobId");
  if (!jobId) return NextResponse.json({ error: "Missing jobId" }, { status: 400 });
  const job = getSwapJob(jobId);
  if (!job) return NextResponse.json({ error: "Unknown jobId", message: "المهمة غير موجودة أو انتهت صلاحيتها" }, { status: 404 });
  return NextResponse.json({ ok: true, ...job });
}
