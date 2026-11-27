#!/usr/bin/env node
/** gh-release.cjs — إنشاء/تحديث GitHub Release للإصدار الحالي (من package.json)
 *  الاستخدام:
 *   node scripts/gh-release.cjs "<عنوان>" "<نص>"   ← إنشاء أو تحديث بنص معطى
 *   node scripts/gh-release.cjs --create-if-missing ← ينشئ فقط إن غاب، لا يكتب فوق موجود
 *  التوكن يُقرأ من data/.gh-token ولا يُطبع أبدًا. الفشل غير فادح (رسالة + exit 0). */
const fs = require("fs");
const { execSync } = require("child_process");

const REPO = "elazem26/ai-studio";
const VER = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
const TAG = `v${VER}`;
const MODE = process.argv[2] || "";
function gitSubject() {
  try { return execSync("git log -1 --format=%s", { encoding: "utf8" }).trim(); } catch { return ""; }
}
const defaultTitle = `AI Studio ${TAG}`;
const defaultBody = `إصدار ${TAG} — آخر تحديث: ${gitSubject() || "بدون رسالة"}`;
const createIfMissing = MODE === "--create-if-missing";
const title = !createIfMissing && MODE ? MODE : defaultTitle;
const body = !createIfMissing && process.argv[3] ? process.argv[3] : defaultBody;

let token = "";
try { token = fs.readFileSync("data/.gh-token", "utf8").split("\n")[0].trim(); } catch {}
if (!token) { console.log("[gh-release] لا توكن — تخطي"); process.exit(0); }
const H = { "Authorization": `Bearer ${token}`, "Accept": "application/vnd.github+json" };

async function gh(path, method = "GET", payload) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    headers: H,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

(async () => {
  // هل يوجد Release لنفس العلامة؟
  const list = await gh("/releases");
  if (list.status !== 200 || !Array.isArray(list.data)) {
    console.log(`[gh-release] تعذّر قراءة الـReleases (${list.status}) — تخطي`);
    process.exit(0);
  }
  const existing = list.data.find((r) => r.tag_name === TAG);
  if (existing) {
    if (createIfMissing) { console.log(`[gh-release] ${TAG} موجود — تخطي`); process.exit(0); }
    const upd = await gh(`/releases/${existing.id}`, "PATCH", { tag_name: TAG, target_commitish: "main", name: title, body });
    console.log(upd.status === 200 ? `[gh-release] حُدّث ${TAG}` : `[gh-release] فشل التحديث (${upd.status})`);
    process.exit(0);
  }
  const created = await gh("/releases", "POST", { tag_name: TAG, target_commitish: "main", name: title, body, draft: false, prerelease: false });
  console.log(created.status === 201 ? `[gh-release] أُنشئ Release ${TAG}` : `[gh-release] فشل الإنشاء (${created.status}): ${JSON.stringify(created.data).slice(0, 200)}`);
})();
