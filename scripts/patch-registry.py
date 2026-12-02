#!/usr/bin/env python3
"""استبدال runServerMonitorAgent بنسخة محسّنة + إضافة runServiceRepairAgent.

الوكيل المُحسّن يراقب الخدمتين (3000 + 3030) ويعيد الاتصال عند الانقطاع
بأوامر الإنتاج الصحيحة (start-production.sh / server.py) — طلب المالك
2026-11-11: «وكيل لمتابعة السيرفر وإعادة الاتصال في حال الانقطاع».
"""
import re
from pathlib import Path

F = Path("/home/z/my-project/src/lib/agents/registry.ts")
src = F.read_text()

NEW_MONITOR = '''async function runServerMonitorAgent(): Promise<AgentReport> {
  const start = Date.now();
  const findings: string[] = [];
  const recommendations: string[] = [];
  let success = true;
  let restarted: string[] = [];

  /**
   * فحص خدمة عبر HTTP — يعيد ok + حالة الاستجابة
   */
  const probe = async (url: string, timeoutMs = 3000): Promise<{ ok: boolean; status?: number; error?: string }> => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      return { ok: res.ok, status: res.status };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "dead" };
    }
  };

  /**
   * إعادة تشغيل خدمة بأمر الإنتاج الصحيح ثم التحقق من عودة الاتصال.
   * 3000 → scripts/start-production.sh (standalone build — ليس next dev)
   * 3030 → python3 mini-services/face-swap-pro/server.py
   */
  const ensureService = async (
    name: string,
    healthUrl: string,
    restartCmd: string,
    waitMs: number
  ): Promise<{ ok: boolean; restarted: boolean }> => {
    let probeRes = await probe(healthUrl);
    if (probeRes.ok) {
      findings.push(`✓ ${name} يستجيب (HTTP ${probeRes.status})`);
      return { ok: true, restarted: false };
    }
    success = false;
    findings.push(`✗ ${name} لا يستجيب: ${probeRes.error ?? "HTTP " + probeRes.status}`);
    recommendations.push(`إعادة تشغيل ${name}`);

    if (restarted.length === 0) findings.push("محاولة إعادة الاتصال التلقائية…");
    try {
      await execAsync(
        `cd /home/z/my-project && setsid nohup bash -c '${restartCmd}' > /dev/null 2>&1 < /dev/null &`,
        { timeout: 5000 }
      );
      // الانتظار حتى عودة الخدمة (فحوصات دورية)
      for (const wait of [5000, waitMs, waitMs]) {
        await new Promise((r) => setTimeout(r, wait));
        probeRes = await probe(healthUrl, 5000);
        if (probeRes.ok) break;
      }
      if (probeRes.ok) {
        findings.push(`✓ ${name} عاد للعمل بعد إعادة التشغيل التلقائية`);
        restarted.push(name);
        return { ok: true, restarted: true };
      }
      findings.push(`✗ ${name} ما زال متوقفًا بعد إعادة التشغيل — يحتاج تدخلًا يدويًا`);
      return { ok: false, restarted: true };
    } catch (e) {
      findings.push(`✗ فشل أمر إعادة تشغيل ${name}: ${e instanceof Error ? e.message : "unknown"}`);
      return { ok: false, restarted: false };
    }
  };

  try {
    // الموقع الرئيسي — أمر الإنتاج (standalone) وليس next dev
    const main = await ensureService(
      "الموقع الرئيسي (3000)",
      "http://127.0.0.1:3000/api/system/status",
      "bash scripts/start-production.sh > /tmp/start-prod.log 2>&1",
      15000
    );
    // ميكروسيرفس تبديل الوجه
    const face = await ensureService(
      "ميكروسيرفس تبديل الوجه (3030)",
      "http://127.0.0.1:3030/health",
      "cd mini-services/face-swap-pro && python3 server.py > /tmp/face-swap-pro.log 2>&1",
      10000
    );
    success = main.ok && face.ok;

    const mem = process.memoryUsage();
    findings.push(
      `Memory: heap=${Math.round(mem.heapUsed / 1048576)}MB / ${Math.round(
        mem.heapTotal / 1048576
      )}MB, rss=${Math.round(mem.rss / 1048576)}MB`
    );
    findings.push(`Uptime: ${Math.round(process.uptime())}s`);

    return {
      agentId: "server-monitor",
      status: success ? "active" : "error",
      success,
      summary: restarted.length
        ? `انقطاع تمت معالجته — أُعيد تشغيل: ${restarted.join(" + ")}`
        : success
        ? "كل الخدمات متصلة (3000 + 3030)"
        : "خدمة متوقفة رغم محاولة الإصلاح",
      findings,
      recommendations,
      metrics: {
        uptimeSec: Math.round(process.uptime()),
        heapMB: Math.round(mem.heapUsed / 1048576),
        rssMB: Math.round(mem.rss / 1048576),
        mainOk: main.ok ? 1 : 0,
        faceSwapOk: face.ok ? 1 : 0,
        restartedCount: restarted.length,
      },
      generatedAt: Date.now(),
      durationMs: Date.now() - start,
    };
  } catch (e) {
    return {
      agentId: "server-monitor",
      status: "error",
      success: false,
      summary: `Server monitor crashed: ${e instanceof Error ? e.message : String(e)}`,
      generatedAt: Date.now(),
      durationMs: Date.now() - start,
    };
  }
}

/**
 * Service Repair Agent — وكيل صيانة الخدمات (طلب المالك 2026-11-11:
 * «وكيل لمتابعة عمل خدمات المشروع وإصلاح أي خطأ أو خلل وإعادة تشغيل
 * وإصلاح أي عطل يحدث»).
 *
 * فحوصاته:
 *  1) ميكروسيرفس تبديل الوجه (3030): صحة + تحميل النموذج — يعيد تشغيله عند العطل
 *  2) قاعدة البيانات: استعلام بسيط — يبلّغ عند الفشل
 *  3) القرص: نسبة الامتلاء — تنظيف آمن للمؤقتات عند تجاوز 85%
 *  4) سجل الأخطاء: عدّ أخطاء LogEntry الأخيرة ويقترح الإصلاح
 *  5) ذاكرة العملية: تنبيه عند ضغط الذاكرة
 */
async function runServiceRepairAgent(): Promise<AgentReport> {
  const start = Date.now();
  const findings: string[] = [];
  const recommendations: string[] = [];
  const fixed: string[] = [];
  let success = true;

  // 1) صحة ميكروسيرفس تبديل الوجه + النموذج
  let faceHealth: any = null;
  try {
    const res = await fetch("http://127.0.0.1:3030/health", { signal: AbortSignal.timeout(4000) });
    faceHealth = await res.json().catch(() => null);
    if (res.ok && faceHealth?.ok) {
      findings.push(
        faceHealth.swap_ready
          ? "✓ ميكروسيرفس تبديل الوجه سليم والنموذج جاهز"
          : "⚠ ميكروسيرفس يعمل لكن النموذج لم يُحمَّل بعد"
      );
    } else {
      success = false;
      findings.push("✗ ميكروسيرفس تبديل الوجه يعيد حالة غير سليمة");
    }
  } catch {
    success = false;
    findings.push("✗ ميكروسيرفس تبديل الوجه متوقف — بدء إعادة التشغيل…");
    try {
      await execAsync(
        "cd /home/z/my-project && setsid nohup bash -c 'cd mini-services/face-swap-pro && python3 server.py > /tmp/face-swap-pro.log 2>&1' > /dev/null 2>&1 < /dev/null &",
        { timeout: 5000 }
      );
      await new Promise((r) => setTimeout(r, 12000));
      try {
        const res2 = await fetch("http://127.0.0.1:3030/health", { signal: AbortSignal.timeout(5000) });
        if (res2.ok) {
          findings.push("✓ أُعيد تشغيل ميكروسيرفس تبديل الوجه بنجاح");
          fixed.push("face-swap-pro restarted");
        } else {
          findings.push("✗ ما زال متوقفًا بعد إعادة التشغيل");
        }
      } catch {
        findings.push("✗ ما زال متوقفًا بعد إعادة التشغيل");
      }
    } catch (e) {
      findings.push(`✗ فشل إعادة التشغيل: ${e instanceof Error ? e.message : "unknown"}`);
    }
  }

  // 2) قاعدة البيانات
  try {
    const { db } = await import("@/lib/db");
    await db.setting.count();
    findings.push("✓ قاعدة البيانات تستجيب");
  } catch (e) {
    success = false;
    findings.push(`✗ قاعدة البيانات: ${e instanceof Error ? e.message : "خطأ"}`);
    recommendations.push("تشغيل prisma db push + generate لإصلاح قاعدة البيانات");
  }

  // 3) القرص — تنظيف آمن عند امتلائه
  try {
    const { stdout } = await execAsync("df -h / | tail -1 | awk '{print $5}'");
    const pct = parseInt(String(stdout).trim().replace("%", ""), 10) || 0;
    findings.push(`استخدام القرص: ${pct}%`);
    if (pct >= 85) {
      findings.push(`⚠ القرص ممتلئ (${pct}%) — بدء تنظيف آمن للمؤقتات…`);
      try {
        await execAsync(
          "rm -rf /tmp/pkg-hold /home/z/my-project/.next/cache 2>/dev/null; " +
            "find /home/z/my-project/data/temp -type f -mtime +1 -delete 2>/dev/null; true",
          { timeout: 30000 }
        );
        fixed.push("disk cleanup (tmp + next cache + temp)");
        findings.push("✓ تم تنظيف /tmp وذاكرة البناء المؤقتة والملفات المؤقتة الأقدم من يوم");
      } catch {
        recommendations.push("تنظيف القرص يدويًا — فشل التنظيف الآمن");
      }
    }
  } catch {
    findings.push("تعذر قياس استخدام القرص");
  }

  // 4) أخطاء السجل الأخيرة
  try {
    const { db } = await import("@/lib/db");
    const since = new Date(Date.now() - 30 * 60 * 1000);
    const errCount = await db.logEntry.count({ where: { level: "error", createdAt: { gte: since } } });
    if (errCount > 0) {
      const recent = await db.logEntry.findMany({
        where: { level: "error", createdAt: { gte: since } },
        orderBy: { createdAt: "desc" },
        take: 3,
        select: { message: true, category: true },
      });
      findings.push(`⚠ ${errCount} خطأ في آخر 30 دقيقة — آخرها: ${recent.map((r) => `[${r.category}] ${r.message.slice(0, 80)}`).join(" | ")}`);
      recommendations.push("مراجعة أخطاء السجل — قد تحتاج إصلاحًا يدويًا");
    } else {
      findings.push("✓ لا أخطاء جديدة في السجل (آخر 30 دقيقة)");
    }
  } catch {
    findings.push("تعذر قراءة سجل الأخطاء");
  }

  // 5) الذاكرة
  const mem = process.memoryUsage();
  const rssMB = Math.round(mem.rss / 1048576);
  findings.push(`الذاكرة: rss=${rssMB}MB`);
  if (rssMB > 1500) {
    recommendations.push(`ضغط ذاكرة مرتفع (${rssMB}MB) — يُنصح بإعادة تشغيل الخدمة في وقت هادئ`);
  }

  return {
    agentId: "service-repair",
    status: success ? "active" : "error",
    success,
    summary: fixed.length
      ? `تم الإصلاح التلقائي: ${fixed.join(" + ")}`
      : success
      ? "كل الخدمات تعمل بلا أعطال"
      : "عطل مكتشف — يحتاج انتباهًا",
    findings,
    recommendations,
    metrics: {
      faceSwapReady: faceHealth?.swap_ready ? 1 : 0,
      rssMB,
      fixesApplied: fixed.length,
    },
    generatedAt: Date.now(),
    durationMs: Date.now() - start,
  };
}
'''

# استبدال الدالة القديمة بالكامل (من تعريفها حتى بداية runBackupAgent)
pat = re.compile(r'async function runServerMonitorAgent\(\): Promise<AgentReport> \{[\s\S]*?\n\}\n\nasync function runBackupAgent', re.M)
m = pat.search(src)
if not m:
    raise SystemExit("FAIL: runServerMonitorAgent block not found")
src = src[:m.start()] + NEW_MONITOR + "\n\nasync function runBackupAgent" + src[m.end():]

# إضافة case في runAgent switch
src = src.replace(
    '''    case "chat-assistant":''',
    '''    case "service-repair":
      report = await runServiceRepairAgent();
      break;
    case "chat-assistant":''',
    1,
)

F.write_text(src)
print("OK — monitor rewritten + service-repair added + switch case added")
