#!/usr/bin/env python3
"""تنويعات مصادقة لنقطة /mcp على Odoo."""
import os, json, requests

KEY = os.environ["ODOO_MCP_KEY"]
BASE = "https://ai-studio-pro.odoo.com"
INIT = {
    "jsonrpc": "2.0", "id": 1, "method": "initialize",
    "params": {
        "protocolVersion": "2025-03-26", "capabilities": {},
        "clientInfo": {"name": "ai-studio", "version": "1.0"},
    },
}

def post(label, headers, path="/mcp", payload=INIT, method="POST"):
    try:
        if method == "POST":
            r = requests.post(BASE + path, headers=headers, data=json.dumps(payload), timeout=25)
        else:
            r = requests.get(BASE + path, headers=headers, timeout=25)
        ct = r.headers.get("Content-Type", "?")
        print(f"{label:42s} -> {r.status_code} ct={ct[:40]} body={r.text[:220].strip()[:220]!r}")
        return r
    except Exception as e:
        print(f"{label:42s} -> EXC {type(e).__name__}: {e}")

post("bearer lower (baseline)", {"Authorization": f"bearer {KEY}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
post("Bearer upper", {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
post("no auth", {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
post("X-Odoo-MCP-Key", {"X-Odoo-MCP-Key": KEY, "Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
post("bearer + db param", {"Authorization": f"bearer {KEY}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}, "/mcp?db=ai-studio-pro")
post("GET /mcp bearer", {"Authorization": f"bearer {KEY}", "Accept": "text/event-stream"}, method="GET")
post("GET /mcp bearer accept-json", {"Authorization": f"bearer {KEY}", "Accept": "application/json"}, method="GET")
