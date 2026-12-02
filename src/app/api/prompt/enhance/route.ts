import { NextRequest, NextResponse } from "next/server";
import { callLLM } from "@/lib/ai/free-llm";
import { trackUsage } from "@/lib/usage";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * POST /api/prompt/enhance — «محسّن الطلب» لكل وكلاء المشروع
 *
 * يستقبل طلب المستخدم (نصًا مكتوبًا أو ناتجًا عن تحويل صوتي) ويعيد صياغته
 * برومبتًا احترافيًا مع الحفاظ التام على المطلوب:
 *
 *   1) لا يغيّر المطلوب أبدًا — يفهم الطلب ويحلله ثم يعيد صياغته فقط
 *      بوضوح وتفاصيل تنفيذية تخدم الفكرة (إضاءة/تكوين/كاميرا/جودة).
 *   2) إذا كان الطلب يتضمن حديثًا أو نصًا يجب ظهوره في النتيجة
 *      (تعليق صوتي، كلام، لافتة، اسم…) يُحفظ حرفيًا بلغته ولهجته الأصلية
 *      — لا ترجمة ولا تعديل على النص المحفوظ.
 *
 * للوكلاء التوليديين (صور/فيديو/تعديل/خلفية/ملابس): الناتج بالإنجليزية الاحترافية
 * (إلا النصوص الحرفية المحفوظة).
 * لوكلاء الحوار العام: تحسين صياغة السؤال بالعربية الواضحة (حتى يبقى الرد بلهجة المستخدم).
 */

export type EnhanceTarget =
  | "image"      // توليد/بناء صورة (وكيل محتوى الصورة)
  | "video"      // توليد فيديو
  | "edit"       // تعديل صورة موجودة
  | "background" // وصف خلفية
  | "garment"    // تبديل ملابس
  | "chat";      // دردشة/سؤال عام

interface Body {
  prompt?: string;
  target?: EnhanceTarget;
}

const GENERATIVE_TARGETS: EnhanceTarget[] = ["image", "video", "edit", "background", "garment"];

function buildSystem(target: EnhanceTarget): string {
  const isChat = !GENERATIVE_TARGETS.includes(target);

  if (isChat) {
    return [
      "أنت «محسّن الطلب» داخل استوديو ذكاء اصطناعي. مهمتك تحسين صياغة سؤال المستخدم المكتوب (أو الناتج عن تحويل صوتي) ليصبح أوضح وأدقّ قبل إرساله للمساعد الذكي.",
      "",
      "القواعد الصارمة:",
      "1) لا تغيّر المطلوب أبدًا: اقرأ السؤال، افهمه، حلّل نيته، ثم أعد صياغته فقط بوضوح وتنظيم — بلا أي إضافة أو حذف أو تغيير للمعنى، ولا تُجب على السؤال.",
      "2) إن تضمنت رسالته حديثًا أو نصًا يريد إظهاره أو إرساله كما هو، انسخه حرفيًا بين علامتي اقتباس «...» بلا أي تعديل على لغته أو لهجته أو صياغته.",
      "3) حافظ على لهجة المستخدم العربية في الصياغة النهائية (فصحى مبسطة واضحة)، لأن الرد سيأتي بنفس اللغة.",
      "4) اجعل السؤال محددًا ومباشرًا: ما يريده + أي تفاصيل ذكرها تُرتّب بلا زيادة عليها.",
      "5) أعد السؤال المحسّن النهائي فقط — بلا مقدمات أو شرح أو علامات تنسيق.",
    ].join("\n");
  }

  const scene: Record<Exclude<EnhanceTarget, "chat">, string> = {
    image: "سيُستخدم هذا البرومبت لوكيل يبني صورة من صور الأشخاص المرفوعة (دمج/مشهد/شخصيات حقيقية).",
    video: "سيُستخدم هذا البرومبت لمولّد فيديو ذكي يحوّل الفكرة إلى مشهد متحرك بحركة كاميرا وإيقاع.",
    edit: "سيُستخدم هذا البرومبت لوكيل تعديل صورة موجودة (تغيير/إضافة/إزالة عناصر مع الحفاظ على بقية الصورة والملامح).",
    background: "سيُستخدم هذا البرومبت لوصف خلفية تُستبدل في الصورة مع الحفاظ على الأشخاص كما هم.",
    garment: "سيُستخدم هذا البرومبت لوكيل تبديل الملابس في صورة شخص مع المحافظة على الوجه والجسم.",
  };

  return [
    "أنت «محسّن الطلب» داخل استوديو ذكاء اصطناعي. مهمتك تحويل طلب المستخدم المكتوب (أو الناتج عن تحويل صوتي) إلى برومبت توليد احترافي بالإنجليزية.",
    `السياق: ${scene[target as Exclude<EnhanceTarget, "chat">]}`,
    "",
    "القواعد الصارمة — بترتيب الأهمية:",
    "1) لا تغيّر المطلوب أبدًا: افهم الطلب وحلّله وفكّر فيه، ثم أعد صياغة نفس الطلب حرفيًا بدقة أكبر — لا فكرة جديدة، لا عناصر لم تطلبها، لا تغيير للأماكن أو الأشخاص أو الملابس أو الفعاليات المذكورة. التحسين = وضوح وتفاصيل تنفيذية تخدم الفكرة نفسها فقط (إضاءة، تكوين، منظور، جودة، أسلوب) بلا مساس بجوهر الطلب.",
    "2) إن تضمّن الطلب حديثًا أو نصًا يجب أن يظهر في النتيجة (تعليق صوتي، كلام قائل، لافتة، عنوان، اسم…) انسخه حرفيًا بين علامتي اقتباس \"...\" كما هو تمامًا — لا تترجمه ولا تغيّر لغته أو لهجته أو كلماته — وأضف بعده مباشرة (keep verbatim in its original language and dialect).",
    "3) إذا ذكر المستخدم أسماء أشخاص أو أماكن أو ظروفًا خاصة (زفاف، شاطئ، غروب…) أبقها كما هي وتعمّق في تصوير المشهد الذي وصفه هو فقط.",
    "4) اكتب البرومبت بالإنجليزية الاحترافية المباشرة (declarative) بترتيب: المطلوب الأساسي ← تفاصيل الأشخاص والحركة ← المشهد والإضاءة ← الجودة والأسلوب، ثم النص الحرفي المحفوظ في موضعه المناسب.",
    "5) الطول المعقول: 3–7 أسطر متراصة. أعد البرومبت النهائي فقط — بلا عناوين أو شرح أو علامات markdown أو ``` fences.",
  ].join("\n");
}

/** تنظيف مخرجات LLM من أسوار markdown وعناوين زائدة */
function cleanOutput(text: string): string {
  let out = text.trim();
  out = out.replace(/^```[a-zA-Z]*\s*\n?/, "").replace(/\n?```\s*$/, "");
  out = out.replace(/^#+\s*(Enhanced\s+Prompt|البرومبت المحسّن|Prompt)\s*:?\s*\n?/i, "");
  out = out.replace(/^(Enhanced\s+Prompt|البرومبت المحسّن|الطلب المحسّن)\s*:?\s*/i, "");
  return out.trim();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * ذاكرة تقييد قصيرة: إذا فشل المحرك الذكي (429/شبكة)، ننتقل للمحسّن المحلي فورًا
 * لمدة 60 ثانية بلا إعادة محاولة بطيئة — ثم نعيد تجربة الذكاء الاصطناعي تلقائيًا.
 */
let llmSkipUntil = 0;

/**
 * المحسّن المحلي الاحتياطي — يعمل بلا أي مزود خارجي (حتى عند تقييد كل المزودين):
 * يبني برومبت احترافي منظم حول الطلب الأصلي **دون تغييره** — الطلب الأصلي هو السطر
 * الأول الموثوق، والبنية الإنجليزية حوله توجيهات تنفيذية (جودة/إضاءة/حفظ البقية)،
 * وأي حديث مقتبس يُحفظ حرفيًا بلغته ولهجته.
 */
function localEnhance(prompt: string, target: EnhanceTarget): string {
  const core = prompt.trim();
  const isChat = !GENERATIVE_TARGETS.includes(target);

  // وكلاء الحوار: تنظيف بسيط فقط — لا نعالج المعنى بلا ذكاء اصطناعي
  if (isChat) {
    return core.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }

  const directives: Record<Exclude<EnhanceTarget, "chat">, string> = {
    image: "photorealistic, ultra-detailed, professional composition, natural lighting with soft shadows, true-to-life skin tones, sharp focus, high resolution (8k), cinematic color grading — build exactly this scene, no new elements",
    video: "smooth cinematic motion, stable purposeful camera work, natural scene pacing, realistic physics, detailed textures, full-HD quality — animate exactly this scene, no new elements",
    edit: "apply ONLY the requested change — every other pixel, face, pose, lighting and background stays identical; seamless photorealistic blending",
    background: "seamless background replacement with matched perspective, scale and lighting; people and foreground stay pixel-identical",
    garment: "realistic fabric folds and natural draping on the body, face and body identity fully preserved, professional fashion-photography lighting",
  };

  const lines = [
    `[Core request — follow exactly, never alter]: ${core}`,
    "",
    `[Execution directives]: ${directives[target as Exclude<EnhanceTarget, "chat">]}`,
  ];

  // الحديث/النص المقتبس يُحفظ حرفيًا بلغته ولهجته
  const quoted = core.match(/[«"“]([^»"”]{4,})[»"”]/g);
  if (quoted?.length) {
    lines.push("", "[Verbatim speech — reproduce exactly, same language & dialect]:");
    for (const q of quoted) lines.push(`${q} (keep verbatim in its original language and dialect)`);
  }

  return lines.join("\n");
}

/**
 * استدعاء callLLM مع إعادة محاولة — 429 (ضغط مؤقت) وأخطاء الشبكة شائعة
 * عند الاعتماد على المزود المدمج، لذا نجرب 3 مرات بتأخير تصاعدي قبل الفشل.
 */
async function callWithRetry(messages: { role: "system" | "user" | "assistant"; content: string }[]) {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await callLLM(messages, { temperature: 0.25, maxTokens: 1200 });
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message || e);
      const retryable = /429|rate|too many|timeout|ECONN|fetch failed|5\d\d/i.test(msg);
      if (!retryable || attempt === 3) throw e;
      await sleep(attempt * 1500); // 1.5s ثم 3s
    }
  }
  throw lastErr;
}

export async function POST(req: NextRequest) {
  trackUsage("prompt_enhance");
  try {
    const body = (await req.json().catch(() => ({}))) as Body;
    const prompt = (body.prompt ?? "").trim();
    const target: EnhanceTarget = (body.target as EnhanceTarget) || "image";

    if (!prompt) {
      return NextResponse.json({ ok: false, error: "اكتب طلبك أولًا ثم اضغط تحسين الطلب" }, { status: 400 });
    }
    if (prompt.length > 4000) {
      return NextResponse.json({ ok: false, error: "الطلب طويل جدًا — قسّمه لطلبين أبسط" }, { status: 400 });
    }

    const userContent =
      `طلب المستخدم (بعد تحويله نصيًا إن كان صوتيًا):\n"""\n${prompt}\n"""\n\n` +
      "حوّله الآن وفق القواعد — أعد الناتج النهائي فقط.";

    // أولاً: المحرك الذكي (كل المزودين المجانيين + المدمج) — وإن فشلوا جميعًا
    // (تقييد مؤقت مثلاً) يعمل المحسّن المحلي فورًا حتى لا يتعطل الزر أبدًا
    let enhanced = "";
    let providerName = "local";
    let modelName = "local-rules";
    let fallback = true;
    if (Date.now() >= llmSkipUntil) {
      try {
        const res = await callWithRetry([
          { role: "system", content: buildSystem(target) },
          { role: "user", content: userContent },
        ]);
        enhanced = cleanOutput(res.text || "");
        if (enhanced) {
          fallback = false;
          providerName = res.provider;
          modelName = res.model;
          llmSkipUntil = 0;
        }
      } catch (llmErr) {
        const msg = llmErr instanceof Error ? llmErr.message : String(llmErr);
        console.warn("[prompt/enhance] LLM providers failed — local fallback:", msg.slice(0, 120));
        if (/429|too many|rate|timeout|fetch|econn|5\d\d/i.test(msg)) llmSkipUntil = Date.now() + 60_000;
      }
    }

    if (fallback) {
      enhanced = localEnhance(prompt, target);
      providerName = "local";
      modelName = "local-rules";
    }

    // حماية إضافية لمسار الذكاء الاصطناعي: إن "نسى" النموذج حفظ نص حرفي كان بين اقتباسات في الأصل، نعيد لصقه كما هو
    const quoted = prompt.match(/[«"“]([^»"”]{4,})[»"”]/g);
    if (!fallback && quoted) {
      const missing = quoted.some((q) => {
        const inner = q.slice(1, -1).trim();
        return inner.length > 3 && !enhanced.includes(inner);
      });
      if (missing) {
        const restored =
          enhanced +
          "\n\n" +
          quoted.map((q) => `${q} (keep verbatim in its original language and dialect)`).join("\n");
        return NextResponse.json({ ok: true, enhanced: restored, provider: providerName, model: modelName, restored: true });
      }
    }

    return NextResponse.json({ ok: true, enhanced, provider: providerName, model: modelName, fallback });
  } catch (e: any) {
    const raw = String(e?.message || e);
    console.error("[prompt/enhance] failed:", raw);
    const throttled = /429|too many|rate/i.test(raw);
    return NextResponse.json(
      {
        ok: false,
        error: throttled
          ? "⏳ خدمة الذكاء الاصطناعي المدمجة عليها طلبات كثيرة الآن — أعد المحاولة بعد دقيقة، أو أضف مفتاحًا مجانيًا (مثل Groq) من صفحة «مفاتيح الذكاء الاصطناعي» ليعمل المحسّن فورًا ودائمًا"
          : "تعذر تحسين الطلب الآن — أعد المحاولة بعد لحظات",
      },
      { status: 500 },
    );
  }
}
