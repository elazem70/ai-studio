import ZAI from 'z-ai-web-dev-sdk';

async function main() {
  try {
    const zai = await ZAI.create();
    const completion = await zai.chat.completions.create({
      messages: [
        { role: 'system', content: 'أعد صياغة الطلب التالي بوضوح دون تغيير معناه. أعد الناتج فقط.' },
        { role: 'user', content: 'اجعلني أصافح الرئيس في قصر فخم وقت الغروب وأقول «أهلاً وسهلاً بكم في ديواننا» بلهجة خليجية' },
      ],
      thinking: { type: 'disabled' } as any,
    } as any);
    console.log('OK:', JSON.stringify(completion.choices?.[0]?.message?.content ?? '').slice(0, 400));
    console.log('MODEL:', completion.model);
  } catch (e: any) {
    console.error('FAIL:', e?.message || e);
    process.exit(1);
  }
}
main();
