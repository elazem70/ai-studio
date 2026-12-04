/**
 * swap-prewarm-cache.ts — كاش قرصي للتجهيز المسبق في تبديل الملابس
 * (منقول من آخر نسخة v13.1.0 في مستودع المالك — بلاغ «لماذا تنتهي الحصة
 * بسرعة»): استخراج المرجع + وصفه لا يعتمدان على النتيجة المطلوبة — نفس
 * الصور = نفس المخرجات. تخزينها على القرص يجعل كل مهمة تالية على نفس
 * الصور تبدأ من خطوة التبديل مباشرة دون حرق نداءي المزوّد (توفير حتى
 * 6 نداءات/مهمة — علاج مباشر لتقييد 429 المزمن).
 *
 * المفتاح = هشاش محتوى الملف (sha256 مقصوص) + أعلى صندوق الشخص — أي
 * تغيير في الصورة يبطل المفتاح تلقائيًا. عمر الإدخال أسبوع واحد.
 * الكاش تحسين لا شرط: أي فشل قراءة/كتابة يُتجاهل بصمت.
 */
import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { dataRootSync } from "@/lib/security/resolve-file-path";

const DISK_CACHE_DIR = path.join(dataRootSync(), "prewarm-cache");
const DISK_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // أسبوع

export type PrewarmGarmentEntry = { garmentUrl: string | null; description: string };

/** هشاش محتوى الملف — 24 حرفًا من sha256 تكفي عمليًا وتقصّر اسم الملف. */
async function fileKey(absPath: string): Promise<string | null> {
  try {
    const buf = await fs.readFile(absPath);
    return createHash("sha256").update(buf).digest("hex").slice(0, 24);
  } catch {
    return null;
  }
}

async function readDiskJson(name: string): Promise<any | null> {
  try {
    const raw = await fs.readFile(path.join(DISK_CACHE_DIR, name), "utf8");
    const j = JSON.parse(raw);
    if (Date.now() - (j.t ?? 0) > DISK_CACHE_TTL_MS) return null;
    return j;
  } catch {
    return null;
  }
}

async function writeDiskJson(name: string, data: object): Promise<void> {
  try {
    await fs.mkdir(DISK_CACHE_DIR, { recursive: true });
    await fs.writeFile(path.join(DISK_CACHE_DIR, name), JSON.stringify({ t: Date.now(), ...data }));
  } catch { /* الكاش تحسين لا شرط */ }
}

/** اقرأ نتيجة (استخراج + وصف) مرجع مُخزّنة سابقًا لنفس الصورة والشخص. */
export async function loadGarmentDiskCache(
  refAbs: string,
  bboxTop: number
): Promise<PrewarmGarmentEntry | null> {
  const fk = await fileKey(refAbs);
  if (!fk) return null;
  const j = await readDiskJson(`g-${fk}-${Math.round(bboxTop * 1000)}.json`);
  return j && typeof j.garmentUrl === "string"
    ? { garmentUrl: j.garmentUrl as string, description: String(j.description ?? "") }
    : null;
}

/** خزّن نتيجة (استخراج + وصف) لمرجع مُنجز — لا تُخزَّن إلا نتيجة استخراج حقيقية. */
export async function saveGarmentDiskCache(
  refAbs: string,
  bboxTop: number,
  entry: PrewarmGarmentEntry
): Promise<void> {
  const fk = await fileKey(refAbs);
  if (!fk || !entry.garmentUrl) return;
  await writeDiskJson(`g-${fk}-${Math.round(bboxTop * 1000)}.json`, entry);
}
