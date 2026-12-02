import sharp from "sharp";
const src = await sharp("data/uploads/mwjcdrgo-b21f3c56ccbf.jpg").rotate().png().toBuffer();
const meta = await sharp(src).metadata();
const W = meta.width, H = meta.height;
const res = await sharp("data/results/garment-swap-1794926012531-2u80k3.png").resize(W, H, {fit:"fill"}).png().toBuffer();
async function regionDiff(bufA, bufB, bbox, label) {
  const [x1,y1,x2,y2] = bbox;
  const l = Math.max(0, Math.floor(x1*W)), t = Math.max(0, Math.floor(y1*H));
  const wd = Math.min(Math.max(16, Math.floor((x2-x1)*W)), W-l);
  const ht = Math.min(Math.max(16, Math.floor((y2-y1)*H)), H-t);
  const a = await sharp(bufA).extract({left:l,top:t,width:wd,height:ht}).resize(96,96,{fit:"fill"}).removeAlpha().raw().toBuffer();
  const b = await sharp(bufB).extract({left:l,top:t,width:wd,height:ht}).resize(96,96,{fit:"fill"}).removeAlpha().raw().toBuffer();
  let s=0; const n=Math.min(a.length,b.length);
  for (let i=0;i<n;i++) s += Math.abs(a[i]-b[i]);
  console.log(label, "=", (s/n).toFixed(2));
}
// woman-right torso (UNCHANGED through everything): bbox [0.47,0.29,0.68,0.73]
await regionDiff(src, res, [0.47, 0.29+0.44*0.40, 0.68, 0.29+0.44*0.75], "woman-right torso (no real change)");
// woman-left torso (SWAPPED): bbox [0.30,0.27,0.54,0.81]
await regionDiff(src, res, [0.30, 0.27+0.54*0.40, 0.54, 0.27+0.54*0.75], "woman-left torso (real swap)");
// background strip (top right area)
await regionDiff(src, res, [0.75, 0.05, 0.98, 0.35], "background (noise floor)");
// woman-right HEAD area (removal pass changed hair?) 
await regionDiff(src, res, [0.47, 0.29, 0.68, 0.29+0.44*0.35], "woman-right head area");
