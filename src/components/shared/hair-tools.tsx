"use client";

/**
 * hair-tools.tsx — بطاقة أدوات الشعر والغطاء الموحّدة (طلب المالك
 * 2026-11-28: «نزع غطاء الرأس ولون الشعر وطول الشعر وقصة الشعر في جميع
 * صفحات المشروع» — الأدوات الأربع يجب أن تكون متاحة في كل صفحة تعمل
 * على صورة شخص).
 *
 * المكوّن مكتفٍ ذاتياً: قوائم منسدلة + تشغيل + استقصاء + تنبيه، ويُربط
 * في كل صفحة بخاصيتين فقط:
 *   - imagePath : مسار الصورة الحالية في تلك الصفحة (data/uploads/…)
 *   - onApplied : ماذا يفعل عند نجاح العملية (استبدال الصورة في الصفحة)
 *
 * الأدوات الأربع (كلها عبر /api/images/headwear-hair غير المتزامنة مع
 * قفل الوجوه تلقائياً — الوجوه تبقى مطابقة للأصل حرفياً):
 *   1) نزع غطاء الرأس  → إظهار الشعر الطبيعي + لون اختياري
 *   2) لون الشعر       → تغيير اللون فقط (27 درجة)
 *   3) طول الشعر       → تغيير الطول فقط (7 أطوال)
 *   4) قصة الشعر       → تغيير القصة فقط (12 قصة)
 */

import { useState } from "react";
import { useI18n } from "@/lib/i18n";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Users, Brush, Ruler, Scissors, ScissorsLineDashed } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { HAIR_COLORS } from "@/lib/hair-colors";
import { HAIR_LENGTHS, HAIRSTYLES } from "@/lib/hair-options";

type HairAction = "remove-headwear" | "hair-color" | "hair-length" | "hairstyle";

export type HairToolsProps = {
  /** مسار الصورة المراد تعديلها (data/…) — إن لم توجد تُعطّل الأزرار. */
  imagePath?: string | null;
  /** يُستدعى عند نجاح العملية بالنتيجة الجديدة (url/path/width/height). */
  onApplied?: (r: { url: string; path?: string; width: number; height: number }) => void;
  /** وصف اختياري للصورة المستهدفة — يظهر أسفل العنوان. */
  targetLabel?: string;
};

const POLL_MS = 2000;
const POLL_MAX = 240; // 8 دقائق كحد أقصى لكل عملية

export function HairTools({ imagePath, onApplied, targetLabel }: HairToolsProps) {
  const locale = useI18n((s) => s.locale);
  const { toast } = useToast();
  const isAr = locale === "ar";

  // اختيارات المستخدم — قيمة واحدة للصورة كلها (وفي حوار تبديل الملابس
  // يبقى التحديد لكل مربع على حدة كما هو).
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
              ? `${isAr ? "وجوه مقفلة" : "faces locked"}: ${pd.result.facesRestored}`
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
  const selectCls = "h-8 flex-1 text-[10px] bg-black/30 border border-cyan-accent/30 rounded px-1";
  const btnCls = "w-full h-8 text-[11px] bg-cyan-accent text-black hover:bg-cyan-accent/90";

  return (
    <Card className="studio-panel border-panel-border">
      <CardHeader className="py-2">
        <CardTitle className="text-xs flex items-center gap-2">
          <Scissors className="h-4 w-4" style={{ color: "var(--accent-cyan)" }} />
          {isAr ? "أدوات الشعر والغطاء" : "Hair & Headwear Tools"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {targetLabel && (
          <div className="text-[9px] text-muted-foreground -mt-1">
            {isAr ? "تعمل على" : "Target"}: {targetLabel}
          </div>
        )}

        {/* 1) نزع غطاء الرأس */}
        <div className="space-y-1.5">
          <div className="text-[10px] font-medium flex items-center gap-1.5">
            <Users className="h-3 w-3" style={{ color: "var(--accent-cyan)" }} />
            {isAr ? "نزع غطاء الرأس" : "Remove Headwear"}
          </div>
          <div className="flex items-center gap-2">
            <select value={removeColor} onChange={(e) => setRemoveColor(e.target.value)} className={selectCls} disabled={disabled} aria-label={isAr ? "لون الشعر عند النزع" : "Hair color after removal"}>
              {HAIR_COLORS.map((c) => (
                <option key={c.id} value={c.id}>{c.ar}</option>
              ))}
            </select>
            <div className="h-6 w-6 rounded-full border shrink-0" style={{ background: HAIR_COLORS.find((c) => c.id === removeColor)?.hex || "transparent" }} />
          </div>
          <Button size="sm" onClick={() => void run("remove-headwear", { colorId: removeColor })} disabled={disabled} className={btnCls}>
            {busy === "remove-headwear" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Users className="h-3.5 w-3.5" />}
            {isAr ? "انزع الغطاء وأظهر الشعر" : "Remove & show hair"}
          </Button>
        </div>

        <div className="border-t border-border/60" />

        {/* 2) لون الشعر */}
        <div className="space-y-1.5">
          <div className="text-[10px] font-medium flex items-center gap-1.5">
            <Brush className="h-3 w-3" style={{ color: "var(--accent-cyan)" }} />
            {isAr ? "لون الشعر" : "Hair Color"}
          </div>
          <div className="flex items-center gap-2">
            <select value={colorId} onChange={(e) => setColorId(e.target.value)} className={selectCls} disabled={disabled} aria-label={isAr ? "لون الشعر" : "Hair color"}>
              {HAIR_COLORS.filter((c) => c.id !== "natural").map((c) => (
                <option key={c.id} value={c.id}>{c.ar}</option>
              ))}
            </select>
            <div className="h-6 w-6 rounded-full border shrink-0" style={{ background: HAIR_COLORS.find((c) => c.id === colorId)?.hex || "transparent" }} />
          </div>
          <Button size="sm" onClick={() => void run("hair-color", { colorId })} disabled={disabled} className={btnCls}>
            {busy === "hair-color" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Brush className="h-3.5 w-3.5" />}
            {isAr ? "غيّر لون الشعر" : "Change hair color"}
          </Button>
        </div>

        <div className="border-t border-border/60" />

        {/* 3) طول الشعر */}
        <div className="space-y-1.5">
          <div className="text-[10px] font-medium flex items-center gap-1.5">
            <Ruler className="h-3 w-3" style={{ color: "var(--accent-cyan)" }} />
            {isAr ? "طول الشعر" : "Hair Length"}
          </div>
          <select value={lengthId} onChange={(e) => setLengthId(e.target.value)} className={selectCls} disabled={disabled} aria-label={isAr ? "طول الشعر" : "Hair length"}>
            {HAIR_LENGTHS.map((o) => (
              <option key={o.id} value={o.id}>{o.ar}</option>
            ))}
          </select>
          <Button size="sm" onClick={() => void run("hair-length", { lengthId })} disabled={disabled} className={btnCls}>
            {busy === "hair-length" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Ruler className="h-3.5 w-3.5" />}
            {isAr ? "غيّر طول الشعر" : "Change hair length"}
          </Button>
        </div>

        <div className="border-t border-border/60" />

        {/* 4) قصة الشعر */}
        <div className="space-y-1.5">
          <div className="text-[10px] font-medium flex items-center gap-1.5">
            <ScissorsLineDashed className="h-3 w-3" style={{ color: "var(--accent-cyan)" }} />
            {isAr ? "قصة الشعر" : "Hairstyle"}
          </div>
          <select value={styleId} onChange={(e) => setStyleId(e.target.value)} className={selectCls} disabled={disabled} aria-label={isAr ? "قصة الشعر" : "Hairstyle"}>
            {HAIRSTYLES.map((o) => (
              <option key={o.id} value={o.id}>{o.ar}</option>
            ))}
          </select>
          <Button size="sm" onClick={() => void run("hairstyle", { styleId })} disabled={disabled} className={btnCls}>
            {busy === "hairstyle" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScissorsLineDashed className="h-3.5 w-3.5" />}
            {isAr ? "غيّر قصة الشعر" : "Change hairstyle"}
          </Button>
        </div>

        <div className="text-[9px] text-muted-foreground">
          {isAr
            ? "الأدوات الأربع تعمل على كل الأشخاص في الصورة — الوجوه تبقى مقفلة حرفياً والملابس والخلفية كما هي."
            : "All four tools apply to every person in the photo — faces stay locked, clothes and background unchanged."}
        </div>
      </CardContent>
    </Card>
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
