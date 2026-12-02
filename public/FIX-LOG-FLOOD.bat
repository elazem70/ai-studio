@echo off
chcp 65001 >nul
title AI Studio - إصلاح أسطر SQL المتكررة
cd /d "%~dp0"
echo ============================================================
echo   إصلاح: نافذة next-server تمتلئ بأسطر SQL متكررة
echo   (المشكلة: log:['query'] في سجل الاستعلامات - تم حذفها)
echo ============================================================
echo.
if not exist "src\lib\db.ts" goto wrongplace
if not exist "START-WINDOWS.bat" goto wrongplace

copy /Y "src\lib\db.ts" "%TEMP%\db.ts.backup" >nul
> "%TEMP%\db-fix.b64" echo aW1wb3J0IHsgUHJpc21hQ2xpZW50IH0gZnJvbSAnQHByaXNtYS9jbGllbnQnCgpjb25zdCBnbG9iYWxGb3JQcmlzbWEgPSBnbG9iYWxUaGlzIGFzIHVua25vd24gYXMgewogIHByaXNtYTogUHJpc21hQ2xpZW50IHwgdW5kZWZpbmVkCn0KCmV4cG9ydCBjb25zdCBkYiA9CiAgZ2xvYmFsRm9yUHJpc21hLnByaXNtYSA/PwogIG5ldyBQcmlzbWFDbGllbnQoKQogIC8vINio2K/ZiNmGIGxvZzpbJ3F1ZXJ5J10g4oCUINmD2KfZhtiqINiq2Y/Yutix2YIg2YbYp9mB2LDYqSBuZXh0LXNlcnZlciDYqNmF2KbYp9iqINij2LPYt9ixIFNRTAogIC8vICjCq9mK2YHYqtitINi52K/YryDYtdmB2K3Yp9iqwrsg2LnZhtivINmB2KrYrSDYp9mE2YXYtNix2YjYuSDigJQg2KjZhNin2LogMjAyNi0xMS0xMykuINmD2YQg2KfYs9iq2LnZhNin2YUKICAvLyDZg9in2YYg2YrZj9i32KjYuSDZgdmKINin2YTZg9mI2YbYs9mI2YTYmyDYrdiw2YHZh9inINmE2Kcg2YrYpNir2LEg2LnZhNmJINin2YTZiNi42YrZgdipINil2LfZhNin2YLZi9inLgoKaWYgKHByb2Nlc3MuZW52Lk5PREVfRU5WICE9PSAncHJvZHVjdGlvbicpIGdsb2JhbEZvclByaXNtYS5wcmlzbWEgPSBkYg==
certutil -decode "%TEMP%\db-fix.b64" "src\lib\db.ts" >nul
if errorlevel 1 (
  echo [X] فشل التحديث - استعادة النسخة الأصلية...
  copy /Y "%TEMP%\db.ts.backup" "src\lib\db.ts" >nul
  pause
  exit /b 1
)
echo [1/2] تم تحديث الملف المصدر بنجاح.
echo [2/2] إعادة بناء التطبيق - من 5 إلى 15 دقيقة، مرة واحدة فقط...
echo       (لا تغلق النافذة أثناء البناء)
del /q ".next\standalone\server.js" >nul 2>nul
call START-WINDOWS.bat
exit /b 0

:wrongplace
echo [X] ضع هذا الملف داخل مجلد المشروع (بجانب START-WINDOWS.bat) ثم شغّله.
echo     المجلد الذي فتحت منه نسخة الكمبيوتر سابقا.
pause
exit /b 1
