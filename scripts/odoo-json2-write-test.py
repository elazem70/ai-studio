#!/usr/bin/env python3
"""اختبار الإنشاء والتعديل والحذف عبر JSON/2 على سجل مؤقت — ينظف بعده."""
import os, json, requests

KEY = os.environ["ODOO_MCP_KEY"]
BASE = "https://ai-studio-pro.odoo.com"
H = {"Authorization": f"bearer {KEY}", "Content-Type": "application/json"}

def call(model, method, payload, label=""):
    r = requests.post(f"{BASE}/json/2/{model}/{method}", headers=H, data=json.dumps(payload), timeout=20)
    print(f"{label or method:28s} -> {r.status_code} {r.text[:300]!r}")
    try:
        return r.status_code, r.json()
    except Exception:
        return r.status_code, r.text

# 1) إنشاء جهة اتصال اختبارية
code, created = call("res.partner", "create", {"vals_list": [{"name": "اختبار ربط AI Studio (سيُحذف)", "email": "test-bridge@example.com", "phone": "+966500000000"}]}, "create")
if code != 200:
    # محاولة صيغة بديلة: نصي قائمة مباشرة
    code, created = call("res.partner", "create", {"vals_list": json.dumps([{"name": "اختبار ربط AI Studio (سيُحذف)", "email": "test-bridge@example.com"}])}, "create-str")
    if code != 200:
        print("CREATE FAILED — نتوقف"); raise SystemExit(1)

ids = created if isinstance(created, list) else [created]
print("created ids:", ids)

# 2) تعديل السجل المُنشأ
call("res.partner", "write", {"ids": ids, "vals": {"phone": "+966511111111", "city": "الرياض"}}, "write")

# 3) قراءة للتحقق
call("res.partner", "search_read", {"domain": [["id", "in", ids]], "fields": ["name", "email", "phone", "city"]}, "read-verify")

# 4) حذف السجل المؤقت
call("res.partner", "unlink", {"ids": ids}, "unlink")

# 5) تحقق نهائي من الحذف
call("res.partner", "search_count", {"domain": [["id", "in", ids]]}, "count-after-unlink")
