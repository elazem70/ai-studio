from pathlib import Path

p = Path("src/app/api/images/garment-swap/route.ts")
text = p.read_text()

start_marker = "    // REGIONAL EDIT (بلاغ المالك 2026-11-14): منطقة الشخص الهدف تُحسب مرة"
end_marker = "    applied.push({ sourceIndex: mp.sourceIndex, refIndex: mp.refIndex, attempts });"

si = text.index(start_marker)
ei = text.index(end_marker)
assert si < ei

new_block = '''    const targetClause = multiPerson ? buildTargetClause(sp, srcPersons) : "";

    // --------------------------------------------------------------
    // FULL-PHOTO SWAP (النظام المؤكَّد الذي أكّد المالك أنه يعمل جيدًا):
    // كل محاولة ترسل الصورة الكاملة + القطعة المستخرجة على الأبيض كمُرجع
    // ثانٍ، بمستوى برومبت متصاعد (1→2→3). المحاولتان 2+ تضيفان قفل عزل
    // صارم للشخص الهدف (TARGET LOCK) — علاج «النتائج على الشخص الخطأ».
    // الفحص بعد المحاولتين 1-2 يرفض: بقايا الملابس القديمة، ألبس الشخص
    // الخطأ، أو تغيّر هوية الوجه. لا قصّ ولا لصق ولا تركيب ميكانيكي.
    // --------------------------------------------------------------
    let success = false;
    let attempts = 0;
    let lastRejected = false;

    while (!success && attempts < 3) {
      attempts++;
      onStage?.(
        `edit-${mappingNo}-${attempts}`,
        `توليد الملابس الجديدة (${mappingNo}/${mappings.length})…`,
        `Generating new garment (${mappingNo}/${mappings.length})…`,
        40 + ((mappingNo - 1) / mappings.length) * 45
      );
      const imgForAi = await fitToCanvasAspect(currentImg.dataUrl, sizeW, sizeH);
      const prompt =
        buildTryOnPrompt(
          attempts as 1 | 2 | 3,
          refInfo.description,
          true,
          attempts >= 2 ? targetClause + buildTargetLockClause(sp, srcPersons) : targetClause
        ) + variationHint;
      const images: Array<{ url: string }> = [
        { url: imgForAi },
        { url: refInfo.garmentUrl },
      ];

      let outB64: string | undefined;
      try {
        const editRes = await with429Retry<{ data?: Array<{ base64?: string }> }>("garment edit", async () => {
          const client = await ensureZaiClient(); // fresh after any auth refresh
          return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({ prompt, images, size }), 180_000, "garment edit");
        }, [6_000, 18_000, 40_000, 70_000, 120_000, 180_000]);
        outB64 = editRes?.data?.[0]?.base64;
      } catch (e) {
        if (is429Error(e) && !isContentFilterError(e)) {
          // 429 survived the FULL retry tail (~7 min) — the cloud AI is
          // hard-throttled right now. Surface a clear rate-limit message
          // (شحن تركيبة ميكانيكية خام هنا كان سبب «الملابس كأنها قصّت
          // بمقص» — لا يعود لهذا المسار أبدًا).
          throw new SwapHttpError(
            429,
            "AI rate limited",
            "الذكاء الاصطناعي مقيّد حاليًا بسبب كثرة الطلبات (429). انتظر بضع دقائق ثم أعد المحاولة — التقييد مؤقت ويخفّ تلقائيًا."
          );
        }
        if (!isContentFilterError(e)) throw e;
        // Content-filter → safe retry prompt (same as working pipeline).
        try {
          const safeRes = await with429Retry<{ data?: Array<{ base64?: string }> }>("garment edit safe", async () => {
            const client = await ensureZaiClient();
            return withTimeout<{ data?: Array<{ base64?: string }> }>((client.images.generations.edit as any)({
              prompt:
                `Fashion photography: This person is wearing ${refInfo.description || "a new stylish garment"}. ` +
                "Photorealistic fashion editorial photograph. Preserve the person's face, pose, hair, and background exactly. " +
                "Exactly five fingers per hand and five toes per foot — same person identity. " +
                "Apply the new garment with realistic folds and lighting." + targetClause,
              images: [{ url: imgForAi }],
              size,
            }), 180_000, "garment edit safe");
          });
          outB64 = safeRes?.data?.[0]?.base64;
        } catch (safeErr) {
          if (!isContentFilterError(safeErr)) throw safeErr;
          console.warn(`[garment-swap] mapping ${mappingNo}: safe prompt also content-filtered`);
          if (attempts < 3) continue; // next ladder level
          throw new SwapHttpError(422, "Content policy rejected", CONTENT_FILTER_AR);
        }
      }
      if (!outB64) throw new Error("AI returned no image");
      const editedRaw = Buffer.from(outB64, "base64");
      if (editedRaw.length < 1000) throw new Error("AI result too small");

      // INVERSE-STRETCH: cancel the pre-stretch → exact send dimensions,
      // true proportions and full field of view preserved (proven flow).
      const edited = await sharp(editedRaw)
        .resize(sendImg.w, sendImg.h, { fit: "fill", kernel: "lanczos3" })
        .png()
        .toBuffer();
      const attemptDataUrl = `data:image/png;base64,${edited.toString("base64")}`;

      // VLM verification on attempts 1-2 — rejects: old outfit remnants,
      // garment on the WRONG person, drifted identity. The last attempt
      // always ships (the strongest prompt level by then).
      if (attempts <= 2) {
        onStage?.(
          `verify-${mappingNo}`,
          "فحص جودة النتيجة…",
          "Verifying result quality…",
          60 + ((mappingNo - 1) / mappings.length) * 30
        );
        const verification = await verifySwapResult(
          zai,
          attemptDataUrl,
          currentImg.dataUrl,
          refInfo.description,
          multiPerson ? personPositionName(sp, srcPersons) : null
        );
        const failed =
          verification.oldOutfitVisible ||
          verification.wrongPerson ||
          !verification.identityPreserved;
        if (failed && attempts < 3) {
          lastRejected = true;
          console.warn(
            `[garment-swap] verification failed (attempt ${attempts}): ${verification.reason}` +
              `${verification.wrongPerson ? " [wrong-person]" : ""}` +
              `${!verification.identityPreserved ? " [identity-drift]" : ""} — retrying with stronger prompt + TARGET LOCK`
          );
          continue; // retry with stronger prompt
        }
        if (!failed) lastRejected = false; // verified OK
      }

      success = true;
      resultBuf = edited;
      if (lastRejected) {
        console.warn(
          `[garment-swap] mapping ${mappingNo}: last attempt still rejected — shipping it as-is`
        );
      }
      // Chain: the next mapping edits THIS result. ALWAYS chained — every
      // mapped person must end up changed in the final photo.
      currentImg = { dataUrl: attemptDataUrl, w: sendImg.w, h: sendImg.h };
    }

'''

text = text[:si] + new_block + text[ei:]
p.write_text(text)
print("loop rewritten OK")
