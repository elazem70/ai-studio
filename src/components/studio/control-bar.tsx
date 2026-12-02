"use client";

import { useI18n } from "@/lib/i18n";
import { useImageStore } from "@/stores/image-store";
import { useTryOnStore } from "@/stores/tryon-store";
import { useSettingsStore, getEffectiveSettings } from "@/stores/settings-store";
import { useUIStore } from "@/stores/ui-store";
import { useModeStore } from "@/stores/mode-store";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useCallback, useRef, useState, useEffect } from "react";
import {
  Sparkles,
  XCircle,
  RefreshCw,
  SlidersHorizontal,
  Save,
  FolderOpen,
  Mic,
  Send,
  Loader2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { AdvancedSettings } from "@/components/settings/advanced-settings";
import { Progress } from "@/components/ui/progress";
import { ProjectSaveDialog } from "@/components/projects/project-save-dialog";
import { TargetSelector } from "@/components/shared/target-selector";
import { EnhancePromptButton } from "@/components/shared/enhance-prompt-button";
import { useGarmentMappingStore } from "@/stores/garment-mapping-store";
import { postWithHeadwearConfirm } from "@/lib/headwear-client";
import { Link2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface HardwareSnapshot {
  preference: "cuda_high" | "cuda_mid" | "cuda_low" | "cpu";
  vramAvailableMB: number;
  cudaAvailable: boolean;
  cpu: string | null;
  ramTotalGB: number | null;
  gpu: string | null;
  vramTotalMB: number | null;
}

export function ControlBar() {
  const t = useI18n((s) => s.t);
  const locale = useI18n((s) => s.locale);
  const source = useImageStore((s) => s.source);
  const garment = useImageStore((s) => s.garment);
  const garmentList = useImageStore((s) => s.garmentList);
  const garmentDescription = useImageStore((s) => s.garmentDescription);
  const setResults = useImageStore((s) => s.setResults);
  const pushStudioHistory = useImageStore((s) => s.pushStudioHistory);
  const settings = useSettingsStore();
  const isGenerating = useTryOnStore((s) => s.isGenerating);
  const percent = useTryOnStore((s) => s.percent);
  const startGen = useTryOnStore((s) => s.start);
  const updateStep = useTryOnStore((s) => s.updateStep);
  const complete = useTryOnStore((s) => s.complete);
  const setError = useTryOnStore((s) => s.setError);
  const cancel = useTryOnStore((s) => s.cancel);
  const advancedOpen = useUIStore((s) => s.advancedOpen);
  const setAdvancedOpen = useUIStore((s) => s.setAdvancedOpen);
  const mode = useModeStore((s) => s.mode);
  const { toast } = useToast();
  const taskIdRef = useRef<string | null>(null);
  const [taskRunning, setTaskRunning] = useState(false);
  const [projectSaveOpen, setProjectSaveOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceInput, setVoiceInput] = useState("");
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const recognitionRef = useRef<any>(null);

  // Numbered-box swap mode state (for the badge + Generate routing)
  const swapEnabled = useGarmentMappingStore((s) => s.enabled);
  const swapMappings = useGarmentMappingStore((s) => s.mappings);
  const srcBoxCount = useGarmentMappingStore((s) => s.srcBoxes.length);
  const totalRefBoxCount = useGarmentMappingStore((s) =>
    s.refBoxesByImage.reduce((acc, b) => acc + (b?.length ?? 0), 0)
  );
  const refImageCount = garmentList.length || (garment ? 1 : 0);
  const swapModeActive =
    swapEnabled && refImageCount > 0 && srcBoxCount > 0 && totalRefBoxCount > 0 && swapMappings.length > 0;

  useEffect(() => {
    setVoiceSupported(typeof window !== "undefined" && ("webkitSpeechRecognition" in window || "SpeechRecognition" in window));
  }, []);

  /**
   * NUMBERED-BOX regional garment swap: sends the source + reference
   * with explicit person↔outfit mappings to /api/images/garment-swap
   * (regional precision pipeline — only the mapped torsos are edited).
   */
  const runBoxedSwap = useCallback(async () => {
    const mp = useGarmentMappingStore.getState();
    const imgStore = useImageStore.getState();
    const refImgs = imgStore.garmentList.length
      ? imgStore.garmentList
      : imgStore.garment
        ? [imgStore.garment]
        : [];
    if (!source || !refImgs.length || !mp.mappings.length) return;
    startGen();
    updateStep({
      stage: "analyzing",
      percent: 15,
      label: locale === "ar" ? "رصد الأشخاص والملابس…" : "Detecting persons & outfits…",
    });
    const startedAt = Date.now();
    try {
      updateStep({
        stage: "generating",
        percent: 10,
        label: locale === "ar" ? "بدء عملية التبديل…" : "Starting swap…",
      });
      // ASYNC MODE: the swap takes 40-90s in one request — the preview proxy
      // kills such long connections and the UI showed a false failure while
      // the server actually succeeded. So: start a background job (returns a
      // jobId in <1s), then poll its status with short-lived requests.
      // عاد التدفق القديم المجرّب (نسخة 2026-11-08): POST مباشر بلا بوابات.
      // إصلاح 2026-11-29 «فشل تبديل الملابس» الصامت: الخادم يرجع سؤال غطاء
      // الرأس {needsConfirmation:true} بلا jobId عندما يرصد غطاء على شخص
      // المصدر والمرجع بلا غطاء — كانت الواجهة تُظهر فشلًا كاذبًا فورًا
      // والمهمة لا تبدأ أصلًا (صفر سجلات على الخادم). الآن نفس مساعد السؤال
      // الموحّد (نافذة داخل التطبيق + لون الشعر لكل مربع) يجيب ثم يعيد
      // الإرسال بـ keepHeadwear/hairColors فتبدأ المهمة فعلًا.
      // خيارات الشعر بعد نزع الغطاء — طريقة الرابط (طلب المالك 23/11):
      // تُجمع من صفوف الربط (قصة/نوع/طول لكل شخص مصدر) — «بدون تغيير»
      // لا يُرسل، واللون يبقى من نافذة غطاء الرأس كما هو.
      const hairOptions: Record<string, { hairStyle?: string; hairType?: string; hairLength?: string }> = {};
      for (const m of mp.mappings) {
        const o: { hairStyle?: string; hairType?: string; hairLength?: string } = {};
        if (m.hairStyle && m.hairStyle !== "keep") o.hairStyle = m.hairStyle;
        if (m.hairType && m.hairType !== "keep") o.hairType = m.hairType;
        if (m.hairLength && m.hairLength !== "keep") o.hairLength = m.hairLength;
        if (Object.keys(o).length) hairOptions[String(m.sourceIndex)] = o;
      }
      const swapBody = {
        sourcePath: source.path || source.url,
        // MULTI-REFERENCE: every mapping row points at its own image.
        garmentPaths: refImgs.map((g) => g.path || g.url),
        garmentPath: refImgs[0]?.path || refImgs[0]?.url, // legacy compat
        mappings: mp.mappings.map((m) => ({
          sourceIndex: m.sourceIndex,
          refIndex: m.refIndex,
          refImage: m.refImage ?? 0,
        })),
        // خيارات الشعر بعد نزع الغطاء — تُستهلك في المرحلة الثانية فقط
        // (خدمة headwear-remove بعد ظهور النتيجة)
        ...(Object.keys(hairOptions).length ? { hairOptions } : {}),
        // فصل المرحلتين (تصميم المالك 2026-12-03): المرحلة الأولى = تبديل
        // الملابس فقط والأغطية تبقى كما هي — سؤال النزع يظهر بعد ظهور
        // النتيجة لا قبله، والنزع خدمة مستقلة على النتيجة نفسها.
        keepHeadwear: true,
        // MULTI-RESULT: same setting as the normal try-on path (عدد النتائج).
        numResults: getEffectiveSettings(settings).numResults,
        async: true,
      };
      const confirmFlow = await postWithHeadwearConfirm("/api/images/garment-swap", swapBody);
      if (!confirmFlow) {
        // المالك أجاب «إلغاء» في نافذة غطاء الرأس — إيقاف نظيف بلا فشل كاذب.
        cancel();
        toast({
          title: locale === "ar" ? "أُلغيت العملية" : "Operation cancelled",
          description: locale === "ar" ? "لم يبدأ التبديل — أعد التوليد وقتما تشاء." : "Swap not started — generate again anytime.",
        });
        return;
      }
      const res = confirmFlow.r;
      const d = confirmFlow.d;
      if (!res.ok || !d?.jobId) {
        /* 429 بثلاث نكهات (بلاغ «احتساب الحصص» 2026-11-17): busyWith =
         * المهمة السابقة تزال تعمل. مقيّد/مشغول = ضغط لحظي مؤقت لا فشل
         * حقيقي ولا استنفاد حصة — عنوان هادئ بدل «فشل تبديل الملابس»
         * الذي كان يوحي بمشكلة في حساب المستخدم. غير ذلك = فشل فعلي. */
        if (res.status === 429 && d?.busyWith) {
          toast({
            title: locale === "ar" ? "⏳ التبديل السابق لا يزال جاريًا" : "⏳ Previous swap still running",
            description: locale === "ar"
              ? "انتظر انتهاء العملية الحالية ثم أعد التوليد — لم يفشل شيء."
              : "Wait for the current swap to finish, then retry — nothing failed.",
          });
          return;
        }
        const limitedMsg = res.status === 429 || /مقيّد|مشغول|rate limited|too many requests|429/i.test(String(d?.message ?? d?.error ?? ""));
        setError("errors.generationFailed", d.message || d.error);
        toast({
          title: limitedMsg
            ? (locale === "ar" ? "⏳ الذكاء الاصطناعي مشغول مؤقتًا — أعد المحاولة بعد دقيقة" : "⏳ AI is busy right now — retry in a minute")
            : (locale === "ar" ? "فشل تبديل الملابس" : "Garment swap failed"),
          description: d.message || d.error,
          variant: "destructive",
        });
        return;
      }

      // ---- Poll the job every 2.5s (each poll is fast & proxy-safe) ----
      // 20 دقيقة: تراجعات تقييد المزوّد (429) تطيل المهمة والمهمة تُكمل نتائجها
      const deadline = Date.now() + 20 * 60 * 1000;
      let job: any = null;
      let pollOk = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2500));
        try {
          const pr = await fetch(`/api/images/garment-swap?jobId=${encodeURIComponent(d.jobId)}`);
          const pj = await pr.json().catch(() => ({}));
          if (!pr.ok) {
            // 404 = unknown/expired job — a real failure, stop polling.
            if (pr.status === 404) { job = { status: "error", message: pj.message || pj.error }; pollOk = true; break; }
            continue; // transient poll error — keep polling
          }
          if (pj?.status === "running") {
            updateStep({
              stage: "generating",
              percent: Math.max(15, Math.min(95, Number(pj.percent) || 40)),
              label: locale === "ar" ? (pj.stageLabelAr || "جاري التبديل…") : (pj.stageLabelEn || "Swapping…"),
            });
            continue;
          }
          job = pj;
          pollOk = true;
          break;
        } catch {
          continue; // transient network error — keep polling
        }
      }

      if (!pollOk || !job) {
        // انتهاء مهلة الاستقصاء ليس فشلًا — المهمة تُكمل في الخلفية وتُسلم نتائجها
        toast({
          title: locale === "ar" ? "⏳ التبديل ما زال جاريًا في الخلفية" : "⏳ Swap still running in background",
          description: locale === "ar"
            ? "التحقق من الدقة يستغرق وقتًا عند تقييد المزوّد — أعد المحاولة بعد دقيقتين."
            : "Verification takes longer under provider rate limits — retry in a couple of minutes.",
        });
        return;
      }
      if (job.status === "error") {
        const limitedMsg = /مقيّد|مشغول|rate limited|too many requests|429/i.test(String(job.message || job.error || ""));
        setError("errors.generationFailed", job.message || job.error);
        toast({
          title: limitedMsg
            ? (locale === "ar" ? "⏳ الذكاء الاصطناعي مشغول مؤقتًا — أعد المحاولة بعد دقيقة" : "⏳ AI is busy right now — retry in a minute")
            : (locale === "ar" ? "فشل تبديل الملابس" : "Garment swap failed"),
          description: job.message || job.error,
          variant: "destructive",
        });
        return;
      }

      const r = job.result ?? {};
      const ts = Date.now();
      // MULTI-RESULT: the job returns every generated variation — show them all.
      const jobResults: Array<Record<string, any>> = Array.isArray(job.results) && job.results.length
        ? job.results
        : [r];
      setResults(
        jobResults.map((item, i) => ({
          id: `swap-${ts}-${i}`,
          url: item.url,
          thumbnailUrl: item.url,
          seed: "garment-swap-boxes",
          width: item.width,
          height: item.height,
          qualityScore: null,
          createdAt: ts + i,
        }))
      );
      pushStudioHistory(`Garment swap (boxes): ${mp.mappings.length} mapping(s)`);
      /* تقرير الروابط (بلاغ 2026-11-17 «تم على امراة واحدة والثانية لم يتم»):
       * ربط فشل الفحص على شخصه يتراجع عنه الأنبوب حمايةً للسلسلة — لكن
       * الواجهة يجب أن تعلن ذلك صراحة بدل نتيجة ناقصة تبدو سليمة. */
      const mappingReport = (r.mappingReport ?? jobResults[0]?.mappingReport) as
        | Array<{ mappingNo: number; refImage: number; sourceIndex: number; applied: boolean; verified: boolean; lastReason: string }>
        | undefined;
      const failedMappings = (mappingReport ?? []).filter((m) => !m.applied);
      /* تحذير النتائج الجزئية (بلاغ «ظهر 3 والرابع متوقف» 2026-11-18):
       * فشل نتيجة/نتيجتين تحت تقييد المزوّد لا يسقط المهمة بعد الآن —
       * الناجحة تُسلَّم مع إعلان واضح بعدد الفاشلة بدل صمت يبدو تعليقًا. */
      const partialAr = (r as any).partialWarningAr ?? (jobResults[0] as any)?.partialWarningAr;
      if (partialAr) {
        toast({
          title: locale === "ar" ? "⚠️ نتائج جزئية" : "⚠️ Partial results",
          description: partialAr,
          variant: "destructive",
        });
      }
      /* ملاحظة الاتساق (بلاغ «واحدة فقط تطبق المطلوب» 2026-11-19): الخانات
       * التي تعذّر توليدها بتنويع مستقل مُتحقَّق تُنسخ من نتيجة محقِّقة —
       * نعلن ذلك بدل تقديمها كأنها تنويعات مستقلة. */
      const copyNotes = jobResults
        .map((item) => String(item?.consistencyFallback ?? ""))
        .filter(Boolean);
      if (copyNotes.length) {
        toast({
          title: locale === "ar" ? "ℹ️ لضمان تحقيق المطلوب على كل النتائج" : "ℹ️ To ensure the requirement on every result",
          description: locale === "ar"
            ? `${copyNotes.length} من ${jobResults.length} نتائج كررت نتيجة محقِّقة للمطلوب لأن تعذّر توليد تنويع مستقل مُتحقَّق منها.`
            : `${copyNotes.length} of ${jobResults.length} results repeat a verified result because an independent verified variation could not be generated.`,
        });
      }
      /* بوابة المتطلبات تعذر التحقق كليًا (فحص المزوّد عطّال) — إعلان صريح */
      const unverifiedNote = (jobResults[0] as any)?.requirementsUnverified;
      if (unverifiedNote) {
        toast({
          title: locale === "ar" ? "⚠️ تعذّر التحقق من المطلوب" : "⚠️ Could not verify the requirement",
          description: String(unverifiedNote),
          variant: "destructive",
        });
      }
      if (failedMappings.length) {
        const listAr = failedMappings
          .map((m) => `المرجع ${m.refImage + 1} → شخص المصدر ${m.sourceIndex + 1}`)
          .join("، ");
        toast({
          title: locale === "ar" ? "⚠️ بعض الروابط لم تُطبق في النتيجة" : "⚠️ Some mappings were not applied",
          description: locale === "ar"
            ? `لم يُطبَّق: ${listAr} — السبب: ${failedMappings[0]?.lastReason || "رفض فحص الجودة"}. أعد التوليد أو عدّل الربط ثم حاول مجددًا (بقية الروابط سليمة في النتيجة).`
            : `Not applied: ${listAr} — reason: ${failedMappings[0]?.lastReason || "quality gate"}. Regenerate or adjust the mapping.`,
          variant: "destructive",
        });
      }
      complete({
        modelUsed: r.method ?? "zai-edit-regional-garment",
        durationMs: Date.now() - startedAt,
        qualityScore: undefined,
        qualityIssues: [],
      });
      toast({
        title: locale === "ar" ? "✅ تم تبديل الملابس بالمربعات" : "✅ Garment swapped (boxes)",
      });

      // ── المرحلة الثانية (تصميم المالك 2026-12-03): سؤال نزع الحجاب بعد ──
      // ظهور النتيجة. «الاحتفاظ» → النتيجة تبقى كما هي تمامًا؛ «نزعه» →
      // النتيجة تتحول إلى مصدر في خدمة نزع الحجاب المستقلة وتظهر النتيجة
      // الجديدة (تبديل ملابس + نزع حجاب). لا غطاء في النتيجة → لا سؤال أصلًا.
      try {
        const firstUrl = (jobResults[0] as any)?.url ?? (r as any)?.url;
        if (firstUrl) {
          const hwFlow = await postWithHeadwearConfirm("/api/images/headwear-remove", {
            sourcePath: firstUrl,
            async: true,
            ...(Object.keys(hairOptions).length ? { hairOptions } : {}),
          });
          if (hwFlow?.d?.jobId) {
            // قرار النزع = نعم — المهمة انطلقت على النتيجة، نعرض تقدمها حيًا
            const hwStartedAt = Date.now();
            startGen();
            updateStep({
              stage: "generating",
              percent: 20,
              label: locale === "ar" ? "نزع الحجاب وإظهار الشعر…" : "Removing head cover…",
            });
            const hwDeadline = Date.now() + 12 * 60 * 1000;
            while (Date.now() < hwDeadline) {
              await new Promise((res) => setTimeout(res, 2500));
              const hpr = await fetch(`/api/images/headwear-remove?jobId=${encodeURIComponent(hwFlow.d.jobId)}`);
              const hpj = await hpr.json().catch(() => ({}));
              if (!hpr.ok) continue;
              if (hpj?.status === "running") {
                updateStep({
                  stage: "generating",
                  percent: Math.max(20, Math.min(95, Number(hpj.percent) || 50)),
                  label: locale === "ar" ? (hpj.stageLabelAr || "نزع الحجاب…") : (hpj.stageLabelEn || "Removing head cover…"),
                });
                continue;
              }
              if (hpj?.status === "error") {
                toast({ title: locale === "ar" ? "تعذّر نزع الحجاب — نتيجة التبديل كما هي" : "Removal failed — swap result kept as-is", description: hpj.message, variant: "destructive" });
                break;
              }
              const hres = hpj?.result;
              if (hres?.url && !hres?.unchanged) {
                setResults([
                  {
                    id: `swap-${Date.now()}-hw`,
                    url: hres.url,
                    thumbnailUrl: hres.url,
                    seed: "headwear-remove",
                    width: hres.width,
                    height: hres.height,
                    qualityScore: null,
                    createdAt: Date.now(),
                  },
                ]);
                pushStudioHistory("Headwear removal (phase 2 on swap result)");
                if (hres.failedFor?.length) {
                  toast({
                    title: locale === "ar" ? "⚠️ نزع جزئي للحجاب" : "⚠️ Partial headwear removal",
                    description: locale === "ar"
                      ? `نجح النزع عن: ${hres.removedFor?.join("، ") || "—"} — ولم ينجح عن: ${hres.failedFor.join("، ")}`
                      : `Removed for: ${hres.removedFor?.join(", ") || "—"}; failed: ${hres.failedFor.join(", ")}`,
                    variant: "destructive",
                  });
                } else {
                  toast({ title: locale === "ar" ? "✅ تم نزع الحجاب وإظهار الشعر" : "✅ Head cover removed — hair revealed" });
                }
              }
              break;
            }
            complete({
              modelUsed: "headwear-remove",
              durationMs: Date.now() - hwStartedAt,
              qualityScore: undefined,
              qualityIssues: [],
            });
          }
          // hwFlow === null (المالك ألغى النافذة) أو لا jobId (لا غطاء/احتفاظ)
          // → النتيجة تبقى كما هي — بلا أي رسالة فشل.
        }
      } catch {
        // فشل المرحلة الثانية لا يمس نتيجة التبديل أبدًا (fail-open صادق)
      }
    } catch (e) {
      setError("errors.unknown", e instanceof Error ? e.message : String(e));
      toast({
        title: locale === "ar" ? "فشل تبديل الملابس" : "Garment swap failed",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    }
  }, [source, startGen, updateStep, setResults, complete, setError, cancel, pushStudioHistory, toast, locale, settings]);

  // يقبل وصفًا محسّنًا مباشرًا من محسّن الطلب (وضع التنفيذ الفوري عبر حدث studio:generate)
  const handleGenerate = useCallback(async (garmentDescOverride?: string) => {
    // حماية من التنفيذ المزدوج (مثلاً ضغط يدوي خلال مهلة التنفيذ الفوري)
    if (isGenerating || taskRunning) return;
    const desc = (garmentDescOverride ?? garmentDescription);
    if (!source) {
      toast({ title: t("errors.noSourceImage"), variant: "destructive" });
      return;
    }
    if (!garment && !desc.trim()) {
      toast({ title: t("errors.noGarmentImage"), variant: "destructive" });
      return;
    }
    // Numbered-box mode: route to the regional garment-swap pipeline
    // when enabled AND persons were detected on BOTH images.
    if (swapModeActive) {
      await runBoxedSwap();
      return;
    }
    startGen();

    try {
      const hwRes = await fetch("/api/gpu/status");
      const hw: HardwareSnapshot = await hwRes.json();

      const effective = getEffectiveSettings(settings);
      const res = await fetch("/api/tryon/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourcePath: source.path,
          garmentPath: garment?.path || undefined,
          garmentDescription: desc || undefined,
          // Choose model based on user's mode preference:
          //   "cloud" → Cloud AI (z-ai-web-dev-sdk)
          //   "local" → CatVTON Python backend (if installed)
          modelId: mode === "local" ? "catvton" : "cloud-ai",
          settings: {
            garmentFidelity: effective.garmentFidelity,
            identityPreservation: effective.identityPreservation,
            bodyPreservation: effective.bodyPreservation,
            lightingMatch: effective.lightingMatch,
            colorMatch: effective.colorMatch,
            textureFidelity: effective.textureFidelity,
            generationSteps: effective.generationSteps,
            guidance: effective.guidance,
            seed: effective.seed,
            resolution: effective.resolution,
            numResults: effective.numResults,
          },
          hardware: {
            preference: hw.preference,
            vramAvailableMB: hw.vramTotalMB ?? 0,
            cudaAvailable: hw.cudaAvailable,
          },
        }),
      });
      const data = (await res.json()) as {
        taskId?: string;
        error?: string;
        message?: string;
        modelId?: string;
      };
      if (!res.ok || !data.taskId) {
        setError(data.error ?? "errors.generationFailed", data.message);
        toast({
          title: t(data.error ?? "errors.generationFailed"),
          description: data.message,
          variant: "destructive",
        });
        return;
      }
      taskIdRef.current = data.taskId;
      setTaskRunning(true);

      // Poll /api/tryon/status every 400ms until done.
      // Polling works reliably across proxies/gateways (SSE doesn't always
      // propagate through reverse proxies without explicit config).
      const poll = async () => {
        const startedAt = Date.now();
        const maxMs = 5 * 60 * 1000; // 5-minute safety timeout
        while (taskIdRef.current === data.taskId) {
          if (Date.now() - startedAt > maxMs) {
            setError("errors.generationFailed", "timeout");
            setTaskRunning(false);
            taskIdRef.current = null;
            return;
          }
          try {
            const r = await fetch(`/api/tryon/status?id=${data.taskId}`);
            const payload = (await r.json()) as {
              done: boolean;
              steps: Array<{ stage: string; percent: number; labelKey: string; detail?: string; ts: number }>;
              result?: {
                success: boolean;
                results?: Array<{ url: string; thumbnailUrl?: string; width: number; height: number; seedUsed: string }>;
                errorKey?: string;
                errorMessage?: string;
                generationMs?: number;
                modelUsed?: string;
              } | null;
            };
            // Replay any new steps
            for (const step of payload.steps) {
              updateStep({
                stage: step.stage as never,
                percent: step.percent,
                label: step.labelKey,
              });
            }
            if (payload.done && payload.result) {
              const final = payload.result;
              if (final.success && final.results) {
                const ts = Date.now();
                setResults(
                  final.results.map((r) => ({
                    id: `${ts}-${Math.random().toString(36).slice(2, 6)}`,
                    url: r.url,
                    thumbnailUrl: r.thumbnailUrl ?? r.url,
                    seed: r.seedUsed,
                    width: r.width,
                    height: r.height,
                    qualityScore: null,
                    createdAt: ts,
                  }))
                );
                complete({
                  modelUsed: final.modelUsed ?? data.modelId ?? "catvton",
                  durationMs: final.generationMs ?? 0,
                  qualityScore: undefined,
                  qualityIssues: [],
                });
                toast({ title: t("success.generated") });
              } else {
                setError(
                  final.errorKey ?? "errors.generationFailed",
                  final.errorMessage
                );
                toast({
                  title: t(final.errorKey ?? "errors.generationFailed"),
                  description: final.errorMessage,
                  variant: "destructive",
                });
              }
              taskIdRef.current = null;
              setTaskRunning(false);
              return;
            }
          } catch (e) {
            // Network blip — try again next iteration
            console.warn("Status poll failed:", e);
          }
          // Sleep 400ms before next poll
          await new Promise((r) => setTimeout(r, 400));
        }
      };
      void poll();
    } catch (e) {
      setError("errors.unknown", e instanceof Error ? e.message : String(e));
      toast({
        title: t("errors.unknown"),
        description: e instanceof Error ? e.message : "error",
        variant: "destructive",
      });
    }
  }, [source, garment, garmentDescription, settings, mode, isGenerating, taskRunning, startGen, updateStep, complete, setError, setResults, toast, t, locale, swapModeActive, runBoxedSwap]);

  // مستمع حدث «studio:generate» — يتيح لأي لوحة (مثل محسّن الطلب في لوحة الملابس)
  // إطلاق توليد الاستوديو فورًا بالنص المحسّن عبر ضغطة واحدة
  const handleGenerateRef = useRef(handleGenerate);
  useEffect(() => { handleGenerateRef.current = handleGenerate; });
  useEffect(() => {
    const onStudioGenerate = (e: Event) => {
      const detail = (e as CustomEvent).detail as { garmentDescription?: string } | undefined;
      void handleGenerateRef.current(detail?.garmentDescription);
    };
    window.addEventListener("studio:generate", onStudioGenerate);
    return () => window.removeEventListener("studio:generate", onStudioGenerate);
  }, []);


  // Voice/Text Agent: takes natural language request and applies try-on
  // يقبل نصًا صريحًا (يُمرر من زر «تحسين الطلب» بالنص المحسّن) — وإلا يقرأ الحقل كما كتبه المستخدم
  const handleVoiceAgent = useCallback(async (request?: string) => {
    const req = (request ?? voiceInput).trim();
    if (!source || !req) return;
    setVoiceLoading(true);
    try {
      const res = await fetch("/api/tryon/voice-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourcePath: source.path,
          request: req,
          inputMode: "text",
        }),
      });
      const data = await res.json();
      if (res.ok && data.url) {
        const ts = Date.now();
        setResults([{
          id: `voice-${ts}`,
          url: data.url,
          thumbnailUrl: data.url,
          seed: "voice-agent",
          width: data.width,
          height: data.height,
          qualityScore: null,
          createdAt: ts,
        }]);
        toast({ title: t("success.generated"), description: data.translatedGarmentDescription?.slice(0, 80) });
        setVoiceOpen(false);
        setVoiceInput("");
      } else {
        toast({ title: "Error", description: data.message, variant: "destructive" });
      }
    } catch (e) {
      toast({ title: t("errors.unknown"), description: e instanceof Error ? e.message : "", variant: "destructive" });
    } finally {
      setVoiceLoading(false);
    }
  }, [source, voiceInput, setResults, toast, t]);

  // Start voice recognition (Web Speech API)
  const startVoice = useCallback(() => {
    if (!voiceSupported) return;
    const SR = (window as any).webkitSpeechRecognition || (window as any).SpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.lang = locale === "ar" ? "ar-SA" : "en-US";
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (e: any) => {
      const transcript = e.results[0][0].transcript;
      setVoiceInput(transcript);
    };
    rec.onerror = () => { toast({ title: "Voice error", variant: "destructive" }); };
    recognitionRef.current = rec;
    rec.start();
  }, [voiceSupported, locale, toast]);

  const handleCancel = useCallback(async () => {
    if (!taskIdRef.current) {
      cancel();
      return;
    }
    try {
      await fetch("/api/tryon/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: taskIdRef.current }),
      });
    } catch {
      /* ignore */
    }
    cancel();
    taskIdRef.current = null;
    setTaskRunning(false);
    toast({ title: t("progress.cancelled") });
  }, [cancel, toast, t]);

  return (
    <div className="studio-panel p-3 sm:p-4 flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          onClick={() => { if (isGenerating || taskRunning) void handleCancel(); else void handleGenerate(); }}
          disabled={false}
          className={
            isGenerating || taskRunning
              ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
              : "bg-cyan-accent text-black hover:bg-cyan-accent/90 cyan-glow"
          }
          size="default"
        >
          {isGenerating || taskRunning ? (
            <>
              <XCircle className="h-4 w-4" />
              {t("controls.cancel")}
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4" />
              {t("controls.generate")}
            </>
          )}
        </Button>

        <Button
          variant="outline"
          size="default"
          disabled={isGenerating || taskRunning}
          onClick={() => void handleGenerate()}
        >
          <RefreshCw className="h-4 w-4" />
          {t("controls.regenerate")}
        </Button>

        <Button
          variant={advancedOpen ? "secondary" : "ghost"}
          size="default"
          onClick={() => setAdvancedOpen(!advancedOpen)}
        >
          <SlidersHorizontal className="h-4 w-4" />
          {t("controls.advanced")}
        </Button>

        {settings.autoMode && (
          <Badge
            variant="outline"
            className="text-[10px] gap-1 text-cyan-accent border-cyan-accent/40"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-cyan-accent cyan-pulse" />
            {t("controls.auto")}
          </Badge>
        )}

        {swapEnabled && refImageCount > 0 && (
          <Badge
            variant="outline"
            className={cn(
              "text-[10px] gap-1",
              swapModeActive
                ? "text-emerald-500 border-emerald-500/40"
                : "text-muted-foreground border-border"
            )}
          >
            <Link2 className="h-3 w-3" />
            {swapModeActive
              ? locale === "ar"
                ? `تبديل بالمربعات (${swapMappings.length})${refImageCount > 1 ? ` — ${refImageCount} مراجع` : ""}`
                : `Boxed swap (${swapMappings.length})${refImageCount > 1 ? ` — ${refImageCount} refs` : ""}`
              : locale === "ar"
                ? "المربعات: لا رصد"
                : "Boxes: no detection"}
          </Badge>
        )}

                <Button
          variant={voiceOpen ? "secondary" : "ghost"}
          size="default"
          onClick={() => setVoiceOpen(!voiceOpen)}
          className="bg-cyan-accent/10 hover:bg-cyan-accent/20 text-cyan-accent ring-1 ring-cyan-accent/30"
          disabled={!source || isGenerating || taskRunning}
          title={locale === "ar" ? "وكيل الذكاء — اكتب أو تحدث" : "AI Agent — type or speak"}
        >
          <Mic className="h-4 w-4" />
          <span className="hidden sm:inline">{locale === "ar" ? "وكيل" : "AI Agent"}</span>
        </Button>

<div className="flex-1" />

        <TargetSelector section="studio" />

        <Button
          variant="ghost"
          size="sm"
          className="text-[11px]"
          onClick={() => setProjectSaveOpen(true)}
          disabled={!source}
        >
          <Save className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t("controls.saveProject")}</span>
        </Button>
        <Button variant="ghost" size="sm" className="text-[11px]" disabled title={t("controls.loadProject")}>
          <FolderOpen className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t("controls.loadProject")}</span>
        </Button>
      </div>

      {(isGenerating || taskRunning) && (
        <div className="flex items-center gap-2">
          <Progress value={percent} className="h-1.5 flex-1 bg-muted/60" />
          <span className="text-[10px] font-mono text-cyan-accent w-10 text-end">
            {percent}%
          </span>
        </div>
      )}

      {voiceOpen && source && (
        <div className="flex items-center gap-2 p-2 rounded-md bg-black/30 border border-cyan-accent/20">
          {voiceSupported && (
            <Button variant="ghost" size="sm" onClick={startVoice} disabled={voiceLoading} className="h-9 w-9 p-0 shrink-0" title={locale === "ar" ? "اضغط للتحدث" : "Click to speak"}>
              <Mic className="h-4 w-4 text-cyan-accent" />
            </Button>
          )}
          <input
            value={voiceInput}
            onChange={(e) => setVoiceInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleVoiceAgent(); } }}
            placeholder={locale === "ar" ? "مثال: أريد بدلة زرقاء رسمية..." : "e.g., Put a blue formal suit on this person..."}
            className="flex-1 h-9 text-xs bg-black/40 border border-cyan-accent/30 rounded px-3 text-foreground placeholder:text-muted-foreground"
            disabled={voiceLoading}
          />
          <EnhancePromptButton
            value={voiceInput}
            onEnhanced={setVoiceInput}
            target="edit"
            compact
            disabled={voiceLoading}
            onExecute={(t) => void handleVoiceAgent(t)}
            title={locale === "ar" ? "محسّن الطلب — ضغطة واحدة: يفهم طلبك ويحلله ويعيد صياغته احترافيًا بالإنجليزية دون تغيير المطلوب أو الشخصيات أو الملامح، ويحفظ أي حديث مقتبس حرفيًا بلهجته — وبلا ضغط ينفّذ طلبك كما كتبته حرفيًا" : "Enhance request — rewrites your request professionally without changing it; without a click it runs exactly as you typed"}
          />
          <Button size="sm" onClick={() => void handleVoiceAgent()} disabled={voiceLoading || !voiceInput.trim()} className="h-9 px-3 bg-cyan-accent text-black hover:bg-cyan-accent/90 shrink-0">
            {voiceLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {locale === "ar" ? "نفّذ" : "Apply"}
          </Button>
        </div>
      )}

      {advancedOpen && <AdvancedSettings />}

      {projectSaveOpen && (
        <ProjectSaveDialog
          open={projectSaveOpen}
          onOpenChange={setProjectSaveOpen}
        />
      )}
    </div>
  );
}
