#!/usr/bin/env python3
"""اختبار أداة /detect على 3030 — كشف الوجوه والجنس والعمر.
الاستخدام: python3 scripts/test-detect.py <صورة1> [صورة2 ...]
"""
import base64
import json
import mimetypes
import sys
import urllib.request

def detect(path: str) -> bool:
    mime = mimetypes.guess_type(path)[0] or "image/png"
    with open(path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    body = json.dumps({"image": f"data:{mime};base64,{b64}"}).encode()
    req = urllib.request.Request(
        "http://localhost:3030/detect", data=body,
        headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            d = json.load(r)
    except Exception as e:
        print(f"{path}: ERROR {e}")
        return False
    if not d.get("ok"):
        print(f"{path}: FAIL {d.get('error')}")
        return False
    faces = d.get("faces", [])
    print(f"{path}: ok size={d.get('width')}x{d.get('height')} faces={len(faces)}")
    for f in faces:
        print(f"   face[{f.get('index')}] sex={f.get('sex')} gender={f.get('gender')} "
              f"age={f.get('age')} score={f.get('score')} cx={f.get('cx')}")
    return True

if __name__ == "__main__":
    ok = all(detect(p) for p in sys.argv[1:])
    sys.exit(0 if ok else 1)
