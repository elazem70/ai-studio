#!/usr/bin/env python3
"""لوحة مصغّرات واحدة لكل صور الرفع لاختيار المصدر والمرجع."""
import glob
import os

from PIL import Image

files = sorted(glob.glob("/home/z/my-project/data/uploads/*"))
TH_W, TH_H = 320, 320
cols = 4
rows = (len(files) + cols - 1) // cols
sheet = Image.new("RGB", (cols * TH_W, rows * (TH_H + 24)), (255, 255, 255))
from PIL import ImageDraw, ImageFont

draw = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 14)
except Exception:
    font = ImageFont.load_default()

for i, path in enumerate(files):
    try:
        im = Image.open(path).convert("RGB")
        im.thumbnail((TH_W, TH_H))
        x = (i % cols) * TH_W
        y = (i // cols) * (TH_H + 24)
        sheet.paste(im, (x + (TH_W - im.width) // 2, y + (TH_H - im.height) // 2))
        draw.text((x + 6, y + TH_H + 2), os.path.basename(path)[:28], fill=(0, 0, 0), font=font)
    except Exception as exc:  # noqa: BLE001
        print("skip", path, exc)

out = "/tmp/contact_sheet.jpg"
sheet.save(out, quality=70)
print(out)
