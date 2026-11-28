/* إعادة إنتاج بوابة الفرق البكسلي (regionChanged) مع رصد حي — تشخيص
 * «extract_area: bad extract area» الذي يعطل كل بوابات التبديل. */
import sharp from "sharp";
import { promises as fs } from "fs";

async function main() {
  // أول صورة مصدر متاحة من uploads
  const { readdirSync } = await import("fs");
  const dir = "/home/z/my-project/data/uploads";
  const files = readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f)).slice(0, 3);
  if (!files.length) { console.log("no test images"); return; }

  for (const f of files) {
    const abs = `${dir}/${f}`;
    console.log(`\n=== ${f} ===`);
    // نفس منطق readForDetect: تصغير للرصد
    const buf = await sharp(abs, { failOn: "none" }).rotate().jpeg({ quality: 80 }).toBuffer();
    const dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
    const res = await fetch("http://localhost:3030/detect-persons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: dataUrl }),
      signal: AbortSignal.timeout(30_000),
    });
    const d: any = await res.json().catch(() => ({}));
    if (!d?.ok || !d.persons?.length) { console.log("no persons:", d?.error); continue; }

    // sendImg مثل الأنبوب: 1536 كحد أقصى
    const meta = await sharp(abs, { failOn: "none" }).rotate().metadata();
    const w0 = meta.width ?? 768, h0 = meta.height ?? 1024;
    const scale = Math.min(1, 1536 / Math.max(w0, h0));
    const W = Math.max(16, Math.round(w0 * scale));
    const H = Math.max(16, Math.round(h0 * scale));
    console.log(`sendImg dims: ${W}x${H}`);

    for (const p of d.persons) {
      const bbox = p.bbox;
      const [x1, y1, x2, y2] = bbox;
      const l = Math.max(0, Math.floor(x1 * W));
      const t = Math.max(0, Math.floor(y1 * H));
      const wd = Math.min(Math.max(16, Math.floor((x2 - x1) * W)), W - l);
      const ht = Math.min(Math.max(16, Math.floor((y2 - y1) * H)), H - t);
      console.log(`person ${p.index}: bbox=[${bbox.join(", ")}] → l=${l} t=${t} wd=${wd} ht=${ht} (l+wd=${l + wd}/${W}, t+ht=${t + ht}/${H})`);
      // محاولة فعلية بنفس سلسلة sharp
      try {
        const out = await sharp(buf)
          .resize(W, H, { fit: "fill" })
          .extract({ left: l, top: t, width: wd, height: ht })
          .resize(96, 96, { fit: "fill" })
          .removeAlpha().raw().toBuffer();
        console.log(`  sharp OK — raw len=${out.length}`);
      } catch (e: any) {
        console.log(`  sharp FAILED: ${e?.message}`);
        // تشخيص إضافي: أبعاد الناتج الفعلي بعد resize
        const r = await sharp(buf).resize(W, H, { fit: "fill" }).png().toBuffer();
        const m = await sharp(r).metadata();
        console.log(`  resized actual: ${m.width}x${m.height} (expected ${W}x${H})`);
      }
      // حالة إزالة الغطاء (منتصف الملابس 40%-75%)
      const bh = Math.max(0.05, y2 - y1);
      const oy1 = y1 + bh * 0.40, oy2 = y1 + bh * 0.75;
      const ot = Math.max(0, Math.floor(oy1 * H));
      const oht = Math.min(Math.max(16, Math.floor((oy2 - oy1) * H)), H - ot);
      console.log(`  outfit zone: t=${ot} ht=${oht} (t+ht=${ot + oht}/${H}) y1=${oy1.toFixed(3)} y2=${oy2.toFixed(3)}`);
    }
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
