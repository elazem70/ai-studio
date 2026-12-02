"use client";

/**
 * ZoomBox — نظام الزوم الموحّد للمشروع كله (تعميمًا لنظام صفحة «إضافة المحتوى»).
 *
 * سلوك مطابق لنظام إضافة المحتوى + سحب بالماوس (طلب 2026-11-11):
 *  - الزوم بعجلة الماوس معطّل افتراضيًا حتى لا تخطف العجلة تمرير الصفحة —
 *    نقرة واحدة على الصورة تفعّل «وضع التكبير»، وبعدها:
 *      · عجلة الماوس تكبّر/تصغّر هذه الصورة فقط (1% .. 5000%).
 *      · مسك الصورة بالماوس (ضغط مطوّل) وسحبها لأعلى/أسفل/ليسار/يمين لتحريكها.
 *      · نقرة أخرى أو Esc أو نقر خارجه ينهي الوضع ويعيد الحجم الطبيعي.
 *  - أزرار −/＋/إعادة الضبط مع نسبة الزوم، ونقر مزدوج يعيد 100%.
 *  - النقر على أزرار/عناصر تفاعلية داخل الصورة (مربعات الأشخاص، إزالة…)
 *    لا يفعّل/يوقف وضع الزوم — يذهب للعنصر نفسه.
 *  - أثناء السحب يتحول المؤشر إلى «grabbing» فويراه المستخدم أن الصورة مُسَكّة.
 *
 * fit="width"  : الصورة بعرض الصندوق وارتفاعها الطبيعي (نظام إضافة المحتوى/تبديل الوجه).
 * fit="contain": الصورة محتوية داخل الصندوق (زوم 100% = ملائمة كاملة — لوحة النتائج).
 * fit="cover"  : الصورة تملأ الصندوق بالكامل مع قصّ متوازن للفائض (طلب 2026-11-12:
 *             «الصورة تملأ المربع») — مربعات الأشخاص تبقى متطابقة لأنها داخل
 *             الطبقة التي تطابق أبعاد الصورة نفسها، والسحب/الزوم يعملان كالعادة.
 * fit="exact"  : الصورة كاملة 100% بلا أي قصّ وبأكبر حجم يمتلئ به المربع (طلب
 *             2026-11-12: «الصورة مقصوصة لا تظهر كاملة») — نفس آلية cover
 *             لكن بـ min() بدل max()، فتصبح طبقة العرض مطابقة تمامًا لأبعاد
 *             الصورة المعروضة ومربعات التحديد فوقها دقيقة دائمًا.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { ZoomIn, ZoomOut, RotateCw, MousePointerClick } from "lucide-react";

export interface ZoomBoxHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  reset: () => void;
}

export interface ZoomBoxProps {
  src: string;
  alt: string;
  /** طبقات فوق الصورة (مربعات الأشخاص، أزرار إزالة…) — تتحرك مع الصورة عند الزوم/السحب */
  children?: React.ReactNode;
  /** "width" (افتراضي) أو "contain" أو "cover" أو "exact" (كاملة بلا قص) */
  fit?: "width" | "contain" | "cover" | "exact";
  /** أقصى ارتفاع لصندوق العرض */
  maxH?: string;
  /** أدنى ارتفاع لصندوق العرض */
  minH?: string;
  /** أدنى نسبة زوم (افتراضي 0.01 = 1%) */
  minZoom?: number;
  /** أقصى نسبة زوم (افتراضي 50 = 5000%) */
  maxZoom?: number;
  /** إخفاء شريط الأزرار (عندما يكون للواجهة شريطها الخاص فوق الصورة) */
  showToolbar?: boolean;
  /** classes إضافية لغلاف المكوّن (مثل absolute inset-0 لملء الحاوية) */
  wrapperClassName?: string;
  /** إظهار إطار إبراز عند تفعيل وضع الزوم (افتراضي true — أطفئه إن كان للواجهة إطارها) */
  ring?: boolean;
  /** نسبة العرض/الارتفاع (width/height) — في وضع contain تسمح برندر الطبقات فوق الصورة بدقة */
  aspectRatio?: number;
  /** موضع شريط الأزرار — فوق الصورة (افتراضي) أو تحتها */
  toolbarPosition?: "top" | "bottom";
  /** classes إضافية لصندوق التمرير */
  className?: string;
  /** أنماط إضافية للصورة نفسها (مثل imageRendering للنمط البكسلي) */
  imgStyle?: React.CSSProperties;
  /** إشعار خارجي بنسبة الزوم الحالية (لعرضها في شريط أدوات خارجي) */
  onZoomChange?: (z: number) => void;
}

const CLICK_MOVE_PX = 6; // أقل من هذا = نقرة، وأكثر = سحب

export const ZoomBox = forwardRef<ZoomBoxHandle, ZoomBoxProps>(function ZoomBox(
  {
    src,
    alt,
    children,
    fit = "width",
    maxH = "70vh",
    minH = "200px",
    minZoom = 0.01,
    maxZoom = 50,
    showToolbar = true,
    className = "",
    wrapperClassName = "",
    ring = true,
    aspectRatio,
    toolbarPosition = "top",
    imgStyle,
    onZoomChange,
  },
  ref
) {
  const [zoomMode, setZoomMode] = useState(false); // وضع التكبير — يفعَّل بالنقر
  const [dragging, setDragging] = useState(false);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1); // مرآة لقيمة الزوم للمستمعات والأزرار (خارج الرندر)
  const boxRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // وضعا cover/exact: أبعاد طبقة العرض المطابقة للصورة (تُقاس بالـ JS لأن CSS وحده
  // لا يستطيع ملاءة صندوق بنسبة مجهولة مع الحفاظ على نسبة الصورة)
  const [coverSize, setCoverSize] = useState<{ w: number; h: number } | null>(null);
  const dragRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
    moved: number;
    armed: boolean;
  } | null>(null);

  /** تحديث الزوم — يحمي من الإغلاقات القديمة في مستمع العجلة */
  const applyZoom = useCallback(
    (f: (z: number) => number) => {
      const next = Math.min(maxZoom, Math.max(minZoom, f(zoomRef.current)));
      if (next === zoomRef.current) return;
      zoomRef.current = next;
      setZoom(next);
      onZoomChange?.(next);
    },
    [minZoom, maxZoom, onZoomChange]
  );

  useImperativeHandle(ref, () => ({
    zoomIn: () => applyZoom((z) => z * 1.25),
    zoomOut: () => applyZoom((z) => z * 0.8),
    reset: () => applyZoom(() => 1),
  }));

  /** الخروج من وضع التكبير يعيد الحجم الطبيعي 100% */
  const exitZoomMode = useCallback(() => {
    setZoomMode(false);
    applyZoom(() => 1);
    dragRef.current = null;
    setDragging(false);
  }, [applyZoom]);

  // وضعا cover/exact: قياس أبعاد طبقة العرض (الصندوق × أبعاد الصورة الطبيعية) ومتابعة تغيّر الحجم
  useEffect(() => {
    if (fit !== "cover" && fit !== "exact") return;
    const box = boxRef.current;
    const img = imgRef.current;
    if (!box || !img) return;
    const compute = () => {
      const bw = box.clientWidth;
      const bh = box.clientHeight;
      const iw = img.naturalWidth || 1;
      const ih = img.naturalHeight || 1;
      // cover = تغطية كاملة مع قصّ (max) — exact = صورة كاملة بلا قصّ (min)
      const s = fit === "cover" ? Math.max(bw / iw, bh / ih) : Math.min(bw / iw, bh / ih);
      setCoverSize({ w: iw * s, h: ih * s });
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(box);
    img.addEventListener("load", compute);
    return () => {
      ro.disconnect();
      img.removeEventListener("load", compute);
    };
  }, [fit, src]);

  // وضعا cover/exact: توسيط عند الراحة (زوم 100%) — القصّ المتوازن يأخذ من كل الأطراف
  // (في exact لا فائض فتبقى القيمة 0 — توسيط فعلي عبر margin:auto)
  useEffect(() => {
    if ((fit !== "cover" && fit !== "exact") || zoom !== 1 || !coverSize) return;
    const box = boxRef.current;
    if (!box) return;
    box.scrollLeft = Math.max(0, (coverSize.w - box.clientWidth) / 2);
    box.scrollTop = Math.max(0, (coverSize.h - box.clientHeight) / 2);
  }, [fit, zoom, coverSize]);

  // العجلة: نعترضها فقط أثناء وضع التكبير — وإلا تمرر الصفحة بلا أي تدخل
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !zoomMode) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      applyZoom((z) => z * (e.deltaY > 0 ? 0.9 : 1.1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomMode, applyZoom]);

  // إنهاء وضع التكبير بالنقر خارجه أو بزر Esc
  useEffect(() => {
    if (!zoomMode) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) exitZoomMode();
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
  }, [zoomMode, exitZoomMode]);

  const isInteractiveTarget = (target: EventTarget | null) =>
    !!(target instanceof HTMLElement &&
      target.closest("button, a, [role='button'], input, textarea, select, [data-zoom-ignore]"));

  // مسك الصورة بالماوس وسحبها لتحريكها + كشف النقرة (تفعيل/إنهاء وضع الزوم)
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = boxRef.current;
    if (!el || isInteractiveTarget(e.target)) return;
    const armed = zoomMode;
    dragRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
      moved: 0,
      armed,
    };
    // السحب بالماوس فقط — اللمس يعتمد التمرير الأصلي للصندوق
    if (armed && e.pointerType === "mouse") {
      setDragging(true);
      el.setPointerCapture(e.pointerId);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = boxRef.current;
    if (!d || !el || e.pointerId !== d.id) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    d.moved = Math.max(d.moved, Math.abs(dx) + Math.abs(dy));
    if (d.armed && d.moved >= CLICK_MOVE_PX) {
      // مسك الصورة ورفعها/تنزيلها ولليجانب — بتحريك تمرير الصندوق عكس اتجاه اليد
      el.scrollLeft = d.scrollLeft - dx;
      el.scrollTop = d.scrollTop - dy;
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const el = boxRef.current;
    if (!d || e.pointerId !== d.id) return;
    dragRef.current = null;
    if (el?.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    setDragging(false);
    // نقرة ثابتة (بلا سحب) = تفعيل/إنهاء وضع التكبير — نفس نظام إضافة المحتوى
    if (d.moved < CLICK_MOVE_PX && !isInteractiveTarget(e.target)) {
      if (zoomMode) exitZoomMode();
      else setZoomMode(true);
    }
  };

  const boxCursor = dragging
    ? "grabbing"
    : zoomMode
      ? zoom > 1
        ? "grab"
        : "zoom-in"
      : "zoom-in";

  const toolbarRow = (
    <div className="flex items-center gap-1 justify-start flex-wrap px-0.5 shrink-0">
      <Button
        size="sm"
        variant="outline"
        className="h-7 w-7 p-0"
        disabled={zoom <= minZoom * 1.1 + 1e-9}
        onClick={() => applyZoom((z) => z * 0.8)}
        title="تصغير"
        aria-label="تصغير"
      >
        <ZoomOut className="w-3.5 h-3.5" />
      </Button>
      <span className="text-[10px] font-mono text-muted-foreground w-10 text-center">
        {Math.round(zoom * 100)}%
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-7 w-7 p-0"
        disabled={zoom >= maxZoom - 1e-9}
        onClick={() => applyZoom((z) => z * 1.25)}
        title="تكبير"
        aria-label="تكبير"
      >
        <ZoomIn className="w-3.5 h-3.5" />
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-7 w-7 p-0"
        disabled={zoom === 1}
        onClick={() => applyZoom(() => 1)}
        title="إعادة الضبط"
        aria-label="إعادة الضبط"
      >
        <RotateCw className="w-3.5 h-3.5" />
      </Button>
      {zoomMode && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-600/85 text-[10px] text-white">
          <MousePointerClick className="w-3 h-3" />
          عجلة الماوس للتكبير · اسحب الصورة بالماوس لتحريكها · انقر مجددًا للخروج
        </span>
      )}
    </div>
  );

  return (
    <div ref={wrapRef} className={`w-full space-y-1 min-w-0 ${wrapperClassName}`}>
      {showToolbar && toolbarPosition === "top" && toolbarRow}
      <div
        ref={boxRef}
        className={`rounded-md bg-neutral-950/30 overflow-auto transition-shadow ${
          fit === "cover" || fit === "exact"
            ? "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden "
            : ""
        }${
          ring
            ? zoomMode
              ? "ring-2 ring-cyan-500"
              : "hover:ring-1 hover:ring-cyan-500/40"
            : ""
        } ${className}`}
        style={{
          maxHeight: maxH,
          minHeight: minH,
          cursor: boxCursor,
          display: "flex",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => applyZoom(() => 1)}
        title={
          zoomMode
            ? "وضع التكبير مفعّل — عجلة الماوس للتكبير/التصغير · اسحب الصورة بالماوس لتحريكها · انقر مجددًا أو Esc للخروج"
            : "انقر على الصورة لتفعيل التكبير بعجلة الماوس — العجلة الآن تحرّك الصفحة"
        }
      >
        {fit === "width" ? (
          <div className="relative" style={{ margin: "auto", width: `${zoom * 100}%`, flexShrink: 0 }}>
            <img
              src={src}
              alt={alt}
              className="block w-full h-auto select-none"
              style={{ transition: "width 0.15s ease-out", ...imgStyle }}
              draggable={false}
            />
            {children}
          </div>
        ) : fit === "cover" || fit === "exact" ? (
          <div
            className="relative"
            style={{
              width: coverSize ? `${coverSize.w * zoom}px` : "100%",
              height: coverSize ? `${coverSize.h * zoom}px` : "100%",
              // margin:auto يوسّط الطبقة في وضع exact (لا فائض عند زوم 100%)
              // ولا يؤثر على cover لأن الطبقة أكبر من الصندوق فتكون الهوامش 0
              margin: "auto",
              flexShrink: 0,
            }}
          >
            <img
              ref={imgRef}
              src={src}
              alt={alt}
              className="absolute inset-0 w-full h-full select-none"
              style={imgStyle}
              draggable={false}
            />
            {children}
          </div>
        ) : aspectRatio && aspectRatio > 0 ? (
          <div
            className="relative"
            style={{
              margin: "auto",
              width: `${zoom * 100}%`,
              aspectRatio: String(aspectRatio),
              maxWidth: zoom === 1 ? "100%" : "none",
              maxHeight: zoom === 1 ? "100%" : "none",
              // بدون هذا يضغطها flex الحاوي فلا تكبر الصورة عند الزوم (إصلاح 2026-11-12)
              flexShrink: 0,
            }}
          >
            <img
              src={src}
              alt={alt}
              className="absolute inset-0 w-full h-full object-contain select-none"
              style={imgStyle}
              draggable={false}
            />
            {children}
          </div>
        ) : (
          <div
            className="flex"
            style={{
              margin: "auto",
              width: `${zoom * 100}%`,
              minWidth: "100%",
              height: `${zoom * 100}%`,
              minHeight: "100%",
              flexShrink: 0,
            }}
          >
            <img
              src={src}
              alt={alt}
              className="select-none"
              style={{
                margin: "auto",
                maxWidth: "100%",
                maxHeight: "100%",
                width: "auto",
                height: "auto",
                objectFit: "contain",
                transition: "all 0.15s ease-out",
                ...imgStyle,
              }}
              draggable={false}
            />
          </div>
        )}
      </div>
      {showToolbar && toolbarPosition === "bottom" && toolbarRow}
    </div>
  );
});

export default ZoomBox;
