#!/usr/bin/env python3
"""توليد public/FIX-LOG-FLOOD.bat — رقعة صغيرة لنسخة الكمبيوتر المثبتة.
تستبدل src/lib/db.ts بالنسبة المصلحة (بدون log:['query']) وتجبر إعادة
البناء ثم تشغّل START-WINDOWS.bat. المحتوى يُزرع base64 + certutil لتجنب
مشاكل الترميز في batch. يجب أن يكون الملف الناتج CRLF."""
import base64
import pathlib

ROOT = pathlib.Path("/home/z/my-project")
db_ts = (ROOT / "src/lib/db.ts").read_bytes()
b64 = base64.b64encode(db_ts).decode()

bat = """@echo off
chcp 65001 >nul
title AI Studio - إصلاح أسطر SQL المتكررة
cd /d "%~dp0"
echo ============================================================
echo   إصلاح: نافذة next-server تمتلئ بأسطر SQL متكررة
echo   (المشكلة: log:['query'] في سجل الاستعلامات - تم حذفها)
echo ============================================================
echo.
if not exist "src\\lib\\db.ts" goto wrongplace
if not exist "START-WINDOWS.bat" goto wrongplace

copy /Y "src\\lib\\db.ts" "%TEMP%\\db.ts.backup" >nul
> "%TEMP%\\db-fix.b64" echo {B64}
certutil -decode "%TEMP%\\db-fix.b64" "src\\lib\\db.ts" >nul
if errorlevel 1 (
  echo [X] فشل التحديث - استعادة النسخة الأصلية...
  copy /Y "%TEMP%\\db.ts.backup" "src\\lib\\db.ts" >nul
  pause
  exit /b 1
)
echo [1/2] تم تحديث الملف المصدر بنجاح.
echo [2/2] إعادة بناء التطبيق - من 5 إلى 15 دقيقة، مرة واحدة فقط...
echo       (لا تغلق النافذة أثناء البناء)
del /q ".next\\standalone\\server.js" >nul 2>nul
call START-WINDOWS.bat
exit /b 0

:wrongplace
echo [X] ضع هذا الملف داخل مجلد المشروع (بجانب START-WINDOWS.bat) ثم شغّله.
echo     المجلد الذي فتحت منه نسخة الكمبيوتر سابقا.
pause
exit /b 1
""".replace("{B64}", b64)

out = ROOT / "public/FIX-LOG-FLOOD.bat"
out.write_bytes(bat.replace("\n", "\r\n").encode("utf-8"))
print(f"OK {out} ({out.stat().st_size} bytes), db.ts = {len(db_ts)} bytes, b64 = {len(b64)} chars")
