"use client";

/**
 * BoxHistoryButtons — زرا «الرجوع/التقدم» تحت كل مربع (نفس نظام صفحة إضافة المحتوى):
 * الرجوع يعيد الحالة السابقة للمربع والتقدم يعيدها من جديد.
 */

import { Button } from "@/components/ui/button";
import { Undo2, Redo2 } from "lucide-react";

export function BoxHistoryButtons({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  className = "",
}: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <Button
        size="sm"
        variant="outline"
        className="h-7 w-7 p-0"
        disabled={!canUndo}
        onClick={onUndo}
        title="الرجوع خطوة"
        aria-label="الرجوع"
      >
        <Undo2 className="h-3.5 w-3.5" />
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-7 w-7 p-0"
        disabled={!canRedo}
        onClick={onRedo}
        title="التقدم خطوة"
        aria-label="التقدم"
      >
        <Redo2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
