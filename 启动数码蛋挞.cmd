@echo off
cd /d "%~dp0studio-app"
where node >nul 2>&1
if errorlevel 1 (
 echo Node.js 22 or newer is required. Install Node.js and reopen this launcher.
 pause
 exit /b 1
)
node scripts/start.mjs
if errorlevel 1 pause
