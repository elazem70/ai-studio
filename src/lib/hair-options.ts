/**
 * hair-options.ts — خيارات «طول الشعر» و«قصة الشعر» (طلب المالك 2026-11-28:
 * «نزع غطاء الرأس ولون الشعر وطول الشعر وقصة الشعر في جميع صفحات المشروع»).
 *
 * الملف مشترك بين الواجهة (القوائم المنسدلة) والخادم (بند البرومبت) حتى
 * تظل المعرّفات والتسميات متطابقة في الطرفين — نفس عقيدة hair-colors.ts.
 */

export type HairOption = {
  /** معرّف ثابت يُرسل في الطلب — إنجليزي قصير بدون مسافات. */
  id: string;
  /** التسمية العربية في القائمة المنسدلة. */
  ar: string;
  /** الوصف الإنجليزي الدقيق لبند البرومبت (النموذج يفهم الإنجليزية أفضل). */
  en: string;
};

/** طول الشعر — من الأطول إلى الأقصر (الترتيب نفسه في القائمة المنسدلة). */
export const HAIR_LENGTHS: HairOption[] = [
  { id: "waist",        ar: "إلى الخصر (طويل جداً)",   en: "very long hair reaching the waist" },
  { id: "mid-back",     ar: "إلى منتصف الظهر",          en: "long hair reaching the middle of the back" },
  { id: "past-shoulder",ar: "أطول من الكتفين قليلاً",    en: "hair slightly longer than shoulder length" },
  { id: "shoulder",     ar: "مستوى الكتفين",            en: "shoulder-length hair" },
  { id: "chin",         ar: "مستوى الذقن",              en: "medium hair down to the chin" },
  { id: "ear",          ar: "مستوى الأذن (قصير)",       en: "short hair at ear level" },
  { id: "buzz",         ar: "شبه حليق (بوز)",           en: "very short buzz-cut hair" },
];

/** قصة الشعر — تسريحات وقصّات شائعة للجنسين. */
export const HAIRSTYLES: HairOption[] = [
  { id: "straight",     ar: "ناعم مستقيم",              en: "smooth straight hair" },
  { id: "wavy",         ar: "مموج ناعم",                en: "soft wavy hair" },
  { id: "curly",        ar: "كيرلي كثيف",               en: "voluminous curly hair" },
  { id: "ponytail",     ar: "ذيل حصان",                 en: "neat ponytail hairstyle" },
  { id: "bun",          ar: "كعكة أنيقة",               en: "elegant bun hairstyle" },
  { id: "braids",       ar: "ضفائر",                    en: "braided hairstyle with neat braids" },
  { id: "bob",          ar: "قصّة بوب",                 en: "classic chin-length bob haircut" },
  { id: "pixie",        ar: "قصّة بكسي قصيرة",          en: "short pixie haircut" },
  { id: "layers",       ar: "طبقات بطبيعية",            en: "layered haircut with natural volume" },
  { id: "fade",         ar: "قصّة رجالية (فيد)",        en: "modern men's fade haircut" },
  { id: "slick-back",   ar: "مرتب للخلف",               en: "slicked-back hairstyle" },
  { id: "afro",         ar: "أفرو طبيعي",               en: "natural afro hairstyle" },
];

const LEN_BY_ID = new Map(HAIR_LENGTHS.map((o) => [o.id, o]));
const STYLE_BY_ID = new Map(HAIRSTYLES.map((o) => [o.id, o]));

/** جلب طول صالح — أي قيمة غير معروفة تعود undefined (أمان في الطرفين). */
export function getHairLength(id: string | undefined | null): HairOption | undefined {
  return id ? LEN_BY_ID.get(id) : undefined;
}

/** جلب قصة صالحة — أي قيمة غير معروفة تعود undefined. */
export function getHairStyle(id: string | undefined | null): HairOption | undefined {
  return id ? STYLE_BY_ID.get(id) : undefined;
}
