/**
 * DB media-memory cleanup — deletes all media records (Result rows,
 * project resultIds references, session-state leftovers) so no dangling
 * image/video references remain anywhere (owner request 2026-11-08:
 * "حذف الصور والفيديوهات من المنصة والمشروع والنظام والذاكرة").
 * Keeps users / sessions / settings / subscriptions / models intact.
 */
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

async function main() {
  const resultCount = await db.result.count();
  const delResults = await db.result.deleteMany({});
  console.log(`[db-clean] Result rows: ${resultCount} found, ${delResults.count} deleted`);

  // Projects keep only metadata; strip dangling result references.
  const projects = await db.project.findMany({ select: { id: true, resultIds: true } });
  let stripped = 0;
  for (const p of projects) {
    if (p.resultIds && p.resultIds.trim() !== "") {
      await db.project.update({ where: { id: p.id }, data: { resultIds: "" } });
      stripped++;
    }
  }
  console.log(`[db-clean] Projects with result refs stripped: ${stripped}`);

  // Settings keys that hold media payloads (base64 images / session state)
  const mediaKeys = await db.setting.findMany({
    where: { key: { contains: "session" } },
    select: { key: true },
  });
  const delSettings = await db.setting.deleteMany({
    where: { key: { contains: "session" } },
  });
  console.log(`[db-clean] session:* settings deleted: ${delSettings.count} (${mediaKeys.map((k) => k.key).join(", ") || "none"})`);

  const after = await db.result.count();
  console.log(`[db-clean] Result rows after: ${after}`);
}

main()
  .catch((e) => {
    console.error("[db-clean] FAILED:", e?.message || e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
