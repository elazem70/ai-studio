#!/usr/bin/env python3
"""استكشاف نقطة MCP على Odoo: يجرب المسارات الشائعة وبروتوكول MCP Streamable HTTP."""
import os, sys, json, requests

KEY = os.environ.get("ODOO_MCP_KEY", "")
BASE = "https://ai-studio-pro.odoo.com"

HDRS = {
    "Authorization": f"bearer {KEY}",
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
}

INIT = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2025-03-26",
        "capabilities": {},
        "clientInfo": {"name": "ai-studio", "version": "1.0"},
    },
}

PATHS = ["/mcp", "/mcp/server", "/mcp_endpoint", "/jsonrpc", "/mcp/sse"]

def try_path(p):
    try:
        r = requests.post(BASE + p, headers=HDRS, data=json.dumps(INIT), timeout=25)
        body = (r.text or "")[:500]
        return r.status_code, body
    except Exception as e:
        return None, f"EXC: {type(e).__name__}: {e}"

def main():
    if not KEY:
        print("NO KEY in env ODOO_MCP_KEY"); sys.exit(1)
    print(f"key loaded: {KEY[:6]}...{KEY[-4:]} (len={len(KEY)})")
    for p in PATHS:
        code, body = try_path(p)
        print(f"--- POST {p} -> status={code}")
        print(body.replace("\n", " | ")[:500])

    # فحص جذر الموقع للرد العام
    try:
        r = requests.get(BASE + "/", headers={"Authorization": f"bearer {KEY}"}, timeout=20, allow_redirects=True)
        print(f"--- GET / -> status={r.status_code} url={r.url} len={len(r.text)}")
    except Exception as e:
        print(f"GET / EXC: {e}")

if __name__ == "__main__":
    main()
