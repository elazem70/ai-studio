#!/usr/bin/env python3
"""3-column horizontal comparison + face crop zoom rows."""
from PIL import Image, ImageDraw

DIR = "/home/z/my-project/download/face-lock-test"
# Face boxes from the restore report (resultBbox): left man, middle woman, right man
FACES = [
    (126.8, 146.6, 351.1, 472.5),
    (417.9, 201.6, 635.2, 513.8),
    (708.0, 170.1, 942.2, 479.1),
]
files = ["source-3people.png", "edited-no-lock.png", "restored.png"]
cols = [Image.open(f"{DIR}/{f}").convert("RGB") for f in files]

CW = 640  # column width
rows = []
# Row 0: full images
row0 = [c.resize((CW, int(c.height * CW / c.width))) for c in cols]
h0 = max(r.height for r in row0)

# Row 1: face zooms (middle woman), Row 2: left man zoom
zoom_rows = []
for fidx in (1, 0):
    x1, y1, x2, y2 = FACES[fidx]
    pad = 40
    box = (int(max(0, x1 - pad)), int(max(0, y1 - pad)), int(min(cols[0].width, x2 + pad)), int(min(cols[0].height, y2 + pad)))
    zr = []
    for c in cols:
        z = c.crop(box)
        z = z.resize((CW, int(z.height * CW / z.width)))
        zr.append(z)
    zoom_rows.append((zr, max(z.height for z in zr)))

total_h = (h0 + 30) + sum(h + 30 for _, h in zoom_rows) + 30
strip = Image.new("RGB", (CW * 3 + 40, total_h), "white")
d = ImageDraw.Draw(strip)
labels = ["SOURCE", "EDITED", "RESTORED"]
x = 10
y = 5
d.text((x, y), "FULL", fill="black")
y += 20
for im, lab in zip(row0, labels):
    d.text((x + 4, y + 2), lab, fill="black")
    strip.paste(im, (x, y + 18))
    x += CW + 10
y += h0 + 30

for zi, (zr, zh) in enumerate(zoom_rows):
    x = 10
    d.text((x, y), f"FACE ZOOM person {zi+1}", fill="black")
    y += 20
    for im, lab in zip(zr, labels):
        strip.paste(im, (x, y))
        x += CW + 10
    y += zh + 30

strip.save(f"{DIR}/compare-h.png")
small = strip.copy()
small.thumbnail((1400, 1400))
small.save("/tmp/render/compare-h-small.png")
print("ok", strip.size, small.size)
