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
 *
 * ميزة لون الشعر (طلب المالك 2026-11-18 — خدمة تبديل الملابس): رد الخادم
 * يصل مع pairs[] تحمل sourceIndex لكل مربع متأثر، فيعرض الشريط لكل مربع
 * قائمة درجات لون الشعر عند اختيار النزع — والدرجات المختارة تُعاد في
 * body.hairColors ({"0": "black", "1": "brown"}). الشخص بلا اختيار =
 * لون طبيعي فلا يدخل الكائن.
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
    // الأشخاص المتأثرون (تبديل الملابس متعدد الأشخاص): من pairs مباشرة —
    // والشخص الواحد في تبديل الملابس: مربع افتراضي واحد (index 0).
    const isSwap = d.service === "garment-swap";
    const persons = isSwap
      ? Array.isArray(d.pairs) && d.pairs.length
        ? d.pairs.map((p: any) => ({
            sourceIndex: Number(p.sourceIndex) || 0,
            labelAr: `المربع رقم ${(Number(p.sourceIndex) || 0) + 1}`,
            labelEn: `box ${(Number(p.sourceIndex) || 0) + 1}`,
          }))
        : [{ sourceIndex: 0, labelAr: "المربع رقم 1", labelEn: "box 1" }]
      : undefined;
    const keep = await useHeadwearStore.getState().ask({
      questionAr: d.questionAr || "هل تريد الاحتفاظ بغطاء الرأس في النتيجة؟",
      questionEn: d.questionEn || "Keep the head cover in the result?",
      persons,
    });
    if (keep === null) return null; // المالك ألغى العملية
    body.keepHeadwear = keep;
    if (keep === false) {
      // ألوان الشعر المختارة من الشريط الموسّع (خدمة تبديل الملابس فقط)
      const colors = useHeadwearStore.getState().lastHairColors;
      if (isSwap && colors && Object.keys(colors).length) body.hairColors = colors;
    }
    r = await post();
    d = await r.json().catch(() => ({}) as any);
  }
  return { r, d };
}
