"use client";

/**
 * hair-tools.tsx — أدوات الشعر والغطاء الموحّدة بصفّ واحد بعرض الشاشة
 * (طلب المالك 2026-11-29: «سطر واحد بعرض الشاشة تحت شريط ملابس مرجع،
 *  وعند وجود أكثر من مرجع سطر واحد تحت كل مرجع للتعديل على شعر وغطاء
 *  كل مرجع منفردًا»).
 *
 * الأدوات الأربع في صف واحد أفقي (قائمة + زر لكل أداة):
 *   1) نزع غطاء الرأس  → إظهار الشعر الطبيعي + لون اختياري
 *   2) لون الشعر       → تغيير اللون فقط (27 درجة)
 *   3) طول الشعر       → تغيير الطول فقط (7 أطوال)
 *   4) قصة الشعر       → تغيير القصة فقط (12 قصة)
 *
 * كلها عبر /api/images/headwear-hair غير المتزامنة مع قفل الوجوه تلقائيًا
 * (الوجوه تبقى مطابقة للأصل حرفيًا). على الشاشات الضيقة يلتف الصفّ لسطرين
 * بلطف (2×2) — وعلى الحاسوب يظهر سطرًا واحدًا كامل العرض.
 */

import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Users, Brush, Ruler, Scissors, ScissorsLineDashed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HAIR_COLORS } from "@/lib/hair-colors";
import { HAIR_LENGTHS, HAIRSTYLES } from "@/lib/hair-options";
import { cn } from "@/lib/utils";

type HairAction = "remove-headwear" | "hair-color" | "hair-length" | "hairstyle";

export type HairToolsProps = {
  /** مسار الصورة المراد تعديلها (data/…) — إن لم توجد تُعطّل الأزرار. */
  imagePath?: string | null;
  /** يُستدعى عند نجاح العملية بالنتيجة الجديدة (url/path/width/height). */
  onApplied?: (r: { url: string; path?: string; width: number; height: number }) => void;
  /** اسم الصورة المستهدفة — يظهر في بطاقة الصف (مثل «المرجع 1» أو «المصدر»). */
  targetLabel?: string;
  /** صورة مصغّرة اختيارارية تظهر في بداية الصف (مصغّرة المرجع). */
  thumbUrl?: string;
  /** إخفاء بطاقة الهدف عند الحاجة (افتراضيًا تظهر). */
  showTitle?: boolean;
};

const POLL_MS = 2000;
const POLL_MAX = 240; // 8 دقائق كحد أقصى لكل عملية

export function HairTools({ imagePath, onApplied, targetLabel, thumbUrl, showTitle = true }: HairToolsProps) {
  const locale = useI18n((s) => s.locale);
  const { toast } = useToast();
  const isAr = locale === "ar";

  // اختيارات المستخدم — قيمة واحدة للصورة كلها (كل صف أدوات مستقل بصورته).
  const [removeColor, setRemoveColor] = useState("natural"); // لون الشعر عند النزع
  const [colorId, setColorId] = useState("black");           // لون الشعر المستقل
  const [lengthId, setLengthId] = useState("shoulder");      // طول الشعر
  const [styleId, setStyleId] = useState("straight");        // قصة الشعر

  const [busy, setBusy] = useState<HairAction | null>(null);

  /** تشغيل عملية غير متزامنة: POST ثم استقصاء /api/task/status حتى done/error. */
  const run = async (action: HairAction, extra: Record<string, unknown>) => {
    if (!imagePath) return;
    setBusy(action);
    try {
      const r0 = await fetch("/api/images/headwear-hair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcePath: imagePath, action, ...extra }),
      });
      const d0 = await r0.json().catch(() => null);
      if (!r0.ok || !d0?.taskId) {
        toast({ title: "Error", description: d0?.error || d0?.message || (isAr ? "فشل بدء المهمة" : "Failed to start"), variant: "destructive" });
        return;
      }
      for (let i = 0; i < POLL_MAX; i++) {
        await new Promise((res) => setTimeout(res, POLL_MS));
        const pr = await fetch(`/api/task/status?id=${d0.taskId}`);
        const pd = await pr.json().catch(() => null);
        if (pd?.status === "done" && pd.result) {
          onApplied?.({ url: pd.result.url, path: pd.result.path, width: pd.result.width, height: pd.result.height });
          toast({
            title: isAr ? SUCCESS_AR[action] : SUCCESS_EN[action],
            description: pd.result.facesRestored
              ? `${isAr ? "وجوه مقفلة" : "faces locked"}: ${pd.result.facesRestored}${targetLabel ? ` — ${targetLabel}` : ""}`
              : undefined,
          });
          return;
        }
        if (pd?.status === "error") {
          toast({ title: "Error", description: pd.error || (isAr ? "فشل" : "Failed"), variant: "destructive" });
          return;
        }
      }
      toast({ title: isAr ? "تجاوز المهلة" : "Timeout", variant: "destructive" });
    } catch {
      toast({ title: "Error", description: isAr ? "فشل الاتصال بالخادم" : "Connection failed", variant: "destructive" });
    } finally {
      setBusy(null);
    }
  };

  const disabled = !imagePath || busy !== null;
  const selectCls = "h-7 min-w-0 flex-1 text-[10px] bg-black/30 border border-cyan-accent/25 rounded px-1 hover:border-cyan-accent/50";
  const btnCls = "h-7 px-2 text-[10px] bg-cyan-accent text-black hover:bg-cyan-accent/90 shrink-0 gap-1";

  return (
    <div
      className={cn(
        "studio-panel w-full px-2.5 py-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5",
        !imagePath && "opacity-60"
      )}
      data-image-path={imagePath || undefined}
    >
      {/* بطاقة الهدف في بداية الصف: مصغّرة + اسم */}
      {showTitle && (
        <div className="flex items-center gap-1.5 shrink-0 min-w-0">
          {thumbUrl ? (
            <img src={thumbUrl} alt={targetLabel || "target"} className="h-9 w-9 rounded-md object-cover ring-1 ring-cyan-accent/40 shrink-0" draggable={false} />
          ) : (
            <span className="h-9 w-9 rounded-md bg-cyan-accent/10 ring-1 ring-cyan-accent/30 flex items-center justify-center shrink-0">
              <Scissors className="h-4 w-4" style={{ color: "var(--accent-cyan)" }} />
            </span>
          )}
          <div className="flex flex-col min-w-0">
            <span className="text-[11px] font-semibold text-cyan-accent truncate">
              {targetLabel || (isAr ? "أدوات الشعر والغطاء" : "Hair & Headwear")}
            </span>
            <span className="text-[8px] text-muted-foreground leading-none">
              {isAr ? "نزع الغطاء · اللون · الطول · القصة" : "remove · color · length · style"}
            </span>
          </div>
        </div>
      )}

      {/* الأدوات الأربع في صف واحد — تلتف 2×2 على الشاشات الضيقة فقط */}
      <div className="flex-1 min-w-[300px] grid grid-cols-2 md:grid-cols-4 gap-x-2 gap-y-1.5">
        {/* 1) نزع غطاء الرأس */}
        <div className="flex items-center gap-1 min-w-0">
          <select value={removeColor} onChange={(e) => setRemoveColor(e.target.value)} className={selectCls} disabled={disabled}
            title={isAr ? "لون الشعر عند النزع" : "Hair color after removal"}
            aria-label={isAr ? "لون الشعر عند النزع" : "Hair color after removal"}>
            {HAIR_COLORS.map((c) => (
              <option key={c.id} value={c.id}>{c.ar}</option>
            ))}
          </select>
          <span className="h-4 w-4 rounded-full border shrink-0" style={{ background: HAIR_COLORS.find((c) => c.id === removeColor)?.hex || "transparent" }} />
          <Button size="sm" onClick={() => void run("remove-headwear", { colorId: removeColor })} disabled={disabled} className={btnCls}
            title={isAr ? "انزع الغطاء وأظهر الشعر الطبيعي" : "Remove headwear & show natural hair"}>
            {busy === "remove-headwear" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Users className="h-3 w-3" />}
            {isAr ? "نزع الغطاء" : "Remove"}
          </Button>
        </div>

        {/* 2) لون الشعر */}
        <div className="flex items-center gap-1 min-w-0">
          <select value={colorId} onChange={(e) => setColorId(e.target.value)} className={selectCls} disabled={disabled}
            title={isAr ? "لون الشعر" : "Hair color"} aria-label={isAr ? "لون الشعر" : "Hair color"}>
            {HAIR_COLORS.filter((c) => c.id !== "natural").map((c) => (
              <option key={c.id} value={c.id}>{c.ar}</option>
            ))}
          </select>
          <span className="h-4 w-4 rounded-full border shrink-0" style={{ background: HAIR_COLORS.find((c) => c.id === colorId)?.hex || "transparent" }} />
          <Button size="sm" onClick={() => void run("hair-color", { colorId })} disabled={disabled} className={btnCls}
            title={isAr ? "تغيير لون الشعر فقط" : "Change hair color only"}>
            {busy === "hair-color" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Brush className="h-3 w-3" />}
            {isAr ? "غيّر اللون" : "Color"}
          </Button>
        </div>

        {/* 3) طول الشعر */}
        <div className="flex items-center gap-1 min-w-0">
          <select value={lengthId} onChange={(e) => setLengthId(e.target.value)} className={selectCls} disabled={disabled}
            title={isAr ? "طول الشعر" : "Hair length"} aria-label={isAr ? "طول الشعر" : "Hair length"}>
            {HAIR_LENGTHS.map((o) => (
              <option key={o.id} value={o.id}>{o.ar}</option>
            ))}
          </select>
          <Button size="sm" onClick={() => void run("hair-length", { lengthId })} disabled={disabled} className={btnCls}
            title={isAr ? "تغيير طول الشعر فقط" : "Change hair length only"}>
            {busy === "hair-length" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Ruler className="h-3 w-3" />}
            {isAr ? "غيّر الطول" : "Length"}
          </Button>
        </div>

        {/* 4) قصة الشعر */}
        <div className="flex items-center gap-1 min-w-0">
          <select value={styleId} onChange={(e) => setStyleId(e.target.value)} className={selectCls} disabled={disabled}
            title={isAr ? "قصة الشعر" : "Hairstyle"} aria-label={isAr ? "قصة الشعر" : "Hairstyle"}>
            {HAIRSTYLES.map((o) => (
              <option key={o.id} value={o.id}>{o.ar}</option>
            ))}
          </select>
          <Button size="sm" onClick={() => void run("hairstyle", { styleId })} disabled={disabled} className={btnCls}
            title={isAr ? "تغيير قصة الشعر فقط" : "Change hairstyle only"}>
            {busy === "hairstyle" ? <Loader2 className="h-3 w-3 animate-spin" /> : <ScissorsLineDashed className="h-3 w-3" />}
            {isAr ? "غيّر القصة" : "Style"}
          </Button>
        </div>
      </div>

      {imagePath && (
        <span className="text-[8px] text-muted-foreground shrink-0 hidden lg:block">
          {isAr ? "الوجوه مقفلة حرفيًا" : "faces stay locked"}
        </span>
      )}
    </div>
  );
}

const SUCCESS_AR: Record<HairAction, string> = {
  "remove-headwear": "تم نزع غطاء الرأس",
  "hair-color": "تم تغيير لون الشعر",
  "hair-length": "تم تغيير طول الشعر",
  "hairstyle": "تم تغيير قصة الشعر",
};

const SUCCESS_EN: Record<HairAction, string> = {
  "remove-headwear": "Headwear Removed",
  "hair-color": "Hair Color Changed",
  "hair-length": "Hair Length Changed",
  "hairstyle": "Hairstyle Changed",
};
