import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  /* Keep the standalone bundle lean: these folders live in the project
     root (the server's cwd at runtime), so there is no need to duplicate
     them inside .next/standalone. Saves ~200MB+ of build-time disk.
     ملاحظة: تُبنى بحزمة webpack (--webpack) لأن Turbopack في Next 16
     يتجاهل outputFileTracingExcludes وينسخ mini-services/data/public
     داخل البناء (1.7GB) — ما يستنفد القرص ويدفع منظّف القرص
     إلى حذف .next أثناء البناء (سبب انهيار المعاينة 2026-11-08). */
  outputFileTracingExcludes: {
    "*": [
      "scripts/**",
      "skills/**",
      "mini-services/**",
      "download/**",
      "data/**",
      "db/**",
      "logs/**",
      "backups/**",
      ".git/**",
      // أنماط إضافية — نجم بادئ يضمن مطابقة المسارات كما يراها مُتتبّع الملفات
      "**/download/**",
      "**/data/**",
      "**/db/**",
      "**/scripts/**",
      "**/mini-services/**",
      "screenshots/**",
      "upload/**",
      "node_modules/typescript/**",
    ],
  },
  /* Turbopack build cache balloons .next/cache to hundreds of MB and
     pushes the disk cleaner to delete .next mid-build. Webpack is used
     via `next build --webpack`; disable its persistent cache too. */
  webpack: (config) => {
    config.cache = false;
    return config;
  },
};

export default nextConfig;
