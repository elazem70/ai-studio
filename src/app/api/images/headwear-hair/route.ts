/**
 * /api/images/headwear-hair — الأداتان المستقلتان (طلب المالك 2026-11-28:
 * «لا يوجد نزع غطاء الرأس ولا لون الشعر» — كانتا مدفونتين داخل حوار شرطي
 * يظهر فقط عند رصد غطاء في سياق التوليد؛ الآن أداتان صريحتان):
 *
 *   action = "remove-headwear" → نزع الغطاء وإظهار الشعر الطبيعي
 *              + اختيار لون الشعر اختياري (colorId) أو لكل مربع (boxColors)
 *   action = "hair-color"      → تغيير لون الشعر فقط (لأي صورة، حتى بلا غطاء)
 *              + colorId أو boxColors [{sourceIndex, colorId}]
 *
 * التوسعة 2026-11-28 (طلب المالك: «طول الشعر وقصة الشعر في جميع صفحات
 * المشروع»): عمليتان جديدتان بنفس الضمانات (قفل الوجوه + غير متزامنة +
 * فشل سريع عند استنفاد الحصة):
 *
 *   action = "hair-length"     → تغيير طول الشعر فقط (lengthId أو boxTargets)
 *   action = "hairstyle"       → تغيير قصة الشعر فقط (styleId أو boxTargets)
 *
 *   boxTargets = [{sourceIndex, lengthId?, styleId?}] — تحديد لكل شخص على حدة.
 *
 * الضمانات (نفس عقيدة garment-swap):
 *  - قفل الوجوه: بعد كل توليد تُلصق وجوه الأصل بكسل-بكسل (/restore-faces)
 *  - فشل سريع عند حصة مستنفدة (isSustainedThrottle)
 *  - المهمة غير متزامنة (createTask + poll /api/task/status?id=…) — لا تعليق
 *    للمعاينة عبر البروكسي
 *  - كل شخص آخر في الصورة يبقى كما هو حرفياً (TARGET RULE)
 */
import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import sharp from "sharp";
import { resolveFilePath, dataRootSync } from "@/lib/security/resolve-file-path";
import { HAIR_COLORS, HAIR_COLOR_NATURAL_ID, type HairColor } from "@/lib/hair-colors";
import { getHairLength, getHairStyle, type HairOption } from "@/lib/hair-options";
import { createTask, updateTask } from "@/lib/task-store";
import { getGatewayZai, isSustainedThrottle } from "@/lib/ai-gateway";
import { trackUsage } from "@/lib/usage";

const DATA_ROOT = dataRootSync();
const R = path.join(DATA_ROOT, "results");
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function findColor(colorId: string): HairColor | undefined {
  return HAIR_COLORS.find((c) => c.id === colorId);
}

/** أسماء المواقع بالإنجليزية للبرومبت (ترتيب المربعات = أكبر وجه أولاً كما
 *  تعرضه الواجهة — نفس ترتيب /detect-persons؛ والموقع الفيزيائي بالوسط-إكس). */
const POS_EN = [
  "the first person from the left",
  "the second person from the left",
  "the third person from the left",
  "the fourth person from the left",
  "the fifth person from the left",
  "the sixth person from the left",
];

/** /detect-persons يرجع الأشخاص بترتيب أكبر-وجه-أولاً (= ترتيب مربعات
 *  الواجهة). نحسب موقع كل مربع فيزيائياً (وسط-إكس) لنسمّيه في البرومبت
 *  «الأول من اليسار» إلخ بدقة. */
async function detectPersonsByLeft(absPath: string): Promise<number[]> {
  try {
    const b64 = (await fs.readFile(absPath)).toString("base64");
    const res = await fetch(`${process.env.FACE_SWAP_URL || "http://localhost:3030"}/detect-persons`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: `data:image/jpeg;base64,${b64}` }),
      signal: AbortSignal.timeout(60_000),
    });
    const data: any = await res.json();
    const persons: Array<{ index: number; bbox: number[] }> = data?.persons ?? [];
    const w = data?.width || 1;
    // persons[i].index = ترتيب مربع الواجهة (أكبر وجه أولاً) — نرتبهم فيزيائياً
    return persons
      .slice()
      .sort((a, b) => (a.bbox[0] + a.bbox[2]) / 2 - (b.bbox[0] + b.bbox[2]) / 2)
      .map((p) => p.index);
  } catch {
    return [];
  }
}

/** قفل الوجوه — تسلسل صارم (الخدمة تحمل النماذج في الذاكرة). */
let _faceChain: Promise<unknown> = Promise.resolve();
async function restoreFaces(
  sourceDataUrl: string,
  resultDataUrl: string
): Promise<{ image: string; restored: number } | null> {
  const run = async (): Promise<{ image: string; restored: number } | null> => {
    try {
      const res = await fetch(`${process.env.FACE_SWAP_URL || "http://localhost:3030"}/restore-faces`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: sourceDataUrl, result: resultDataUrl, colorMatch: 0.5 }),
        signal: AbortSignal.timeout(180_000),
      });
      const data: any = await res.json();
      if (!res.ok || !data?.ok || !data?.image) return null;
      return { image: data.image, restored: Number(data.restored || 0) };
    } catch {
      return null;
    }
  };
  const out = _faceChain.then(run, run);
  _faceChain = out.catch(() => null);
  return out;
}

export async function POST(req: NextRequest) {
  trackUsage("headwear_hair");
  const body = await req.json().catch(() => ({}));
  const action: "remove-headwear" | "hair-color" | "hair-length" | "hairstyle" | undefined = body?.action;
  const ACTIONS = ["remove-headwear", "hair-color", "hair-length", "hairstyle"] as const;
  const AR_LABEL: Record<(typeof ACTIONS)[number], string> = {
    "remove-headwear": "نزع غطاء الرأس",
    "hair-color": "لون الشعر",
    "hair-length": "طول الشعر",
    "hairstyle": "قصة الشعر",
  };
  if (!action || !ACTIONS.includes(action)) {
    return NextResponse.json({ error: "Invalid action", message: "action يجب أن تكون remove-headwear أو hair-color أو hair-length أو hairstyle" }, { status: 400 });
  }
  if (!body.sourcePath) return NextResponse.json({ error: "Missing sourcePath" }, { status: 400 });
  try { body.sourcePath = await resolveFilePath(body.sourcePath); } catch { return NextResponse.json({ error: "Source not found" }, { status: 404 }); }

  // الألوان: colorId واحد للصورة كلها، أو لكل مربع boxColors[]
  const wholeColor: HairColor | undefined = body.colorId ? findColor(String(body.colorId)) : undefined;
  if (body.colorId && !wholeColor) return NextResponse.json({ error: "Unknown colorId" }, { status: 400 });
  const boxColors: Array<{ sourceIndex: number; color?: HairColor }> = Array.isArray(body.boxColors)
    ? body.boxColors
        .filter((b: any) => Number.isInteger(Number(b?.sourceIndex)))
        .slice(0, 6)
        .map((b: any) => ({ sourceIndex: Number(b.sourceIndex), color: b?.colorId ? findColor(String(b.colorId)) : undefined }))
    : [];

  // تحديد الطول/القصة: قيمة واحدة للصورة كلها (lengthId/styleId) أو لكل
  // مربع boxTargets [{sourceIndex, lengthId?, styleId?}]
  const wholeLength: HairOption | undefined = body.lengthId ? getHairLength(String(body.lengthId)) : undefined;
  if (body.lengthId && !wholeLength) return NextResponse.json({ error: "Unknown lengthId" }, { status: 400 });
  const wholeStyle: HairOption | undefined = body.styleId ? getHairStyle(String(body.styleId)) : undefined;
  if (body.styleId && !wholeStyle) return NextResponse.json({ error: "Unknown styleId" }, { status: 400 });
  const boxTargets: Array<{ sourceIndex: number; length?: HairOption; style?: HairOption }> = Array.isArray(body.boxTargets)
    ? body.boxTargets
        .filter((b: any) => Number.isInteger(Number(b?.sourceIndex)))
        .slice(0, 6)
        .map((b: any) => ({
          sourceIndex: Number(b.sourceIndex),
          length: b?.lengthId ? getHairLength(String(b.lengthId)) : undefined,
          style: b?.styleId ? getHairStyle(String(b.styleId)) : undefined,
        }))
    : [];

  const taskId = createTask(AR_LABEL[action]);
  (async () => {
    try {
      if (isSustainedThrottle()) {
        updateTask(taskId, { status: "error", error: "حصة الذكاء الاصطناعي مستنفدة مؤقتًا لدى المزوّد — جرّب بعد بضع دقائق عند تجدد الحصة." });
        return;
      }
      updateTask(taskId, { status: "processing", progress: 10 });

      const zai = await getGatewayZai();
      const meta = await sharp(body.sourcePath).metadata();
      const sW = meta.width ?? 768, sH = meta.height ?? 1024;
      const srcB64 = (await fs.readFile(body.sourcePath)).toString("base64");
      const srcUrl = `data:image/jpeg;base64,${srcB64}`;

      // مواقع المربعات فيزيائياً (لأسماء البرومبت الدقيقة)
      const order = await detectPersonsByLeft(body.sourcePath);
      const posName = (uiIndex: number): string => {
        const pos = order.indexOf(uiIndex);
        return POS_EN[pos >= 0 ? pos : 0];
      };

      // بناء البرومبت
      let prompt: string;
      if (action === "remove-headwear") {
        const colorClauses: string[] = [];
        for (const b of boxColors) {
          if (b.color && b.color.id !== HAIR_COLOR_NATURAL_ID) {
            colorClauses.push(`${posName(b.sourceIndex)}: hair color must be ${b.color.en} (${b.color.hex})`);
          }
        }
        const wholeClause = wholeColor && wholeColor.id !== HAIR_COLOR_NATURAL_ID
          ? ` Every person's revealed hair color must be ${wholeColor.en} (${wholeColor.hex}).`
          : "";
        prompt =
          "Remove the head covering (hat, cap, beanie, hood, scarf-hat, headscarf/hijab and any headwear) from every person in the photo and reveal their natural hair.\n" +
          "- The hair must look completely natural and realistic: correct hairline, natural volume, realistic texture, matching each person's age.\n" +
          "- Keep each person's FACE, identity, expression, pose, clothing, body and the background EXACTLY unchanged.\n" +
          "- Do not change anyone's face or add makeup. No seams, no borders." +
          wholeClause +
          (colorClauses.length ? `\nHair colors per person (critical):\n- ${colorClauses.join("\n- ")}` : "");
      } else if (action === "hair-color") {
        const colorClauses: string[] = [];
        for (const b of boxColors) {
          if (b.color) colorClauses.push(`${posName(b.sourceIndex)}: hair color must become ${b.color.en} (${b.color.hex})`);
        }
        const wholeClause = wholeColor
          ? ` Change every person's hair color to ${wholeColor.en} (${wholeColor.hex}).`
          : "";
        if (!wholeClause && !colorClauses.length) {
          updateTask(taskId, { status: "error", error: "لم يُحدد لون — مرّر colorId أو boxColors" });
          return;
        }
        prompt =
          "Change ONLY the hair color as specified below.\n" +
          "- Keep the hairstyle shape/length, faces, identity, expressions, headwear (if any), clothing, pose and background COMPLETELY unchanged.\n" +
          "- Only the hair COLOR changes; texture stays natural and realistic. No seams." +
          wholeClause +
          (colorClauses.length ? `\nPer person (critical):\n- ${colorClauses.join("\n- ")}` : "");
      } else if (action === "hair-length") {
        // طول الشعر فقط (طلب المالك 2026-11-28) — اللون والقصة والوجه والغطاء
        // والملابس تبقى كما هي حرفياً.
        const lenClauses: string[] = [];
        for (const b of boxTargets) {
          if (b.length) lenClauses.push(`${posName(b.sourceIndex)}: hair length must become ${b.length.en}`);
        }
        const wholeLenClause = wholeLength
          ? ` Every person's hair length must become ${wholeLength.en}.`
          : "";
        if (!wholeLenClause && !lenClauses.length) {
          updateTask(taskId, { status: "error", error: "لم يُحدد الطول — مرّر lengthId أو boxTargets" });
          return;
        }
        prompt =
          "Change ONLY the hair LENGTH as specified below.\n" +
          "- Keep the same hair color, same hairstyle style, faces, identity, expressions, headwear (if any), clothing, pose and background COMPLETELY unchanged.\n" +
          "- The new hair length must look completely natural and realistic: correct hairline, natural volume, realistic texture, matching each person's age. No seams, no borders." +
          wholeLenClause +
          (lenClauses.length ? `\nPer person (critical):\n- ${lenClauses.join("\n- ")}` : "");
      } else {
        // قصة الشعر فقط (طلب المالك 2026-11-28) — اللون والطول والوجه والغطاء
        // والملابس تبقى كما هي حرفياً.
        const styleClauses: string[] = [];
        for (const b of boxTargets) {
          if (b.style) styleClauses.push(`${posName(b.sourceIndex)}: hairstyle must become ${b.style.en}`);
        }
        const wholeStyleClause = wholeStyle
          ? ` Every person's hairstyle must become ${wholeStyle.en}.`
          : "";
        if (!wholeStyleClause && !styleClauses.length) {
          updateTask(taskId, { status: "error", error: "لم تُحدد القصة — مرّر styleId أو boxTargets" });
          return;
        }
        prompt =
          "Change ONLY the hairstyle (the hair shape/cut/styling) as specified below.\n" +
          "- Keep the same hair color, same hair length, faces, identity, expressions, headwear (if any), clothing, pose and background COMPLETELY unchanged.\n" +
          "- The new hairstyle must look completely natural and realistic, matching each person's age and gender. No seams, no borders." +
          wholeStyleClause +
          (styleClauses.length ? `\nPer person (critical):\n- ${styleClauses.join("\n- ")}` : "");
      }

      updateTask(taskId, { progress: 30 });
      // FRAME-LOCK: أقرب مقاس مدعوم بنفس نسبة العرض/الارتفاع ثم ملء تام
      const sup = ["1024x1024", "768x1344", "864x1152", "1344x768", "1152x864", "1440x720", "720x1440"];
      let best = sup[0], bd = Infinity;
      for (const s of sup) {
        const [sw, sh] = s.split("x").map(Number);
        const d = Math.abs(sw / sh - sW / sH);
        if (d < bd) { bd = d; best = s; }
      }
      const [cw, ch] = best.split("x").map(Number);
      const fitted = await sharp(body.sourcePath).resize(cw, ch, { fit: "fill", kernel: "lanczos3" }).png().toBuffer();
      const er = await (zai.images.generations.edit as any)({
        prompt,
        images: [{ url: `data:image/png;base64,${fitted.toString("base64")}` }],
        size: best,
      });
      const b64 = er?.data?.[0]?.base64;
      if (!b64) { updateTask(taskId, { status: "error", error: "المزوّد لم يرجع نتيجة (فلتر محتوى؟)" }); return; }
      updateTask(taskId, { progress: 70 });

      // إعادة الأبعاد الأصلية + قفل الوجوه
      let buf: Buffer = Buffer.from(b64, "base64");
      const om = await sharp(buf).metadata();
      if (om.width !== sW || om.height !== sH) {
        buf = await sharp(buf).resize(sW, sH, { kernel: "lanczos3", fit: "fill" }).png().toBuffer();
      }
      updateTask(taskId, { progress: 82 });
      const locked = await restoreFaces(srcUrl, `data:image/png;base64,${buf.toString("base64")}`);
      let finalBuf = buf;
      let restored = 0;
      if (locked?.image) {
        const m = locked.image.match(/^data:image\/(\w+);base64,(.+)$/);
        if (m) { finalBuf = Buffer.from(m[2], "base64"); restored = locked.restored; }
      }
      updateTask(taskId, { progress: 92 });

      const name = `${action}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
      const outPath = path.join(R, name);
      await fs.mkdir(R, { recursive: true });
      await fs.writeFile(outPath, finalBuf);
      updateTask(taskId, {
        status: "done", progress: 100,
        result: { url: `/results/${name}`, path: outPath, width: sW, height: sH, size: finalBuf.length, method: action, facesRestored: restored },
      });
    } catch (e) {
      updateTask(taskId, { status: "error", error: e instanceof Error ? e.message : String(e) });
    }
  })();

  return NextResponse.json({ taskId, status: "pending", message: `Poll /api/task/status?id=${taskId}` });
}
