#!/usr/bin/env python3
"""اختبار أداة /swap على 3030 — تبديل الوجه على المصدر.
الاستخدام: python3 scripts/test-swap.py <source> <face> [sourceIndex] [faceIndex] <out.png>
"""
import base64
import json
import mimetypes
import sys
import urllib.request

def data_url(path: str) -> str:
    mime = mimetypes.guess_type(path)[0] or "image/png"
    with open(path, "rb") as f:
        return f"data:{mime};base64,{base64.b64encode(f.read()).decode()}"

def main():
    src, face = sys.argv[1], sys.argv[2]
    out = sys.argv[-1]
    body: dict = {"source": data_url(src), "face": data_url(face)}
    # وسائط اختيارية بين الوجه والمخرج
    extra = sys.argv[3:-1]
    if len(extra) >= 1:
        body["sourceIndex"] = int(extra[0])
    if len(extra) >= 2:
        body["faceIndex"] = int(extra[1])
    req = urllib.request.Request(
        "http://localhost:3030/swap", data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            d = json.load(r)
    except Exception as e:
        print(f"ERROR {e}")
        sys.exit(2)
    if not d.get("ok"):
        print(f"FAIL {d.get('error')}")
        sys.exit(1)
    res = d["result"]
    with open(out, "wb") as f:
        f.write(base64.b64decode(res.split(",", 1)[1]))
    print(f"ok swapped={d.get('swapped')} srcFaces={d.get('sourceFacesCount')} "
          f"faceFaces={d.get('faceFacesCount')} quality={d.get('quality')} → {out}")

if __name__ == "__main__":
    main()
