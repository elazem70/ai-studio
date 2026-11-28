#!/usr/bin/env python3
"""تجربة تبديل ملابس حقيقية: مصدر 3 أشخاص + مرجع واحد، مراقبة المهمة حتى النهاية."""
import json
import sys
import time
import urllib.request

BASE = "http://localhost:3000/api/images/garment-swap"

payload = {
    "sourcePath": "data/uploads/mwz92xkp-68c6edf311a8.jpg",
    "garmentPaths": ["data/uploads/test-garment-ref.jpg"],
    "mappings": [
        {"sourceIndex": 0, "refIndex": 0, "refImage": 0},
        {"sourceIndex": 1, "refIndex": 0, "refImage": 0},
        {"sourceIndex": 2, "refIndex": 0, "refImage": 0},
    ],
    "numResults": 1,
    "keepHeadwear": True,
    "async": True,
}

req = urllib.request.Request(
    BASE, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}
)
with urllib.request.urlopen(req, timeout=30) as res:
    start = json.loads(res.read())
print("start:", start)
if not start.get("ok") or not start.get("jobId"):
    print("FAILED to start job")
    sys.exit(1)

job_id = start["jobId"]
last_stage = None
deadline = time.time() + 60 * 40  # حتى 40 دقيقة

while time.time() < deadline:
    time.sleep(10)
    try:
        with urllib.request.urlopen(f"{BASE}?jobId={job_id}", timeout=20) as res:
            job = json.loads(res.read())
    except Exception as exc:  # noqa: BLE001
        print("poll error:", exc)
        continue
    stage = f"{job['stage']} | {job['stageLabelAr']} | {job['percent']}%"
    if stage != last_stage:
        print(f"[{time.strftime('%H:%M:%S')}] {stage}")
        last_stage = stage
    if job["status"] == "done":
        print("\nDONE:", json.dumps(job.get("results", job.get("result", {})), ensure_ascii=False)[:600])
        results = job.get("results") or [job.get("result")]
        for r in results:
            if r:
                print("RESULT URL:", r.get("url"), "| size:", r.get("width"), "x", r.get("height"), "| applied:", r.get("applied"))
        sys.exit(0)
    if job["status"] == "error":
        print("\nERROR:", job.get("message"), "|", job.get("error"))
        sys.exit(2)

print("TIMEOUT waiting for job")
sys.exit(3)
