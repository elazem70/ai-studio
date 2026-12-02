#!/usr/bin/env python3
"""التحقق النهائي من نتيجة التبديل: عدد الأشخاص + مقارنة بصرية (أصل | نتيجة)."""
import base64
import json
import mimetypes
import urllib.request

from PIL import Image, ImageDraw, ImageFont

SOURCE = "/home/z/my-project/data/uploads/mwz92xkp-68c6edf311a8.jpg"
RESULT = "/home/z/my-project/data/results/garment-swap-1795807411479-xvqye5.png"


def detect(path: str) -> int:
    mime = mimetypes.guess_type(path)[0] or "image/jpeg"
    with open(path, "rb") as fh:
        b64 = base64.b64encode(fh.read()).decode()
    body = json.dumps({"image": f"data:{mime};base64,{b64}"}).encode()
    req = urllib.request.Request(
        "http://localhost:3030/detect-persons",
        data=body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        return len(json.loads(res.read()).get("persons", []))


src_n = detect(SOURCE)
res_n = detect(RESULT)
print(f"persons — source: {src_n} | result: {res_n}")

# لوحة مقارنة أفقية: أصل فوق + نتيجة تحت (أوضح للمقارنة)
src = Image.open(SOURCE).convert("RGB")
res = Image.open(RESULT).convert("RGB")
W = 900
def fit(im):
    r = W / 2 / im.width
    return im.resize((W // 2, int(im.height * r)))

s, r = fit(src), fit(res)
H = max(s.height, r.height) + 26
sheet = Image.new("RGB", (W, H), (250, 250, 250))
draw = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
except Exception:
    font = ImageFont.load_default()
sheet.paste(s, (0, 24))
sheet.paste(r, (W // 2, 24))
draw.text((6, 3), "SOURCE (3 persons)", fill=(180, 30, 30), font=font)
draw.text((W // 2 + 6, 3), "RESULT (after swap)", fill=(20, 110, 30), font=font)
out = "/tmp/swap-compare.jpg"
sheet.save(out, quality=82)
print("compare:", out)
