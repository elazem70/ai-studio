"use client";

/**
 * lazy-panels — تحسين الأداء (2026-11-11):
 *
 * كانت الصفحة الرئيسية تستورد كل اللوحات الثقيلة استيرادًا ثابتًا، فتُحمَّل
 * حزمة JS واحدة ضخمة (~مئات KB من الكود) عند أول زيارة رغم أن تبويبًا
 * واحدًا فقط يظهر في اللحظة الواحدة.
 *
 * الآن: كل لوحة تُحمَّل كسولًا (code-splitting) عند تنشيط تبويبها أول مرة،
 * مع تحميل مسبق عند تمرير الماوس فوق زر التبويب (preloadPanel) ليشعر
 * المستخدم بأن التنقل فوري.
 *
 * تبويب الاستوديو (الافتراضي) يبقى استيرادًا ثابتًا في page.tsx ليعرض فورًا
 * دون وميض تحميل.
 */

import dynamic from "next/dynamic";
import type { ComponentType } from "react";

type AnyComponent = ComponentType<Record<string, unknown>>;

/** شاشة تحميل موحّدة بلون الهوية — تظهر أثناء جلب كود اللوحة أول مرة */
export function PanelLoader({ label }: { label?: string }) {
  return (
    <div className="flex-1 min-h-[40vh] flex flex-col items-center justify-center gap-3 text-muted-foreground">
      <div className="relative w-10 h-10">
        <div className="absolute inset-0 rounded-full border-2 border-cyan-500/20" />
        <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-cyan-400 animate-spin" />
        <div className="absolute inset-2 rounded-full bg-cyan-500/10 cyan-pulse" />
      </div>
      <span className="text-xs">{label ?? "جارٍ التحميل…"}</span>
    </div>
  );
}

const loader = () => <PanelLoader />;

/** خريطة التنزيلات — كل الوحدات named exports (لا يوجد default export) — تُستخدم للتحميل المسبق عند تمرير الماوس */
const loaders: Record<string, () => Promise<AnyComponent>> = {
  imageTools: () => import("@/components/image-tools/image-tools-panel").then((m) => m.ImageToolsPanel),
  contentComposer: () => import("@/components/content-composer/content-composer-panel").then((m) => m.ContentComposerPanel),
  faceSwap: () => import("@/components/face-swap/face-swap-panel").then((m) => m.FaceSwapPanel),
  garmentEditor: () => import("@/components/garment-editor/garment-editor-panel").then((m) => m.GarmentEditorPanel),
  videoEditor: () => import("@/components/video-editor/video-editor-panel").then((m) => m.VideoEditorPanel),
  modelManager: () => import("@/components/models/model-manager-panel").then((m) => m.ModelManagerPanel),
  agents: () => import("@/components/agents/agents-panel").then((m) => m.AgentsPanel),
  system: () => import("@/components/system/system-privacy-panel").then((m) => m.SystemPrivacyPanel),
  developer: () => import("@/components/system/developer-panel").then((m) => m.DeveloperPanel),
  users: () => import("@/components/admin/users-admin-panel").then((m) => m.UsersAdminPanel),
};

/** اللوحات الكسولة — تُنشأ مرة واحدة على مستوى الوحدة (لا تُعاد mount عند كل رندر) */
export const LazyImageToolsPanel = dynamic(loaders.imageTools, { ssr: false, loading: loader });
export const LazyContentComposerPanel = dynamic(loaders.contentComposer, { ssr: false, loading: loader });
export const LazyFaceSwapPanel = dynamic(loaders.faceSwap, { ssr: false, loading: loader });
export const LazyGarmentEditorPanel = dynamic(loaders.garmentEditor, { ssr: false, loading: loader });
export const LazyVideoEditorPanel = dynamic(loaders.videoEditor, { ssr: false, loading: loader });
export const LazyModelManagerPanel = dynamic(loaders.modelManager, { ssr: false, loading: loader });
export const LazyAgentsPanel = dynamic(loaders.agents, { ssr: false, loading: loader });
export const LazySystemPrivacyPanel = dynamic(loaders.system, { ssr: false, loading: loader });
export const LazyDeveloperPanel = dynamic(loaders.developer, { ssr: false, loading: loader });
export const LazyUsersAdminPanel = dynamic(loaders.users, { ssr: false, loading: loader });

/** النوافذ المنبثقة — لا تُحمَّل كودها إلا عند أول فتح */
const modalLoaders: Record<string, () => Promise<AnyComponent>> = {
  zoomModal: () => import("@/components/modals/zoom-modal").then((m) => m.ZoomModal),
  exportModal: () => import("@/components/modals/export-modal").then((m) => m.ExportModal),
  printModal: () => import("@/components/modals/print-modal").then((m) => m.PrintModal),
  comparisonModal: () => import("@/components/comparison/comparison-modal").then((m) => m.ComparisonModal),
};

export const LazyZoomModal = dynamic(modalLoaders.zoomModal, {
  ssr: false,
  /* النوافذ تُركَّب دائمًا وترجع null عند الإغلاق — بلا شاشة تحميل حتى لا تظهر دوّارات */
  loading: () => null,
});
export const LazyExportModal = dynamic(modalLoaders.exportModal, {
  ssr: false,
  loading: () => null, // بلا دوّارات — النافذة مُركّبة دائمًا وتُخفى ذاتيًا
});
export const LazyPrintModal = dynamic(modalLoaders.printModal, {
  ssr: false,
  loading: () => null,
});
export const LazyComparisonModal = dynamic(modalLoaders.comparisonModal, {
  ssr: false,
  loading: () => null,
});

/**
 * تحميل مسبق لكود اللوحة/النافذة — يُستدعى عند تمرير الماوس فوق زر التبويب
 * في studio-header حتى يصبح التنقل فوريًا (الكود جاهز قبل النقر).
 */
export function preloadPanel(key: string) {
  loaders[key]?.();
  modalLoaders[key]?.();
}
