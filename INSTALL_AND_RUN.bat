@echo off
setlocal
echo Starting KengDown Auto-Installer for Windows...
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm 'https://raw.githubusercontent.com/prawitkeng-cmyk/keng-download-web/main/install-and-run-windows.ps1' | iex"
pause
