# كشف الأشخاص في صور الاختبار عبر خدمة 3030 مباشرة
import base64, json, glob, urllib.request

def to_data_url(path):
    with open(path, "rb") as f:
        return "data:image/jpeg;base64," + base64.b64encode(f.read()).decode()

for name in ["hw-multi-source.jpg", "hw-multi-hijabi.jpg", "hw-multi-ref2.jpg"]:
    p = f"/home/z/my-project/var/uploads/{name}"
    req = urllib.request.Request(
        "http://localhost:3030/detect-persons",
        data=json.dumps({"image": to_data_url(p)}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        d = json.loads(r.read().decode())
    persons = d.get("persons", [])
    print(f"{name}: {len(persons)} person(s)")
    for p_ in persons:
        print(f"  index={p_['index']} bbox={[round(v,3) for v in p_['bbox']]} score={p_['score']}")
