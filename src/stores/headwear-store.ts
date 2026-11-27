"use client";
import { create } from "zustand";

/**
 * headwear-store — نافذة السؤال داخل التطبيق عن غطاء الرأس (طلب المالك
 * 2026-11-15). أي خدمة توليدية تكتشف غطاء رأس يحتاج قرارًا تفتح السؤال
 * داخليًا (وليس confirm المتصفح) وتنتظر جواب المالك: نعم = احتفظ،
 * لا = أزل وأظهر الشعر، إلغاء = إيقاف العملية نهائيًا.
 */

type PendingHeadwearAsk = {
  questionAr: string;
  questionEn: string;
  resolve: (v: boolean | null) => void;
};

type HeadwearState = {
  pending: PendingHeadwearAsk | null;
  /** يفتح السؤال ويعيد وعدًا يُحل بـ true (نعم) / false (لا) / null (إلغاء). */
  ask: (args: { questionAr: string; questionEn: string }) => Promise<boolean | null>;
  /** يجيب عن السؤال الحالي (تستدعيه أزرار النافذة). */
  answer: (v: boolean | null) => void;
};

export const useHeadwearStore = create<HeadwearState>((set, get) => ({
  pending: null,
  ask: (args) =>
    new Promise<boolean | null>((resolve) => {
      // لو وُجد سؤال معلق قديم أغلقه بإلغاء حتى لا تتراكم الأوابد
      const prev = get().pending;
      if (prev) prev.resolve(null);
      set({ pending: { ...args, resolve } });
    }),
  answer: (v) => {
    const p = get().pending;
    if (p) p.resolve(v);
    set({ pending: null });
  },
}));
