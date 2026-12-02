/**
 * usage tracking — تتبع استخدام الخدمات (طلب المالك 2026-11-11:
 * «تقرير الاستخدام للمشروع واستخدام كل خدمة والخدمة الأكثر استخدامًا»).
 *
 * يكتب في جدول UsageStat الذي كان موجودًا في المخطط لكن لا يكتبه أي كود
 * (كان فارغًا تمامًا). التتبع fire-and-forget: لا يبطئ المسار ولا يفشله
 * أبدًا — أي خطأ يُبتلع بصمت.
 *
 * serviceKey  — مفتاح الخدمة مثل "garment_swap" | "video_trim" | "upload"
 * ok          — نجاح العملية (افتراضي true)
 * ms          — مدة التنفيذ بالمللي ثانية (اختياري)
 *
 * التاريخ بتوقيت الرياض (+3) حتى يتطابق التقرير اليومي مع يوم المستخدم.
 */

import { db } from "@/lib/db";

export type UsageKey =
  | "garment_swap"
  | "face_swap"
  | "image_tools"
  | "image_expand"
  | "image_convert"
  | "upload"
  | "video_enhance"
  | "video_convert"
  | "video_trim"
  | "video_split"
  | "video_merge"
  | "video_face_swap"
  | "video_ai"
  | "video_compose"
  | "voice_asr"
  | "voice_tts"
  | "prompt_enhance"
  | "chat"
  | "auth"
  | string;

function todayRiyadh(): string {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

export function trackUsage(
  serviceKey: UsageKey,
  opts: { ok?: boolean; ms?: number } = {}
): void {
  const { ok = true, ms } = opts;
  const date = todayRiyadh();
  db.usageStat
    .upsert({
      where: { serviceKey_date: { serviceKey, date } },
      create: {
        serviceKey,
        date,
        sessionCount: 1,
        successCount: ok ? 1 : 0,
        errorCount: ok ? 0 : 1,
        totalMs: ms ?? 0,
      },
      update: {
        sessionCount: { increment: 1 },
        successCount: ok ? { increment: 1 } : undefined,
        errorCount: ok ? undefined : { increment: 1 },
        totalMs: ms ? { increment: ms } : undefined,
      },
    })
    .catch(() => {
      /* لا يُفشل المسار أبدًا — التتبع اختياري */
    });
}
