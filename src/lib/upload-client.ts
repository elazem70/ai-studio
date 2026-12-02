/**
 * Client-side image compression before upload — 2026-11-10.
 *
 * المشكلة: كل مكوّنات الرفع كانت ترسل الملف الخام كما هو (صور الهاتف 4–8MB)
 * عبر الإنترنت → رفع بطيء جدًا. الحل: تصغير + إعادة ترميز في المتصفح
 * قبل الإرسال (canvas) → ملف ~300–800KB بنفس الجودة المطلوبة للمعالجة.
 *
 * القواعد:
 *  - ملفات ≤ 1.2MB تُرسل كما هي (لا داعي لإعادة ترميز)
 *  - أقصى ضلع 2048px (أكثر من كافٍ لاكتشاف الوجوه وتبديلها والمعالجة)
 *  - الشفافية (alpha) تُحفظ عبر WebP، وإلا JPEG q0.88
 *  - EXIF orientation يُدمج تلقائيًا (imageOrientation: "from-image")
 *  - أي فشل → أعد الملف الأصلي (الخادم يتحقق ويرفض برسالة عربية مناسبة)
 */

const MAX_EDGE = 2048;
const SKIP_SMALLER_THAN = 1.2 * 1024 * 1024; // 1.2MB
const JPEG_QUALITY = 0.88;
const WEBP_QUALITY = 0.9;

/** هل الصورة تحتوي شفافية فعليًا؟ (فحص عيّنة مصغّرة 64x64 — سريع وموثوق عمليًا) */
function bitmapHasAlpha(bmp: CanvasImageSource, w: number, h: number): boolean {
  try {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(bmp, 0, 0, w, h, 0, 0, 64, 64);
    const d = ctx.getImageData(0, 0, 64, 64).data;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] < 250) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function decode(file: File): Promise<{ bmp: ImageBitmap | HTMLImageElement; w: number; h: number; revoke?: () => void } | null> {
  // المسار الحديث: createImageBitmap مع دمج اتجاه EXIF
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { bmp, w: bmp.width, h: bmp.height };
    } catch {
      /* fallback أدناه */
    }
  }
  // Fallback: عنصر Image (Safari القديم) — EXIF لا يُدمج هنا لكنه fallback نادر
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ bmp: img, w: img.naturalWidth, h: img.naturalHeight, revoke: () => URL.revokeObjectURL(url) });
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), mime, quality));
}

/**
 * اضغط صورة قبل الرفع. يعيد الملف الأصلي إذا:
 * كان صغيرًا بالفعل، أو فشل فك الترميز (HEIC مثلًا — الخادم يرفضه برسالة واضحة)،
 * أو كانت إعادة الترميز ستكبّر الحجم.
 */
export async function compressForUpload(file: File): Promise<File> {
  try {
    if (file.size <= SKIP_SMALLER_THAN) return file;
    if (file.type === "image/gif") return file; // متحركة — لا تلمسها

    const decoded = await decode(file);
    if (!decoded) return file;
    const { bmp, w, h, revoke } = decoded;

    const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext("2d");
    if (!ctx) { revoke?.(); return file; }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, w, h, 0, 0, tw, th);
    (bmp as ImageBitmap).close?.();
    revoke?.();

    const alpha = file.type === "image/png" || file.type === "image/webp"
      ? bitmapHasAlpha(canvas, tw, th)
      : false;

    let mime = alpha ? "image/webp" : "image/jpeg";
    let blob = await toBlob(canvas, mime, alpha ? WEBP_QUALITY : JPEG_QUALITY);
    // متصفح لا يدعم webp في canvas.toBlob → أعِد المحاولة بصيغة مناسبة
    if (!blob && alpha) { mime = "image/png"; blob = await toBlob(canvas, mime); }
    if (!blob) { mime = "image/jpeg"; blob = await toBlob(canvas, mime, JPEG_QUALITY); }
    if (!blob) return file;
    if (blob.size >= file.size) return file; // الضغط قد كبّر الملف → الأصل أفضل

    const base = (file.name || "image").replace(/\.[^.]+$/, "");
    const ext = mime === "image/webp" ? "webp" : mime === "image/png" ? "png" : "jpg";
    const out = new File([blob], `${base}.${ext}`, { type: mime });
    return out.size < file.size ? out : file;
  } catch {
    return file;
  }
}

/** إلحاق ملف (مضغوط) إلى FormData — نفس التوقيع المستخدم في كل نقاط الرفع */
export async function appendCompressed(fd: FormData, file: File, field = "file"): Promise<void> {
  fd.append(field, await compressForUpload(file));
}
