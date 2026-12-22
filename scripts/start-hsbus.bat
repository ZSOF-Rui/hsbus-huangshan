@echo off
rem Double-click launcher for HSBus (Windows).
rem It calls scripts\local-start.ps1 which builds if needed and starts the local server.
rem Optional arguments are forwarded, e.g.:  start-hsbus.bat -Port 8080 -Proxy http://127.0.0.1:7890
cd /d "%~dp0.."
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0local-start.ps1" %*
echo.
echo HSBus stopped. Press any key to close this window.
pause >nul
