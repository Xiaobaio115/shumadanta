@echo off
cd /d "%~dp0studio-app"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\setup-runtime.ps1
pause
