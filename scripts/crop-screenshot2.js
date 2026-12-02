// قصّ مصحّح: الصورة 1920x1080 والعرض السابق كان مصغّرًا 1536 → معامل 1.25
const sharp = require("sharp");
const SRC = "/home/z/my-project/upload/Screenshot 2026-11-17 182954.png";
(async () => {
  const jobs = [
    { name: "toast", left: 1500, top: 880, width: 420, height: 160, scale: 3 },
    { name: "rows", left: 125, top: 160, width: 1150, height: 150, scale: 2.2 },
    { name: "chip", left: 1300, top: 355, width: 500, height: 60, scale: 3 },
    { name: "note", left: 700, top: 300, width: 1000, height: 45, scale: 2.5 },
  ];
  for (const j of jobs) {
    await sharp(SRC).extract({ left: j.left, top: j.top, width: j.width, height: j.height }).resize(Math.round(j.width * j.scale)).png().toFile(`/tmp/render/c2-${j.name}.png`);
    console.log("saved", j.name);
  }
})().catch((e) => { console.error(e); process.exit(1); });
