/**
 * hair-options.ts — خيارات الشعر بعد نزع غطاء الرأس (طلب المالك 23/11):
 * «اريد اضافة قصات الشعر و نوعة (ناعم - كارلي ...الخ) و طولة».
 *
 * ثلاث قوائم لكل صف ربط على حدة — مثل HAIR_COLORS تماماً:
 *   - HAIR_STYLES   القصة (طويل مبعثر / طبقات / بوب / كيرلي…)
 *   - HAIR_TYPES    النوع (ناعم / مموج / كارلي / مجعد / حريري)
 *   - HAIR_LENGTHS  الطول (قصير جداً … طويل جداً)
 *
 * الملف مشترك بين الواجهة والخادم حتى تظل المعرّفات والتسميات متطابقة.
 * «keep» = بلا تغيير — لا يُرسل في العقد ولا يظهر في البرومبت.
 */

export type HairOption = {
  /** معرّف ثابت يُرسل في الطلب — الإنجليزية قصيرة بدون مسافات. */
  id: string;
  /** التسمية العربية في القائمة المنسدلة. */
  ar: string;
  /** العبارة الإنجليزية الدقيقة لبند البرومبت. */
  en: string;
};

export const HAIR_OPTION_KEEP = "keep";

/** القصّات — العبارة الإنجليزية تصف الشكل النهائي للشعر. */
export const HAIR_STYLES: HairOption[] = [
  { id: "keep",            ar: "بدون تغيير",              en: "" },
  { id: "looseLong",       ar: "طويل مبعثر",              en: "long loose flowing hair falling naturally over the shoulders" },
  { id: "layeredLong",     ar: "طويل بطبقات",             en: "long layered haircut with soft layers" },
  { id: "sleekStraight",   ar: "طويل ناعم مصفّف",         en: "long sleek straight hair, combed smooth" },
  { id: "beachWaves",      ar: "موجات بيتش طويلة",        en: "long beachy waves" },
  { id: "softCurls",       ar: "كيرلي ناعم طويل",         en: "long soft spiral curls" },
  { id: "curlyShoulder",   ar: "كيرلي عند الكتفين",       en: "shoulder-length natural curls" },
  { id: "bobShoulder",     ar: "بوب عند الكتفين",         en: "shoulder-length bob cut" },
  { id: "bobChin",         ar: "بوب قصير عند الذقن",      en: "short chin-length bob cut" },
  { id: "highPonytail",    ar: "ذيل حصان مرتفع",          en: "high ponytail" },
  { id: "lowBun",          ar: "كعكة منخفضة",             en: "low elegant bun" },
  { id: "sideBraid",       ar: "ضفيرة جانبية",            en: "a single side braid" },
  { id: "braids",          ar: "ضفائر متعددة",            en: "multiple braids" },
];

/** نوع الشعر — ملمس الخصل نفسه. */
export const HAIR_TYPES: HairOption[] = [
  { id: "keep",     ar: "بدون تغيير",           en: "" },
  { id: "straight", ar: "ناعم (ستريت)",         en: "straight" },
  { id: "silky",    ar: "حريري ناعم",           en: "silky smooth" },
  { id: "wavy",     ar: "مموج (ويفي)",          en: "wavy" },
  { id: "curly",    ar: "كارلي (كيرلي)",        en: "curly" },
  { id: "coily",    ar: "مجعد كثيف (كويلي)",    en: "tightly coily" },
];

/** طول الشعر — يقيس من الجذور حتى الأطراف. */
export const HAIR_LENGTHS: HairOption[] = [
  { id: "keep",     ar: "بدون تغيير",              en: "" },
  { id: "veryShort",ar: "قصير جداً",               en: "very short" },
  { id: "short",    ar: "قصير",                    en: "short" },
  { id: "chin",     ar: "عند الذقن",               en: "chin-length" },
  { id: "shoulder", ar: "عند الكتفين",             en: "shoulder-length" },
  { id: "medium",   ar: "متوسط (أسفل الكتفين)",    en: "medium-length, below the shoulders" },
  { id: "long",     ar: "طويل (أسفل الظهر)",       en: "long, reaching the mid-back" },
  { id: "veryLong", ar: "طويل جداً (للخصر)",       en: "very long, reaching the waist" },
];

const byId = (list: HairOption[]) => new Map(list.map((o) => [o.id, o]));
const STYLE_MAP = byId(HAIR_STYLES);
const TYPE_MAP = byId(HAIR_TYPES);
const LENGTH_MAP = byId(HAIR_LENGTHS);

export function getHairOption(
  list: "style" | "type" | "length",
  id: string | undefined | null
): HairOption | undefined {
  if (!id || id === HAIR_OPTION_KEEP) return undefined;
  const map = list === "style" ? STYLE_MAP : list === "type" ? TYPE_MAP : LENGTH_MAP;
  return map.get(id);
}
