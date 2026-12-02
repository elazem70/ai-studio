#!/usr/bin/env python3
# create-releases.py — إنشاء GitHub Releases لعلامات الإصدارات (2026-11-15)
# الغرض: جعل رقم الإصدار ظاهرًا في الشريط الجانبي للصفحة الرئيسية للمستودع.
# لا يطبع التوكن أبدًا — يطبع رمز الحالة فقط لكل إصدار.
import json
import re
import subprocess
import urllib.request

REPO = "elazem26/ai-studio"

def sh(*args: str) -> str:
    return subprocess.check_output(list(args), text=True).strip()

url = sh("git", "remote", "get-url", "origin")
m = re.search(r"x-access-token:([^@]+)@", url)
if not m:
    raise SystemExit("no token found in remote url")
TOKEN = m.group(1)

# جلب رسائل العلامات المحلية (الشرح المشروح)
def tag_message(tag: str) -> str:
    try:
        return sh("git", "tag", "-l", "--format=%(contents:subject)", tag)
    except Exception:
        return tag

VERSION_TAGS = ["v6.3.0", "v6.4.0", "v6.5.0", "v6.6.0", "v6.7.0", "v6.8.0", "v6.9.0", "v6.10.0"]

# الإصدارات الموجودة مسبقًا على GitHub (لتجنب التكرار)
req = urllib.request.Request(
    f"https://api.github.com/repos/{REPO}/releases",
    headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json"},
)
existing = set()
with urllib.request.urlopen(req, timeout=30) as r:
    for rel in json.loads(r.read().decode()):
        existing.add(rel.get("tag_name", ""))

for tag in VERSION_TAGS:
    if tag in existing:
        print(f"{tag}: SKIP (موجود)")
        continue
    body = tag_message(tag) or tag
    payload = json.dumps({"tag_name": tag, "name": tag, "body": body, "draft": False, "prerelease": False}).encode()
    req = urllib.request.Request(
        f"https://api.github.com/repos/{REPO}/releases",
        data=payload, method="POST",
        headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json",
                 "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            print(f"{tag}: {r.status} OK")
    except urllib.error.HTTPError as e:
        print(f"{tag}: HTTP {e.code}")
