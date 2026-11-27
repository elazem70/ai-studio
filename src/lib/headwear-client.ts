"use client";
import { useHeadwearStore } from "@/stores/headwear-store";

/**
 * postWithHeadwearConfirm — مساعد موحّد لكل الخدمات التوليدية (طلب المالك
 * 2026-11-15: تعميم سؤال غطاء الرأس على كل الخدمات).
 *
 * يرسل POST، وإن ردّ الخادم { needsConfirmation: true } (المصدر له غطاء
 * رأس والمرجع بلا غطاء — أو خدمة توليدية بصورة واحدة فيها غطاء) يفتح
 * السؤال داخل التطبيق (وليس confirm المتصفح) ويعيد الإرسال مع القرار:
 *   نعم  → keepHeadwear: true   (يبقى الغطاء كما هو)
 *   لا   → keepHeadwear: false  (يُزال ويظهر الشعر الطبيعي)
 *   إلغاء → يعيد null ليتوقف المُستهلك بهدوء.
 */
export async function postWithHeadwearConfirm(
  url: string,
  body: Record<string, unknown>
): Promise<{ r: Response; d: any } | null> {
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  let r = await post();
  let d = await r.json().catch(() => ({}) as any);
  if (d?.needsConfirmation) {
    const keep = await useHeadwearStore.getState().ask({
      questionAr: d.questionAr || "هل تريد الاحتفاظ بغطاء الرأس في النتيجة؟",
      questionEn: d.questionEn || "Keep the head cover in the result?",
    });
    if (keep === null) return null; // المالك ألغى العملية
    body.keepHeadwear = keep;
    r = await post();
    d = await r.json().catch(() => ({}) as any);
  }
  return { r, d };
}
