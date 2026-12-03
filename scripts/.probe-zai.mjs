import ZAI from "z-ai-web-dev-sdk";
try {
  const zai = await ZAI.create();
  const r = await zai.chat.completions.create({ messages: [{ role: "user", content: "Say OK" }], thinking: { type: "disabled" } });
  console.log("CHAT_OK", r?.choices?.[0]?.message?.content?.slice(0, 20));
} catch (e) { console.log("THROTTLED", String(e).slice(0, 120)); }
