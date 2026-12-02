"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronDown, Scissors, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useHeadwearStore } from "@/stores/headwear-store";
import { HAIR_COLORS, HAIR_COLOR_NATURAL_ID } from "@/lib/hair-colors";
import { cn } from "@/lib/utils";

/**
 * HeadwearConfirmBanner — شريط قرار غطاء الرأس (إعادة تصميم 2026-11-17
 * بطلب المالك: «الرسالة تظهر بطول شاشة المشروع — أريدها مستطيلًا فوق
 * شاشة المشروع مميزًا واحترافيًا مع رسوم توضيحية 3D: صورة بغطاء رأس
 * وصورة بشعر»).
 *
 * بدل النافذة المنبثقة المركزية: شريط مستطيل ثابت يطفو فوق شاشة
 * المشروع مباشرة (تحت الرأس بقليل) — لا يحجب العمل ولا يغطي الشاشة،
 * فيه رسمان 3D (رأس بغطاء ← رأس بشعر) + سؤال + ثلاثة أزرار قرار.
 * يخدم كل الخدمات التوليدية عبر useHeadwearStore (نفس الواجهة السابقة).
 *
 * ميزة لون الشعر (طلب المالك 2026-11-18): عند الضغط على «نزعه وإظهار
 * الشعر» يتوسّع الشريط ويعرض لكل مربع متأثر قائمة منسدلة بكل درجات
 * ألوان الشعر (مربع 1 أسود، مربع 2 بني، مربع 3 أحمر…الخ) مع دائرة
 * معاينة للون، وزر تأكيد ينفّذ النزع بالدرجات المختارة.
 *
 * معاينة التصميم بدون عملية حقيقية: افتح الاستوديو مع #headwear-demo.
 */

/* ── الرسوم التوضيحية 3D (SVG بتدرجات وظلال — بلا صور خارجية) ── */

/** رأس بغطاء كامل (حجاب أخضر زمردي بتدرج ثلاثي الأبعاد). */
function HeadCovered3D() {
  return (
    <svg viewBox="0 0 56 64" className="h-full w-full" aria-hidden="true">
      <defs>
        <linearGradient id="hwc-fab" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#5eead4" />
          <stop offset="45%" stopColor="#10b981" />
          <stop offset="100%" stopColor="#065f46" />
        </linearGradient>
        <radialGradient id="hwc-face" cx="35%" cy="28%" r="90%">
          <stop offset="0%" stopColor="#ffdfbd" />
          <stop offset="55%" stopColor="#eeb08c" />
          <stop offset="100%" stopColor="#c98d64" />
        </radialGradient>
        <filter id="hwc-sh" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="1.5" stdDeviation="1.5" floodColor="#000000" floodOpacity="0.35" />
        </filter>
      </defs>
      <ellipse cx="28" cy="60.5" rx="16" ry="2.6" fill="#000000" opacity="0.35" />
      <g filter="url(#hwc-sh)">
        <path
          d="M28 3.5 C15.5 3.5 8 14.5 8 27.5 C8 37.5 10.8 47.5 16.2 55.2 C19 59.2 23.6 61 28 61 C32.4 61 37 59.2 39.8 55.2 C45.2 47.5 48 37.5 48 27.5 C48 14.5 40.5 3.5 28 3.5 Z"
          fill="url(#hwc-fab)"
        />
        <path
          d="M28 3.5 C40.5 3.5 48 14.5 48 27.5 C48 37.5 45.2 47.5 39.8 55.2 C37 59.2 32.4 61 28 61 Z"
          fill="#000000"
          opacity="0.16"
        />
        <ellipse cx="20.5" cy="13.5" rx="8.5" ry="5" fill="#ffffff" opacity="0.25" transform="rotate(-24 20.5 13.5)" />
        <ellipse cx="28" cy="30" rx="12" ry="14" fill="url(#hwc-face)" />
        <ellipse cx="28" cy="30" rx="12" ry="14" fill="none" stroke="#7a3d1f" strokeOpacity="0.25" strokeWidth="1.4" />
        <ellipse cx="23.5" cy="29.5" rx="1.6" ry="2.1" fill="#4a2c17" opacity="0.8" />
        <ellipse cx="32.5" cy="29.5" rx="1.6" ry="2.1" fill="#4a2c17" opacity="0.8" />
        <path d="M25.5 37.5 C26.8 38.8 29.2 38.8 30.5 37.5" stroke="#a5593a" strokeWidth="1.1" strokeLinecap="round" fill="none" opacity="0.85" />
      </g>
    </svg>
  );
}

/** الرأس نفسه بشعر منسدل — يقبل تدرج لون الشعر حسب الدرجة المختارة. */
function HeadHair3D({ hairColor }: { hairColor?: string }) {
  const hair = hairColor || "#9a6236";
  const uid = useMemo(() => `hwh-${Math.random().toString(36).slice(2, 8)}`, []);
  return (
    <svg viewBox="0 0 56 64" className="h-full w-full" aria-hidden="true">
      <defs>
        <linearGradient id={`${uid}-hair`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={hair} />
          <stop offset="50%" stopColor={hair} />
          <stop offset="100%" stopColor={hair} stopOpacity="0.45" />
        </linearGradient>
        <radialGradient id={`${uid}-face`} cx="35%" cy="28%" r="90%">
          <stop offset="0%" stopColor="#ffdfbd" />
          <stop offset="55%" stopColor="#eeb08c" />
          <stop offset="100%" stopColor="#c98d64" />
        </radialGradient>
        <filter id={`${uid}-sh`} x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="1.5" stdDeviation="1.5" floodColor="#000000" floodOpacity="0.35" />
        </filter>
      </defs>
      <ellipse cx="28" cy="60.5" rx="16" ry="2.6" fill="#000000" opacity="0.35" />
      <g filter={`url(#${uid}-sh)`}>
        <path
          d="M28 3.5 C15 3.5 7.5 14 7.5 27 C7.5 36.5 9.5 46 13.5 54 C15.5 58 19.5 60 22.5 58.8 C21 52.5 20.6 46.5 21.3 41 L34.7 41 C35.4 46.5 35 52.5 33.5 58.8 C36.5 60 40.5 58 42.5 54 C46.5 46 48.5 36.5 48.5 27 C48.5 14 41 3.5 28 3.5 Z"
          fill={`url(#${uid}-hair)`}
        />
        <ellipse cx="28" cy="30" rx="12" ry="14" fill={`url(#${uid}-face)`} />
        <ellipse cx="28" cy="30" rx="12" ry="14" fill="none" stroke="#7a3d1f" strokeOpacity="0.22" strokeWidth="1.4" />
        <path d="M15.8 27 C16.5 16.5 39.5 16.5 40.2 27 C36.5 20.5 19.5 20.5 15.8 27 Z" fill={`url(#${uid}-hair)`} />
        <path d="M15.8 26 C14.2 33 15 40 18 46.5 L21.5 44 C18.8 38.5 18.2 32 18.6 26.5 Z" fill={`url(#${uid}-hair)`} />
        <path d="M40.2 26 C41.8 33 41 40 38 46.5 L34.5 44 C37.2 38.5 37.8 32 37.4 26.5 Z" fill={`url(#${uid}-hair)`} />
        <ellipse cx="20" cy="11.5" rx="8" ry="4.5" fill="#ffffff" opacity="0.22" transform="rotate(-22 20 11.5)" />
        <ellipse cx="23.5" cy="30" rx="1.6" ry="2.1" fill="#4a2c17" opacity="0.8" />
        <ellipse cx="32.5" cy="30" rx="1.6" ry="2.1" fill="#4a2c17" opacity="0.8" />
        <path d="M25.5 38 C26.8 39.3 29.2 39.3 30.5 38" stroke="#a5593a" strokeWidth="1.1" strokeLinecap="round" fill="none" opacity="0.85" />
      </g>
    </svg>
  );
}

/** بطاقة رسم صغيرة بإطار وزجاجية — مع إبرة خضراء للنتيجة (بشعر). */
function FigureCard({ label, highlight, children }: { label: string; highlight?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-1 rounded-xl border px-2 pt-2 pb-1.5",
        highlight
          ? "border-emerald-400/50 bg-emerald-500/10 shadow-[0_0_20px_-4px_rgba(16,185,129,0.55)]"
          : "border-white/10 bg-white/5"
      )}
    >
      <div className="h-[62px] w-[54px]">{children}</div>
      <span className={cn("text-[9.5px] font-bold whitespace-nowrap", highlight ? "text-emerald-300" : "text-muted-foreground")}>
        {label}
      </span>
    </div>
  );
}

export function HeadwearConfirmDialog() {
  const pending = useHeadwearStore((s) => s.pending);
  const answer = useHeadwearStore((s) => s.answer);
  const answerRemovalWithColors = useHeadwearStore((s) => s.answerRemovalWithColors);
  const locale = useI18n((s) => s.locale);
  const isAr = locale === "ar";

  /* حالة توسيع منتقي لون الشعر بعد اختيار «نزعه وإظهار الشعر» */
  const [picking, setPicking] = useState(false);
  /* لكل مربع: الدرجة المختارة (افتراضي: طبيعي) */
  const [colors, setColors] = useState<Record<number, string>>({});
  /* إغلاق المنتقي عند تغيّر السؤال المعلق */
  useEffect(() => { setPicking(false); setColors({}); }, [pending?.questionAr, pending?.questionEn]);

  /* معاينة التصميم بلا عملية حقيقية: أي فتح للاستوديو مع #headwear-demo
   * يعرض الشريط بعينة سؤال — أداة فحص للمالك لا تمس التدفق الطبيعي. */
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash === "#headwear-demo") {
      void useHeadwearStore.getState().ask({
        questionAr:
          "رصدنا غطاء رأس في صورة المصدر وصورة المرجع بلا غطاء — عند التوليد، هل تُبقي غطاء الرأس كما هو أم نزعوه ونُظهر الشعر الطبيعي؟",
        questionEn:
          "A head cover was detected in the source while the reference has none — keep the head cover in the result, or remove it and reveal natural hair?",
        persons: [
          { sourceIndex: 0, labelAr: "المربع رقم 1", labelEn: "box 1" },
          { sourceIndex: 1, labelAr: "المربع رقم 2", labelEn: "box 2" },
        ],
      });
    }
  }, []);

  if (!pending) return null;

  const persons = pending.persons ?? [];
  const startPicking = () => {
    if (persons.length) {
      setPicking(true);
    } else {
      answer(false); // الخدمات الأخرى: سلوك النزع المباشر كما كان
    }
  };
  const confirmColors = () => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(colors)) {
      if (v && v !== HAIR_COLOR_NATURAL_ID) out[k] = v;
    }
    answerRemovalWithColors(out);
  };

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      role="alertdialog"
      aria-label={isAr ? "قرار غطاء الرأس" : "Headwear decision"}
      className="pointer-events-none fixed inset-x-0 top-[64px] z-[70] flex justify-center px-3"
    >
      <div className="pointer-events-auto w-full max-w-[680px] animate-in fade-in slide-in-from-top-4 overflow-hidden rounded-2xl border border-amber-300/40 bg-gradient-to-br from-amber-950/95 via-background/95 to-background/98 shadow-[0_18px_60px_-12px_rgba(0,0,0,0.8)] ring-1 ring-white/5 backdrop-blur-xl duration-300">
        {/* شريط لوني علوي مميز */}
        <div className="h-1 w-full bg-gradient-to-l from-emerald-400 via-amber-400 to-fuchsia-500" />
        <div className="flex flex-col items-stretch gap-3 p-3 sm:flex-row sm:items-center sm:p-4">
          {/* الرسوم 3D: بغطاء ← بشعر (بدرجة اللون المختارة لأول مربع) */}
          <div className="flex items-center justify-center gap-1.5 shrink-0">
            <FigureCard label={isAr ? "بغطاء رأس" : "Covered"}>
              <HeadCovered3D />
            </FigureCard>
            <ArrowLeft className="h-4 w-4 shrink-0 text-amber-300/80" />
            <FigureCard label={isAr ? "بشعر طبيعي" : "Hair"} highlight>
              <HeadHair3D hairColor={persons.length ? HAIR_COLORS.find((c) => c.id === colors[persons[0].sourceIndex])?.hex : undefined} />
            </FigureCard>
          </div>

          {/* النص */}
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-amber-100">
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-amber-400/15 ring-1 ring-amber-300/40">
                <Scissors className="h-3 w-3 text-amber-300" />
              </span>
              {isAr
                ? picking ? "اختر لون الشعر لكل مربع" : "غطاء الرأس — يلزم قرارك"
                : picking ? "Pick a hair color per box" : "Head cover — your decision needed"}
            </h3>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground line-clamp-3">
              {picking
                ? isAr
                  ? "اختر درجة الشعر لكل مربع سيُزال غطاؤه — «اللون الطبيعي» يترك النموذج يختار اللون المناسب للشخص. الملابس واللون يتحققان في كل النتائج مع بقاء التنويع الطبيعي بينها."
                  : "Pick a hair shade per box whose cover will be removed — “natural” lets the model choose a matching shade. Clothing and color are enforced on EVERY result while natural variation remains."
                : isAr ? pending.questionAr : pending.questionEn}
            </p>
          </div>

          {/* أزرار القرار */}
          {!picking && (
            <div className="flex shrink-0 flex-row gap-1.5 sm:flex-col sm:justify-center">
              <Button
                onClick={() => answer(true)}
                className="h-8 flex-1 bg-emerald-600 px-3 text-xs hover:bg-emerald-500 sm:flex-none"
                title={isAr ? "إبقاء الغطاء كما هو" : "Keep the head cover"}
              >
                {isAr ? "الاحتفاظ بالغطاء" : "Keep cover"}
              </Button>
              <Button
                onClick={startPicking}
                variant="outline"
                className="h-8 flex-1 border-amber-500/60 px-3 text-xs text-amber-300 hover:bg-amber-500/10 sm:flex-none"
                title={isAr ? "نزع الغطاء وإظهار الشعر — مع اختيار لون الشعر لكل مربع" : "Remove the cover and reveal hair — pick a color per box"}
              >
                {isAr ? "نزعه وإظهار الشعر" : "Remove & show hair"}
              </Button>
              <Button
                onClick={() => answer(null)}
                variant="ghost"
                className="h-7 flex-1 px-3 text-[11px] text-muted-foreground sm:flex-none"
                title={isAr ? "إيقاف العملية نهائيًا" : "Cancel the operation"}
              >
                {isAr ? "إلغاء" : "Cancel"}
              </Button>
            </div>
          )}
        </div>

        {/* منتقي لون الشعر لكل مربع (يظهر بعد اختيار النزع) */}
        {picking && (
          <div className="border-t border-white/10 bg-black/25 px-3 py-3 sm:px-4">
            <div className="grid gap-2 sm:grid-cols-2">
              {persons.map((p) => {
                const chosen = colors[p.sourceIndex] ?? HAIR_COLOR_NATURAL_ID;
                const chosenColor = HAIR_COLORS.find((c) => c.id === chosen);
                return (
                  <div key={p.sourceIndex} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-2.5 py-2">
                    <span
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-amber-400/15 text-[11px] font-bold text-amber-200 ring-1 ring-amber-300/40"
                      title={isAr ? `المربع رقم ${p.sourceIndex + 1}` : `Box ${p.sourceIndex + 1}`}
                    >
                      {p.sourceIndex + 1}
                    </span>
                    <span className="shrink-0 text-[11.5px] font-semibold text-foreground/90">
                      {isAr ? p.labelAr : p.labelEn}
                    </span>
                    <div className="relative flex-1">
                      <span
                        className="pointer-events-none absolute left-2 top-1/2 z-10 h-4 w-4 -translate-y-1/2 rounded-full ring-1 ring-white/40"
                        style={{ background: chosenColor?.hex || "linear-gradient(135deg,#b98a5e,#4e2c12)" }}
                        aria-hidden="true"
                      />
                      <select
                        value={chosen}
                        onChange={(e) => setColors((c) => ({ ...c, [p.sourceIndex]: e.target.value }))}
                        className="h-8 w-full appearance-none rounded-lg border border-white/15 bg-background/80 pl-8 pr-7 text-[12px] text-foreground outline-none focus:ring-2 focus:ring-amber-400/50"
                        aria-label={isAr ? `لون شعر ${p.labelAr}` : `Hair color for ${p.labelEn}`}
                      >
                        {HAIR_COLORS.map((c) => (
                          <option key={c.id} value={c.id}>
                            {isAr ? c.ar : c.en}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 flex items-center justify-end gap-1.5">
              <Button
                onClick={() => setPicking(false)}
                variant="ghost"
                size="sm"
                className="h-8 px-3 text-[11px] text-muted-foreground"
              >
                <X className="h-3.5 w-3.5" />
                {isAr ? "رجوع" : "Back"}
              </Button>
              <Button
                onClick={confirmColors}
                className="h-8 bg-emerald-600 px-4 text-xs hover:bg-emerald-500"
                title={isAr ? "نزع الغطاء وإظهار الشعر بالدرجات المختارة" : "Remove cover and reveal hair with chosen shades"}
              >
                {isAr ? "تأكيد وإظهار الشعر" : "Confirm & reveal hair"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
