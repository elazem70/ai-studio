#!/usr/bin/env python3
"""اختبار حي لمسار التركيب الميكانيكي المستعاد (نسخة 12/11):
صورة مصدر بشخصين → قصّ منطقة الملابس من شخص → تركيبها جسديًا على
صندوق الشخص الهدف عبر /garment/composite → قياس الفرق البكسلي في
منطقة الهدف (يجب أن يتغير فعليًا) وخارجها (يجب أن يبقى ثابتًا)."""
import base64, io, json, urllib.request
import numpy as np
from PIL import Image

BASE = "http://localhost:3030"


def post(path, payload, timeout=150):
    req = urllib.request.Request(
        BASE + path, data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def to_data_url(img, fmt="JPEG", q=92):
    buf = io.BytesIO(); img.save(buf, fmt, quality=q)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


SRC = "/home/z/my-project/data/uploads/mwkwkwya-f440aef5eb60.jpg"
src = Image.open(SRC).convert("RGB")
src.thumbnail((1100, 1600))
src_url = to_data_url(src)

det = post("/detect-persons", {"image": src_url})
persons = det.get("persons") or []
print("detected persons:", len(persons))
if len(persons) < 1:
    raise SystemExit("no persons")

# مرجع "القطعة": قطعة اصطناعية على خلفية بيضاء — مطابقة لمخرجات
# extractGarmentOnWhite في المسار الحقيقي (القطعة المستخرجة على الأبيض).
garment = Image.new("RGB", (500, 700), (255, 255, 255))
gd = __import__("PIL.ImageDraw", fromlist=["ImageDraw"]).Draw(garment)
gd.polygon([(250, 40), (150, 120), (110, 400), (180, 380), (200, 660),
            (300, 660), (320, 380), (390, 400), (350, 120)],
           fill=(30, 110, 190))
gd.rectangle((150, 60, 350, 130), fill=(30, 110, 190))
garment_url = to_data_url(garment)

# الهدف: صندوق الشخص الثاني إن وجد، وإلا الشخص الأول نفسه (اختبار التركيب)
target = persons[1]["bbox"] if len(persons) > 1 else persons[0]["bbox"]
print("target bbox:", [round(v, 3) for v in target])

res = post("/garment/composite", {"source": src_url, "garment": garment_url, "bbox": target})
if not res.get("ok"):
    raise SystemExit("composite failed: " + json.dumps(res)[:200])
out = Image.open(io.BytesIO(base64.b64decode(res["image"].split(",", 1)[1]))).convert("RGB")
print("composite output size:", out.size)

# قياس الفرق في منطقة الهدف مقابل خارجها
a = np.asarray(src.resize(out.size), dtype=np.int16)
b = np.asarray(out, dtype=np.int16)
ow, oh = out.size
tx1, ty1, tx2, ty2 = int(target[0]*ow), int(target[1]*oh), int(target[2]*ow), int(target[3]*oh)
mask = np.zeros((oh, ow), bool)
mask[max(0,ty1):min(oh,ty2), max(0,tx1):min(ow,tx2)] = True
in_diff = np.abs(a-b)[mask].mean()
out_diff = np.abs(a-b)[~mask].mean()
print(f"diff INSIDE target region: {in_diff:.2f} (must be large — garment placed)")
print(f"diff OUTSIDE target region: {out_diff:.2f} (must be small — rest untouched)")
assert in_diff > 8.0, "TARGET REGION DID NOT CHANGE — composite broken"
assert out_diff < 8.0, "OUTSIDE REGION CHANGED — composite leaking outside bbox"
print("PASS: mechanical composite places the garment exactly on the target bbox")
