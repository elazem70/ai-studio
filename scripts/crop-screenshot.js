// قصّ مناطق حرجة من لقطة الشاشة لقراءة النص بدقة: رسالة الخطأ أسفل اليمين + جدول الربط أعلى اليسار
const sharp = require("sharp");
const SRC = "/home/z/my-project/upload/Screenshot 2026-11-17 182954.png";
(async () => {
  const meta = await sharp(SRC).metadata();
  console.log("size:", meta.width, "x", meta.height);
  const jobs = [
    { name: "toast", left: 1230, top: 720, width: 320, height: 120, scale: 3 },
    { name: "mappings", left: 0, top: 120, width: 900, height: 140, scale: 2.2 },
    { name: "toolbar", left: 900, top: 270, width: 700, height: 70, scale: 2.5 },
  ];
  for (const j of jobs) {
    const w = Math.min(j.width, meta.width - j.left);
    const h = Math.min(j.height, meta.height - j.top);
    await sharp(SRC)
      .extract({ left: j.left, top: j.top, width: w, height: h })
      .resize(Math.round(w * j.scale))
      .png()
      .toFile(`/tmp/render/crop-${j.name}.png`);
    console.log("saved", j.name);
  }
})().catch((e) => { console.error(e); process.exit(1); });
