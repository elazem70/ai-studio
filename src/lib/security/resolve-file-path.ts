import { promises as fs } from "fs";
import path from "path";
export async function resolveFilePath(input: string): Promise<string> {
  if (!input) throw new Error("empty");
  if (input.startsWith("data:") || input.startsWith("http")) return input;
  try { await fs.access(input); return input; } catch {}
  if (input.includes("/home/z/my-project/data/")) {
    const p = input.replace("/home/z/my-project/data/", "/home/z/my-project/.next/standalone/data/");
    try { await fs.access(p); return p; } catch {}
  }
  // "data/uploads/x.png" (شكل path الذي يعيده رفع الصور) — نزيل بادئة
  // "data/" حتى لا يصبح البحث data/data/uploads داخل جذور البيانات.
  const raw = input.startsWith("/") ? input.slice(1) : input;
  const rel = raw === "data" || raw.startsWith("data/") ? raw.slice(5) : raw;
  /* شبكة الإنقاذ من مرآة var (بلاغ المالك 2026-11-16 «فشل تحميل الملابس»:
   * مهمة تبديل فشلت بـ "File not found: data/uploads/mwj8r4fn-…jpg" بينما
   * الملف نفسه موجود كاملًا في مرآة الحارس var/uploads (نسخة git الدورية).
   * ملفات جلسة قديمة حذفها تنظيف/جلسة جديدة وتبقى مرجعياتها في حالة
   * الصفحة → كان الفشل نهائيًا. الآن: آخر مرشح هو مرآة var، وعند العثور
   * فيه نُعيد الملف إلى جذر data القانوني (شفاء ذاتي) فتُكمل الجلسة نفسها
   * بلا إعادة رفع، وكل القراءات التالية مباشرة من data. */
  const mirrorPath = path.join("/home/z/my-project/var", rel);
  for (const c of [
    path.join("/home/z/my-project/.next/standalone/data", rel),
    path.join("/home/z/my-project/data", rel),
    path.join(process.cwd(), "data", rel),
    mirrorPath,
  ]) {
    try {
      await fs.access(c);
      // شفاء ذاتي: الملف في المرآة فقط → انسخه لمكانه القانوني في data
      if (c === mirrorPath) {
        try {
          const canonical = path.join("/home/z/my-project/data", rel);
          await fs.mkdir(path.dirname(canonical), { recursive: true });
          await fs.copyFile(mirrorPath, canonical);
          console.log(`[resolve-file-path] self-healed from mirror: ${rel}`);
          return canonical;
        } catch { /* النسخ فشل — المرآة نفسها صالحة للقراءة */ }
      }
      return c;
    } catch {}
  }
  throw new Error("File not found: " + input);
}
export async function resolveDataRoot(): Promise<string> {
  // المجلد الأول ثابت خارج .next — إعادة البناء تمسح .next/standalone
  // كاملاً بما فيه data/uploads (شكوى المالك 2026-11-06: صور جلسة المستخدم
  // اختفت بعد أي نشر جديد فأصبح التحديد يرد «الصورة غير موجودة»).
  const candidates = ["/home/z/my-project/data", path.join(process.cwd(), "data"), "/home/z/my-project/.next/standalone/data"];
  for (const c of candidates) { try { await fs.mkdir(c, { recursive: true }); return c; } catch {} }
  return path.join(process.cwd(), "data");
}
/**
 * نسخة متزامنة من resolveDataRoot لمستدعيات مستوى الوحدة (module-level consts).
 * السيرفر المستقل (standalone) يعمل بـ cwd = .next/standalone، لذا أي كتابة
 * عبر process.cwd()/data تذهب إلى .next/standalone/data التي (1) لا يراها
 * مسارا الخدمة /results و /uploads اللذان يستخدمان resolveDataRoot، و(2) تُمسح
 * بالكامل عند كل إعادة بناء (شكوى المالك: اختفاء النتائج بعد النشر).
 * الجذر الثابت /home/z/my-project/data هو المرجع الدائم للكتابة والقراءة.
 */
export function dataRootSync(): string {
  return "/home/z/my-project/data";
}
export function pathToUrl(p: string): string {
  return p.startsWith("data:") ? p : "/" + p.replace("/home/z/my-project/.next/standalone/data", "").replace("/home/z/my-project/data", "").replace(/^\/+/, "");
}
