import { NextRequest, NextResponse } from "next/server";
import { runChatAssistant } from "@/lib/agents/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/agents/chat
 *
 * Voice/text chat with the chat-assistant agent.
 *
 * Body: { message: string, history?: [{role, content}] }
 *
 * Response: { reply: string, provider: string, ms: number }
 */
export async function POST(req: NextRequest) {
  let body: {
    message?: string;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body.message?.trim()) {
    return NextResponse.json({ error: "Missing message" }, { status: 400 });
  }

  try {
    // إعادة محاولة تلقائية عند 429 (ضغط مؤقت) وأخطاء الشبكة — 3 محاولات بتأخير تصاعدي
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let result!: Awaited<ReturnType<typeof runChatAssistant>>;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        result = await runChatAssistant(body.message, body.history ?? []);
        break;
      } catch (e) {
        const msg = String(e instanceof Error ? e.message : e);
        if (!/429|rate|too many|timeout|ECONN|fetch failed|5\d\d/i.test(msg) || attempt === 3) throw e;
        await sleep(attempt * 1500);
      }
    }
    return NextResponse.json({
      reply:
        /429|too many|rate limit|API request failed/i.test(result.reply || "")
          ? "⏳ خدمة الذكاء الاصطناعي المدمجة عليها طلبات كثيرة الآن — أعد المحاولة بعد دقيقة.\n💡 للحل الدائم: أضف مفتاحًا مجانيًا (مثل Groq) من صفحة «مفاتيح الذكاء الاصطناعي» — 14,400 طلب يوميًا مجانًا."
          : result.reply,
      provider: result.provider,
      ms: result.ms,
    });
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    const throttled = /429|too many|rate/i.test(raw);
    return NextResponse.json(
      {
        error: raw,
        reply: throttled
          ? "⏳ خدمة الذكاء الاصطناعي المدمجة عليها طلبات كثيرة الآن — أعد المحاولة بعد دقيقة.\n💡 للحل الدائم: أضف مفتاحًا مجانيًا (مثل Groq) من صفحة «مفاتيح الذكاء الاصطناعي» — 14,400 طلب يوميًا مجانًا."
          : "عذرًا، حدث خطأ أثناء المعالجة — أعد المحاولة.",
      },
      { status: 500 }
    );
  }
}
