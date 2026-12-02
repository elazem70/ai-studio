import ZAI from 'z-ai-web-dev-sdk';
const t0 = Date.now();
try {
  const zai = await ZAI.create();
  const res = await zai.chat.completions.create({
    messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
    thinking: { type: 'disabled' },
  });
  const ms = Date.now() - t0;
  console.log('PROVIDER_OK', ms + 'ms', JSON.stringify(res?.choices?.[0]?.message?.content ?? '').slice(0, 60));
} catch (e) {
  const ms = Date.now() - t0;
  console.log('PROVIDER_FAIL', ms + 'ms', String(e?.message ?? e).slice(0, 200));
}
