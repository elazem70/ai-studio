"use client";

import { useRef, useState, useCallback, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { compressForUpload } from "@/lib/upload-client";
import {
  Download, Printer, Undo2, Redo2, Upload, X, Loader2, Plus, Images,
} from "lucide-react";
import { useComposerStore, toUploadedImage, type ComposerBox } from "./store";
import { EnhanceQualityButtons, type EnhancedResult } from "@/components/shared/enhance-quality-buttons";
import { ZoomBox } from "@/components/shared/zoom-box";

const TITLES: Record<ComposerBox, { title: string; hint: string }> = {
  source: { title: "صور المصدر", hint: "أشخاصك — يمكن رفع أكثر من صورة" },
  reference: { title: "الصور المرجعية", hint: "أشخاص آخرين — أو اذكر شخصية بالاسم في الدردشة" },
  result: { title: "النتيجة", hint: "الصورة المبنية بواسطة الوكيل" },
};

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25MB — نفس حد الخادم

// كشف الصيغة من البايتات — الآيفون قد يرسل HEIC بنوع image/* والخادم يرفضه،
// وبعض المتصفحات ترسل type فارغًا لملفات صحيحة — فنفسنص بناءً على المحتوى.
const SNIFF: { magic: (b: Uint8Array) => boolean }[] = [
  { magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff }, // jpeg
  { magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 }, // png
  { magic: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 }, // gif
  { magic: (b) => b[0] === 0x42 && b[1] === 0x4d }, // bmp
  { magic: (b) => b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a }, // tiff II
  { magic: (b) => b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 }, // tiff MM
  { magic: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 }, // webp
];

/** "ok" = صورة مدعومة، "heic" = HEIC/HEIF/AVIF (غير مدعومة من الخادم)، "unknown" = غير معروف */
async function sniffImage(file: File): Promise<"ok" | "heic" | "unknown"> {
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (head.length >= 12 && String.fromCharCode(...head.slice(4, 8)) === "ftyp") {
      const brand = String.fromCharCode(...head.slice(8, 12)).toLowerCase();
      if (/^(heic|heix|hevc|mif1|msf1|avif)/.test(brand)) return "heic";
    }
    return SNIFF.some((s) => s.magic(head)) ? "ok" : "unknown";
  } catch {
    return "unknown";
  }
}

/** رسالة خطأ عربية واضحة من استجابة الرفع — لا نعرض مفاتيح الترجمة الخام أبدًا */
function uploadErrorMessage(status: number, d: any): string {
  if (status === 413) return "الصورة أكبر من 25 ميجابايت — صغّر حجمها ثم أعد المحاولة";
  if (status === 415) return d?.message || "صيغة الصورة غير مدعومة — استخدم JPG أو PNG أو WEBP";
  if (status === 400) return d?.message || "تعذّر قراءة الصورة — تأكد أن الملف صورة سليمة";
  if (status === 401 || status === 403) return "انتهت الجلسة — حدّث الصفحة ثم أعد المحاولة";
  return d?.message || "فشل الرفع — أعد المحاولة";
}

/** رفع ملف واحد مع إعادة محاولة تلقائية عند انقطاع الشبكة أو أخطاء الخادم المؤقتة */
async function uploadOne(file: File): Promise<any> {
  let lastMsg = "فشل الرفع — أعد المحاولة";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 800 : 2000));
    try {
      const fd = new FormData();
      fd.append("file", await compressForUpload(file));
      const r = await fetch("/api/images/upload", { method: "POST", body: fd });
      if (r.status >= 500) {
        lastMsg = "خطأ مؤقت في الخادم — جارٍ إعادة المحاولة…";
        continue;
      }
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.url) {
        lastMsg = uploadErrorMessage(r.status, d);
        if (r.status >= 500) continue;
        throw new Error(lastMsg);
      }
      return d;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      // خطأ شبكة حقيقي → أعد المحاولة؛ خطأ أعمال (رمينا من uploadErrorMessage) → أوقف فورًا
      if (msg && !/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) throw e;
      lastMsg = "تعذر الاتصال بالخادم — تحقق من الإنترنت وأعد المحاولة";
    }
  }
  throw new Error(lastMsg);
}

/* ============================== صندوق الصورة بنظام الزوم الموحّد ============================== */

/**
 * الصورة الكبيرة داخل مربعات الإضافة — تستخدم ZoomBox المشترك:
 * زوم بعجلة الماوس 1%..5000% بعد نقرة تفعيل + مسك الصورة بالماوس وسحبها
 * لأعلى/أسفل/ليسار/يمين أثناء وضع التكبير (نفس نظام المشروع كله).
 */

/**
 * مربع صورة الوكيل — نظام العرض الكبير بنفس نظام صفحة الاستوديو:
 *  - صورة واحدة كبيرة في الأعلى (الصورة المحددة) بعرض كامل وزوم حقيقي.
 *  - التعدد: شريط مصغّرات تحت الصورة الكبيرة (نقر = عرض الصورة كبيرة)،
 *    مع زر إزالة لكل مصغّرة وزر «إضافة» في نهاية الشريط (حتى 4 صور).
 *  - الأزرار تحت كل مربع: جودات التحسين الخمسة (HD/FullHD/2K/4K/ULTRA)، حفظ، طباعة، رجوع، تقدم.
 */
export function ComposerImageBox({ box }: { box: ComposerBox }) {
  const isMulti = box !== "result";
  const multi = useComposerStore((s) => (isMulti ? s[box as "source" | "reference"] : null));
  const single = useComposerStore((s) => (isMulti ? null : s.result));
  const addItem = useComposerStore((s) => s.addItem);
  const removeItem = useComposerStore((s) => s.removeItem);
  const replaceItem = useComposerStore((s) => s.replaceItem);
  const selectItem = useComposerStore((s) => s.selectItem);
  const clearMultiBox = useComposerStore((s) => s.clearMultiBox);
  const multiUndo = useComposerStore((s) => s.multiUndo);
  const multiRedo = useComposerStore((s) => s.multiRedo);
  const setImage = useComposerStore((s) => s.setImage);
  const clearBox = useComposerStore((s) => s.clearBox);
  const boxUndo = useComposerStore((s) => s.boxUndo);
  const boxRedo = useComposerStore((s) => s.boxRedo);

  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const printFrame = useRef<HTMLIFrameElement | null>(null);

  const { title, hint } = TITLES[box];

  // حالة موحّدة للعرض
  const items = isMulti ? multi!.items : single!.img ? [single!.img!] : [];
  const selectedIdx = isMulti ? Math.min(multi!.selected, Math.max(0, items.length - 1)) : 0;
  const selectedImg = items[selectedIdx] ?? null;

  const canUndo = isMulti ? multi!.idx > 0 : single!.idx > 0;
  const canRedo = isMulti ? multi!.idx < multi!.history.length - 1 : single!.idx < single!.history.length - 1;

  const doUndo = () => (isMulti ? multiUndo(box as "source" | "reference") : boxUndo("result"));
  const doRedo = () => (isMulti ? multiRedo(box as "source" | "reference") : boxRedo("result"));
  const doClear = () => (isMulti ? clearMultiBox(box as "source" | "reference") : clearBox("result"));

  // ---------- رفع صورة (يدعم عدة ملفات دفعة واحدة + تحقق + إعادة محاولة) ----------
  const upload = useCallback(
    async (files: File[]) => {
      if (!files.length) {
        toast.error("اختر ملف صورة صالحًا");
        return;
      }
      // حد المربع المتعدد — تنبيه فوري بدل تجاهل صامت. مربع النتيجة يستبدل
      // الصورة بالملف الجديد تلقائيًا (setImage) فلا نمنعه أبدًا.
      const used = isMulti ? (multi?.items.length ?? 0) : 0;
      const free = isMulti ? 4 - used : 1;
      if (free <= 0) {
        toast.warning(`الحد الأقصى 4 صور في «${title}» — احذف صورة أولًا ثم أعد الرفع`);
        return;
      }
      const picked = files.slice(0, free);
      const imgs: File[] = [];
      for (const f of picked) {
        if (f.size <= 0) {
          toast.error(`«${f.name}» ملف فارغ`);
          continue;
        }
        if (f.size > MAX_UPLOAD_BYTES) {
          toast.error(`«${f.name}» أكبر من 25 ميجابايت — صغّر حجمها ثم أعد المحاولة`);
          continue;
        }
        const sniff = await sniffImage(f);
        if (sniff === "heic") {
          toast.error(`«${f.name}» بصيغة HEIC غير المدعومة — حوّلها إلى JPG ثم أعد الرفع`);
          continue;
        }
        if (sniff === "unknown" && !f.type.startsWith("image/")) {
          toast.error(`«${f.name}» ليس ملف صورة صالحًا`);
          continue;
        }
        imgs.push(f);
      }
      if (!imgs.length) return; // رسائل الخطأ أُظهرت أعلاه لكل ملف
      setUploading(true);
      try {
        for (const file of imgs) {
          const d = await uploadOne(file);
          if (isMulti) addItem(box as "source" | "reference", d);
          else setImage("result", d, "upload");
        }
        toast.success(isMulti ? `تمت إضافة ${imgs.length > 1 ? `${imgs.length} صور` : "الصورة"} إلى ${title}` : `تم رفع ${title}`);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "فشل الرفع");
      } finally {
        setUploading(false);
      }
    },
    [box, isMulti, multi, addItem, setImage, title]
  );

  // ---------- الحفظ (المتعدد: كل الصور — الفردي: الصورة) ----------
  const save = useCallback(async () => {
    if (!items.length) return;
    const list = isMulti && items.length > 1 ? items : [selectedImg ?? items[0]];
    try {
      for (const img of list) {
        if (!img) continue;
        const r = await fetch(img.url);
        const b = await r.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(b);
        a.download = img.name || "image.png";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        await new Promise((res) => setTimeout(res, 350));
      }
    } catch {
      toast.error("تعذر الحفظ");
    }
  }, [items, isMulti, selectedImg]);

  // ---------- الطباعة (iframe مخفي — بدون نوافذ منبثقة) ----------
  const print = useCallback(() => {
    if (!selectedImg) return;
    try {
      if (printFrame.current) printFrame.current.remove();
      const f = document.createElement("iframe");
      f.style.cssText = "position:fixed;right:-10000px;bottom:0;width:800px;height:600px;border:0;";
      document.body.appendChild(f);
      printFrame.current = f;
      const doc = f.contentWindow?.document;
      if (!doc) return;
      doc.open();
      doc.write(
        `<!doctype html><html dir="rtl"><head><title>طباعة</title></head>` +
          `<body style="margin:0;display:flex;align-items:center;justify-content:center;">` +
          `<img src="${selectedImg.url}" style="max-width:100%;max-height:96vh;object-fit:contain" ` +
          `onload="window.focus();window.print();"></body></html>`
      );
      doc.close();
      setTimeout(() => f.remove(), 60000);
    } catch {
      toast.error("تعذر بدء الطباعة");
    }
  }, [selectedImg]);

  useEffect(() => () => printFrame.current?.remove(), []);

  const hasAddTile = isMulti && items.length < 4;

  return (
    <section
      className="studio-panel rounded-2xl border border-border bg-muted/20 p-3 flex flex-col gap-2 min-w-0"
      aria-label={title}
    >
      {/* رأس المربع */}
      <header className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold truncate flex items-center gap-1.5">
            {title}
            {isMulti && items.length > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground font-normal">
                <Images className="h-3 w-3" />
                {items.length}/4
              </span>
            )}
          </h3>
          <p className="text-[11px] text-muted-foreground truncate">{hint}</p>
        </div>
        {items.length > 0 && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            onClick={doClear}
            title="إزالة كل الصور"
            aria-label="إزالة كل الصور"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </header>

      {/* منطقة العرض الكبير — بنفس نظام صفحة الاستوديو: صورة واحدة كبيرة */}
      <div
        className={`relative rounded-md border overflow-hidden ${
          dragOver ? "border-cyan-500 ring-2 ring-cyan-500/40" : "border-border/60"
        } ${box === "result" && !selectedImg ? "bg-gradient-to-br from-muted/60 to-background" : "bg-muted/30"}`}
        style={{ minHeight: "200px" }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          if (files.length) upload(files);
        }}
        role="img"
        aria-label={items.length ? `${title}: ${items.length} صور` : `${title} — فارغ`}
      >
        {selectedImg ? (
          <div className="p-1">
            <ZoomBox key={selectedImg.id} src={selectedImg.url} alt={selectedImg.name} toolbarPosition="bottom">
              {isMulti && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeItem(box as "source" | "reference", selectedIdx);
                    }}
                    className="absolute top-2 end-2 w-6 h-6 rounded-full bg-background/80 hover:bg-red-500/85 flex items-center justify-center z-30"
                    title={`إزالة الصورة ${selectedIdx + 1}`}
                    aria-label={`إزالة الصورة ${selectedIdx + 1}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                  <span className="absolute bottom-2 start-2 px-2 py-0.5 rounded-full bg-black/65 text-[10px] text-white/90 z-30">
                    شخص {selectedIdx + 1} / {items.length}
                  </span>
                </>
              )}
            </ZoomBox>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="absolute inset-0 min-h-[200px] flex flex-col items-center justify-center gap-2 text-muted-foreground hover:text-foreground transition-colors"
            aria-label={`رفع ${title}`}
          >
            {uploading ? (
              <Loader2 className="h-8 w-8 animate-spin" />
            ) : (
              <>
                <Upload className="h-9 w-9" />
                <span className="text-xs font-medium">اضغط للرفع أو أفلِت الصور هنا{isMulti ? " (حتى 4 صور)" : ""}</span>
                <span className="text-[10px] text-muted-foreground">PNG / JPG / WEBP</span>
              </>
            )}
          </button>
        )}
        {items.length > 0 && uploading && (
          <div className="absolute inset-0 grid place-items-center bg-background/60 z-20 rounded-md">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        )}
      </div>

      {/* شريط الصور المصغّرة — نظام التعدد بنفس نظام صفحة الاستوديو */}
      {isMulti && items.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {items.map((img, i) => (
            <div
              key={`${img.id}-${i}`}
              className={`relative h-14 w-14 shrink-0 rounded-md overflow-hidden ring-2 cursor-pointer transition-all ${
                i === selectedIdx ? "ring-cyan-500 opacity-100" : "ring-transparent opacity-60 hover:opacity-100"
              }`}
              onClick={() => selectItem(box as "source" | "reference", i)}
              title={`عرض شخص ${i + 1}`}
            >
              <img
                src={`${img.url}${img.url.includes("?") ? "&" : "?"}thumb=1`}
                alt={img.name}
                className="h-full w-full object-cover"
                draggable={false}
              />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeItem(box as "source" | "reference", i);
                }}
                className="absolute top-0.5 end-0.5 h-4 w-4 rounded-full bg-black/70 hover:bg-red-500/85 flex items-center justify-center"
                title={`إزالة الصورة ${i + 1}`}
                aria-label={`إزالة الصورة ${i + 1}`}
              >
                <X className="h-2.5 w-2.5 text-white" />
              </button>
            </div>
          ))}
          {hasAddTile && (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="h-14 w-14 shrink-0 rounded-md border border-dashed border-border flex flex-col items-center justify-center gap-0.5 text-muted-foreground hover:text-foreground hover:border-cyan-500/50 transition-colors"
              aria-label="إضافة صورة أخرى"
            >
              <Plus className="h-4 w-4" />
              <span className="text-[9px]">إضافة</span>
            </button>
          )}
        </div>
      )}
      {box === "result" && items.length > 0 && (
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="h-10 px-3 rounded-md border border-dashed border-border flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground hover:border-cyan-500/50 transition-colors"
            aria-label="استبدال الصورة"
            title="رفع صورة بديلة مكان النتيجة الحالية"
          >
            <Plus className="h-3.5 w-3.5" />
            استبدال الصورة
          </button>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple={isMulti}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) upload(files);
          e.currentTarget.value = "";
        }}
        aria-hidden="true"
      />

      {/* أزرار تحسين الجودة الخمسة (HD / FullHD / 2K / 4K / ULTRA) — تحت كل صورة */}
      {selectedImg && (
        <EnhanceQualityButtons
          sourcePath={selectedImg.path}
          variant="compact"
          onEnhanced={(result: EnhancedResult) => {
            const img = toUploadedImage(result, `enhanced-${selectedImg.name}`);
            if (isMulti) replaceItem(box as "source" | "reference", selectedIdx, img);
            else setImage("result", img, "enhance");
          }}
        />
      )}

      {/* شريط الأدوات — الأزرار تحت كل مربع */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" className="h-8 text-xs flex-1 min-w-[64px]" disabled={!items.length} onClick={save} title="حفظ الصور">
          <Download className="h-3.5 w-3.5" />
          حفظ
        </Button>
        <Button size="sm" variant="outline" className="h-8 text-xs flex-1 min-w-[64px]" disabled={!selectedImg} onClick={print} title="طباعة الصورة المحددة">
          <Printer className="h-3.5 w-3.5" />
          طباعة
        </Button>
        <div className="flex items-center gap-1.5 ms-auto">
          <Button
            size="sm"
            variant="outline"
            className="h-8 w-8 p-0"
            disabled={!canUndo}
            onClick={doUndo}
            title="الرجوع خطوة"
            aria-label="الرجوع"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 w-8 p-0"
            disabled={!canRedo}
            onClick={doRedo}
            title="التقدم خطوة"
            aria-label="التقدم"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </section>
  );
}
