"use client";

/**
 * pollTaskResult — استقصاء مهمة خلفية حتى اكتمالها (جانب الواجهة).
 *
 * لماذا؟ (بلاغ المالك 2026-11-26 «ما زال فشل تركيب الرأس» + لقطة HTTP 502):
 * العمليات الطويلة (تركيب الرأس بالتحسين التوليدي، التحسين ULTRA/4K) كانت
 * طلبات HTTP متزامنة واحدة تدوم دقائق — بوابة المعاينة تقطعها بعد ~100 ثانية
 * وتظهر «Error: HTTP 502» رغم أن العملية نفسها سليمة على الخادم. الحل: المسار
 * يعيد { taskId } فورًا (وضع async:true) والواجهة تستقصي /api/task/status
 * حتى done/error — لا طلب طويل ولا قطع من البوابة.
 *
 * آمن ضد انقطاعات الشبكة العابرة (يتجاهل فشل الاستقصاء ويكمل)، ويقبع على
 * 404 «Task not found» العابر (التنظيف لم يمس مهمة نشطة بفضل تمديد
 * الاحتفاظ إلى 40 دقيقة).
 */
export async function pollTaskResult(
  taskId: string,
  timeoutMs = 15 * 60_000
): Promise<any> {
  const t0 = Date.now();
  for (;;) {
    if (Date.now() - t0 > timeoutMs) {
      throw new Error("انتهت مهلة انتظار العملية الخلفية — أعد المحاولة");
    }
    await new Promise((r) => setTimeout(r, 3000));
    let d: any = null;
    try {
      const r = await fetch(`/api/task/status?id=${encodeURIComponent(taskId)}`, {
        cache: "no-store",
      });
      d = await r.json().catch(() => null);
    } catch {
      continue; // انقطاع شبكة عابر — كمل الاستقصاء
    }
    if (!d) continue;
    if (d.status === "done") return d.result ?? d;
    if (d.status === "error") throw new Error(d.error || "فشلت العملية في الخلفية");
    // pending/running → كمل
  }
}
