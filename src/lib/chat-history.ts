/**
 * chat-history — مساعد الواجهة لحفظ واستعادة رسائل الوكيل الذكي على الخادم.
 *
 * (إصلاح 2026-11-16) الرسائل كانت تختفي لأنها في ذاكرة الصفحة فقط:
 * تحديث الصفحة أو تغيّر عنوان المعاينة أو إعادة تشغيل الخدمة يمحوها.
 * الآن كل رسالة تُرسل للخادم فور ظهورها وتُستعاد عند فتح الصفحة.
 */

export interface HistoryMsg {
  id: string;
  role: "user" | "agent" | "assistant";
  text: string;
  detail?: string;
  at: number;
}

export type ChatSurface = "composer" | "agent";

/** استعادة آخر رسائل المحادثة من الخادم (الأقدم أولًا) */
export async function loadChatHistory(surface: ChatSurface, limit = 40): Promise<HistoryMsg[]> {
  try {
    const r = await fetch(`/api/chat/history?surface=${surface}&limit=${limit}`, { cache: "no-store" });
    if (!r.ok) return [];
    const d = await r.json();
    return Array.isArray(d?.messages) ? d.messages : [];
  } catch {
    return [];
  }
}

/** حفظ رسالة واحدة — إرسال صامت لا يعطل الواجهة عند فشله */
export function saveChatMessage(
  surface: ChatSurface,
  msg: { role: string; text: string; detail?: string },
): void {
  void fetch("/api/chat/history", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ surface, role: msg.role, text: msg.text, detail: msg.detail }),
  }).catch(() => {});
}

/** بدء محادثة جديدة — حذف تاريخ السطح من الخادم */
export function clearChatHistory(surface: ChatSurface): void {
  void fetch(`/api/chat/history?surface=${surface}`, { method: "DELETE" }).catch(() => {});
}
