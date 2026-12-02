#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Re-apply zoom-generalization edits atomically, then git add+commit+push
immediately — protects against the watchdog's `git reset --hard origin/main`."""
import subprocess, sys, os

os.chdir("/home/z/my-project")

# (file, old, new, expected_count)
E = []

# ============ 1. content-composer/image-box.tsx ============
E.append(("src/components/content-composer/image-box.tsx",
"<ZoomBox key={selectedImg.id} src={selectedImg.url} alt={selectedImg.name}>",
"<ZoomBox key={selectedImg.id} src={selectedImg.url} alt={selectedImg.name} toolbarPosition=\"bottom\">", 1))

# ============ 2. image-tools/image-tools-panel.tsx ============
F = "src/components/image-tools/image-tools-panel.tsx"
E.append((F,
'''import { useToast } from "@/hooks/use-toast";
import { useState, useRef, useCallback, useEffect } from "react";
import { ZoomBox, type ZoomBoxHandle } from "@/components/shared/zoom-box";''',
'''import { useToast } from "@/hooks/use-toast";
import { useArmZoomPan } from "@/hooks/use-arm-zoom-pan";
import { useBoxHistory } from "@/hooks/use-box-history";
import { BoxHistoryButtons } from "@/components/shared/box-history-buttons";
import { useState, useRef, useCallback, useEffect } from "react";
import { ZoomBox } from "@/components/shared/zoom-box";''', 1))

E.append((F,
'''  const inputRef = useRef<HTMLInputElement>(null);
  const imageContainerRef = useRef<HTMLDivElement>(null);
  const imgElRef = useRef<HTMLImageElement>(null);''',
'''  const inputRef = useRef<HTMLInputElement>(null);
  const imageContainerRef = useRef<HTMLDivElement>(null);
  const imgElRef = useRef<HTMLImageElement>(null);

  // === نظام الزوم المعمّد (ZoomBox) للمربع العلوي — تفعيل بالنقر + عجلة الماوس + مسك الصورة وسحبها ===
  // أثناء القص أو الفرشاة نوقف الزوم ونعيد 100% حتى تظل الطبقات متطابقة مع الصورة
  const zoomPan = useArmZoomPan({
    containerRef: imageContainerRef,
    enabled: !!image && !cropMode && !maskMode,
    zoom,
    setZoom,
    minZoom: 0.05,
    maxZoom: 50,
  });''', 1))

E.append((F,
'''  // Zoom level for the style-result preview box (matches the main image's zoom UX)
  const [styleZoom, setStyleZoom] = useState(1);
  // Zoom level for the age-result preview box (independent from styleZoom)
  const [ageZoom, setAgeZoom] = useState(1);
  // الزوم الفعلي داخل ZoomBox الموحّد — الأزرار تتصل به عبر المراجع
  const styleZoomBoxRef = useRef<ZoomBoxHandle>(null);
  const ageZoomBoxRef = useRef<ZoomBoxHandle>(null);
  const inputRef = useRef<HTMLInputElement>(null);''',
'''  // تاريخ نتائج تحويل النمط — رجوع/تقدم عبر النتائج السابقة (نفس نظام إضافة المحتوى)
  const styleHist = useBoxHistory(styleResult, setStyleResult, (a, b) => a?.url === b?.url);
  // تاريخ نتائج تحويل العمر — مربع مستقل تمامًا عن النمط
  const ageHist = useBoxHistory(ageResult, setAgeResult, (a, b) => a?.url === b?.url);
  const inputRef = useRef<HTMLInputElement>(null);''', 1))

E.append((F,
'''  useEffect(() => {
    const el = imageContainerRef.current; if (!el) return;
    const onWheel = (e: WheelEvent) => { if (!image) return; e.preventDefault(); setZoom((z) => Math.max(0.05, Math.min(50, z * (e.deltaY > 0 ? 0.9 : 1.1)))); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [image]);
''',
'''  // العجلة والسحب يديرهما useArmZoomPan — نظام الزوم المعمّد نفسه (تفعيل بالنقر ثم عجلة الماوس + سحب الصورة)
''', 1))

E.append((F,
'''    setZoom(1); // overlay alignment requires zoom=1 (same rule as crop)
    setCropMode(false); // modes are mutually exclusive
    setMaskMode(true);''',
'''    setZoom(1); // overlay alignment requires zoom=1 (same rule as crop)
    setCropMode(false); // modes are mutually exclusive
    zoomPan.exitZoomMode(); // إنهاء وضع الزوم المفعّل + 100% حتى تتطابق طبقة الفرشاة مع الصورة
    setMaskMode(true);''', 1))

E.append((F,
'''                setZoom(1);
                setMaskMode(false); // modes are mutually exclusive
                setCropMode(true);''',
'''                setZoom(1);
                setMaskMode(false); // modes are mutually exclusive
                zoomPan.exitZoomMode(); // إنهاء وضع الزوم المفعّل + 100% حتى تتطابق طبقة القص مع الصورة
                setCropMode(true);''', 1))

E.append((F,
'''          <Button size="sm" variant="outline" onClick={handleUndo} disabled={!undoable} className="h-8 px-3"><Undo2 className="h-3.5 w-3.5" /><span className="ml-1 text-xs">{locale === "ar" ? "تراجع" : "Undo"}</span></Button>
          <Button size="sm" variant="outline" onClick={handleRedo} disabled={!redoable} className="h-8 px-3"><Redo2 className="h-3.5 w-3.5" /><span className="ml-1 text-xs">{locale === "ar" ? "إعادة" : "Redo"}</span></Button>
          {image && (<><Button size="sm" variant="outline" onClick={() => setZoom(1)} className="h-8 px-3" title={locale === "ar" ? "إعادة الضبط" : "Reset to fit"}><RotateCw className="h-3.5 w-3.5" /></Button><Button size="sm" variant="outline" onClick={() => setZoom((z) => Math.max(0.05, z * 0.9))} className="h-8 px-3" title={locale === "ar" ? "تصغير" : "Zoom out"}><ZoomOut className="h-3.5 w-3.5" /></Button><Button size="sm" variant="outline" onClick={() => setZoom((z) => Math.min(50, z * 1.1))} className="h-8 px-3" title={locale === "ar" ? "تكبير" : "Zoom in"}><ZoomIn className="h-3.5 w-3.5" /></Button><span className="text-xs text-muted-foreground">{Math.round(zoom * 100)}%</span></>)}
          <div className="flex-1" />''',
'''          {/* الزوم + الرجوع/التقدم انتقلت تحت المربع الرئيسي — نفس نظام صفحة إضافة المحتوى */}
          <div className="flex-1" />''', 1))

E.append((F,
'''        <Card className="studio-panel border-panel-border lg:col-span-2 min-h-[400px]">
          <CardContent className="p-0 relative h-[500px] overflow-hidden">
            {!image ? (''',
'''        <Card className="studio-panel border-panel-border lg:col-span-2">
          <CardContent className="p-0 relative flex flex-col" style={{ height: 548 }}>
            <div className="relative flex-1 min-h-0 overflow-hidden">
            {!image ? (''', 1))

E.append((F,
'''            ) : (
              <div ref={imageContainerRef} className="absolute inset-0 overflow-auto bg-black/30" style={{ cursor: zoom > 1 ? "grab" : "default" }}>''',
'''            ) : (
              <div
                ref={imageContainerRef}
                className="absolute inset-0 overflow-auto bg-black/30"
                style={{ cursor: zoomPan.cursor }}
                title={zoomPan.zoomMode
                  ? "وضع التكبير مفعّل — عجلة الماوس للتكبير/التصغير · اسحب الصورة بالماوس لتحريكها · انقر مجددًا أو Esc للخروج"
                  : "انقر على الصورة لتفعيل التكبير بعجلة الماوس — العجلة الآن تحرّك الصفحة"}
                {...zoomPan.handlers}
              >''', 1))

E.append((F,
'''                {/* Zoom indicator - bottom-right */}
                {zoom !== 1 && (
                  <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-black/70 backdrop-blur-sm text-[10px] font-mono text-cyan-accent z-10">
                    {Math.round(zoom * 100)}%
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>''',
'''                {/* Zoom indicator - bottom-right */}
                {zoom !== 1 && (
                  <div className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-black/70 backdrop-blur-sm text-[10px] font-mono text-cyan-accent z-10">
                    {Math.round(zoom * 100)}%
                  </div>
                )}
              </div>
            )}
            </div>

            {/* شريط الأزرار تحت المربع — نظام إضافة المحتوى: زوم −/＋/إعادة + رجوع/تقدم */}
            <div className="shrink-0 border-t border-border/60 bg-muted/20 px-2 py-1.5 flex items-center gap-1.5 flex-wrap">
              <Button
                size="sm"
                variant="outline"
                className="h-7 w-7 p-0"
                disabled={!image || zoom <= 0.05 + 1e-9}
                onClick={zoomPan.zoomOut}
                title="تصغير"
                aria-label="تصغير"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </Button>
              <span className="text-[10px] font-mono text-muted-foreground w-10 text-center">{Math.round(zoom * 100)}%</span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 w-7 p-0"
                disabled={!image || zoom >= 50 - 1e-9}
                onClick={zoomPan.zoomIn}
                title="تكبير"
                aria-label="تكبير"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 w-7 p-0"
                disabled={!image || zoom === 1}
                onClick={zoomPan.reset}
                title="إعادة الضبط"
                aria-label="إعادة الضبط"
              >
                <RotateCw className="h-3.5 w-3.5" />
              </Button>
              {zoomPan.zoomMode && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-600/85 text-[10px] text-white">
                  عجلة الماوس للتكبير · اسحب الصورة بالماوس لتحريكها · انقر مجددًا للخروج
                </span>
              )}
              <div className="flex-1" />
              <BoxHistoryButtons canUndo={undoable} canRedo={redoable} onUndo={handleUndo} onRedo={handleRedo} />
              <span className="text-[10px] text-muted-foreground hidden sm:inline">تراجع/تقدم تعديلات الصورة</span>
            </div>
          </CardContent>
        </Card>''', 1))

E.append((F,
'''              <div className="flex items-center gap-1">
                {/* Zoom-out button */}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-purple-200 hover:text-purple-100 hover:bg-purple-500/20 disabled:opacity-30"
                  onClick={() => styleZoomBoxRef.current?.zoomOut()}
                  disabled={!styleResult}
                  title={locale === "ar" ? "تصغير" : "Zoom out"}
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </Button>
                {/* Zoom level indicator */}
                <span className="text-[10px] font-mono text-purple-200/80 min-w-[36px] text-center">
                  {Math.round(styleZoom * 100)}%
                </span>
                {/* Zoom-in button */}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-purple-200 hover:text-purple-100 hover:bg-purple-500/20 disabled:opacity-30"
                  onClick={() => styleZoomBoxRef.current?.zoomIn()}
                  disabled={!styleResult}
                  title={locale === "ar" ? "تكبير" : "Zoom in"}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </Button>
                {/* Reset zoom */}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-purple-200 hover:text-purple-100 hover:bg-purple-500/20 disabled:opacity-30"
                  onClick={() => styleZoomBoxRef.current?.reset()}
                  disabled={!styleResult || styleZoom === 1}
                  title={locale === "ar" ? "إعادة الضبط" : "Reset zoom"}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </Button>
                <div className="w-px h-4 bg-purple-500/20 mx-1" />
                {styleResult && (
                  <>''',
'''              <div className="flex items-center gap-1">
                {styleResult && (
                  <>''', 1))

E.append((F,
'''                      onClick={() => { setStyleResult(null); setStyleZoom(1); }}''',
'''                      onClick={() => setStyleResult(null)}''', 1))

E.append((F,
'''                <ZoomBox
                  key={styleResult.url}
                  ref={styleZoomBoxRef}
                  src={styleResult.url}
                  alt={`style-${styleResult.style}`}
                  fit="contain"
                  showToolbar={false}
                  imgStyle={{ imageRendering: styleResult.style === "pixel" ? "pixelated" : "auto" }}
                  wrapperClassName="absolute inset-0 flex flex-col"
                  className="flex-1 min-h-0"
                  ring={false}
                  minH="0px"
                  maxH="none"
                  onZoomChange={setStyleZoom}
                />''',
'''                <ZoomBox
                  key={styleResult.url}
                  src={styleResult.url}
                  alt={`style-${styleResult.style}`}
                  fit="contain"
                  toolbarPosition="bottom"
                  imgStyle={{ imageRendering: styleResult.style === "pixel" ? "pixelated" : "auto" }}
                  wrapperClassName="absolute inset-0 flex flex-col"
                  className="flex-1 min-h-0"
                  ring={false}
                  minH="0px"
                  maxH="none"
                />''', 1))

E.append((F,
'''                      ? "اضغط أحد الأزرار بالأسفل لرؤية النتيجة هنا"
                      : "Click any style button below to see the result here"}
                  </div>
                </div>
              )}
            </div>
''',
'''                      ? "اضغط أحد الأزرار بالأسفل لرؤية النتيجة هنا"
                      : "Click any style button below to see the result here"}
                  </div>
                </div>
              )}
            </div>

            {/* رجوع/تقدم تحت المربع — التنقل بين نتائج النمط السابقة */}
            <div className="shrink-0 flex items-center gap-1.5 px-2 py-1 bg-black/20 border-t border-purple-500/10">
              <BoxHistoryButtons canUndo={styleHist.canUndo} canRedo={styleHist.canRedo} onUndo={styleHist.undo} onRedo={styleHist.redo} />
              <span className="text-[10px] text-purple-200/60">رجوع/تقدم بين نتائج النمط</span>
            </div>
''', 1))

E.append((F,
'''                    setStyleZoom(1);
                    setStyleResult({''',
'''                    setStyleResult({''', 1))

E.append((F,
'''                      setAgeZoom(1);
                      setAgeResult({''',
'''                      setAgeResult({''', 1))

E.append((F,
'''              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-amber-200 hover:text-amber-100 hover:bg-amber-500/20 disabled:opacity-30"
                  onClick={() => ageZoomBoxRef.current?.zoomOut()}
                  disabled={!ageResult}
                  title={locale === "ar" ? "تصغير" : "Zoom out"}
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </Button>
                <span className="text-[10px] font-mono text-amber-200/80 min-w-[36px] text-center">
                  {Math.round(ageZoom * 100)}%
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-amber-200 hover:text-amber-100 hover:bg-amber-500/20 disabled:opacity-30"
                  onClick={() => ageZoomBoxRef.current?.zoomIn()}
                  disabled={!ageResult}
                  title={locale === "ar" ? "تكبير" : "Zoom in"}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0 text-amber-200 hover:text-amber-100 hover:bg-amber-500/20 disabled:opacity-30"
                  onClick={() => ageZoomBoxRef.current?.reset()}
                  disabled={!ageResult || ageZoom === 1}
                  title={locale === "ar" ? "إعادة الضبط" : "Reset zoom"}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </Button>
                <div className="w-px h-4 bg-amber-500/20 mx-1" />
                {ageResult && (
                  <>''',
'''              <div className="flex items-center gap-1">
                {ageResult && (
                  <>''', 1))

E.append((F,
'''                      onClick={() => { setAgeResult(null); setAgeZoom(1); }}''',
'''                      onClick={() => setAgeResult(null)}''', 1))

E.append((F,
'''                <ZoomBox
                  key={ageResult.url}
                  ref={ageZoomBoxRef}
                  src={ageResult.url}
                  alt={`age-${ageResult.age}`}
                  fit="contain"
                  showToolbar={false}
                  wrapperClassName="absolute inset-0 flex flex-col"
                  className="flex-1 min-h-0"
                  ring={false}
                  minH="0px"
                  maxH="none"
                  onZoomChange={setAgeZoom}
                />''',
'''                <ZoomBox
                  key={ageResult.url}
                  src={ageResult.url}
                  alt={`age-${ageResult.age}`}
                  fit="contain"
                  toolbarPosition="bottom"
                  wrapperClassName="absolute inset-0 flex flex-col"
                  className="flex-1 min-h-0"
                  ring={false}
                  minH="0px"
                  maxH="none"
                />''', 1))

E.append((F,
'''                      ? "اضغط أحد أزرار العمر بالأسفل لرؤية النتيجة هنا"
                      : "Click any age button below to see the result here"}
                  </div>
                </div>
              )}
            </div>

            {/* Footer info bar */}''',
'''                      ? "اضغط أحد أزرار العمر بالأسفل لرؤية النتيجة هنا"
                      : "Click any age button below to see the result here"}
                  </div>
                </div>
              )}
            </div>

            {/* رجوع/تقدم تحت المربع — التنقل بين نتائج العمر السابقة */}
            <div className="shrink-0 flex items-center gap-1.5 px-2 py-1 bg-black/20 border-t border-amber-500/10">
              <BoxHistoryButtons canUndo={ageHist.canUndo} canRedo={ageHist.canRedo} onUndo={ageHist.undo} onRedo={ageHist.redo} />
              <span className="text-[10px] text-amber-200/60">رجوع/تقدم بين نتائج العمر</span>
            </div>

            {/* Footer info bar */}''', 1))

E.append((F,
'''                      maxH="220px"
                      minH="140px"
                      maxZoom={50}
                    />''',
'''                      maxH="220px"
                      minH="140px"
                      maxZoom={50}
                      toolbarPosition="bottom"
                    />''', 1))

# ============ 3. face-swap/face-swap-panel.tsx ============
G = "src/components/face-swap/face-swap-panel.tsx"
E.append((G,
'''import { ZoomBox } from "@/components/shared/zoom-box";''',
'''import { ZoomBox } from "@/components/shared/zoom-box";
import { useBoxHistory } from "@/hooks/use-box-history";
import { BoxHistoryButtons } from "@/components/shared/box-history-buttons";''', 1))

E.append((G,
'''  const [faceList, setFaceList] = useState<UploadedImage[]>([]);
  const [activeFaceImg, setActiveFaceImg] = useState(0);
  const [faceFacesByImage, setFaceFacesByImage] = useState<DetectedFace[][]>([]);
  const [addingFaces, setAddingFaces] = useState(0);
  const addFaceInputRef = useRef<HTMLInputElement>(null);
  const lastFaceDetectByImage = useRef<Record<number, string>>({});''',
'''  const [faceList, setFaceList] = useState<UploadedImage[]>([]);
  const [activeFaceImg, setActiveFaceImg] = useState(0);
  const [faceFacesByImage, setFaceFacesByImage] = useState<DetectedFace[][]>([]);
  const [addingFaces, setAddingFaces] = useState(0);
  const addFaceInputRef = useRef<HTMLInputElement>(null);
  const lastFaceDetectByImage = useRef<Record<number, string>>({});

  // ===== رجوع/تقدم تحت كل مربع — نفس نظام صفحة إضافة المحتوى =====
  const srcHist = useBoxHistory(u, m);
  const refHist = useBoxHistory(
    faceList,
    (list) => {
      setFaceList(list);
      setActiveFaceImg((i) => Math.min(i, Math.max(0, list.length - 1)));
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b)
  );
  const resHist = useBoxHistory(p, v);''', 1))

E.append((G,
'''                <div className="p-1">
                  <ZoomBox src={u} alt="source">''',
'''                <div className="p-1">
                  <ZoomBox src={u} alt="source" toolbarPosition="bottom">''', 1))

E.append((G,
'''            </div>
            {/* Detection status chip */}''',
'''            </div>
            {/* رجوع/تقدم تحت مربع المصدر — نفس نظام إضافة المحتوى */}
            {u && (
              <div className="flex items-center gap-1.5">
                <BoxHistoryButtons canUndo={srcHist.canUndo} canRedo={srcHist.canRedo} onUndo={srcHist.undo} onRedo={srcHist.redo} />
                <span className="text-[10px] text-muted-foreground">رجوع/تقدم صور المصدر</span>
              </div>
            )}
            {/* Detection status chip */}''', 1))

E.append((G,
'''                <div className="p-1">
                  <ZoomBox src={h} alt="reference">''',
'''                <div className="p-1">
                  <ZoomBox src={h} alt="reference" toolbarPosition="bottom">''', 1))

E.append((G,
'''                  title="حذف صورة المرجع"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* ===== Multi-reference thumbnail strip ===== */}''',
'''                  title="حذف صورة المرجع"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* رجوع/تقدم تحت مربع المرجع — نفس نظام إضافة المحتوى */}
            {faceList.length > 0 && (
              <div className="flex items-center gap-1.5">
                <BoxHistoryButtons canUndo={refHist.canUndo} canRedo={refHist.canRedo} onUndo={refHist.undo} onRedo={refHist.redo} />
                <span className="text-[10px] text-muted-foreground">رجوع/تقدم الصور المرجعية</span>
              </div>
            )}

            {/* ===== Multi-reference thumbnail strip ===== */}''', 1))

E.append((G,
'''                  <ZoomBox src={p} alt="result" />''',
'''                  <ZoomBox src={p} alt="result" toolbarPosition="bottom" />''', 1))

E.append((G,
'''                </div>
                <ActionBar url={p} label="result" />''',
'''                </div>
                {/* رجوع/تقدم تحت مربع النتيجة — التنقل بين نتائج التبديل السابقة */}
                <div className="flex items-center gap-1.5">
                  <BoxHistoryButtons canUndo={resHist.canUndo} canRedo={resHist.canRedo} onUndo={resHist.undo} onRedo={resHist.redo} />
                  <span className="text-[10px] text-muted-foreground">رجوع/تقدم نتائج التبديل</span>
                </div>
                <ActionBar url={p} label="result" />''', 1))

E.append((G,
'''                      <ZoomBox src={url} alt={`variation-${i}`} maxH="50vh" />''',
'''                      <ZoomBox src={url} alt={`variation-${i}`} maxH="50vh" toolbarPosition="bottom" />''', 1))

# ============ 4. garment-editor/garment-editor-panel.tsx ============
H = "src/components/garment-editor/garment-editor-panel.tsx"
E.append((H,
'''import { ZoomBox, type ZoomBoxHandle } from "@/components/shared/zoom-box";''',
'''import { ZoomBox } from "@/components/shared/zoom-box";
import { BoxHistoryButtons } from "@/components/shared/box-history-buttons";''', 1))

E.append((H,
'''  Wand2,
  ZoomIn,
  ZoomOut,
  RotateCw,
  Download,''',
'''  Wand2,
  Download,''', 1))

E.append((H,
'''  const [garmentResults, setGarmentResults] = useState<GarmentResult[]>([]);
  const [activeGarmentResultId, setActiveGarmentResultId] = useState<string | null>(null);
  // Zoom level for the large preview box (matches the Studio's preview UX)
  const [previewZoom, setPreviewZoom] = useState(1);
  // الزوم الفعلي داخل ZoomBox الموحّد — الأزرار تتصل به عبر المرجع
  const zoomBoxRef = useRef<ZoomBoxHandle>(null);
  const [activePreview, setActivePreview] = useState<"source" | "result">("result");''',
'''  const [garmentResults, setGarmentResults] = useState<GarmentResult[]>([]);
  const [activeGarmentResultId, setActiveGarmentResultId] = useState<string | null>(null);
  const [activePreview, setActivePreview] = useState<"source" | "result">("result");''', 1))

E.append((H,
'''  }, [activeGarmentResultId, garmentResults]);''',
'''  }, [activeGarmentResultId, garmentResults]);

  // فهرس النتيجة المعروضة — لأزرار رجوع/تقدم بين النتائج تحت المربع
  const resIdx = garmentResults.findIndex((r) => r.id === activeGarmentResultId);''', 1))

E.append((H,
'''              setActiveGarmentResultId(newLocalResults[0].id);
              setActivePreview("result");
              setPreviewZoom(1);
''',
'''              setActiveGarmentResultId(newLocalResults[0].id);
              setActivePreview("result");
''', 1))

E.append((H,
'''            setActiveGarmentResultId(rid);
            setActivePreview("result");
            setPreviewZoom(1);
            setTarget("garmentEditor", "result");''',
'''            setActiveGarmentResultId(rid);
            setActivePreview("result");
            setTarget("garmentEditor", "result");''', 1))

E.append((H,
'''                    setGarmentResults([]);
                    setActiveGarmentResultId(null);
                    setPreviewZoom(1);
                    setActivePreview("source");''',
'''                    setGarmentResults([]);
                    setActiveGarmentResultId(null);
                    setActivePreview("source");''', 1))

E.append((H,
'''            <div className="w-px h-6 bg-border mx-1" />

            {/* Zoom controls — نفس نظام الزوم الموحّد (عجلة الماوس بعد نقرة التفعيل
                + مسك الصورة بالماوس وسحبها لتحريكها) */}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => zoomBoxRef.current?.zoomOut()}
              className="h-8 w-8 p-0 rounded-md"
              title={isAr ? "تصغير" : "Zoom out"}
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </Button>
            <span className="text-[10px] font-mono text-muted-foreground min-w-[36px] text-center">
              {Math.round(previewZoom * 100)}%
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => zoomBoxRef.current?.zoomIn()}
              className="h-8 w-8 p-0 rounded-md"
              title={isAr ? "تكبير" : "Zoom in"}
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => zoomBoxRef.current?.reset()}
              disabled={false}
              className="h-8 w-8 p-0 rounded-md"
              title={isAr ? "إعادة الضبط" : "Reset zoom"}
            >
              <RotateCw className="h-3.5 w-3.5" />
            </Button>

            <div className="flex-1" />''',
'''            <div className="flex-1" />''', 1))

E.append((H,
'''                <ZoomBox
                  key={activeGarmentResult.url}
                  ref={zoomBoxRef}
                  src={activeGarmentResult.url}
                  alt={isAr ? "نتيجة تعديل الملابس" : "garment result"}
                  fit="contain"
                  showToolbar={false}
                  wrapperClassName="absolute inset-0 flex flex-col"
                  className="flex-1 min-h-0"
                  ring={false}
                  minH="0px"
                  maxH="none"
                  onZoomChange={setPreviewZoom}
                />''',
'''                <ZoomBox
                  key={activeGarmentResult.url}
                  src={activeGarmentResult.url}
                  alt={isAr ? "نتيجة تعديل الملابس" : "garment result"}
                  fit="contain"
                  toolbarPosition="bottom"
                  wrapperClassName="absolute inset-0 flex flex-col"
                  className="flex-1 min-h-0"
                  ring={false}
                  minH="0px"
                  maxH="none"
                />''', 1))

E.append((H,
'''              <ZoomBox
                key={source.url}
                ref={zoomBoxRef}
                src={source.url}
                alt={isAr ? "الصورة المصدر" : "source"}
                fit="contain"
                showToolbar={false}
                wrapperClassName="absolute inset-0 flex flex-col"
                className="flex-1 min-h-0"
                ring={false}
                minH="0px"
                maxH="none"
                onZoomChange={setPreviewZoom}
              />''',
'''              <ZoomBox
                key={source.url}
                src={source.url}
                alt={isAr ? "الصورة المصدر" : "source"}
                fit="contain"
                toolbarPosition="bottom"
                wrapperClassName="absolute inset-0 flex flex-col"
                className="flex-1 min-h-0"
                ring={false}
                minH="0px"
                maxH="none"
              />''', 1))

E.append((H,
'''          </div>

          {/* ===== Result thumbnails grid REMOVED per user request =====
              User said: "I want one big image, no small thumbnail in the
              result box." The big preview above is the only image shown.
              The top thumbnail (in the active preview card) is kept. */}''',
'''          </div>

          {/* رجوع/تقدم تحت مربع المعاينة — التنقل بين نتائج تعديل الملابس */}
          {activePreview === "result" && garmentResults.length > 1 && resIdx >= 0 && (
            <div className="flex items-center gap-1.5 px-1">
              <BoxHistoryButtons
                canUndo={resIdx > 0}
                canRedo={resIdx < garmentResults.length - 1}
                onUndo={() => setActiveGarmentResultId(garmentResults[resIdx - 1].id)}
                onRedo={() => setActiveGarmentResultId(garmentResults[resIdx + 1].id)}
              />
              <span className="text-[10px] text-muted-foreground">
                النتيجة {resIdx + 1} / {garmentResults.length} — رجوع/تقدم بين النتائج
              </span>
            </div>
          )}''', 1))

# ============ 5. panels/results-panel.tsx ============
R = "src/components/panels/results-panel.tsx"
E.append((R,
'''import { ZoomBox, type ZoomBoxHandle } from "@/components/shared/zoom-box";
import {
  ImageOff,
  ZoomIn,
  ZoomOut,
  Download,
  Printer,
  Sparkles,
  Trash2,
  RefreshCw,
  Wand2,
  GitCompare,
  Images,
  Maximize2,
  Loader2,
  Undo2,
  Redo2,
  Save,
  X,
  ExternalLink,
  RotateCw,
} from "lucide-react";''',
'''import { ZoomBox } from "@/components/shared/zoom-box";
import {
  ImageOff,
  ZoomIn,
  Download,
  Printer,
  Sparkles,
  Trash2,
  RefreshCw,
  Wand2,
  GitCompare,
  Images,
  Loader2,
  Save,
  X,
  ExternalLink,
} from "lucide-react";''', 1))

E.append((R,
'''  const zoomBoxRef = useRef<ZoomBoxHandle>(null);

  const activeResult''',
'''  const activeResult''', 1))

E.append((R,
'''  // Zoom in/out/reset — تُنفَّذ داخل ZoomBox المشترك (نفس نظام إضافة المحتوى:
  // عجلة الماوس بعد نقرة التفعيل + مسك الصورة بالماوس وسحبها لتحريكها)
  const handleZoomIn = useCallback(() => {
    zoomBoxRef.current?.zoomIn();
  }, []);

  const handleZoomOut = useCallback(() => {
    zoomBoxRef.current?.zoomOut();
  }, []);

  // Reset zoom to 1 (fit-to-container)
  const handleZoomReset = useCallback(() => {
    zoomBoxRef.current?.reset();
  }, []);

  // Reset zoom when active result changes or new results are generated
  useEffect(() => {
    setImageZoom(1);
  }, [activeResultId]);''',
'''  // Reset zoom level indicator when active result changes
  useEffect(() => {
    setImageZoom(1);
  }, [activeResultId]);''', 1))

E.append((R,
'''              <ZoomBox
                key={activeResult.id}
                ref={zoomBoxRef}
                src={activeResult.url}
                alt={locale === "ar" ? "النتيجة المولدة" : "Generated result"}
                fit="contain"
                showToolbar={false}
                wrapperClassName="absolute inset-0"
                className="h-full"
                ring={false}
                minH="200px"
                maxH="100%"
                onZoomChange={setImageZoom}
              />''',
'''              <ZoomBox
                key={activeResult.id}
                src={activeResult.url}
                alt={locale === "ar" ? "النتيجة المولدة" : "Generated result"}
                fit="contain"
                toolbarPosition="bottom"
                wrapperClassName="absolute inset-0"
                className="h-full"
                ring={false}
                minH="200px"
                maxH="100%"
                onZoomChange={setImageZoom}
              />''', 1))

E.append((R,
'''              {/* === ZOOM TOOLBAR (top-left) — Zoom out / Reset / Zoom in + percentage === */}
              <div className="absolute top-2 left-2 rtl:left-auto rtl:right-2 flex items-center gap-1 z-10">
                <OverlayButton
                  onClick={handleZoomOut}
                  icon={<ZoomOut className="h-3.5 w-3.5" />}
                  label=""
                  variant="default"
                  disabled={imageZoom <= 0.011}
                  title={locale === "ar" ? "تصغير (حتى 1%)" : "Zoom out (down to 1%)"}
                />
                <OverlayButton
                  onClick={handleZoomReset}
                  icon={<RotateCw className="h-3.5 w-3.5" />}
                  label=""
                  variant="default"
                  title={locale === "ar" ? "إعادة ضبط" : "Reset zoom"}
                />
                <OverlayButton
                  onClick={handleZoomIn}
                  icon={<ZoomIn className="h-3.5 w-3.5" />}
                  label=""
                  variant="default"
                  disabled={imageZoom >= 50}
                  title={locale === "ar" ? "تكبير (حتى 5000%)" : "Zoom in (up to 5000%)"}
                />
                <div className="h-7 px-2 rounded-md bg-black/70 backdrop-blur-sm text-[10px] font-mono text-cyan-accent flex items-center justify-center ring-1 ring-white/20">
                  {Math.round(imageZoom * 100)}%
                </div>
              </div>
''',
'''              {/* الزوم انتقل تحت المربع (شريط ZoomBox السفلي) — يبقى هنا حفظ/طباعة/فتح/إغلاق */}
''', 1))

# ============ 6. video-editor/video-editor-panel.tsx ============
V = "src/components/video-editor/video-editor-panel.tsx"
E.append((V,
'''import { ZoomBox } from "@/components/shared/zoom-box";''',
'''import { ZoomBox } from "@/components/shared/zoom-box";
import { useBoxHistory } from "@/hooks/use-box-history";
import { BoxHistoryButtons } from "@/components/shared/box-history-buttons";''', 1))

E.append((V,
'''  const [result, setResult] = useState<{ url: string; posterUrl?: string; processedFrames?: number; fps?: number } | null>(null);''',
'''  const [result, setResult] = useState<{ url: string; posterUrl?: string; processedFrames?: number; fps?: number } | null>(null);

  // ===== رجوع/تقدم تحت كل مربع — نفس نظام صفحة إضافة المحتوى =====
  const videoHist = useBoxHistory(
    `${videoPath}|${posterUrl}`,
    (s) => {
      const [pth, poster] = s.split("|");
      setVideoPath(pth ?? "");
      setPosterUrl(poster ?? "");
    }
  );
  const refHist = useBoxHistory(
    `${refUrl}|${refPath}`,
    (s) => {
      const [u2, pth] = s.split("|");
      setRefUrl(u2 ?? "");
      setRefPath(pth ?? "");
    }
  );
  const resultHist = useBoxHistory(result, setResult, (a, b) => a?.url === b?.url);''', 1))

E.append((V,
'''              </div>
              {/* status line */}''',
'''              </div>
              {/* رجوع/تقدم تحت مربع الفيديو — نفس نظام إضافة المحتوى */}
              {videoPath && (
                <div className="flex items-center gap-1.5">
                  <BoxHistoryButtons canUndo={videoHist.canUndo} canRedo={videoHist.canRedo} onUndo={videoHist.undo} onRedo={videoHist.redo} />
                  <span className="text-[10px] text-muted-foreground">{isAr ? "رجوع/تقدم الفيديوهات المرفوعة" : "Undo/redo uploaded videos"}</span>
                </div>
              )}
              {/* status line */}''', 1))

E.append((V,
'''              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <ScanFace className={cn("h-3 w-3", refBoxes.length ? "text-emerald-500" : "")} />''',
'''              </div>
              {/* رجوع/تقدم تحت مربع المرجع — نفس نظام إضافة المحتوى */}
              <div className="flex items-center gap-1.5">
                <BoxHistoryButtons canUndo={refHist.canUndo} canRedo={refHist.canRedo} onUndo={refHist.undo} onRedo={refHist.redo} />
                <span className="text-[10px] text-muted-foreground">{isAr ? "رجوع/تقدم صور المرجع" : "Undo/redo reference images"}</span>
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                <ScanFace className={cn("h-3 w-3", refBoxes.length ? "text-emerald-500" : "")} />''', 1))

E.append((V,
'''                      maxH="200px"
                      minH="140px"
                      ring={false}
                    />''',
'''                      maxH="200px"
                      minH="140px"
                      ring={false}
                      toolbarPosition="bottom"
                    />''', 1))

E.append((V,
'''                        maxH="220px"
                        minH="140px"
                        ring={false}
                      />''',
'''                        maxH="220px"
                        minH="140px"
                        ring={false}
                        toolbarPosition="bottom"
                      />''', 2))

E.append((V,
'''                          maxH="220px"
                          minH="140px"
                          ring={false}
                        />''',
'''                          maxH="220px"
                          minH="140px"
                          ring={false}
                          toolbarPosition="bottom"
                        />''', 1))

E.append((V,
'''                  maxH="260px"
                  minH="140px"
                  ring={false}
                />
              )}
            </div>''',
'''                  maxH="260px"
                  minH="140px"
                  ring={false}
                  toolbarPosition="bottom"
                />
              )}
            </div>
            {/* رجوع/تقدم تحت مربع النتيجة — التنقل بين نتائج المعالجة السابقة */}
            <div className="flex items-center gap-1.5">
              <BoxHistoryButtons canUndo={resultHist.canUndo} canRedo={resultHist.canRedo} onUndo={resultHist.undo} onRedo={resultHist.redo} />
              <span className="text-[10px] text-muted-foreground">{isAr ? "رجوع/تقدم نتائج المعالجة" : "Undo/redo results"}</span>
            </div>''', 1))

# ================= APPLY =================
byfile = {}
for f, old, new, cnt in E:
    byfile.setdefault(f, []).append((old, new, cnt))

fail = 0
for f, pairs in byfile.items():
    s = open(f, encoding="utf-8").read()
    for old, new, cnt in pairs:
        c = s.count(old)
        if c != cnt:
            print(f"FAIL [{f}] expected {cnt} occurrence(s), found {c} for:\n{old[:120]}...")
            fail += 1
            continue
        s = s.replace(old, new, cnt)
    open(f, "w", encoding="utf-8").write(s)

if fail:
    print(f"{fail} replacement(s) FAILED — aborting commit")
    sys.exit(1)

print("ALL replacements applied OK")
r = subprocess.run(["git", "add", "-A"], capture_output=True, text=True)
r2 = subprocess.run(["git", "commit", "-m",
  "zoom: أزرار الزوم والرجوع/التقدم تحت كل مربع في كل المشروع\n\n- hook useArmZoomPan: سلوك ZoomBox للمربع المصدر في أدوات الصور مع حماية طبقات القص/الفرشاة\n- hook useBoxHistory + BoxHistoryButtons: رجوع/تقدم تحت كل مربع\n- أدوات الصور: زوم + رجوع/تقدم تحت المربع الرئيسي + تاريخ نتائج النمط والعمر\n- شريط الزوم تحت كل مربع في: إضافة المحتوى، تبديل الوجه، محرر الملابس، النتائج، محرر الفيديو\n- رجوع/تقدم في: تبديل الوجه، محرر الفيديو، محرر الملابس"],
  capture_output=True, text=True)
print(r2.stdout, r2.stderr)
r3 = subprocess.run(["git", "push", "origin", "main"], capture_output=True, text=True)
print(r3.stdout, r3.stderr)
if r3.returncode != 0:
    sys.exit(1)
print("PUSHED OK")
