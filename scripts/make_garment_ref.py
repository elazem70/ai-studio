#!/usr/bin/env python3
"""استخراج مرجع ملابس نظيف (شخص واحد) من صورة العائلة + عرض صناديق الأشخاص."""
import base64
import json
import mimetypes
import urllib.request

from PIL import Image

SRC = "/home/z/my-project/data/uploads/mwza8z7m-07042cd50ba4.jpg"


def detect(path: str) -> dict:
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
        return json.loads(res.read())


data = detect(SRC)
w, h = data["width"], data["height"]
im = Image.open(SRC).convert("RGB")
print(f"image {w}x{h}, persons: {len(data['persons'])}")
for p in data["persons"]:
    print("person", p["index"], "bbox:", [round(v, 3) for v in p["bbox"]])

# المرجع: أول شخص (الأكبر = أقرب كاملاً في الإطار). قصّ الجذع مع هامش.
best = max(data["persons"], key=lambda p: (p["bbox"][2] - p["bbox"][0]) * (p["bbox"][3] - p["bbox"][1]))
x1, y1, x2, y2 = best["bbox"]
crop = im.crop((max(0, int(x1 * w) - 10), max(0, int(y1 * h) - 10), min(w, int(x2 * w) + 10), min(h, int(y2 * h) + 10)))
crop.save("/home/z/my-project/data/uploads/test-garment-ref.jpg", quality=92)
print("ref saved:", crop.size)

# تحقق: القصّة يجب أن تحتوي شخصًا واحدًا
r = detect("/home/z/my-project/data/uploads/test-garment-ref.jpg")
print("ref persons:", len(r.get("persons", [])))
