#!/usr/bin/env node
/**
 * test-hair-tools.mjs — اختبار حقيقي شامل للأدوات الأربع الجديدة
 * (نزع غطاء الرأس / لون الشعر / طول الشعر / قصة الشعر) عبر
 * /api/images/headwear-hair غير المتزامنة، على صورة الأشخاص الستة
 * الحقيقية، مع التحقق من ملف النتيجة وأبعادها.
 *
 * الخروج: 0 = نجحت الأدوات الأربع، 2 = المزوّد مقيّد 429، 5 = فشل واحد
 * على الأقل، 3 = الخدمة متوقفة.
 */
import { writeFileSync, existsSync, statSync } from "node:fs";
import { execSync } from "node:child_process";

const APP = "http://localhost:3000";
const SRC = "data/uploads/mwza8z7m-07042cd50ba4.jpg"; // صورة الستة أشخاص
const OUT = "/tmp/hair-tools-report.json";

function sh(cmd) { return execSync(cmd, { encoding: "utf8" }); }

// 1) الخدمة حية؟
try {
  sh(`curl -sf -o /dev/null --max-time 6 ${APP}/login`);
} catch {
  console.error("FATAL: الخادم 3000 متوقف"); process.exit(3);
}

// 2) تسجيل الدخول — cookie jar
const JAR = "/tmp/hair-jar.txt";
try {
  sh(`curl -sf -o /tmp/hair-login.json -c ${JAR} -H 'Content-Type: application/json' -d '{"username":"mohamed","password":"1970"}' ${APP}/api/auth/login`);
} catch (e) {
  console.error("FATAL: فشل تسجيل الدخول:", String(e).slice(0, 200)); process.exit(3);
}

// 3) الأدوات الأربع — كل عملية بمُعاملاتها الحقيقية
const CASES = [
  { action: "remove-headwear", body: { colorId: "black" },  ar: "نزع غطاء الرأس (شعر أسود)" },
  { action: "hair-color",      body: { colorId: "fireRed" },ar: "لون الشعر (أحمر ناري)" },
  { action: "hair-length",     body: { lengthId: "waist" }, ar: "طول الشعر (إلى الخصر)" },
  { action: "hairstyle",       body: { styleId: "curly" },  ar: "قصة الشعر (كيرلي كثيف)" },
];

const results = [];
let throttled = false;

for (const c of CASES) {
  const label = c.ar;
  process.stdout.write(`\n=== ${label} ===\n`);
  let taskId = null;
  try {
    const res = await fetch(`${APP}/api/images/headwear-hair`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: readCookie() },
      body: JSON.stringify({ sourcePath: SRC, action: c.action, ...c.body }),
    });
    const d = await res.json().catch(() => null);
    if (res.status === 429 || (d && /مستنفد|429/.test(String(d?.error || d?.message || "")))) {
      console.log("429 — الحصة مستنفدة، أوقف الباقي");
      throttled = true; results.push({ label, action: c.action, status: "throttled" }); break;
    }
    if (!res.ok || !d?.taskId) {
      console.log("فشل بدء المهمة:", res.status, JSON.stringify(d)?.slice(0, 300));
      results.push({ label, action: c.action, status: "start-failed", err: d?.error || d?.message });
      continue;
    }
    taskId = d.taskId;
    console.log("taskId:", taskId);
  } catch (e) {
    console.log("استثناء:", String(e).slice(0, 200));
    results.push({ label, action: c.action, status: "exception", err: String(e).slice(0, 200) });
    continue;
  }

  // 4) الاستقصاء حتى 8 دقائق
  let final = null;
  for (let i = 0; i < 240; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const pr = await fetch(`${APP}/api/task/status?id=${taskId}`, { headers: { Cookie: readCookie() } });
      const pd = await pr.json().catch(() => null);
      if (pd?.status === "done" || pd?.status === "error") { final = pd; break; }
      if (i % 5 === 0) process.stdout.write(`  ${pd?.status ?? "?"} ${pd?.progress ?? 0}%\n`);
    } catch { /* شبكة — واصل */ }
  }

  if (!final) { results.push({ label, action: c.action, status: "timeout", taskId }); continue; }
  if (final.status === "error") {
    const err = String(final.error || "");
    if (/مستنفد|429/.test(err)) { throttled = true; }
    console.log("ERROR:", err.slice(0, 300));
    results.push({ label, action: c.action, status: "error", taskId, err: err.slice(0, 300) });
    continue;
  }

  // 5) التحقق من ملف النتيجة
  const r = final.result || {};
  const p = r.path || "";
  const exists = p && existsSync(p);
  const size = exists ? statSync(p).size : 0;
  let dims = null;
  try { if (exists) { const m = sh(`python3 -c "from PIL import Image; im=Image.open('${p}'); print(im.width, im.height)"`).trim().split(/\s+/); dims = { w: +m[0], h: +m[1] }; } } catch {}
  console.log("DONE:", r.url, `${size} bytes`, dims ? `${dims.w}x${dims.h}` : "", "facesLocked:", r.facesRestored);
  results.push({ label, action: c.action, status: "done", taskId, url: r.url, path: p, size, dims, facesRestored: r.facesRestored ?? null });
}

function readCookie() {
  try {
    const t = sh(`grep authToken ${JAR}`).trim().split(/\t/);
    return `authToken=${t[t.length - 1]}`;
  } catch { return ""; }
}

writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), source: SRC, results }, null, 2));
console.log("\n==== الملخص ====");
for (const r of results) console.log(`${r.status.toUpperCase().padEnd(13)} ${r.label}${r.url ? " → " + r.url : ""}`);
const failed = results.some((r) => ["error", "timeout", "start-failed", "exception"].includes(r.status));
process.exit(throttled ? 2 : failed ? 5 : 0);
