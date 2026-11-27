"use client";

/**
 * EnhancePromptButton — زر «تحسين الطلب» المشترك لكل وكلاء المشروع
 * (كتابة أو صوت — يكفي أن يكون النص في الحقل).
 *
 * الضغط عليه يعيد صياغة الطلب في الحقل نفسه:
 *   - للوكلاء التوليديين: برومبت احترافي بالإنجليزية.
 *   - لوكلاء الحوار: صياغة عربية أوضح (يبقى الرد بلهجة المستخدم).
 * الشروط: لا يغيّر المطلوب أبدًا + يحفظ أي حديث/نص مطلوب حرفيًا بلغته ولهجته.
 *
 * وضع التنفيذ الفوري: عند تمرير onExecute يصبح الزر «تحسين ثم نفّذ الآن» —
 * ضغطة واحدة تُظهر التعديل على نص الطلب (يستبدل الحقل بالصياغة المحسّنة +
 * معاينة في الإشعار) ثم تبدأ التنفيذ مباشرة، وبلا ضغط لا يحدث شيء.
 */

import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Loader2, WandSparkles } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export type EnhanceTarget = "image" | "video" | "edit" | "background" | "garment" | "chat";

interface Props {
  value: string;                    // النص الحالي في الحقل
  onEnhanced: (text: string) => void;
  target?: EnhanceTarget;
  disabled?: boolean;
  compact?: boolean;                // أيقونة فقط — لحقول الدردشة الضيقة
  label?: string;                   // نص الزر الافتراضي «تحسين الطلب»
  title?: string;                   // تلميح native عند التحويم — يتفوق على label إن وُجد
  className?: string;
  size?: "sm" | "default";
  /** وضع التنفيذ الفوري: يستدعى بعد نجاح التحسين بالنص المحسّن — تبدأ الواجهة تنفيذ الطلب مباشرة */
  onExecute?: (enhanced: string) => void;
}

export function EnhancePromptButton({
  value,
  onEnhanced,
  target = "image",
  disabled,
  compact,
  label = "تحسين الطلب",
  title,
  className,
  size = "sm",
  onExecute,
}: Props) {
  const [busy, setBusy] = useState(false);
  const isEmpty = !value.trim();

  const enhance = useCallback(async () => {
    const prompt = value.trim();
    if (!prompt || busy || disabled) return;
    setBusy(true);
    try {
      const r = await fetch("/api/prompt/enhance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, target }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.ok) throw new Error(d?.error ?? "تعذر تحسين الطلب — أعد المحاولة");
      const enhanced = String(d.enhanced);
      // التعديل يظهر على نص الطلب: الحقل يستبدل فورًا بالصياغة المحسّنة (مرئي للمستخدم)
      onEnhanced(enhanced);
      const preview = enhanced.length > 220 ? `${enhanced.slice(0, 220)}…` : enhanced;
      if (onExecute) {
        // وضع «تحسين ثم نفّذ الآن» — التنفيذ بالنص المحسّن مباشرة (لا يعتمد على حالة الحقل)
        // مع مهلة قصيرة ليُرى التعديل على نص الطلب في الحقل قبل انطلاق التنفيذ
        toast.success("تم التحسين — بدأ تنفيذ الطلب الآن ✓", { description: preview });
        window.setTimeout(() => onExecute(enhanced), 600);
      } else {
        toast.success("تم تحسين الطلب — ظهرت الصياغة المحسّنة في الحقل — راجعه ثم أرسل ✓", { description: preview });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر تحسين الطلب — أعد المحاولة");
    } finally {
      setBusy(false);
    }
  }, [value, busy, disabled, target, onEnhanced, onExecute]);

  if (compact) {
    return (
      <Button
        type="button"
        size="icon"
        variant="outline"
        onClick={enhance}
        disabled={disabled || busy || isEmpty}
        title={title ?? label}
        aria-label={title ?? label}
        className={cn("shrink-0 rounded-full border-cyan-accent/40 text-cyan-accent hover:bg-cyan-accent/10 hover:text-cyan-accent", className)}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <WandSparkles className="h-4 w-4" />}
      </Button>
    );
  }

  return (
    <Button
      type="button"
      size={size}
      variant="outline"
      onClick={enhance}
      disabled={disabled || busy || isEmpty}
      className={cn("shrink-0 h-7 text-[10px] border-cyan-accent/40 text-cyan-accent hover:bg-cyan-accent/10 hover:text-cyan-accent gap-1 px-2", className)}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <WandSparkles className="h-3 w-3" />}
      {busy ? "جارٍ التحسين…" : label}
    </Button>
  );
}
