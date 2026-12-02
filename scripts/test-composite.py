# اختبار حي لمسار /garment/composite في خدمة 3030 — علاج المرأة الثانية
import base64, json, glob, urllib.request

def to_data_url(path):
    with open(path, "rb") as f:
        return "data:image/jpeg;base64," + base64.b64encode(f.read()).decode()

ups = sorted(glob.glob("/home/z/my-project/data/uploads/*.jpg"))[:2]
if len(ups) < 2:
    print("need 2 images"); raise SystemExit(1)

# مصدر = الأولى، قطعة = الثانية مع صندوق وهمي في المنتصف
payload = {
    "source": to_data_url(ups[0]),
    "garment": to_data_url(ups[1]),
    "bbox": [0.35, 0.40, 0.65, 0.80],
}
req = urllib.request.Request(
    "http://localhost:3030/garment/composite",
    data=json.dumps(payload).encode(),
    headers={"Content-Type": "application/json"},
)
try:
    with urllib.request.urlopen(req, timeout=120) as r:
        d = json.loads(r.read().decode())
        ok = d.get("ok")
        img = d.get("image") or ""
        print("ok:", ok, "| image len:", len(img), "| error:", d.get("error"))
except Exception as e:
    print("FAILED:", e)
