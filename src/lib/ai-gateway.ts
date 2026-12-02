/**
 * ai-gateway.ts — البوابة المركزية لكل نداءات الذكاء الاصطناعي (2026-11-16).
 *
 * الجذر الذي تُصلحه هذه البوابة (بلاغ المالك «المشروع بطيء + رسالة نزع
 * غطاء الرأس تختفي»): كان كل ملف ينشئ عميل z-ai خاصًا ويعيد المحاولة
 * بسلومه الخاص (بعضها 6×70 ثانية) — فتتصاعد النداءات المتوازية وتفجّر
 * حد المزوّد (429)، فيتربص كل مسار بانتظار طويل، ويستنفد كشف غطاء الرأس
 * محاولاته فيفشل بصمت فتختفي نافذة السؤال.
 *
 * الحل:
 *   1. عميل واحد مشترك (مع شفاء ذاتي عند 401 — نمط AUTH SELF-HEAL).
 *   2. حد توافقية عالمي لكل نوع نداء: نص/رؤية ≤2، توليد/تعديل صور ≤2،
 *      فيديو ≤1 — فلا تتصاعد النداءات أصلًا.
 *   3. تهدئة 429 عالمية مشتركة: أي نداء يُخنق يُهدّئ البوابة كلها
 *      (أسّي بحد أقصى 45ث + عشوائية)، فلا يكتشف كل ملف الخنق وحده.
 *   4. إعادة محاولة قصيرة منسّقة داخل البوابة (3 محاولات) قبل رفع
 *      الخطأ لسلوم الملف المستدعي (الذي لن يُستخدم غالبًا بعد الآن).
 *
 * الاستخدام: بدل `const zai = await ZAI.create()` اكتب
 *   const zai = await getGatewayZai();
 * والواجهة نفسها — create / createVision / generations / video كلها
 * تمر آليًا عبر التنسيق. أي method أخرى تمر شفافة كما هي.
 */

const CONCURRENCY: Record<string, number> = {
  chat: 2, // نص + رؤية (VLM) — يستخدمه الكشف والوصف والتحليل
  image: 2, // توليد/تعديل الصور
  video: 1, // الفيديو أثقل — واحد في كل لحظة
};

const RETRY_MAX = 3; // محاولات سريعة داخل البوابة قبل رفع الخطأ
const COOLDOWN_BASE_MS = 3_000;
const COOLDOWN_MAX_MS = 45_000;

/* حالة التهدئة العالمية المشتركة */
let cooldownUntil = 0;
let consecutive429 = 0;
let last429At = 0;

/** ماذا ينتظر نداء جديد الآن (التهدئة العالمية إن كانت فعّالة). */
function remainingCooldown(): number {
  return Math.max(0, cooldownUntil - Date.now());
}

function is429(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e ?? "");
  return /429|too many requests|请求过快/i.test(m);
}

function isAuthError(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e ?? "");
  return /status "?["']?40[13]|missing X-Token|X-Token header|unauthorized|config(uration)? file not found/i.test(m);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------
 * سيمافورات التوافقية — طابور FIFO لكل نوع نداء
 * ------------------------------------------------------------- */
type Waiter = { resolve: () => void };
const slots: Record<string, { running: number; queue: Waiter[] }> = {};
for (const k of Object.keys(CONCURRENCY)) slots[k] = { running: 0, queue: [] };

async function acquire(kind: string): Promise<void> {
  const s = slots[kind];
  if (s.running < CONCURRENCY[kind]) {
    s.running++;
    return;
  }
  await new Promise<void>((resolve) => s.queue.push({ resolve }));
  s.running++;
}

function release(kind: string): void {
  const s = slots[kind];
  s.running = Math.max(0, s.running - 1);
  const next = s.queue.shift();
  if (next) next.resolve();
}

/* ---------------------------------------------------------------
 * العميلة المشتركة مع الشفاء الذاتي
 * ------------------------------------------------------------- */
type ZaiClient = any;
let _client: ZaiClient | null = null;
let _clientPromise: Promise<ZaiClient> | null = null;

async function rawCreate(): Promise<ZaiClient> {
  const mod = await import("z-ai-web-dev-sdk");
  const ZAI = (mod as any).default ?? mod;
  return ZAI.create();
}

async function rawClient(): Promise<ZaiClient> {
  if (_client) return _client;
  if (!_clientPromise) {
    _clientPromise = rawCreate()
      .then((c) => {
        _client = c;
        return c;
      })
      .catch((e) => {
        _clientPromise = null;
        throw e;
      });
  }
  return _clientPromise;
}

async function refreshedClient(reason: string): Promise<ZaiClient> {
  console.warn(`[ai-gateway] refreshing shared client — ${reason.slice(0, 120)}`);
  _client = null;
  _clientPromise = null;
  return rawClient();
}

/* ---------------------------------------------------------------
 * تنفيذ النداء: طابور + تهدئة + إعادة محاولة + شفاء مصادقة
 * + قاطع دارة (2026-11-16): عند خنق مطوّل (حصة مستنفدة لا خنق عابر)
 *   المحاولات الداخلية عديمة الجدوى — فشل سريع واضح بدل تعليق المستخدم
 *   دقائق. يفحص المستدعي الرسالة (تحمل 429) فيقرر: سلومه الخاص أو خطأ
 *   صريح. عند أول نجاح يُستأنف الوضع الطبيعي تلقائيًا.
 * ------------------------------------------------------------- */
const SUSTAINED_STRIKES = 3; // عدد 429 المتتالي الذي يفعّل قاطع الدارة
const SUSTAINED_MAX_WAIT = 10_000; // تحت الخنق المطوّل لا ننتظر تهدئة أطول من هذا
/** نافذة صلاحية حالة الخنق: إن توقفت المحاولات الفاشلة هذا المدة كاملة
 *  (لا نجاح ولا فشل) تُعد الحالة قديمة — نسمح بمحاولة استطلاع، وإلا بقي
 *  الإجهاض الفوري مسلّحًا للأبد حتى لو تجددت الحصة بعد ساعة (فخ منطقي).
 *  60ث (بلاغ «مشكلة في احتساب الحصص» 2026-11-17): المالك يرى رسالة
 *  «الحصة» بعد فشل واحد — التعافي يجب أن يكون بأسرع وقت لا بعد 90ث. */
const SUSTAINED_STALE_MS = 60_000;
/** فجوة الصمت التي تُصفّر العدّاد كليًا (تدهور زمني): 429 قديم عمره دقيقتان
 *  لا يجب أن يسلّح القاطع من أول 429 جديد — كان strike قديمًا 11 يعيش
 *  للأبد فيرفض المزوّد مرة عابرة فيُجهض التبديل فورًا برسالة «حصة». */
const STRIKE_DECAY_MS = 120_000;

export async function gatewayRun<T>(kind: keyof typeof CONCURRENCY | string, fn: (c: ZaiClient) => Promise<T>): Promise<T> {
  const k = String(kind);
  /* نافذة تدوير توكن المزوّد (بلاغ «انقطعت خدمات الذكاء الصناعي مؤقتًا»
   * 2026-11-17): 401 متتالٍ رغم تجديد العميل — التدوير يستغرق دقائق.
   * محاولتان × 0ث كانت تسقط النداء داخل النافذة؛ الجديد 5 محاولات بمهل
   * متزايدة (~40ث) قبل رفع الخطأ للمستدعي. */
  const AUTH_WAITS = [2_000, 4_000, 8_000, 12_000, 15_000];
  let authRetries = 0;
  let gateRetries = 0;
  for (let attempt = 0; attempt <= RETRY_MAX; attempt++) {
    // التهدئة قبل حجز خانة الطابور — لا نحجب خانة أثناء النوم
    const sustained = isSustainedThrottle();
    const wait0 = remainingCooldown();
    if (wait0 > 0 && !(sustained && wait0 > SUSTAINED_MAX_WAIT)) await sleep(wait0);
    await acquire(k);
    try {
      const c = await rawClient();
      const out = await fn(c);
      consecutive429 = 0; // نجاح — صفّر التصاعد وألغِ قاطع الدارة
      return out;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e ?? "");
      if (isAuthError(e) && authRetries < AUTH_WAITS.length) {
        authRetries++;
        await refreshedClient(msg);
        await sleep(AUTH_WAITS[authRetries - 1]);
        attempt--; // إعادة نفس الدرجة — لا تستهلك سلوم 429
        continue;
      }
      if (is429(e)) {
        /* تدهور زمني (بلاغ «احتساب الحصص» 2026-11-17): فجوة صمت ≥ دقيقتين
         * بلا فشل ولا نجاح = الضغط اللحظي مرّ — نافذة جديدة من الصفر
         * بدل إحياء عدّاد قديم يسلّح القاطع من أول ضغطة عابرة. */
        if (last429At && Date.now() - last429At > STRIKE_DECAY_MS) consecutive429 = 0;
        consecutive429++;
        last429At = Date.now();
        const cd = Math.min(
          COOLDOWN_MAX_MS,
          COOLDOWN_BASE_MS * Math.pow(2, Math.min(consecutive429, 5))
        );
        const jitter = Math.floor(Math.random() * 1200);
        const until = Date.now() + cd + jitter;
        if (until > cooldownUntil) cooldownUntil = until;
        console.warn(
          `[ai-gateway] ${k} 429 — cooldown ${(cd + jitter) / 1000}s (strike ${consecutive429}${consecutive429 >= SUSTAINED_STRIKES ? " — sustained, fail-fast armed" : ""})`
        );
        // تحت الخنق المطوّل: محاولة واحدة فقط لكل نداء ثم فشل سريع
        const allowedRetries = consecutive429 >= SUSTAINED_STRIKES ? 0 : RETRY_MAX;
        if (gateRetries < allowedRetries) {
          gateRetries++;
          attempt--;
          continue;
        }
      }
      throw e;
    } finally {
      release(k);
    }
  }
  throw new Error("unreachable");
}

/* ---------------------------------------------------------------
 * الواجهة المتوافقة مع z-ai — يستبدل الملفات ZAI.create() بها
 * ------------------------------------------------------------- */
/** المسارات التي تمر عبر البوابة ونوع ندائها. */
const INSTRUMENTED: Array<{ path: string; kind: string }> = [
  { path: "chat.completions.create", kind: "chat" },
  { path: "chat.completions.createVision", kind: "chat" },
  { path: "images.generations.create", kind: "image" },
  { path: "images.generations.edit", kind: "image" },
  { path: "video.generations.create", kind: "video" },
  { path: "videos.generations.create", kind: "video" },
  { path: "videos.enhance", kind: "video" },
];

function wrapPath(client: any, path: string, kind: string): void {
  const parts = path.split(".");
  let obj = client;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!obj?.[parts[i]]) return;
    obj = obj[parts[i]];
  }
  const key = parts[parts.length - 1];
  const orig = obj?.[key];
  if (typeof orig !== "function" || (orig as any).__gatewayWrapped) return;
  const leaf = obj;
  const wrapped = function (this: any, ...args: any[]) {
    // نمرّر العميل المشترك الحالي وقت النداء — إن جُدِّد بعد 401 نتبع
    // العميل الجديد لا العميل القديم الذي أخذتَ منه المرجع.
    return gatewayRun(kind, (c: any) => {
      let cur = c;
      for (let i = 0; i < parts.length - 1; i++) cur = cur?.[parts[i]];
      let fn = cur?.[key];
      if (fn?.__gatewayOrig) fn = fn.__gatewayOrig; // فكّ التغليف إن وُجد
      if (typeof fn !== "function") throw new Error(`[ai-gateway] missing ${path}`);
      return fn.apply(cur, args);
    });
  } as any;
  wrapped.__gatewayWrapped = true;
  wrapped.__gatewayOrig = orig;
  leaf[key] = wrapped;
}

/** عميل بوابة: نفس واجهة z-ai مع تنسيق مركزي على المسارات المهمة. */
export async function getGatewayZai(): Promise<ZaiClient> {
  const c = await rawClient();
  // اربط الطبقة مرة واحدة فقط (عميلة مشتركة عالميًا)
  if (!c.__gatewayReady) {
    for (const { path, kind } of INSTRUMENTED) {
      wrapPath(c, path, kind);
    }
    c.__gatewayReady = true;
    console.log("[ai-gateway] shared client instrumented (chat/image/video coordinated)");
  }
  return c;
}

/** حالة البوابة للتشخيص (يستخدمها ai-health). */
export function gatewayStats() {
  return {
    cooldownRemainingMs: remainingCooldown(),
    consecutive429,
    sustainedThrottle: isSustainedThrottle(),
    running: Object.fromEntries(Object.entries(slots).map(([k, s]) => [k, s.running])),
    queued: Object.fromEntries(Object.entries(slots).map(([k, s]) => [k, s.queue.length])),
  };
}

/** هل المزوّد في خنق مطوّل (ضغط لحظي مؤكد) الآن؟ — قاطع الدارة ممكّن.
 *  تستخدمه المهام الثقيلة لتبدأ برسالة واضحة فورية بدل 30 دقيقة محاولات
 *  عبثية (بلاغ المالك «تبديل الملابس يطول 30 دقيقة ثم فشل» 2026-11-16).
 *  الحالة تنتهي صلاحيتها بعد 60ث بلا محاولات فاشلة — أول نداء بعد ذلك
 *  يكون استطلاعًا سريعًا يكتشف تجدد الخدمة تلقائيًا (بلاغ «احتساب
 *  الحصص» 2026-11-17: رسالة «الحصة» بعد فشل واحد ظلمٌ للمستخدم). */
export function isSustainedThrottle(): boolean {
  if (consecutive429 < SUSTAINED_STRIKES) return false;
  return Date.now() - last429At < SUSTAINED_STALE_MS;
}

/** ثوانٍ تقريبية متبقية حتى نهاية نافذة التهدئة الحالية (للرسائل). */
export function throttleCooldownSeconds(): number {
  return Math.ceil(remainingCooldown() / 1000);
}
