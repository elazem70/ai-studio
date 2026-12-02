@echo off
chcp 65001 >nul
title AI Studio - Desktop
cd /d "%~dp0"
set "AI_STUDIO_PROJECT_DIR=%cd%"

echo ============================================================
echo   AI Studio - نسخة الكمبيوتر الكاملة
echo ============================================================
echo.

rem ---- 1) فحص المتطلبات ----
where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js غير مثبت.
  echo     ثبّت نسخة LTS من: https://nodejs.org
  echo     ثم أعد تشغيل هذا الملف.
  pause
  exit /b 1
)

set "DATABASE_URL=file:%cd:\=/%/db/custom.db"

rem ---- 2) بايثون متوافق: نسخة 64-بت من 3.9 إلى 3.13 ----
rem onnxruntime لا يوفر حزم جاهزة لإصدارات بايثون الأحدث من 3.14 أو
rem الأقدم من 3.9 أو نسخ 32-بت — لذلك عند عدم التوافق نجهز بايثون 3.12
rem خاصاً بالمشروع تلقائيا (مرة واحدة، حوالي 15 ميغابايت). كما نستخدم
rem نسخة المشروع دائما إن كانت موجودة حتى لو ثبت المستخدم بايثون آخر.
set "PYTHON_EXE="
if exist "runtime\python.exe" (
  set "PYTHON_EXE=%cd%\runtime\python.exe"
  set "PATH=%cd%\runtime;%PATH%"
)
if not defined PYTHON_EXE python -c "import sys,struct;sys.exit(0 if sys.version_info>=(3,9) and sys.version_info<(3,14) and struct.calcsize('P')==8 else 1)" >nul 2>nul && set "PYTHON_EXE=python"

if not defined PYTHON_EXE (
  echo.
  echo [i] بايثون جهازك غير متوافق مع نماذج الذكاء الاصطناعي.
  echo     سنتجهز ببايثون 3.12 خاص بالمشروع - مرة واحدة فقط حوالي 15 ميغابايت...
  if not exist runtime mkdir runtime
  curl -L --retry 3 -o "runtime\python-embed.zip" "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
  if errorlevel 1 (
    echo [X] فشل تنزيل بايثون من الإنترنت - تحقق من الاتصال ثم أعد تشغيل هذا الملف.
    pause
    exit /b 1
  )
  tar -xf "runtime\python-embed.zip" -C "runtime"
  del "runtime\python-embed.zip" >nul 2>nul
  echo Lib\site-packages>>"runtime\python312._pth"
  echo import site>>"runtime\python312._pth"
  curl -L --retry 3 -o "runtime\get-pip.py" "https://bootstrap.pypa.io/get-pip.py"
  "runtime\python.exe" "runtime\get-pip.py" --no-warn-script-location >nul 2>nul
  if errorlevel 1 (
    echo [X] فشل تجهيز بايثون - تحقق من الاتصال ثم أعد تشغيل هذا الملف.
    pause
    exit /b 1
  )
  set "PYTHON_EXE=%cd%\runtime\python.exe"
  set "PATH=%cd%\runtime;%PATH%"
)

rem ---- 3) نماذج تبديل الوجوه إلى مجلد المستخدم (أول مرة) ----
if not exist "%USERPROFILE%\.insightface\models\inswapper_128.onnx" (
  if exist "models-insightface\inswapper_128.onnx" (
    echo [1/4] تجهيز نماذج تبديل الوجوه - مرة واحدة فقط...
    if not exist "%USERPROFILE%\.insightface\models" mkdir "%USERPROFILE%\.insightface\models"
    robocopy "models-insightface\buffalo_l" "%USERPROFILE%\.insightface\models\buffalo_l" /E /NFL /NDL /NJH /NJS /NP >nul
    copy /Y "models-insightface\inswapper_128.onnx" "%USERPROFILE%\.insightface\models\" >nul
  )
)

rem ---- 4) حزم بايثون للخدمات (أول مرة) ----
"%PYTHON_EXE%" -m pip show fastapi >nul 2>nul
if errorlevel 1 (
  echo [2/4] تثبيت حزم بايثون - مرة واحدة فقط...
  "%PYTHON_EXE%" -m pip install -r requirements.txt
  if errorlevel 1 echo [!] فشل تثبيت حزم بايثون - تبديل الوجوه لن يعمل. أعد تشغيل هذا الملف لاحقا لإعادة المحاولة.
)

rem ---- 5) حزم Node + بناء التطبيق (أول مرة فقط) ----
if not exist node_modules (
  echo [3/4] تثبيت حزم المشروع - من 3 إلى 10 دقائق...
  call npm install --no-audit --no-fund
  if errorlevel 1 (echo فشل تثبيت الحزم - تحقق من الاتصال ثم أعد المحاولة & pause & exit /b 1)
)
if not exist db\custom.db (
  if not exist db mkdir db
  call npx --yes prisma db push --accept-data-loss --skip-generate
)
call npx --yes prisma generate >nul 2>nul
if not exist ".next\standalone\server.js" (
  echo [4/4] بناء التطبيق - من 5 إلى 15 دقيقة - مرة واحدة فقط...
  call npx next build --webpack
  if errorlevel 1 (echo فشل البناء & pause & exit /b 1)
  if not exist ".next\standalone\.next\static" xcopy /E /I /Y ".next\static" ".next\standalone\.next\static" >nul
  if not exist ".next\standalone\public" xcopy /E /I /Y "public" ".next\standalone\public" >nul
)

rem ---- 5.5) استكمال ملفات next داخل الخادم المدمج — علاج MODULE_NOT_FOUND ----
rem تتبع standalone في بعض إصدارات next (مثل 16.4.x) ينسخ ملفات أقل من
rem المطلوب فيفشل الإقلاع على ويندوز. ننسخ dist كاملة من node_modules
rem (نفس الإصدار المثبت) لضمان اكتمال كل الملفات — مرة واحدة فقط.
if exist ".next\standalone\server.js" if not exist ".next\standalone\.next-complete" (
  echo استكمال ملفات next داخل الخادم المدمج - قد يستغرق دقيقة...
  xcopy /E /I /Y "node_modules\next\dist" ".next\standalone\node_modules\next\dist" >nul
  echo done>".next\standalone\.next-complete"
)

rem ---- 6) التشغيل ----
echo.
echo ============================================================
echo   جارٍ التشغيل... افتح المتصفح على: http://localhost:3000
echo   لإيقاف التطبيق: أغلق هذه النافذة
echo ============================================================
start "" http://localhost:3000
set PORT=3000
set HOSTNAME=0.0.0.0
node .next\standalone\server.js
if errorlevel 1 (
  echo.
  echo [!] تعذر تشغيل الخادم المدمج - التبديل إلى الوضع القياسي...
  call npx --yes next start -p 3000
)
pause
