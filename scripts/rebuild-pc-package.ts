/**
 * rebuild-pc-package.ts — إعادة بناء حزمة الكمبيوتر خارج دورة الطلب
 * (استدعاء مباشر لـ buildPCPackage من src/lib/backup.ts عبر bun).
 * السبب: التزامن السابق فرّغ download/ ثم توقف قبل البناء.
 */
import { buildPCPackage, getAppVersion } from "../src/lib/backup";

const version = await getAppVersion();
console.log("[rebuild] version =", version);
const r = await buildPCPackage();
console.log("[rebuild] BUILT:", JSON.stringify(r));
