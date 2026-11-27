"use client";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useHeadwearStore } from "@/stores/headwear-store";

/**
 * HeadwearConfirmDialog — نافذة السؤال داخل المشروع (ليست من الويب/المتصفح)
 * عند رصد غطاء رأس يحتاج قرارًا قبل التوليد. تُعرض مرة واحدة في جذر
 * الاستوديو وتخدم كل الخدمات التوليدية عبر useHeadwearStore.
 */
export function HeadwearConfirmDialog() {
  const pending = useHeadwearStore((s) => s.pending);
  const answer = useHeadwearStore((s) => s.answer);
  const locale = useI18n((s) => s.locale);
  const isAr = locale === "ar";

  return (
    <Dialog open={!!pending} onOpenChange={(o) => { if (!o) answer(null); }}>
      <DialogContent className="max-w-md" dir={isAr ? "rtl" : "ltr"}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <span className="text-lg">🧕</span>
            {isAr ? "غطاء الرأس — يلزم قرارك" : "Head cover — your decision needed"}
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed pt-1">
            {pending ? (isAr ? pending.questionAr : pending.questionEn) : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-row gap-2 justify-start">
          <Button
            onClick={() => answer(true)}
            className="bg-emerald-600 hover:bg-emerald-500 text-white"
          >
            {isAr ? "نعم — الاحتفاظ بغطاء الرأس" : "Yes — keep the head cover"}
          </Button>
          <Button
            onClick={() => answer(false)}
            variant="outline"
            className="border-amber-500/60 text-amber-600 hover:bg-amber-500/10"
          >
            {isAr ? "لا — إزالته وإظهار الشعر" : "No — remove it and reveal hair"}
          </Button>
          <Button onClick={() => answer(null)} variant="ghost" className="text-muted-foreground">
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
