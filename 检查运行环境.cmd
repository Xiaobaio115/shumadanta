@echo off
cd /d "%~dp0studio-app"
where node >nul 2>&1
if errorlevel 1 (
 echo Node.js 22 or newer is required.
 pause
 exit /b 1
)
node scripts/doctor.mjs --runtime
pause
