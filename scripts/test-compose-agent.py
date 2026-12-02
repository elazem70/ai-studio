#!/usr/bin/env python3
"""اختبار الوكيل الكامل /api/images/compose-agent كما يفعله المستخدم تمامًا.
الاستخدام: python3 scripts/test-compose-agent.py '<instruction>' <src1> [src2 ...] [--size 1344x768]
يستدعي الوكيل، يراقب المهمة، ويطبع كل المراحل والنتيجة.
"""
import json
import sys
import time
import urllib.request

BASE = "http://localhost:3000"

def post(url: str, body: dict) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)

def get(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=60) as r:
        return json.load(r)

def main():
    args = sys.argv[1:]
    size = None
    if "--size" in args:
        i = args.index("--size")
        size = args[i + 1]
        del args[i:i + 2]
    instruction = args[0]
    sources = args[1:]
    body = {"instruction": instruction, "sourcePaths": sources}
    if size:
        body["size"] = size
    print(f"▶ instruction: {instruction}")
    print(f"▶ sources: {sources}")
    t0 = time.time()
    resp = post(f"{BASE}/api/images/compose-agent", body)
    task = resp.get("taskId")
    if not task:
        print("FAIL no taskId:", resp)
        sys.exit(1)
    print(f"▶ taskId={task}")
    last_phase = ""
    while True:
        time.sleep(4)
        st = get(f"{BASE}/api/task/status?id={task}")
        status = st.get("status")
        phase = st.get("phase", "")
        prog = st.get("progress", 0)
        meta = st.get("meta") or {}
        line = f"[{int(time.time()-t0):>4}s] {status} {prog}% {phase}"
        if meta:
            line += f" meta={json.dumps(meta, ensure_ascii=False)[:200]}"
        if line != last_phase:
            print(line)
            last_phase = line
        if status in ("done", "error"):
            break
        if time.time() - t0 > 900:
            print("TIMEOUT 900s")
            sys.exit(3)
    if status == "error":
        print("❌ AGENT FAILED:", st.get("error"))
        sys.exit(1)
    res = st.get("result", {})
    print("✅ AGENT DONE")
    for k in ("method", "size", "people", "locked", "lockNote", "peopleSummary",
              "understanding", "searched"):
        v = res.get(k)
        if v is not None:
            print(f"   {k}: {json.dumps(v, ensure_ascii=False)}")
    print(f"   url: {res.get('url')}")
    print(f"   prompt: {res.get('prompt')}")
    if res.get("lockMatches"):
        print("   lockMatches:")
        for m in res["lockMatches"]:
            print(f"     person{m.get('person')} → face{m.get('face')} : {m.get('label')}")

if __name__ == "__main__":
    main()
