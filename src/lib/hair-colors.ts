/**
 * hair-colors.ts — درجات ألوان الشعر لميزة «اختيار لون الشعر عند نزع
 * غطاء الرأس» (طلب المالك 2026-11-18): قائمة منسدلة بكل الدرجات الطبيعية
 * والفنية، مرتبطة برقم المربع (الشخص المربوط) عند اختيار «نزعه وإظهار
 * الشعر» — مربع 1 أسود ومربع 2 بني ومربع 3 أحمر…الخ.
 *
 * الملف مشترك بين الواجهة (القائمة المنسدلة) والخادم (بند البرومبت) حتى
 * تظل المعرّفات والتسميات والدرجات (hex) متطابقة في الطرفين.
 */

export type HairColor = {
  /** معرّف ثابت يُرسل في الطلب ويُخزّن — الإنجليزية قصيرة بدون مسافات. */
  id: string;
  /** التسمية العربية في القائمة المنسدلة. */
  ar: string;
  /** المصطلح الإنجليزي الدقيق لبند البرومبت (النموذج يفهم الإنجليزية أفضل). */
  en: string;
  /** الدرجة المرجعية للعرض (نقطة اللون في القائمة) وتوجيه النموذج. */
  hex: string;
};

/** «طبيعي» = اللون الطبيعي للشخص كما يرسمه النموذج (لا بند تلوين). */
export const HAIR_COLOR_NATURAL_ID = "natural";

export const HAIR_COLORS: HairColor[] = [
  { id: "natural",       ar: "اللون الطبيعي للشخص", en: "the person's own natural hair color",            hex: "" },
  { id: "black",         ar: "أسود",                 en: "jet black",                                       hex: "#0e0e10" },
  { id: "softBlack",     ar: "أسود ناعم (فحمي)",     en: "soft charcoal black",                             hex: "#26262b" },
  { id: "darkBrown",     ar: "بني داكن",             en: "dark brown",                                      hex: "#3b2314" },
  { id: "brown",         ar: "بني",                  en: "medium brown",                                    hex: "#5a3825" },
  { id: "lightBrown",    ar: "بني فاتح",             en: "light brown",                                     hex: "#8a5a33" },
  { id: "chestnut",      ar: "كستنائي",              en: "chestnut brown",                                  hex: "#6e3b1f" },
  { id: "darkBlonde",    ar: "أشقر داكن",            en: "dark blonde",                                     hex: "#a97e4f" },
  { id: "goldenBlonde",  ar: "أشقر ذهبي",            en: "golden blonde",                                   hex: "#d4a55f" },
  { id: "blonde",        ar: "أشقر",                 en: "light blonde",                                    hex: "#e3c48e" },
  { id: "platinum",      ar: "أشقر بلاتيني",         en: "platinum blonde",                                 hex: "#e8e0cf" },
  { id: "ashBrown",      ar: "بني رمادي (اش)",       en: "ash brown",                                       hex: "#7d6b5d" },
  { id: "ashGray",       ar: "رمادي",                en: "ash gray",                                        hex: "#9aa0a6" },
  { id: "silver",        ar: "فضي لامع",             en: "silvery metallic gray",                           hex: "#cfd3d6" },
  { id: "white",         ar: "أبيض ثلجي",            en: "snow white",                                      hex: "#eceff1" },
  { id: "copper",        ar: "نحاسي",                en: "copper",                                          hex: "#b4551d" },
  { id: "auburn",        ar: "أحمر كستنائي",         en: "auburn",                                          hex: "#7e2a18" },
  { id: "ginger",        ar: "أحمر زنجبيلي",         en: "ginger red",                                      hex: "#a83a1e" },
  { id: "fireRed",       ar: "أحمر ناري",            en: "vivid fire-engine red",                           hex: "#c62828" },
  { id: "burgundy",      ar: "بورجوندي (خمري)",      en: "deep burgundy",                                   hex: "#6d1b2c" },
  { id: "pink",          ar: "وردي",                 en: "pastel pink",                                     hex: "#e57f9c" },
  { id: "hotPink",       ar: "وردي فاقع",            en: "hot pink",                                        hex: "#e04a86" },
  { id: "purple",        ar: "بنفسجي",               en: "royal purple",                                    hex: "#7b3fa0" },
  { id: "lavender",      ar: "لافندر",               en: "soft lavender",                                   hex: "#b39ddb" },
  { id: "blue",          ar: "أزرق",                 en: "deep blue",                                       hex: "#2f6fb3" },
  { id: "teal",          ar: "أزرق مخضر (تيل)",      en: "teal",                                            hex: "#1f8a8a" },
  { id: "green",         ar: "أخضر",                 en: "emerald green",                                   hex: "#3f9b46" },
];

const BY_ID = new Map(HAIR_COLORS.map((c) => [c.id, c]));

/** جلب درجة صالحة — أي قيمة غير معروفة تعود «طبيعي» (أمان في الطرفين). */
export function getHairColor(id: string | undefined | null): HairColor {
  return (id && BY_ID.get(id)) || BY_ID.get(HAIR_COLOR_NATURAL_ID)!;
}

/** هل المعرّف درجة معروفة؟ (لتحقق الخادم من الطلب). */
export function isKnownHairColor(id: string): boolean {
  return BY_ID.has(id);
}
