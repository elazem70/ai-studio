#!/usr/bin/env python3
"""Corrected pixel proof: compare each face at ITS OWN detected bbox (resized),
source vs results. Small MAD => original pixels restored; large => regenerated."""
import json, base64, urllib.request
import numpy as np
from PIL import Image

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

def face_crop(img, bbox):
    x1, y1, x2, y2 = bbox
    h = y2 - y1
    # face interior (below hairline)
    a, b = int(y1 + 0.25 * h), int(y1 + 0.90 * h)
    c, d = int(x1 + 0.08 * (x2 - x1)), int(x2 - 0.08 * (x2 - x1))
    return img[a:b, c:d]

src_img = np.asarray(Image.open(f"{DIR}/source-3people.png").convert("RGB"), dtype=np.float32)
src_faces = detect(f"{DIR}/source-3people.png")

def load(p):
    return np.asarray(Image.open(f"{DIR}/{p}").convert("RGB"), dtype=np.float32)

for rp in ["studio-result-1.png", "studio-result-2.png"]:
    r_img = load(rp)
    r_faces = detect(f"{DIR}/{rp}")
    print(f"== {rp}: {len(r_faces)} faces")
    # match by position (leftmost→leftmost)
    src_sorted = sorted(src_faces, key=lambda f: f["bboxPx"][0])
    res_sorted = sorted(r_faces, key=lambda f: f["bboxPx"][0])
    for sf, rf in zip(src_sorted, res_sorted):
        sc = face_crop(src_img, sf["bboxPx"])
        rc = face_crop(r_img, rf["bboxPx"])
        # resize source crop to result crop size (alignment)
        s_r = np.asarray(Image.fromarray(sc.astype(np.uint8)).resize((rc.shape[1], rc.shape[0])), dtype=np.float32)
        mad = float(np.abs(s_r - rc).mean())
        # luminance-only MAD (lighting shifts allowed, structure matters)
        sl = s_r.mean(axis=2); rl = rc.mean(axis=2)
        lmad = float(np.abs(sl - rl).mean())
        print(f"   face@x{int(rf['bboxPx'][0]):4d}  MAD={mad:6.2f}  lumMAD={lmad:6.2f}")
