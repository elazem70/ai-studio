import { NextResponse } from "next/server";
import { isApiHealthy } from "@/lib/ai-rate-limiter";
import { gatewayStats } from "@/lib/ai-gateway";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const healthy = isApiHealthy();
  return NextResponse.json({
    aiAvailable: healthy,
    status: healthy ? "ok" : "rate-limited",
    // إحصاءات البوابة المركزية (2026-11-16): التهدئة المتبقية، الطوابير،
    // وعدد 429 المتتالي — لتشخيص البطء/الخنق من نقطة واحدة.
    gateway: gatewayStats(),
  });
}
