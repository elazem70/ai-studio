import sharp from "sharp";
// إعادة إنتاج الإصلاح: تمريرتان منفصلتان بدل سلسلة resize→extract→resize
const buf = await sharp("/home/z/my-project/data/uploads/mwky0do3-eab52a446eb5.jpg", { failOn: "none" }).rotate().jpeg().toBuffer();
const W = 1152, H = 1536, l = 342, t = 409, wd = 280, ht = 840;
const crop = await sharp(buf).resize(W, H, { fit: "fill" }).extract({ left: l, top: t, width: wd, height: ht }).png().toBuffer();
const m1 = await sharp(crop).metadata();
console.log("pass1 crop:", m1.width + "x" + m1.height, "(expected 280x840)");
const out = await sharp(crop).resize(96, 96, { fit: "fill" }).removeAlpha().raw().toBuffer();
console.log("pass2 raw len:", out.length, "→ OK");
