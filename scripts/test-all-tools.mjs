/**
 * test-all-tools.mjs (v2) — اختبار حقيقي شامل لكل أدوات المشروع (أداة أداة).
 * تصنيف النتيجة الحقيقية بعد استقصاء المهام غير المتزامنة:
 *   REAL     → نتيجة ملف/بيانات حقيقية (بعد اكتمال المهمة إن كانت async)
 *   CLOUD429 → المزوّد السحابي مقيّد (429) — الكود واصل للمزوّد
 *   BUSY/FAIL → قفل مشغول / خطأ برمجي حقيقي
 * المخرجات: stdout + /tmp/tool-test-report.json
 */
import fs from "fs";
import path from "path";

const APP = "http://localhost:3000";
const JAR = "/tmp/tool-test-cookies.txt";
const REPORT = "/tmp/tool-test-report.json";
const results = [];
let COOKIE = "";

async function api(method, url, body, extra = {}) {
  const headers = { ...(COOKIE ? { cookie: COOKIE } : {}), ...(extra.headers || {}) };
  const res = await fetch(APP + url, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text: text.slice(0, 400), headers: res.headers };
}

/** تصنيف النتيجة + التسجيل */
function classify(tool, kind, status, json, text) {
  const err = String(json?.error || json?.message || "");
  if (status >= 200 && status < 300) return "PENDING"; // قد تكون مهمة async
  if (/429|rate|مقيّد|كثرة الطلبات|cooldown|circuit/i.test(err + text)) return "CLOUD429";
  if (/جارية الآن|busy/i.test(err)) return "BUSY";
  return "FAIL";
}

function record(tool, kind, verdict, status, detail, extra = {}) {
  results.push({ tool, kind, status, verdict, detail: String(detail).slice(0, 160), ...extra });
  const icon = verdict === "REAL" ? "✓" : verdict === "CLOUD429" ? "C429" : verdict === "BUSY" ? "BUSY" : "X";
  console.log(`${icon} [${verdict}] ${tool} (${kind}) → ${status} ${String(detail).slice(0, 110)}`);
}

/** استقصاء مهمة async حتى اكتمالها (حتى 3 دقائق) */
async function pollTask(tool, kind, taskId) {
  for (let i = 0; i < 36; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const st = await api("GET", `/api/task/status?id=${taskId}`);
    const j = st.json || {};
    const state = j.status || j.state || "";
    if (/done|success|completed|succeeded/i.test(state)) {
      record(tool, kind, "REAL", 200, `task done → ${JSON.stringify(j.result || j.output || {}).slice(0, 90)}`);
      return;
    }
    if (/error|failed|429|rate/i.test(state + JSON.stringify(j.error || ""))) {
      const e = String(j.error || state);
      record(tool, kind, /429|rate/i.test(e) ? "CLOUD429" : "FAIL", 200, `task error: ${e}`);
      return;
    }
  }
  record(tool, kind, "FAIL", 200, `task timeout: ${taskId}`);
}

// ── 0) دخول ──────────────────────────────────────────────
const login = await fetch(APP + "/api/auth/login", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "mohamed", password: "1970" }),
});
const setCookie = login.headers.get("set-cookie") || "";
COOKIE = setCookie.split(";")[0];
const loginJson = await login.json();
console.log(`login → ${login.status} (${loginJson.user?.name || "؟"}) cookie: ${COOKIE.slice(0, 25)}…`);

const SRC = "data/uploads/mwza8z7m-07042cd50ba4.jpg";
console.log(`source: ${SRC}`);

record("auth/me", "بنية", classify("auth/me", "بنية", 0, null, ""), 0, "");
results.pop(); // placeholder — ننفّذه يدوياً:
{
  const r = await api("GET", "/api/auth/me");
  record("auth/me", "بنية", r.status === 200 ? "REAL" : "FAIL", r.status, JSON.stringify(r.json?.user || r.json).slice(0, 60));
}
{
  const r = await api("GET", "/api/admin/stats");
  record("admin/stats", "بنية", r.status === 200 ? "REAL" : "FAIL", r.status, JSON.stringify(r.json).slice(0, 60));
}

// ── 1) أدوات الصور المحلية (sharp) ───────────────────────
const localImg = [
  ["blur", { sourcePath: SRC, radius: 4 }],
  ["sharpen", { sourcePath: SRC, amount: 1.5 }],
  ["color-adjust", { sourcePath: SRC, brightness: 1.1, saturation: 1.2, contrast: 1.05 }],
  ["crop", { sourcePath: SRC, left: 100, top: 100, width: 800, height: 800 }],
  ["flip", { sourcePath: SRC, direction: "horizontal" }],
  ["rotate", { sourcePath: SRC, angle: 90 }],
  ["filters", { sourcePath: SRC, filter: "grayscale" }],
  ["watermark", { sourcePath: SRC, text: "AI STUDIO", position: "bottom-right", opacity: 0.6, fontSize: 48 }],
  ["upscale", { sourcePath: SRC, target: 2048 }],
  ["convert", { sourcePath: SRC, format: "webp" }],
  ["enhance", { sourcePath: SRC, keepHeadwear: true }],
];
for (const [tool, body] of localImg) {
  const r = await api("POST", `/api/images/${tool}`, body);
  const out = r.json?.resultPath || r.json?.outputPath || r.json?.path || r.json?.filePath || r.json?.result?.path;
  record(tool, "محلي", r.status === 200 ? "REAL" : classify(tool, "محلي", r.status, r.json, r.text), r.status, out || JSON.stringify(r.json).slice(0, 80));
}

// ── 2) أدوات الصور السحابية (مع استقصاء المهام async) ────
const cloudImg = [
  ["remove-background", { sourcePath: SRC, keepHeadwear: true }],
  ["change-background", { sourcePath: SRC, mode: "description", backgroundDescription: "a sunny beach", keepHeadwear: true }],
  ["colorize", { sourcePath: SRC, keepHeadwear: true }],
  ["restore", { sourcePath: SRC, keepHeadwear: true }],
  ["face-retouch", { sourcePath: SRC, smoothness: 0.5, keepHeadwear: true }],
  ["age-transform", { sourcePath: SRC, age: "elderly", keepHeadwear: true }],
  ["style-transform", { sourcePath: SRC, style: "anime", keepHeadwear: true }],
  ["agent-edit", { sourcePath: SRC, instruction: "add a red hat", keepHeadwear: true }],
  ["expand", { sourcePath: SRC, direction: "all", percentage: 20 }],
  ["ai-generate", { prompt: "a red apple on a wooden table", aspectRatio: "1:1" }],
];
for (const [tool, body] of cloudImg) {
  const r = await api("POST", `/api/images/${tool}`, body);
  const j = r.json || {};
  const taskId = j.taskId || j.id || j.task?.id;
  if (r.status === 200 && taskId && /task-/.test(String(taskId))) {
    console.log(`  … ${tool}: async task ${taskId} — polling`);
    await pollTask(tool, "سحابي", taskId);
  } else {
    record(tool, "سحابي", classify(tool, "سحابي", r.status, j, r.text), r.status, j.error || j.message || j.resultPath || JSON.stringify(j).slice(0, 90));
  }
}

// ── 3) تبديل الوجه المحلي (inswapper) ────────────────────
{
  const r = await api("POST", "/api/images/face-swap", { sourcePath: SRC, facePath: "data/uploads/mwz9qcvp-57f709c1056b.jpg" });
  record("face-swap", "محلي", r.status === 200 ? "REAL" : classify("face-swap", "محلي", r.status, r.json, r.text), r.status, (r.json?.resultPath || r.json?.error || JSON.stringify(r.json)).slice(0, 90));
}

// ── 4) tryon (سحابي async) ───────────────────────────────
{
  const r = await api("POST", "/api/tryon/generate", { sourcePath: SRC, garmentDescription: "blue denim jacket" });
  const j = r.json || {};
  const taskId = j.taskId || j.id;
  if (r.status === 200 && taskId) {
    console.log(`  … tryon: task ${taskId} — polling`);
    await pollTask("tryon/generate", "سحابي", taskId);
  } else {
    record("tryon/generate", "سحابي", classify("tryon", "سحابي", r.status, j, r.text), r.status, j.error || JSON.stringify(j).slice(0, 90));
  }
}

// ── 5) الصوت والنص (سحابية) ──────────────────────────────
{
  const r = await api("POST", "/api/voice/tts", { text: "مرحبا بالعالم", voice: "alloy", speed: 1 });
  record("voice/tts", "سحابي", classify("tts", "سحابي", r.status, r.json, r.text), r.status, (r.json?.audioPath || r.json?.error || "").slice(0, 90));
}
{
  const r = await api("POST", "/api/chat", { messages: [{ role: "user", content: "قل مرحبا" }] });
  record("chat (LLM)", "سحابي", classify("chat", "سحابي", r.status, r.json, r.text), r.status, String(r.json?.error || r.json?.message || (r.json?.reply || r.text).slice(0, 60)).slice(0, 90));
}

// ── 6) Odoo ERP (خارجي) ──────────────────────────────────
{
  const r = await api("GET", "/api/odoo/status");
  record("odoo/status", "خارجي", r.status === 200 ? "REAL" : "FAIL", r.status, JSON.stringify(r.json).slice(0, 100));
}

// ── 7) الفيديو المحلي (ffmpeg) ───────────────────────────
{
  const { execSync } = await import("child_process");
  execSync(`ffmpeg -y -loglevel error -f lavfi -i testsrc=duration=3:size=320x240:rate=15 -pix_fmt yuv420p /tmp/test-video.mp4`);
  const fd = new FormData();
  fd.append("file", new Blob([fs.readFileSync("/tmp/test-video.mp4")], { type: "video/mp4" }), "test-video.mp4");
  const up = await fetch(APP + "/api/images/upload", { method: "POST", headers: { cookie: COOKIE }, body: fd });
  const upJson = await up.json().catch(() => ({}));
  const vPath = upJson?.path || upJson?.filePath || upJson?.url;
  console.log(`video upload → ${up.status} ${vPath}`);
  if (vPath) {
    const tr = await api("POST", "/api/video/trim", { videoPath: vPath, start: 0, end: 2 });
    record("video/trim", "محلي", tr.status === 200 ? "REAL" : classify("trim", "محلي", tr.status, tr.json, tr.text), tr.status, (tr.json?.outputPath || tr.json?.error || JSON.stringify(tr.json)).slice(0, 90));
    const sp = await api("POST", "/api/video/split", { videoPath: vPath, segmentLength: 1 });
    record("video/split", "محلي", sp.status === 200 ? "REAL" : classify("split", "محلي", sp.status, sp.json, sp.text), sp.status, (sp.json?.outputPath || sp.json?.error || JSON.stringify(sp.json)).slice(0, 90));
    const fv = await api("POST", "/api/video/frame-detect", { videoPath: vPath });
    record("video/frame-detect", "محلي", fv.status === 200 ? "REAL" : classify("fd", "محلي", fv.status, fv.json, fv.text), fv.status, (fv.json?.error || "poster+faces").slice(0, 90));
  }
}

// ── ملخص ─────────────────────────────────────────────────
const counts = {};
for (const r of results) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
console.log("\n=== SUMMARY ===", counts);
fs.writeFileSync(REPORT, JSON.stringify(results, null, 1));
console.log(`report: ${REPORT}`);
