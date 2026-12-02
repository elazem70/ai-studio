#!/usr/bin/env python3
# test-object-remover.py — اختبار حقيقي لإزالة الأجسام عبر 3031/inpaint
# يرسل صورة + قناع مستطيل ويتحقق من أن النتيجة PNG صالحة وأبعادها مطابقة.
import base64
import io
import json
import sys
import urllib.request

import numpy as np
from PIL import Image

SRC = "/home/z/my-project/data/uploads/test-person.jpg"
img = Image.open(SRC).convert("RGB")
w, h = img.size

# قناع: مستطيل أبيض في المنتصف (منطقة تُزال)
mask = Image.new("L", (w, h), 0)
from PIL import ImageDraw
d = ImageDraw.Draw(mask)
d.rectangle([w // 3, h // 3, 2 * w // 3, 2 * h // 3], fill=255)

buf = io.BytesIO(); img.save(buf, "JPEG", quality=92)
mbuf = io.BytesIO(); mask.save(mbuf, "PNG")
body = json.dumps({
    "image_b64": base64.b64encode(buf.getvalue()).decode(),
    "mask_b64": base64.b64encode(mbuf.getvalue()).decode(),
}).encode()

req = urllib.request.Request("http://localhost:3031/inpaint", data=body,
                             headers={"Content-Type": "application/json"})
try:
    with urllib.request.urlopen(req, timeout=280) as r:
        res = json.loads(r.read().decode())
except Exception as e:
    print("فشل الطلب:", e); sys.exit(1)

if not res.get("ok") or not res.get("image_b64"):
    print("رد غير صالح:", json.dumps(res)[:300]); sys.exit(1)

out = Image.open(io.BytesIO(base64.b64decode(res["image_b64"])))
print(f"OK — أبعاد النتيجة: {out.size[0]}x{out.size[1]} (المصدر {w}x{h}), "
      f"الوقت: {res.get('elapsed_ms','?')}ms, المحرك: {res.get('engine', res.get('method','?'))}")
assert out.size == (w, h), "أبعاد النتيجة لا تطابق المصدر"
print("E2E object-remover: PASSED")
