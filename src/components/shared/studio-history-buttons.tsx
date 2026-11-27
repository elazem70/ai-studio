"use client";

/**
 * StudioHistoryButtons — زرا «الرجوع/التقدم» الظاهران تحت مربعات استوديو
 * تبديل الملابس (طلب 2026-11-12: أزرار التراجع والتقدم تحت المربعات الثلاثة).
 *
 * مثبتان عائمَين أسفل اللوحة (sticky bottom) — بعد أن أصبحت المربعات أطول
 * من الشاشة (630px) كانت الأزرار تدفع تحت خط الرؤية فظنها المستخدم مختفية
 * (شكوى 2026-11-12) — الآن تبقى مرئية دومًا أثناء تمرير الصفحة.
 *
 * نفس بروتوكول StudioHeader تمامًا: undo/redo على قسم "studio" مع لقطة
 * الحالة الحالية (getStudioSnapshot) ثم بث حدث "undo-redo" الذي تستمع له
 * الصفحة الرئيسة فتستعيد اللقطة عبر restoreStudioSnapshot.
 * المربعات الثلاثة (المصدر/الملابس/النتائج) تتشارك نفس سجل الاستوديو.
 */

import { useUndoRedoStore } from "@/stores/undo-redo-store";
import { getStudioSnapshot } from "@/stores/image-store";
import { Button } from "@/components/ui/button";
import { Undo2, Redo2 } from "lucide-react";

const STUDIO_SECTION = "studio";

export function StudioHistoryButtons({ className = "" }: { className?: string }) {
  const undo = useUndoRedoStore((s) => s.undo);
  const redo = useUndoRedoStore((s) => s.redo);
  const canUndo = useUndoRedoStore((s) => s.canUndo);
  const canRedo = useUndoRedoStore((s) => s.canRedo);
  const undoable = canUndo(STUDIO_SECTION);
  const redoable = canRedo(STUDIO_SECTION);

  const fire = (action: "undo" | "redo") => {
    const entry =
      action === "undo"
        ? undo(STUDIO_SECTION, getStudioSnapshot())
        : redo(STUDIO_SECTION, getStudioSnapshot());
    if (entry && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("undo-redo", {
          detail: { section: STUDIO_SECTION, action, entry },
        })
      );
    }
  };

  return (
    <div
      className={`sticky bottom-2 z-40 flex items-center gap-1.5 rounded-lg border border-panel-border bg-background/95 px-2 py-1 shadow-lg backdrop-blur-sm ${className}`}
    >
      <Button
        size="sm"
        variant="outline"
        className="h-8 px-3 gap-1.5"
        disabled={!undoable}
        onClick={() => fire("undo")}
        title="الرجوع خطوة للخلف"
        aria-label="الرجوع"
      >
        <Undo2 className="h-4 w-4" />
        <span>رجوع</span>
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-8 px-3 gap-1.5"
        disabled={!redoable}
        onClick={() => fire("redo")}
        title="التقدم خطوة للأمام"
        aria-label="التقدم"
      >
        <Redo2 className="h-4 w-4" />
        <span>تقدم</span>
      </Button>
    </div>
  );
}

export default StudioHistoryButtons;
