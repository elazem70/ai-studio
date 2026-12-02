// Minimal live probe of the provider through the app's own gateway (bun runs TS natively).
// One tiny chat completion — answers "is 429 still active right now?"
import { getGatewayZai, gatewayStats } from "../src/lib/ai-gateway";

try {
  const zai = await getGatewayZai();
  const r = await zai.chat.completions.create({
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 4,
  } as any);
  const c = (r as any)?.choices?.[0]?.message?.content ?? "";
  console.log("PROBE_OK:", String(c).slice(0, 80));
} catch (e: any) {
  console.log("PROBE_FAIL:", String(e?.message ?? e).slice(0, 200));
}
console.log("STATS:", JSON.stringify(gatewayStats()));
process.exit(0);
