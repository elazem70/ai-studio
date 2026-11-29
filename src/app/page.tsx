"use client";

import { useEffect, useState } from "react";
import { StudioHeader } from "@/components/studio/studio-header";
import { HeadwearConfirmDialog } from "@/components/shared/headwear-confirm-dialog";
import { SourcePanel } from "@/components/panels/source-panel";
import { GarmentPanel } from "@/components/panels/garment-panel";
import { GarmentMappingCard } from "@/components/panels/garment-mapping-card";
import { ResultsPanel } from "@/components/panels/results-panel";
import { ControlBar } from "@/components/studio/control-bar";
/* تحسين الأداء: اللوحات الثقيلة والنوافذ تُحمَّل كسولًا — انظر lazy-panels.tsx */
import {
  LazyImageToolsPanel as ImageToolsPanel,
  LazyContentComposerPanel as ContentComposerPanel,
  LazyFaceSwapPanel as FaceSwapPanel,
  LazyGarmentEditorPanel as GarmentEditorPanel,
  LazyVideoEditorPanel as VideoEditorPanel,
  LazyAgentsPanel as AgentsPanel,
  LazyModelManagerPanel as ModelManagerPanel,
  LazySystemPrivacyPanel as SystemPrivacyPanel,
  LazyDeveloperPanel as DeveloperPanel,
  LazyUsersAdminPanel as UsersAdminPanel,
  LazyZoomModal as ZoomModal,
  LazyExportModal as ExportModal,
  LazyPrintModal as PrintModal,
  LazyComparisonModal as ComparisonModal,
} from "@/components/panels/lazy-panels";
import { useUIStore } from "@/stores/ui-store";
import { useImageStore, type StudioSnapshot } from "@/stores/image-store";
import { HairTools } from "@/components/shared/hair-tools";
import { useI18n } from "@/lib/i18n";

const ADMIN_TABS = ["modelManager", "agents", "system", "developer", "users"];

export default function Home() {
  const activeTab = useUIStore((s) => s.activeTab);
  const setActiveTab = useUIStore((s) => s.setActiveTab);
  const [authUser, setAuthUser] = useState<{ role: string; isOwner: boolean } | null>(null);

  useEffect(() => {
    const token = typeof window !== "undefined" ? localStorage.getItem("authToken") : null;
    if (token) {
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(d => setAuthUser({ role: d.role, isOwner: d.isOwner }))
        .catch(() => setAuthUser(null));
    } else {
      // async so the effect body stays setState-free (react-hooks/set-state-in-effect)
      queueMicrotask(() => setAuthUser(null));
    }
  }, [activeTab]);

  // Reset tab to studio if a non-privileged user tries to access admin tabs
  useEffect(() => {
    if (authUser !== null && ADMIN_TABS.includes(activeTab) && authUser.role !== "admin" && authUser.role !== "assistant" && !authUser.isOwner) {
      // async so the effect body stays setState-free (react-hooks/set-state-in-effect)
      queueMicrotask(() => setActiveTab("studio"));
    }
  }, [authUser, activeTab, setActiveTab]);

  const restoreStudioSnapshot = useImageStore((s) => s.restoreStudioSnapshot);
  const locale = useI18n((s) => s.locale);
  const isAr = locale === "ar";
  // أدوات الشعر والغطاء — سطر لكل مرجع + سطر للمصدر (طلب المالك 2026-11-29:
  // «سطر واحد بعرض الشاشة تحت شريط ملابس مرجع، وعند وجود أكثر من مرجع
  // سطر واحد تحت كل مرجع للتعديل على شعر وغطاء كل مرجع منفردًا»)
  const garmentList = useImageStore((s) => s.garmentList);
  const setGarmentList = useImageStore((s) => s.setGarmentList);
  // سطر «المصدر»: أدوات الشعر تعمل على الصورة المصدر في الاستوديو
  const studioSource = useImageStore((s) => s.source);
  const setStudioSource = useImageStore((s) => s.setSource);
  useEffect(() => {
    const onUndoRedo = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.section !== "studio") return;
      const entry = detail?.entry;
      if (!entry?.state) return;
      try { restoreStudioSnapshot(entry.state as StudioSnapshot); } catch (err) { console.warn("[studio] Failed to restore snapshot:", err); }
    };
    window.addEventListener("undo-redo", onUndoRedo);
    return () => window.removeEventListener("undo-redo", onUndoRedo);
  }, [restoreStudioSnapshot]);

  const isPrivileged = authUser?.role === "admin" || authUser?.role === "assistant" || authUser?.isOwner;

  return (
    <div className="min-h-screen min-h-[100dvh] flex flex-col bg-background text-foreground">
      <StudioHeader />
      <main className="flex-1 flex flex-col p-3 sm:p-4 gap-3">
        {activeTab === "studio" && (
          <>
            <PrivacyBanner />
            {/* ثلاث لوحات متجاورة في صف واحد — المربعات طويلة تملأ الارتفاع المتاح (طلب 2026-11-12) */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 flex-1 min-h-0">
              <SourcePanel />
              <GarmentPanel />
              <ResultsPanel />
            </div>
            <GarmentMappingCard />
            {/* أدوات الشعر والغطاء — سطر واحد بعرض الشاشة تحت شريط ملابس
                مرجع: سطر لكل مرجع لتعديل شعره وغطائه منفردًا + سطر للمصدر */}
            <div className="flex flex-col gap-2">
              {garmentList.map((g, i) => (
                <HairTools
                  key={`${g.path}-${i}`}
                  imagePath={g.path || null}
                  thumbUrl={g.url}
                  targetLabel={isAr ? `مرجع ${i + 1}` : `Reference ${i + 1}`}
                  onApplied={(r) => {
                    const next = garmentList.map((gg, gi) =>
                      gi === i
                        ? { ...gg, url: r.url, path: r.path || gg.path, width: r.width, height: r.height }
                        : gg
                    );
                    setGarmentList(next, i);
                  }}
                />
              ))}
              <HairTools
                imagePath={studioSource?.path || null}
                targetLabel={isAr ? "المصدر" : "Source"}
                onApplied={(r) => {
                  if (!studioSource) return;
                  setStudioSource({ ...studioSource, url: r.url, path: r.path || studioSource.path, width: r.width, height: r.height });
                }}
              />
            </div>
            <ControlBar />
          </>
        )}
        {activeTab === "imageTools" && <ImageToolsPanel />}
        {activeTab === "contentComposer" && <ContentComposerPanel />}
        {activeTab === "faceSwap" && <FaceSwapPanel />}
        {activeTab === "garmentEditor" && <GarmentEditorPanel />}
        {activeTab === "videoEditor" && <VideoEditorPanel />}
        {isPrivileged && activeTab === "modelManager" && <ModelManagerPanel />}
        {isPrivileged && activeTab === "agents" && <AgentsPanel />}
        {isPrivileged && activeTab === "system" && <SystemPrivacyPanel />}
        {isPrivileged && activeTab === "developer" && <DeveloperPanel />}
        {isPrivileged && activeTab === "users" && <UsersAdminPanel />}
      </main>
      <ZoomModal />
      <ExportModal />
      <PrintModal />
      <ComparisonModal />
      <HeadwearConfirmDialog />
    </div>
  );
}

function PrivacyBanner() {
  return (
    <div className="studio-panel p-2 sm:p-2.5 flex items-center justify-center gap-2 sm:gap-3 text-[10px] sm:text-xs text-muted-foreground text-center">
      <span className="flex items-center gap-1.5">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 cyan-pulse" />
        <span className="hidden sm:inline">Local AI</span>
        <span>·</span>
        <span>No image upload to cloud</span>
        <span>·</span>
        <span>Privacy-first</span>
      </span>
    </div>
  );
}
