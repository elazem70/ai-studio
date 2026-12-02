#!/usr/bin/env node
/** gh-release.cjs — إنشاء/تحديث GitHub Release للإصدار الحالي (من package.json)
 *  الاستخدام:
 *   node scripts/gh-release.cjs                                  ← إنشاء/تحديث بالعنوان الافتراضي «AI Studio vX.Y.Z»
 *   node scripts/gh-release.cjs --create-if-missing              ← ينشئ فقط إن غاب، لا يكتب فوق موجود منشور
 *   node scripts/gh-release.cjs --list                           ← عرض القائمة فقط — بلا أي تعديل
 *   node scripts/gh-release.cjs "<عنوان>" "<نص>"                ← إنشاء أو تحديث بعنوان/نص معطيين
 *
 *  تحصين 2026-11-16 (جذر مشكلة «رقم الإصدار لا يظهر» المتكررة):
 *   كان أي وسيط يُستخدم عنوانًا للإصدار — فاستدعاء --list للتحقق كان يعيد كتابة
 *   عنوان الـRelease إلى "--list" فيظهر الاسم بدل الرقم في صفحة GitHub
 *   (حدث فعلاً على v7.3.0/v7.4.0/v7.5.0). الآن: أي وسيط يبدأ بـ -- يُعامل
 *   كوضع لا كعنوان، و--list عرض فقط، والوسائط المجهولة ترفض ولا تُكتب.
 *  التوكن يُقرأ من data/.gh-token ولا يُطبع أبدًا. الفشل غير فادح في أوضاع الخطاف (رسالة + exit 0).
 */
const fs = require("fs");
const { execSync } = require("child_process");

const REPO = "elazem26/ai-studio";
const VER = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
const TAG = `v${VER}`;
const args = process.argv.slice(2);
const knownFlags = ["--create-if-missing", "--list"];

// فصل الأعلام عن الوسائط الموضعية (عنوان/نص)
const flags = args.filter((a) => a.startsWith("--"));
const positional = args.filter((a) => !a.startsWith("--"));
const unknown = flags.filter((f) => !knownFlags.includes(f));
if (unknown.length) {
  console.error(`[gh-release] أوضاع مجهولة تُرفض: ${unknown.join(", ")} — الأوضاع: ${knownFlags.join(", ")}`);
  process.exit(1); // رفض صريح بدل كتابة الوسيط عنواناً للإصدار
}

function gitSubject() {
  try { return execSync("git log -1 --format=%s", { encoding: "utf8" }).trim(); } catch { return ""; }
}
const defaultTitle = `AI Studio ${TAG}`;
const defaultBody = `إصدار ${TAG} — آخر تحديث: ${gitSubject() || "بدون رسالة"}`;
const createIfMissing = flags.includes("--create-if-missing");
const listOnly = flags.includes("--list");
const title = positional[0] || defaultTitle;
const body = positional[1] || defaultBody;

let token = "";
try { token = fs.readFileSync("data/.gh-token", "utf8").split("\n")[0].trim(); } catch {}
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
  const list = await gh("/releases?per_page=100");
  if (list.status !== 200 || !Array.isArray(list.data)) {
    console.log(`[gh-release] تعذّر قراءة الـReleases (${list.status}) — تخطي`);
    process.exit(0);
  }

  // وضع --list: عرض فقط — لا PATCH ولا POST إطلاقاً
  if (listOnly) {
    for (const r of list.data.slice(0, 10)) {
      console.log(`${r.tag_name} | ${r.name} | draft=${r.draft} pre=${r.prerelease}`);
    }
    process.exit(0);
  }

  if (!token) { console.log("[gh-release] لا توكن — تخطي"); process.exit(0); }

  // هل يوجد Release لنفس العلامة؟
  const existing = list.data.find((r) => r.tag_name === TAG);
  if (existing) {
    if (createIfMissing) {
      // طلب المالك 2026-11-16 («الرقم يختفي ويتكرر»): الإصدار المحذوف وسمه
      // يتحول في GitHub إلى مسودة مخفية عن الجميع — ننشرها فورًا بدل تجاهلها.
      if (!existing.draft) { console.log(`[gh-release] ${TAG} موجود منشور — تخطي`); process.exit(0); }
      console.log(`[gh-release] ${TAG} مسودة مخفية — نشرها الآن`);
    }
    const upd = await gh(`/releases/${existing.id}`, "PATCH", { tag_name: TAG, target_commitish: "main", draft: false, name: title, body });
    console.log(upd.status === 200 ? `[gh-release] حُدّث/نُشر ${TAG}` : `[gh-release] فشل التحديث (${upd.status})`);
    process.exit(0);
  }
  const created = await gh("/releases", "POST", { tag_name: TAG, target_commitish: "main", name: title, body, draft: false, prerelease: false });
  console.log(created.status === 201 ? `[gh-release] أُنشئ Release ${TAG}` : `[gh-release] فشل الإنشاء (${created.status}): ${JSON.stringify(created.data).slice(0, 200)}`);
})();
