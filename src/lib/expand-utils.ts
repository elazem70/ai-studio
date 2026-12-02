import sharp from "sharp";

/**
 * Expansion fallback compositor helpers — moved out of
 * src/app/api/images/expand/route.ts (2026-11-10).
 *
 * Why: Next.js App Router route files may only export HTTP handlers +
 * config; extra exports break the generated type check. They still need
 * to be importable by scripts/test-expand-fallback.ts (quality test).
 */

/**
 * Build the padded working canvas at the exact target size:
 * blurred cover background (fills corners) + mirrored directional
 * strips (continuation hints, feathered so they blend into the
 * background without hard rectangle edges) + the original at its
 * final position.
 */
export async function buildPaddedBase(
  origBuf: Buffer,
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  extLeft: number,
  extTop: number,
  ext: { top: number; bottom: number; left: number; right: number },
  opts: { stripBlur: number; featherStrips: boolean; cornerMirror: boolean; sharpMode?: boolean }
): Promise<Buffer> {
  // Full-canvas plausible background: cover-fill. In AI-hint mode it is
  // heavily blurred (tells the model where to work); in sharpMode (the
  // deterministic fallback) it stays SHARP so the margin never reads as
  // a blurry frame. It is almost fully covered by strips+corners anyway.
  const bgPipeline = sharp(origBuf)
    .resize(targetW, targetH, { fit: "cover", position: "center" });
  const bg = await (opts.sharpMode
    ? bgPipeline
    : bgPipeline.blur(Math.max(24, Math.round(Math.min(srcW, srcH) * 0.06))))
    .modulate({ brightness: 0.99 })
    .png()
    .toBuffer();

  // Directional mirrored strips — continuation hints.
  // blur(<0.3) throws in sharp — guard so stripBlur 0 = fully SHARP
  // mirrored continuation (used by the deterministic fallback).
  const raw: Array<{ input: Buffer; left: number; top: number; w: number; h: number }> = [];
  const blurAmount = opts.stripBlur;
  const blurIfAny = (p: sharp.Sharp) => (blurAmount >= 0.3 ? p.blur(blurAmount) : p);

  if (ext.top > 0) {
    const s = await blurIfAny(sharp(origBuf)
      .extract({ left: 0, top: 0, width: srcW, height: Math.min(ext.top, srcH) })
      .flip()).resize(srcW, ext.top, { fit: "fill" }).png().toBuffer();
    raw.push({ input: s, left: extLeft, top: 0, w: srcW, h: ext.top });
  }
  if (ext.bottom > 0) {
    const s = await blurIfAny(sharp(origBuf)
      .extract({ left: 0, top: Math.max(0, srcH - ext.bottom), width: srcW, height: Math.min(ext.bottom, srcH) })
      .flip()).resize(srcW, ext.bottom, { fit: "fill" }).png().toBuffer();
    raw.push({ input: s, left: extLeft, top: srcH + extTop, w: srcW, h: ext.bottom });
  }
  if (ext.left > 0) {
    const s = await blurIfAny(sharp(origBuf)
      .extract({ left: 0, top: 0, width: Math.min(ext.left, srcW), height: srcH })
      .flop()).resize(ext.left, srcH, { fit: "fill" }).png().toBuffer();
    raw.push({ input: s, left: 0, top: extTop, w: ext.left, h: srcH });
  }
  if (ext.right > 0) {
    const s = await blurIfAny(sharp(origBuf)
      .extract({ left: Math.max(0, srcW - ext.right), top: 0, width: Math.min(ext.right, srcW), height: srcH })
      .flop()).resize(ext.right, srcH, { fit: "fill" }).png().toBuffer();
    raw.push({ input: s, left: srcW + extLeft, top: extTop, w: ext.right, h: srcH });
  }

  // Corner patches — 180° rotation of the original's corresponding
  // corner quadrants (standard mirror-continue), so NO corner is left
  // as flat/blurry filler.
  if (opts.cornerMirror) {
    const corners: Array<{ srcLeft: number; srcTop: number; w: number; h: number; dstLeft: number; dstTop: number }> = [];
    if (ext.left > 0 && ext.top > 0) corners.push({ srcLeft: 0, srcTop: 0, w: Math.min(ext.left, srcW), h: Math.min(ext.top, srcH), dstLeft: 0, dstTop: 0 });
    if (ext.right > 0 && ext.top > 0) corners.push({ srcLeft: Math.max(0, srcW - Math.min(ext.right, srcW)), srcTop: 0, w: Math.min(ext.right, srcW), h: Math.min(ext.top, srcH), dstLeft: srcW + extLeft, dstTop: 0 });
    if (ext.left > 0 && ext.bottom > 0) corners.push({ srcLeft: 0, srcTop: Math.max(0, srcH - Math.min(ext.bottom, srcH)), w: Math.min(ext.left, srcW), h: Math.min(ext.bottom, srcH), dstLeft: 0, dstTop: srcH + extTop });
    if (ext.right > 0 && ext.bottom > 0) corners.push({ srcLeft: Math.max(0, srcW - Math.min(ext.right, srcW)), srcTop: Math.max(0, srcH - Math.min(ext.bottom, srcH)), w: Math.min(ext.right, srcW), h: Math.min(ext.bottom, srcH), dstLeft: srcW + extLeft, dstTop: srcH + extTop });
    for (const c of corners) {
      const patchPipeline = sharp(origBuf)
        .extract({ left: c.srcLeft, top: c.srcTop, width: c.w, height: c.h })
        .rotate(180);
      const cornerBlur = Math.round(opts.stripBlur * 0.5);
      const patch = await (cornerBlur >= 0.3 ? patchPipeline.blur(cornerBlur) : patchPipeline)
        .png().toBuffer();
      raw.push({ input: patch, left: c.dstLeft, top: c.dstTop, w: c.w, h: c.h });
    }
  }

  // Feather every strip's edges so they melt into the background
  // (no hard rectangle borders in the AI's input preview).
  const strips: Array<{ input: Buffer; left: number; top: number }> = [];
  for (const s of raw) {
    strips.push({
      input: opts.featherStrips ? await featherEdges(s.input, s.w, s.h) : s.input,
      left: s.left,
      top: s.top,
    });
  }

  // NOTE: paste the original HARD into the draft. A feathered paste
  // (tried) destabilizes the model into mosaics/artstyles — the hard
  // edge reads as "photo on canvas" which the model preserves.
  return sharp(bg)
    .composite([
      ...strips.map((s) => ({ input: s.input, left: s.left, top: s.top, blend: "over" as const })),
      { input: origBuf, left: extLeft, top: extTop, blend: "over" as const },
    ])
    .png()
    .toBuffer();
}

export async function featherEdges(
  buf: Buffer,
  w: number,
  h: number
): Promise<Buffer> {
  const f = Math.max(6, Math.round(Math.min(w, h) * 0.12));
  const blur = Math.max(4, Math.round(f * 0.7));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect x="${-blur * 2}" y="${-blur * 2}" width="${w + blur * 4}" height="${h + blur * 4}" fill="white"/>
  <rect x="${f}" y="${f}" width="${Math.max(1, w - 2 * f)}" height="${Math.max(1, h - 2 * f)}" fill="black"/>
</svg>`;
  const maskGray = await sharp(Buffer.from(svg)).blur(blur).greyscale().raw().toBuffer();
  const rgb = await sharp(buf).removeAlpha().toColourspace("srgb").png().toBuffer();
  return sharp(rgb)
    .joinChannel(maskGray, { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer();
}

export async function buildFeatheredCenter(
  origBuf: Buffer,
  w: number,
  h: number,
  seam: number
): Promise<Buffer> {
  const blur = Math.max(4, Math.round(seam * 0.8));
  // White over-extends past the canvas so the OUTER border of the
  // original stays fully opaque; only the inner edge feathers.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <rect x="${-blur * 2}" y="${-blur * 2}" width="${w + blur * 4}" height="${h + blur * 4}" fill="white"/>
  <rect x="${seam}" y="${seam}" width="${Math.max(1, w - 2 * seam)}" height="${Math.max(1, h - 2 * seam)}" fill="black"/>
</svg>`;
  const maskGray = await sharp(Buffer.from(svg))
    .blur(blur)
    .greyscale()
    .raw()
    .toBuffer();

  const rgb = await sharp(origBuf).removeAlpha().toColourspace("srgb").png().toBuffer();
  return sharp(rgb)
    .joinChannel(maskGray, { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer();
}
