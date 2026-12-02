#!/usr/bin/env node
/** fix-release-titles.cjs — إصلاح لمرة واحدة: عناوين Releases التي سُمّت بوضع
 *  --list القديم في gh-release.cjs (العنوان أصبح "--list" أو لا يحتوي رقم الإصدار).
 *  يعيد العنوان الافتراضي «AI Studio <tag>» مع وصف موجز، وينشر أي مسودة مخفية.
 *  آمن للتشغيل المتكرر: يلمس فقط العناوين غير المطابقة للنمط الصحيح. */
const fs = require("fs");

const REPO = "elazem26/ai-studio";
const H = { Authorization: `Bearer ${fs.readFileSync("data/.gh-token", "utf8").split("\n")[0].trim()}`, Accept: "application/vnd.github+json" };

async function gh(path, method = "GET", payload) {
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, { method, headers: H, body: payload ? JSON.stringify(payload) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

/** العنوان الصحيح لوسم ما: يحتوي رقم الإصدار نفسه (v أو بدون) أو العنوان الافتراضي */
function isHealthyTitle(name, tag) {
  if (!name || name === "--list") return false;
  const num = tag.replace(/^v/, "");
  return name.includes(tag) || name.includes(num);
}

(async () => {
  const r = await gh("/releases?per_page=100");
  if (r.status !== 200 || !Array.isArray(r.data)) { console.error("تعذر قراءة الـReleases:", r.status); process.exit(1); }
  let fixed = 0, ok = 0;
  for (const rel of r.data) {
    if (isHealthyTitle(rel.name, rel.tag_name)) { ok++; continue; }
    const goodTitle = `AI Studio ${rel.tag_name}`;
    const patch = {
      name: goodTitle,
      draft: false,
      prerelease: rel.prerelease, // نحافظ على تصنيف النسخ الاحتياطية (Pre-release) كما هو
      body: rel.body && rel.body !== "" ? rel.body : `إصدار ${rel.tag_name}`,
    };
    const upd = await gh(`/releases/${rel.id}`, "PATCH", patch);
    if (upd.status === 200) { fixed++; console.log(`✓ ${rel.tag_name}: "${rel.name}" → "${goodTitle}"`); }
    else console.log(`✗ ${rel.tag_name} فشل (${upd.status}): ${JSON.stringify(upd.data).slice(0, 150)}`);
  }
  console.log(`\nالنتيجة: ${fixed} أُصلح / ${ok} سليم مسبقًا / إجمالي ${r.data.length}`);
})().catch((e) => { console.error(e); process.exit(1); });
