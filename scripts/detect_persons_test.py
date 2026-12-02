#!/usr/bin/env python3
"""فحص عدد الأشخاص في صور الرفع عبر خدمة الوجوه (3030)."""
import base64
import glob
import json
import mimetypes
import urllib.request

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
        data = json.loads(res.read())
    return len(data.get("persons", []))

if __name__ == "__main__":
    for path in sorted(glob.glob("/home/z/my-project/data/uploads/*")):
        try:
            print(f"{path} -> persons: {detect(path)}")
        except Exception as exc:  # noqa: BLE001
            print(f"{path} -> ERROR: {exc}")
