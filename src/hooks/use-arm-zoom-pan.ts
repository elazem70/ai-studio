"use client";

/**
 * useArmZoomPan — سلوك الزوم المعمّد (نظام ZoomBox) للمربعات ذات الطبقات التفاعلية
 * (مثل مربع المصدر في أدوات الصور مع طبقات القص/الفرشاة):
 *
 *  - الزوم بعجلة الماوس معطّل افتراضيًا حتى لا تخطف العجلة تمرير الصفحة —
 *    نقرة واحدة على الصورة تفعّل «وضع التكبير»، وبعدها:
 *      · عجلة الماوس تكبّر/تصغّر هذه الصورة فقط.
 *      · مسك الصورة بالماوس وسحبها لأعلى/أسفل/ليسار/يمين لتحريكها.
 *      · نقرة أخرى أو Esc أو نقر خارجه ينهي الوضع ويعيد الحجم الطبيعي 100%.
 *  - أزرار التكبير/التصغير/إعادة الضبط تعمل في أي وقت (نفس ZoomBox).
 *  - عندما `enabled = false` (مثلاً أثناء وضع القص أو الفرشاة) تُعطَّل كل التفاعلات
 *    حتى لا تتعارض مع الطبقات، ويُجبر الزوم على 100%.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

const CLICK_MOVE_PX = 6; // أقل من هذا = نقرة، وأكثر = سحب

const isInteractiveTarget = (target: EventTarget | null) =>
  !!(target instanceof HTMLElement &&
    target.closest("button, a, [role='button'], input, textarea, select, [data-zoom-ignore]"));

export function useArmZoomPan(params: {
  containerRef: RefObject<HTMLDivElement | null>;
  /** false = أوقف الالتقاط كليًا (وضع القص/الفرشاة) وأعد الزوم لـ100% */
  enabled: boolean;
  zoom: number;
  setZoom: (updater: number | ((z: number) => number)) => void;
  minZoom?: number;
  maxZoom?: number;
}) {
  const { containerRef, enabled, zoom, setZoom, minZoom = 0.01, maxZoom = 50 } = params;
  const [zoomMode, setZoomMode] = useState(false); // وضع التكبير — يفعَّل بالنقر
  const [dragging, setDragging] = useState(false);
  const zoomRef = useRef(zoom);
  const zoomModeRef = useRef(false);
  // مزامنة المرايا عبر التأثير — لا تحديث للمراجع أثناء الرندر
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    zoomModeRef.current = zoomMode;
  }, [zoomMode]);
  const dragRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
    moved: number;
  } | null>(null);

  const applyZoom = useCallback(
    (f: (z: number) => number) => {
      const next = Math.min(maxZoom, Math.max(minZoom, f(zoomRef.current)));
      if (next === zoomRef.current) return;
      zoomRef.current = next;
      setZoom(next);
    },
    [minZoom, maxZoom, setZoom]
  );

  /** الخروج من وضع التكبير يعيد الحجم الطبيعي 100% — يُستدعى من معالجات الأحداث
   *  (مثل تفعيل وضع القص/الفرشاة: exitZoomMode() يوقف الزوم ويضبط 100%
   *  حتى تظل الطبقات متطابقة مع الصورة) */
  const exitZoomMode = useCallback(() => {
    setZoomMode(false);
    applyZoom(() => 1);
    dragRef.current = null;
    setDragging(false);
  }, [applyZoom]);

  // العجلة: نعترضها فقط أثناء وضع التكبير — وإلا تمرر الصفحة بلا أي تدخل
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !zoomMode || !enabled) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      applyZoom((z) => z * (e.deltaY > 0 ? 0.9 : 1.1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomMode, enabled, applyZoom, containerRef]);

  // إنهاء وضع التكبير بالنقر خارجه أو بزر Esc
  useEffect(() => {
    if (!zoomMode) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) exitZoomMode();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") exitZoomMode();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [zoomMode, exitZoomMode, containerRef]);

  // مسك الصورة بالماوس وسحبها لتحريكها + كشف النقرة (تفعيل/إنهاء وضع الزوم)
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = containerRef.current;
      if (!el || !enabled || isInteractiveTarget(e.target)) return;
      dragRef.current = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: el.scrollLeft,
        scrollTop: el.scrollTop,
        moved: 0,
      };
      // السحب بالماوس فقط — اللمس يعتمد التمرير الأصلي للصندوق
      if (zoomModeRef.current && e.pointerType === "mouse") {
        setDragging(true);
        el.setPointerCapture(e.pointerId);
      }
    },
    [containerRef, enabled]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      const el = containerRef.current;
      if (!d || !el || e.pointerId !== d.id) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      d.moved = Math.max(d.moved, Math.abs(dx) + Math.abs(dy));
      if (zoomModeRef.current && d.moved >= CLICK_MOVE_PX) {
        el.scrollLeft = d.scrollLeft - dx;
        el.scrollTop = d.scrollTop - dy;
      }
    },
    [containerRef]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      const el = containerRef.current;
      if (!d || e.pointerId !== d.id) return;
      dragRef.current = null;
      if (el?.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      setDragging(false);
      // نقرة ثابتة (بلا سحب) = تفعيل/إنهاء وضع التكبير — نفس نظام ZoomBox
      if (d.moved < CLICK_MOVE_PX && !isInteractiveTarget(e.target)) {
        if (zoomModeRef.current) exitZoomMode();
        else setZoomMode(true);
      }
    },
    [containerRef, exitZoomMode]
  );

  return {
    zoomMode,
    dragging,
    zoomIn: () => applyZoom((z) => z * 1.25),
    zoomOut: () => applyZoom((z) => z * 0.8),
    reset: () => applyZoom(() => 1),
    exitZoomMode,
    cursor: dragging ? "grabbing" : zoomMode ? (zoom > 1 ? "grab" : "zoom-in") : "zoom-in",
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onDoubleClick: () => applyZoom(() => 1),
    },
  };
}
