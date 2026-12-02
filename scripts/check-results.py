#!/usr/bin/env python3
"""Compare studio results vs source: detect faces via 3030 and paste-side check."""
import json, base64, urllib.request

DIR = "/home/z/my-project/download/face-lock-test"

def data_url(p):
    return "data:image/png;base64," + base64.b64encode(open(p, "rb").read()).decode()

def detect(path):
    req = urllib.request.Request(
        "http://127.0.0.1:3030/detect",
        data=json.dumps({"image": data_url(path)}).encode(),
        headers={"Content-Type": "application/json"})
    d = json.loads(urllib.request.urlopen(req, timeout=90).read())
    return d.get("faces", [])

src_faces = detect(f"{DIR}/source-3people.png")
print(f"source faces: {len(src_faces)}")
for f in ["studio-result-1.png", "studio-result-2.png"]:
    faces = detect(f"{DIR}/{f}")
    print(f"{f}: {len(faces)} faces")
    for fc in faces:
        print("   bbox", fc["bboxPx"], "gender", fc.get("gender"), "age", fc.get("age"))
