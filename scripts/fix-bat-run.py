# -*- coding: utf-8 -*-
"""
fix-bat-run.py — إصلاح خطوتي التشغيل في START-WINDOWS.bat (CRLF-safe):
1) 5.5) استكمال dist الخاصة بـ next داخل standalone (علامة .next-complete)
   — علاج MODULE_NOT_FOUND عند تشغيل الخادم المدمج على ويندوز
   (بعض إصدارات next مثل 16.4.x تترك ملفات خارج التتبع).
2) التشغيل: لو فشل الخادم المدمج → تحويل تلقائي إلى الوضع القياسي
   (npx next start) الذي يقرأ من node_modules الكاملة.
"""
import io, sys

PATH = "/home/z/my-project/START-WINDOWS.bat"
data = open(PATH, "rb").read().decode("utf-8")

CRLF = "\r\n"
assert data.count("\n") == data.count("\r\n"), "file must be pure CRLF"

completion = (
    CRLF
    + "rem ---- 5.5) استكمال ملفات next داخل الخادم المدمج — علاج MODULE_NOT_FOUND ----" + CRLF
    + "rem تتبع standalone في بعض إصدارات next (مثل 16.4.x) ينسخ ملفات أقل من" + CRLF
    + "rem المطلوب فيفشل الإقلاع على ويندوز. ننسخ dist كاملة من node_modules" + CRLF
    + "rem (نفس الإصدار المثبت) لضمان اكتمال كل الملفات — مرة واحدة فقط." + CRLF
    + 'if exist ".next\\standalone\\server.js" if not exist ".next\\standalone\\.next-complete" (' + CRLF
    + "  echo استكمال ملفات next داخل الخادم المدمج - قد يستغرق دقيقة..." + CRLF
    + '  xcopy /E /I /Y "node_modules\\next\\dist" ".next\\standalone\\node_modules\\next\\dist" >nul' + CRLF
    + '  echo done>".next\\standalone\\.next-complete"' + CRLF
    + ")" + CRLF
)

anchor6 = CRLF + "rem ---- 6) التشغيل ----" + CRLF
assert data.count(anchor6) == 1, "anchor6 not unique"
data = data.replace(anchor6, completion + anchor6)

old_run = (
    'node .next\\standalone\\server.js' + CRLF
    + 'pause' + CRLF
)
new_run = (
    'node .next\\standalone\\server.js' + CRLF
    + 'if errorlevel 1 (' + CRLF
    + '  echo.' + CRLF
    + '  echo [!] تعذر تشغيل الخادم المدمج - التبديل إلى الوضع القياسي...' + CRLF
    + '  call npx --yes next start -p 3000' + CRLF
    + ')' + CRLF
    + 'pause' + CRLF
)
assert data.count(old_run) == 1, "old_run not unique"
data = data.replace(old_run, new_run)

open(PATH, "wb").write(data.encode("utf-8"))
print("OK — bat updated, bytes:", len(data.encode("utf-8")))
