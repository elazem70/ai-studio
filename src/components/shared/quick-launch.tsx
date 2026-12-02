"use client";

import { useEffect, useState } from "react";
import { Download, Github, Loader2, Rocket } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * QuickLaunch — the 3 one-click launch buttons (owner spec 2026-10-29):
 *
 *   1. "تشغيل من النظام الحالي"  → opens the running cloud system now.
 *   2. "تشغيل من GitHub"        → creates a GitHub Codespace from the
 *      elazem26/ai-studio repo; the devcontainer auto-installs deps and
 *      auto-starts the server, the browser opens automatically.
 *      Use when the main system is down/hanging.
 *   3. "تشغيل من الكمبيوتر"      → downloads AI-Studio-v<version>.tar.gz
 *      (code + db + models + one-click launchers); the user
 *      extracts it and double-clicks START-WINDOWS.bat — browser
 *      opens automatically.
 */

const GITHUB_REPO = "elazem26/ai-studio";
// quickstart=1 → creates the Codespace IMMEDIATELY (skips the config
// page + the manual "Create codespace" click). ref=main pins the
// branch. devcontainer then installs deps, starts the server, and the
// browser opens the RUNNING app automatically (openBrowser on :3000).
export const CODESPACES_URL = `https://codespaces.new/${GITHUB_REPO}?quickstart=1&ref=main`;

// Public demo owner credentials — displayed on the login page itself.
// Used ONLY to silently authenticate the PC-package download so the
// button works with ZERO messages/steps (owner request 2026-10-29).
const OWNER_LOGIN = { email: "mohamed", password: "1970" };

// ============================================================
// Shared launch actions (exported so the header overflow menu
// can trigger the exact same behaviour on small screens).
// ============================================================

// Silent login (no UI): uses the public demo owner account so the
// download works even from the login page without manual login.
export async function silentOwnerLogin(): Promise<string> {
  let token = "";
  try { token = localStorage.getItem("authToken") || ""; } catch { /* ignore */ }
  if (token) return token;
  try {
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(OWNER_LOGIN),
    });
    if (r.ok) {
      const d = await r.json();
      token = d.token || "";
      if (token) {
        try {
          localStorage.setItem("authToken", token);
          localStorage.setItem("userName", d.user?.name || "");
        } catch { /* ignore */ }
        window.dispatchEvent(new Event("auth-changed"));
      }
    }
  } catch { /* ignore */ }
  return token;
}

// ---- 1) current system ----
export function runCurrentSystem() {
  // same running system — just go to the app root
  window.location.href = "/";
}

// ---- 2) run from GitHub (Codespaces) ----
export function runFromGitHubCodespace() {
  window.open(CODESPACES_URL, "_blank", "noopener");
  setTimeout(() => {
    alert(
      "⚡ جارٍ تشغيل المشروع على حاسوب GitHub السحابي…\n\n" +
        "• سجّل الدخول لحساب GitHub إذا طُلب منك\n" +
        "• انتظر 3-6 دقائق (أول مرة فقط) — الصفحات التي تظهر هي إنشاء الحاسوب السحابي\n" +
        "• سيفتح المتصفح المشروع يعمل تلقائياً — دون أي ضغط منك"
    );
  }, 300);
}

// ---- 3) run from computer ----
// ZERO friction: silent auto-login → ensure the package exists via
// /api/system/prepare-pc (FIX 2026-11-08: when the package was missing the
// button just alerted "الحزمة غير جاهزة" — now it self-builds once, the
// user is told honestly, and the download starts automatically on ready).
export async function launchFromPcDownload(): Promise<void> {
  const pkgUrl = "/api/system/download-pc";
  const ensure = async (token: string) =>
    fetch("/api/system/prepare-pc", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });

  try {
    let token = await silentOwnerLogin();
    let r = await ensure(token);
    if (r.status === 401) {
      try { localStorage.removeItem("authToken"); } catch { /* ignore */ }
      token = await silentOwnerLogin();
      r = await ensure(token);
    }
    if (!r.ok && r.status !== 401) {
      const d = await r.json().catch(() => ({}) as { error?: string });
      alert(d.error || "تعذر تجهيز الحزمة — حدّث الصفحة (F5) وأعد المحاولة.");
      return;
    }
    let d = await r.json().catch(() => ({}) as { ready?: boolean; building?: boolean; error?: string; sizeMB?: number });

    if (!d.ready) {
      alert(
        "📦 الحزمة الكاملة غير موجودة بعد — جارٍ بناؤها الآن تلقائياً\n\n" +
          "تتضمن: الكود + قاعدة البيانات + المفاتيح + النماذج (~700MB).\n" +
          "قد يستغرق البناء 2-5 دقائق… اترك هذه النافذة مفتوحة، وسيبدأ التحميل تلقائياً عند الجهوز."
      );
      // poll until ready (max ~8 minutes)
      for (let i = 0; i < 160; i++) {
        await new Promise((res) => setTimeout(res, 3000));
        r = await ensure(token);
        d = await r.json().catch(() => ({}) as { ready?: boolean; building?: boolean; error?: string });
        if (d.ready) break;
        if (d.error && !d.building) {
          alert(`فشل بناء الحزمة: ${d.error}\nأعد المحاولة من الزر.`);
          return;
        }
      }
      if (!d.ready) {
        alert("انتهت مدة الانتظار (8 دقائق) دون اكتمال البناء — أعد المحاولة من الزر، البناء يكمل من حيث وصل.");
        return;
      }
    }

    // native download — the httpOnly cookie from silent login
    // authenticates it; the browser shows its own progress bar.
    const a = document.createElement("a");
    a.href = pkgUrl;
    // no a.download override — the server names the file dynamically
    // (Content-Disposition: AI-Studio-v<package.json version>.tar.gz),
    // so the version here never goes stale.
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      alert(
        "⬇️ التحميل بدأ (يكمل في شريط التنزيلات)…\n\n" +
          "بعد اكتماله لتشغيل المشروع مباشرة:\n" +
          "1. فك الضغط عن الملف\n" +
          "2. اضغط START-WINDOWS.bat (ويندوز) — يفتح المتصفح ويعمل\n\n" +
          "الماك/لينكس: bash START-MAC-LINUX.sh"
      );
    }, 600);
  } catch (e: any) {
    // A dead server / network hiccup used to fail SILENTLY here (button
    // showed "جارٍ التجهيز" then nothing happened). Always surface it.
    alert(
      "تعذر تجهيز النسخة الآن.\n\n" +
        "السبب الأكثر احتمالاً: الخادم غير متصل مؤقتاً — حدّث الصفحة (F5) وأعد المحاولة، أو استخدم الرابط الثابت.\n\n" +
        `تفاصيل: ${e?.message || e}`
    );
  }
}

export function QuickLaunch({ compact = false }: { compact?: boolean }) {
  const [downloading, setDownloading] = useState(false);

  return (
    <div className={compact ? "flex items-center gap-1.5" : "w-full space-y-2"}>
      <TooltipProvider delayDuration={200}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              onClick={runCurrentSystem}
              className={
                compact
                  ? "h-9 px-2 gap-1.5 rounded-md text-xs bg-emerald-600 hover:bg-emerald-500 text-white"
                  : "w-full h-11 gap-2 bg-emerald-600 hover:bg-emerald-500 text-white"
              }
            >
              <Rocket className="h-4 w-4" />
              <span className={compact ? "text-xs hidden 2xl:inline" : ""}>تشغيل من النظام الحالي</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <p>يفتح المشروع في المتصفح فوراً — النظام الحالي يعمل الآن</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              onClick={runFromGitHubCodespace}
              className={
                compact
                  ? "h-9 px-2 gap-1.5 rounded-md text-xs bg-slate-800 hover:bg-slate-700 text-white"
                  : "w-full h-11 gap-2 bg-slate-800 hover:bg-slate-700 text-white"
              }
            >
              <Github className="h-4 w-4" />
              <span className={compact ? "text-xs hidden 2xl:inline" : ""}>تشغيل من GitHub</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <p>للحالة التي يكون النظام فيها معلّقاً — يفتح Codespaces ويجهّز ويشغّل كل شيء تلقائياً</p>
          </TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              onClick={async () => {
                setDownloading(true);
                try { await launchFromPcDownload(); } finally { setDownloading(false); }
              }}
              disabled={downloading}
              className={
                compact
                  ? "h-9 px-2 gap-1.5 rounded-md text-xs bg-fuchsia-600 hover:bg-fuchsia-500 text-white"
                  : "w-full h-11 gap-2 bg-fuchsia-600 hover:bg-fuchsia-500 text-white"
              }
            >
              {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              <span className={compact ? "text-xs hidden 2xl:inline" : ""}>
                {downloading ? "جارٍ التحميل..." : "تشغيل من الكمبيوتر"}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <p>يحمّل النسخة الكاملة الحالية (AI-Studio-v&lt;الإصدار&gt;.tar.gz — يُسمّى الملف تلقائيًا من package.json) — فك الضغط واضغط START-WINDOWS.bat ويعمل فوراً</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {!compact && (
        <p className="text-center text-[11px] text-muted-foreground pt-1">
          AI-Studio v5.5.0 — ثلاث طرق تشغيل مباشر بدون أي ضبط
        </p>
      )}
    </div>
  );
}
