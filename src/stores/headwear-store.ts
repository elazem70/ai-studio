"use client";
import { create } from "zustand";

/**
 * headwear-store — نافذة السؤال داخل التطبيق عن غطاء الرأس (طلب المالك
 * 2026-11-15). أي خدمة توليدية تكتشف غطاء رأس يحتاج قرارًا تفتح السؤال
 * داخليًا (وليس confirm المتصفح) وتنتظر جواب المالك: نعم = احتفظ،
 * لا = أزل وأظهر الشعر، إلغاء = إيقاف العملية نهائيًا.
 *
 * ميزة لون الشعر (طلب المالك 2026-11-18): عند اختيار «نزعه وإظهار الشعر»
 * يعرض الشريط قائمة منسدلة بدرجات ألوان الشعر لكل مربع (شخص) متأثر —
 * الألوان تُحفظ هنا في lastHairColors ثم يقرأها headwear-client عند إعادة
 * الإرسال (keys = sourceIndex كنص، قيم = معرّف الدرجة من hair-colors.ts).
 */

type PendingHeadwearAsk = {
  questionAr: string;
  questionEn: string;
  /** الأشخاص المتأثرين (من خدمة تبديل الملابس فقط) — لكل مربع قائمة لون
   *  منسدلة عند اختيار النزع. بلا قائمة = سلوك النزع المباشر القديم. */
  persons?: Array<{ sourceIndex: number; labelAr: string; labelEn: string }>;
  resolve: (v: boolean | null) => void;
};

type HeadwearState = {
  pending: PendingHeadwearAsk | null;
  /** ألوان الشعر المختارة لآخر قرار نزع (sourceIndex → معرّف الدرجة).
   *  الشخص بلا اختيار = «طبيعي» فلا يدخل الكائن أصلًا. */
  lastHairColors: Record<string, string>;
  /** يفتح السؤال ويعيد وعدًا يُحل بـ true (نعم) / false (لا) / null (إلغاء). */
  ask: (args: { questionAr: string; questionEn: string; persons?: Array<{ sourceIndex: number; labelAr: string; labelEn: string }> }) => Promise<boolean | null>;
  /** يجيب عن السؤال الحالي (تستدعيه أزرار النافذة). */
  answer: (v: boolean | null) => void;
  /** تأكيد النزع مع ألوان الشعر المختارة لكل مربع (الشريط الموسّع). */
  answerRemovalWithColors: (colors: Record<string, string>) => void;
};

export const useHeadwearStore = create<HeadwearState>((set, get) => ({
  pending: null,
  lastHairColors: {},
  ask: (args) =>
    new Promise<boolean | null>((resolve) => {
      // لو وُجد سؤال معلق قديم أغلقه بإلغاء حتى لا تتراكم الأوابد
      const prev = get().pending;
      if (prev) prev.resolve(null);
      set({ pending: { ...args, resolve }, lastHairColors: {} });
    }),
  answer: (v) => {
    const p = get().pending;
    if (p) p.resolve(v);
    set({ pending: null });
  },
  answerRemovalWithColors: (colors) => {
    const p = get().pending;
    if (p) p.resolve(false); // false = نزع الغطاء (نفس مسار القرار القديم)
    set({ pending: null, lastHairColors: colors });
  },
}));
