#!/usr/bin/env python3
"""اختبار واجهة Odoo JSON/2 (المستخدمة في src/lib/odoo.ts) بالمفتاح الحالي."""
import os, json, requests

KEY = os.environ["ODOO_MCP_KEY"]
BASE = "https://ai-studio-pro.odoo.com"
H = {"Authorization": f"bearer {KEY}", "Content-Type": "application/json"}

def call(model, method, payload):
    r = requests.post(f"{BASE}/json/2/{model}/{method}", headers=H, data=json.dumps(payload), timeout=20)
    print(f"POST /json/2/{model}/{method} -> {r.status_code} {r.text[:200]!r}")
    return r

call("res.company", "search_read", {"domain": [], "fields": ["name"], "limit": 3})
call("res.partner", "search_read", {"domain": [], "fields": ["name"], "limit": 3})
call("res.partner", "search_count", {"domain": []})
