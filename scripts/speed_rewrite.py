from pathlib import Path

p = Path("src/app/api/images/garment-swap/route.ts")
text = p.read_text()

# ---------- 1) Split runSwapPipeline: prepareSwapContext + slim run ----------
old_head_start = text.index("/**\n * The SAME pipeline as the working cloud-ai-adapter try-on, driven per")
old_getgarment_end = text.index("  const multiPerson = srcPersons.length > 1;")
new_head = '''/**
 * SPEED (طلب المالك 2026-11-14: «عملية تبديل الملابس بطيئة — أريد زيادة
 * السرعة مع المحافظة على الدقة في النتائج الصحيحة»):
 *  - السياق (كشف الأشخاص + تحميل الصور + قص المصدر) يُهيَّأ مرة واحدة لكل
 *    مهمة بدل مرة لكل نتيجة — كان يتكرر n مرة بلا فائدة.
 *  - استخراج القطعة (edit API) ووصفها (VLM) استدعاءان مستقلان يعملان
 *    بالتوازي — توفير 10-15 ثانية لكل قطعة.
 *  - القطع الفريدة تُستخرج كلها بالتوازي (prewarm) قبل بدء النتائج.
 *  - النتائج المتعددة تعمل بتزامن 2 مع فرق بدء 2.5 ثانية (تقليل 429) —
 *    النتائج مستقلة تمامًا فالتزامن لا يمسّ الدقة إطلاقًا.
 *  - فحص VLM: مهلة أقصر وتراجع 429 سريع ينتهي بقبول النتيجة بدل حجب
 *    دقائق عند تقييد المزوّد — والفحص يبقى على المحاولتين 1-2 كضمان دقة.
 * البرومبتات ومستويات المحاولات كما هي حرفيًا — الدقة لا تتغير.
 */

/** Everything prepared ONCE per job and shared by all result runs. */
type SwapContext = {
  zai: any;
  srcPersons: PersonBox[];
  refPersonsList: PersonBox[][];
  sendImg: { dataUrl: string; w: number; h: number };
  size: string;
  sizeW: number;
  sizeH: number;
  garmentCache: Map<string, { garmentUrl: string | null; description: string }>;
  getGarment: (
    refImage: number,
    refIndex: number
  ) => Promise<{ garmentUrl: string | null; description: string }>;
};

async function prepareSwapContext(
  params: SwapParams,
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void
): Promise<SwapContext> {
  const { sourcePath, garmentPaths, mappings } = params;
  const srcAbs = await resolveFilePath(sourcePath);
  const refAbsList = await Promise.all(garmentPaths.map((p) => resolveFilePath(p)));

  const up = await spawnServiceIfDown();
  if (!up) throw new SwapHttpError(503, "Detection service unavailable", "خدمة الرصد غير متاحة — أعد المحاولة.");

  onStage?.("detect", "جاري رصد الأشخاص في الصور…", "Detecting persons in all images…", 8);
  const [srcPersons, ...refPersonsList] = await Promise.all([
    detectPersons(srcAbs),
    ...refAbsList.map((p) => detectPersons(p)),
  ]);
  if (!srcPersons.length) throw new SwapHttpError(422, "No person detected in source", "لم يُرصد أي شخص في صورة المصدر");
  // Only the reference images actually used by a mapping must contain a
  // detectable person (extra unused images may stay person-free).
  const usedRefImages = new Set(mappings.map((m) => m.refImage));
  for (const ri of usedRefImages) {
    if (!refPersonsList[ri]?.length) {
      throw new SwapHttpError(422, `No person detected in reference #${ri + 1}`, `لم يُرصد أي شخص في صورة المرجع رقم ${ri + 1}`);
    }
  }

  // Auto-orient ONCE (EXIF) — detection coordinates are relative to the
  // oriented pixels.
  const srcBuf = await sharp(await fs.readFile(srcAbs), { failOn: "none" }).rotate().png().toBuffer();
  const refBufs: Buffer[] = [];
  const refSizes: Array<{ w: number; h: number }> = [];
  await Promise.all(
    refAbsList.map(async (refAbs, i) => {
      const buf = await sharp(await fs.readFile(refAbs), { failOn: "none" }).rotate().png().toBuffer();
      const meta = await sharp(buf).metadata();
      refBufs[i] = buf;
      refSizes[i] = { w: meta.width ?? 0, h: meta.height ?? 0 };
    })
  );

  // Auth self-heal: shared client (recreated automatically on 401 blips)
  const zai = await ensureZaiClient();

  // Full source photo, aspect-preserved (same as working try-on: the WHOLE
  // image is sent; pickBestSize matches its aspect so the model returns the
  // same framing).
  const sendImg = await imageForEdit(srcBuf, 1536);
  const size = pickBestSize(sendImg.w, sendImg.h);
  const [sizeW, sizeH] = size.split("x").map(Number);

  // Per-(reference-image, person) cache + in-flight dedup: parallel callers
  // asking for the SAME garment share ONE extraction (no duplicate calls).
  const garmentCache = new Map<string, { garmentUrl: string | null; description: string }>();
  const garmentInflight = new Map<string, Promise<{ garmentUrl: string | null; description: string }>>();
  const getGarment = (refImage: number, refIndex: number) => {
    const cacheKey = `${refImage}:${refIndex}`;
    const cached = garmentCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    const inflight = garmentInflight.get(cacheKey);
    if (inflight) return inflight;
    const job = (async () => {
      const rp = refPersonsList[refImage]?.[refIndex];
      if (!rp) return { garmentUrl: null, description: "" };
      const { w: refW, h: refH } = refSizes[refImage];
      const rl = Math.max(0, Math.floor(rp.bbox[0] * refW));
      const rt = Math.max(0, Math.floor(rp.bbox[1] * refH));
      const rw = Math.min(refW - rl, Math.ceil((rp.bbox[2] - rp.bbox[0]) * refW));
      const rh = Math.min(refH - rt, Math.ceil((rp.bbox[3] - rp.bbox[1]) * refH));
      const refTorso = await sharp(refBufs[refImage])
        .extract({ left: rl, top: rt, width: Math.max(16, rw), height: Math.max(16, rh) })
        .png().toBuffer();
      const torsoForAI = await imageForEdit(refTorso, 1024);
      // PARALLEL: (1) garment-only extraction (edit API) + (2) precise VLM
      // description of the COMPLETE outfit from the torso crop (chat API) —
      // independent endpoints, so both run at once (توفير 10-15 ثانية).
      // NOTE: extraction is stochastic and sometimes drops the LOWER piece
      // of a set — the DESCRIPTION therefore always comes from the full
      // torso crop (always shows the complete outfit), never from the
      // extracted image.
      const [extracted, rawDesc] = await Promise.all([
        extractGarmentOnWhite(zai, torsoForAI.dataUrl),
        describeGarment(zai, torsoForAI.dataUrl),
      ]);
      const entry = { garmentUrl: extracted ?? torsoForAI.dataUrl, description: sanitizeDescription(rawDesc) };
      garmentCache.set(cacheKey, entry);
      return entry;
    })();
    garmentInflight.set(cacheKey, job);
    void job.finally(() => garmentInflight.delete(cacheKey));
    return job;
  };

  return { zai, srcPersons, refPersonsList, sendImg, size, sizeW, sizeH, garmentCache, getGarment };
}

/** Extract & describe every UNIQUE mapped garment once, in parallel,
 *  before the result runs start (كل النتائج تجد قطعتها جاهزة). */
async function prewarmGarments(
  ctx: SwapContext,
  mappings: SwapParams["mappings"],
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void
): Promise<void> {
  const unique = [...new Set(mappings.map((m) => `${m.refImage}:${m.refIndex}`))];
  if (!unique.length) return;
  onStage?.("prepare", "استخراج القطع ووصفها بالتوازي…", "Extracting & describing garments in parallel…", 16);
  await Promise.all(
    unique.map((k) => {
      const [ri, pi] = k.split(":").map(Number);
      return ctx.getGarment(ri, pi).catch(() => ({ garmentUrl: null, description: "" }));
    })
  );
}

/**
 * ONE result run over the prepared context: the SAME proven full-photo
 * pipeline, driven per mapping. Throws SwapHttpError on failure. Reports
 * progress through onStage (Arabic + English labels) when provided.
 */
async function runSwapPipeline(
  ctx: SwapContext,
  mappings: SwapParams["mappings"],
  onStage?: (stage: string, labelAr: string, labelEn: string, percent: number) => void,
  // Multi-result variation hint (result r+1 of n) — subtle natural
  // differences allowed, same design + same identity (same as try-on).
  variation?: { index: number; total: number }
): Promise<Record<string, unknown>> {
  const { zai, srcPersons, sendImg, size, sizeW, sizeH, getGarment } = ctx;

'''
text = text[:old_head_start] + new_head + text[old_getgarment_end:]

# ---------- 2) Update getGarment call in the mapping loop ----------
text = text.replace(
  "    const refInfo = await getGarment(mp.refImage, mp.refIndex, mappingNo, mappings.length);",
  "    const refInfo = await getGarment(mp.refImage, mp.refIndex);"
)

p.write_text(text)
print("split OK — lines:", len(text.splitlines()))
