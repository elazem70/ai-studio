/**
 * probe-image.ts — minimal image-generation probe through the shared gateway.
 * Answers: is the image quota window separate from the chat (429) window?
 * Prints PROBE_IMG_OK or PROBE_IMG_FAIL + reason. One call only.
 */
import { getGatewayZai } from "../src/lib/ai-gateway";

async function main() {
  const zai = await getGatewayZai();
  try {
    const res: any = await (zai as any).images.generations.create({
      model: "gemini-2.5-flash-image",
      prompt: "a simple red circle on white background, minimal test image",
    });
    const keys = Object.keys(res ?? {});
    const hasData = Array.isArray(res?.data) ? res.data.length : typeof res?.data?.[0]?.b64_json === "string" ? 1 : keys.join(",");
    console.log("PROBE_IMG_OK data:", JSON.stringify(hasData).slice(0, 120));
  } catch (e: any) {
    console.log("PROBE_IMG_FAIL:", String(e?.message ?? e).slice(0, 200));
    process.exit(1);
  }
  process.exit(0);
}
main();
