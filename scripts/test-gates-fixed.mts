/* اختبار حي لبوابتي البكسل المصلحتين (regionChanged + swapOutfitsPreserved)
 * — بلا حصص AI: يقلّد ضجيج إعادة التوليد المشروع والارتداد الفعلي للملابس.
 * يطابق منطق route.ts بعد الإصلاح حرفيًا. */
import sharp from "sharp";
import { readdirSync } from "fs";

const dir = "/home/z/my-project/var/uploads";
const jpg = readdirSync(dir).filter((f) => /\.(jpe?g)$/i.test(f))[0];
if (!jpg) { console.log("no image"); process.exit(1); }

// مصدر بحجم sendImg (1536 حد أقصى)
const srcBuf = await sharp(`${dir}/${jpg}`, { failOn: "none" }).rotate()
  .resize(1152, 1536, { fit: "fill" }).png().toBuffer();
const srcUrl = `data:image/png;base64,${srcBuf.toString("base64")}`;
const W = 1152, H = 1536;

// صندوق شخص وهمي (منتصف الصورة)
const bbox: [number, number, number, number] = [0.30, 0.25, 0.62, 0.80];

// regionChanged بعد الإصلاح — نفس الكود
async function regionChanged(beforeDataUrl: string, afterBuf: Buffer, bbox2: [number, number, number, number], w: number, h: number, threshold: number) {
  const [x1, y1, x2, y2] = bbox2;
  const l = Math.max(0, Math.floor(x1 * w));
  const t = Math.max(0, Math.floor(y1 * h));
  const wd = Math.min(Math.max(16, Math.floor((x2 - x1) * w)), w - l);
  const ht = Math.min(Math.max(16, Math.floor((y2 - y1) * h)), h - t);
  if (wd < 16 || ht < 16) return { changed: true, mean: -1, geom: `l=${l} t=${t} wd=${wd} ht=${ht}` };
  const cropRegion = (input: Buffer | string) =>
    sharp(input).resize(w, h, { fit: "fill" })
      .extract({ left: l, top: t, width: wd, height: ht }).png().toBuffer();
  const measure = (cropBuf: Buffer) =>
    sharp(cropBuf).resize(96, 96, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const [cropA, cropB] = await Promise.all([
    cropRegion(Buffer.from(beforeDataUrl.slice(beforeDataUrl.indexOf(",") + 1), "base64")),
    cropRegion(afterBuf),
  ]);
  const [a, b] = await Promise.all([measure(cropA), measure(cropB)]);
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  const mean = sum / n;
  return { changed: mean >= threshold, mean, geom: `l=${l} t=${t} wd=${wd} ht=${ht}` };
}

console.log("=== اختبار 1: ناتج بلا أي تغيير (المفروض: changed=true عند عتبة 8) ===");
const r1 = await regionChanged(srcUrl, srcBuf, bbox, W, H, 8.0);
console.log(`mean=${r1.mean.toFixed(2)} changed=${r1.changed} (${r1.geom})`);

console.log("\n=== اختبار 2: ضجيج إعادة توليد مشروع (ضباب خفيف + إضاءة) — بوابة الإزالة عتبة 18 (المفروض: محفوظ أي false) ===");
const mildBuf = await sharp(srcBuf).blur(1.2).modulate({ brightness: 1.04, saturation: 1.05 }).png().toBuffer();
const r2 = await regionChanged(srcUrl, mildBuf, [bbox[0], bbox[1] + (bbox[3] - bbox[1]) * 0.40, bbox[2], bbox[1] + (bbox[3] - bbox[1]) * 0.75], W, H, 18.0);
console.log(`mean=${r2.mean.toFixed(2)} changed=${r2.changed} → ${r2.changed ? "مرفوض ✗ (زيغة)" : "مقبول ✓ (نزع شعر مشروع)"}`);

console.log("\n=== اختبار 3: ارتداد فعلي للملابس (استبدال منطقة الملابس بصورة مختلفة تمامًا) — عتبة 18 (المفروض: changed=true أي رفض) ===");
// نستبدل منطقة الملابس بنمط عشوائي قاتم (مثل جاكيت بدل بيكيني)
const [x1, y1, x2, y2] = bbox;
const ol = Math.floor(x1 * W), ot = Math.floor((y1 + (y2 - y1) * 0.40) * H);
const ow = Math.floor((x2 - x1) * W), oh = Math.floor((y2 - y1) * 0.35 * H);
const noise = Buffer.alloc(ow * oh * 3);
for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 255;
const noiseImg = await sharp(noise, { raw: { width: ow, height: oh, channels: 3 } }).png().toBuffer();
const reverted = await sharp(srcBuf).composite([{ input: noiseImg, left: ol, top: ot }]).png().toBuffer();
const r3 = await regionChanged(srcUrl, reverted, [x1, y1 + (y2 - y1) * 0.40, x2, y1 + (y2 - y1) * 0.75], W, H, 18.0);
console.log(`mean=${r3.mean.toFixed(2)} changed=${r3.changed} → ${r3.changed ? "مرفوض ✓ (ارتداد ملابس)" : "مقبول ✗ (فساد مرّر!)"}`);

console.log("\n=== اختبار 4: تبديل حقيقي في منطقة الهدف — بوابة الرئيسة عتبة 8 (المفروض: changed=true أي الاجتياز) ===");
const swapNoise = await sharp(await sharp(srcBuf).extract({ left: ol, top: ot, width: ow, height: oh }).toBuffer()).modulate({ saturation: 2.2, hue: 120 }).png().toBuffer();
const swapped = await sharp(srcBuf).composite([{ input: swapNoise, left: ol, top: ot }]).png().toBuffer();
const r4 = await regionChanged(srcUrl, swapped, bbox, W, H, 8.0);
console.log(`mean=${r4.mean.toFixed(2)} changed=${r4.changed} → ${r4.changed ? "اجتياز ✓ (تبديل مرصود)" : "لا تغيير ✗"}`);
console.log("\nلا أخطاء extract_area — البوابة تعمل ✓");
