// Runtime sanity check for the pasteRegion mask math (mirrors route.ts logic)
import sharp from "sharp";

const W = 800, H = 1200;
const rect = { left: 100, top: 200, width: 400, height: 600 };
const faceRects = [{ left: 200, top: 260, width: 160, height: 200 }]; // inside crop

// base: red full image with a white square at the crop area (simulating old garment)
const base = await sharp({
  create: { width: W, height: H, channels: 3, background: { r: 200, g: 30, b: 30 } },
}).png().toBuffer();

// edited crop: blue with green center dot
const editedCrop = await sharp({
  create: { width: rect.width, height: rect.height, channels: 3, background: { r: 30, g: 60, b: 200 } },
}).png().toBuffer();

// --- pasteRegion core ---
const cw = rect.width, ch = rect.height;
const f = Math.max(6, Math.min(36, Math.round(Math.min(cw, ch) * 0.09)));
const inset = Math.min(f, Math.max(2, Math.floor(Math.min(cw, ch) / 4)));
const regionSvg =
  `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}">` +
  `<rect x="${inset}" y="${inset}" width="${Math.max(1, cw - 2 * inset)}" height="${Math.max(1, ch - 2 * inset)}" fill="#fff"/></svg>`;
const a1 = await sharp(Buffer.from(regionSvg)).greyscale().blur(Math.max(0.4, f / 2.2)).raw().toBuffer();
console.log("alpha1 length:", a1.length, "expected:", cw * ch);

let alpha = a1;
const validFaces = faceRects.filter((fr) => {
  const fl = Math.max(0, fr.left - rect.left);
  const ft = Math.max(0, fr.top - rect.top);
  const fr2 = Math.min(cw, fr.left - rect.left + fr.width);
  const fb2 = Math.min(ch, fr.top - rect.top + fr.height);
  return fr2 - fl > 8 && fb2 - ft > 8;
});
console.log("validFaces:", validFaces.length);
if (validFaces.length) {
  const faceSvgParts = validFaces.map((fr) => {
    const fl = Math.max(0, fr.left - rect.left);
    const ft = Math.max(0, fr.top - rect.top);
    const w = Math.min(cw, fr.left - rect.left + fr.width) - fl;
    const h = Math.min(ch, fr.top - rect.top + fr.height) - ft;
    return `<rect x="${fl}" y="${ft}" width="${Math.max(4, Math.ceil(w))}" height="${Math.max(4, Math.ceil(h))}" fill="#000" rx="${Math.round(Math.min(w, h) * 0.3)}"/>`;
  });
  const faceSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${cw}" height="${ch}">` +
    `<rect x="0" y="0" width="${cw}" height="${ch}" fill="#fff"/>${faceSvgParts.join("")}</svg>`;
  const faceBlur = Math.max(3, Math.round(Math.min(cw, ch) * 0.05));
  const a2 = await sharp(Buffer.from(faceSvg)).greyscale().blur(faceBlur).raw().toBuffer();
  alpha = Buffer.allocUnsafe(cw * ch);
  for (let i = 0; i < alpha.length; i++) alpha[i] = Math.min(a1[i], a2[i]);
  console.log("face mask OK, center alpha (should be ~0):", alpha[Math.floor(ch/2)*cw + Math.floor(cw/2)]);
}

console.log("face mask: alpha at true face center (crop 180,160):", alpha[160 * cw + 180], "(should be ~0)");

// Build RGBA manually (same as fixed route.ts)
const rgb = await sharp(editedCrop).removeAlpha().raw().toBuffer();
const rgbaBuf = Buffer.allocUnsafe(cw * ch * 4);
for (let i = 0, j = 0; i < cw * ch; i++, j += 4) {
  rgbaBuf[j] = rgb[i * 3]; rgbaBuf[j + 1] = rgb[i * 3 + 1]; rgbaBuf[j + 2] = rgb[i * 3 + 2]; rgbaBuf[j + 3] = alpha[i];
}
const rgbaPng = await sharp(rgbaBuf, { raw: { width: cw, height: ch, channels: 4 } }).png().toBuffer();
const buf = await sharp(base, { failOn: "none" })
  .composite([{ input: rgbaPng, left: rect.left, top: rect.top }])
  .png()
  .toBuffer();
console.log("out size:", (await sharp(buf).metadata()).width, "x", (await sharp(buf).metadata()).height);

// probes: outside crop = red; crop interior = blue; face center = red (protected)
const px = async (x, y) => {
  const d = await sharp(buf).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer();
  return [d[0], d[1], d[2]];
};
console.log("outside (50,50):", await px(50, 50), "expect [200,30,30]");
console.log("crop interior (300,600):", await px(300, 600), "expect ~[30,60,200]");
console.log("face center (280,360):", await px(280, 360), "expect ~[200,30,30] (protected)");
console.log("crop edge fade (105,205):", await px(105, 205), "expect mostly red (feather)");
await sharp(buf).toFile("/tmp/paste-test.png");
console.log("saved /tmp/paste-test.png");
