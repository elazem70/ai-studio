#!/usr/bin/env python3
"""Studio E2E comparison: source vs result1 vs result2 (full + face zooms)."""
from PIL import Image, ImageDraw

DIR = "/home/z/my-project/download/face-lock-test"
files = ["source-3people.png", "studio-result-1.png", "studio-result-2.png"]
labels = ["SOURCE (original)", "STUDIO RESULT 1", "STUDIO RESULT 2"]
# face boxes from detection on the results (x1,y1,x2,y2)
FACES = {
    "left":  (116.6, 115.7, 349.1, 473.3),
    "mid":   (415.1, 177.9, 640.1, 517.1),
    "right": (711.8, 144.5, 958.0, 484.0),
}
cols = [Image.open(f"{DIR}/{f}").convert("RGB") for f in files]
CW = 560

row0 = [c.resize((CW, int(c.height * CW / c.width))) for c in cols]
h0 = max(r.height for r in row0)

zoom_rows = []
for name, box in FACES.items():
    x1, y1, x2, y2 = box
    pad = 30
    b = (int(max(0, x1 - pad)), int(max(0, y1 - pad)), int(min(cols[0].width, x2 + pad)), int(min(cols[0].height, y2 + pad)))
    zr = [c.crop(b) for c in cols]
    zr = [z.resize((CW, int(z.height * CW / z.width))) for z in zr]
    zoom_rows.append((name, zr, max(z.height for z in zr)))

total_h = (h0 + 28) + sum(h + 28 for _, _, h in zoom_rows)
strip = Image.new("RGB", (CW * 3 + 40, total_h), "white")
d = ImageDraw.Draw(strip)
x = 10; y = 4
for im, lab in zip(row0, labels):
    d.text((x + 2, y), lab, fill="black")
    strip.paste(im, (x, y + 16))
    x += CW + 10
y += h0 + 28
for name, zr, zh in zoom_rows:
    x = 10
    d.text((x, y), f"FACE ZOOM — {name} person", fill="black")
    y += 16
    for im in zr:
        strip.paste(im, (x, y))
        x += CW + 10
    y += zh + 12

strip.save(f"{DIR}/studio-e2e-compare.png")
small = strip.copy()
small.thumbnail((1400, 1400))
small.save("/tmp/render/studio-e2e-small.png")
print("ok", strip.size, small.size)
